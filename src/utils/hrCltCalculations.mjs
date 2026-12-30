/**
 * Motor Puro Determinístico CLT 2026 (RH & Gestão de Pessoas 360º):
 * - Tabelas Progressivas INSS 2026 & IRRF 2026 (com comparativo automático Desconto Simplificado R$ 607,20)
 * - Férias (Arts. 129–145 CLT: períodos aquisitivo/concessivo, tabela de faltas Art. 130,
 *   fracionamento em até 3 períodos Art. 134 §1º, abono pecuniário 1/3 isento Art. 143,
 *   alertas 90d/60d/45d e dobra Art. 137)
 * - 13º Salário (Leis 4.090/62 & 4.749/65: avos >= 15 dias líquidos, médias variáveis,
 *   1ª parcela até 30/11, 2ª parcela até 20/12 com INSS/IRRF exclusivos, FGTS 8%)
 * - Simulador de Rescisão — TRCT (7 modalidades CLT + Lei 12.506/2011 aviso proporcional + projeção de avos
 *   + Arts. 477, 479, 480, 482 e 484-A + Multa FGTS 40%/20% + Saque FGTS + Seguro-Desemprego)
 * - Diagnóstico de Prontidão do Estabelecimento (`evaluateEstablishmentReadiness`)
 */

// ============================================================================
// 1. Constantes Oficiais CLT & Tabelas Tributárias 2026
// ============================================================================

export const INSS_2026_MIN_WAGE = 1621.00;
export const INSS_2026_CEILING = 8475.55;

export const INSS_2026_BRACKETS = Object.freeze([
  Object.freeze({ lowerLimit: 0, upperLimit: 1621.00, rate: 0.075, deduction: 0.00 }),
  Object.freeze({ lowerLimit: 1621.00, upperLimit: 2902.84, rate: 0.09, deduction: 24.32 }),
  Object.freeze({ lowerLimit: 2902.84, upperLimit: 4354.27, rate: 0.12, deduction: 111.40 }),
  Object.freeze({ lowerLimit: 4354.27, upperLimit: 8475.55, rate: 0.14, deduction: 198.49 })
]);

export const IRRF_2026_DEPENDENT_DEDUCTION = 189.59;
export const IRRF_2026_SIMPLIFIED_DISCOUNT = 607.20;

export const IRRF_2026_BRACKETS = Object.freeze([
  Object.freeze({ upperLimit: 2428.80, rate: 0.00, deduction: 0.00 }),
  Object.freeze({ upperLimit: 2826.65, rate: 0.075, deduction: 182.16 }),
  Object.freeze({ upperLimit: 3751.05, rate: 0.15, deduction: 394.16 }),
  Object.freeze({ upperLimit: 4664.68, rate: 0.225, deduction: 675.49 }),
  Object.freeze({ upperLimit: Number.POSITIVE_INFINITY, rate: 0.275, deduction: 908.73 })
]);

export const TERMINATION_MODALITY_LABELS = Object.freeze({
  sem_justa_causa: 'Dispensa sem Justa Causa (Empregador)',
  acordo_mutuo: 'Rescisão por Acordo Mútuo (Art. 484-A CLT)',
  pedido_demissao: 'Pedido de Demissão (Iniciativa do Colaborador)',
  termino_experiencia_prazo: 'Término de Contrato de Experiência no Prazo',
  termino_experiencia_antecipado_empregador: 'Rescisão Antecipada da Experiência pelo Empregador (Art. 479 CLT)',
  termino_experiencia_antecipado_empregado: 'Rescisão Antecipada da Experiência pelo Empregado (Art. 480 CLT)',
  justa_causa: 'Dispensa por Justa Causa (Art. 482 CLT)'
});

const ALL_WEEKDAYS = Object.freeze(['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab']);

const WEEKDAY_LABELS_PT = Object.freeze({
  dom: 'Domingo',
  seg: 'Segunda',
  ter: 'Terça',
  qua: 'Quarta',
  qui: 'Quinta',
  sex: 'Sexta',
  sab: 'Sábado'
});

const SYNTHETIC_TOTEM_PROFILE_REGEX = /^equipe\s+geral\b/i;

// ============================================================================
// 2. Utilitários Numéricos e de Datas (100% UTC Determinísticos)
// ============================================================================

function round2(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n === 0) return 0;
  const sign = n < 0 ? -1 : 1;
  return sign * (Math.round((Math.abs(n) + 1e-9) * 100) / 100);
}

function round4(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function readProp(obj, camelKey, snakeKey, fallback = undefined) {
  if (!obj || typeof obj !== 'object') return fallback;
  if (obj[camelKey] !== undefined && obj[camelKey] !== null) return obj[camelKey];
  if (snakeKey && obj[snakeKey] !== undefined && obj[snakeKey] !== null) return obj[snakeKey];
  return fallback;
}

function parseIsoDateParts(rawIso) {
  const s = String(rawIso || '').trim().slice(0, 10);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day, iso: `${m[1]}-${m[2]}-${m[3]}`, epochDays: Math.floor(dt.getTime() / 86400000) };
}

function daysInMonthUTC(year, month1Based) {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function formatIsoUTC(year, month1Based, day) {
  return `${year}-${pad2(month1Based)}-${pad2(day)}`;
}

function addDaysIsoUTC(isoDate, deltaDays) {
  const p = parseIsoDateParts(isoDate);
  if (!p) return '';
  const dt = new Date(Date.UTC(p.year, p.month - 1, p.day + Math.trunc(Number(deltaDays) || 0)));
  return dt.toISOString().slice(0, 10);
}

function addMonthsClampedIsoUTC(isoDate, deltaMonths) {
  const p = parseIsoDateParts(isoDate);
  if (!p) return '';
  const totalMonths = p.year * 12 + (p.month - 1) + Math.trunc(Number(deltaMonths) || 0);
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const maxDay = daysInMonthUTC(targetYear, targetMonth);
  return formatIsoUTC(targetYear, targetMonth, Math.min(p.day, maxDay));
}

function addYearsClampedIsoUTC(isoDate, deltaYears) {
  return addMonthsClampedIsoUTC(isoDate, (Math.trunc(Number(deltaYears) || 0)) * 12);
}

function diffCalendarDaysUTC(startIso, endIso) {
  const a = parseIsoDateParts(startIso);
  const b = parseIsoDateParts(endIso);
  if (!a || !b) return 0;
  return b.epochDays - a.epochDays;
}

function getWeekdayKeyUTC(isoDate) {
  const p = parseIsoDateParts(isoDate);
  if (!p) return null;
  const dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  return ALL_WEEKDAYS[dow] || null;
}

function todayIsoUTC() {
  return new Date().toISOString().slice(0, 10);
}

function sanitizeCpfDigits(raw) {
  return String(raw || '').replace(/\D/g, '');
}

// ============================================================================
// 3. INSS 2026 & IRRF 2026
// ============================================================================

/**
 * Calcula a contribuição previdenciária progressiva do empregado (INSS 2026).
 *
 * @param {number} grossTaxable Base tributável de INSS em R$
 */
export function calculateInss2026(grossTaxable) {
  const safeGross = round2(Math.max(0, Number(grossTaxable) || 0));
  const cappedBase = round2(Math.min(safeGross, INSS_2026_CEILING));

  if (cappedBase <= 0) {
    return {
      grossTaxable: safeGross,
      cappedBase: 0,
      minWage: INSS_2026_MIN_WAGE,
      ceiling: INSS_2026_CEILING,
      appliedBracketRate: 0,
      deductionParcelUsed: 0,
      totalDiscount: 0,
      effectiveRate: 0,
      isCeilingCapped: false,
      slices: []
    };
  }

  const slices = [];
  let appliedBracket = INSS_2026_BRACKETS[0];

  for (let i = 0; i < INSS_2026_BRACKETS.length; i += 1) {
    const bracket = INSS_2026_BRACKETS[i];
    if (cappedBase > bracket.lowerLimit) {
      appliedBracket = bracket;
      const sliceAmount = round2(Math.min(cappedBase, bracket.upperLimit) - bracket.lowerLimit);
      slices.push({
        bracketIndex: i + 1,
        lowerLimit: bracket.lowerLimit,
        upperLimit: bracket.upperLimit,
        rate: bracket.rate,
        taxableSliceAmount: sliceAmount,
        contributionAmount: round2(sliceAmount * bracket.rate)
      });
    }
  }

  const totalDiscount = round2(Math.max(0, cappedBase * appliedBracket.rate - appliedBracket.deduction));
  const effectiveRate = safeGross > 0 ? round4(totalDiscount / safeGross) : 0;

  return {
    grossTaxable: safeGross,
    cappedBase,
    minWage: INSS_2026_MIN_WAGE,
    ceiling: INSS_2026_CEILING,
    appliedBracketRate: appliedBracket.rate,
    deductionParcelUsed: appliedBracket.deduction,
    totalDiscount,
    effectiveRate,
    isCeilingCapped: safeGross > INSS_2026_CEILING,
    slices
  };
}

/**
 * Calcula o IRRF 2026 aplicando automaticamente o mecanismo mais benéfico ao trabalhador:
 * deduções legais (`INSS + R$ 189,59 * dependentes + outras deduções`) vs. Desconto Simplificado (`R$ 607,20`).
 *
 * @param {object} params
 */
export function calculateIrrf2026(params = {}) {
  const safeGross = round2(Math.max(0, Number(params?.grossTaxable) || 0));
  const resolvedInss =
    params?.inssDiscount !== undefined && params?.inssDiscount !== null
      ? round2(Math.max(0, Number(params.inssDiscount) || 0))
      : calculateInss2026(safeGross).totalDiscount;

  const dependentsCount = Math.max(0, Math.trunc(Number(params?.dependentsCount) || 0));
  const dependentsDeduction = round2(dependentsCount * IRRF_2026_DEPENDENT_DEDUCTION);
  const otherLegalDeductions = round2(Math.max(0, Number(params?.otherLegalDeductions) || 0));
  const legalDeductionsTotal = round2(resolvedInss + dependentsDeduction + otherLegalDeductions);

  const allowSimplified = params?.allowSimplifiedDiscount !== false;
  const useSimplified = allowSimplified && IRRF_2026_SIMPLIFIED_DISCOUNT > legalDeductionsTotal;
  const deductionMethod = useSimplified ? 'simplified' : 'legal';
  const appliedDeduction = useSimplified ? IRRF_2026_SIMPLIFIED_DISCOUNT : legalDeductionsTotal;

  const taxableBase = round2(Math.max(0, safeGross - appliedDeduction));
  const matchedBracket =
    IRRF_2026_BRACKETS.find((b) => taxableBase <= b.upperLimit) ||
    IRRF_2026_BRACKETS[IRRF_2026_BRACKETS.length - 1];

  const totalTax =
    matchedBracket.rate > 0
      ? round2(Math.max(0, taxableBase * matchedBracket.rate - matchedBracket.deduction))
      : 0;
  const effectiveRate = safeGross > 0 ? round4(totalTax / safeGross) : 0;

  return {
    grossTaxable: safeGross,
    inssDiscount: resolvedInss,
    dependentsCount,
    dependentsDeduction,
    otherLegalDeductions,
    legalDeductionsTotal,
    simplifiedDiscountConstant: IRRF_2026_SIMPLIFIED_DISCOUNT,
    appliedDeduction,
    deductionMethod,
    taxableBase,
    bracketRate: matchedBracket.rate,
    bracketDeduction: matchedBracket.deduction,
    totalTax,
    effectiveRate,
    isExempt: totalTax === 0
  };
}

// ============================================================================
// 4. Férias CLT (Arts. 129–145)
// ============================================================================

/**
 * Tabela oficial do Art. 130 da CLT (dias de direito conforme faltas injustificadas no período aquisitivo).
 */
export function getVacationEntitledDaysByAbsences(unjustifiedAbsences = 0) {
  const absences = Math.max(0, Math.trunc(Number(unjustifiedAbsences) || 0));
  if (absences <= 5) return 30;
  if (absences <= 14) return 24;
  if (absences <= 23) return 18;
  if (absences <= 32) return 12;
  return 0;
}

/**
 * Valida o fracionamento de férias conforme Art. 134 §1º e §3º e Art. 143 da CLT:
 * - Até 3 períodos;
 * - Quando fracionado em 2 ou 3 períodos, ao menos 1 período >= 14 dias corridos e nenhum < 5 dias corridos;
 * - Abono pecuniário limitado a 1/3 dos dias de direito;
 * - Alerta/erro caso início anteceda em até 2 dias feriado ou DSR (Art. 134 §3º).
 */
export function validateVacationSplit({
  entitledDays = 30,
  splitPeriods = [],
  soldAbonoDays = 0,
  startDates = [],
  closedWeekdays = [],
  fixedDsrWeekday = null,
  holidays = []
} = {}) {
  const safeEntitled = Math.max(0, Math.trunc(Number(entitledDays) || 0));
  const maxAbonoDays = Math.floor(safeEntitled / 3);
  const safeAbono = Math.max(0, Math.trunc(Number(soldAbonoDays) || 0));
  const targetEnjoyedDays = Math.max(0, safeEntitled - safeAbono);

  const rawPeriods = Array.isArray(splitPeriods) && splitPeriods.length > 0
    ? splitPeriods.map((p) => Math.trunc(Number(p) || 0))
    : targetEnjoyedDays > 0
      ? [targetEnjoyedDays]
      : [];

  const errors = [];
  const warnings = [];

  if (safeEntitled === 0) {
    if (safeAbono > 0 || rawPeriods.some((d) => d > 0)) {
      errors.push('Colaborador perdeu o direito às férias neste ciclo por mais de 32 faltas injustificadas (Art. 130 CLT).');
    }
    return {
      valid: errors.length === 0,
      entitledDays: 0,
      soldAbonoDays: safeAbono,
      maxAbonoDays: 0,
      targetEnjoyedDays: 0,
      totalEnjoyedDays: rawPeriods.reduce((acc, d) => acc + Math.max(0, d), 0),
      periods: rawPeriods,
      errors,
      warnings
    };
  }

  if (safeAbono > maxAbonoDays) {
    errors.push(
      `O abono pecuniário (${safeAbono}d) excede o limite legal de 1/3 do direito (${maxAbonoDays}d — Art. 143 CLT).`
    );
  }

  if (rawPeriods.length === 0) {
    errors.push('Informe ao menos 1 período de gozo de férias.');
  } else if (rawPeriods.length > 3) {
    errors.push(
      `As férias podem ser fracionadas em no máximo 3 períodos (informados: ${rawPeriods.length} — Art. 134 §1º CLT).`
    );
  }

  if (rawPeriods.some((d) => d <= 0)) {
    errors.push('Todos os períodos de gozo devem possuir quantidade positiva de dias.');
  }

  if (rawPeriods.length > 1) {
    const hasAtLeast14 = rawPeriods.some((d) => d >= 14);
    const hasUnder5 = rawPeriods.some((d) => d < 5);
    if (!hasAtLeast14) {
      errors.push('No fracionamento de férias, ao menos um dos períodos deve ter no mínimo 14 dias corridos (Art. 134 §1º CLT).');
    }
    if (hasUnder5) {
      errors.push('No fracionamento de férias, nenhum período pode ser inferior a 5 dias corridos (Art. 134 §1º CLT).');
    }
  }

  const totalEnjoyedDays = rawPeriods.reduce((acc, d) => acc + Math.max(0, d), 0);
  if (totalEnjoyedDays !== targetEnjoyedDays) {
    errors.push(
      `A soma dos períodos de gozo (${totalEnjoyedDays}d) mais o abono (${safeAbono}d) deve totalizar os ${safeEntitled} dias de direito.`
    );
  }

  // Art. 134 §3º CLT: vedado início das férias no período de 2 dias que antecede feriado ou DSR
  const dsrSet = new Set(
    [
      ...(Array.isArray(closedWeekdays) ? closedWeekdays : []),
      ...(fixedDsrWeekday ? [fixedDsrWeekday] : [])
    ]
      .map((w) => String(w || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const holidaySet = new Set(
    (Array.isArray(holidays) ? holidays : [])
      .map((h) => String(h || '').trim().slice(0, 10))
      .filter(Boolean)
  );

  if (Array.isArray(startDates) && (dsrSet.size > 0 || holidaySet.size > 0)) {
    for (const rawStart of startDates) {
      const parsed = parseIsoDateParts(rawStart);
      if (!parsed) continue;
      for (const offset of [0, 1, 2]) {
        const checkIso = addDaysIsoUTC(parsed.iso, offset);
        const wd = getWeekdayKeyUTC(checkIso);
        const isHoliday = holidaySet.has(checkIso);
        const isDsr = wd ? dsrSet.has(wd) : false;
        if (offset === 0 && (isHoliday || isDsr)) {
          errors.push(`Data de início (${parsed.iso}) recai em DSR ou feriado (Art. 134 §3º CLT).`);
          break;
        }
        if (offset > 0 && (isHoliday || isDsr)) {
          errors.push(
            `É vedado o início das férias (${parsed.iso}) no período de 2 dias que antecede feriado ou DSR (${checkIso} — Art. 134 §3º CLT).`
          );
          break;
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    entitledDays: safeEntitled,
    soldAbonoDays: safeAbono,
    maxAbonoDays,
    targetEnjoyedDays,
    totalEnjoyedDays,
    periods: rawPeriods,
    errors,
    warnings
  };
}

function countCycleAvosBetween(cycleStartIso, endIso) {
  const startParts = parseIsoDateParts(cycleStartIso);
  const endParts = parseIsoDateParts(endIso);
  if (!startParts || !endParts || endParts.epochDays < startParts.epochDays) {
    return 0;
  }

  let avos = 0;
  for (let m = 0; m < 36; m += 1) {
    const subStart = addMonthsClampedIsoUTC(startParts.iso, m);
    const nextStart = addMonthsClampedIsoUTC(startParts.iso, m + 1);
    const subEnd = addDaysIsoUTC(nextStart, -1);

    if (endParts.iso < subStart) break;
    if (endParts.iso >= subEnd) {
      avos += 1;
    } else {
      const daysWorked = diffCalendarDaysUTC(subStart, endParts.iso) + 1;
      if (daysWorked >= 15) avos += 1;
      break;
    }
  }
  return avos;
}

function normalizeExistingVacationRow(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: String(readProp(raw, 'id', 'id', '')),
    tenantId: String(readProp(raw, 'tenantId', 'tenant_id', '')),
    unitId: readProp(raw, 'unitId', 'unit_id', null),
    profileId: String(readProp(raw, 'profileId', 'profile_id', '')),
    acquisitiveStart: String(readProp(raw, 'acquisitiveStart', 'acquisitive_start', '')).slice(0, 10),
    acquisitiveEnd: String(readProp(raw, 'acquisitiveEnd', 'acquisitive_end', '')).slice(0, 10),
    concessiveStart: String(readProp(raw, 'concessiveStart', 'concessive_start', '')).slice(0, 10),
    concessiveEnd: String(readProp(raw, 'concessiveEnd', 'concessive_end', '')).slice(0, 10),
    unjustifiedAbsences: Math.max(0, Math.trunc(Number(readProp(raw, 'unjustifiedAbsences', 'unjustified_absences', 0)) || 0)),
    entitledDays: Math.max(0, Math.trunc(Number(readProp(raw, 'entitledDays', 'entitled_days', 30)) || 30)),
    enjoyedDays: Math.max(0, Math.trunc(Number(readProp(raw, 'enjoyedDays', 'enjoyed_days', 0)) || 0)),
    soldAbonoDays: Math.max(0, Math.trunc(Number(readProp(raw, 'soldAbonoDays', 'sold_abono_days', 0)) || 0)),
    enjoymentStart: readProp(raw, 'enjoymentStart', 'enjoyment_start', null),
    enjoymentEnd: readProp(raw, 'enjoymentEnd', 'enjoyment_end', null),
    splitInstallment: Number(readProp(raw, 'splitInstallment', 'split_installment', 1)) || 1,
    status: String(readProp(raw, 'status', 'status', 'accruing')),
    baseSalarySnapshot: round2(readProp(raw, 'baseSalarySnapshot', 'base_salary_snapshot', 0)),
    variableAverageSnapshot: round2(readProp(raw, 'variableAverageSnapshot', 'variable_average_snapshot', 0)),
    grossVacationAmount: round2(readProp(raw, 'grossVacationAmount', 'gross_vacation_amount', 0)),
    constitutionalThirdAmount: round2(readProp(raw, 'constitutionalThirdAmount', 'constitutional_third_amount', 0)),
    abonoAmount: round2(readProp(raw, 'abonoAmount', 'abono_amount', 0)),
    abonoThirdAmount: round2(readProp(raw, 'abonoThirdAmount', 'abono_third_amount', 0)),
    doublePenaltyAmount: round2(readProp(raw, 'doublePenaltyAmount', 'double_penalty_amount', 0)),
    inssDiscount: round2(readProp(raw, 'inssDiscount', 'inss_discount', 0)),
    irrfDiscount: round2(readProp(raw, 'irrfDiscount', 'irrf_discount', 0)),
    netAmount: round2(readProp(raw, 'netAmount', 'net_amount', 0)),
    fgtsAmount: round2(readProp(raw, 'fgtsAmount', 'fgts_amount', 0)),
    paymentDueDate: readProp(raw, 'paymentDueDate', 'payment_due_date', null),
    paidAt: readProp(raw, 'paidAt', 'paid_at', null),
    notes: readProp(raw, 'notes', 'notes', null),
    metadata: readProp(raw, 'metadata', 'metadata', {}) || {}
  };
}

/**
 * Gera os ciclos aquisitivos e concessivos de 12 meses a partir da data de admissão (`hireDate`),
 * aplicando a tabela de faltas (Art. 130) e os alertas de risco de dobra (Art. 137: 90d, 60d, 45d e vencida).
 */
export function buildCollaboratorVacationPeriods(
  collaborator,
  existingVacations = [],
  referenceDateISO = todayIsoUTC()
) {
  const hireIso = String(readProp(collaborator, 'hireDate', 'hire_date', '') || '').slice(0, 10);
  const hireParts = parseIsoDateParts(hireIso);
  if (!hireParts) return [];

  const refParts = parseIsoDateParts(referenceDateISO) || parseIsoDateParts(todayIsoUTC());
  if (!refParts || refParts.epochDays < hireParts.epochDays) return [];

  const profileId = readProp(collaborator, 'id', 'profile_id', null);
  const collaboratorName = readProp(collaborator, 'name', 'collaborator_name', null);
  const terminationIso = String(readProp(collaborator, 'terminationDate', 'termination_date', '') || '').slice(0, 10);
  const terminationParts = parseIsoDateParts(terminationIso);
  const effectiveHorizonIso =
    terminationParts && terminationParts.epochDays < refParts.epochDays
      ? terminationParts.iso
      : refParts.iso;

  const normalizedExisting = (Array.isArray(existingVacations) ? existingVacations : [])
    .map(normalizeExistingVacationRow)
    .filter((rec) => {
      if (!rec) return false;
      if (profileId && rec.profileId && String(rec.profileId) !== String(profileId)) return false;
      return true;
    });

  const summaries = [];
  const MAX_CYCLES = 40;

  for (let k = 0; k < MAX_CYCLES; k += 1) {
    const acquisitiveStart = addYearsClampedIsoUTC(hireParts.iso, k);
    if (acquisitiveStart > effectiveHorizonIso) break;

    const nextCycleStart = addYearsClampedIsoUTC(hireParts.iso, k + 1);
    const acquisitiveEnd = addDaysIsoUTC(nextCycleStart, -1);
    const concessiveStart = nextCycleStart;
    const concessiveNext = addYearsClampedIsoUTC(hireParts.iso, k + 2);
    const concessiveEnd = addDaysIsoUTC(concessiveNext, -1);

    const linkedRecords = normalizedExisting.filter(
      (r) => r.acquisitiveStart === acquisitiveStart && r.status !== 'cancelled'
    );

    const defaultCycleAbsences =
      k === 0 && collaborator && typeof collaborator === 'object'
        ? Math.max(0, Math.trunc(Number(readProp(collaborator, 'unjustifiedAbsences', 'unjustified_absences', 0)) || 0))
        : 0;

    const unjustifiedAbsences =
      linkedRecords.length > 0
        ? Math.max(...linkedRecords.map((r) => r.unjustifiedAbsences))
        : defaultCycleAbsences;

    const entitledDays = getVacationEntitledDaysByAbsences(unjustifiedAbsences);
    const maxAbonoDays = Math.floor(entitledDays / 3);

    const activeOrDoneRecords = linkedRecords.filter(
      (r) => r.status === 'completed' || r.status === 'enjoying' || r.status === 'scheduled'
    );
    const completedRecords = linkedRecords.filter((r) => r.status === 'completed');

    const enjoyedDays = activeOrDoneRecords.reduce((acc, r) => acc + r.enjoyedDays, 0);
    const soldAbonoDays = activeOrDoneRecords.reduce((acc, r) => acc + r.soldAbonoDays, 0);
    const completedDays = completedRecords.reduce((acc, r) => acc + r.enjoyedDays + r.soldAbonoDays, 0);
    const remainingDays = Math.max(0, entitledDays - enjoyedDays - soldAbonoDays);

    const isVested = refParts.iso > acquisitiveEnd;
    const accruedAvos = isVested
      ? 12
      : Math.min(12, countCycleAvosBetween(acquisitiveStart, effectiveHorizonIso));

    const recommendedLatestStart =
      entitledDays > 0 ? addDaysIsoUTC(concessiveEnd, -(Math.max(1, remainingDays || entitledDays) - 1)) : concessiveEnd;
    const noticeDeadlineDate = addDaysIsoUTC(recommendedLatestStart, -30);
    const daysUntilConcessiveEnd = diffCalendarDaysUTC(refParts.iso, concessiveEnd);

    let status = 'accruing';
    let doublePayAlertLevel = 'none';
    let isExpiredDouble = false;
    let alertMessage = null;

    if (entitledDays === 0 || (isVested && completedDays >= entitledDays)) {
      status = 'completed';
    } else if (!isVested) {
      status = 'accruing';
    } else if (daysUntilConcessiveEnd < 0 && completedDays < entitledDays) {
      status = 'expired_double';
      doublePayAlertLevel = 'expired_double';
      isExpiredDouble = true;
      alertMessage = `Período concessivo vencido em ${concessiveEnd} (${Math.abs(daysUntilConcessiveEnd)}d de atraso) — risco de pagamento em dobro (Art. 137 CLT).`;
    } else {
      if (linkedRecords.some((r) => r.status === 'enjoying')) {
        status = 'enjoying';
      } else if (linkedRecords.some((r) => r.status === 'scheduled') && remainingDays === 0) {
        status = 'scheduled';
      } else {
        status = 'available';
      }

      if (completedDays < entitledDays) {
        if (daysUntilConcessiveEnd <= 45) {
          doublePayAlertLevel = 'warn_45d';
          alertMessage = `URGENTE (<= 45d): faltam ${daysUntilConcessiveEnd} dias para o limite concessivo (${concessiveEnd}). Emita aviso prévio de férias imediatamente (Arts. 135 e 137 CLT).`;
        } else if (daysUntilConcessiveEnd <= 60) {
          doublePayAlertLevel = 'warn_60d';
          alertMessage = `ATENÇÃO (<= 60d): faltam ${daysUntilConcessiveEnd} dias para o limite concessivo (${concessiveEnd}). Programe o gozo para evitar dobra (Art. 137 CLT).`;
        } else if (daysUntilConcessiveEnd <= 90) {
          doublePayAlertLevel = 'warn_90d';
          alertMessage = `ALERTA PREVENTIVO (<= 90d): faltam ${daysUntilConcessiveEnd} dias para o limite concessivo (${concessiveEnd}).`;
        }
      }
    }

    summaries.push({
      cycleIndex: k + 1,
      profileId: profileId ? String(profileId) : null,
      collaboratorName: collaboratorName ? String(collaboratorName) : null,
      acquisitiveStart,
      acquisitiveEnd,
      concessiveStart,
      concessiveEnd,
      noticeDeadlineDate,
      recommendedLatestStart,
      unjustifiedAbsences,
      entitledDays,
      maxAbonoDays,
      enjoyedDays,
      soldAbonoDays,
      remainingDays,
      accruedAvos,
      isVested,
      status,
      daysUntilConcessiveEnd,
      doublePayAlertLevel,
      isExpiredDouble,
      alertMessage,
      linkedRecords
    });
  }

  return summaries;
}

/**
 * Calcula o recibo completo de Férias CLT (gozo + 1/3 constitucional + abono pecuniário 1/3 isento
 * + eventual indenização de dobra Art. 137 + INSS/IRRF 2026 + custo patronal com FGTS 8%).
 */
export function calculateVacationPayout(input = {}) {
  const baseSalary = round2(Math.max(0, Number(input?.baseSalary) || 0));
  const variableAverage12m = round2(Math.max(0, Number(input?.variableAverage12m) || 0));
  const remunerationBase = round2(baseSalary + variableAverage12m);
  const dailyRate = remunerationBase / 30;

  const unjustifiedAbsences = Math.max(0, Math.trunc(Number(input?.unjustifiedAbsences) || 0));
  const entitledDays = getVacationEntitledDaysByAbsences(unjustifiedAbsences);
  const maxAbonoDays = Math.floor(entitledDays / 3);

  let soldAbonoDays = 0;
  if (input?.soldAbonoDays !== undefined && input?.soldAbonoDays !== null) {
    soldAbonoDays = Math.max(0, Math.trunc(Number(input.soldAbonoDays) || 0));
  } else if (input?.sellOneThirdAbono) {
    soldAbonoDays = maxAbonoDays;
  }

  const defaultEnjoyed = Math.max(0, entitledDays - Math.min(soldAbonoDays, entitledDays));
  const enjoyedDays =
    input?.enjoyedDays !== undefined && input?.enjoyedDays !== null
      ? Math.max(0, Math.trunc(Number(input.enjoyedDays) || 0))
      : Array.isArray(input?.splitPeriods) && input.splitPeriods.length > 0
        ? input.splitPeriods.reduce((acc, d) => acc + Math.max(0, Math.trunc(Number(d) || 0)), 0)
        : defaultEnjoyed;

  const splitPeriods =
    Array.isArray(input?.splitPeriods) && input.splitPeriods.length > 0
      ? input.splitPeriods.map((d) => Math.trunc(Number(d) || 0))
      : enjoyedDays > 0
        ? [enjoyedDays]
        : [];

  const enjoymentStartParts = parseIsoDateParts(input?.enjoymentStart);
  const enjoymentStart = enjoymentStartParts ? enjoymentStartParts.iso : null;
  const enjoymentEnd =
    enjoymentStart && enjoyedDays > 0 ? addDaysIsoUTC(enjoymentStart, enjoyedDays - 1) : enjoymentStart;
  const noticeDeadlineDate = enjoymentStart ? addDaysIsoUTC(enjoymentStart, -30) : null;
  const paymentDueDate = enjoymentStart ? addDaysIsoUTC(enjoymentStart, -2) : null;

  const splitValidation = validateVacationSplit({
    entitledDays,
    splitPeriods,
    soldAbonoDays,
    startDates: enjoymentStart ? [enjoymentStart] : [],
    closedWeekdays: input?.closedWeekdays,
    fixedDsrWeekday: input?.fixedDsrWeekday,
    holidays: input?.holidays
  });

  // Dias em dobro (Art. 137 CLT + Súmula 81 TST: dias gozados após o término do período concessivo)
  let doublePayDays = 0;
  if (input?.doublePayDays !== undefined && input?.doublePayDays !== null) {
    doublePayDays = Math.max(0, Math.trunc(Number(input.doublePayDays) || 0));
  } else if (input?.isDoublePay) {
    doublePayDays = enjoyedDays;
  } else if (enjoymentStart && enjoymentEnd && input?.concessiveEnd) {
    const concEndParts = parseIsoDateParts(input.concessiveEnd);
    if (concEndParts) {
      if (enjoymentStart > concEndParts.iso) {
        doublePayDays = enjoyedDays;
      } else if (enjoymentEnd > concEndParts.iso) {
        doublePayDays = Math.min(enjoyedDays, diffCalendarDaysUTC(concEndParts.iso, enjoymentEnd));
      }
    }
  }

  const grossEnjoymentAmount = round2(dailyRate * enjoyedDays);
  const constitutionalThirdAmount = round2(grossEnjoymentAmount / 3);

  // Abono Pecuniário (Art. 143 CLT) — isento de INSS, IRRF e FGTS (Art. 28 §9º 'e' Lei 8.212/91)
  const abonoPecuniarioAmount = round2(dailyRate * soldAbonoDays);
  const abonoConstitutionalThirdAmount = round2(abonoPecuniarioAmount / 3);

  // Dobra Art. 137 CLT (natureza indenizatória, adiciona +1x + 1/3 sobre os dias após o concessivo)
  const doubleBasePenalty = round2(dailyRate * doublePayDays);
  const doubleThirdPenalty = round2(doubleBasePenalty / 3);
  const doublePenaltyGrossAmount = round2(doubleBasePenalty + doubleThirdPenalty);

  // Base tributável (somente Valor_Gozo + Terco_Gozo)
  const taxableGrossAmount = round2(grossEnjoymentAmount + constitutionalThirdAmount);
  const totalGrossAmount = round2(
    taxableGrossAmount +
      abonoPecuniarioAmount +
      abonoConstitutionalThirdAmount +
      doublePenaltyGrossAmount
  );

  const inssRes = calculateInss2026(taxableGrossAmount);
  const irrfRes = calculateIrrf2026({
    grossTaxable: taxableGrossAmount,
    inssDiscount: inssRes.totalDiscount,
    dependentsCount: input?.dependentsCount
  });

  const inssDiscount = inssRes.totalDiscount;
  const irrfDiscount = irrfRes.totalTax;
  const totalDiscounts = round2(inssDiscount + irrfDiscount);
  const netEmployeePayout = round2(Math.max(0, totalGrossAmount - totalDiscounts));

  const fgtsRate =
    input?.fgtsRate !== undefined && input?.fgtsRate !== null ? Math.max(0, Number(input.fgtsRate)) : 0.08;
  const patronalInssRate =
    input?.patronalInssRate !== undefined && input?.patronalInssRate !== null
      ? Math.max(0, Number(input.patronalInssRate))
      : 0;

  const employerFgtsAmount = round2(taxableGrossAmount * fgtsRate);
  const employerPatronalInssAmount = round2(taxableGrossAmount * patronalInssRate);
  const totalEmployerCost = round2(totalGrossAmount + employerFgtsAmount + employerPatronalInssAmount);

  return {
    baseSalary,
    variableAverage12m,
    remunerationBase,
    dailyRate: round2(dailyRate),
    unjustifiedAbsences,
    entitledDays,
    maxAbonoDays,
    enjoyedDays,
    soldAbonoDays,
    doublePayDays,
    isDoublePayApplied: doublePayDays > 0,
    splitPeriods,
    splitValidation,
    enjoymentStart,
    enjoymentEnd,
    noticeDeadlineDate,
    paymentDueDate,
    grossEnjoymentAmount,
    constitutionalThirdAmount,
    abonoPecuniarioAmount,
    abonoConstitutionalThirdAmount,
    doublePenaltyGrossAmount,
    taxableGrossAmount,
    totalGrossAmount,
    inssDiscount,
    irrfDiscount,
    irrfMethod: irrfRes.deductionMethod,
    totalDiscounts,
    netEmployeePayout,
    employerFgtsAmount,
    employerPatronalInssAmount,
    totalEmployerCost
  };
}

// ============================================================================
// 5. 13º Salário (Leis 4.090/62 & 4.749/65)
// ============================================================================

function computeYearMonthly13thBreakdown({
  year,
  hireDateIso,
  cutoffDateIso,
  unjustifiedAbsencesByMonth = {}
}) {
  const hireParts = parseIsoDateParts(hireDateIso);
  const cutoffParts = parseIsoDateParts(cutoffDateIso);
  const breakdown = [];

  for (let month = 1; month <= 12; month += 1) {
    const yearMonth = `${year}-${pad2(month)}`;
    const totalDays = daysInMonthUTC(year, month);
    const monthStart = formatIsoUTC(year, month, 1);
    const monthEnd = formatIsoUTC(year, month, totalDays);

    const effectiveStart =
      hireParts && hireParts.iso > monthStart ? hireParts.iso : monthStart;
    const effectiveEnd =
      cutoffParts && cutoffParts.iso < monthEnd ? cutoffParts.iso : monthEnd;

    let activeCalendarDays = 0;
    if (effectiveStart <= effectiveEnd && effectiveStart <= monthEnd && effectiveEnd >= monthStart) {
      activeCalendarDays = diffCalendarDaysUTC(effectiveStart, effectiveEnd) + 1;
    }

    const rawAbs =
      unjustifiedAbsencesByMonth?.[month] ??
      unjustifiedAbsencesByMonth?.[String(month)] ??
      unjustifiedAbsencesByMonth?.[pad2(month)] ??
      unjustifiedAbsencesByMonth?.[yearMonth] ??
      0;
    const unjustifiedAbsences = Math.max(0, Math.trunc(Number(rawAbs) || 0));
    const netWorkedDays = Math.max(0, activeCalendarDays - unjustifiedAbsences);
    const countsAsAvo = netWorkedDays >= 15;

    breakdown.push({
      month,
      yearMonth,
      calendarDaysInMonth: totalDays,
      activeCalendarDays,
      unjustifiedAbsences,
      netWorkedDays,
      countsAsAvo
    });
  }

  return breakdown;
}

/**
 * Calcula a projeção completa do 13º Salário:
 * - Avos (0..12) considerando >= 15 dias trabalhados no mês (líquidos de faltas injustificadas)
 * - Integração de médias anuais variáveis (HE + Adicional Noturno + DSR)
 * - 1ª Parcela (até 30/Nov, 50% bruto, sem INSS/IRRF, com FGTS 8%)
 * - 2ª Parcela (até 20/Dez, descontando 1ª parcela e INSS/IRRF exclusivos sobre o bruto total)
 */
export function calculate13thSalaryProjection(input = {}) {
  const baseSalary = round2(Math.max(0, Number(input?.baseSalary) || 0));
  const variableOvertimeAverage = round2(Math.max(0, Number(input?.variableOvertimeAverage) || 0));
  const variableNightAverage = round2(Math.max(0, Number(input?.variableNightAverage) || 0));
  const variableDsrAverage = round2(Math.max(0, Number(input?.variableDsrAverage) || 0));
  const otherVariableAverage = round2(Math.max(0, Number(input?.otherVariableAverage) || 0));
  const genericVariableAverage = round2(Math.max(0, Number(input?.variableAverage) || 0));

  const itemizedVariableSum = round2(
    variableOvertimeAverage + variableNightAverage + variableDsrAverage + otherVariableAverage
  );
  const totalVariableAverage =
    itemizedVariableSum > 0 && genericVariableAverage === 0
      ? itemizedVariableSum
      : round2(itemizedVariableSum + genericVariableAverage);

  const remunerationBase = round2(baseSalary + totalVariableAverage);

  const refDateParts = parseIsoDateParts(input?.referenceDate) || parseIsoDateParts(input?.terminationDate);
  const referenceYear =
    Number.isFinite(Number(input?.referenceYear)) && Number(input?.referenceYear) >= 2000
      ? Math.trunc(Number(input.referenceYear))
      : refDateParts
        ? refDateParts.year
        : new Date().getUTCFullYear();

  const hireParts = parseIsoDateParts(input?.hireDate);
  const termParts = parseIsoDateParts(input?.terminationDate);
  const yearEndIso = `${referenceYear}-12-31`;

  const cutoffForAccrued = termParts
    ? termParts.iso
    : refDateParts
      ? refDateParts.iso
      : yearEndIso;

  const fullYearCutoff = termParts && termParts.iso < yearEndIso ? termParts.iso : yearEndIso;

  const accruedBreakdown = computeYearMonthly13thBreakdown({
    year: referenceYear,
    hireDateIso: hireParts ? hireParts.iso : `${referenceYear}-01-01`,
    cutoffDateIso: cutoffForAccrued,
    unjustifiedAbsencesByMonth: input?.unjustifiedAbsencesByMonth
  });

  const fullYearBreakdown = computeYearMonthly13thBreakdown({
    year: referenceYear,
    hireDateIso: hireParts ? hireParts.iso : `${referenceYear}-01-01`,
    cutoffDateIso: fullYearCutoff,
    unjustifiedAbsencesByMonth: input?.unjustifiedAbsencesByMonth
  });

  const accruedAvosToDate = accruedBreakdown.filter((m) => m.countsAsAvo).length;
  const projectedFullYearAvos = fullYearBreakdown.filter((m) => m.countsAsAvo).length;

  let eligibleAvos;
  if (input?.avos !== undefined && input?.avos !== null) {
    eligibleAvos = Math.max(0, Math.min(12, Math.trunc(Number(input.avos) || 0)));
  } else if (input?.projectFullYear === true || (!refDateParts && !termParts)) {
    eligibleAvos = projectedFullYearAvos;
  } else {
    eligibleAvos = accruedAvosToDate;
  }

  const monthlyBreakdown =
    input?.projectFullYear === true || (!refDateParts && !termParts)
      ? fullYearBreakdown
      : accruedBreakdown;

  const grossTotalAmount = round2(remunerationBase * (eligibleAvos / 12));
  const firstInstallmentGross =
    input?.firstInstallmentAlreadyPaid !== undefined && input?.firstInstallmentAlreadyPaid !== null
      ? round2(Math.max(0, Number(input.firstInstallmentAlreadyPaid) || 0))
      : round2(grossTotalAmount * 0.50);

  const secondInstallmentGrossBalance = round2(Math.max(0, grossTotalAmount - firstInstallmentGross));

  // Tributação exclusiva na fonte sobre o total bruto do 13º (2ª parcela)
  const inssRes = calculateInss2026(grossTotalAmount);
  const irrfRes = calculateIrrf2026({
    grossTaxable: grossTotalAmount,
    inssDiscount: inssRes.totalDiscount,
    dependentsCount: input?.dependentsCount
  });

  const inssExclusiveDiscount = eligibleAvos > 0 ? inssRes.totalDiscount : 0;
  const irrfExclusiveDiscount = eligibleAvos > 0 ? irrfRes.totalTax : 0;

  const secondInstallmentNet = round2(
    Math.max(0, grossTotalAmount - firstInstallmentGross - inssExclusiveDiscount - irrfExclusiveDiscount)
  );
  const totalEmployeeNet = round2(firstInstallmentGross + secondInstallmentNet);

  const fgtsRate =
    input?.fgtsRate !== undefined && input?.fgtsRate !== null ? Math.max(0, Number(input.fgtsRate)) : 0.08;
  const patronalInssRate =
    input?.patronalInssRate !== undefined && input?.patronalInssRate !== null
      ? Math.max(0, Number(input.patronalInssRate))
      : 0;

  const firstInstallmentFgts = round2(firstInstallmentGross * fgtsRate);
  const secondInstallmentFgts = round2(secondInstallmentGrossBalance * fgtsRate);
  const totalEmployerFgts = round2(firstInstallmentFgts + secondInstallmentFgts);
  const totalEmployerPatronalInss = round2(grossTotalAmount * patronalInssRate);
  const totalEmployerCost = round2(grossTotalAmount + totalEmployerFgts + totalEmployerPatronalInss);

  return {
    referenceYear,
    hireDate: hireParts ? hireParts.iso : null,
    referenceDate: cutoffForAccrued,
    baseSalary,
    variableOvertimeAverage,
    variableNightAverage,
    variableDsrAverage,
    otherVariableAverage,
    totalVariableAverage,
    remunerationBase,
    eligibleAvos,
    accruedAvosToDate,
    projectedFullYearAvos,
    monthlyBreakdown,
    grossTotalAmount,
    firstInstallmentGross,
    firstInstallmentDueDate: `${referenceYear}-11-30`,
    firstInstallmentFgts,
    secondInstallmentGrossBalance,
    secondInstallmentDueDate: `${referenceYear}-12-20`,
    inssExclusiveDiscount,
    irrfExclusiveDiscount,
    irrfDeductionMethod: irrfRes.deductionMethod,
    secondInstallmentNet,
    secondInstallmentFgts,
    totalEmployeeNet,
    totalEmployerFgts,
    totalEmployerPatronalInss,
    totalEmployerCost
  };
}

// ============================================================================
// 6. Simulador de Rescisão — TRCT (7 Modalidades + Lei 12.506/2011)
// ============================================================================

function computeFullYearsWorked(hireIso, terminationIso) {
  const h = parseIsoDateParts(hireIso);
  const t = parseIsoDateParts(terminationIso);
  if (!h || !t || t.epochDays < h.epochDays) return 0;

  let years = 0;
  for (let k = 1; k <= 60; k += 1) {
    const nextStart = addYearsClampedIsoUTC(h.iso, k);
    const cycleEnd = addDaysIsoUTC(nextStart, -1);
    if (t.iso >= cycleEnd) {
      // Se terminou no último dia do ciclo completo ou no aniversário seguinte, completou o ano
      if (t.iso >= nextStart) {
        years = k;
      } else {
        // Terminou exatamente no 365º dia (acquisitiveEnd): para aviso Lei 12.506 completou 1 ano inteiro
        years = k;
        break;
      }
    } else {
      break;
    }
  }
  return years;
}

function countCalendar13thAvosInRange(hireIso, startYear, endIso) {
  const h = parseIsoDateParts(hireIso);
  const e = parseIsoDateParts(endIso);
  if (!h || !e || e.epochDays < h.epochDays) return 0;

  let avos = 0;
  for (let yr = startYear; yr <= e.year; yr += 1) {
    for (let m = 1; m <= 12; m += 1) {
      const dim = daysInMonthUTC(yr, m);
      const mStart = formatIsoUTC(yr, m, 1);
      const mEnd = formatIsoUTC(yr, m, dim);
      if (mStart > e.iso) break;
      const effStart = h.iso > mStart ? h.iso : mStart;
      const effEnd = e.iso < mEnd ? e.iso : mEnd;
      if (effStart <= effEnd) {
        const worked = diffCalendarDaysUTC(effStart, effEnd) + 1;
        if (worked >= 15) avos += 1;
      }
    }
  }
  return avos;
}

/**
 * Simula o Termo de Rescisão do Contrato de Trabalho (TRCT) completo para as 7 modalidades CLT,
 * incluindo Lei 12.506/2011 (30 + 3 dias/ano até 90d), projeção de avos, Arts. 477, 479, 480, 482 e 484-A,
 * FGTS rescisório + Multa (40% / 20% / 0%), Saque FGTS liberado e elegibilidade ao Seguro-Desemprego.
 */
export function simulateTerminationTrct(input = {}) {
  const modality = TERMINATION_MODALITY_LABELS[input?.modality]
    ? input.modality
    : 'sem_justa_causa';
  const modalityLabel = TERMINATION_MODALITY_LABELS[modality];

  const hireParts = parseIsoDateParts(input?.hireDate);
  const termParts = parseIsoDateParts(input?.terminationDate);
  if (!hireParts || !termParts) {
    throw new Error('Datas de admissão (hireDate) e desligamento (terminationDate) válidas no formato YYYY-MM-DD são obrigatórias.');
  }
  if (termParts.epochDays < hireParts.epochDays) {
    throw new Error('A data de desligamento (terminationDate) não pode ser anterior à data de admissão (hireDate).');
  }

  const baseSalary = round2(Math.max(0, Number(input?.baseSalary) || 0));
  const variableAverageMonthly = round2(Math.max(0, Number(input?.variableAverageMonthly) || 0));
  const remunerationBase = round2(baseSalary + variableAverageMonthly);
  const fgtsBalanceInformed = round2(Math.max(0, Number(input?.fgtsBalance) || 0));
  const fgtsRate =
    input?.fgtsRate !== undefined && input?.fgtsRate !== null ? Math.max(0, Number(input.fgtsRate)) : 0.08;

  const isExperienceModality =
    modality === 'termino_experiencia_prazo' ||
    modality === 'termino_experiencia_antecipado_empregador' ||
    modality === 'termino_experiencia_antecipado_empregado';

  let noticeType = input?.noticeType;
  if (isExperienceModality || modality === 'justa_causa') {
    noticeType = 'nao_aplicavel';
  } else if (!noticeType || noticeType === 'nao_aplicavel') {
    noticeType = 'indenizado';
  }

  const fullYearsWorked = computeFullYearsWorked(hireParts.iso, termParts.iso);
  const proportionalNoticeTotalDays =
    modality === 'sem_justa_causa' || modality === 'acordo_mutuo'
      ? Math.min(90, 30 + 3 * fullYearsWorked)
      : modality === 'pedido_demissao'
        ? 30
        : 0;

  // Dias efetivos de aviso indenizado (ou descontados) e projeção do término do contrato (Art. 487 §1º CLT)
  let projectedNoticeDays = 0;
  let effectiveNoticeDays = 0;
  let avisoIndenizadoProvento = 0;
  let avisoNaoTrabalhadoDesconto = 0;

  if (modality === 'sem_justa_causa') {
    if (noticeType === 'indenizado') {
      projectedNoticeDays = proportionalNoticeTotalDays;
      effectiveNoticeDays = proportionalNoticeTotalDays;
      avisoIndenizadoProvento = round2((remunerationBase / 30) * proportionalNoticeTotalDays);
    } else if (noticeType === 'trabalhado') {
      // NT MTE 184/2012: 30d trabalhados + dias adicionais da Lei 12.506 indenizados
      const extraDays = Math.max(0, proportionalNoticeTotalDays - 30);
      projectedNoticeDays = extraDays;
      effectiveNoticeDays = extraDays;
      avisoIndenizadoProvento = round2((remunerationBase / 30) * extraDays);
    }
  } else if (modality === 'acordo_mutuo') {
    // Art. 484-A I 'a' CLT: aviso prévio indenizado pago pela metade (50%)
    if (noticeType === 'indenizado') {
      projectedNoticeDays = proportionalNoticeTotalDays;
      effectiveNoticeDays = round2(proportionalNoticeTotalDays * 0.5);
      avisoIndenizadoProvento = round2(0.50 * (remunerationBase / 30) * proportionalNoticeTotalDays);
    } else if (noticeType === 'trabalhado') {
      const extraDays = Math.max(0, proportionalNoticeTotalDays - 30);
      projectedNoticeDays = extraDays;
      effectiveNoticeDays = round2(extraDays * 0.5);
      avisoIndenizadoProvento = round2(0.50 * (remunerationBase / 30) * extraDays);
    }
  } else if (modality === 'pedido_demissao') {
    if (noticeType === 'indenizado' && input?.discountUnworkedNoticeOnResignation !== false) {
      effectiveNoticeDays = 30;
      avisoNaoTrabalhadoDesconto = round2((baseSalary / 30) * 30);
    }
  }

  const projectedEndDate =
    projectedNoticeDays > 0 ? addDaysIsoUTC(termParts.iso, projectedNoticeDays) : termParts.iso;
  const paymentDeadlineDate = addDaysIsoUTC(termParts.iso, 10); // Art. 477 §6º CLT (10 dias corridos)

  // Saldo de Salário no mês da rescisão
  const dimTermMonth = daysInMonthUTC(termParts.year, termParts.month);
  let defaultWorkedDaysInMonth;
  if (hireParts.year === termParts.year && hireParts.month === termParts.month) {
    defaultWorkedDaysInMonth = Math.min(30, diffCalendarDaysUTC(hireParts.iso, termParts.iso) + 1);
  } else if (termParts.day === dimTermMonth) {
    defaultWorkedDaysInMonth = 30;
  } else {
    defaultWorkedDaysInMonth = Math.min(30, termParts.day);
  }

  const workedDaysInTerminationMonth =
    input?.workedDaysInTerminationMonth !== undefined && input?.workedDaysInTerminationMonth !== null
      ? Math.max(0, Math.min(30, Math.trunc(Number(input.workedDaysInTerminationMonth) || 0)))
      : defaultWorkedDaysInMonth;

  const unjustifiedAbsencesTerminationMonth = Math.max(
    0,
    Math.trunc(Number(input?.unjustifiedAbsencesTerminationMonth) || 0)
  );

  const saldoSalarioAmount = round2((baseSalary / 30) * workedDaysInTerminationMonth);
  const faltasMesAmount = round2((baseSalary / 30) * Math.min(workedDaysInTerminationMonth, unjustifiedAbsencesTerminationMonth));

  // Contrato de Experiência: dias restantes para Arts. 479 / 480 CLT
  let remainingProbationDays = 0;
  if (input?.remainingProbationDays !== undefined && input?.remainingProbationDays !== null) {
    remainingProbationDays = Math.max(0, Math.trunc(Number(input.remainingProbationDays) || 0));
  } else if (input?.probationEndDate) {
    const probParts = parseIsoDateParts(input.probationEndDate);
    if (probParts && probParts.epochDays > termParts.epochDays) {
      remainingProbationDays = diffCalendarDaysUTC(termParts.iso, probParts.iso);
    }
  } else if (
    modality === 'termino_experiencia_antecipado_empregador' ||
    modality === 'termino_experiencia_antecipado_empregado'
  ) {
    const elapsedDays = diffCalendarDaysUTC(hireParts.iso, termParts.iso) + 1;
    if (elapsedDays < 45) remainingProbationDays = 45 - elapsedDays;
    else if (elapsedDays < 90) remainingProbationDays = 90 - elapsedDays;
  }

  const art479IndemnityAmount =
    modality === 'termino_experiencia_antecipado_empregador' && remainingProbationDays > 0
      ? round2(0.50 * (remunerationBase / 30) * remainingProbationDays)
      : 0;

  const art480DiscountAmount =
    modality === 'termino_experiencia_antecipado_empregado' &&
    remainingProbationDays > 0 &&
    input?.applyArt480Indemnity !== false
      ? round2(0.50 * (baseSalary / 30) * remainingProbationDays)
      : 0;

  // Férias Vencidas (devidas em TODAS as 7 modalidades, inclusive Justa Causa — Art. 146 CLT)
  const expiredVacationDaysPending = Math.max(0, Math.trunc(Number(input?.expiredVacationDaysPending) || 0));
  const doubleExpiredVacationDays = Math.max(0, Math.trunc(Number(input?.doubleExpiredVacationDays) || 0));
  const feriasVencidasAmount = round2((remunerationBase / 30) * expiredVacationDaysPending);
  const feriasDobraAmount = round2((remunerationBase / 30) * doubleExpiredVacationDays);

  // Férias Proporcionais + Projeção Aviso Prévio (0 na Justa Causa — Súmula 171 TST)
  let currentCycleYearsOffset = 0;
  for (let k = 1; k <= 60; k += 1) {
    const candStart = addYearsClampedIsoUTC(hireParts.iso, k);
    if (candStart <= termParts.iso) {
      currentCycleYearsOffset = k;
    } else {
      break;
    }
  }
  const currentCycleStartIso = addYearsClampedIsoUTC(hireParts.iso, currentCycleYearsOffset);

  let proportionalVacationAvos = 0;
  let projectedVacationAdditionalAvos = 0;
  if (modality !== 'justa_causa') {
    proportionalVacationAvos = countCycleAvosBetween(currentCycleStartIso, termParts.iso);
    const totalAvosWithProjection = countCycleAvosBetween(currentCycleStartIso, projectedEndDate);
    projectedVacationAdditionalAvos = Math.max(0, totalAvosWithProjection - proportionalVacationAvos);
  }
  const totalVacationAvos = proportionalVacationAvos + projectedVacationAdditionalAvos;

  const cycleAbsences = Math.max(0, Math.trunc(Number(input?.unjustifiedAbsencesCurrentVacationCycle) || 0));
  const cycleEntitledDays = getVacationEntitledDaysByAbsences(cycleAbsences);
  const vacationBaseFactor = cycleEntitledDays / 30;

  const feriasProporcionaisAmount = round2(
    remunerationBase * vacationBaseFactor * (proportionalVacationAvos / 12)
  );
  const feriasProjetadasAvisoAmount = round2(
    remunerationBase * vacationBaseFactor * (projectedVacationAdditionalAvos / 12)
  );

  const totalFeriasBaseForThird = round2(
    feriasVencidasAmount + feriasDobraAmount + feriasProporcionaisAmount + feriasProjetadasAvisoAmount
  );
  const tercoConstitucionalFeriasAmount = round2(totalFeriasBaseForThird / 3);

  // 13º Salário Proporcional + Projeção Aviso Prévio (0 na Justa Causa — Art. 3º Lei 4.090/62)
  let proportional13thAvos = 0;
  let projected13thAdditionalAvos = 0;
  if (modality !== 'justa_causa') {
    proportional13thAvos = countCalendar13thAvosInRange(hireParts.iso, termParts.year, termParts.iso);
    const total13thWithProjection = countCalendar13thAvosInRange(hireParts.iso, termParts.year, projectedEndDate);
    projected13thAdditionalAvos = Math.max(0, total13thWithProjection - proportional13thAvos);
  }
  const total13thAvos = proportional13thAvos + projected13thAdditionalAvos;

  const decimoTerceiroPropAmount = round2(remunerationBase * (proportional13thAvos / 12));
  const decimoTerceiroProjetadoAmount = round2(remunerationBase * (projected13thAdditionalAvos / 12));
  const total13thGrossOnTrct = round2(decimoTerceiroPropAmount + decimoTerceiroProjetadoAmount);

  // Monta rubricas de Proventos
  const proventos = [];
  if (saldoSalarioAmount > 0) {
    proventos.push({
      code: '050',
      label: 'Saldo de Salário',
      legalBasis: 'Art. 457 CLT',
      reference: `${workedDaysInTerminationMonth}d`,
      category: 'provento',
      taxableInss: true,
      taxableIrrf: true,
      taxableFgts: true,
      amount: saldoSalarioAmount
    });
  }
  if (avisoIndenizadoProvento > 0) {
    proventos.push({
      code: '069',
      label:
        modality === 'acordo_mutuo'
          ? 'Aviso Prévio Indenizado (50% — Acordo Art. 484-A)'
          : 'Aviso Prévio Indenizado (Lei 12.506/2011)',
      legalBasis: modality === 'acordo_mutuo' ? 'Art. 484-A I "a" CLT' : 'Art. 487 §1º CLT + Lei 12.506/2011',
      reference: `${effectiveNoticeDays}d`,
      category: 'provento',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: true,
      amount: avisoIndenizadoProvento
    });
  }
  if (art479IndemnityAmount > 0) {
    proventos.push({
      code: '061',
      label: 'Indenização Art. 479 CLT (50% Dias Restantes Experiência)',
      legalBasis: 'Art. 479 CLT',
      reference: `${remainingProbationDays}d restantes (50%)`,
      category: 'provento',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: art479IndemnityAmount
    });
  }
  if (decimoTerceiroPropAmount > 0) {
    proventos.push({
      code: '063',
      label: '13º Salário Proporcional',
      legalBasis: 'Lei 4.090/1962',
      reference: `${proportional13thAvos}/12`,
      category: 'provento',
      taxableInss: true,
      taxableIrrf: true,
      taxableFgts: true,
      amount: decimoTerceiroPropAmount
    });
  }
  if (decimoTerceiroProjetadoAmount > 0) {
    proventos.push({
      code: '070',
      label: '13º Salário (Projeção Aviso-Prévio Indenizado)',
      legalBasis: 'Art. 487 §1º CLT',
      reference: `${projected13thAdditionalAvos}/12`,
      category: 'provento',
      taxableInss: true,
      taxableIrrf: true,
      taxableFgts: true,
      amount: decimoTerceiroProjetadoAmount
    });
  }
  if (feriasVencidasAmount > 0) {
    proventos.push({
      code: '066',
      label: 'Férias Vencidas Indenizadas',
      legalBasis: 'Art. 146 CLT',
      reference: `${expiredVacationDaysPending}d`,
      category: 'provento',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: feriasVencidasAmount
    });
  }
  if (feriasDobraAmount > 0) {
    proventos.push({
      code: '067',
      label: 'Dobra de Férias Vencidas (Art. 137 CLT)',
      legalBasis: 'Art. 137 CLT',
      reference: `${doubleExpiredVacationDays}d`,
      category: 'provento',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: feriasDobraAmount
    });
  }
  if (feriasProporcionaisAmount > 0) {
    proventos.push({
      code: '065',
      label: 'Férias Proporcionais Indenizadas',
      legalBasis: 'Art. 146 Parágrafo Único + Súmula 261 TST',
      reference: `${proportionalVacationAvos}/12`,
      category: 'provento',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: feriasProporcionaisAmount
    });
  }
  if (feriasProjetadasAvisoAmount > 0) {
    proventos.push({
      code: '071',
      label: 'Férias Indenizadas (Projeção Aviso-Prévio)',
      legalBasis: 'Art. 487 §1º CLT',
      reference: `${projectedVacationAdditionalAvos}/12`,
      category: 'provento',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: feriasProjetadasAvisoAmount
    });
  }
  if (tercoConstitucionalFeriasAmount > 0) {
    proventos.push({
      code: '068',
      label: '1/3 Constitucional sobre Férias Indenizadas',
      legalBasis: 'CF/88 Art. 7º XVII',
      reference: '1/3',
      category: 'provento',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: tercoConstitucionalFeriasAmount
    });
  }

  const grossEarningsTotal = round2(proventos.reduce((acc, r) => acc + r.amount, 0));

  // INSS & IRRF separados entre Saldo de Salário e 13º Salário (tributação exclusiva)
  const salaryTaxableBase = round2(Math.max(0, saldoSalarioAmount - faltasMesAmount));
  const inssSalaryDiscount = calculateInss2026(salaryTaxableBase).totalDiscount;
  const irrfSalaryDiscount = calculateIrrf2026({
    grossTaxable: salaryTaxableBase,
    inssDiscount: inssSalaryDiscount,
    dependentsCount: input?.dependentsCount
  }).totalTax;

  const inss13thDiscount = total13thGrossOnTrct > 0 ? calculateInss2026(total13thGrossOnTrct).totalDiscount : 0;
  const irrf13thDiscount =
    total13thGrossOnTrct > 0
      ? calculateIrrf2026({
          grossTaxable: total13thGrossOnTrct,
          inssDiscount: inss13thDiscount,
          dependentsCount: input?.dependentsCount
        }).totalTax
      : 0;

  const firstInstallment13thAlreadyPaid = round2(
    Math.max(0, Number(input?.firstInstallment13thAlreadyPaid) || 0)
  );
  const advancesOrValesDiscount = round2(Math.max(0, Number(input?.advancesOrValesDiscount) || 0));

  // Monta rubricas de Descontos
  const descontos = [];
  if (faltasMesAmount > 0) {
    descontos.push({
      code: '101',
      label: 'Faltas Injustificadas no Mês',
      legalBasis: 'Art. 462 CLT',
      reference: `${unjustifiedAbsencesTerminationMonth}d`,
      category: 'desconto',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: faltasMesAmount
    });
  }
  if (avisoNaoTrabalhadoDesconto > 0) {
    descontos.push({
      code: '113',
      label: 'Aviso Prévio Não Trabalhado (Descontado)',
      legalBasis: 'Art. 487 §2º CLT',
      reference: '30d',
      category: 'desconto',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: avisoNaoTrabalhadoDesconto
    });
  }
  if (art480DiscountAmount > 0) {
    descontos.push({
      code: '114',
      label: 'Indenização Art. 480 CLT (Quebra Antecipada Experiência)',
      legalBasis: 'Art. 480 CLT',
      reference: `${remainingProbationDays}d (50%)`,
      category: 'desconto',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: art480DiscountAmount
    });
  }
  if (firstInstallment13thAlreadyPaid > 0) {
    descontos.push({
      code: '115',
      label: 'Adiantamento 1ª Parcela 13º Salário',
      legalBasis: 'Lei 4.749/1965 Art. 3º',
      reference: '1ª Parc.',
      category: 'desconto',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: firstInstallment13thAlreadyPaid
    });
  }
  if (advancesOrValesDiscount > 0) {
    descontos.push({
      code: '102',
      label: 'Adiantamento Salarial / Vales',
      legalBasis: 'Art. 462 §1º CLT',
      reference: 'Vales',
      category: 'desconto',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: advancesOrValesDiscount
    });
  }
  if (inssSalaryDiscount > 0) {
    descontos.push({
      code: '112.1',
      label: 'Previdência Social (INSS Salário)',
      legalBasis: 'Tabela Progressiva INSS 2026',
      reference: `Base R$ ${salaryTaxableBase.toFixed(2)}`,
      category: 'desconto',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: inssSalaryDiscount
    });
  }
  if (inss13thDiscount > 0) {
    descontos.push({
      code: '112.2',
      label: 'Previdência Social — 13º Salário',
      legalBasis: 'Tabela Progressiva INSS 2026 (Exclusiva)',
      reference: `Base R$ ${total13thGrossOnTrct.toFixed(2)}`,
      category: 'desconto',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: inss13thDiscount
    });
  }
  if (irrfSalaryDiscount > 0) {
    descontos.push({
      code: '114.1',
      label: 'IRRF sobre Saldo de Salário',
      legalBasis: 'Tabela Progressiva IRRF 2026',
      reference: `Base R$ ${salaryTaxableBase.toFixed(2)}`,
      category: 'desconto',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: irrfSalaryDiscount
    });
  }
  if (irrf13thDiscount > 0) {
    descontos.push({
      code: '114.2',
      label: 'IRRF Exclusivo sobre 13º Salário',
      legalBasis: 'Tabela Progressiva IRRF 2026 (Exclusiva)',
      reference: `Base R$ ${total13thGrossOnTrct.toFixed(2)}`,
      category: 'desconto',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: irrf13thDiscount
    });
  }

  const discountsTotal = round2(descontos.reduce((acc, r) => acc + r.amount, 0));
  const netEmployeePayout = round2(Math.max(0, grossEarningsTotal - discountsTotal));

  // FGTS do mês / 13º / Aviso Indenizado (Súmula 305 TST) + Multa Rescisória (40% / 20% / 0%)
  const fgtsMonthAndNoticeBase = round2(salaryTaxableBase + total13thGrossOnTrct + avisoIndenizadoProvento);
  const fgtsMonthAndNoticeDeposit = round2(fgtsMonthAndNoticeBase * fgtsRate);
  const fgtsBaseForFine = round2(fgtsBalanceInformed + fgtsMonthAndNoticeDeposit);

  let fgtsFineRate = 0;
  let fgtsWithdrawalRate = 0;
  let eligibleForUnemploymentInsurance = false;
  let unemploymentInsuranceNote = 'Modalidade sem direito às guias do Seguro-Desemprego.';

  if (modality === 'sem_justa_causa') {
    fgtsFineRate = 0.40;
    fgtsWithdrawalRate = 1.00;
    eligibleForUnemploymentInsurance = true;
    unemploymentInsuranceNote =
      'Emissão de Requerimento do Seguro-Desemprego habilitada (sujeita à carência legal de meses trabalhados conforme 1ª, 2ª ou 3ª+ solicitação — Lei 7.998/90).';
  } else if (modality === 'acordo_mutuo') {
    fgtsFineRate = 0.20;
    fgtsWithdrawalRate = 0.80;
    eligibleForUnemploymentInsurance = false;
    unemploymentInsuranceNote =
      'A extinção por acordo mútuo não autoriza o ingresso no Programa de Seguro-Desemprego (Art. 484-A §2º CLT).';
  } else if (modality === 'termino_experiencia_prazo') {
    fgtsFineRate = 0;
    fgtsWithdrawalRate = 1.00;
    eligibleForUnemploymentInsurance = false;
    unemploymentInsuranceNote =
      'Término normal de contrato a prazo determinado libera saque de 100% do FGTS sem multa rescisória e sem Seguro-Desemprego.';
  } else if (modality === 'termino_experiencia_antecipado_empregador') {
    fgtsFineRate = 0.40;
    fgtsWithdrawalRate = 1.00;
    eligibleForUnemploymentInsurance = false;
    unemploymentInsuranceNote =
      'Rescisão antecipada de contrato de experiência pelo empregador gera multa de 40% e saque integral do FGTS (Art. 14 Dec. 99.684/90).';
  }

  const fgtsFineAmount = round2(fgtsBaseForFine * fgtsFineRate);
  const fgtsTotalAccountWithFine = round2(fgtsBaseForFine + fgtsFineAmount);
  const fgtsWithdrawalUnlockedAmount = round2(fgtsTotalAccountWithFine * fgtsWithdrawalRate);

  const fgtsEMulta = [];
  if (fgtsMonthAndNoticeDeposit > 0) {
    fgtsEMulta.push({
      code: 'FGTS_MES',
      label: 'FGTS Rescisório (8% s/ Saldo, 13º e Aviso Indenizado)',
      legalBasis: 'Lei 8.036/1990 + Súmula 305 TST',
      reference: `${(fgtsRate * 100).toFixed(0)}%`,
      category: 'fgts_e_multa',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: fgtsMonthAndNoticeDeposit
    });
  }
  if (fgtsFineAmount > 0) {
    fgtsEMulta.push({
      code: 'FGTS_MULTA',
      label: `Multa Rescisória FGTS (${Math.round(fgtsFineRate * 100)}%)`,
      legalBasis: modality === 'acordo_mutuo' ? 'Art. 484-A I "b" CLT' : 'Art. 18 §1º Lei 8.036/1990',
      reference: `${Math.round(fgtsFineRate * 100)}% s/ R$ ${fgtsBaseForFine.toFixed(2)}`,
      category: 'fgts_e_multa',
      taxableInss: false,
      taxableIrrf: false,
      taxableFgts: false,
      amount: fgtsFineAmount
    });
  }

  // Desembolso total do empregador = líquido pago ao colaborador + tributos retidos (INSS/IRRF a recolher via DARF) + FGTS rescisório + Multa FGTS
  const withheldGovernmentTaxes = round2(
    inssSalaryDiscount + inss13thDiscount + irrfSalaryDiscount + irrf13thDiscount
  );
  const employerOffsetDiscounts = round2(
    faltasMesAmount + avisoNaoTrabalhadoDesconto + art480DiscountAmount + firstInstallment13thAlreadyPaid + advancesOrValesDiscount
  );
  const effectiveGrossDisbursedByEmployer = round2(
    Math.max(netEmployeePayout + withheldGovernmentTaxes, Math.max(0, grossEarningsTotal - employerOffsetDiscounts))
  );
  const totalEmployerDisbursement = round2(
    effectiveGrossDisbursedByEmployer + fgtsMonthAndNoticeDeposit + fgtsFineAmount
  );

  return {
    profileId: input?.profileId ? String(input.profileId) : null,
    collaboratorName: String(input?.collaboratorName || 'Colaborador').trim() || 'Colaborador',
    modality,
    modalityLabel,
    noticeType,
    hireDate: hireParts.iso,
    terminationDate: termParts.iso,
    projectedEndDate,
    paymentDeadlineDate,
    baseSalary,
    variableAverageMonthly,
    remunerationBase,
    fgtsBalanceInformed,
    fullYearsWorked,
    workedDaysInTerminationMonth,
    proportionalNoticeTotalDays,
    effectiveNoticeDays,
    remainingProbationDays,
    proportionalVacationAvos,
    projectedVacationAdditionalAvos,
    totalVacationAvos,
    proportional13thAvos,
    projected13thAdditionalAvos,
    total13thAvos,
    proventos,
    descontos,
    fgtsEMulta,
    grossEarningsTotal,
    inssSalaryDiscount,
    inss13thDiscount,
    irrfSalaryDiscount,
    irrf13thDiscount,
    discountsTotal,
    netEmployeePayout,
    fgtsMonthAndNoticeDeposit,
    fgtsBaseForFine,
    fgtsFineRate,
    fgtsFineAmount,
    fgtsTotalAccountWithFine,
    fgtsWithdrawalRate,
    fgtsWithdrawalUnlockedAmount,
    eligibleForUnemploymentInsurance,
    unemploymentInsuranceNote,
    totalEmployerDisbursement
  };
}

// ============================================================================
// 7. Diagnóstico de Prontidão do Estabelecimento (`evaluateEstablishmentReadiness`)
// ============================================================================

function normalizeWeekdayList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    const key = String(item || '').trim().toLowerCase().slice(0, 3);
    if (ALL_WEEKDAYS.includes(key) && !out.includes(key)) {
      out.push(key);
    }
  }
  return out;
}

/**
 * Avalia a prontidão e parametrização do estabelecimento para o módulo RH & Gestão de Pessoas 360º:
 * - Verifica `onboardingCompleted` (`requiresParameterizationModal = !onboardingCompleted`)
 * - Distingue itens pré-preenchidos conhecidos (ex.: Burguer Plus Domingo fechado + 42h / 8h24m / div 210)
 *   dos itens pendentes do estabelecimento e lacunas cadastrais de colaboradores (`baseSalary`, `hireDate`, `cpf`, vagas urgentes)
 * - Retorna `actionKey` e `actionRoute` de deep-link para cada item.
 */
export function evaluateEstablishmentReadiness({
  settings = {},
  collaborators = [],
  slots = [],
  sectors = []
} = {}) {
  const onboardingCompleted = Boolean(
    readProp(settings, 'onboardingCompleted', 'onboarding_completed', false)
  );
  const requiresParameterizationModal = !onboardingCompleted;

  const legislationRegime = String(
    readProp(settings, 'legislationRegime', 'legislation_regime', 'ec141_2026_42h') || 'ec141_2026_42h'
  );
  const legalWeeklyHours = Number(readProp(settings, 'legalWeeklyHours', 'legal_weekly_hours', 0)) || 0;
  const legalDailyMinutes = Number(readProp(settings, 'legalDailyMinutes', 'legal_daily_minutes', 0)) || 0;
  const monthlyDivisor = Number(readProp(settings, 'monthlyDivisor', 'monthly_divisor', 0)) || 0;

  const closedWeekdays = normalizeWeekdayList(
    readProp(settings, 'closedWeekdays', 'closed_weekdays', [])
  );
  const rawFixedDsr = readProp(settings, 'fixedDsrWeekday', 'fixed_dsr_weekday', null);
  const fixedDsrWeekday =
    rawFixedDsr && ALL_WEEKDAYS.includes(String(rawFixedDsr).trim().toLowerCase().slice(0, 3))
      ? String(rawFixedDsr).trim().toLowerCase().slice(0, 3)
      : null;
  const operatingDays = normalizeWeekdayList(
    readProp(settings, 'operatingDays', 'operating_days', [])
  );

  const taxRegime = String(readProp(settings, 'taxRegime', 'tax_regime', '') || '').trim();
  const cctUnionName = String(readProp(settings, 'cctUnionName', 'cct_union_name', '') || '').trim();
  const cctBaseMonth = Number(readProp(settings, 'cctBaseMonth', 'cct_base_month', 0)) || 0;
  const accountingOfficeName = String(
    readProp(settings, 'accountingOfficeName', 'accounting_office_name', '') || ''
  ).trim();
  const accountingOfficeEmail = String(
    readProp(settings, 'accountingOfficeEmail', 'accounting_office_email', '') || ''
  ).trim();

  const safeSectors = Array.isArray(sectors) ? sectors : [];
  const safeSlots = Array.isArray(slots) ? slots.filter((s) => readProp(s, 'status', 'status', 'hired') !== 'inactive') : [];
  const safeCollaborators = (Array.isArray(collaborators) ? collaborators : []).filter((c) => {
    if (!c || typeof c !== 'object') return false;
    const name = String(readProp(c, 'name', 'name', '') || '').trim();
    if (SYNTHETIC_TOTEM_PROFILE_REGEX.test(name)) return false;
    const isActive = readProp(c, 'isActive', 'is_active', true) !== false;
    const lifecycle = String(readProp(c, 'lifecycleStatus', 'lifecycle_status', 'active') || 'active');
    return isActive && lifecycle !== 'terminated';
  });

  // Map slotted profile IDs and slot salaries
  const slotByProfileId = new Map();
  for (const slot of safeSlots) {
    const pid = readProp(slot, 'profileId', 'profile_id', null);
    if (pid) slotByProfileId.set(String(pid), slot);
  }

  const missingSalaryCollabs = [];
  const missingHireDateCollabs = [];
  const missingCpfCollabs = [];
  const unslottedCollabs = [];
  const collaboratorGaps = [];

  for (const collab of safeCollaborators) {
    const id = String(readProp(collab, 'id', 'id', ''));
    const name = String(readProp(collab, 'name', 'name', 'Colaborador')).trim() || 'Colaborador';
    const linkedSlot = slotByProfileId.get(id);

    const rawSalary = readProp(collab, 'baseSalary', 'base_salary', null);
    const slotSalary = linkedSlot ? readProp(linkedSlot, 'baseSalary', 'base_salary', null) : null;
    const effectiveSalary = Number(rawSalary ?? slotSalary ?? 0);

    const hireDate = String(readProp(collab, 'hireDate', 'hire_date', '') || '').trim();
    const cpfDigits = sanitizeCpfDigits(readProp(collab, 'cpf', 'cpf', ''));
    const cargoId = readProp(collab, 'cargoId', 'cargo_id', null) || (linkedSlot ? readProp(linkedSlot, 'cargoId', 'cargo_id', null) : null);
    const workforceSlotId = readProp(collab, 'workforceSlotId', 'workforce_slot_id', null) || (linkedSlot ? readProp(linkedSlot, 'id', 'id', null) : null);
    const pisDigits = sanitizeCpfDigits(readProp(collab, 'pisPasep', 'pis_pasep', ''));

    const missingFields = [];
    if (!Number.isFinite(effectiveSalary) || effectiveSalary <= 0) {
      missingSalaryCollabs.push({ id, name });
      missingFields.push('baseSalary');
    }
    if (!parseIsoDateParts(hireDate)) {
      missingHireDateCollabs.push({ id, name });
      missingFields.push('hireDate');
    }
    if (cpfDigits.length !== 11) {
      missingCpfCollabs.push({ id, name });
      missingFields.push('cpf');
    }
    if (!cargoId) missingFields.push('cargoId');
    if (!workforceSlotId) {
      unslottedCollabs.push({ id, name });
      missingFields.push('workforceSlotId');
    }
    if (!pisDigits) missingFields.push('pisPasep');

    if (missingFields.length > 0) {
      const primaryActionKey = missingFields.includes('baseSalary')
        ? 'complete_collaborator_salaries'
        : missingFields.includes('hireDate')
          ? 'complete_collaborator_hire_dates'
          : missingFields.includes('cpf')
            ? 'complete_collaborator_documents'
            : 'assign_collaborators_to_slots';

      collaboratorGaps.push({
        profileId: id,
        name,
        missingFields,
        actionKey: primaryActionKey,
        actionRoute: primaryActionKey === 'assign_collaborators_to_slots' ? '/rh/escala' : '/rh/colaboradores'
      });
    }
  }

  const openVacancies = safeSlots.filter((s) => readProp(s, 'status', 'status', '') === 'open_vacancy');
  const urgentOpenVacancies = openVacancies.filter((s) => {
    const urg = String(readProp(s, 'urgency', 'vacancy_urgency', 'normal') || 'normal');
    return urg === 'urgent';
  });

  const allChecks = [];

  // 1. Confirmação do Onboarding / Parametrização do Estabelecimento (15 pts)
  allChecks.push({
    key: 'onboarding_confirmation',
    category: 'establishment',
    title: 'Confirmação da Parametrização do Estabelecimento',
    description: onboardingCompleted
      ? 'Contexto trabalhista, dias de funcionamento e DSR confirmados pelo gestor.'
      : 'Revise e confirme os parâmetros pré-detectados do estabelecimento (funcionamento, DSR fixo e jornada 42h).',
    status: onboardingCompleted ? 'complete' : 'prefilled_unconfirmed',
    severity: onboardingCompleted ? 'ok' : 'blocker',
    weight: 15,
    earnedWeight: onboardingCompleted ? 15 : 0,
    currentValueSummary: onboardingCompleted ? 'Confirmado' : 'Aguardando revisão e confirmação do gestor',
    affectedCount: onboardingCompleted ? 0 : 1,
    affectedIds: [],
    affectedNames: [],
    actionKey: 'open_parameterization_modal',
    actionRoute: '/rh/configuracoes',
    actionLabel: 'Revisar & Confirmar Parametrização'
  });

  // 2. Regime Legal de Jornada 2026 (42h / 8h24m / Divisor 210) (15 pts)
  const hasValidLegislation = legalWeeklyHours > 0 && legalDailyMinutes > 0 && monthlyDivisor > 0;
  const dailyH = Math.floor(legalDailyMinutes / 60);
  const dailyM = legalDailyMinutes % 60;
  const legislationSummary = hasValidLegislation
    ? `${legalWeeklyHours}h/sem • ${dailyH}h${pad2(dailyM)}m/dia (${legalDailyMinutes} min) • Divisor ${monthlyDivisor}`
    : null;

  allChecks.push({
    key: 'legislation_regime',
    category: 'legislation',
    title: 'Regime de Jornada & Divisor Mensal (EC 141/2026)',
    description: hasValidLegislation
      ? `Configurado em ${legislationSummary} (${legislationRegime}).`
      : 'Defina a carga horária semanal legal, minutos diários normais e divisor mensal.',
    status: hasValidLegislation
      ? onboardingCompleted
        ? 'complete'
        : 'prefilled_unconfirmed'
      : 'missing',
    severity: hasValidLegislation ? 'ok' : 'blocker',
    weight: 15,
    earnedWeight: hasValidLegislation ? 15 : 0,
    currentValueSummary: legislationSummary,
    affectedCount: hasValidLegislation ? 0 : 1,
    affectedIds: [],
    affectedNames: [],
    actionKey: 'configure_legislation_regime',
    actionRoute: '/rh/configuracoes',
    actionLabel: 'Configurar Jornada Legal'
  });

  // 3. Dias de Funcionamento, Fechamento & DSR Fixo (15 pts)
  const hasOperatingSchedule = operatingDays.length > 0;
  const closedLabels = closedWeekdays.map((d) => WEEKDAY_LABELS_PT[d] || d).join(', ');
  const scheduleSummary = hasOperatingSchedule
    ? `${operatingDays.length} dias abertos/sem${closedLabels ? ` • Fechado: ${closedLabels}` : ' • Aberto 7 dias'}${fixedDsrWeekday ? ` • DSR fixo: ${WEEKDAY_LABELS_PT[fixedDsrWeekday] || fixedDsrWeekday}` : ''}`
    : null;

  allChecks.push({
    key: 'operating_days_and_dsr',
    category: 'establishment',
    title: 'Dias de Funcionamento & Folga Fixa (DSR)',
    description: hasOperatingSchedule
      ? `Operação configurada: ${scheduleSummary}.`
      : 'Informe os dias de abertura da loja e eventuais dias fechados (DSR coletivo).',
    status: hasOperatingSchedule
      ? onboardingCompleted
        ? 'complete'
        : 'prefilled_unconfirmed'
      : 'missing',
    severity: hasOperatingSchedule ? 'ok' : 'blocker',
    weight: 15,
    earnedWeight: hasOperatingSchedule ? 15 : 0,
    currentValueSummary: scheduleSummary,
    affectedCount: hasOperatingSchedule ? 0 : 1,
    affectedIds: [],
    affectedNames: [],
    actionKey: 'configure_operating_schedule',
    actionRoute: '/rh/configuracoes',
    actionLabel: 'Definir Funcionamento & DSR'
  });

  // 4. Setores Operacionais Configurados (10 pts)
  const hasSectors = safeSectors.length > 0;
  const sectorNames = safeSectors
    .map((s) => String(readProp(s, 'name', 'name', '')).trim())
    .filter(Boolean);

  allChecks.push({
    key: 'sectors_configured',
    category: 'sectors',
    title: 'Setores & Janelas Operacionais',
    description: hasSectors
      ? `${safeSectors.length} setor(es) ativo(s): ${sectorNames.join(', ')}.`
      : 'Cadastre os setores operacionais (ex.: Cozinha, Salão, Bar) e seus horários.',
    status: hasSectors ? 'complete' : 'missing',
    severity: hasSectors ? 'ok' : 'important',
    weight: 10,
    earnedWeight: hasSectors ? 10 : 0,
    currentValueSummary: hasSectors ? `${safeSectors.length} setor(es): ${sectorNames.join(', ')}` : null,
    affectedCount: hasSectors ? 0 : 1,
    affectedIds: [],
    affectedNames: [],
    actionKey: 'configure_sectors',
    actionRoute: '/rh/escala',
    actionLabel: 'Configurar Setores'
  });

  // 5. Regime Tributário & Sindicato / CCT (10 pts)
  const hasTax = Boolean(taxRegime);
  const hasCct = Boolean(cctUnionName) && cctBaseMonth >= 1 && cctBaseMonth <= 12;
  const taxCctEarned = (hasTax ? 5 : 0) + (hasCct ? 5 : 0);

  allChecks.push({
    key: 'tax_and_cct_context',
    category: 'legislation',
    title: 'Regime Tributário & Convenção Coletiva (CCT)',
    description:
      hasTax && hasCct
        ? `Regime ${taxRegime} • Sindicato ${cctUnionName} (Data-base mês ${cctBaseMonth}).`
        : hasTax
          ? `Regime ${taxRegime} definido; informe o Sindicato/CCT e o mês da data-base.`
          : 'Informe o regime tributário (Simples/Presumido/Real) e o Sindicato/CCT da categoria.',
    status: hasTax && hasCct ? 'complete' : 'missing',
    severity: hasTax && hasCct ? 'ok' : 'recommended',
    weight: 10,
    earnedWeight: taxCctEarned,
    currentValueSummary: hasTax
      ? `Regime: ${taxRegime}${cctUnionName ? ` • CCT: ${cctUnionName}` : ' • CCT pendente'}`
      : null,
    affectedCount: hasTax && hasCct ? 0 : 1,
    affectedIds: [],
    affectedNames: [],
    actionKey: 'configure_tax_and_cct',
    actionRoute: '/rh/configuracoes',
    actionLabel: 'Completar Regime & CCT'
  });

  // 6. Escritório Contábil (5 pts)
  const hasAccountingOffice = Boolean(accountingOfficeName || accountingOfficeEmail);
  allChecks.push({
    key: 'accounting_office_contact',
    category: 'establishment',
    title: 'Escritório de Contabilidade / DP',
    description: hasAccountingOffice
      ? `Contabilidade vinculada: ${[accountingOfficeName, accountingOfficeEmail].filter(Boolean).join(' • ')}.`
      : 'Cadastre o nome e e-mail do escritório contábil para integração de folha e guias.',
    status: hasAccountingOffice ? 'complete' : 'missing',
    severity: hasAccountingOffice ? 'ok' : 'recommended',
    weight: 5,
    earnedWeight: hasAccountingOffice ? 5 : 0,
    currentValueSummary: hasAccountingOffice
      ? [accountingOfficeName, accountingOfficeEmail].filter(Boolean).join(' • ')
      : null,
    affectedCount: hasAccountingOffice ? 0 : 1,
    affectedIds: [],
    affectedNames: [],
    actionKey: 'configure_accounting_office',
    actionRoute: '/rh/configuracoes',
    actionLabel: 'Vincular Contabilidade'
  });

  const activeCount = safeCollaborators.length;

  // 7. Salário Base dos Colaboradores (12 pts)
  const salaryOkRatio =
    activeCount > 0 ? Math.max(0, activeCount - missingSalaryCollabs.length) / activeCount : 0;
  const salaryComplete = activeCount > 0 && missingSalaryCollabs.length === 0;
  allChecks.push({
    key: 'collaborator_base_salaries',
    category: 'collaborators',
    title: 'Salário Base dos Colaboradores Ativos',
    description:
      activeCount === 0
        ? 'Nenhum colaborador ativo cadastrado no quadro.'
        : salaryComplete
          ? `Todos os ${activeCount} colaboradores ativos possuem salário base configurado.`
          : `${missingSalaryCollabs.length} de ${activeCount} colaborador(es) sem salário base informado.`,
    status: salaryComplete ? 'complete' : 'missing',
    severity: salaryComplete ? 'ok' : 'important',
    weight: 12,
    earnedWeight: round2(12 * salaryOkRatio),
    currentValueSummary:
      activeCount > 0 ? `${activeCount - missingSalaryCollabs.length}/${activeCount} com salário` : '0 colaboradores',
    affectedCount: missingSalaryCollabs.length || (activeCount === 0 ? 1 : 0),
    affectedIds: missingSalaryCollabs.map((c) => c.id),
    affectedNames: missingSalaryCollabs.map((c) => c.name),
    actionKey: 'complete_collaborator_salaries',
    actionRoute: '/rh/colaboradores',
    actionLabel: 'Preencher Salários Base'
  });

  // 8. Data de Admissão (`hireDate`) para Férias & 13º (8 pts)
  const hireOkRatio =
    activeCount > 0 ? Math.max(0, activeCount - missingHireDateCollabs.length) / activeCount : 0;
  const hireComplete = activeCount > 0 && missingHireDateCollabs.length === 0;
  allChecks.push({
    key: 'collaborator_hire_dates',
    category: 'collaborators',
    title: 'Datas de Admissão (Ciclos de Férias & 13º)',
    description:
      activeCount === 0
        ? 'Cadastre colaboradores com data de admissão para cálculo de Férias e 13º.'
        : hireComplete
          ? `Todos os ${activeCount} colaboradores possuem data de admissão cadastrada.`
          : `${missingHireDateCollabs.length} colaborador(es) sem data de admissão (necessária para Férias, 13º e TRCT).`,
    status: hireComplete ? 'complete' : 'missing',
    severity: hireComplete ? 'ok' : 'important',
    weight: 8,
    earnedWeight: round2(8 * hireOkRatio),
    currentValueSummary:
      activeCount > 0 ? `${activeCount - missingHireDateCollabs.length}/${activeCount} com admissão` : '0 colaboradores',
    affectedCount: missingHireDateCollabs.length || (activeCount === 0 ? 1 : 0),
    affectedIds: missingHireDateCollabs.map((c) => c.id),
    affectedNames: missingHireDateCollabs.map((c) => c.name),
    actionKey: 'complete_collaborator_hire_dates',
    actionRoute: '/rh/colaboradores',
    actionLabel: 'Informar Datas de Admissão'
  });

  // 9. CPF dos Colaboradores para Conciliação Contábil (5 pts)
  const cpfOkRatio =
    activeCount > 0 ? Math.max(0, activeCount - missingCpfCollabs.length) / activeCount : 0;
  const cpfComplete = activeCount > 0 && missingCpfCollabs.length === 0;
  allChecks.push({
    key: 'collaborator_cpfs',
    category: 'collaborators',
    title: 'CPF dos Colaboradores (Vínculo Folha & Ponto)',
    description:
      activeCount === 0
        ? 'Cadastre o CPF dos colaboradores para conciliação automática da folha.'
        : cpfComplete
          ? `Todos os ${activeCount} colaboradores possuem CPF válido de 11 dígitos.`
          : `${missingCpfCollabs.length} colaborador(es) sem CPF cadastrado para conciliação automática de holerites.`,
    status: cpfComplete ? 'complete' : 'missing',
    severity: cpfComplete ? 'ok' : 'recommended',
    weight: 5,
    earnedWeight: round2(5 * cpfOkRatio),
    currentValueSummary:
      activeCount > 0 ? `${activeCount - missingCpfCollabs.length}/${activeCount} com CPF` : '0 colaboradores',
    affectedCount: missingCpfCollabs.length || (activeCount === 0 ? 1 : 0),
    affectedIds: missingCpfCollabs.map((c) => c.id),
    affectedNames: missingCpfCollabs.map((c) => c.name),
    actionKey: 'complete_collaborator_documents',
    actionRoute: '/rh/colaboradores',
    actionLabel: 'Completar CPFs & Documentos'
  });

  // 10. Vagas Abertas Urgentes no Quadro 5x2 (5 pts)
  const noUrgentVacancies = urgentOpenVacancies.length === 0;
  const urgentLabels = urgentOpenVacancies.map((s) =>
    String(readProp(s, 'roleTitle', 'title', 'Vaga Aberta')).trim()
  );
  allChecks.push({
    key: 'open_urgent_vacancies',
    category: 'vacancies',
    title: 'Cobertura de Vagas Críticas / Urgentes (Escala 5x2)',
    description: noUrgentVacancies
      ? openVacancies.length === 0
        ? 'Quadro de vagas 100% preenchido sem posições em aberto.'
        : `${openVacancies.length} vaga(s) em aberto (nenhuma marcada como urgente).`
      : `${urgentOpenVacancies.length} vaga(s) urgente(s) em aberto exigindo contratação para cobertura 5x2.`,
    status: noUrgentVacancies ? 'complete' : 'warning',
    severity: noUrgentVacancies ? 'ok' : 'important',
    weight: 5,
    earnedWeight: noUrgentVacancies ? 5 : 0,
    currentValueSummary: noUrgentVacancies
      ? `${openVacancies.length} vaga(s) aberta(s)`
      : `${urgentOpenVacancies.length} vaga(s) urgente(s): ${urgentLabels.join(', ')}`,
    affectedCount: urgentOpenVacancies.length,
    affectedIds: urgentOpenVacancies.map((s) => String(readProp(s, 'id', 'id', ''))).filter(Boolean),
    affectedNames: urgentLabels,
    actionKey: 'fill_open_urgent_vacancies',
    actionRoute: '/rh/escala',
    actionLabel: 'Contratar / Preencher Vagas'
  });

  const totalEarned = allChecks.reduce((acc, item) => acc + item.earnedWeight, 0);
  const scorePercent = Math.max(0, Math.min(100, Math.round(totalEarned)));

  const knownPrefilledItems = allChecks.filter(
    (c) =>
      (c.status === 'complete' || c.status === 'prefilled_unconfirmed') &&
      c.key !== 'onboarding_confirmation' &&
      c.earnedWeight > 0
  );

  const missingEstablishmentItems = allChecks.filter(
    (c) =>
      (c.category === 'establishment' || c.category === 'legislation' || c.category === 'sectors') &&
      c.status !== 'complete'
  );

  const missingCollaboratorItems = allChecks.filter(
    (c) =>
      (c.category === 'collaborators' || c.category === 'vacancies') &&
      c.status !== 'complete'
  );

  let readinessLevel = 'ready';
  if (scorePercent < 45 || (!hasValidLegislation && !hasOperatingSchedule)) {
    readinessLevel = 'critical';
  } else if (requiresParameterizationModal) {
    readinessLevel = 'needs_confirmation';
  } else if (missingEstablishmentItems.length > 0 || missingCollaboratorItems.length > 0) {
    readinessLevel = 'incomplete';
  }

  return {
    scorePercent,
    readinessLevel,
    requiresParameterizationModal,
    onboardingCompleted,
    legislationRegime,
    legalWeeklyHours: legalWeeklyHours || 42,
    legalDailyMinutes: legalDailyMinutes || 504,
    monthlyDivisor: monthlyDivisor || 210,
    closedWeekdays,
    fixedDsrWeekday,
    operatingDays,
    knownPrefilledItems,
    missingEstablishmentItems,
    missingCollaboratorItems,
    allChecks,
    collaboratorGaps,
    counts: {
      activeCollaborators: activeCount,
      missingBaseSalaryCount: missingSalaryCollabs.length,
      missingHireDateCount: missingHireDateCollabs.length,
      missingCpfCount: missingCpfCollabs.length,
      unslottedCollaboratorsCount: unslottedCollabs.length,
      totalSlots: safeSlots.length,
      openVacanciesCount: openVacancies.length,
      urgentOpenVacanciesCount: urgentOpenVacancies.length,
      sectorsCount: safeSectors.length
    }
  };
}
