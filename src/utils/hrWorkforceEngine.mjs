/**
 * Pure Multi-Tenant SaaS HR Workforce, CLT/5x2 Overtime & Monthly Schedule Manipulation Engine.
 *
 * Designed to be 100% generic for any SaaS tenant/company while reusing existing collaborator
 * registrations (profiles, cargos, sectors, units) and supporting open vacancies ("Vagas em Aberto"),
 * legal vs. practiced daily overtime separation, 5x2 headcount rotation capacity, and
 * monthly schedule manipulation (empty/unmounted by default with relief pairing & simulation).
 */

export const LEGISLATION_REGIME_PRESETS = Object.freeze({
  ec141_2026_42h: Object.freeze({
    key: 'ec141_2026_42h',
    label: 'EC 141/2026 • Escala 5x2 (42h/sem • 8h 24m/dia • Divisor 210)',
    shortLabel: '5x2 • 42h (8h 24m/dia)',
    effectiveFrom: '2026-12-16',
    legalBasis: 'EC nº 141/2026, Decreto nº 13.173/2026 e Portaria MTE nº 2.041/2026',
    defaultRegime: '5x2',
    weeklyLegalHours: 42,
    legalDailyMinutes: 504,
    formattedLegalDaily: '8h 24m',
    monthlyDivisor: 210,
    offDaysPerWeek: 2,
    isCustom: false
  }),
  ec141_2027_40h: Object.freeze({
    key: 'ec141_2027_40h',
    label: 'EC 141/2026 Fase Final 2027+ • Escala 5x2 (40h/sem • 8h 00m/dia • Divisor 200)',
    shortLabel: '5x2 • 40h (8h/dia)',
    effectiveFrom: '2027-12-16',
    legalBasis: 'EC nº 141/2026 (Transição Dez/2027)',
    defaultRegime: '5x2',
    weeklyLegalHours: 40,
    legalDailyMinutes: 480,
    formattedLegalDaily: '8h',
    monthlyDivisor: 200,
    offDaysPerWeek: 2,
    isCustom: false
  }),
  legacy_44h: Object.freeze({
    key: 'legacy_44h',
    label: 'CLT Legado pré-Dez/2026 (44h/sem • 8h 48m/dia • Divisor 220)',
    shortLabel: 'Legado • 44h (8h 48m/dia)',
    effectiveFrom: '1988-10-05',
    legalBasis: 'CF/88 Art. 7º XIII (regime anterior a 16/12/2026)',
    defaultRegime: '5x2',
    weeklyLegalHours: 44,
    legalDailyMinutes: 528,
    formattedLegalDaily: '8h 48m',
    monthlyDivisor: 220,
    offDaysPerWeek: 2,
    isCustom: false
  }),
  cct_custom: Object.freeze({
    key: 'cct_custom',
    label: 'Convenção Coletiva (CCT / Acordo Personalizado)',
    shortLabel: 'CCT Personalizado',
    effectiveFrom: '2026-12-16',
    legalBasis: 'CLT Art. 611-A (Acordo ou Convenção Coletiva de Trabalho)',
    defaultRegime: '5x2',
    weeklyLegalHours: 42,
    legalDailyMinutes: 504,
    formattedLegalDaily: '8h 24m',
    monthlyDivisor: 210,
    offDaysPerWeek: 2,
    isCustom: true
  })
});

export const DEFAULT_LEGISLATION_REGIME = 'ec141_2026_42h';
export const DEFAULT_WEEKS_PER_MONTH = 52 / 12; // 4.333333333333333
export const FIVE_BY_TWO_ACTIVE_RATIO = 5 / 7; // ~0.7142857 (7-day operation)
export const FIVE_BY_TWO_CLOSED_SUNDAY_ACTIVE_RATIO = 5 / 6; // ~0.8333333 (6-day operation w/ Sunday closed)
export const DEFAULT_CLT_WEEKLY_HOURS = 42;
export const DEFAULT_CLT_LEGAL_DAILY_MINUTES = 504; // 8h 24m/dia
export const DEFAULT_CLT_MONTHLY_DIVISOR = 210;
export const DEFAULT_OVERTIME_RATE_WEEKDAY = 1.5;
export const DEFAULT_OVERTIME_RATE_HOLIDAY = 2.0;
export const DEFAULT_NIGHT_SHIFT_RATE = 0.2; // +20% Art. 73 CLT
export const DEFAULT_NIGHT_SHIFT_START = '22:00';
export const DEFAULT_NIGHT_SHIFT_END = '05:00';
export const NIGHT_HOUR_CLOCK_MINUTES = 52.5; // 52m30s Art. 73 §1º CLT
export const NIGHT_HOUR_REDUCTION_FACTOR = 60 / 52.5; // 8/7 ≈ 1.142857
export const FIXED_CLOSED_STORE_DSR_NOTE = 'Folga Fixa (Estabelecimento Fechado)';

export const WEEKDAY_KEYS_BY_UTC_DAY = Object.freeze([
  'dom',
  'seg',
  'ter',
  'qua',
  'qui',
  'sex',
  'sab'
]);

const VALID_WEEKDAY_SET = new Set(WEEKDAY_KEYS_BY_UTC_DAY);
const VALID_LEGISLATION_REGIMES = new Set(Object.keys(LEGISLATION_REGIME_PRESETS));

function normalizeSingleWeekday(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const clean = String(raw).trim().toLowerCase().slice(0, 3);
  return VALID_WEEKDAY_SET.has(clean) ? clean : null;
}

function normalizeWeekdayList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    const key = normalizeSingleWeekday(item);
    if (key && !out.includes(key)) {
      out.push(key);
    }
  }
  return out;
}

/**
 * Resolves a legislation transition preset key, defaulting to 'ec141_2026_42h' (42h / 504m / div 210).
 */
export function resolveLegislationRegimePreset(regimeKey) {
  const clean = String(regimeKey ?? '').trim();
  if (VALID_LEGISLATION_REGIMES.has(clean)) {
    return LEGISLATION_REGIME_PRESETS[clean];
  }
  return LEGISLATION_REGIME_PRESETS[DEFAULT_LEGISLATION_REGIME];
}

const VALID_SLOT_STATUSES = new Set(['hired', 'open_vacancy', 'on_leave', 'inactive']);
const VALID_VACANCY_URGENCIES = new Set(['urgent', 'high', 'normal']);
const VALID_REGIMES = new Set(['5x2', '6x1', '12x36', 'custom']);
const VALID_CELL_STATES = new Set([
  'unset',
  'work',
  'off',
  'dsr',
  'cover',
  'vacation',
  'absence'
]);

const YEAR_MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const ISO_DATE_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function round2(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Number(num.toFixed(2)) : 0;
}

function round4(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Number(num.toFixed(4)) : 0;
}

function readField(obj, camelKey, snakeKey, fallback = undefined) {
  if (!obj || typeof obj !== 'object') return fallback;
  if (obj[camelKey] !== undefined && obj[camelKey] !== null) return obj[camelKey];
  if (snakeKey && obj[snakeKey] !== undefined && obj[snakeKey] !== null) return obj[snakeKey];
  return fallback;
}

/**
 * Normalizes text into an accent-free uppercase alphanumeric comparison key.
 */
export function normalizeTextKey(raw) {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

/**
 * Parses 'HH:MM' or 'HH:MM:SS' into minutes from midnight (0..1440).
 */
export function parseTimeToMinutes(timeStr) {
  if (typeof timeStr !== 'string') return null;
  const trimmed = timeStr.trim();
  const match = trimmed.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const mins = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(mins)) return null;
  if (hours === 24 && mins === 0) return 1440;
  if (hours < 0 || hours > 23 || mins < 0 || mins > 59) return null;
  return hours * 60 + mins;
}

/**
 * Normalizes Postgres TIME strings ('11:00:00', '7:00') into clean 'HH:MM'.
 */
export function normalizeTimeHHMM(rawTime, fallback = '') {
  if (rawTime === undefined || rawTime === null || rawTime === '') return fallback;
  const mins = parseTimeToMinutes(String(rawTime));
  if (mins === null) return String(rawTime).trim() || fallback;
  if (mins === 1440) return '24:00';
  return formatMinutesToHHMM(mins);
}

/**
 * Formats minutes from midnight into 'HH:MM' (wrapping mod 1440).
 */
export function formatMinutesToHHMM(totalMinutes) {
  const num = Math.round(Number(totalMinutes) || 0);
  const wrapped = ((num % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Formats a duration in minutes into concise pt-BR hours/minutes (e.g. '8h 48m', '2h 12m', '8h').
 */
export function formatDurationMinutes(totalMinutes) {
  const absMins = Math.round(Math.abs(Number(totalMinutes) || 0));
  const sign = Number(totalMinutes) < 0 && absMins > 0 ? '-' : '';
  const h = Math.floor(absMins / 60);
  const m = absMins % 60;
  if (m === 0) return `${sign}${h}h`;
  if (h === 0) return `${sign}${m}m`;
  return `${sign}${h}h ${m}m`;
}

/**
 * Computes gross shift duration in minutes, handling overnight spans across midnight.
 */
export function computeShiftSpanMinutes(startTime, endTime) {
  const startMin = parseTimeToMinutes(startTime);
  const endMin = parseTimeToMinutes(endTime);
  if (startMin === null || endMin === null) return 0;
  if (startMin === endMin) return 0;
  let diff = endMin - startMin;
  if (diff < 0) diff += 1440;
  return diff;
}

/**
 * Computes total daily break minutes from multiple `breaks`, numeric `breakMinutes`,
 * or `breakStartTime` / `breakEndTime`.
 */
export function computeTotalBreakMinutes(slotOrShift) {
  if (!slotOrShift || typeof slotOrShift !== 'object') return 0;

  const rawBreaks = readField(slotOrShift, 'breaks', 'breaks', null);
  if (Array.isArray(rawBreaks) && rawBreaks.length > 0) {
    let sum = 0;
    let countedAny = false;
    for (const brk of rawBreaks) {
      if (!brk || typeof brk !== 'object') continue;
      const explicitDur = Number(readField(brk, 'durationMinutes', 'duration_minutes', NaN));
      if (Number.isFinite(explicitDur) && explicitDur >= 0) {
        sum += explicitDur;
        countedAny = true;
        continue;
      }
      const bStart = readField(brk, 'startTime', 'start_time', '');
      const bEnd = readField(brk, 'endTime', 'end_time', '');
      if (bStart && bEnd) {
        sum += computeShiftSpanMinutes(String(bStart), String(bEnd));
        countedAny = true;
      }
    }
    if (countedAny) return Math.max(0, Math.round(sum));
  }

  const numericBreak = readField(slotOrShift, 'breakMinutes', 'break_minutes', undefined);
  if (numericBreak !== undefined && numericBreak !== null && numericBreak !== '') {
    const parsed = Number(numericBreak);
    if (Number.isFinite(parsed)) return Math.max(0, Math.round(parsed));
  }

  const bStart = readField(slotOrShift, 'breakStartTime', 'break_start_time', '');
  const bEnd = readField(slotOrShift, 'breakEndTime', 'break_end_time', '');
  if (bStart && bEnd) {
    return computeShiftSpanMinutes(String(bStart), String(bEnd));
  }

  return 0;
}

/**
 * Computes minimum legal intrajornada break in minutes under CLT Art. 71 & Art. 611-A III:
 * - <= 240m (4h) net work: 0m
 * - 241..360m (4h-6h) net work: 15m
 * - > 360m (>6h) net work: 60m (reducible to 30m only when allowCct30MinBreak is enabled)
 */
export function computeMinRequiredBreakMinutes(netDailyMinutes, options = {}) {
  const net = Math.max(0, Number(netDailyMinutes) || 0);
  if (net <= 240) return 0;
  if (net <= 360) return 15;
  return options?.allowCct30MinBreak === true ? 30 : 60;
}

function computeRawNightShiftBreakdown(slotOrShift, options = {}) {
  const src = slotOrShift && typeof slotOrShift === 'object' ? slotOrShift : {};
  const startTime = normalizeTimeHHMM(
    readField(src, 'contractualStartTime', 'contractual_start_time', '') ||
      readField(src, 'startTime', 'start_time', ''),
    ''
  );
  const endTime = normalizeTimeHHMM(
    readField(src, 'contractualEndTime', 'contractual_end_time', '') ||
      readField(src, 'endTime', 'end_time', ''),
    ''
  );
  if (!startTime || !endTime) {
    return {
      nightClockDailyMinutes: 0,
      rawNightComputedDailyMinutes: 0,
      rawNightFictaExtraMinutes: 0
    };
  }

  const nightStart = normalizeTimeHHMM(
    options.nightShiftStart ??
      readField(src, 'nightShiftStart', 'night_shift_start', DEFAULT_NIGHT_SHIFT_START),
    DEFAULT_NIGHT_SHIFT_START
  );
  const nightEnd = normalizeTimeHHMM(
    options.nightShiftEnd ??
      readField(src, 'nightShiftEnd', 'night_shift_end', DEFAULT_NIGHT_SHIFT_END),
    DEFAULT_NIGHT_SHIFT_END
  );
  const applyReduced =
    (options.applyReducedNightHour ??
      readField(src, 'applyReducedNightHour', 'apply_reduced_night_hour', true)) !== false;

  const grossDailyMinutes = computeShiftSpanMinutes(startTime, endTime);
  const breakDailyMinutes = Math.min(grossDailyMinutes, computeTotalBreakMinutes(src));
  const netDailyMinutes = Math.max(0, grossDailyMinutes - breakDailyMinutes);

  const grossNightOverlap = computeShiftOverlapMinutes(startTime, endTime, nightStart, nightEnd);
  if (grossNightOverlap <= 0 || netDailyMinutes <= 0) {
    return {
      nightClockDailyMinutes: 0,
      rawNightComputedDailyMinutes: 0,
      rawNightFictaExtraMinutes: 0
    };
  }

  // Subtract any explicitly scheduled break intervals that fall within the night window
  let explicitNightBreakOverlap = 0;
  const rawBreaks = readField(src, 'breaks', 'breaks', null);
  if (Array.isArray(rawBreaks) && rawBreaks.length > 0) {
    for (const brk of rawBreaks) {
      if (!brk || typeof brk !== 'object') continue;
      const bStart = normalizeTimeHHMM(readField(brk, 'startTime', 'start_time', ''), '');
      const bEnd = normalizeTimeHHMM(readField(brk, 'endTime', 'end_time', ''), '');
      if (bStart && bEnd) {
        explicitNightBreakOverlap += computeShiftOverlapMinutes(
          bStart,
          bEnd,
          nightStart,
          nightEnd
        );
      }
    }
  } else {
    const bStart = normalizeTimeHHMM(readField(src, 'breakStartTime', 'break_start_time', ''), '');
    const bEnd = normalizeTimeHHMM(readField(src, 'breakEndTime', 'break_end_time', ''), '');
    if (bStart && bEnd) {
      explicitNightBreakOverlap += computeShiftOverlapMinutes(bStart, bEnd, nightStart, nightEnd);
    }
  }

  const nightClockDailyMinutes = Math.max(
    0,
    Math.min(netDailyMinutes, grossNightOverlap - explicitNightBreakOverlap)
  );
  const rawNightComputedDailyMinutes = applyReduced
    ? (nightClockDailyMinutes * 60) / NIGHT_HOUR_CLOCK_MINUTES
    : nightClockDailyMinutes;
  const rawNightFictaExtraMinutes = Math.max(
    0,
    rawNightComputedDailyMinutes - nightClockDailyMinutes
  );

  return {
    nightClockDailyMinutes,
    rawNightComputedDailyMinutes,
    rawNightFictaExtraMinutes
  };
}

/**
 * Computes urban night shift minutes (Art. 73 CLT: 22:00–05:00, 52m30s reduced hour = clock * 60 / 52.5).
 */
export function computeNightShiftMinutes(slotOrShift, options = {}) {
  const {
    nightClockDailyMinutes,
    rawNightComputedDailyMinutes,
    rawNightFictaExtraMinutes
  } = computeRawNightShiftBreakdown(slotOrShift, options);

  return {
    nightClockDailyMinutes: round2(nightClockDailyMinutes),
    nightComputedDailyMinutes: round2(rawNightComputedDailyMinutes),
    nightFictaExtraMinutes: round2(rawNightFictaExtraMinutes)
  };
}

function inferLeadershipAndAffinity(roleTitle, explicitIsLeadership, explicitCriticalGroup, explicitAffinity) {
  const norm = normalizeTextKey(roleTitle);
  const isStoreManagement =
    /\b(GERENTE|SUB GERENTE|SUBGERENTE|COORDENADOR|COORDENADORA|SUPERVISOR|SUPERVISORA|DIRETOR|DIRETORA)\b/.test(
      norm
    );

  const isLeadership =
    typeof explicitIsLeadership === 'boolean' ? explicitIsLeadership : isStoreManagement;

  let criticalRoleGroup =
    explicitCriticalGroup !== undefined ? explicitCriticalGroup : null;
  if (criticalRoleGroup === null && isLeadership) {
    criticalRoleGroup = 'store_leadership';
  }

  let roleAffinityGroup = explicitAffinity || null;
  if (!roleAffinityGroup) {
    if (isStoreManagement) roleAffinityGroup = 'leadership';
    else if (/\bCHAPEIR/.test(norm)) roleAffinityGroup = 'kitchen_grill';
    else if (/\bCOZINH/.test(norm) || /\bCHEF\b/.test(norm)) roleAffinityGroup = 'kitchen_prep';
    else if (/\b(MAITRE|CUMIM|GARCOM|GARCON|ATENDENTE|BARMAN|BARTENDER)\b/.test(norm)) {
      roleAffinityGroup = 'service_hospitality';
    } else if (/\bLIMPEZA|SERVICOS GERAIS|ZELADOR/.test(norm)) {
      roleAffinityGroup = 'cleaning';
    } else if (/\bENTREGADOR|MOTOBOY|EXPEDICAO/.test(norm)) {
      roleAffinityGroup = 'delivery';
    } else {
      roleAffinityGroup = 'general_ops';
    }
  }

  return { isLeadership, criticalRoleGroup, roleAffinityGroup };
}

/**
 * Normalizes a raw WorkforceSlot input (accepting camelCase or snake_case fields).
 */
export function normalizeWorkforceSlot(raw, index = 0) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const slotNumberRaw =
    readField(src, 'slotNumber', 'slot_number', undefined) ??
    readField(src, 'sortOrder', 'sort_order', index + 1);
  const slotNumber =
    Number.isFinite(Number(slotNumberRaw)) && Number(slotNumberRaw) > 0
      ? Number(slotNumberRaw)
      : index + 1;
  const slotCode = String(
    readField(src, 'slotCode', 'slot_code', String(slotNumber).padStart(2, '0'))
  ).trim();

  const rawStatus = String(readField(src, 'status', 'status', 'hired')).trim();
  const status = VALID_SLOT_STATUSES.has(rawStatus) ? rawStatus : 'hired';

  const rawProfileId = readField(src, 'profileId', 'profile_id', null);
  const profileId =
    status === 'open_vacancy'
      ? null
      : rawProfileId
        ? String(rawProfileId).trim() || null
        : null;

  const rawUrgency =
    readField(src, 'urgency', 'urgency', undefined) ??
    readField(src, 'vacancyUrgency', 'vacancy_urgency', null);
  let urgency = null;
  if (rawUrgency && VALID_VACANCY_URGENCIES.has(String(rawUrgency).trim())) {
    urgency = String(rawUrgency).trim();
  } else if (status === 'open_vacancy') {
    urgency = 'normal';
  }

  const rawRegime = String(
    readField(src, 'regime', 'scale_regime', undefined) ??
      readField(src, 'scaleRegime', 'work_regime', '5x2')
  ).trim();
  const regime = VALID_REGIMES.has(rawRegime) ? rawRegime : '5x2';

  const roleTitle = String(
    readField(src, 'roleTitle', 'role_title', '') ||
      readField(src, 'title', 'title', '') ||
      readField(src, 'cargoName', 'cargo_name', 'Operador')
  ).trim();

  const sectorName = String(readField(src, 'sectorName', 'sector_name', 'GERAL')).trim() || 'GERAL';
  const sectorId =
    String(readField(src, 'sectorId', 'sector_id', '')).trim() ||
    `sector-${normalizeTextKey(sectorName).toLowerCase().replace(/\s+/g, '-') || 'geral'}`;

  const contractualStartTime = normalizeTimeHHMM(
    readField(src, 'contractualStartTime', 'contractual_start_time', '') ||
      readField(src, 'startTime', 'start_time', '08:00'),
    '08:00'
  );
  const contractualEndTime = normalizeTimeHHMM(
    readField(src, 'contractualEndTime', 'contractual_end_time', '') ||
      readField(src, 'endTime', 'end_time', '17:00'),
    '17:00'
  );

  const rawBreaks = readField(src, 'breaks', 'breaks', undefined);
  const breaks = Array.isArray(rawBreaks)
    ? rawBreaks.map((b, bIdx) => ({
        id: String(b?.id || `brk-${bIdx + 1}`),
        title: String(b?.title || 'Intervalo'),
        startTime: String(readField(b, 'startTime', 'start_time', '') || ''),
        endTime: String(readField(b, 'endTime', 'end_time', '') || ''),
        ...(Number.isFinite(Number(readField(b, 'durationMinutes', 'duration_minutes', NaN)))
          ? { durationMinutes: Number(readField(b, 'durationMinutes', 'duration_minutes', 0)) }
          : {})
      }))
    : undefined;

  const breakMinutes = computeTotalBreakMinutes({
    ...src,
    breaks
  });

  const rawSalary = readField(src, 'baseSalary', 'base_salary', undefined);
  const rawSalaryFallback = readField(src, 'salary', 'salary', undefined);
  const rawSalaryCents = readField(src, 'baseSalaryCents', 'base_salary_cents', undefined);
  let baseSalary = 0;
  if (rawSalary !== undefined && Number.isFinite(Number(rawSalary))) {
    baseSalary = Math.max(0, Number(rawSalary));
  } else if (rawSalaryFallback !== undefined && Number.isFinite(Number(rawSalaryFallback))) {
    baseSalary = Math.max(0, Number(rawSalaryFallback));
  } else if (rawSalaryCents !== undefined && Number.isFinite(Number(rawSalaryCents))) {
    baseSalary = Math.max(0, Number(rawSalaryCents) / 100);
  }

  const rawLegalDaily = readField(src, 'legalDailyMinutes', 'legal_daily_minutes', null);
  const legalDailyMinutes =
    rawLegalDaily !== null && rawLegalDaily !== '' && Number.isFinite(Number(rawLegalDaily)) && Number(rawLegalDaily) > 0
      ? Number(rawLegalDaily)
      : null;

  const rawWeeklyLegal =
    readField(src, 'weeklyLegalHours', 'weekly_legal_hours', undefined) ??
    readField(src, 'legalWeeklyHours', 'legal_weekly_hours', undefined);
  const hasExplicitWeeklyLegal =
    rawWeeklyLegal !== undefined &&
    rawWeeklyLegal !== null &&
    rawWeeklyLegal !== '' &&
    Number.isFinite(Number(rawWeeklyLegal)) &&
    Number(rawWeeklyLegal) > 0;

  const rawLegislationRegime = readField(
    src,
    'legislationRegime',
    'legislation_regime',
    undefined
  );
  let legislationRegime = DEFAULT_LEGISLATION_REGIME;
  if (rawLegislationRegime && VALID_LEGISLATION_REGIMES.has(String(rawLegislationRegime).trim())) {
    legislationRegime = String(rawLegislationRegime).trim();
  } else if (hasExplicitWeeklyLegal) {
    const wNum = Number(rawWeeklyLegal);
    if (wNum === 42) legislationRegime = 'ec141_2026_42h';
    else if (wNum === 40) legislationRegime = 'ec141_2027_40h';
    else if (wNum === 44) legislationRegime = 'legacy_44h';
    else legislationRegime = 'cct_custom';
  } else if (legalDailyMinutes !== null) {
    if (legalDailyMinutes === 504) legislationRegime = 'ec141_2026_42h';
    else if (legalDailyMinutes === 480) legislationRegime = 'ec141_2027_40h';
    else if (legalDailyMinutes === 528) legislationRegime = 'legacy_44h';
    else legislationRegime = 'cct_custom';
  }

  const regimePreset = resolveLegislationRegimePreset(legislationRegime);
  const weeklyLegalHours = hasExplicitWeeklyLegal
    ? Number(rawWeeklyLegal)
    : regimePreset.weeklyLegalHours;

  const rawMonthlyDivisor = readField(src, 'monthlyDivisor', 'monthly_divisor', undefined);
  const hasExplicitDivisor =
    rawMonthlyDivisor !== undefined &&
    rawMonthlyDivisor !== null &&
    rawMonthlyDivisor !== '' &&
    Number.isFinite(Number(rawMonthlyDivisor)) &&
    Number(rawMonthlyDivisor) > 0;
  const resolvedMonthlyDivisor = hasExplicitDivisor
    ? Number(rawMonthlyDivisor)
    : hasExplicitWeeklyLegal
      ? Math.round(weeklyLegalHours * 5)
      : regimePreset.monthlyDivisor;

  const rawNightRate = readField(src, 'nightShiftRate', 'night_shift_rate', undefined);
  const nightShiftRate =
    rawNightRate !== undefined && rawNightRate !== null && rawNightRate !== '' && Number.isFinite(Number(rawNightRate))
      ? Math.max(0, Number(rawNightRate))
      : DEFAULT_NIGHT_SHIFT_RATE;
  const nightShiftStart = normalizeTimeHHMM(
    readField(src, 'nightShiftStart', 'night_shift_start', DEFAULT_NIGHT_SHIFT_START),
    DEFAULT_NIGHT_SHIFT_START
  );
  const nightShiftEnd = normalizeTimeHHMM(
    readField(src, 'nightShiftEnd', 'night_shift_end', DEFAULT_NIGHT_SHIFT_END),
    DEFAULT_NIGHT_SHIFT_END
  );
  const applyReducedNightHour =
    readField(src, 'applyReducedNightHour', 'apply_reduced_night_hour', true) !== false;
  const allowCct30MinBreak = Boolean(
    readField(src, 'allowCct30MinBreak', 'allow_cct_30min_break', false)
  );

  const { isLeadership, criticalRoleGroup, roleAffinityGroup } = inferLeadershipAndAffinity(
    roleTitle,
    readField(src, 'isLeadership', 'is_leadership', undefined),
    readField(src, 'criticalRoleGroup', 'critical_role_group', undefined),
    readField(src, 'roleAffinityGroup', 'role_affinity_group', undefined)
  );

  const rawChecklistIds = readField(src, 'checklistIds', 'checklist_ids', null);
  const checklistIds = Array.isArray(rawChecklistIds)
    ? rawChecklistIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];

  const rawReliefPartners = readField(src, 'reliefPartnerSlotIds', 'relief_partner_slot_ids', null);
  const reliefPartnerSlotIds = Array.isArray(rawReliefPartners)
    ? rawReliefPartners.map((id) => String(id || '').trim()).filter(Boolean)
    : [];

  const rawCollabName = readField(src, 'collaboratorName', 'collaborator_name', null);
  const collaboratorName =
    status === 'open_vacancy'
      ? null
      : rawCollabName !== null && String(rawCollabName).trim() !== ''
        ? String(rawCollabName).trim()
        : null;

  return {
    id: String(src.id || `slot-${slotCode}`),
    slotNumber,
    slotCode,
    tenantId: String(readField(src, 'tenantId', 'tenant_id', 'tenant-default')).trim(),
    unitId: readField(src, 'unitId', 'unit_id', null)
      ? String(readField(src, 'unitId', 'unit_id', '')).trim()
      : null,
    unitName: String(readField(src, 'unitName', 'unit_name', '') || '').trim() || undefined,
    sectorId,
    sectorName,
    cargoId: readField(src, 'cargoId', 'cargo_id', null)
      ? String(readField(src, 'cargoId', 'cargo_id', '')).trim()
      : null,
    roleTitle,
    status,
    urgency,
    profileId,
    collaboratorName,
    collaboratorEmail: readField(src, 'collaboratorEmail', 'collaborator_email', null) || null,
    collaboratorPhone: readField(src, 'collaboratorPhone', 'collaborator_phone', null) || null,
    collaboratorPin: readField(src, 'collaboratorPin', 'collaborator_pin', null) || null,
    regime,
    legislationRegime,
    weeklyLegalHours,
    legalDailyMinutes,
    legalStartTime:
      normalizeTimeHHMM(readField(src, 'legalStartTime', 'legal_start_time', null), '') || null,
    legalEndTime:
      normalizeTimeHHMM(readField(src, 'legalEndTime', 'legal_end_time', null), '') || null,
    legalBreakMinutes:
      readField(src, 'legalBreakMinutes', 'legal_break_minutes', null) !== null
        ? Number(readField(src, 'legalBreakMinutes', 'legal_break_minutes', 0))
        : null,
    contractualStartTime,
    contractualEndTime,
    breakMinutes,
    breakStartTime: readField(src, 'breakStartTime', 'break_start_time', null) || null,
    breakEndTime: readField(src, 'breakEndTime', 'break_end_time', null) || null,
    ...(breaks ? { breaks } : {}),
    workDays: Array.isArray(readField(src, 'workDays', 'work_days', null))
      ? [...readField(src, 'workDays', 'work_days', [])]
      : undefined,
    baseSalary,
    monthlyDivisor: resolvedMonthlyDivisor,
    overtimeRateWeekday:
      Number(
        readField(src, 'overtimeRateWeekday', 'overtime_rate_weekday', DEFAULT_OVERTIME_RATE_WEEKDAY)
      ) || DEFAULT_OVERTIME_RATE_WEEKDAY,
    overtimeRateHoliday:
      Number(
        readField(src, 'overtimeRateHoliday', 'overtime_rate_holiday', DEFAULT_OVERTIME_RATE_HOLIDAY)
      ) || DEFAULT_OVERTIME_RATE_HOLIDAY,
    estimatedDsrPercent: Math.max(
      0,
      Number(readField(src, 'estimatedDsrPercent', 'estimated_dsr_percent', 0)) || 0
    ),
    nightShiftRate,
    nightShiftStart,
    nightShiftEnd,
    applyReducedNightHour,
    allowCct30MinBreak,
    isLeadership,
    criticalRoleGroup,
    roleAffinityGroup,
    checklistIds,
    reliefPartnerSlotIds,
    notes: String(readField(src, 'notes', 'notes', '') || ''),
    metadata: readField(src, 'metadata', 'metadata', {}) || {}
  };
}

/**
 * Resolves workDaysPerWeek, offDaysPerWeek, legalDailyMinutes, and monthlyDivisor for a slot & regime.
 */
export function resolveSlotLegalScheduleParams(rawSlot, options = {}) {
  const slot = normalizeWorkforceSlot(rawSlot);
  const regime = slot.regime;

  const hasOptLegislation =
    options.legislationRegime !== undefined &&
    options.legislationRegime !== null &&
    VALID_LEGISLATION_REGIMES.has(String(options.legislationRegime).trim());
  const hasOptWeekly =
    options.weeklyLegalHours !== undefined &&
    options.weeklyLegalHours !== null &&
    Number(options.weeklyLegalHours) > 0;
  const hasOptLegalDaily =
    options.legalDailyMinutes !== undefined &&
    options.legalDailyMinutes !== null &&
    Number(options.legalDailyMinutes) > 0;
  const hasOptDivisor =
    options.monthlyDivisor !== undefined &&
    options.monthlyDivisor !== null &&
    Number(options.monthlyDivisor) > 0;

  let legislationRegime = hasOptLegislation
    ? String(options.legislationRegime).trim()
    : slot.legislationRegime || DEFAULT_LEGISLATION_REGIME;

  if (!hasOptLegislation && hasOptWeekly) {
    const w = Number(options.weeklyLegalHours);
    if (w === 42) legislationRegime = 'ec141_2026_42h';
    else if (w === 40) legislationRegime = 'ec141_2027_40h';
    else if (w === 44) legislationRegime = 'legacy_44h';
    else legislationRegime = 'cct_custom';
  }

  const optPreset = resolveLegislationRegimePreset(legislationRegime);

  const weeklyLegalHours = hasOptWeekly
    ? Number(options.weeklyLegalHours)
    : hasOptLegislation && options.legislationRegime !== 'cct_custom'
      ? optPreset.weeklyLegalHours
      : Number(slot.weeklyLegalHours) || DEFAULT_CLT_WEEKLY_HOURS;

  let workDaysPerWeek = 5;
  let offDaysPerWeek = 2;

  if (regime === '5x2') {
    workDaysPerWeek = 5;
    offDaysPerWeek = 2;
  } else if (regime === '6x1') {
    workDaysPerWeek = 6;
    offDaysPerWeek = 1;
  } else if (regime === '12x36') {
    workDaysPerWeek = 3.5;
    offDaysPerWeek = 3.5;
  } else {
    const customLen = Array.isArray(slot.workDays) && slot.workDays.length > 0 ? slot.workDays.length : 5;
    workDaysPerWeek = Math.min(7, Math.max(1, customLen));
    offDaysPerWeek = Math.max(0, 7 - workDaysPerWeek);
  }

  let legalDailyMinutes = 0;
  if (hasOptLegalDaily) {
    legalDailyMinutes = Number(options.legalDailyMinutes);
  } else if (
    (hasOptWeekly || (hasOptLegislation && options.legislationRegime !== 'cct_custom')) &&
    regime !== '12x36'
  ) {
    legalDailyMinutes = (weeklyLegalHours * 60) / workDaysPerWeek;
  } else if (
    slot.legalDailyMinutes !== undefined &&
    slot.legalDailyMinutes !== null &&
    Number(slot.legalDailyMinutes) > 0
  ) {
    legalDailyMinutes = Number(slot.legalDailyMinutes);
  } else if (slot.legalStartTime && slot.legalEndTime) {
    const legalSpan = computeShiftSpanMinutes(slot.legalStartTime, slot.legalEndTime);
    const legalBrk =
      slot.legalBreakMinutes !== null && slot.legalBreakMinutes !== undefined
        ? Math.max(0, Number(slot.legalBreakMinutes) || 0)
        : 0;
    legalDailyMinutes = Math.max(0, legalSpan - legalBrk);
  } else if (regime === '12x36') {
    const legalBrk =
      slot.legalBreakMinutes !== null && slot.legalBreakMinutes !== undefined
        ? Math.max(0, Number(slot.legalBreakMinutes) || 0)
        : 60;
    legalDailyMinutes = Math.max(0, 720 - legalBrk);
  } else {
    legalDailyMinutes = (weeklyLegalHours * 60) / workDaysPerWeek;
  }

  const monthlyDivisor = hasOptDivisor
    ? Number(options.monthlyDivisor)
    : hasOptLegislation && options.legislationRegime !== 'cct_custom'
      ? optPreset.monthlyDivisor
      : hasOptWeekly
        ? Math.round(weeklyLegalHours * 5)
        : Number(slot.monthlyDivisor) || DEFAULT_CLT_MONTHLY_DIVISOR;

  return {
    regime,
    legislationRegime,
    weeklyLegalHours,
    workDaysPerWeek,
    offDaysPerWeek,
    legalDailyMinutes,
    monthlyDivisor
  };
}

/**
 * Separates CLT Legal Normal Hours (42h/week • 8h 24m/day = 504m • divisor 210 by default under EC 141/2026)
 * from Contractual/Practiced Hours + Daily/Weekly/Monthly Overtime, Urban Night Shift (Art. 73 CLT: 22:00-05:00,
 * 52m30s reduced hour, +20%), and Intrajornada compliance (Art. 71 CLT).
 */
export function calculateWorkforceSlotHoursAndCost(rawSlot, options = {}) {
  const slot = normalizeWorkforceSlot(rawSlot);
  const {
    regime,
    legislationRegime,
    weeklyLegalHours,
    workDaysPerWeek,
    offDaysPerWeek,
    legalDailyMinutes,
    monthlyDivisor
  } = resolveSlotLegalScheduleParams(slot, options);

  const weeksPerMonth =
    Number(options.weeksPerMonth) > 0 ? Number(options.weeksPerMonth) : DEFAULT_WEEKS_PER_MONTH;

  const expectedWorkDaysPerMonth =
    Number(options.expectedWorkDaysPerMonth) > 0
      ? Number(options.expectedWorkDaysPerMonth)
      : regime === '12x36'
        ? 15
        : workDaysPerWeek * weeksPerMonth;

  const grossDailyMinutes = computeShiftSpanMinutes(
    slot.contractualStartTime,
    slot.contractualEndTime
  );
  const breakDailyMinutes = Math.min(grossDailyMinutes, computeTotalBreakMinutes(slot));
  const netDailyMinutes = Math.max(0, grossDailyMinutes - breakDailyMinutes);

  const normalDailyMinutes = Math.min(netDailyMinutes, legalDailyMinutes);
  const overtimeDailyMinutes = Math.max(0, netDailyMinutes - legalDailyMinutes);
  const undertimeDailyMinutes = Math.max(0, legalDailyMinutes - netDailyMinutes);

  // Intrajornada validation (Art. 71 & Art. 611-A III CLT)
  const allowCct30MinBreak = Boolean(
    options.allowCct30MinBreak ?? slot.allowCct30MinBreak ?? false
  );
  const minRequiredBreakMinutes = computeMinRequiredBreakMinutes(netDailyMinutes, {
    allowCct30MinBreak
  });
  const suppressedBreakDailyMinutes = Math.max(0, minRequiredBreakMinutes - breakDailyMinutes);

  // Urban night shift breakdown (Art. 73 CLT: 22:00-05:00, 52m30s reduced night hour)
  const {
    nightClockDailyMinutes,
    rawNightComputedDailyMinutes,
    rawNightFictaExtraMinutes
  } = computeRawNightShiftBreakdown(slot, options);

  const nightShiftRate =
    options.nightShiftRate !== undefined &&
    options.nightShiftRate !== null &&
    Number.isFinite(Number(options.nightShiftRate))
      ? Math.max(0, Number(options.nightShiftRate))
      : slot.nightShiftRate ?? DEFAULT_NIGHT_SHIFT_RATE;

  const weeklyNormalMinutes = normalDailyMinutes * workDaysPerWeek;
  const weeklyOvertimeMinutes = overtimeDailyMinutes * workDaysPerWeek;
  const weeklyNetMinutes = netDailyMinutes * workDaysPerWeek;

  const monthlyNormalMinutes = normalDailyMinutes * expectedWorkDaysPerMonth;
  const monthlyOvertimeMinutes = overtimeDailyMinutes * expectedWorkDaysPerMonth;
  const monthlyNetMinutes = netDailyMinutes * expectedWorkDaysPerMonth;

  // Financial, Overtime & Night Shift Math
  const baseSalary = Math.max(0, Number(options.baseSalary ?? slot.baseSalary ?? 0) || 0);
  const overtimeRateWeekday =
    Number(
      options.overtimeRateWeekday ?? slot.overtimeRateWeekday ?? DEFAULT_OVERTIME_RATE_WEEKDAY
    ) || DEFAULT_OVERTIME_RATE_WEEKDAY;
  const overtimeRateHoliday =
    Number(
      options.overtimeRateHoliday ?? slot.overtimeRateHoliday ?? DEFAULT_OVERTIME_RATE_HOLIDAY
    ) || DEFAULT_OVERTIME_RATE_HOLIDAY;
  const estimatedDsrPercent = Math.max(
    0,
    Number(options.estimatedDsrPercent ?? slot.estimatedDsrPercent ?? 0) || 0
  );

  const holidayOvertimeDays = Math.max(
    0,
    Math.min(expectedWorkDaysPerMonth, Number(options.holidayOvertimeDaysPerMonth || 0) || 0)
  );
  const weekdayOvertimeDays = Math.max(0, expectedWorkDaysPerMonth - holidayOvertimeDays);

  const rawHourlyNormal = monthlyDivisor > 0 ? baseSalary / monthlyDivisor : 0;
  const rawHourlyOvertimeWeekday = rawHourlyNormal * overtimeRateWeekday;
  const rawHourlyOvertimeHoliday = rawHourlyNormal * overtimeRateHoliday;

  const rawDailyOvertimeHours = overtimeDailyMinutes / 60;
  const rawDailyOvertimeValue = rawDailyOvertimeHours * rawHourlyOvertimeWeekday;
  const rawWeeklyOvertimeValue = (weeklyOvertimeMinutes / 60) * rawHourlyOvertimeWeekday;

  const rawMonthlyOvertimeBase =
    rawDailyOvertimeHours * weekdayOvertimeDays * rawHourlyOvertimeWeekday +
    rawDailyOvertimeHours * holidayOvertimeDays * rawHourlyOvertimeHoliday;
  const rawMonthlyOvertimeDsr = rawMonthlyOvertimeBase * estimatedDsrPercent;
  const rawMonthlyOvertimeTotal = rawMonthlyOvertimeBase + rawMonthlyOvertimeDsr;

  const rawDailyNightAllowance =
    (rawNightComputedDailyMinutes / 60) * rawHourlyNormal * nightShiftRate;
  const rawMonthlyNightBase = rawDailyNightAllowance * expectedWorkDaysPerMonth;
  const rawMonthlyNightDsr = rawMonthlyNightBase * estimatedDsrPercent;
  const rawMonthlyNightTotal = rawMonthlyNightBase + rawMonthlyNightDsr;

  const monthlyOvertimeBaseValue = round2(rawMonthlyOvertimeBase);
  const monthlyOvertimeDsrValue = round2(rawMonthlyOvertimeDsr);
  const monthlyOvertimeValue = round2(rawMonthlyOvertimeTotal);

  const dailyNightShiftAllowanceValue = round2(rawDailyNightAllowance);
  const monthlyNightShiftDsrValue = round2(rawMonthlyNightDsr);
  const monthlyNightShiftAllowanceValue = round2(rawMonthlyNightTotal);

  const totalEstimatedMonthlyCompensationWithNight = round2(
    baseSalary + rawMonthlyOvertimeTotal + rawMonthlyNightTotal
  );
  const totalEstimatedMonthlyCompensation =
    options.includeNightShiftInTotal === true
      ? totalEstimatedMonthlyCompensationWithNight
      : round2(baseSalary + rawMonthlyOvertimeTotal);

  return {
    regime,
    legislationRegime,
    workDaysPerWeek: round2(workDaysPerWeek),
    offDaysPerWeek: round2(offDaysPerWeek),
    weeksPerMonth: round4(weeksPerMonth),
    expectedWorkDaysPerMonth: round4(expectedWorkDaysPerMonth),

    grossDailyMinutes: round2(grossDailyMinutes),
    grossDailyHours: round4(grossDailyMinutes / 60),
    breakDailyMinutes: round2(breakDailyMinutes),
    netDailyMinutes: round2(netDailyMinutes),
    netDailyHours: round4(netDailyMinutes / 60),
    legalDailyMinutes: round2(legalDailyMinutes),
    legalDailyHours: round4(legalDailyMinutes / 60),
    normalDailyMinutes: round2(normalDailyMinutes),
    normalDailyHours: round4(normalDailyMinutes / 60),
    overtimeDailyMinutes: round2(overtimeDailyMinutes),
    overtimeDailyHours: round4(overtimeDailyMinutes / 60),
    undertimeDailyMinutes: round2(undertimeDailyMinutes),
    undertimeDailyHours: round4(undertimeDailyMinutes / 60),

    minRequiredBreakMinutes: round2(minRequiredBreakMinutes),
    suppressedBreakDailyMinutes: round2(suppressedBreakDailyMinutes),

    nightClockDailyMinutes: round2(nightClockDailyMinutes),
    nightComputedDailyMinutes: round2(rawNightComputedDailyMinutes),
    nightFictaExtraMinutes: round2(rawNightFictaExtraMinutes),
    nightShiftRate: round4(nightShiftRate),

    formattedGrossDaily: formatDurationMinutes(grossDailyMinutes),
    formattedBreakDaily: formatDurationMinutes(breakDailyMinutes),
    formattedNetDaily: formatDurationMinutes(netDailyMinutes),
    formattedLegalDaily: formatDurationMinutes(legalDailyMinutes),
    formattedNormalDaily: formatDurationMinutes(normalDailyMinutes),
    formattedOvertimeDaily: formatDurationMinutes(overtimeDailyMinutes),
    formattedNightClockDaily: formatDurationMinutes(nightClockDailyMinutes),
    formattedNightComputedDaily: formatDurationMinutes(rawNightComputedDailyMinutes),

    weeklyLegalHours: round2(weeklyLegalHours),
    weeklyNormalMinutes: round2(weeklyNormalMinutes),
    weeklyNormalHours: round2(weeklyNormalMinutes / 60),
    weeklyOvertimeMinutes: round2(weeklyOvertimeMinutes),
    weeklyOvertimeHours: round2(weeklyOvertimeMinutes / 60),
    weeklyNetMinutes: round2(weeklyNetMinutes),
    weeklyNetHours: round2(weeklyNetMinutes / 60),

    cltMonthlyDivisor: monthlyDivisor,
    monthlyNormalMinutes: round2(monthlyNormalMinutes),
    monthlyNormalHours: round2(monthlyNormalMinutes / 60),
    monthlyOvertimeMinutes: round2(monthlyOvertimeMinutes),
    monthlyOvertimeHours: round2(monthlyOvertimeMinutes / 60),
    monthlyNetMinutes: round2(monthlyNetMinutes),
    monthlyNetHours: round2(monthlyNetMinutes / 60),

    baseSalary: round2(baseSalary),
    monthlyDivisor,
    overtimeRateWeekday,
    overtimeRateHoliday,
    estimatedDsrPercent,
    hourlyNormalRate: round2(rawHourlyNormal),
    hourlyOvertimeRate: round2(rawHourlyOvertimeWeekday),
    hourlyHolidayOvertimeRate: round2(rawHourlyOvertimeHoliday),
    dailyOvertimeValue: round2(rawDailyOvertimeValue),
    weeklyOvertimeValue: round2(rawWeeklyOvertimeValue),
    monthlyOvertimeBaseValue,
    monthlyOvertimeDsrValue,
    monthlyOvertimeValue,
    dailyNightShiftAllowanceValue,
    monthlyNightShiftDsrValue,
    monthlyNightShiftAllowanceValue,
    totalEstimatedMonthlyCompensation,
    totalEstimatedMonthlyCompensationWithNight
  };
}

/**
 * Computes uncovered sub-intervals within an operating window [openTime, closeTime]
 * given a list of active shift intervals [{ startTime, endTime }].
 */
export function computeUncoveredTimeWindows(openTime, closeTime, coveredShifts = []) {
  const openMin = parseTimeToMinutes(openTime);
  const closeRaw = parseTimeToMinutes(closeTime);
  if (openMin === null || closeRaw === null || openMin === closeRaw) return [];

  const closeMin = closeRaw > openMin ? closeRaw : closeRaw + 1440;
  const segments = [];

  for (const shift of Array.isArray(coveredShifts) ? coveredShifts : []) {
    const sRaw = parseTimeToMinutes(shift?.startTime);
    const eRaw = parseTimeToMinutes(shift?.endTime);
    if (sRaw === null || eRaw === null || sRaw === eRaw) continue;
    const eNorm = eRaw > sRaw ? eRaw : eRaw + 1440;

    // Test both base and +1440 shifted representations to handle overnight alignments
    for (const offset of [-1440, 0, 1440]) {
      const a = Math.max(openMin, sRaw + offset);
      const b = Math.min(closeMin, eNorm + offset);
      if (b > a) {
        segments.push([a, b]);
      }
    }
  }

  segments.sort((x, y) => x[0] - y[0] || x[1] - y[1]);

  const merged = [];
  for (const seg of segments) {
    if (merged.length === 0 || seg[0] > merged[merged.length - 1][1]) {
      merged.push([...seg]);
    } else {
      merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], seg[1]);
    }
  }

  const uncovered = [];
  let cursor = openMin;
  for (const [covStart, covEnd] of merged) {
    if (covStart > cursor) {
      uncovered.push({
        startTime: formatMinutesToHHMM(cursor),
        endTime: formatMinutesToHHMM(covStart),
        durationMinutes: covStart - cursor
      });
    }
    cursor = Math.max(cursor, covEnd);
  }
  if (cursor < closeMin) {
    uncovered.push({
      startTime: formatMinutesToHHMM(cursor),
      endTime: formatMinutesToHHMM(closeMin),
      durationMinutes: closeMin - cursor
    });
  }

  return uncovered;
}

/**
 * Computes shift overlap in minutes between two shifts [startA..endA] and [startB..endB].
 */
export function computeShiftOverlapMinutes(startA, endA, startB, endB) {
  const sA = parseTimeToMinutes(startA);
  const eARaw = parseTimeToMinutes(endA);
  const sB = parseTimeToMinutes(startB);
  const eBRaw = parseTimeToMinutes(endB);
  if (sA === null || eARaw === null || sB === null || eBRaw === null) return 0;
  if (sA === eARaw || sB === eBRaw) return 0;

  const eA = eARaw > sA ? eARaw : eARaw + 1440;
  const eB = eBRaw > sB ? eBRaw : eBRaw + 1440;

  let totalOverlap = 0;
  for (const offset of [-1440, 0, 1440]) {
    const start = Math.max(sA, sB + offset);
    const end = Math.min(eA, eB + offset);
    if (end > start) totalOverlap += end - start;
  }
  return Math.min(eA - sA, eB - sB, totalOverlap);
}

function getSlotActiveDaysInOperatingWeek(slot, operatingDaysPerWeek = 7) {
  const opDays = Math.min(7, Math.max(1, Number(operatingDaysPerWeek) || 7));
  const { workDaysPerWeek } = resolveSlotLegalScheduleParams(slot);
  return Math.min(opDays, workDaysPerWeek);
}

function normalizeChecklistTemplate(raw, idx) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawTasks = readField(src, 'tasks', 'items', null);
  const explicitCount = readField(src, 'tasksCount', 'items_count', undefined);
  const tasksCount =
    explicitCount !== undefined && Number.isFinite(Number(explicitCount))
      ? Math.max(0, Number(explicitCount))
      : Array.isArray(rawTasks)
        ? rawTasks.length
        : 1;

  const rawCargoIds = readField(src, 'cargoIds', 'cargo_ids', null);
  const cargoIds = Array.isArray(rawCargoIds)
    ? rawCargoIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];

  const rawRespIds = readField(src, 'responsibleIds', 'responsible_ids', null);
  const responsibleIds = Array.isArray(rawRespIds)
    ? rawRespIds.map((id) => String(id || '').trim()).filter(Boolean)
    : [];

  return {
    id: String(src.id || `tpl-${idx + 1}`),
    title: String(readField(src, 'title', 'name', `Checklist ${idx + 1}`)).trim(),
    sectorId: readField(src, 'sectorId', 'sector_id', null)
      ? String(readField(src, 'sectorId', 'sector_id', '')).trim()
      : null,
    sectorName: readField(src, 'sectorName', 'sector_name', null)
      ? String(readField(src, 'sectorName', 'sector_name', '')).trim()
      : null,
    cargoId: readField(src, 'cargoId', 'cargo_id', null)
      ? String(readField(src, 'cargoId', 'cargo_id', '')).trim()
      : null,
    cargoIds,
    cargoName: readField(src, 'cargoName', 'cargo_name', null)
      ? String(readField(src, 'cargoName', 'cargo_name', '')).trim()
      : null,
    profileId: readField(src, 'profileId', 'profile_id', null)
      ? String(readField(src, 'profileId', 'profile_id', '')).trim()
      : null,
    responsibleIds,
    slotId: readField(src, 'slotId', 'slot_id', null)
      ? String(readField(src, 'slotId', 'slot_id', '')).trim()
      : null,
    tasksCount,
    isActive: readField(src, 'isActive', 'is_active', true) !== false
  };
}

/**
 * Headcount Sizing, Sector Operating Hours, 5x2 Active Capacity & Operational Mind-Map / Hiring Roadmap Summary.
 */
export function buildWorkforceRoadmapSummary({
  tenantId = null,
  slots = [],
  sectorOperatingHours = [],
  checklistTemplates = [],
  operatingDaysPerWeek = undefined,
  closedWeekdays = undefined,
  fixedDsrWeekday = undefined,
  includeNightShiftInTotal = false
} = {}) {
  const normalizedSlots = (Array.isArray(slots) ? slots : []).map((s, idx) =>
    normalizeWorkforceSlot(s, idx)
  );
  const resolvedTenantId =
    tenantId || (normalizedSlots[0] ? normalizedSlots[0].tenantId : null);

  const explicitClosedList = normalizeWeekdayList(closedWeekdays);
  const explicitFixedDsr = normalizeSingleWeekday(fixedDsrWeekday);
  const effectiveClosedWeekdays =
    explicitClosedList.length > 0
      ? explicitClosedList
      : explicitFixedDsr && closedWeekdays === undefined
        ? [explicitFixedDsr]
        : [];
  const maxOpenDaysFromClosed =
    effectiveClosedWeekdays.length > 0
      ? Math.max(1, 7 - effectiveClosedWeekdays.length)
      : 7;
  const hasExplicitTopOpDays =
    operatingDaysPerWeek !== undefined &&
    operatingDaysPerWeek !== null &&
    Number(operatingDaysPerWeek) > 0;
  const defaultOperatingDaysPerWeek = hasExplicitTopOpDays
    ? Math.min(7, Math.max(1, Number(operatingDaysPerWeek)))
    : maxOpenDaysFromClosed;
  const resolvedFixedDsrWeekday =
    explicitFixedDsr ||
    (effectiveClosedWeekdays.length > 0 ? effectiveClosedWeekdays[0] : null);

  const activeStructureSlots = normalizedSlots.filter((s) => s.status !== 'inactive');
  const hiredSlots = activeStructureSlots.filter((s) => s.status === 'hired');
  const openVacancySlots = activeStructureSlots.filter((s) => s.status === 'open_vacancy');
  const onLeaveSlots = activeStructureSlots.filter((s) => s.status === 'on_leave');
  const inactiveSlots = normalizedSlots.filter((s) => s.status === 'inactive');

  const urgentVacanciesCount = openVacancySlots.filter((s) => s.urgency === 'urgent').length;
  const highVacanciesCount = openVacancySlots.filter((s) => s.urgency === 'high').length;
  const normalVacanciesCount =
    openVacancySlots.length - urgentVacanciesCount - highVacanciesCount;

  const targetHeadcount = activeStructureSlots.length;
  const hiredCount = hiredSlots.length;
  const openVacanciesCount = openVacancySlots.length;
  const occupancyRatePercent =
    targetHeadcount > 0 ? round2((hiredCount / targetHeadcount) * 100) : 0;

  // Map sector operating windows by sectorId and normalized sectorName
  const sectorWindowMap = new Map();
  for (const rawWin of Array.isArray(sectorOperatingHours) ? sectorOperatingHours : []) {
    if (!rawWin || typeof rawWin !== 'object') continue;
    const secId = String(readField(rawWin, 'sectorId', 'sector_id', '') || rawWin.id || '').trim();
    const secName = String(readField(rawWin, 'sectorName', 'sector_name', '') || rawWin.name || '').trim();
    const rawOpDaysArr = readField(rawWin, 'operatingDays', 'operating_days', null);
    const rawWinClosedArr = normalizeWeekdayList(
      readField(rawWin, 'closedWeekdays', 'closed_weekdays', null)
    );
    const derivedOpDaysRaw =
      readField(rawWin, 'operatingDaysPerWeek', 'operating_days_per_week', undefined) ??
      (Array.isArray(rawOpDaysArr) && rawOpDaysArr.length > 0
        ? rawOpDaysArr.length
        : rawWinClosedArr.length > 0
          ? Math.max(1, 7 - rawWinClosedArr.length)
          : defaultOperatingDaysPerWeek);
    let resolvedSecOpDays = Math.min(7, Math.max(1, Number(derivedOpDaysRaw) || defaultOperatingDaysPerWeek));
    if (effectiveClosedWeekdays.length > 0) {
      resolvedSecOpDays = Math.min(resolvedSecOpDays, maxOpenDaysFromClosed);
    }
    if (hasExplicitTopOpDays) {
      resolvedSecOpDays = Math.min(resolvedSecOpDays, defaultOperatingDaysPerWeek);
    }
    const derivedMinReq =
      readField(rawWin, 'minRequiredActivePerDay', 'min_required_active_per_day', undefined) ??
      readField(rawWin, 'minActiveHeadcount', 'min_active_headcount', 1);

    const entry = {
      sectorId: secId,
      sectorName: secName,
      openTime: normalizeTimeHHMM(readField(rawWin, 'openTime', 'open_time', '11:00'), '11:00'),
      closeTime: normalizeTimeHHMM(readField(rawWin, 'closeTime', 'close_time', '23:00'), '23:00'),
      operatingDaysPerWeek: resolvedSecOpDays,
      minRequiredActivePerDay: Math.max(1, Number(derivedMinReq) || 1)
    };
    if (secId) sectorWindowMap.set(`id:${secId}`, entry);
    if (secName) sectorWindowMap.set(`name:${normalizeTextKey(secName)}`, entry);
  }

  // Group structure slots by sector
  const sectorGroups = new Map();
  for (const slot of activeStructureSlots) {
    const groupKey = slot.sectorId || `name:${normalizeTextKey(slot.sectorName)}`;
    if (!sectorGroups.has(groupKey)) {
      sectorGroups.set(groupKey, {
        sectorId: slot.sectorId,
        sectorName: slot.sectorName,
        slots: []
      });
    }
    sectorGroups.get(groupKey).slots.push(slot);
  }

  let targetEffectiveDailyActiveTotal = 0;
  let hiredEffectiveDailyActiveTotal = 0;
  const sectorsSummary = [];
  const sectorsNeedingExternalRelief = [];

  for (const group of sectorGroups.values()) {
    const matchedWin =
      sectorWindowMap.get(`id:${group.sectorId}`) ||
      sectorWindowMap.get(`name:${normalizeTextKey(group.sectorName)}`);

    // Infer default sector operating window from its target slots if not explicitly provided
    let inferredOpen = '11:00';
    let inferredClose = '23:00';
    if (!matchedWin && group.slots.length > 0) {
      let minStart = Infinity;
      let maxEnd = -Infinity;
      for (const s of group.slots) {
        const st = parseTimeToMinutes(s.contractualStartTime);
        const en = parseTimeToMinutes(s.contractualEndTime);
        if (st !== null && en !== null) {
          const adjEnd = en > st ? en : en + 1440;
          if (st < minStart) minStart = st;
          if (adjEnd > maxEnd) maxEnd = adjEnd;
        }
      }
      if (Number.isFinite(minStart) && Number.isFinite(maxEnd)) {
        inferredOpen = formatMinutesToHHMM(minStart);
        inferredClose = formatMinutesToHHMM(maxEnd);
      }
    }

    const operatingWindow = {
      openTime: matchedWin ? matchedWin.openTime : inferredOpen,
      closeTime: matchedWin ? matchedWin.closeTime : inferredClose,
      operatingDaysPerWeek: matchedWin ? matchedWin.operatingDaysPerWeek : defaultOperatingDaysPerWeek,
      minRequiredActivePerDay: matchedWin ? matchedWin.minRequiredActivePerDay : 1
    };

    const opDays = operatingWindow.operatingDaysPerWeek;
    const secHired = group.slots.filter((s) => s.status === 'hired');
    const secOpen = group.slots.filter((s) => s.status === 'open_vacancy');
    const secUrgent = secOpen.filter((s) => s.urgency === 'urgent');
    const secLeave = group.slots.filter((s) => s.status === 'on_leave');

    const targetWeeklyWorkerDays = group.slots.reduce(
      (acc, s) => acc + getSlotActiveDaysInOperatingWeek(s, opDays),
      0
    );
    const hiredWeeklyWorkerDays = secHired.reduce(
      (acc, s) => acc + getSlotActiveDaysInOperatingWeek(s, opDays),
      0
    );

    const targetEffectiveDailyCapacity = round2(targetWeeklyWorkerDays / opDays);
    const hiredEffectiveDailyCapacity = round2(hiredWeeklyWorkerDays / opDays);

    targetEffectiveDailyActiveTotal += targetWeeklyWorkerDays / opDays;
    hiredEffectiveDailyActiveTotal += hiredWeeklyWorkerDays / opDays;

    const targetMinActivePerDay = Math.floor(targetWeeklyWorkerDays / opDays);
    const hiredMinActivePerDay = Math.floor(hiredWeeklyWorkerDays / opDays);

    // Group by shift inside sector
    const shiftMap = new Map();
    for (const s of group.slots) {
      const shiftKey = `${s.contractualStartTime}-${s.contractualEndTime}`;
      if (!shiftMap.has(shiftKey)) {
        shiftMap.set(shiftKey, {
          shiftKey,
          startTime: s.contractualStartTime,
          endTime: s.contractualEndTime,
          slots: []
        });
      }
      shiftMap.get(shiftKey).slots.push(s);
    }

    const byShift = [];
    let anyShiftLacksOffDayRelief = false;
    for (const sh of shiftMap.values()) {
      const shHired = sh.slots.filter((s) => s.status === 'hired');
      const shOpen = sh.slots.filter((s) => s.status === 'open_vacancy');
      const shUrgent = shOpen.filter((s) => s.urgency === 'urgent');
      const shTargetDays = sh.slots.reduce(
        (acc, s) => acc + getSlotActiveDaysInOperatingWeek(s, opDays),
        0
      );
      const shHiredDays = shHired.reduce(
        (acc, s) => acc + getSlotActiveDaysInOperatingWeek(s, opDays),
        0
      );
      const shTargetMin = Math.floor(shTargetDays / opDays);
      const shHiredMin = Math.floor(shHiredDays / opDays);
      const hasZeroHiredCoverageOnOffDays = shHiredMin === 0;
      if (hasZeroHiredCoverageOnOffDays && shOpen.length > 0) {
        anyShiftLacksOffDayRelief = true;
      }

      byShift.push({
        shiftKey: sh.shiftKey,
        startTime: sh.startTime,
        endTime: sh.endTime,
        targetSlotsCount: sh.slots.length,
        hiredSlotsCount: shHired.length,
        openVacanciesCount: shOpen.length,
        urgentVacanciesCount: shUrgent.length,
        targetEffectiveDailyCapacity: round2(shTargetDays / opDays),
        hiredEffectiveDailyCapacity: round2(shHiredDays / opDays),
        targetMinActivePerDay: shTargetMin,
        hiredMinActivePerDay: shHiredMin,
        hasZeroHiredCoverageOnOffDays
      });
    }

    const uncoveredOperatingWindows = computeUncoveredTimeWindows(
      operatingWindow.openTime,
      operatingWindow.closeTime,
      secHired.map((s) => ({
        startTime: s.contractualStartTime,
        endTime: s.contractualEndTime
      }))
    );

    const bottleneckReasons = [];
    if (hiredMinActivePerDay < operatingWindow.minRequiredActivePerDay) {
      bottleneckReasons.push(
        `Setor ${group.sectorName} possui apenas ${secHired.length} contratado(s) para ${opDays} dias/sem (mínimo ativo nas folgas 5x2 = ${hiredMinActivePerDay} < ${operatingWindow.minRequiredActivePerDay} exigido).`
      );
    }
    if (uncoveredOperatingWindows.length > 0) {
      const winText = uncoveredOperatingWindows
        .map((w) => `${w.startTime}–${w.endTime}`)
        .join(', ');
      bottleneckReasons.push(
        `Janela operacional descoberta no setor ${group.sectorName}: ${winText} devido a ${secOpen.length} vaga(s) em aberto.`
      );
    } else if (anyShiftLacksOffDayRelief) {
      bottleneckReasons.push(
        `Turno específico no setor ${group.sectorName} fica sem revezamento 5x2 próprio por conta de ${secOpen.length} vaga(s) em aberto.`
      );
    }

    const canSustain5x2RotationWithoutExternalRelief =
      hiredMinActivePerDay >= operatingWindow.minRequiredActivePerDay &&
      uncoveredOperatingWindows.length === 0 &&
      !anyShiftLacksOffDayRelief;

    if (!canSustain5x2RotationWithoutExternalRelief) {
      sectorsNeedingExternalRelief.push(group.sectorName);
    }

    sectorsSummary.push({
      sectorId: group.sectorId,
      sectorName: group.sectorName,
      operatingWindow,
      targetSlotsCount: group.slots.length,
      hiredSlotsCount: secHired.length,
      openVacanciesCount: secOpen.length,
      urgentVacanciesCount: secUrgent.length,
      onLeaveSlotsCount: secLeave.length,
      targetEffectiveDailyCapacity,
      hiredEffectiveDailyCapacity,
      targetMinActivePerDay,
      hiredMinActivePerDay,
      canSustain5x2RotationWithoutExternalRelief,
      uncoveredOperatingWindows,
      byShift,
      bottleneckReasons
    });
  }

  // Financial totals (hired vs full target blueprint)
  let hiredBasePayroll = 0;
  let hiredMonthlyOvertimeCost = 0;
  let hiredMonthlyNightShiftCost = 0;
  let hiredEstimatedTotalCompensation = 0;
  let hiredEstimatedTotalCompensationWithNight = 0;
  let targetBasePayroll = 0;
  let targetMonthlyOvertimeCost = 0;
  let targetMonthlyNightShiftCost = 0;
  let targetEstimatedTotalCompensation = 0;
  let targetEstimatedTotalCompensationWithNight = 0;

  for (const slot of activeStructureSlots) {
    const calc = calculateWorkforceSlotHoursAndCost(slot, { includeNightShiftInTotal });
    targetBasePayroll += calc.baseSalary;
    targetMonthlyOvertimeCost += calc.monthlyOvertimeValue;
    targetMonthlyNightShiftCost += calc.monthlyNightShiftAllowanceValue;
    targetEstimatedTotalCompensation += calc.totalEstimatedMonthlyCompensation;
    targetEstimatedTotalCompensationWithNight += calc.totalEstimatedMonthlyCompensationWithNight;
    if (slot.status === 'hired') {
      hiredBasePayroll += calc.baseSalary;
      hiredMonthlyOvertimeCost += calc.monthlyOvertimeValue;
      hiredMonthlyNightShiftCost += calc.monthlyNightShiftAllowanceValue;
      hiredEstimatedTotalCompensation += calc.totalEstimatedMonthlyCompensation;
      hiredEstimatedTotalCompensationWithNight += calc.totalEstimatedMonthlyCompensationWithNight;
    }
  }

  // Checklist coverage mapping across slots (including open_vacancy!)
  const normalizedTemplates = (Array.isArray(checklistTemplates) ? checklistTemplates : [])
    .map(normalizeChecklistTemplate)
    .filter((t) => t.isActive);

  const matchedTemplateIds = new Set();
  const perSlotCoverage = [];
  const openVacancyTasksAtRisk = [];

  for (const slot of activeStructureSlots) {
    const assignedTemplates = [];
    const slotChecklistIdSet = new Set(slot.checklistIds || []);
    for (const tpl of normalizedTemplates) {
      let matchedBy = null;
      if (
        (tpl.slotId && tpl.slotId === slot.id) ||
        slotChecklistIdSet.has(tpl.id)
      ) {
        matchedBy = 'slot';
      } else if (
        slot.profileId &&
        ((tpl.profileId && tpl.profileId === slot.profileId) ||
          tpl.responsibleIds.includes(slot.profileId))
      ) {
        matchedBy = 'profile';
      } else if (
        (slot.cargoId &&
          ((tpl.cargoId && tpl.cargoId === slot.cargoId) ||
            tpl.cargoIds.includes(slot.cargoId))) ||
        (tpl.cargoName &&
          normalizeTextKey(tpl.cargoName) === normalizeTextKey(slot.roleTitle))
      ) {
        matchedBy = 'cargo';
      } else if (
        !tpl.slotId &&
        !tpl.profileId &&
        tpl.responsibleIds.length === 0 &&
        !tpl.cargoId &&
        tpl.cargoIds.length === 0 &&
        !tpl.cargoName &&
        ((tpl.sectorId && tpl.sectorId === slot.sectorId) ||
          (tpl.sectorName &&
            normalizeTextKey(tpl.sectorName) === normalizeTextKey(slot.sectorName)))
      ) {
        matchedBy = 'sector';
      }

      if (matchedBy) {
        matchedTemplateIds.add(tpl.id);
        assignedTemplates.push({
          id: tpl.id,
          title: tpl.title,
          tasksCount: tpl.tasksCount,
          matchedBy
        });
        if (slot.status === 'open_vacancy') {
          openVacancyTasksAtRisk.push({
            slotId: slot.id,
            slotCode: slot.slotCode || slot.id,
            roleTitle: slot.roleTitle,
            sectorName: slot.sectorName,
            urgency: slot.urgency || 'normal',
            templateId: tpl.id,
            templateTitle: tpl.title,
            tasksCount: tpl.tasksCount
          });
        }
      }
    }

    const totalTasksCount = assignedTemplates.reduce((acc, t) => acc + t.tasksCount, 0);
    perSlotCoverage.push({
      slotId: slot.id,
      slotCode: slot.slotCode || slot.id,
      roleTitle: slot.roleTitle,
      collaboratorName: slot.collaboratorName || null,
      sectorId: slot.sectorId,
      sectorName: slot.sectorName,
      cargoId: slot.cargoId || null,
      status: slot.status,
      urgency: slot.urgency || null,
      assignedTemplates,
      totalTasksCount,
      needsInterimCoverage: slot.status === 'open_vacancy' || slot.status === 'on_leave'
    });
  }

  const unassignedTemplates = normalizedTemplates
    .filter((t) => !matchedTemplateIds.has(t.id))
    .map((t) => ({ id: t.id, title: t.title, tasksCount: t.tasksCount }));

  const tasksAssignedToOpenVacanciesCount = openVacancyTasksAtRisk.reduce(
    (acc, item) => acc + item.tasksCount,
    0
  );

  // Hiring Roadmap Queue prioritized by urgency -> blocks 5x2 rotation -> waiting checklist tasks
  const urgencyRank = { urgent: 3, high: 2, normal: 1 };
  const sectorSummaryById = new Map(sectorsSummary.map((s) => [s.sectorId, s]));
  const slotCoverageById = new Map(perSlotCoverage.map((c) => [c.slotId, c]));

  const hiringRoadmapQueue = openVacancySlots
    .map((slot) => {
      const secSum = sectorSummaryById.get(slot.sectorId);
      const cov = slotCoverageById.get(slot.id);
      const urg = slot.urgency || 'normal';
      return {
        slotId: slot.id,
        slotCode: slot.slotCode || slot.id,
        roleTitle: slot.roleTitle,
        sectorId: slot.sectorId,
        sectorName: slot.sectorName,
        shiftWindow: `${slot.contractualStartTime}–${slot.contractualEndTime}`,
        urgency: urg,
        tasksWaitingCount: cov ? cov.totalTasksCount : 0,
        blocksSector5x2Rotation: secSum
          ? !secSum.canSustain5x2RotationWithoutExternalRelief
          : false
      };
    })
    .sort((a, b) => {
      const uDiff = (urgencyRank[b.urgency] || 0) - (urgencyRank[a.urgency] || 0);
      if (uDiff !== 0) return uDiff;
      if (a.blocksSector5x2Rotation !== b.blocksSector5x2Rotation) {
        return a.blocksSector5x2Rotation ? -1 : 1;
      }
      if (b.tasksWaitingCount !== a.tasksWaitingCount) {
        return b.tasksWaitingCount - a.tasksWaitingCount;
      }
      return a.slotCode.localeCompare(b.slotCode);
    });

  // Build hierarchical Mind-Map tree: Company -> Sector -> Shift -> Slot -> Checklists
  const mindMapSectorNodes = sectorsSummary.map((sec) => {
    const secSlots = activeStructureSlots.filter((s) => s.sectorId === sec.sectorId);
    const shiftNodes = sec.byShift.map((sh) => {
      const shSlots = secSlots.filter(
        (s) => `${s.contractualStartTime}-${s.contractualEndTime}` === sh.shiftKey
      );
      const slotNodes = shSlots.map((slot) => {
        const cov = slotCoverageById.get(slot.id);
        const checklistNodes = (cov ? cov.assignedTemplates : []).map((tpl) => ({
          id: `mm-chk-${slot.id}-${tpl.id}`,
          kind: 'checklist',
          label: tpl.title,
          sublabel: `${tpl.tasksCount} tarefa(s)`,
          status: slot.status === 'open_vacancy' ? 'warning' : 'healthy',
          metrics: { tasksCount: tpl.tasksCount },
          children: []
        }));

        return {
          id: `mm-slot-${slot.id}`,
          kind: 'slot',
          label:
            slot.status === 'open_vacancy'
              ? `${slot.slotCode} • ${slot.roleTitle} (Vaga em Aberto)`
              : `${slot.slotCode} • ${slot.roleTitle} — ${slot.collaboratorName || 'Contratado'}`,
          sublabel: `${slot.contractualStartTime}–${slot.contractualEndTime} (${slot.regime})`,
          status: slot.status,
          urgency: slot.urgency || null,
          metrics: {
            tasksCount: cov ? cov.totalTasksCount : 0,
            needsInterimCoverage: Boolean(cov?.needsInterimCoverage)
          },
          children: checklistNodes
        };
      });

      return {
        id: `mm-shift-${sec.sectorId}-${sh.shiftKey}`,
        kind: 'shift',
        label: `Turno ${sh.startTime}–${sh.endTime}`,
        sublabel: `${sh.hiredSlotsCount}/${sh.targetSlotsCount} contratado(s)`,
        status: sh.openVacanciesCount > 0 ? 'warning' : 'healthy',
        metrics: {
          targetSlotsCount: sh.targetSlotsCount,
          hiredSlotsCount: sh.hiredSlotsCount,
          openVacanciesCount: sh.openVacanciesCount
        },
        children: slotNodes
      };
    });

    return {
      id: `mm-sector-${sec.sectorId}`,
      kind: 'sector',
      label: sec.sectorName,
      sublabel: `${sec.hiredSlotsCount}/${sec.targetSlotsCount} ativo(s) • Janela ${sec.operatingWindow.openTime}–${sec.operatingWindow.closeTime}`,
      status: !sec.canSustain5x2RotationWithoutExternalRelief
        ? 'critical'
        : sec.openVacanciesCount > 0
          ? 'warning'
          : 'healthy',
      metrics: {
        targetSlotsCount: sec.targetSlotsCount,
        hiredSlotsCount: sec.hiredSlotsCount,
        openVacanciesCount: sec.openVacanciesCount,
        canSustain5x2Rotation: sec.canSustain5x2RotationWithoutExternalRelief
      },
      children: shiftNodes
    };
  });

  const mindMapRoot = {
    id: `mm-company-${resolvedTenantId || 'tenant'}`,
    kind: 'company',
    label: 'Quadro Operacional & Mapa Mental de Contratação',
    sublabel: `${hiredCount}/${targetHeadcount} preenchido(s) • ${openVacanciesCount} vaga(s) em aberto`,
    status:
      urgentVacanciesCount > 0
        ? 'critical'
        : openVacanciesCount > 0
          ? 'warning'
          : 'healthy',
    metrics: {
      targetHeadcount,
      hiredCount,
      openVacanciesCount,
      urgentVacanciesCount,
      occupancyRatePercent
    },
    children: mindMapSectorNodes
  };

  const effectiveOperatingDaysPerWeek = hasExplicitTopOpDays
    ? defaultOperatingDaysPerWeek
    : effectiveClosedWeekdays.length > 0
      ? maxOpenDaysFromClosed
      : sectorsSummary.length > 0
        ? Math.max(...sectorsSummary.map((s) => s.operatingWindow.operatingDaysPerWeek))
        : 7;

  // When operatingDaysPerWeek === 6 (e.g. Sunday closed), each 5x2 employee works 5 out of 6 open days = 83.33%
  const computedFiveByTwoActiveRatio = Math.min(1, 5 / Math.max(1, effectiveOperatingDaysPerWeek));

  return {
    tenantId: resolvedTenantId,
    targetHeadcount,
    hiredCount,
    openVacanciesCount,
    urgentVacanciesCount,
    highVacanciesCount,
    normalVacanciesCount,
    onLeaveCount: onLeaveSlots.length,
    inactiveCount: inactiveSlots.length,
    occupancyRatePercent,
    fiveByTwoActiveRatio: round4(computedFiveByTwoActiveRatio),
    fiveByTwoActivePercent: round2(computedFiveByTwoActiveRatio * 100),
    effectiveOperatingDaysPerWeek,
    closedWeekdays: [...effectiveClosedWeekdays],
    fixedDsrWeekday: resolvedFixedDsrWeekday,
    targetEffectiveDailyActiveTotal: round2(targetEffectiveDailyActiveTotal),
    hiredEffectiveDailyActiveTotal: round2(hiredEffectiveDailyActiveTotal),
    financialTotals: {
      hiredBasePayroll: round2(hiredBasePayroll),
      hiredMonthlyOvertimeCost: round2(hiredMonthlyOvertimeCost),
      hiredMonthlyNightShiftCost: round2(hiredMonthlyNightShiftCost),
      hiredEstimatedTotalCompensation: round2(hiredEstimatedTotalCompensation),
      hiredEstimatedTotalCompensationWithNight: round2(hiredEstimatedTotalCompensationWithNight),
      targetBasePayroll: round2(targetBasePayroll),
      targetMonthlyOvertimeCost: round2(targetMonthlyOvertimeCost),
      targetMonthlyNightShiftCost: round2(targetMonthlyNightShiftCost),
      targetEstimatedTotalCompensation: round2(targetEstimatedTotalCompensation),
      targetEstimatedTotalCompensationWithNight: round2(targetEstimatedTotalCompensationWithNight)
    },
    sectors: sectorsSummary,
    sectorsNeedingExternalRelief,
    checklistCoverage: {
      perSlot: perSlotCoverage,
      openVacancyTasksAtRisk,
      totalTemplatesMapped: matchedTemplateIds.size,
      totalTasksMapped: perSlotCoverage.reduce((acc, s) => acc + s.totalTasksCount, 0),
      tasksAssignedToOpenVacanciesCount,
      unassignedTemplates
    },
    hiringRoadmapQueue,
    mindMapRoot
  };
}

// ============================================================================
// MONTHLY SCHEDULE STRUCTURE & MANIPULATION TOOLKIT ('YYYY-MM')
// ============================================================================

export function isWorkCellState(state) {
  return state === 'work' || state === 'cover';
}

export function isOffCellState(state) {
  return state === 'off' || state === 'dsr';
}

export function isUnavailableForCoverState(state) {
  return state === 'off' || state === 'dsr' || state === 'vacation' || state === 'absence';
}

/**
 * Generates UTC-deterministic calendar metadata for every day in 'YYYY-MM'.
 */
export function buildMonthCalendarDays(yearMonth) {
  const clean = String(yearMonth ?? '').trim();
  const match = clean.match(YEAR_MONTH_RE);
  if (!match) {
    throw new Error(`Formato yearMonth inválido "${yearMonth}". Use 'YYYY-MM'.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]); // 1..12
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const days = [];

  for (let d = 1; d <= daysInMonth; d++) {
    const dt = new Date(Date.UTC(year, month - 1, d));
    const dayOfWeek = dt.getUTCDay(); // 0=Sun..6=Sat
    const weekdayKey = WEEKDAY_KEYS_BY_UTC_DAY[dayOfWeek];
    const dateISO = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    days.push({
      dateISO,
      dayOfMonth: d,
      dayOfWeek,
      weekdayKey,
      isWeekend: dayOfWeek === 0 || dayOfWeek === 6
    });
  }
  return days;
}

function buildSlotSnapshot(rawSlot, idx = 0) {
  const s = normalizeWorkforceSlot(rawSlot, idx);
  return {
    id: s.id,
    slotCode: s.slotCode || String(idx + 1).padStart(2, '0'),
    sectorId: s.sectorId,
    sectorName: s.sectorName,
    cargoId: s.cargoId || null,
    roleTitle: s.roleTitle,
    status: s.status,
    collaboratorName: s.collaboratorName || null,
    regime: s.regime,
    contractualStartTime: s.contractualStartTime,
    contractualEndTime: s.contractualEndTime,
    breakMinutes: s.breakMinutes ?? 0,
    isLeadership: Boolean(s.isLeadership),
    criticalRoleGroup: s.criticalRoleGroup || null,
    roleAffinityGroup: s.roleAffinityGroup || null
  };
}

function makeUnsetDayCell(slotId, dateISO) {
  return {
    slotId,
    dateISO,
    state: 'unset',
    customStartTime: null,
    customEndTime: null,
    customBreakMinutes: null,
    coveredBySlotId: null,
    coversForSlotIds: [],
    notes: ''
  };
}

/**
 * Creates a clean, empty-by-default MonthlyWorkforceSchedule ('draft_empty') ready for UI manipulation.
 */
export function createEmptyMonthSchedule({
  tenantId = 'tenant-default',
  unitId = null,
  yearMonth,
  slots = []
} = {}) {
  const days = buildMonthCalendarDays(yearMonth);
  const normalizedSlots = (Array.isArray(slots) ? slots : []).map((s, idx) =>
    normalizeWorkforceSlot(s, idx)
  );

  const resolvedTenantId =
    String(tenantId || normalizedSlots[0]?.tenantId || 'tenant-default').trim();
  const resolvedUnitId =
    unitId !== undefined && unitId !== null
      ? String(unitId).trim() || null
      : normalizedSlots[0]?.unitId || null;

  const slotOrder = [];
  const slotSnapshots = {};
  const cells = {};

  normalizedSlots.forEach((slot, idx) => {
    slotOrder.push(slot.id);
    slotSnapshots[slot.id] = buildSlotSnapshot(slot, idx);
    const row = {};
    for (const day of days) {
      row[day.dateISO] = makeUnsetDayCell(slot.id, day.dateISO);
    }
    cells[slot.id] = row;
  });

  return {
    tenantId: resolvedTenantId,
    unitId: resolvedUnitId,
    yearMonth: String(yearMonth).trim(),
    status: 'draft_empty',
    days,
    slotOrder,
    slotSnapshots,
    cells,
    simulationSummary: null
  };
}

/**
 * Hydrates a MonthlyWorkforceSchedule from a persisted `hr_monthly_schedules` DB JSONB record,
 * keeping empty cells as `'unset'` and reconciling bidirectional relief links.
 */
export function hydrateMonthSchedule({
  tenantId = 'tenant-default',
  unitId = null,
  yearMonth,
  slots = [],
  savedCells = null,
  savedStatus = null
} = {}) {
  const base = createEmptyMonthSchedule({ tenantId, unitId, yearMonth, slots });
  if (!savedCells || typeof savedCells !== 'object') {
    return base;
  }

  const nextCells = cloneScheduleCells(base);
  const validDates = new Set(base.days.map((d) => d.dateISO));

  for (const [sId, rawRow] of Object.entries(savedCells)) {
    if (!rawRow || typeof rawRow !== 'object') continue;
    if (!nextCells[sId]) {
      nextCells[sId] = {};
      for (const d of base.days) {
        nextCells[sId][d.dateISO] = makeUnsetDayCell(sId, d.dateISO);
      }
      if (!base.slotOrder.includes(sId)) {
        base.slotOrder.push(sId);
      }
    }

    for (const [dIso, rawCell] of Object.entries(rawRow)) {
      if (!validDates.has(dIso) || !rawCell || typeof rawCell !== 'object') continue;
      const stRaw = String(rawCell.state || 'unset').trim();
      const state = VALID_CELL_STATES.has(stRaw) ? stRaw : 'unset';
      const cStart = readField(rawCell, 'customStartTime', 'startTime', null);
      const cEnd = readField(rawCell, 'customEndTime', 'endTime', null);
      const cBrk = readField(rawCell, 'customBreakMinutes', 'breakMinutes', null);
      const covBy = readField(rawCell, 'coveredBySlotId', 'covered_by_slot_id', null);

      nextCells[sId][dIso] = {
        slotId: sId,
        dateISO: dIso,
        state,
        customStartTime: cStart ? normalizeTimeHHMM(cStart, '') || null : null,
        customEndTime: cEnd ? normalizeTimeHHMM(cEnd, '') || null : null,
        customBreakMinutes:
          cBrk !== null && cBrk !== undefined && Number.isFinite(Number(cBrk))
            ? Math.max(0, Number(cBrk))
            : null,
        coveredBySlotId: covBy ? String(covBy).trim() || null : null,
        coversForSlotIds: [],
        notes: String(rawCell.notes ?? '')
      };
    }
  }

  for (const d of base.days) {
    reconcileDateReliefLinksInPlace(nextCells, d.dateISO);
  }

  const normalizedSavedStatus =
    savedStatus === 'published'
      ? 'published'
      : savedStatus === 'simulated'
        ? 'simulated'
        : null;

  const derived = computeDerivedScheduleStatus(nextCells, normalizedSavedStatus || 'draft_empty');
  return {
    ...base,
    cells: nextCells,
    status:
      derived === 'draft_empty'
        ? 'draft_empty'
        : normalizedSavedStatus || derived
  };
}

/**
 * Safely reads a cell from a MonthlyWorkforceSchedule without mutating it.
 */
export function getDayCell(schedule, slotId, dateISO) {
  const existing = schedule?.cells?.[slotId]?.[dateISO];
  if (existing) {
    return {
      ...existing,
      coversForSlotIds: Array.isArray(existing.coversForSlotIds)
        ? [...existing.coversForSlotIds]
        : []
    };
  }
  return makeUnsetDayCell(slotId, dateISO);
}

function cloneScheduleCells(schedule) {
  const nextCells = {};
  for (const [sId, row] of Object.entries(schedule.cells || {})) {
    const nextRow = {};
    for (const [dIso, cell] of Object.entries(row || {})) {
      nextRow[dIso] = {
        ...cell,
        coversForSlotIds: Array.isArray(cell.coversForSlotIds)
          ? [...cell.coversForSlotIds]
          : []
      };
    }
    nextCells[sId] = nextRow;
  }
  return nextCells;
}

function computeDerivedScheduleStatus(cells, currentStatus) {
  let hasNonUnset = false;
  for (const row of Object.values(cells)) {
    for (const cell of Object.values(row)) {
      if (
        cell.state !== 'unset' ||
        cell.coveredBySlotId ||
        (cell.coversForSlotIds && cell.coversForSlotIds.length > 0) ||
        cell.customStartTime ||
        cell.customEndTime ||
        cell.notes
      ) {
        hasNonUnset = true;
        break;
      }
    }
    if (hasNonUnset) break;
  }
  if (!hasNonUnset) return 'draft_empty';
  if (currentStatus === 'published') return 'published';
  return 'draft_editing';
}

/**
 * Reconciles bidirectional relief links (`coveredBySlotId` <-> `coversForSlotIds`) on a specific date
 * so there are never stale, dangling, self-covering, or unavailable-cover links.
 */
function reconcileDateReliefLinksInPlace(cells, dateISO) {
  const slotIds = Object.keys(cells);

  // Reset coversForSlotIds on dateISO and rebuild from valid coveredBySlotId references
  for (const sId of slotIds) {
    if (!cells[sId]?.[dateISO]) continue;
    cells[sId][dateISO].coversForSlotIds = [];
  }

  for (const sId of slotIds) {
    const cell = cells[sId]?.[dateISO];
    if (!cell || !cell.coveredBySlotId) continue;

    // Only off/dsr/vacation/absence cells should hold coveredBySlotId
    if (!isUnavailableForCoverState(cell.state)) {
      cell.coveredBySlotId = null;
      continue;
    }

    const coverId = cell.coveredBySlotId;
    const coverCell = cells[coverId]?.[dateISO];
    if (!coverCell || coverId === sId || isUnavailableForCoverState(coverCell.state)) {
      cell.coveredBySlotId = null;
      continue;
    }

    if (!coverCell.coversForSlotIds.includes(sId)) {
      coverCell.coversForSlotIds.push(sId);
    }
  }
}

/**
 * Pure immutable update of a single `(slotId, dateISO)` cell with automatic relief-link integrity.
 */
export function setDayCell(schedule, slotId, dateISO, patch = {}) {
  if (!schedule || typeof schedule !== 'object') {
    throw new Error('schedule válido é obrigatório em setDayCell.');
  }
  const cleanSlotId = String(slotId ?? '').trim();
  const cleanDate = String(dateISO ?? '').trim();
  if (!cleanSlotId || !ISO_DATE_RE.test(cleanDate)) {
    return schedule;
  }

  const validDates = new Set((schedule.days || []).map((d) => d.dateISO));
  if (validDates.size > 0 && !validDates.has(cleanDate)) {
    return schedule;
  }

  const nextCells = cloneScheduleCells(schedule);
  if (!nextCells[cleanSlotId]) {
    nextCells[cleanSlotId] = {};
    for (const d of schedule.days || []) {
      nextCells[cleanSlotId][d.dateISO] = makeUnsetDayCell(cleanSlotId, d.dateISO);
    }
  }

  const prevCell = nextCells[cleanSlotId][cleanDate] || makeUnsetDayCell(cleanSlotId, cleanDate);
  const nextState =
    patch.state && VALID_CELL_STATES.has(patch.state) ? patch.state : prevCell.state;

  const nextCoveredBy =
    patch.coveredBySlotId !== undefined
      ? patch.coveredBySlotId
        ? String(patch.coveredBySlotId).trim()
        : null
      : prevCell.coveredBySlotId;

  nextCells[cleanSlotId][cleanDate] = {
    ...prevCell,
    slotId: cleanSlotId,
    dateISO: cleanDate,
    state: nextState,
    customStartTime:
      patch.customStartTime !== undefined ? patch.customStartTime || null : prevCell.customStartTime,
    customEndTime:
      patch.customEndTime !== undefined ? patch.customEndTime || null : prevCell.customEndTime,
    customBreakMinutes:
      patch.customBreakMinutes !== undefined
        ? patch.customBreakMinutes !== null && Number.isFinite(Number(patch.customBreakMinutes))
          ? Math.max(0, Number(patch.customBreakMinutes))
          : null
        : prevCell.customBreakMinutes,
    coveredBySlotId: nextState === 'unset' || isWorkCellState(nextState) ? null : nextCoveredBy,
    notes: patch.notes !== undefined ? String(patch.notes ?? '') : prevCell.notes
  };

  reconcileDateReliefLinksInPlace(nextCells, cleanDate);

  const nextSlotOrder = schedule.slotOrder.includes(cleanSlotId)
    ? [...schedule.slotOrder]
    : [...schedule.slotOrder, cleanSlotId];

  return {
    ...schedule,
    slotOrder: nextSlotOrder,
    cells: nextCells,
    status: computeDerivedScheduleStatus(nextCells, schedule.status)
  };
}

function areSectorsCompatible(slotA, slotB) {
  if (!slotA || !slotB) return false;
  if (slotA.sectorId && slotB.sectorId && slotA.sectorId === slotB.sectorId) return true;
  const normA = normalizeTextKey(slotA.sectorName);
  const normB = normalizeTextKey(slotB.sectorName);
  return Boolean(normA && normB && normA === normB);
}

function buildEffectiveSlotsLookup(schedule, explicitSlots) {
  const map = new Map();
  for (const [sId, snap] of Object.entries(schedule?.slotSnapshots || {})) {
    map.set(sId, snap);
  }
  if (Array.isArray(explicitSlots)) {
    explicitSlots.forEach((raw, idx) => {
      const snap = buildSlotSnapshot(raw, idx);
      map.set(snap.id, snap);
    });
  }
  return map;
}

/**
 * Pure validated assignment of off-day relief (`quem cobre a folga de quem`).
 * Checks that `coveringSlotId` is not off/unavailable on `dateISO` and validates sector compatibility.
 * Passing `coveringSlotId = null` or `''` cleanly removes relief coverage for `(offSlotId, dateISO)`.
 */
export function assignOffDayRelief(
  schedule,
  dateISO,
  offSlotId,
  coveringSlotId,
  options = {}
) {
  const cleanDate = String(dateISO ?? '').trim();
  const cleanOffId = String(offSlotId ?? '').trim();
  const cleanCoverId = coveringSlotId ? String(coveringSlotId).trim() : '';

  const validDates = new Set((schedule?.days || []).map((d) => d.dateISO));
  if (!ISO_DATE_RE.test(cleanDate) || (validDates.size > 0 && !validDates.has(cleanDate))) {
    return {
      ok: false,
      schedule,
      errorCode: 'INVALID_DATE',
      errorMessage: `Data "${dateISO}" fora da competência ${schedule?.yearMonth || ''}.`,
      warnings: []
    };
  }

  const slotsLookup = buildEffectiveSlotsLookup(schedule, options.slots);
  const offSlot = slotsLookup.get(cleanOffId);
  if (!offSlot && !schedule?.cells?.[cleanOffId]) {
    return {
      ok: false,
      schedule,
      errorCode: 'OFF_SLOT_NOT_FOUND',
      errorMessage: `Posição de folga "${cleanOffId}" não encontrada na escala.`,
      warnings: []
    };
  }

  // Unassign / clear relief when coveringSlotId is null or empty
  if (!cleanCoverId) {
    const nextSchedule = setDayCell(schedule, cleanOffId, cleanDate, { coveredBySlotId: null });
    return {
      ok: true,
      schedule: nextSchedule,
      errorCode: null,
      errorMessage: null,
      warnings: []
    };
  }

  if (cleanOffId === cleanCoverId) {
    return {
      ok: false,
      schedule,
      errorCode: 'SELF_COVERAGE_NOT_ALLOWED',
      errorMessage: 'Um colaborador não pode cobrir a própria folga.',
      warnings: []
    };
  }

  const coveringSlot = slotsLookup.get(cleanCoverId);
  if (!coveringSlot && !schedule?.cells?.[cleanCoverId]) {
    return {
      ok: false,
      schedule,
      errorCode: 'COVERING_SLOT_NOT_FOUND',
      errorMessage: `Posição de cobertura "${cleanCoverId}" não encontrada na escala.`,
      warnings: []
    };
  }

  if (
    coveringSlot &&
    (coveringSlot.status === 'inactive' || coveringSlot.status === 'on_leave')
  ) {
    return {
      ok: false,
      schedule,
      errorCode: 'COVERING_SLOT_INACTIVE_OR_LEAVE',
      errorMessage: `${coveringSlot.collaboratorName || coveringSlot.roleTitle} está inativo ou afastado e não pode cobrir folgas.`,
      warnings: []
    };
  }

  const allowOpenVacancyCover = options.allowOpenVacancyCover === true;
  if (coveringSlot && coveringSlot.status === 'open_vacancy' && !allowOpenVacancyCover) {
    return {
      ok: false,
      schedule,
      errorCode: 'COVERING_SLOT_OPEN_VACANCY',
      errorMessage: `A posição "${coveringSlot.roleTitle}" ainda é uma Vaga em Aberto (não contratada) e não pode cobrir folgas reais sem habilitação de simulação.`,
      warnings: []
    };
  }

  const coveringCell = getDayCell(schedule, cleanCoverId, cleanDate);
  if (isUnavailableForCoverState(coveringCell.state)) {
    return {
      ok: false,
      schedule,
      errorCode: 'COVERING_SLOT_IS_OFF',
      errorMessage: `${coveringSlot?.collaboratorName || coveringSlot?.roleTitle || cleanCoverId} também está em "${coveringCell.state}" no dia ${cleanDate} e não pode cobrir a folga.`,
      warnings: []
    };
  }

  const allowCrossSector = options.allowCrossSector === true;
  const warnings = [];
  if (offSlot && coveringSlot && !areSectorsCompatible(offSlot, coveringSlot)) {
    if (!allowCrossSector) {
      return {
        ok: false,
        schedule,
        errorCode: 'SECTOR_MISMATCH',
        errorMessage: `Incompatibilidade de setor: ${offSlot.sectorName} ≠ ${coveringSlot.sectorName}. Habilite cobertura entre setores se desejar forçar.`,
        warnings: []
      };
    }
    warnings.push(
      `Cobertura cruzada entre setores (${coveringSlot.sectorName} cobrindo ${offSlot.sectorName}).`
    );
  }

  if (coveringSlot && coveringSlot.status === 'open_vacancy') {
    warnings.push(
      `Cobertura planejada vinculada à vaga em aberto "${coveringSlot.roleTitle}".`
    );
  }

  const nextCells = cloneScheduleCells(schedule);
  for (const targetId of [cleanOffId, cleanCoverId]) {
    if (!nextCells[targetId]) {
      nextCells[targetId] = {};
      for (const d of schedule.days || []) {
        nextCells[targetId][d.dateISO] = makeUnsetDayCell(targetId, d.dateISO);
      }
    }
  }

  const autoMarkOffIfUnset = options.autoMarkOffIfUnset !== false;
  const autoMarkWorkingIfUnset = options.autoMarkWorkingIfUnset !== false;

  const offCell = nextCells[cleanOffId][cleanDate];
  if (!isUnavailableForCoverState(offCell.state)) {
    if (autoMarkOffIfUnset) {
      offCell.state = 'off';
    }
  }
  offCell.coveredBySlotId = cleanCoverId;

  const covCell = nextCells[cleanCoverId][cleanDate];
  if (covCell.state === 'unset' && autoMarkWorkingIfUnset) {
    covCell.state = 'cover';
  }

  reconcileDateReliefLinksInPlace(nextCells, cleanDate);

  const nextSnapshots = { ...(schedule.slotSnapshots || {}) };
  if (offSlot && !nextSnapshots[cleanOffId]) nextSnapshots[cleanOffId] = offSlot;
  if (coveringSlot && !nextSnapshots[cleanCoverId]) nextSnapshots[cleanCoverId] = coveringSlot;

  return {
    ok: true,
    schedule: {
      ...schedule,
      slotSnapshots: nextSnapshots,
      cells: nextCells,
      status: computeDerivedScheduleStatus(nextCells, schedule.status)
    },
    errorCode: null,
    errorMessage: null,
    warnings
  };
}

/**
 * Ranks compatible hired/open slots in the same sector/shift available to cover an off-day on `dateISO`.
 */
export function suggestReliefCandidates(
  slots,
  schedule,
  dateISO,
  offSlotId,
  options = {}
) {
  const cleanDate = String(dateISO ?? '').trim();
  const cleanOffId = String(offSlotId ?? '').trim();
  const includeCrossSector = options.includeCrossSector === true;
  const includeOpenVacancies = options.includeOpenVacancies !== false;

  const normalizedSlots = (Array.isArray(slots) ? slots : []).map((s, idx) =>
    normalizeWorkforceSlot(s, idx)
  );
  const offSlot =
    normalizedSlots.find((s) => s.id === cleanOffId) ||
    (schedule?.slotSnapshots?.[cleanOffId]
      ? normalizeWorkforceSlot(schedule.slotSnapshots[cleanOffId])
      : null);

  if (!offSlot) return [];

  const offSpan = Math.max(
    1,
    computeShiftSpanMinutes(offSlot.contractualStartTime, offSlot.contractualEndTime)
  );

  // Precompute monthly cover load per slot for fair load balancing
  const monthlyCoverCounts = new Map();
  for (const [sId, row] of Object.entries(schedule?.cells || {})) {
    let count = 0;
    for (const cell of Object.values(row || {})) {
      if (Array.isArray(cell.coversForSlotIds) && cell.coversForSlotIds.length > 0) {
        count += cell.coversForSlotIds.length;
      }
    }
    monthlyCoverCounts.set(sId, count);
  }

  const candidates = [];

  for (const candidate of normalizedSlots) {
    if (candidate.id === cleanOffId) continue;
    if (candidate.status === 'inactive' || candidate.status === 'on_leave') continue;
    if (candidate.status === 'open_vacancy' && !includeOpenVacancies) continue;

    const sameSector = areSectorsCompatible(offSlot, candidate);
    if (!sameSector && !includeCrossSector) continue;

    const cellOnDate = getDayCell(schedule, candidate.id, cleanDate);
    if (isUnavailableForCoverState(cellOnDate.state)) continue;

    const exactShiftMatch =
      candidate.contractualStartTime === offSlot.contractualStartTime &&
      candidate.contractualEndTime === offSlot.contractualEndTime;

    const shiftOverlapMinutes = computeShiftOverlapMinutes(
      offSlot.contractualStartTime,
      offSlot.contractualEndTime,
      candidate.contractualStartTime,
      candidate.contractualEndTime
    );
    const shiftOverlapRatio = Math.min(1, shiftOverlapMinutes / offSpan);
    const shiftOverlapPercent = round2(shiftOverlapRatio * 100);

    const existingCoversOnDate = cellOnDate.coversForSlotIds.filter(
      (id) => id !== cleanOffId
    ).length;
    const monthlyCoverCount = monthlyCoverCounts.get(candidate.id) || 0;

    let score = 0;
    const reasons = [];

    if (candidate.status === 'hired') {
      score += 100;
      reasons.push('Colaborador contratado disponível');
    } else {
      score += 35;
      reasons.push('Vaga em aberto (cobertura planejada / precisa contratar)');
    }

    if (sameSector) {
      score += 80;
      reasons.push(`Mesmo setor (${candidate.sectorName})`);
    } else {
      score += 15;
      reasons.push(`Setor adjacente (${candidate.sectorName})`);
    }

    if (exactShiftMatch) {
      score += 50;
      reasons.push(`Mesmo turno (${candidate.contractualStartTime}–${candidate.contractualEndTime})`);
    } else if (shiftOverlapMinutes > 0) {
      score += Math.round(shiftOverlapRatio * 30);
      reasons.push(`Sobreposição de horário (${shiftOverlapPercent}%)`);
    }

    if (
      (candidate.cargoId && offSlot.cargoId && candidate.cargoId === offSlot.cargoId) ||
      (candidate.roleAffinityGroup &&
        candidate.roleAffinityGroup === offSlot.roleAffinityGroup)
    ) {
      score += 20;
      reasons.push('Afinidade direta de função');
    }

    const isPreferredPartner =
      (Array.isArray(offSlot.reliefPartnerSlotIds) &&
        offSlot.reliefPartnerSlotIds.includes(candidate.id)) ||
      (Array.isArray(candidate.reliefPartnerSlotIds) &&
        candidate.reliefPartnerSlotIds.includes(offSlot.id));
    if (isPreferredPartner) {
      score += 25;
      reasons.push('Parceiro preferencial de revezamento');
    }

    if (existingCoversOnDate > 0) {
      score -= existingCoversOnDate * 25;
      reasons.push(`Já cobre ${existingCoversOnDate} folga(s) neste dia`);
    }

    score -= monthlyCoverCount * 3;

    candidates.push({
      slotId: candidate.id,
      slotCode: candidate.slotCode || candidate.id,
      collaboratorName: candidate.collaboratorName || null,
      roleTitle: candidate.roleTitle,
      sectorId: candidate.sectorId,
      sectorName: candidate.sectorName,
      status: candidate.status,
      isOpenVacancy: candidate.status === 'open_vacancy',
      cellStateOnDate: cellOnDate.state,
      sameSector,
      exactShiftMatch,
      shiftOverlapMinutes,
      shiftOverlapPercent,
      existingCoversOnDate,
      monthlyCoverCount,
      score: round2(score),
      reasons
    });
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.slotCode.localeCompare(b.slotCode);
  });

  return candidates;
}

// Disjoint-first 2-day off-day pairs in a week (0=Sun..6=Sat) so consecutive slots in the same
// sector or leadership group never collide on the same off-day!
const STAGGERED_5X2_OFF_PAIRS = Object.freeze([
  [1, 2], // Seg, Ter
  [3, 4], // Qua, Qui
  [5, 6], // Sex, Sab
  [0, 1], // Dom, Seg
  [2, 3], // Ter, Qua
  [4, 5], // Qui, Sex
  [6, 0]  // Sab, Dom
]);

const STAGGERED_6X1_OFF_DAYS = Object.freeze([0, 1, 2, 3, 4, 5, 6]);

/**
 * Optional 1-click 5x2 draft simulator: distributes 2 off-days/week per 5x2 slot (staggering
 * leadership and same-sector colleagues), pairs relief coverage within each sector where possible,
 * and flags uncovered off-days. Purely returns an editable `MonthlyWorkforceSchedule` (`status: 'simulated'`).
 */
export function simulate5x2MonthPattern(slots = [], yearMonth, options = {}) {
  const normalizedSlots = (Array.isArray(slots) ? slots : []).map((s, idx) =>
    normalizeWorkforceSlot(s, idx)
  );
  const includeOpenVacancies = options.includeOpenVacancies === true;
  const allowCrossSectorRelief = options.allowCrossSectorRelief === true;
  const distinguishDsrAndOff = options.distinguishDsrAndOff !== false;

  const explicitClosed = normalizeWeekdayList(options.closedWeekdays);
  const explicitFixedDsr = normalizeSingleWeekday(options.fixedDsrWeekday);
  const effectiveClosedList =
    explicitClosed.length > 0
      ? explicitClosed
      : explicitFixedDsr
        ? [explicitFixedDsr]
        : [];
  const closedWeekdaySet = new Set(effectiveClosedList);
  const resolvedFixedDsr =
    explicitFixedDsr || (effectiveClosedList.length > 0 ? effectiveClosedList[0] : null);

  const baseSchedule = createEmptyMonthSchedule({
    tenantId: options.tenantId || normalizedSlots[0]?.tenantId || 'tenant-default',
    unitId: options.unitId !== undefined ? options.unitId : normalizedSlots[0]?.unitId || null,
    yearMonth,
    slots: normalizedSlots
  });

  const eligibleSlots = normalizedSlots.filter(
    (s) => s.status === 'hired' || (includeOpenVacancies && s.status === 'open_vacancy')
  );

  const nextCells = cloneScheduleCells(baseSchedule);

  if (closedWeekdaySet.size > 0) {
    // Fixed Closed-Day DSR mode (e.g. closedWeekdays: ['dom'], fixedDsrWeekday: 'dom'):
    // 1. Lock all closed weekday dates as collective fixed DSR ('Folga Fixa (Estabelecimento Fechado)', coveredBySlotId: null).
    // 2. Distribute ONLY the remaining off-days needed per week across open weekdays (e.g. 1 rotating 'off' day in Mon..Sat),
    //    staggering across sector teammates and preventing leadership double-off collisions!
    const openDowList = [1, 2, 3, 4, 5, 6, 0].filter(
      (dow) => !closedWeekdaySet.has(WEEKDAY_KEYS_BY_UTC_DAY[dow])
    );

    const usedLeadershipDows = new Map();
    const sectorDowCounts = new Map();
    const shiftDowCounts = new Map();

    const pickOpenOffDows = (slot, countNeeded) => {
      if (countNeeded <= 0 || openDowList.length === 0) return [];
      const count = Math.min(countNeeded, openDowList.length);
      const secKey = slot.sectorId;
      const shiftKey = `${slot.sectorId}::${slot.contractualStartTime}-${slot.contractualEndTime}`;
      const leadSet = slot.criticalRoleGroup
        ? usedLeadershipDows.get(slot.criticalRoleGroup) || new Set()
        : null;
      const secMap = sectorDowCounts.get(secKey) || new Map();
      const shMap = shiftDowCounts.get(shiftKey) || new Map();

      const ranked = openDowList
        .map((dow, orderIdx) => {
          const collidesLeadership = leadSet ? (leadSet.has(dow) ? 1 : 0) : 0;
          const sameShiftUsed = shMap.get(dow) || 0;
          const sameSectorUsed = secMap.get(dow) || 0;
          return {
            dow,
            collidesLeadership,
            sameShiftUsed,
            sameSectorUsed,
            orderIdx
          };
        })
        .sort(
          (a, b) =>
            a.collidesLeadership - b.collidesLeadership ||
            a.sameShiftUsed - b.sameShiftUsed ||
            a.sameSectorUsed - b.sameSectorUsed ||
            a.orderIdx - b.orderIdx
        );

      const chosen = ranked.slice(0, count).map((r) => r.dow);
      for (const dow of chosen) {
        if (leadSet && slot.criticalRoleGroup) {
          leadSet.add(dow);
          usedLeadershipDows.set(slot.criticalRoleGroup, leadSet);
        }
        shMap.set(dow, (shMap.get(dow) || 0) + 1);
        secMap.set(dow, (secMap.get(dow) || 0) + 1);
      }
      shiftDowCounts.set(shiftKey, shMap);
      sectorDowCounts.set(secKey, secMap);
      return chosen;
    };

    let parityCursor = 0;
    for (const slot of eligibleSlots) {
      let openOffDowSet = new Set();
      if (slot.regime === '5x2') {
        const remainingOffNeeded = Math.max(0, 2 - closedWeekdaySet.size);
        openOffDowSet = new Set(pickOpenOffDows(slot, remainingOffNeeded));
      } else if (slot.regime === '6x1') {
        const remainingOffNeeded = Math.max(0, 1 - closedWeekdaySet.size);
        openOffDowSet = new Set(pickOpenOffDows(slot, remainingOffNeeded));
      }

      const slotParity = parityCursor % 2;
      parityCursor += 1;
      let openDayIdx = 0;

      const allowedCustomDays =
        slot.regime === 'custom'
          ? Array.isArray(slot.workDays) && slot.workDays.length > 0
            ? new Set(slot.workDays)
            : new Set(['seg', 'ter', 'qua', 'qui', 'sex'])
          : null;

      for (const day of baseSchedule.days) {
        const cell = nextCells[slot.id][day.dateISO];
        if (closedWeekdaySet.has(day.weekdayKey)) {
          const isPrimaryFixedDsr =
            !resolvedFixedDsr ||
            day.weekdayKey === resolvedFixedDsr ||
            effectiveClosedList.length === 1;
          cell.state = distinguishDsrAndOff && isPrimaryFixedDsr ? 'dsr' : 'off';
          cell.coveredBySlotId = null;
          cell.notes = FIXED_CLOSED_STORE_DSR_NOTE;
          continue;
        }

        if (slot.regime === '5x2' || slot.regime === '6x1') {
          cell.state = openOffDowSet.has(day.dayOfWeek) ? 'off' : 'work';
        } else if (slot.regime === '12x36') {
          cell.state = openDayIdx % 2 === slotParity ? 'work' : 'off';
          openDayIdx += 1;
        } else {
          cell.state = allowedCustomDays.has(day.weekdayKey) ? 'work' : 'off';
        }
      }
    }
  } else {
    // 7-day open mode: assign staggered 2-day off-day patterns per sector + leadership awareness
    const usedLeadershipPairIdx = new Map();
    const sectorCursorMap = new Map();

    for (const slot of eligibleSlots) {
      const secKey = slot.sectorId;
      let pairIdx = sectorCursorMap.get(secKey) || 0;

      if (slot.criticalRoleGroup) {
        const usedSet = usedLeadershipPairIdx.get(slot.criticalRoleGroup) || new Set();
        let chosen = -1;
        for (let candidateIdx = 0; candidateIdx < STAGGERED_5X2_OFF_PAIRS.length; candidateIdx++) {
          const pair = STAGGERED_5X2_OFF_PAIRS[candidateIdx];
          let overlapsLeadership = false;
          for (const prevIdx of usedSet) {
            const prevPair = STAGGERED_5X2_OFF_PAIRS[prevIdx];
            if (pair.includes(prevPair[0]) || pair.includes(prevPair[1])) {
              overlapsLeadership = true;
              break;
            }
          }
          if (!overlapsLeadership) {
            chosen = candidateIdx;
            break;
          }
        }
        if (chosen === -1) {
          chosen = usedSet.size % STAGGERED_5X2_OFF_PAIRS.length;
        }
        pairIdx = chosen;
        usedSet.add(chosen);
        usedLeadershipPairIdx.set(slot.criticalRoleGroup, usedSet);
        if ((sectorCursorMap.get(secKey) || 0) === chosen) {
          sectorCursorMap.set(secKey, chosen + 1);
        }
      } else {
        sectorCursorMap.set(secKey, pairIdx + 1);
      }

      if (slot.regime === '5x2') {
        const [dsrDow, offDow] = STAGGERED_5X2_OFF_PAIRS[pairIdx % STAGGERED_5X2_OFF_PAIRS.length];
        for (const day of baseSchedule.days) {
          if (day.dayOfWeek === dsrDow) {
            nextCells[slot.id][day.dateISO].state = distinguishDsrAndOff ? 'dsr' : 'off';
          } else if (day.dayOfWeek === offDow) {
            nextCells[slot.id][day.dateISO].state = 'off';
          } else {
            nextCells[slot.id][day.dateISO].state = 'work';
          }
        }
      } else if (slot.regime === '6x1') {
        const dsrDow = STAGGERED_6X1_OFF_DAYS[pairIdx % STAGGERED_6X1_OFF_DAYS.length];
        for (const day of baseSchedule.days) {
          nextCells[slot.id][day.dateISO].state =
            day.dayOfWeek === dsrDow ? (distinguishDsrAndOff ? 'dsr' : 'off') : 'work';
        }
      } else if (slot.regime === '12x36') {
        const parity = pairIdx % 2;
        baseSchedule.days.forEach((day, dIdx) => {
          nextCells[slot.id][day.dateISO].state = dIdx % 2 === parity ? 'work' : 'off';
        });
      } else {
        // 'custom'
        const allowedDays =
          Array.isArray(slot.workDays) && slot.workDays.length > 0
            ? new Set(slot.workDays)
            : new Set(['seg', 'ter', 'qua', 'qui', 'sex']);
        for (const day of baseSchedule.days) {
          nextCells[slot.id][day.dateISO].state = allowedDays.has(day.weekdayKey) ? 'work' : 'off';
        }
      }
    }
  }

  let workingSchedule = {
    ...baseSchedule,
    closedWeekdays: [...effectiveClosedList],
    fixedDsrWeekday: resolvedFixedDsr,
    status: eligibleSlots.length > 0 ? 'simulated' : 'draft_empty',
    cells: nextCells
  };

  // Pair relief coverage within each sector (or cross-sector if enabled) ONLY on open days
  let totalOffDays = 0;
  let closedStoreOffDaysCount = 0;
  let pairedReliefCount = 0;
  const uncoveredOffDays = [];

  for (const day of workingSchedule.days) {
    const isClosedStoreDay = closedWeekdaySet.has(day.weekdayKey);

    for (const slot of eligibleSlots) {
      const cell = workingSchedule.cells[slot.id][day.dateISO];
      if (!isOffCellState(cell.state)) continue;
      totalOffDays += 1;

      if (isClosedStoreDay) {
        closedStoreOffDaysCount += 1;
        continue;
      }

      const suggestions = suggestReliefCandidates(
        normalizedSlots,
        workingSchedule,
        day.dateISO,
        slot.id,
        {
          includeCrossSector: allowCrossSectorRelief,
          includeOpenVacancies
        }
      );

      // Prefer candidates who have positive shift overlap (or same shift)
      const viable = suggestions.find((c) => c.shiftOverlapMinutes > 0) || suggestions[0];

      if (viable) {
        const res = assignOffDayRelief(
          workingSchedule,
          day.dateISO,
          slot.id,
          viable.slotId,
          {
            slots: normalizedSlots,
            allowCrossSector: allowCrossSectorRelief,
            allowOpenVacancyCover: includeOpenVacancies
          }
        );
        if (res.ok) {
          workingSchedule = {
            ...res.schedule,
            closedWeekdays: [...effectiveClosedList],
            fixedDsrWeekday: resolvedFixedDsr,
            status: 'simulated'
          };
          pairedReliefCount += 1;
          continue;
        }
      }

      uncoveredOffDays.push({
        dateISO: day.dateISO,
        weekdayKey: day.weekdayKey,
        slotId: slot.id,
        slotCode: slot.slotCode || slot.id,
        collaboratorName: slot.collaboratorName || null,
        roleTitle: slot.roleTitle,
        sectorId: slot.sectorId,
        sectorName: slot.sectorName,
        state: cell.state,
        shiftWindow: `${slot.contractualStartTime}–${slot.contractualEndTime}`
      });
    }
  }

  return {
    ...workingSchedule,
    closedWeekdays: [...effectiveClosedList],
    fixedDsrWeekday: resolvedFixedDsr,
    status: eligibleSlots.length > 0 ? 'simulated' : 'draft_empty',
    simulationSummary: {
      simulatedSlotIds: eligibleSlots.map((s) => s.id),
      totalOffDays,
      closedStoreOffDaysCount,
      coveredOffDays: pairedReliefCount,
      uncoveredOffDaysCount: uncoveredOffDays.length,
      pairedReliefCount,
      closedWeekdays: [...effectiveClosedList],
      fixedDsrWeekday: resolvedFixedDsr,
      uncoveredOffDays
    }
  };
}

/**
 * Purely swaps the cell states/custom shifts between `(slotAId, dateA)` and `(slotBId, dateB)`
 * and automatically reconciles relief links on affected dates.
 */
export function swapSlotDays(schedule, slotAId, slotBId, dateA, dateB) {
  if (!schedule || typeof schedule !== 'object') return schedule;
  const sA = String(slotAId ?? '').trim();
  const sB = String(slotBId ?? '').trim();
  const dA = String(dateA ?? '').trim();
  const dB = String(dateB ?? '').trim();

  if (!sA || !sB || !ISO_DATE_RE.test(dA) || !ISO_DATE_RE.test(dB)) return schedule;
  if (sA === sB && dA === dB) return schedule;

  const validDates = new Set((schedule.days || []).map((d) => d.dateISO));
  if (validDates.size > 0 && (!validDates.has(dA) || !validDates.has(dB))) {
    return schedule;
  }

  const nextCells = cloneScheduleCells(schedule);
  if (!nextCells[sA] || !nextCells[sB]) return schedule;

  const cellA = getDayCell(schedule, sA, dA);
  const cellB = getDayCell(schedule, sB, dB);

  // Swap core shift/state payload; preserve mutual cover gracefully when swapping on same date or across dates
  let nextCoveredByForA = cellB.coveredBySlotId === sA ? sB : cellB.coveredBySlotId;
  let nextCoveredByForB = cellA.coveredBySlotId === sB ? sA : cellA.coveredBySlotId;
  if (nextCoveredByForA === sA) nextCoveredByForA = null;
  if (nextCoveredByForB === sB) nextCoveredByForB = null;

  nextCells[sA][dA] = {
    slotId: sA,
    dateISO: dA,
    state: cellB.state,
    customStartTime: cellB.customStartTime,
    customEndTime: cellB.customEndTime,
    customBreakMinutes: cellB.customBreakMinutes,
    coveredBySlotId: nextCoveredByForA,
    coversForSlotIds: [],
    notes: cellB.notes
  };

  nextCells[sB][dB] = {
    slotId: sB,
    dateISO: dB,
    state: cellA.state,
    customStartTime: cellA.customStartTime,
    customEndTime: cellA.customEndTime,
    customBreakMinutes: cellA.customBreakMinutes,
    coveredBySlotId: nextCoveredByForB,
    coversForSlotIds: [],
    notes: cellA.notes
  };

  reconcileDateReliefLinksInPlace(nextCells, dA);
  if (dB !== dA) {
    reconcileDateReliefLinksInPlace(nextCells, dB);
  }

  return {
    ...schedule,
    cells: nextCells,
    status: computeDerivedScheduleStatus(nextCells, schedule.status)
  };
}

/**
 * Repeats a source week's weekday pattern (`sourceWeekDates`, up to 7 ISO dates) across every
 * matching weekday of `yearMonth`, preserving intra-day relief coverage links (`coveredBySlotId`).
 */
export function applyWeekTemplateToMonth(schedule, sourceWeekDates = [], yearMonth) {
  if (!schedule || typeof schedule !== 'object') {
    throw new Error('schedule válido é obrigatório em applyWeekTemplateToMonth.');
  }
  const targetYM = String(yearMonth || schedule.yearMonth || '').trim();
  const targetDays = buildMonthCalendarDays(targetYM);

  // Build weekday (0..6) -> template map per slotId from sourceWeekDates
  const templateByWeekday = new Map();
  for (const rawDate of Array.isArray(sourceWeekDates) ? sourceWeekDates : []) {
    const dStr = String(rawDate ?? '').trim();
    if (!ISO_DATE_RE.test(dStr)) continue;
    const [y, m, d] = dStr.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    if (!templateByWeekday.has(dow)) {
      const perSlot = {};
      for (const sId of schedule.slotOrder || Object.keys(schedule.cells || {})) {
        perSlot[sId] = getDayCell(schedule, sId, dStr);
      }
      templateByWeekday.set(dow, perSlot);
    }
  }

  const slotIds = schedule.slotOrder || Object.keys(schedule.cells || {});
  const nextCells = {};
  for (const sId of slotIds) {
    nextCells[sId] = {};
    for (const day of targetDays) {
      const existingIfSameMonth =
        schedule.yearMonth === targetYM ? getDayCell(schedule, sId, day.dateISO) : null;
      const tplForDow = templateByWeekday.get(day.dayOfWeek)?.[sId];

      if (tplForDow) {
        nextCells[sId][day.dateISO] = {
          slotId: sId,
          dateISO: day.dateISO,
          state: tplForDow.state,
          customStartTime: tplForDow.customStartTime,
          customEndTime: tplForDow.customEndTime,
          customBreakMinutes: tplForDow.customBreakMinutes,
          coveredBySlotId: tplForDow.coveredBySlotId,
          coversForSlotIds: [],
          notes: tplForDow.notes
        };
      } else if (existingIfSameMonth) {
        nextCells[sId][day.dateISO] = existingIfSameMonth;
      } else {
        nextCells[sId][day.dateISO] = makeUnsetDayCell(sId, day.dateISO);
      }
    }
  }

  for (const day of targetDays) {
    reconcileDateReliefLinksInPlace(nextCells, day.dateISO);
  }

  return {
    ...schedule,
    yearMonth: targetYM,
    days: targetDays,
    cells: nextCells,
    simulationSummary: null,
    status: computeDerivedScheduleStatus(nextCells, schedule.status)
  };
}

/**
 * Clears all cells in the monthly schedule back to `'unset'` and restores `'draft_empty'`.
 */
export function clearMonthSchedule(schedule) {
  if (!schedule || typeof schedule !== 'object') return schedule;
  const days = Array.isArray(schedule.days) && schedule.days.length > 0
    ? schedule.days
    : buildMonthCalendarDays(schedule.yearMonth);

  const slotIds = schedule.slotOrder || Object.keys(schedule.cells || {});
  const nextCells = {};
  for (const sId of slotIds) {
    const row = {};
    for (const day of days) {
      row[day.dateISO] = makeUnsetDayCell(sId, day.dateISO);
    }
    nextCells[sId] = row;
  }

  return {
    ...schedule,
    status: 'draft_empty',
    cells: nextCells,
    simulationSummary: null
  };
}

/**
 * Full operational & financial monthly audit:
 * - Per-day sector headcount & uncovered operating windows
 * - Uncovered off-days
 * - Open-vacancy bottlenecks
 * - Double-off collisions in critical roles (e.g. Gerente + Sub Gerente off on the same day)
 * - Actual monthly normal/overtime hours & BRL values per collaborator
 */
export function evaluateMonthScheduleAudit(
  slots = [],
  schedule,
  sectorOperatingHours = [],
  options = {}
) {
  const normalizedSlots = (Array.isArray(slots) ? slots : []).map((s, idx) =>
    normalizeWorkforceSlot(s, idx)
  );
  const activeSlots = normalizedSlots.filter((s) => s.status !== 'inactive');
  const days =
    Array.isArray(schedule?.days) && schedule.days.length > 0
      ? schedule.days
      : buildMonthCalendarDays(schedule?.yearMonth || '2026-05');

  const holidaySet = new Set(
    Array.isArray(options.holidayDates) ? options.holidayDates.map((d) => String(d).trim()) : []
  );

  const explicitClosedOpts =
    options.closedWeekdays !== undefined
      ? normalizeWeekdayList(options.closedWeekdays)
      : null;
  const scheduleClosedList = Array.isArray(schedule?.closedWeekdays)
    ? normalizeWeekdayList(schedule.closedWeekdays)
    : [];
  const explicitFixedDsr = normalizeSingleWeekday(
    options.fixedDsrWeekday !== undefined ? options.fixedDsrWeekday : schedule?.fixedDsrWeekday
  );

  const effectiveClosedWeekdays =
    explicitClosedOpts !== null
      ? explicitClosedOpts
      : scheduleClosedList.length > 0
        ? scheduleClosedList
        : explicitFixedDsr && options.fixedDsrWeekday !== undefined
          ? [explicitFixedDsr]
          : [];
  const globalClosedSet = new Set(effectiveClosedWeekdays);
  const resolvedFixedDsrWeekday =
    explicitFixedDsr ||
    (effectiveClosedWeekdays.length > 0 ? effectiveClosedWeekdays[0] : null);
  const includeNightShiftInTotal = options.includeNightShiftInTotal === true;

  // Map sector operating windows
  const sectorWinLookup = new Map();
  for (const rawWin of Array.isArray(sectorOperatingHours) ? sectorOperatingHours : []) {
    if (!rawWin || typeof rawWin !== 'object') continue;
    const secId = String(readField(rawWin, 'sectorId', 'sector_id', '') || rawWin.id || '').trim();
    const secName = String(readField(rawWin, 'sectorName', 'sector_name', '') || rawWin.name || '').trim();
    const derivedMinReq =
      readField(rawWin, 'minRequiredActivePerDay', 'min_required_active_per_day', undefined) ??
      readField(rawWin, 'minActiveHeadcount', 'min_active_headcount', 1);
    const winClosed = normalizeWeekdayList(
      readField(rawWin, 'closedWeekdays', 'closed_weekdays', null)
    );
    const win = {
      openTime: normalizeTimeHHMM(readField(rawWin, 'openTime', 'open_time', '11:00'), '11:00'),
      closeTime: normalizeTimeHHMM(readField(rawWin, 'closeTime', 'close_time', '23:00'), '23:00'),
      minRequiredActivePerDay: Math.max(1, Number(derivedMinReq) || 1),
      closedWeekdaysSet: new Set(winClosed)
    };
    if (secId) sectorWinLookup.set(`id:${secId}`, win);
    if (secName) sectorWinLookup.set(`name:${normalizeTextKey(secName)}`, win);
  }

  // Group slots by sector
  const sectorMap = new Map();
  for (const s of activeSlots) {
    if (!sectorMap.has(s.sectorId)) {
      sectorMap.set(s.sectorId, {
        sectorId: s.sectorId,
        sectorName: s.sectorName,
        slots: []
      });
    }
    sectorMap.get(s.sectorId).slots.push(s);
  }

  // Check if entire schedule is unset/empty
  let totalScheduledWorkDays = 0;
  let totalOffDays = 0;
  let closedStoreOffDaysCount = 0;
  let coveredOffDaysCount = 0;
  let anyNonUnsetCell = false;

  for (const slot of activeSlots) {
    for (const day of days) {
      const c = getDayCell(schedule, slot.id, day.dateISO);
      if (c.state !== 'unset') anyNonUnsetCell = true;
    }
  }
  const isScheduleEmpty = !anyNonUnsetCell;

  // 1. Per-day sector headcount & uncovered off-days (never flagging closed weekdays!)
  const dailySectorHeadcount = [];
  const uncoveredOffDays = [];
  const uncoveredCountBySector = new Map();
  let understaffedSectorDaysCount = 0;

  for (const day of days) {
    const isGlobalClosedDay = globalClosedSet.has(day.weekdayKey);

    for (const sec of sectorMap.values()) {
      const win =
        sectorWinLookup.get(`id:${sec.sectorId}`) ||
        sectorWinLookup.get(`name:${normalizeTextKey(sec.sectorName)}`);

      const hiredSlotsInSec = sec.slots.filter((s) => s.status === 'hired');
      const openSlotsInSec = sec.slots.filter((s) => s.status === 'open_vacancy');

      let activeWorkingCount = 0;
      let coveringCount = 0;
      let offCount = 0;
      let absenceOrVacationCount = 0;
      let unsetCount = 0;
      const workingShiftIntervals = [];
      const pendingOffCells = [];

      for (const slot of sec.slots) {
        const cell = getDayCell(schedule, slot.id, day.dateISO);
        if (isWorkCellState(cell.state)) {
          activeWorkingCount += 1;
          totalScheduledWorkDays += 1;
          if (cell.state === 'cover' || cell.coversForSlotIds.length > 0) {
            coveringCount += 1;
          }
          workingShiftIntervals.push({
            startTime: cell.customStartTime || slot.contractualStartTime,
            endTime: cell.customEndTime || slot.contractualEndTime
          });
        } else if (isOffCellState(cell.state)) {
          offCount += 1;
          totalOffDays += 1;
          pendingOffCells.push({ slot, cell });
        } else if (cell.state === 'vacation' || cell.state === 'absence') {
          absenceOrVacationCount += 1;
        } else {
          unsetCount += 1;
        }
      }

      const allOffAreFixedClosedNote =
        pendingOffCells.length > 0 &&
        activeWorkingCount === 0 &&
        pendingOffCells.every(({ cell }) => cell.notes === FIXED_CLOSED_STORE_DSR_NOTE);

      const isClosedDay = isGlobalClosedDay || allOffAreFixedClosedNote;

      for (const { slot, cell } of pendingOffCells) {
        if (isClosedDay || cell.notes === FIXED_CLOSED_STORE_DSR_NOTE) {
          closedStoreOffDaysCount += 1;
          continue;
        }

        const coverId = cell.coveredBySlotId;
        const coverCell = coverId ? getDayCell(schedule, coverId, day.dateISO) : null;
        const hasValidActiveCover = Boolean(
          coverId && coverCell && !isUnavailableForCoverState(coverCell.state)
        );

        if (hasValidActiveCover) {
          coveredOffDaysCount += 1;
        } else {
          uncoveredOffDays.push({
            dateISO: day.dateISO,
            weekdayKey: day.weekdayKey,
            slotId: slot.id,
            slotCode: slot.slotCode || slot.id,
            collaboratorName: slot.collaboratorName || null,
            roleTitle: slot.roleTitle,
            sectorId: slot.sectorId,
            sectorName: slot.sectorName,
            state: cell.state,
            shiftWindow: `${cell.customStartTime || slot.contractualStartTime}–${cell.customEndTime || slot.contractualEndTime}`
          });
          uncoveredCountBySector.set(
            sec.sectorId,
            (uncoveredCountBySector.get(sec.sectorId) || 0) + 1
          );
        }
      }

      const minRequiredActive = isClosedDay ? 0 : win ? win.minRequiredActivePerDay : 1;

      const uncoveredOperatingWindows =
        !isScheduleEmpty && !isClosedDay && win
          ? computeUncoveredTimeWindows(win.openTime, win.closeTime, workingShiftIntervals)
          : [];

      const isUnderstaffed =
        !isScheduleEmpty &&
        !isClosedDay &&
        (activeWorkingCount < minRequiredActive || uncoveredOperatingWindows.length > 0);
      if (isUnderstaffed) understaffedSectorDaysCount += 1;

      dailySectorHeadcount.push({
        dateISO: day.dateISO,
        weekdayKey: day.weekdayKey,
        sectorId: sec.sectorId,
        sectorName: sec.sectorName,
        isClosedDay,
        targetSlotsCount: sec.slots.length,
        hiredSlotsCount: hiredSlotsInSec.length,
        openVacanciesCount: openSlotsInSec.length,
        activeWorkingCount,
        coveringCount,
        offCount,
        absenceOrVacationCount,
        unsetCount,
        minRequiredActive,
        isUnderstaffed,
        uncoveredOperatingWindows
      });
    }
  }

  // 2. Open-vacancy bottlenecks per sector
  const openVacancyBottlenecks = [];
  for (const sec of sectorMap.values()) {
    const openSlots = sec.slots.filter((s) => s.status === 'open_vacancy');
    if (openSlots.length === 0) continue;

    const hiredSlots = sec.slots.filter((s) => s.status === 'hired');
    const urgentCount = openSlots.filter((s) => s.urgency === 'urgent').length;
    const win =
      sectorWinLookup.get(`id:${sec.sectorId}`) ||
      sectorWinLookup.get(`name:${normalizeTextKey(sec.sectorName)}`);

    const uncoveredShiftWindows = win
      ? computeUncoveredTimeWindows(
          win.openTime,
          win.closeTime,
          hiredSlots.map((s) => ({
            startTime: s.contractualStartTime,
            endTime: s.contractualEndTime
          }))
        )
      : [];

    const uncoveredOffDaysInSector = uncoveredCountBySector.get(sec.sectorId) || 0;

    openVacancyBottlenecks.push({
      sectorId: sec.sectorId,
      sectorName: sec.sectorName,
      openVacanciesCount: openSlots.length,
      urgentVacanciesCount: urgentCount,
      vacancySlotIds: openSlots.map((s) => s.id),
      vacancyRoles: openSlots.map((s) => s.roleTitle),
      uncoveredOffDaysInSector,
      uncoveredShiftWindows,
      impactSummary:
        uncoveredShiftWindows.length > 0
          ? `${openSlots.length} vaga(s) em aberto no setor ${sec.sectorName} (${openSlots.map((s) => s.roleTitle).join(', ')}) deixam janela descoberta (${uncoveredShiftWindows.map((w) => `${w.startTime}–${w.endTime}`).join(', ')}).`
          : `${openSlots.length} vaga(s) em aberto no setor ${sec.sectorName} (${openSlots.map((s) => s.roleTitle).join(', ')}) reduzem a capacidade de cobertura 5x2 (${uncoveredOffDaysInSector} folga(s) sem cobertura no mês).`
    });
  }

  // 3. Double-off collisions in critical roles (never flagged on closed weekdays!)
  const criticalGroups = new Map();
  if (Array.isArray(options.criticalRoleGroups) && options.criticalRoleGroups.length > 0) {
    for (const cg of options.criticalRoleGroups) {
      if (!cg || !Array.isArray(cg.slotIds) || cg.slotIds.length < 2) continue;
      criticalGroups.set(cg.groupKey, {
        groupKey: cg.groupKey,
        groupLabel: cg.groupLabel || cg.groupKey,
        slots: activeSlots.filter((s) => cg.slotIds.includes(s.id)),
        maxSimultaneousOff: Number(cg.maxSimultaneousOff) || 1
      });
    }
  } else {
    for (const slot of activeSlots) {
      if (!slot.criticalRoleGroup || slot.status === 'open_vacancy') continue;
      if (!criticalGroups.has(slot.criticalRoleGroup)) {
        criticalGroups.set(slot.criticalRoleGroup, {
          groupKey: slot.criticalRoleGroup,
          groupLabel:
            slot.criticalRoleGroup === 'store_leadership'
              ? 'Liderança / Gerência (Gerente & Sub Gerente)'
              : slot.criticalRoleGroup,
          slots: [],
          maxSimultaneousOff: 1
        });
      }
      criticalGroups.get(slot.criticalRoleGroup).slots.push(slot);
    }
  }

  const criticalRoleCollisions = [];
  for (const day of days) {
    if (globalClosedSet.has(day.weekdayKey)) continue;

    for (const grp of criticalGroups.values()) {
      if (grp.slots.length < 2) continue;
      const offSimultaneously = [];
      let allFixedClosedNote = true;
      for (const s of grp.slots) {
        const cell = getDayCell(schedule, s.id, day.dateISO);
        if (isUnavailableForCoverState(cell.state)) {
          if (cell.notes !== FIXED_CLOSED_STORE_DSR_NOTE) {
            allFixedClosedNote = false;
          }
          offSimultaneously.push({
            slotId: s.id,
            slotCode: s.slotCode || s.id,
            collaboratorName: s.collaboratorName || null,
            roleTitle: s.roleTitle,
            sectorName: s.sectorName,
            state: cell.state
          });
        }
      }

      if (allFixedClosedNote && offSimultaneously.length === grp.slots.length) {
        continue;
      }

      if (offSimultaneously.length > grp.maxSimultaneousOff) {
        const namesText = offSimultaneously
          .map((item) => `${item.roleTitle} (${item.collaboratorName || item.slotCode})`)
          .join(' + ');
        criticalRoleCollisions.push({
          dateISO: day.dateISO,
          weekdayKey: day.weekdayKey,
          groupKey: grp.groupKey,
          groupLabel: grp.groupLabel,
          severity: offSimultaneously.length >= grp.slots.length ? 'critical' : 'warning',
          collidingSlots: offSimultaneously,
          message: `Colisão crítica de folga/ausência em ${day.dateISO}: ${namesText} ausentes simultaneamente.`
        });
      }
    }
  }

  // 4. Actual monthly normal/overtime/night hours, OJ 410 TST (>6 consecutive workdays) & compensation
  const collaboratorMonthlyHours = [];
  const oj410ConsecutiveWorkWarnings = [];
  let totalActualNormalMinutes = 0;
  let totalActualOvertimeMinutes = 0;
  let totalActualOvertimeCost = 0;
  let totalActualNightShiftCost = 0;
  let totalEstimatedPayrollWithOvertime = 0;
  let totalEstimatedPayrollWithOvertimeAndNight = 0;

  for (const slot of activeSlots) {
    const { legalDailyMinutes, monthlyDivisor } = resolveSlotLegalScheduleParams(slot);
    const baseCalc = calculateWorkforceSlotHoursAndCost(slot);

    let workedDaysCount = 0;
    let holidayWorkedDaysCount = 0;
    let coverDaysCount = 0;
    let offDaysCount = 0;
    let vacationDaysCount = 0;
    let absenceDaysCount = 0;
    let unsetDaysCount = 0;

    let actualNormalMinutes = 0;
    let actualWeekdayOvertimeMinutes = 0;
    let actualHolidayOvertimeMinutes = 0;
    let actualNetMinutes = 0;
    let actualNightClockMinutes = 0;
    let actualRawNightComputedMinutes = 0;

    // OJ 410 TST consecutive workdays streak tracker (> 6 consecutive workdays without rest)
    let currentWorkStreakDates = [];
    let maxConsecutiveWorkDays = 0;
    let hasOj410Violation = false;

    const flushWorkStreak = () => {
      if (currentWorkStreakDates.length > maxConsecutiveWorkDays) {
        maxConsecutiveWorkDays = currentWorkStreakDates.length;
      }
      if (currentWorkStreakDates.length > 6) {
        hasOj410Violation = true;
        const startDateISO = currentWorkStreakDates[0];
        const endDateISO = currentWorkStreakDates[currentWorkStreakDates.length - 1];
        const consecutiveWorkDays = currentWorkStreakDates.length;
        const excessDaysCount = consecutiveWorkDays - 6;
        oj410ConsecutiveWorkWarnings.push({
          slotId: slot.id,
          slotCode: slot.slotCode || slot.id,
          collaboratorName: slot.collaboratorName || null,
          roleTitle: slot.roleTitle,
          sectorId: slot.sectorId,
          sectorName: slot.sectorName,
          startDateISO,
          endDateISO,
          consecutiveWorkDays,
          excessDaysCount,
          severity: consecutiveWorkDays >= 10 ? 'critical' : 'warning',
          legalBasis: 'OJ 410 SDI-1 TST & Art. 7º XV CF/88',
          message: `Alerta OJ 410 TST: ${slot.collaboratorName || slot.roleTitle} (#${slot.slotCode}) trabalha ${consecutiveWorkDays} dias consecutivos sem descanso (${startDateISO} a ${endDateISO}), excedendo o limite legal de 6 dias seguidos.`
        });
      }
      currentWorkStreakDates = [];
    };

    for (const day of days) {
      const cell = getDayCell(schedule, slot.id, day.dateISO);
      if (isWorkCellState(cell.state)) {
        currentWorkStreakDates.push(day.dateISO);
        workedDaysCount += 1;
        if (cell.state === 'cover' || cell.coversForSlotIds.length > 0) {
          coverDaysCount += 1;
        }
        const dayStart = cell.customStartTime || slot.contractualStartTime;
        const dayEnd = cell.customEndTime || slot.contractualEndTime;
        const daySpan = computeShiftSpanMinutes(dayStart, dayEnd);
        const dayBreak =
          cell.customBreakMinutes !== null && cell.customBreakMinutes !== undefined
            ? Math.min(daySpan, Math.max(0, Number(cell.customBreakMinutes)))
            : Math.min(daySpan, computeTotalBreakMinutes(slot));

        const dayNet = Math.max(0, daySpan - dayBreak);
        const dayNormal = Math.min(dayNet, legalDailyMinutes);
        const dayOt = Math.max(0, dayNet - legalDailyMinutes);

        const dayNight = computeRawNightShiftBreakdown({
          ...slot,
          contractualStartTime: dayStart,
          contractualEndTime: dayEnd,
          breakMinutes: dayBreak,
          ...(cell.customBreakMinutes !== null && cell.customBreakMinutes !== undefined
            ? { breaks: undefined, breakStartTime: null, breakEndTime: null }
            : {})
        });

        actualNetMinutes += dayNet;
        actualNormalMinutes += dayNormal;
        actualNightClockMinutes += dayNight.nightClockDailyMinutes;
        actualRawNightComputedMinutes += dayNight.rawNightComputedDailyMinutes;

        if (holidaySet.has(day.dateISO)) {
          holidayWorkedDaysCount += 1;
          actualHolidayOvertimeMinutes += dayOt;
        } else {
          actualWeekdayOvertimeMinutes += dayOt;
        }
      } else {
        flushWorkStreak();
        if (isOffCellState(cell.state)) {
          offDaysCount += 1;
        } else if (cell.state === 'vacation') {
          vacationDaysCount += 1;
        } else if (cell.state === 'absence') {
          absenceDaysCount += 1;
        } else {
          unsetDaysCount += 1;
        }
      }
    }
    flushWorkStreak();

    const actualOvertimeMinutes = actualWeekdayOvertimeMinutes + actualHolidayOvertimeMinutes;

    const rawHourlyNormal =
      monthlyDivisor && monthlyDivisor > 0 ? (slot.baseSalary || 0) / monthlyDivisor : 0;
    const rawHourlyOtWeekday =
      rawHourlyNormal * (slot.overtimeRateWeekday || DEFAULT_OVERTIME_RATE_WEEKDAY);
    const rawHourlyOtHoliday =
      rawHourlyNormal * (slot.overtimeRateHoliday || DEFAULT_OVERTIME_RATE_HOLIDAY);

    const rawOvertimeBaseValue =
      (actualWeekdayOvertimeMinutes / 60) * rawHourlyOtWeekday +
      (actualHolidayOvertimeMinutes / 60) * rawHourlyOtHoliday;
    const rawOvertimeDsrValue = rawOvertimeBaseValue * (slot.estimatedDsrPercent || 0);
    const rawOvertimeTotalValue = rawOvertimeBaseValue + rawOvertimeDsrValue;

    const slotNightRate = slot.nightShiftRate ?? DEFAULT_NIGHT_SHIFT_RATE;
    const rawNightBaseValue =
      (actualRawNightComputedMinutes / 60) * rawHourlyNormal * slotNightRate;
    const rawNightDsrValue = rawNightBaseValue * (slot.estimatedDsrPercent || 0);
    const rawNightTotalValue = rawNightBaseValue + rawNightDsrValue;

    const actualOvertimeValue = round2(rawOvertimeTotalValue);
    const actualNightShiftValue = round2(rawNightTotalValue);
    const baseSalary = round2(slot.baseSalary || 0);
    const actualEstimatedTotalCompensationWithNight =
      slot.status === 'hired'
        ? round2(baseSalary + rawOvertimeTotalValue + rawNightTotalValue)
        : 0;
    const actualEstimatedTotalCompensation =
      slot.status === 'hired'
        ? includeNightShiftInTotal
          ? actualEstimatedTotalCompensationWithNight
          : round2(baseSalary + rawOvertimeTotalValue)
        : 0;

    totalActualNormalMinutes += actualNormalMinutes;
    totalActualOvertimeMinutes += actualOvertimeMinutes;
    if (slot.status === 'hired') {
      totalActualOvertimeCost += rawOvertimeTotalValue;
      totalActualNightShiftCost += rawNightTotalValue;
      totalEstimatedPayrollWithOvertime +=
        baseSalary + rawOvertimeTotalValue + (includeNightShiftInTotal ? rawNightTotalValue : 0);
      totalEstimatedPayrollWithOvertimeAndNight +=
        baseSalary + rawOvertimeTotalValue + rawNightTotalValue;
    }

    collaboratorMonthlyHours.push({
      slotId: slot.id,
      slotCode: slot.slotCode || slot.id,
      profileId: slot.profileId || null,
      collaboratorName: slot.collaboratorName || null,
      roleTitle: slot.roleTitle,
      sectorId: slot.sectorId,
      sectorName: slot.sectorName,
      status: slot.status,
      regime: slot.regime,
      workedDaysCount,
      holidayWorkedDaysCount,
      coverDaysCount,
      offDaysCount,
      vacationDaysCount,
      absenceDaysCount,
      unsetDaysCount,
      actualNormalMinutes: round2(actualNormalMinutes),
      actualNormalHours: round2(actualNormalMinutes / 60),
      actualOvertimeMinutes: round2(actualOvertimeMinutes),
      actualOvertimeHours: round2(actualOvertimeMinutes / 60),
      actualNetMinutes: round2(actualNetMinutes),
      actualNetHours: round2(actualNetMinutes / 60),
      actualNightClockMinutes: round2(actualNightClockMinutes),
      actualNightComputedMinutes: round2(actualRawNightComputedMinutes),
      baseSalary,
      hourlyNormalRate: baseCalc.hourlyNormalRate,
      hourlyOvertimeRate: baseCalc.hourlyOvertimeRate,
      actualOvertimeBaseValue: round2(rawOvertimeBaseValue),
      actualOvertimeDsrValue: round2(rawOvertimeDsrValue),
      actualOvertimeValue,
      actualNightShiftValue,
      actualEstimatedTotalCompensation,
      actualEstimatedTotalCompensationWithNight,
      maxConsecutiveWorkDays,
      hasOj410Violation
    });
  }

  const offDaysRequiringRelief = Math.max(0, totalOffDays - closedStoreOffDaysCount);
  const offDayCoverageRatePercent =
    offDaysRequiringRelief > 0
      ? round2((coveredOffDaysCount / offDaysRequiringRelief) * 100)
      : 100;

  return {
    yearMonth: String(schedule?.yearMonth || ''),
    scheduleStatus: schedule?.status || 'draft_empty',
    isScheduleEmpty,
    closedWeekdays: [...effectiveClosedWeekdays],
    fixedDsrWeekday: resolvedFixedDsrWeekday,
    dailySectorHeadcount,
    uncoveredOffDays,
    openVacancyBottlenecks,
    criticalRoleCollisions,
    oj410ConsecutiveWorkWarnings,
    collaboratorMonthlyHours,
    summary: {
      totalCalendarDays: days.length,
      totalScheduledWorkDays,
      totalOffDays,
      closedStoreOffDaysCount,
      coveredOffDaysCount,
      uncoveredOffDaysCount: uncoveredOffDays.length,
      offDayCoverageRatePercent,
      criticalCollisionsCount: criticalRoleCollisions.length,
      oj410WarningsCount: oj410ConsecutiveWorkWarnings.length,
      openVacancyBottlenecksCount: openVacancyBottlenecks.length,
      understaffedSectorDaysCount,
      totalActualNormalHours: round2(totalActualNormalMinutes / 60),
      totalActualOvertimeHours: round2(totalActualOvertimeMinutes / 60),
      totalActualOvertimeCost: round2(totalActualOvertimeCost),
      totalActualNightShiftCost: round2(totalActualNightShiftCost),
      totalEstimatedPayrollWithOvertime: round2(totalEstimatedPayrollWithOvertime),
      totalEstimatedPayrollWithOvertimeAndNight: round2(totalEstimatedPayrollWithOvertimeAndNight)
    }
  };
}

// ============================================================================
// BURGUER PLUS 11-SLOT REFERENCE BLUEPRINT & SEED MATCHING HELPER
// ============================================================================

export const BURGUER_PLUS_TENANT_ID = '9057ca36-0b29-4fe5-89fb-be5e13387030';

const RAW_REFERENCE_BLUEPRINT_SPECS = Object.freeze([
  {
    slotNumber: 1,
    slotCode: '01',
    roleTitle: 'Auxiliar de Limpeza',
    collaboratorName: 'Gisele',
    sectorName: 'SALÃO',
    status: 'hired',
    urgency: null,
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    isLeadership: false
  },
  {
    slotNumber: 2,
    slotCode: '02',
    roleTitle: 'Gerente',
    collaboratorName: 'Julinha',
    sectorName: 'SALÃO',
    status: 'hired',
    urgency: null,
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    isLeadership: true,
    criticalRoleGroup: 'store_leadership'
  },
  {
    slotNumber: 3,
    slotCode: '03',
    roleTitle: 'Sub Gerente',
    collaboratorName: 'Karina',
    sectorName: 'SALÃO',
    status: 'hired',
    urgency: null,
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    isLeadership: true,
    criticalRoleGroup: 'store_leadership'
  },
  {
    slotNumber: 4,
    slotCode: '04',
    roleTitle: 'Maitre',
    collaboratorName: 'Marcela',
    sectorName: 'BAR',
    status: 'hired',
    urgency: null,
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    isLeadership: false
  },
  {
    slotNumber: 5,
    slotCode: '05',
    roleTitle: 'Entregador',
    collaboratorName: 'Leo',
    sectorName: 'SALÃO',
    status: 'hired',
    urgency: null,
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    isLeadership: false
  },
  {
    slotNumber: 6,
    slotCode: '06',
    roleTitle: 'Garçom 01',
    collaboratorName: 'Gabriel',
    sectorName: 'SALÃO',
    status: 'hired',
    urgency: null,
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    isLeadership: false
  },
  {
    slotNumber: 7,
    slotCode: '07',
    roleTitle: 'Cozinheira',
    collaboratorName: 'Ivanete',
    sectorName: 'COZINHA',
    status: 'hired',
    urgency: null,
    contractualStartTime: '07:00',
    contractualEndTime: '18:00',
    isLeadership: false
  },
  {
    slotNumber: 8,
    slotCode: '08',
    roleTitle: 'Auxiliar de Cozinha',
    collaboratorName: 'Izque',
    sectorName: 'COZINHA',
    status: 'hired',
    urgency: null,
    contractualStartTime: '07:00',
    contractualEndTime: '18:00',
    isLeadership: false
  },
  {
    slotNumber: 9,
    slotCode: '09',
    roleTitle: 'Chapeiro',
    collaboratorName: null,
    sectorName: 'COZINHA',
    status: 'open_vacancy',
    urgency: 'urgent',
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    isLeadership: false
  },
  {
    slotNumber: 10,
    slotCode: '10',
    roleTitle: 'Auxiliar de Chapeiro',
    collaboratorName: null,
    sectorName: 'COZINHA',
    status: 'open_vacancy',
    urgency: 'urgent',
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    isLeadership: false
  },
  {
    slotNumber: 11,
    slotCode: '11',
    roleTitle: 'Cumim',
    collaboratorName: null,
    sectorName: 'BAR',
    status: 'open_vacancy',
    urgency: 'urgent',
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    isLeadership: false
  }
]);

/**
 * Builds the 11-position reference operational blueprint (8 hired + 3 urgent open vacancies),
 * automatically linking existing Supabase sectors/cargos/profiles if provided while remaining
 * 100% generic for any tenantId.
 */
export function buildReferenceWorkforceBlueprint(options = {}) {
  const tenantId = String(options.tenantId || BURGUER_PLUS_TENANT_ID).trim();
  const unitId = options.unitId !== undefined ? options.unitId : 'unit-matriz';
  const unitName = options.unitName || 'Unidade Principal';
  const regime = options.regime || '5x2';
  const preset = resolveLegislationRegimePreset(
    options.legislationRegime || DEFAULT_LEGISLATION_REGIME
  );
  const legislationRegime = preset.key;
  const weeklyLegalHours =
    Number(options.weeklyLegalHours) > 0 ? Number(options.weeklyLegalHours) : preset.weeklyLegalHours;
  const defaultDailyMinutes =
    regime === '5x2'
      ? Math.round((weeklyLegalHours * 60) / 5)
      : regime === '6x1'
        ? Math.round((weeklyLegalHours * 60) / 6)
        : DEFAULT_CLT_LEGAL_DAILY_MINUTES;
  const legalDailyMinutes =
    options.legalDailyMinutes !== undefined ? options.legalDailyMinutes : defaultDailyMinutes;
  const monthlyDivisor =
    Number(options.monthlyDivisor) > 0
      ? Number(options.monthlyDivisor)
      : Number(options.weeklyLegalHours) > 0
        ? Math.round(weeklyLegalHours * 5)
        : preset.monthlyDivisor;
  const breakMinutes =
    options.breakMinutes !== undefined && Number.isFinite(Number(options.breakMinutes))
      ? Math.max(0, Number(options.breakMinutes))
      : 60;

  const closedWeekdays =
    options.closedWeekdays !== undefined
      ? normalizeWeekdayList(options.closedWeekdays)
      : ['dom'];
  const fixedDsrWeekday =
    options.fixedDsrWeekday !== undefined
      ? normalizeSingleWeekday(options.fixedDsrWeekday)
      : closedWeekdays.includes('dom')
        ? 'dom'
        : closedWeekdays[0] || null;
  const operatingDaysPerWeek =
    Number(options.operatingDaysPerWeek) > 0
      ? Math.min(7, Math.max(1, Number(options.operatingDaysPerWeek)))
      : Math.max(1, 7 - closedWeekdays.length);
  const openOperatingDays = WEEKDAY_KEYS_BY_UTC_DAY.filter((k) => !closedWeekdays.includes(k));

  const existingSectors = Array.isArray(options.existingSectors) ? options.existingSectors : [];
  const existingCargos = Array.isArray(options.existingCargos) ? options.existingCargos : [];
  const existingProfiles = Array.isArray(options.existingProfiles) ? options.existingProfiles : [];

  const findSector = (sectorName) => {
    const key = normalizeTextKey(sectorName);
    return existingSectors.find((s) => normalizeTextKey(s?.name) === key) || null;
  };

  const findCargo = (roleTitle) => {
    const key = normalizeTextKey(roleTitle);
    return (
      existingCargos.find((c) => normalizeTextKey(c?.name) === key) ||
      existingCargos.find((c) => {
        const ck = normalizeTextKey(c?.name);
        return ck && (key.startsWith(ck) || ck.startsWith(key));
      }) ||
      null
    );
  };

  const NAME_ALIASES = {
    GISELE: ['GISELLE', 'GISELE'],
    LEO: ['LEONARDO', 'LEO'],
    IZQUE: ['IZQUE', 'ISAQUE', 'IZAQUE']
  };

  const findProfile = (collabName) => {
    if (!collabName) return null;
    const key = normalizeTextKey(collabName);
    const acceptedTokens = new Set([key, ...(NAME_ALIASES[key] || [])]);
    return (
      existingProfiles.find((p) => acceptedTokens.has(normalizeTextKey(p?.name))) ||
      existingProfiles.find((p) => {
        const pk = normalizeTextKey(p?.name);
        const firstToken = pk.split(' ')[0];
        return firstToken && acceptedTokens.has(firstToken);
      }) ||
      null
    );
  };

  const slots = RAW_REFERENCE_BLUEPRINT_SPECS.map((spec, idx) => {
    const matchedSector = findSector(spec.sectorName);
    const matchedCargo = findCargo(spec.roleTitle);
    const matchedProfile = spec.status === 'hired' ? findProfile(spec.collaboratorName) : null;

    const sectorSlug = normalizeTextKey(spec.sectorName).toLowerCase().replace(/\s+/g, '-');
    const roleSlug = normalizeTextKey(spec.roleTitle).toLowerCase().replace(/\s+/g, '-');
    const collabSlug = spec.collaboratorName
      ? normalizeTextKey(spec.collaboratorName).toLowerCase().replace(/\s+/g, '-')
      : '';

    return normalizeWorkforceSlot(
      {
        id: `slot-${spec.slotCode}-${roleSlug}`,
        slotNumber: spec.slotNumber,
        slotCode: spec.slotCode,
        tenantId,
        unitId,
        unitName,
        sectorId: matchedSector?.id || `sector-${sectorSlug}`,
        sectorName: matchedSector?.name || spec.sectorName,
        cargoId: matchedCargo?.id || matchedProfile?.cargo_id || `cargo-${roleSlug}`,
        roleTitle: spec.roleTitle,
        status: spec.status,
        urgency: spec.urgency,
        profileId:
          spec.status === 'hired'
            ? matchedProfile?.id || `profile-${spec.slotCode}-${collabSlug}`
            : null,
        collaboratorName:
          spec.status === 'hired'
            ? matchedProfile?.name || spec.collaboratorName
            : null,
        collaboratorEmail: matchedProfile?.email || null,
        collaboratorPhone: matchedProfile?.phone || null,
        collaboratorPin: matchedProfile?.pin || null,
        regime,
        legislationRegime,
        weeklyLegalHours,
        legalDailyMinutes,
        monthlyDivisor,
        contractualStartTime: spec.contractualStartTime,
        contractualEndTime: spec.contractualEndTime,
        breakMinutes,
        baseSalary: matchedCargo?.salary ? Number(matchedCargo.salary) : 0,
        isLeadership: spec.isLeadership,
        criticalRoleGroup: spec.criticalRoleGroup || null
      },
      idx
    );
  });

  const salaoId = slots.find((s) => normalizeTextKey(s.sectorName) === 'SALAO')?.sectorId || 'sector-salao';
  const barId = slots.find((s) => normalizeTextKey(s.sectorName) === 'BAR')?.sectorId || 'sector-bar';
  const cozinhaId = slots.find((s) => normalizeTextKey(s.sectorName) === 'COZINHA')?.sectorId || 'sector-cozinha';

  const sectorOperatingHours = [
    {
      sectorId: salaoId,
      sectorName: 'SALÃO',
      openTime: '11:00',
      closeTime: '23:00',
      operatingDaysPerWeek,
      operatingDays: [...openOperatingDays],
      closedWeekdays: [...closedWeekdays],
      minRequiredActivePerDay: 2
    },
    {
      sectorId: barId,
      sectorName: 'BAR',
      openTime: '11:00',
      closeTime: '23:00',
      operatingDaysPerWeek,
      operatingDays: [...openOperatingDays],
      closedWeekdays: [...closedWeekdays],
      minRequiredActivePerDay: 1
    },
    {
      sectorId: cozinhaId,
      sectorName: 'COZINHA',
      openTime: '07:00',
      closeTime: '23:00',
      operatingDaysPerWeek,
      operatingDays: [...openOperatingDays],
      closedWeekdays: [...closedWeekdays],
      minRequiredActivePerDay: 2
    }
  ];

  return {
    tenantId,
    unitId,
    legislationRegime,
    weeklyLegalHours,
    legalDailyMinutes: legalDailyMinutes ?? defaultDailyMinutes,
    monthlyDivisor,
    operatingDaysPerWeek,
    closedWeekdays: [...closedWeekdays],
    fixedDsrWeekday,
    slots,
    sectorOperatingHours
  };
}

const DEFAULT_BP_BLUEPRINT = buildReferenceWorkforceBlueprint();

export const BURGUER_PLUS_REFERENCE_SLOTS = Object.freeze(
  DEFAULT_BP_BLUEPRINT.slots.map((s) => Object.freeze({ ...s }))
);

export const BURGUER_PLUS_REFERENCE_SECTOR_HOURS = Object.freeze(
  DEFAULT_BP_BLUEPRINT.sectorOperatingHours.map((w) => Object.freeze({ ...w }))
);
