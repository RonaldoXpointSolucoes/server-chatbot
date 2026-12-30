import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  INSS_2026_CEILING,
  INSS_2026_MIN_WAGE,
  IRRF_2026_DEPENDENT_DEDUCTION,
  IRRF_2026_SIMPLIFIED_DISCOUNT,
  buildCollaboratorVacationPeriods,
  calculate13thSalaryProjection,
  calculateInss2026,
  calculateIrrf2026,
  calculateVacationPayout,
  evaluateEstablishmentReadiness,
  getVacationEntitledDaysByAbsences,
  simulateTerminationTrct,
  validateVacationSplit
} from './hrCltCalculations.mjs';

describe('hrCltCalculations — 2026 Progressive INSS & IRRF', () => {
  it('calculates progressive INSS 2026 across all 4 brackets and caps at ceiling R$ 8.475,55', () => {
    assert.equal(INSS_2026_MIN_WAGE, 1621.00);
    assert.equal(INSS_2026_CEILING, 8475.55);

    const zero = calculateInss2026(0);
    assert.equal(zero.totalDiscount, 0);
    assert.equal(zero.slices.length, 0);

    // Faixa 1: salário mínimo R$ 1.621,00 @ 7,5% = R$ 121,58
    const b1 = calculateInss2026(1621.00);
    assert.equal(b1.totalDiscount, 121.58);
    assert.equal(b1.appliedBracketRate, 0.075);
    assert.equal(b1.isCeilingCapped, false);

    // Faixa 2: R$ 2.500,00 @ 9% - 24,32 = R$ 200,68
    const b2 = calculateInss2026(2500.00);
    assert.equal(b2.totalDiscount, 200.68);
    assert.equal(b2.appliedBracketRate, 0.09);
    assert.equal(b2.slices.length, 2);

    // Limite superior Faixa 2: R$ 2.902,84 @ 9% - 24,32 = R$ 236,94
    assert.equal(calculateInss2026(2902.84).totalDiscount, 236.94);

    // Faixa 3: R$ 3.800,00 @ 12% - 111,40 = R$ 344,60
    const b3 = calculateInss2026(3800.00);
    assert.equal(b3.totalDiscount, 344.60);
    assert.equal(b3.appliedBracketRate, 0.12);

    // Limite superior Faixa 3: R$ 4.354,27 @ 12% - 111,40 = R$ 411,11
    assert.equal(calculateInss2026(4354.27).totalDiscount, 411.11);

    // Faixa 4: R$ 6.000,00 @ 14% - 198,49 = R$ 641,51
    const b4 = calculateInss2026(6000.00);
    assert.equal(b4.totalDiscount, 641.51);
    assert.equal(b4.appliedBracketRate, 0.14);

    // Teto exato e salário acima do teto -> R$ 988,09
    const atCeiling = calculateInss2026(8475.55);
    assert.equal(atCeiling.totalDiscount, 988.09);
    assert.equal(atCeiling.isCeilingCapped, false);

    const aboveCeiling = calculateInss2026(14500.00);
    assert.equal(aboveCeiling.cappedBase, 8475.55);
    assert.equal(aboveCeiling.totalDiscount, 988.09);
    assert.equal(aboveCeiling.isCeilingCapped, true);
  });

  it('calculates IRRF 2026 choosing automatically between simplified discount (R$ 607,20) and legal deductions', () => {
    assert.equal(IRRF_2026_SIMPLIFIED_DISCOUNT, 607.20);
    assert.equal(IRRF_2026_DEPENDENT_DEDUCTION, 189.59);

    // Até R$ 3.036,00 -> 3036,00 - 607,20 = 2428,80 (isento!)
    const exempt = calculateIrrf2026({ grossTaxable: 3036.00, dependentsCount: 0 });
    assert.equal(exempt.deductionMethod, 'simplified');
    assert.equal(exempt.appliedDeduction, 607.20);
    assert.equal(exempt.taxableBase, 2428.80);
    assert.equal(exempt.totalTax, 0);
    assert.equal(exempt.isExempt, true);

    // R$ 4.000,00 sem dependentes -> INSS = 368,60 (< 607,20), usa simplificado 607,20 -> base 3.392,80 (15% - 394,16 = 114,76)
    const mid = calculateIrrf2026({ grossTaxable: 4000.00, dependentsCount: 0 });
    assert.equal(mid.inssDiscount, 368.60);
    assert.equal(mid.deductionMethod, 'simplified');
    assert.equal(mid.taxableBase, 3392.80);
    assert.equal(mid.bracketRate, 0.15);
    assert.equal(mid.totalTax, 114.76);

    // R$ 7.500,00 com 3 dependentes -> INSS = 851,51 + 3*189,59 (568,77) = 1.420,28 (> 607,20) -> usa deduções legais!
    // Base = 7500 - 1420,28 = 6.079,72 -> 27,5% - 908,73 = 763,19
    const highLegal = calculateIrrf2026({ grossTaxable: 7500.00, dependentsCount: 3 });
    assert.equal(highLegal.inssDiscount, 851.51);
    assert.equal(highLegal.dependentsDeduction, 568.77);
    assert.equal(highLegal.legalDeductionsTotal, 1420.28);
    assert.equal(highLegal.deductionMethod, 'legal');
    assert.equal(highLegal.taxableBase, 6079.72);
    assert.equal(highLegal.bracketRate, 0.275);
    assert.equal(highLegal.totalTax, 763.19);
  });
});

describe('hrCltCalculations — Vacations (Férias Arts. 129–145 CLT)', () => {
  it('maps Art. 130 unjustified absences to exact vacation days (30/24/18/12/0)', () => {
    assert.equal(getVacationEntitledDaysByAbsences(0), 30);
    assert.equal(getVacationEntitledDaysByAbsences(5), 30);
    assert.equal(getVacationEntitledDaysByAbsences(6), 24);
    assert.equal(getVacationEntitledDaysByAbsences(14), 24);
    assert.equal(getVacationEntitledDaysByAbsences(15), 18);
    assert.equal(getVacationEntitledDaysByAbsences(23), 18);
    assert.equal(getVacationEntitledDaysByAbsences(24), 12);
    assert.equal(getVacationEntitledDaysByAbsences(32), 12);
    assert.equal(getVacationEntitledDaysByAbsences(33), 0);
  });

  it('validates Art. 134 §1º & §3º vacation splitting rules and Art. 143 abono cap', () => {
    const valid3 = validateVacationSplit({ entitledDays: 30, splitPeriods: [14, 10, 6] });
    assert.equal(valid3.valid, true);
    assert.equal(valid3.errors.length, 0);

    const validWithAbono = validateVacationSplit({
      entitledDays: 30,
      soldAbonoDays: 10,
      splitPeriods: [15, 5]
    });
    assert.equal(validWithAbono.valid, true);

    const invalidNo14 = validateVacationSplit({ entitledDays: 30, splitPeriods: [10, 10, 10] });
    assert.equal(invalidNo14.valid, false);
    assert.ok(invalidNo14.errors.some((e) => e.includes('14 dias')));

    const invalidUnder5 = validateVacationSplit({ entitledDays: 30, splitPeriods: [20, 6, 4] });
    assert.equal(invalidUnder5.valid, false);
    assert.ok(invalidUnder5.errors.some((e) => e.includes('5 dias')));

    const invalid4Splits = validateVacationSplit({ entitledDays: 30, splitPeriods: [14, 6, 5, 5] });
    assert.equal(invalid4Splits.valid, false);

    const invalidAbono = validateVacationSplit({
      entitledDays: 30,
      soldAbonoDays: 12,
      splitPeriods: [18]
    });
    assert.equal(invalidAbono.valid, false);

    // 2026-12-18 é sexta-feira (2 dias antes de domingo 2026-12-20, DSR fixo) -> vedado pelo Art. 134 §3º
    const invalidBeforeDsr = validateVacationSplit({
      entitledDays: 30,
      splitPeriods: [30],
      startDates: ['2026-12-18'],
      fixedDsrWeekday: 'dom'
    });
    assert.equal(invalidBeforeDsr.valid, false);
    assert.ok(invalidBeforeDsr.errors.some((e) => e.includes('Art. 134 §3º')));
  });

  it('builds 12m acquisitive/concessive cycles and triggers 90d, 60d, 45d and expired_double alerts (Art. 137)', () => {
    const collab = { id: 'p1', name: 'Julinha', hireDate: '2025-02-01' };
    // Ciclo 1: aquisitivo 2025-02-01..2026-01-31 | concessivo 2026-02-01..2027-01-31

    const at80d = buildCollaboratorVacationPeriods(collab, [], '2026-11-15');
    assert.equal(at80d[0].acquisitiveStart, '2025-02-01');
    assert.equal(at80d[0].acquisitiveEnd, '2026-01-31');
    assert.equal(at80d[0].concessiveStart, '2026-02-01');
    assert.equal(at80d[0].concessiveEnd, '2027-01-31');
    assert.equal(at80d[0].doublePayAlertLevel, 'warn_90d');

    const at55d = buildCollaboratorVacationPeriods(collab, [], '2026-12-08');
    assert.equal(at55d[0].doublePayAlertLevel, 'warn_60d');

    const at30d = buildCollaboratorVacationPeriods(collab, [], '2027-01-02');
    assert.equal(at30d[0].doublePayAlertLevel, 'warn_45d');

    const expired = buildCollaboratorVacationPeriods(collab, [], '2027-02-05');
    assert.equal(expired[0].status, 'expired_double');
    assert.equal(expired[0].doublePayAlertLevel, 'expired_double');
    assert.equal(expired[0].isExpiredDouble, true);
    assert.equal(expired[1].isVested, true); // Ciclo 2 (2026-02-01..2027-01-31) já venceu também
  });

  it('calculates vacation payout with 1/3 constitucional, exempt 1/3 abono pecuniário, double penalty, and 8% FGTS', () => {
    // 20 dias gozados + 10 dias vendidos (abono pecuniário) sobre R$ 3.000,00
    const res = calculateVacationPayout({
      baseSalary: 2700.00,
      variableAverage12m: 300.00, // Remun_Base = 3.000,00 (R$ 100/dia)
      sellOneThirdAbono: true,
      enjoymentStart: '2026-09-01',
      concessiveEnd: '2026-12-31'
    });

    assert.equal(res.remunerationBase, 3000.00);
    assert.equal(res.enjoyedDays, 20);
    assert.equal(res.soldAbonoDays, 10);
    assert.equal(res.grossEnjoymentAmount, 2000.00);
    assert.equal(res.constitutionalThirdAmount, 666.67);
    assert.equal(res.abonoPecuniarioAmount, 1000.00);
    assert.equal(res.abonoConstitutionalThirdAmount, 333.33);
    assert.equal(res.doublePenaltyGrossAmount, 0);

    // INSS, IRRF e FGTS incidem APENAS sobre Valor_Gozo + Terco_Gozo (2.666,67)
    assert.equal(res.taxableGrossAmount, 2666.67);
    assert.equal(res.inssDiscount, calculateInss2026(2666.67).totalDiscount);
    assert.equal(res.irrfDiscount, 0); // 2666,67 - 607,20 = 2059,47 <= 2428,80 (isento)
    assert.equal(res.employerFgtsAmount, 213.33); // 8% de 2.666,67
    assert.equal(res.totalGrossAmount, 4000.00);
    assert.equal(res.netEmployeePayout, Number((4000.00 - res.inssDiscount).toFixed(2)));
    assert.equal(res.paymentDueDate, '2026-08-30');
    assert.equal(res.noticeDeadlineDate, '2026-08-02');

    // Férias gozadas integralmente após o fim do concessivo -> dobra integral (Art. 137)
    const doubled = calculateVacationPayout({
      baseSalary: 3000.00,
      enjoymentStart: '2027-02-10',
      concessiveEnd: '2027-01-31'
    });
    assert.equal(doubled.isDoublePayApplied, true);
    assert.equal(doubled.doublePayDays, 30);
    assert.equal(doubled.doublePenaltyGrossAmount, 4000.00); // +3000 + 1000 (1/3)
    assert.equal(doubled.totalGrossAmount, 8000.00);
  });
});

describe('hrCltCalculations — 13th Salary Projection', () => {
  it('computes 13th avos (>= 15 net worked days/month), variable averages, 1st (Nov 30) & 2nd (Dec 20) installments', () => {
    // Admitido em 10/03/2026 (22 dias em março -> conta avo!), mas em maio teve 18 faltas injustificadas (31 - 18 = 13 < 15 -> perde maio!)
    // Total esperado de mar..dez (10 meses) - 1 mês perdido (maio) = 9/12 avos!
    const proj = calculate13thSalaryProjection({
      baseSalary: 2400.00,
      variableOvertimeAverage: 400.00,
      variableNightAverage: 120.00,
      variableDsrAverage: 80.00, // Base = 3.000,00
      referenceYear: 2026,
      hireDate: '2026-03-10',
      unjustifiedAbsencesByMonth: { '2026-05': 18 }
    });

    assert.equal(proj.remunerationBase, 3000.00);
    assert.equal(proj.eligibleAvos, 9);
    // 9/12 de 3.000 = 2.250,00
    assert.equal(proj.grossTotalAmount, 2250.00);
    assert.equal(proj.firstInstallmentDueDate, '2026-11-30');
    assert.equal(proj.firstInstallmentGross, 1125.00);
    assert.equal(proj.firstInstallmentFgts, 90.00);
    assert.equal(proj.secondInstallmentDueDate, '2026-12-20');
    assert.equal(proj.inssExclusiveDiscount, calculateInss2026(2250.00).totalDiscount); // 178.18
    assert.equal(proj.irrfExclusiveDiscount, 0);
    assert.equal(proj.secondInstallmentNet, Number((2250 - 1125 - proj.inssExclusiveDiscount).toFixed(2)));
    assert.equal(proj.totalEmployerFgts, 180.00); // 8% de 2.250
    assert.equal(proj.totalEmployerCost, 2430.00);
  });
});

describe('hrCltCalculations — Termination Simulator (TRCT — All 7 Modalities)', () => {
  it('1. sem_justa_causa: Lei 12.506 proportional notice (30 + 3/yr), projected avos, 40% FGTS fine, 100% withdrawal & Seguro-Desemprego', () => {
    // 3 anos completos (2023-05-01 a 2026-05-10) -> Aviso = 39 dias -> Projetado até 2026-06-18 (+1/12 Férias e +1/12 13º em junho!)
    const trct = simulateTerminationTrct({
      collaboratorName: 'Leonardo',
      modality: 'sem_justa_causa',
      noticeType: 'indenizado',
      hireDate: '2023-05-01',
      terminationDate: '2026-05-10',
      baseSalary: 3000.00,
      fgtsBalance: 9000.00
    });

    assert.equal(trct.fullYearsWorked, 3);
    assert.equal(trct.proportionalNoticeTotalDays, 39);
    assert.equal(trct.projectedEndDate, '2026-06-18');
    assert.equal(trct.paymentDeadlineDate, '2026-05-20');
    assert.equal(trct.workedDaysInTerminationMonth, 10);
    // Maio tinha só 10 dias (<15, 4 avos Jan..Abr), mas com projeção até 18/Jun ganha Maio E Junho (+2 avos = 6/12!)
    assert.equal(trct.proportional13thAvos, 4);
    assert.equal(trct.projected13thAdditionalAvos, 2);
    assert.equal(trct.total13thAvos, 6);
    // Férias: ciclo novo iniciou em 2026-05-01; até 10/05 = 0 avo, projetado até 18/06 (1 mês + 18d >= 15d) = 2 avos!
    assert.equal(trct.proportionalVacationAvos, 0);
    assert.equal(trct.projectedVacationAdditionalAvos, 2);
    assert.equal(trct.fgtsFineRate, 0.40);
    assert.equal(trct.fgtsWithdrawalRate, 1.00);
    assert.equal(trct.eligibleForUnemploymentInsurance, true);
    assert.ok(trct.fgtsFineAmount > 3600);
    assert.equal(trct.fgtsWithdrawalUnlockedAmount, trct.fgtsTotalAccountWithFine);
  });

  it('2. acordo_mutuo (Art. 484-A): 50% notice, 20% FGTS fine, 80% FGTS withdrawal, no Seguro-Desemprego', () => {
    const trct = simulateTerminationTrct({
      modality: 'acordo_mutuo',
      noticeType: 'indenizado',
      hireDate: '2025-04-01',
      terminationDate: '2026-04-15',
      baseSalary: 3000.00,
      fgtsBalance: 3000.00
    });

    assert.equal(trct.fullYearsWorked, 1);
    assert.equal(trct.proportionalNoticeTotalDays, 33);
    assert.equal(trct.effectiveNoticeDays, 16.5);
    const noticeRubric = trct.proventos.find((r) => r.code === '069');
    assert.equal(noticeRubric.amount, 1650.00); // 50% de 33 dias a R$ 100/dia
    assert.equal(trct.fgtsFineRate, 0.20);
    assert.equal(trct.fgtsWithdrawalRate, 0.80);
    assert.equal(trct.eligibleForUnemploymentInsurance, false);
    assert.equal(
      trct.fgtsWithdrawalUnlockedAmount,
      Number((trct.fgtsTotalAccountWithFine * 0.80).toFixed(2))
    );
  });

  it('3. pedido_demissao: caps employee notice discount at 30 days, 0% fine, 0% withdrawal', () => {
    const trct = simulateTerminationTrct({
      modality: 'pedido_demissao',
      noticeType: 'indenizado', // não trabalhou o aviso -> descontado
      hireDate: '2022-01-10',
      terminationDate: '2026-06-15',
      baseSalary: 2400.00,
      fgtsBalance: 8000.00
    });

    assert.equal(trct.proportionalNoticeTotalDays, 30);
    const noticeDisc = trct.descontos.find((r) => r.code === '113');
    assert.equal(noticeDisc.amount, 2400.00);
    assert.equal(trct.fgtsFineRate, 0);
    assert.equal(trct.fgtsFineAmount, 0);
    assert.equal(trct.fgtsWithdrawalUnlockedAmount, 0);
    assert.equal(trct.eligibleForUnemploymentInsurance, false);
  });

  it('4, 5 & 6. termino_experiencia (prazo, Art. 479 empregador, Art. 480 empregado)', () => {
    // 4. No prazo (45 dias exatos: 2026-03-01 a 2026-04-14)
    const onTerm = simulateTerminationTrct({
      modality: 'termino_experiencia_prazo',
      hireDate: '2026-03-01',
      terminationDate: '2026-04-14',
      probationEndDate: '2026-04-14',
      baseSalary: 2100.00,
      fgtsBalance: 250.00
    });
    assert.equal(onTerm.fgtsFineRate, 0);
    assert.equal(onTerm.fgtsWithdrawalRate, 1.00);
    assert.ok(onTerm.fgtsWithdrawalUnlockedAmount > 250);

    // 5. Antecipado pelo Empregador (Art. 479: faltam 20 dias -> indenização 10 dias + multa 40% FGTS)
    const art479 = simulateTerminationTrct({
      modality: 'termino_experiencia_antecipado_empregador',
      hireDate: '2026-03-01',
      terminationDate: '2026-03-25',
      probationEndDate: '2026-04-14',
      baseSalary: 3000.00,
      fgtsBalance: 200.00
    });
    assert.equal(art479.remainingProbationDays, 20);
    const ind479 = art479.proventos.find((r) => r.code === '061');
    assert.equal(ind479.amount, 1000.00); // 50% de 20 dias a R$ 100/dia
    assert.equal(art479.fgtsFineRate, 0.40);
    assert.equal(art479.fgtsWithdrawalRate, 1.00);

    // 6. Antecipado pelo Empregado (Art. 480: faltam 20 dias -> desconto até 50% + sem saque FGTS)
    const art480 = simulateTerminationTrct({
      modality: 'termino_experiencia_antecipado_empregado',
      hireDate: '2026-03-01',
      terminationDate: '2026-03-25',
      probationEndDate: '2026-04-14',
      baseSalary: 3000.00,
      fgtsBalance: 200.00
    });
    const disc480 = art480.descontos.find((r) => r.code === '114');
    assert.equal(disc480.amount, 1000.00);
    assert.equal(art480.fgtsFineRate, 0);
    assert.equal(art480.fgtsWithdrawalUnlockedAmount, 0);
  });

  it('7. justa_causa (Art. 482): pays ONLY Saldo de Salário + Férias Vencidas (+ 1/3), zeroing 13º prop and Férias prop', () => {
    const jc = simulateTerminationTrct({
      modality: 'justa_causa',
      hireDate: '2024-02-01',
      terminationDate: '2026-08-18',
      baseSalary: 3000.00,
      expiredVacationDaysPending: 30,
      fgtsBalance: 6000.00
    });

    assert.equal(jc.total13thAvos, 0);
    assert.equal(jc.totalVacationAvos, 0);
    assert.equal(jc.fgtsFineRate, 0);
    assert.equal(jc.fgtsWithdrawalUnlockedAmount, 0);
    assert.equal(jc.eligibleForUnemploymentInsurance, false);
    // Saldo 18d (1.800) + Férias vencidas 30d (3.000) + 1/3 (1.000) = 5.800,00
    assert.equal(jc.grossEarningsTotal, 5800.00);
  });
});

describe('hrCltCalculations — Establishment Readiness', () => {
  it('detects unconfirmed pre-filled Burguer Plus 42h + Sunday Closed context and lists deep-link gaps', () => {
    const report = evaluateEstablishmentReadiness({
      settings: {
        onboarding_completed: false,
        legislation_regime: 'ec141_2026_42h',
        legal_weekly_hours: 42,
        legal_daily_minutes: 504,
        monthly_divisor: 210,
        closed_weekdays: ['dom'],
        fixed_dsr_weekday: 'dom',
        operating_days: ['seg', 'ter', 'qua', 'qui', 'sex', 'sab'],
        tax_regime: 'simples_nacional'
      },
      sectors: [{ id: 's1', name: 'COZINHA' }, { id: 's2', name: 'SALÃO' }, { id: 's3', name: 'BAR' }],
      collaborators: [
        { id: 'c1', name: 'Julinha', baseSalary: 2200, hireDate: null, cpf: null, isActive: true },
        { id: 'c2', name: 'Amanda', baseSalary: null, hireDate: null, cpf: null, isActive: true },
        { id: 'totem', name: 'Equipe Geral - Cozinha', isActive: true } // sintético ignorado!
      ],
      slots: [
        { id: 'sl1', profileId: 'c1', status: 'hired', baseSalary: 2200 },
        { id: 'sl9', status: 'open_vacancy', urgency: 'urgent', roleTitle: 'Chapeiro Folguista' }
      ]
    });

    assert.equal(report.requiresParameterizationModal, true);
    assert.equal(report.readinessLevel, 'needs_confirmation');
    assert.equal(report.counts.activeCollaborators, 2);
    assert.equal(report.counts.missingBaseSalaryCount, 1);
    assert.equal(report.counts.missingHireDateCount, 2);
    assert.equal(report.counts.urgentOpenVacanciesCount, 1);
    assert.ok(report.knownPrefilledItems.some((i) => i.key === 'legislation_regime'));
    assert.ok(report.knownPrefilledItems.some((i) => i.key === 'operating_days_and_dsr'));
    assert.ok(report.missingEstablishmentItems.some((i) => i.actionKey === 'open_parameterization_modal'));
    assert.ok(report.missingCollaboratorItems.some((i) => i.actionKey === 'fill_open_urgent_vacancies'));
  });

  it('returns 100% ready when onboarding is confirmed and all collaborators/slots/settings are complete', () => {
    const report = evaluateEstablishmentReadiness({
      settings: {
        onboardingCompleted: true,
        legislationRegime: 'ec141_2026_42h',
        legalWeeklyHours: 42,
        legalDailyMinutes: 504,
        monthlyDivisor: 210,
        closedWeekdays: ['dom'],
        fixedDsrWeekday: 'dom',
        operatingDays: ['seg', 'ter', 'qua', 'qui', 'sex', 'sab'],
        taxRegime: 'simples_nacional',
        cctUnionName: 'Sinthoresp SP',
        cctBaseMonth: 10,
        accountingOfficeName: 'EC Contábil',
        accountingOfficeEmail: 'dp@eccontabil.com.br'
      },
      sectors: [{ id: 's1', name: 'COZINHA' }],
      collaborators: [
        {
          id: 'c1',
          name: 'Leonardo Silva',
          baseSalary: 3200,
          hireDate: '2024-03-01',
          cpf: '123.456.789-01',
          pisPasep: '12033445566',
          cargoId: 'cg1',
          workforceSlotId: 'sl1',
          isActive: true
        }
      ],
      slots: [{ id: 'sl1', profileId: 'c1', cargoId: 'cg1', status: 'hired', baseSalary: 3200 }]
    });

    assert.equal(report.scorePercent, 100);
    assert.equal(report.requiresParameterizationModal, false);
    assert.equal(report.readinessLevel, 'ready');
    assert.equal(report.missingEstablishmentItems.length, 0);
    assert.equal(report.missingCollaboratorItems.length, 0);
  });
});
