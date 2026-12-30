import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BURGUER_PLUS_REFERENCE_SECTOR_HOURS,
  BURGUER_PLUS_REFERENCE_SLOTS,
  BURGUER_PLUS_TENANT_ID,
  DEFAULT_CLT_LEGAL_DAILY_MINUTES,
  DEFAULT_CLT_MONTHLY_DIVISOR,
  DEFAULT_CLT_WEEKLY_HOURS,
  DEFAULT_LEGISLATION_REGIME,
  FIVE_BY_TWO_ACTIVE_RATIO,
  FIVE_BY_TWO_CLOSED_SUNDAY_ACTIVE_RATIO,
  FIXED_CLOSED_STORE_DSR_NOTE,
  LEGISLATION_REGIME_PRESETS,
  applyWeekTemplateToMonth,
  assignOffDayRelief,
  buildMonthCalendarDays,
  buildReferenceWorkforceBlueprint,
  buildWorkforceRoadmapSummary,
  calculateWorkforceSlotHoursAndCost,
  clearMonthSchedule,
  computeMinRequiredBreakMinutes,
  computeNightShiftMinutes,
  computeUncoveredTimeWindows,
  createEmptyMonthSchedule,
  evaluateMonthScheduleAudit,
  getDayCell,
  hydrateMonthSchedule,
  resolveLegislationRegimePreset,
  setDayCell,
  simulate5x2MonthPattern,
  suggestReliefCandidates,
  swapSlotDays
} from './hrWorkforceEngine.mjs';

function deepFreeze(obj) {
  if (!obj || typeof obj !== 'object' || Object.isFrozen(obj)) return obj;
  Object.freeze(obj);
  for (const val of Object.values(obj)) {
    deepFreeze(val);
  }
  return obj;
}

test('CLT 5x2 Overtime Math: separa Horário Legal (8h48m ou 8h) do Contratual/Praticado (11:00-23:00 e 07:00-18:00)', () => {
  // Caso 1: Salão/Bar 11:00 às 23:00 (12h brutas, 60min intervalo = 11h líquidas) em 5x2 CLT 44h/sem (8h48m = 528min/dia)
  const salao44 = calculateWorkforceSlotHoursAndCost({
    id: 'slot-02',
    tenantId: BURGUER_PLUS_TENANT_ID,
    sectorId: 'sec-salao',
    sectorName: 'SALÃO',
    roleTitle: 'Gerente',
    collaboratorName: 'Julinha',
    status: 'hired',
    profileId: 'prof-julinha',
    regime: '5x2',
    weeklyLegalHours: 44,
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    breakMinutes: 60
  });

  assert.equal(salao44.grossDailyMinutes, 720);
  assert.equal(salao44.breakDailyMinutes, 60);
  assert.equal(salao44.netDailyMinutes, 660); // 11h líquidas
  assert.equal(salao44.legalDailyMinutes, 528); // 8h 48m normais
  assert.equal(salao44.normalDailyMinutes, 528);
  assert.equal(salao44.normalDailyHours, 8.8);
  assert.equal(salao44.overtimeDailyMinutes, 132); // 2h 12m HE por dia
  assert.equal(salao44.overtimeDailyHours, 2.2);
  assert.equal(salao44.formattedLegalDaily, '8h 48m');
  assert.equal(salao44.formattedOvertimeDaily, '2h 12m');
  assert.equal(salao44.weeklyNormalHours, 44);
  assert.equal(salao44.weeklyOvertimeHours, 11);

  // Caso 2: 11:00 às 23:00 sem intervalo (0min = 12h líquidas) com limite normal de 8h/dia (40h/sem ou legalDailyMinutes=480)
  const salao8hNoBreak = calculateWorkforceSlotHoursAndCost({
    id: 'slot-04',
    tenantId: BURGUER_PLUS_TENANT_ID,
    sectorId: 'sec-bar',
    sectorName: 'BAR',
    roleTitle: 'Maitre',
    collaboratorName: 'Marcela',
    status: 'hired',
    profileId: 'prof-marcela',
    regime: '5x2',
    legalDailyMinutes: 480,
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    breakMinutes: 0
  });

  assert.equal(salao8hNoBreak.netDailyHours, 12);
  assert.equal(salao8hNoBreak.normalDailyHours, 8);
  assert.equal(salao8hNoBreak.overtimeDailyMinutes, 240);
  assert.equal(salao8hNoBreak.overtimeDailyHours, 4);
  assert.equal(salao8hNoBreak.weeklyNormalHours, 40);
  assert.equal(salao8hNoBreak.weeklyOvertimeHours, 20);

  // Caso 3: Cozinha 07:00 às 18:00 (11h brutas, 60min intervalo = 10h líquidas)
  const cozinha44 = calculateWorkforceSlotHoursAndCost({
    id: 'slot-07',
    tenantId: BURGUER_PLUS_TENANT_ID,
    sectorId: 'sec-cozinha',
    sectorName: 'COZINHA',
    roleTitle: 'Cozinheira',
    collaboratorName: 'Ivanete',
    status: 'hired',
    profileId: 'prof-ivanete',
    regime: '5x2',
    weeklyLegalHours: 44,
    contractualStartTime: '07:00',
    contractualEndTime: '18:00',
    breakMinutes: 60
  });

  assert.equal(cozinha44.grossDailyMinutes, 660); // 11h
  assert.equal(cozinha44.netDailyMinutes, 600); // 10h
  assert.equal(cozinha44.normalDailyMinutes, 528); // 8h 48m
  assert.equal(cozinha44.overtimeDailyMinutes, 72); // 1h 12m HE/dia
  assert.equal(cozinha44.overtimeDailyHours, 1.2);
  assert.equal(cozinha44.formattedOvertimeDaily, '1h 12m');
  assert.equal(cozinha44.weeklyNormalHours, 44);
  assert.equal(cozinha44.weeklyOvertimeHours, 6);

  // Cozinha 07:00 às 18:00 com legalDailyMinutes = 480 (8h normais -> 2h HE/dia)
  const cozinha8h = calculateWorkforceSlotHoursAndCost(
    {
      id: 'slot-08',
      tenantId: BURGUER_PLUS_TENANT_ID,
      sectorId: 'sec-cozinha',
      sectorName: 'COZINHA',
      roleTitle: 'Auxiliar de Cozinha',
      collaboratorName: 'Izque',
      status: 'hired',
      profileId: 'prof-izque',
      regime: '5x2',
      contractualStartTime: '07:00',
      contractualEndTime: '18:00',
      breaks: [
        { id: 'b1', title: 'Almoço', startTime: '12:00', endTime: '12:45' },
        { id: 'b2', title: 'Café', startTime: '16:00', endTime: '16:15' }
      ]
    },
    { legalDailyMinutes: 480 }
  );

  assert.equal(cozinha8h.breakDailyMinutes, 60);
  assert.equal(cozinha8h.normalDailyHours, 8);
  assert.equal(cozinha8h.overtimeDailyHours, 2);
});

test('Regimes 6x1, 12x36, turno noturno virando meia-noite e Projeção Financeira Salário + HE + DSR', () => {
  // 6x1 com 44h semanais -> média diária legal 440 min (7h20m), jornada praticada 8h20m líquidas -> 1h HE/dia (6h/sem)
  const sixByOne = calculateWorkforceSlotHoursAndCost({
    id: 'slot-6x1',
    tenantId: 'tenant-generic',
    sectorId: 'sec-op',
    sectorName: 'OPERAÇÃO',
    roleTitle: 'Atendente',
    status: 'hired',
    profileId: 'p-1',
    regime: '6x1',
    weeklyLegalHours: 44,
    contractualStartTime: '17:00',
    contractualEndTime: '02:20', // 9h 20m brutas atravessando meia-noite
    breakMinutes: 60
  });

  assert.equal(sixByOne.grossDailyMinutes, 560);
  assert.equal(sixByOne.netDailyMinutes, 500);
  assert.equal(sixByOne.legalDailyMinutes, 440);
  assert.equal(sixByOne.overtimeDailyMinutes, 60);
  assert.equal(sixByOne.weeklyNormalHours, 44);
  assert.equal(sixByOne.weeklyOvertimeHours, 6);

  // 12x36 padrão (11:00-23:00 com 1h intervalo = 11h líquidas -> 0 HE)
  const twelveByThirtySix = calculateWorkforceSlotHoursAndCost({
    id: 'slot-12x36',
    tenantId: 'tenant-generic',
    sectorId: 'sec-seg',
    sectorName: 'PORTARIA',
    roleTitle: 'Vigia',
    status: 'hired',
    profileId: 'p-2',
    regime: '12x36',
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    breakMinutes: 60
  });

  assert.equal(twelveByThirtySix.netDailyMinutes, 660);
  assert.equal(twelveByThirtySix.overtimeDailyMinutes, 0);
  assert.equal(twelveByThirtySix.expectedWorkDaysPerMonth, 15);

  // Projeção financeira exata: Salário R$ 2.200 / divisor 220 = R$ 10/h normal, R$ 15/h HE (+50%), R$ 20/h feriado (+100%)
  const fin = calculateWorkforceSlotHoursAndCost(
    {
      id: 'slot-fin',
      tenantId: BURGUER_PLUS_TENANT_ID,
      sectorId: 'sec-cozinha',
      sectorName: 'COZINHA',
      roleTitle: 'Cozinheira',
      status: 'hired',
      profileId: 'prof-ivanete',
      regime: '5x2',
      legalDailyMinutes: 480, // 8h normal
      contractualStartTime: '07:00',
      contractualEndTime: '18:00', // 10h líquidas -> 2h HE/dia
      breakMinutes: 60,
      baseSalary: 2200,
      monthlyDivisor: 220,
      overtimeRateWeekday: 1.5,
      overtimeRateHoliday: 2.0,
      estimatedDsrPercent: 0.1667
    },
    {
      expectedWorkDaysPerMonth: 22,
      holidayOvertimeDaysPerMonth: 2 // 20 dias úteis (40h * R$15 = R$600) + 2 feriados (4h * R$20 = R$80) = R$680 base
    }
  );

  assert.equal(fin.hourlyNormalRate, 10);
  assert.equal(fin.hourlyOvertimeRate, 15);
  assert.equal(fin.hourlyHolidayOvertimeRate, 20);
  assert.equal(fin.dailyOvertimeValue, 30); // 2h * R$ 15
  assert.equal(fin.monthlyOvertimeHours, 44); // 22 dias * 2h
  assert.equal(fin.monthlyOvertimeBaseValue, 680);
  assert.equal(fin.monthlyOvertimeDsrValue, 113.36); // 680 * 0.1667
  assert.equal(fin.monthlyOvertimeValue, 793.36);
  assert.equal(fin.totalEstimatedMonthlyCompensation, 2993.36);
});

test('Reference Blueprint & Headcount Sizing: 11 vagas (8 contratados + 3 vagas urgentes), capacidade 5x2 e checklists em aberto', () => {
  assert.equal(BURGUER_PLUS_REFERENCE_SLOTS.length, 11);

  // Valida matching de cadastros existentes (reuso de profiles, PINs, cargos e setores)
  const blueprint = buildReferenceWorkforceBlueprint({
    tenantId: BURGUER_PLUS_TENANT_ID,
    existingSectors: [
      { id: 'uuid-sec-salao', name: 'Salão' },
      { id: 'uuid-sec-bar', name: 'Bar' },
      { id: 'uuid-sec-coz', name: 'Cozinha' }
    ],
    existingCargos: [
      { id: 'uuid-cargo-gerente', name: 'Gerente', salary: 3500 },
      { id: 'uuid-cargo-chapeiro', name: 'Chapeiro', salary: 2600 },
      { id: 'uuid-cargo-cumim', name: 'Cumim', salary: 1850 }
    ],
    existingProfiles: [
      { id: 'uuid-prof-giselle', name: 'Giselle', pin: '11111' },
      { id: 'uuid-prof-julinha', name: 'Julinha Silva', pin: '4821' },
      { id: 'uuid-prof-leo', name: 'Leonardo', pin: '89777' },
      { id: 'uuid-prof-ivanete', name: 'Ivanete Souza', pin: '7710' }
    ]
  });

  const gisele = blueprint.slots.find((s) => s.slotCode === '01');
  assert.equal(gisele.profileId, 'uuid-prof-giselle');
  const leo = blueprint.slots.find((s) => s.slotCode === '05');
  assert.equal(leo.profileId, 'uuid-prof-leo');
  assert.equal(leo.collaboratorPin, '89777');
  const julinha = blueprint.slots.find((s) => s.slotCode === '02');
  assert.equal(julinha.profileId, 'uuid-prof-julinha');
  assert.equal(julinha.collaboratorPin, '4821');
  assert.equal(julinha.sectorId, 'uuid-sec-salao');
  assert.equal(julinha.cargoId, 'uuid-cargo-gerente');
  assert.equal(julinha.baseSalary, 3500);

  const chapeiroVacancy = blueprint.slots.find((s) => s.slotCode === '09');
  assert.equal(chapeiroVacancy.status, 'open_vacancy');
  assert.equal(chapeiroVacancy.profileId, null);
  assert.equal(chapeiroVacancy.urgency, 'urgent');
  assert.equal(chapeiroVacancy.cargoId, 'uuid-cargo-chapeiro');

  // Checklists operacionais já vinculados aos cargos (inclusive cargos com Vaga em Aberto!)
  const checklistTemplates = [
    {
      id: 'chk-gerencia',
      title: 'Abertura e Fechamento Gerencial',
      cargoId: 'uuid-cargo-gerente',
      tasks: ['Conferir caixa', 'Validar escala', 'Auditar salão']
    },
    {
      id: 'chk-chapa',
      title: 'Setup e Limpeza da Chapa',
      cargoId: 'uuid-cargo-chapeiro',
      tasks: ['Aquecer chapa', 'Calibrar prensa', 'Raspar e untar no fechamento', 'Descarte de gordura']
    },
    {
      id: 'chk-bar-apoio',
      title: 'Mise en Place Cumim Bar',
      cargo_ids: ['uuid-cargo-cumim'],
      tasksCount: 5
    }
  ];

  const summary = buildWorkforceRoadmapSummary({
    tenantId: BURGUER_PLUS_TENANT_ID,
    slots: deepFreeze(blueprint.slots),
    sectorOperatingHours: deepFreeze(blueprint.sectorOperatingHours),
    checklistTemplates: deepFreeze(checklistTemplates)
  });

  assert.equal(summary.targetHeadcount, 11);
  assert.equal(summary.hiredCount, 8);
  assert.equal(summary.openVacanciesCount, 3);
  assert.equal(summary.urgentVacanciesCount, 3);
  assert.equal(summary.occupancyRatePercent, 72.73);
  // Burguer Plus opera Seg..Sáb (Domingo fechado -> 6 dias abertos/sem -> 5/6 = 83.33% presença ativa nos dias abertos)
  assert.equal(summary.effectiveOperatingDaysPerWeek, 6);
  assert.equal(
    summary.fiveByTwoActiveRatio,
    Number(FIVE_BY_TWO_CLOSED_SUNDAY_ACTIVE_RATIO.toFixed(4))
  );
  assert.equal(summary.fiveByTwoActivePercent, 83.33);

  // SALÃO: 5 contratados em 6 dias abertos (Seg..Sáb), 0 vagas em aberto -> sustenta rotação 5x2 (min 4 ativos/dia >= 2 exigidos)
  const salao = summary.sectors.find((s) => s.sectorId === 'uuid-sec-salao');
  assert.equal(salao.targetSlotsCount, 5);
  assert.equal(salao.hiredSlotsCount, 5);
  assert.equal(salao.hiredMinActivePerDay, 4);
  assert.equal(salao.canSustain5x2RotationWithoutExternalRelief, true);

  // BAR: 2 necessários (Marcela contratada + Cumim vaga aberta) -> 1 contratado em 5x2 deixa 2 folgas/sem com 0 ativos!
  const bar = summary.sectors.find((s) => s.sectorId === 'uuid-sec-bar');
  assert.equal(bar.targetSlotsCount, 2);
  assert.equal(bar.hiredSlotsCount, 1);
  assert.equal(bar.openVacanciesCount, 1);
  assert.equal(bar.targetMinActivePerDay, 1);
  assert.equal(bar.hiredMinActivePerDay, 0);
  assert.equal(bar.canSustain5x2RotationWithoutExternalRelief, false);

  // COZINHA: opera 07:00-23:00; contratadas (Ivanete + Izque) operam 07:00-18:00; vagas 11:00-23:00 abertas -> janela 18:00-23:00 descoberta!
  const cozinha = summary.sectors.find((s) => s.sectorId === 'uuid-sec-coz');
  assert.equal(cozinha.targetSlotsCount, 4);
  assert.equal(cozinha.hiredSlotsCount, 2);
  assert.equal(cozinha.openVacanciesCount, 2);
  assert.equal(cozinha.canSustain5x2RotationWithoutExternalRelief, false);
  assert.deepEqual(cozinha.uncoveredOperatingWindows, [
    { startTime: '18:00', endTime: '23:00', durationMinutes: 300 }
  ]);

  // Tarefas mapeadas em vagas abertas exigindo cobertura interina
  assert.equal(summary.checklistCoverage.tasksAssignedToOpenVacanciesCount, 9); // 4 da chapa + 5 do cumim
  assert.equal(summary.hiringRoadmapQueue.length, 3);
  assert.equal(summary.mindMapRoot.children.length, 3);
});

test('Monthly Schedule Toolkit: inicia vazio (draft_empty), valida quem cobre quem, sugere candidatos, troca dias, aplica semana e limpa', () => {
  const slots = deepFreeze(BURGUER_PLUS_REFERENCE_SLOTS);
  const emptySchedule = deepFreeze(
    createEmptyMonthSchedule({
      tenantId: BURGUER_PLUS_TENANT_ID,
      yearMonth: '2026-05',
      slots
    })
  );

  assert.equal(emptySchedule.status, 'draft_empty');
  assert.equal(emptySchedule.days.length, 31);

  // Todas as células iniciam em 'unset' sem escala travada
  for (const s of slots) {
    for (const d of emptySchedule.days) {
      const c = getDayCell(emptySchedule, s.id, d.dateISO);
      assert.equal(c.state, 'unset');
      assert.equal(c.coveredBySlotId, null);
      assert.deepEqual(c.coversForSlotIds, []);
    }
  }

  const julinhaId = slots.find((s) => s.slotCode === '02').id; // Gerente (SALÃO)
  const karinaId = slots.find((s) => s.slotCode === '03').id; // Sub Gerente (SALÃO)
  const marcelaId = slots.find((s) => s.slotCode === '04').id; // Maitre (BAR)
  const chapeiroVacancyId = slots.find((s) => s.slotCode === '09').id; // Vaga em Aberto (COZINHA)

  // Marca Julinha de folga em 2026-05-04 e Karina trabalhando
  let sched = setDayCell(emptySchedule, julinhaId, '2026-05-04', { state: 'off' });
  sched = setDayCell(sched, karinaId, '2026-05-04', { state: 'work' });
  assert.equal(sched.status, 'draft_editing');

  // Sugestão de candidatos de cobertura no SALÃO deve ranquear Karina no topo (mesmo setor, mesmo turno, afinidade liderança)
  const candidates = suggestReliefCandidates(slots, sched, '2026-05-04', julinhaId);
  assert.ok(candidates.length >= 4); // 4 colegas contratados do Salão disponíveis
  assert.equal(candidates[0].slotId, karinaId);
  assert.equal(candidates[0].sameSector, true);
  assert.equal(candidates[0].exactShiftMatch, true);

  // 1) Bloqueia autocoertura
  const selfRes = assignOffDayRelief(sched, '2026-05-04', julinhaId, julinhaId);
  assert.equal(selfRes.ok, false);
  assert.equal(selfRes.errorCode, 'SELF_COVERAGE_NOT_ALLOWED');

  // 2) Bloqueia cobertura entre setores distintos por padrão (BAR tentando cobrir SALÃO)
  const crossSecRes = assignOffDayRelief(sched, '2026-05-04', julinhaId, marcelaId);
  assert.equal(crossSecRes.ok, false);
  assert.equal(crossSecRes.errorCode, 'SECTOR_MISMATCH');

  // 3) Bloqueia vaga em aberto como cobertura real por padrão
  const openVacRes = assignOffDayRelief(sched, '2026-05-04', julinhaId, chapeiroVacancyId, {
    allowCrossSector: true
  });
  assert.equal(openVacRes.ok, false);
  assert.equal(openVacRes.errorCode, 'COVERING_SLOT_OPEN_VACANCY');

  // 4) Atribui cobertura válida: Karina cobre folga de Julinha em 2026-05-04
  const okRelief = assignOffDayRelief(sched, '2026-05-04', julinhaId, karinaId);
  assert.equal(okRelief.ok, true);
  sched = deepFreeze(okRelief.schedule);

  assert.equal(getDayCell(sched, julinhaId, '2026-05-04').coveredBySlotId, karinaId);
  assert.deepEqual(getDayCell(sched, karinaId, '2026-05-04').coversForSlotIds, [julinhaId]);

  // 5) Se tentarmos usar alguém que também está de folga no mesmo dia, bloqueia com COVERING_SLOT_IS_OFF
  let karinaOffSched = setDayCell(sched, karinaId, '2026-05-05', { state: 'dsr' });
  karinaOffSched = setDayCell(karinaOffSched, julinhaId, '2026-05-05', { state: 'off' });
  const bothOffRes = assignOffDayRelief(karinaOffSched, '2026-05-05', julinhaId, karinaId);
  assert.equal(bothOffRes.ok, false);
  assert.equal(bothOffRes.errorCode, 'COVERING_SLOT_IS_OFF');

  // 6) Integridade automática: se Karina passar a 'off' em 2026-05-04 depois, remove vínculo órfão da folga de Julinha
  const brokenCleaned = setDayCell(sched, karinaId, '2026-05-04', { state: 'off' });
  assert.equal(getDayCell(brokenCleaned, julinhaId, '2026-05-04').coveredBySlotId, null);
  assert.deepEqual(getDayCell(brokenCleaned, karinaId, '2026-05-04').coversForSlotIds, []);

  // 7) swapSlotDays troca os papéis de Julinha e Karina em 2026-05-04 mantendo consistência
  const swapped = swapSlotDays(sched, julinhaId, karinaId, '2026-05-04', '2026-05-04');
  assert.equal(getDayCell(swapped, julinhaId, '2026-05-04').state, 'work');
  assert.equal(getDayCell(swapped, karinaId, '2026-05-04').state, 'off');
  assert.equal(getDayCell(swapped, karinaId, '2026-05-04').coveredBySlotId, julinhaId);
  assert.deepEqual(getDayCell(swapped, julinhaId, '2026-05-04').coversForSlotIds, [karinaId]);

  // 8) applyWeekTemplateToMonth replica padrão de segunda-feira (2026-05-04) para todas as segundas de Maio (11, 18, 25)
  const templated = applyWeekTemplateToMonth(sched, ['2026-05-04'], '2026-05');
  for (const monday of ['2026-05-04', '2026-05-11', '2026-05-18', '2026-05-25']) {
    assert.equal(getDayCell(templated, julinhaId, monday).state, 'off');
    assert.equal(getDayCell(templated, julinhaId, monday).coveredBySlotId, karinaId);
    assert.deepEqual(getDayCell(templated, karinaId, monday).coversForSlotIds, [julinhaId]);
  }

  // 9) hydrateMonthSchedule reconstrói vínculos bidirecionais a partir de JSONB salvo no Supabase
  const hydrated = hydrateMonthSchedule({
    tenantId: BURGUER_PLUS_TENANT_ID,
    yearMonth: '2026-05',
    slots,
    savedStatus: 'draft',
    savedCells: {
      [julinhaId]: {
        '2026-05-11': { state: 'off', covered_by_slot_id: karinaId, notes: 'Folga compensada' }
      },
      [karinaId]: {
        '2026-05-11': { state: 'cover', startTime: '11:00:00', endTime: '23:00:00' }
      }
    }
  });
  assert.equal(hydrated.status, 'draft_editing');
  assert.equal(getDayCell(hydrated, julinhaId, '2026-05-11').coveredBySlotId, karinaId);
  assert.deepEqual(getDayCell(hydrated, karinaId, '2026-05-11').coversForSlotIds, [julinhaId]);
  assert.equal(getDayCell(hydrated, karinaId, '2026-05-11').customStartTime, '11:00');

  // 10) clearMonthSchedule reseta 100% das células de volta a 'unset' e status 'draft_empty'
  const reset = clearMonthSchedule(templated);
  assert.equal(reset.status, 'draft_empty');
  assert.equal(getDayCell(reset, julinhaId, '2026-05-11').state, 'unset');
  assert.equal(getDayCell(reset, julinhaId, '2026-05-11').coveredBySlotId, null);
});

test('simulate5x2MonthPattern & evaluateMonthScheduleAudit: pareamento 5x2, gargalo BAR sem Cumim, colisão Gerente+SubGerente e HE real mensal', () => {
  const blueprint = buildReferenceWorkforceBlueprint({
    tenantId: BURGUER_PLUS_TENANT_ID,
    existingCargos: [
      { id: 'c-ger', name: 'Gerente', salary: 3300 },
      { id: 'c-sub', name: 'Sub Gerente', salary: 2750 },
      { id: 'c-mai', name: 'Maitre', salary: 2420 },
      { id: 'c-coz', name: 'Cozinheira', salary: 2200 }
    ]
  });

  const slots = deepFreeze(blueprint.slots);
  const sectorHours = deepFreeze(blueprint.sectorOperatingHours);

  // Simula apenas com a equipe atualmente contratada (8 contratados; 3 vagas permanecem em aberto)
  const simulatedHiredOnly = deepFreeze(
    simulate5x2MonthPattern(slots, '2026-05', { includeOpenVacancies: false })
  );

  assert.equal(simulatedHiredOnly.status, 'simulated');
  assert.ok(simulatedHiredOnly.simulationSummary);

  // Marcela (BAR) está sozinha no setor porque Cumim é vaga aberta -> todas as folgas dela ficam descobertas!
  const marcelaSlot = slots.find((s) => s.slotCode === '04');
  const uncoveredForMarcela = simulatedHiredOnly.simulationSummary.uncoveredOffDays.filter(
    (u) => u.slotId === marcelaSlot.id
  );
  assert.ok(uncoveredForMarcela.length >= 8); // ~8 a 9 folgas em 31 dias no regime 5x2

  // Já no SALÃO (5 contratados) e na manhã da COZINHA (Ivanete + Izque), todos cobrem uns aos outros (0 descobertos!)
  const uncoveredOutsideBar = simulatedHiredOnly.simulationSummary.uncoveredOffDays.filter(
    (u) => u.slotId !== marcelaSlot.id
  );
  assert.equal(uncoveredOutsideBar.length, 0);

  // Auditoria completa da simulação: zero colisões entre Gerente (Julinha) e Sub Gerente (Karina)!
  const auditCleanLeadership = evaluateMonthScheduleAudit(slots, simulatedHiredOnly, sectorHours);
  assert.equal(auditCleanLeadership.isScheduleEmpty, false);
  assert.equal(auditCleanLeadership.criticalRoleCollisions.length, 0);
  assert.equal(auditCleanLeadership.openVacancyBottlenecks.length, 2); // BAR e COZINHA

  // Verifica cálculo real de horas normais e extras no mês para Julinha sob padrão Dez/2026 EC 141/2026
  // (11:00-23:00 c/ 1h pausa = 11h/dia = 8h24m [8.4h] normal + 2h36m [2.6h] HE, divisor 210)
  const julinhaSlot = slots.find((s) => s.slotCode === '02');
  const julinhaMonthly = auditCleanLeadership.collaboratorMonthlyHours.find(
    (c) => c.slotId === julinhaSlot.id
  );
  assert.ok(julinhaMonthly.workedDaysCount >= 21 && julinhaMonthly.workedDaysCount <= 23);
  assert.equal(
    julinhaMonthly.actualNormalHours,
    Number((julinhaMonthly.workedDaysCount * 8.4).toFixed(2))
  );
  assert.equal(
    julinhaMonthly.actualOvertimeHours,
    Number((julinhaMonthly.workedDaysCount * 2.6).toFixed(2))
  );
  assert.ok(julinhaMonthly.actualOvertimeValue > 0);
  assert.equal(
    julinhaMonthly.actualEstimatedTotalCompensation,
    Number((3300 + julinhaMonthly.actualOvertimeValue).toFixed(2))
  );

  // Agora força uma colisão dupla crítica: Gerente (Julinha) + Sub Gerente (Karina) ambas de folga em 2026-05-10 (Dia das Mães!)
  const karinaSlot = slots.find((s) => s.slotCode === '03');
  let collidingSchedule = setDayCell(simulatedHiredOnly, julinhaSlot.id, '2026-05-10', {
    state: 'off'
  });
  collidingSchedule = setDayCell(collidingSchedule, karinaSlot.id, '2026-05-10', {
    state: 'dsr'
  });

  const auditWithCollision = evaluateMonthScheduleAudit(
    slots,
    collidingSchedule,
    sectorHours,
    { holidayDates: ['2026-05-01'] }
  );

  assert.ok(auditWithCollision.criticalRoleCollisions.length >= 1);
  const may10Collision = auditWithCollision.criticalRoleCollisions.find(
    (c) => c.dateISO === '2026-05-10'
  );
  assert.ok(may10Collision);
  assert.equal(may10Collision.severity, 'critical');
  assert.equal(may10Collision.collidingSlots.length, 2);

  // Se simularmos com as 3 vagas preenchidas (includeOpenVacancies: true), até o BAR fecha 100% de cobertura 5x2 (0 folgas descobertas!)
  const simulatedFullTarget = simulate5x2MonthPattern(slots, '2026-05', {
    includeOpenVacancies: true
  });
  assert.equal(simulatedFullTarget.simulationSummary.uncoveredOffDaysCount, 0);
});

test('Utilitários de calendário e janelas operacionais noturnas funcionam para qualquer empresa SaaS multi-tenant', () => {
  const febLeap = buildMonthCalendarDays('2028-02');
  assert.equal(febLeap.length, 29);
  assert.equal(febLeap[0].dateISO, '2028-02-01');
  assert.equal(febLeap[28].dateISO, '2028-02-29');

  // Janela noturna de gastrobar 18:00 às 02:00 coberta apenas das 18:00 às 00:00 -> descobre 00:00 às 02:00 (120 min)
  const uncoveredNight = computeUncoveredTimeWindows('18:00', '02:00', [
    { startTime: '18:00', endTime: '00:00' }
  ]);
  assert.deepEqual(uncoveredNight, [
    { startTime: '00:00', endTime: '02:00', durationMinutes: 120 }
  ]);

  // Tenant SaaS genérico (Clínica / Loja com setores próprios)
  const customTenantSummary = buildWorkforceRoadmapSummary({
    tenantId: 'tenant-clinica-vida',
    slots: [
      {
        id: 'c-1',
        tenantId: 'tenant-clinica-vida',
        sectorId: 'sec-recepcao',
        sectorName: 'RECEPÇÃO',
        roleTitle: 'Recepcionista Sênior',
        collaboratorName: 'Ana',
        profileId: 'prof-ana',
        status: 'hired',
        regime: '5x2',
        weeklyLegalHours: 40,
        contractualStartTime: '08:00',
        contractualEndTime: '17:00',
        breakMinutes: 60,
        baseSalary: 2400,
        monthlyDivisor: 200
      },
      {
        id: 'c-2',
        tenantId: 'tenant-clinica-vida',
        sectorId: 'sec-recepcao',
        sectorName: 'RECEPÇÃO',
        roleTitle: 'Recepcionista Pleno',
        status: 'open_vacancy',
        urgency: 'high',
        profileId: null,
        regime: '5x2',
        weeklyLegalHours: 40,
        contractualStartTime: '12:00',
        contractualEndTime: '21:00',
        breakMinutes: 60,
        baseSalary: 2100,
        monthlyDivisor: 200
      }
    ],
    sectorOperatingHours: [
      {
        sectorId: 'sec-recepcao',
        sectorName: 'RECEPÇÃO',
        openTime: '08:00',
        closeTime: '21:00',
        operatingDaysPerWeek: 6,
        minRequiredActivePerDay: 1
      }
    ]
  });

  assert.equal(customTenantSummary.tenantId, 'tenant-clinica-vida');
  assert.equal(customTenantSummary.targetHeadcount, 2);
  assert.equal(customTenantSummary.hiredCount, 1);
  assert.equal(customTenantSummary.highVacanciesCount, 1);
  assert.deepEqual(customTenantSummary.sectors[0].uncoveredOperatingWindows, [
    { startTime: '17:00', endTime: '21:00', durationMinutes: 240 }
  ]);
});

test('EC 141/2026 (Dez/2026) Escala 5x2 42h Default (8h24m = 504m, Divisor 210) & Presets de Transição (40h/200 e Legado 44h/220)', () => {
  assert.equal(DEFAULT_LEGISLATION_REGIME, 'ec141_2026_42h');
  assert.equal(DEFAULT_CLT_WEEKLY_HOURS, 42);
  assert.equal(DEFAULT_CLT_LEGAL_DAILY_MINUTES, 504);
  assert.equal(DEFAULT_CLT_MONTHLY_DIVISOR, 210);

  assert.equal(LEGISLATION_REGIME_PRESETS.ec141_2026_42h.weeklyLegalHours, 42);
  assert.equal(LEGISLATION_REGIME_PRESETS.ec141_2026_42h.legalDailyMinutes, 504);
  assert.equal(LEGISLATION_REGIME_PRESETS.ec141_2026_42h.monthlyDivisor, 210);

  assert.equal(LEGISLATION_REGIME_PRESETS.ec141_2027_40h.weeklyLegalHours, 40);
  assert.equal(LEGISLATION_REGIME_PRESETS.ec141_2027_40h.legalDailyMinutes, 480);
  assert.equal(LEGISLATION_REGIME_PRESETS.ec141_2027_40h.monthlyDivisor, 200);

  assert.equal(LEGISLATION_REGIME_PRESETS.legacy_44h.weeklyLegalHours, 44);
  assert.equal(LEGISLATION_REGIME_PRESETS.legacy_44h.legalDailyMinutes, 528);
  assert.equal(LEGISLATION_REGIME_PRESETS.legacy_44h.monthlyDivisor, 220);

  assert.equal(LEGISLATION_REGIME_PRESETS.cct_custom.isCustom, true);
  assert.equal(resolveLegislationRegimePreset('unknown_key').key, 'ec141_2026_42h');

  // Cálculo default sem weeklyLegalHours / legalDailyMinutes / monthlyDivisor explícitos -> 42h / 504m / div 210
  const salaoDefault42 = calculateWorkforceSlotHoursAndCost({
    id: 'slot-42-salao',
    regime: '5x2',
    contractualStartTime: '11:00',
    contractualEndTime: '23:00',
    breakMinutes: 60,
    baseSalary: 2100
  });
  assert.equal(salaoDefault42.legislationRegime, 'ec141_2026_42h');
  assert.equal(salaoDefault42.weeklyLegalHours, 42);
  assert.equal(salaoDefault42.legalDailyMinutes, 504);
  assert.equal(salaoDefault42.formattedLegalDaily, '8h 24m');
  assert.equal(salaoDefault42.normalDailyMinutes, 504);
  assert.equal(salaoDefault42.overtimeDailyMinutes, 156); // 2h 36m HE/dia
  assert.equal(salaoDefault42.formattedOvertimeDaily, '2h 36m');
  assert.equal(salaoDefault42.weeklyOvertimeHours, 13);
  assert.equal(salaoDefault42.monthlyDivisor, 210);
  assert.equal(salaoDefault42.hourlyNormalRate, 10); // 2100 / 210

  // Cozinha 07:00-18:00 (10h líquidas) sob 42h default -> 8h 24m normal + 1h 36m (96m) HE/dia
  const cozinhaDefault42 = calculateWorkforceSlotHoursAndCost({
    id: 'slot-42-coz',
    regime: '5x2',
    contractualStartTime: '07:00',
    contractualEndTime: '18:00',
    breakMinutes: 60,
    baseSalary: 2100
  });
  assert.equal(cozinhaDefault42.normalDailyMinutes, 504);
  assert.equal(cozinhaDefault42.overtimeDailyMinutes, 96);
  assert.equal(cozinhaDefault42.formattedOvertimeDaily, '1h 36m');
  assert.equal(cozinhaDefault42.weeklyOvertimeHours, 8);

  // Override por regime de transição 2027 (40h / 480m / div 200)
  const phase2027 = calculateWorkforceSlotHoursAndCost(
    {
      id: 'slot-40',
      regime: '5x2',
      contractualStartTime: '11:00',
      contractualEndTime: '23:00',
      breakMinutes: 60,
      baseSalary: 2000
    },
    { legislationRegime: 'ec141_2027_40h' }
  );
  assert.equal(phase2027.weeklyLegalHours, 40);
  assert.equal(phase2027.legalDailyMinutes, 480);
  assert.equal(phase2027.overtimeDailyMinutes, 180); // 3h HE/dia
  assert.equal(phase2027.monthlyDivisor, 200);
  assert.equal(phase2027.hourlyNormalRate, 10);

  // Blueprint Burguer Plus defaulta para 42h/504m/div 210 e Domingo fechado (operatingDaysPerWeek: 6)
  const bpBlueprint = buildReferenceWorkforceBlueprint();
  assert.equal(bpBlueprint.legislationRegime, 'ec141_2026_42h');
  assert.equal(bpBlueprint.weeklyLegalHours, 42);
  assert.equal(bpBlueprint.legalDailyMinutes, 504);
  assert.equal(bpBlueprint.monthlyDivisor, 210);
  assert.equal(bpBlueprint.operatingDaysPerWeek, 6);
  assert.deepEqual(bpBlueprint.closedWeekdays, ['dom']);
  assert.equal(bpBlueprint.fixedDsrWeekday, 'dom');
  assert.ok(BURGUER_PLUS_REFERENCE_SLOTS.every((s) => s.weeklyLegalHours === 42 && s.legalDailyMinutes === 504 && s.monthlyDivisor === 210));
  assert.ok(BURGUER_PLUS_REFERENCE_SECTOR_HOURS.every((w) => w.operatingDaysPerWeek === 6));
});

test('Art. 73 CLT (Adicional Noturno 22h-05h, Hora Reduzida 52m30s, +20%) & Art. 71 CLT (Intrajornada e Supressão)', () => {
  // Turno 11:00 às 23:00 c/ 60m intervalo: 60 min relógio entre 22:00-23:00 = 68.57 min noturnos computados (+8.57m ficta)
  const salaoNight = calculateWorkforceSlotHoursAndCost(
    {
      id: 'slot-night-1',
      regime: '5x2',
      contractualStartTime: '11:00',
      contractualEndTime: '23:00',
      breakMinutes: 60,
      baseSalary: 2100 // R$ 10,00/h no divisor 210
    },
    { expectedWorkDaysPerMonth: 21 }
  );

  assert.equal(salaoNight.nightClockDailyMinutes, 60);
  assert.equal(salaoNight.nightComputedDailyMinutes, 68.57);
  assert.equal(salaoNight.nightFictaExtraMinutes, 8.57);
  assert.equal(salaoNight.nightShiftRate, 0.2);
  // (68.57142857 / 60) * R$ 10,00 * 0.20 = R$ 2,285714... -> R$ 2,29/dia; * 21 dias = R$ 48,00/mês
  assert.equal(salaoNight.dailyNightShiftAllowanceValue, 2.29);
  assert.equal(salaoNight.monthlyNightShiftAllowanceValue, 48);
  assert.equal(salaoNight.minRequiredBreakMinutes, 60);
  assert.equal(salaoNight.suppressedBreakDailyMinutes, 0);
  assert.equal(
    salaoNight.totalEstimatedMonthlyCompensationWithNight,
    Number((salaoNight.totalEstimatedMonthlyCompensation + 48).toFixed(2))
  );

  // includeNightShiftInTotal: true incorpora o adicional noturno em totalEstimatedMonthlyCompensation
  const salaoNightIncluded = calculateWorkforceSlotHoursAndCost(
    {
      id: 'slot-night-1',
      regime: '5x2',
      contractualStartTime: '11:00',
      contractualEndTime: '23:00',
      breakMinutes: 60,
      baseSalary: 2100
    },
    { expectedWorkDaysPerMonth: 21, includeNightShiftInTotal: true }
  );
  assert.equal(
    salaoNightIncluded.totalEstimatedMonthlyCompensation,
    salaoNightIncluded.totalEstimatedMonthlyCompensationWithNight
  );

  // Plantão noturno 19:00 às 07:00 com pausa explícita das 01:00 às 02:00 dentro da janela noturna (420 - 60 = 360 min relógio)
  const guardNight = computeNightShiftMinutes({
    contractualStartTime: '19:00',
    contractualEndTime: '07:00',
    breaks: [{ startTime: '01:00', endTime: '02:00' }]
  });
  assert.equal(guardNight.nightClockDailyMinutes, 360);
  assert.equal(guardNight.nightComputedDailyMinutes, 411.43); // 360 * 60 / 52.5 = 411.42857
  assert.equal(guardNight.nightFictaExtraMinutes, 51.43);

  // Validação Intrajornada Art. 71 CLT & Redução CCT Art. 611-A III
  assert.equal(computeMinRequiredBreakMinutes(240), 0); // <= 4h -> 0m
  assert.equal(computeMinRequiredBreakMinutes(360), 15); // 4h..6h -> 15m
  assert.equal(computeMinRequiredBreakMinutes(480), 60); // > 6h -> 60m
  assert.equal(computeMinRequiredBreakMinutes(480, { allowCct30MinBreak: true }), 30); // > 6h c/ CCT -> 30m

  const suppressedCheck = calculateWorkforceSlotHoursAndCost({
    id: 'slot-suppressed',
    regime: '5x2',
    contractualStartTime: '11:00',
    contractualEndTime: '20:00',
    breakMinutes: 20 // >6h líquidas exige 60m -> 40m suprimidos
  });
  assert.equal(suppressedCheck.minRequiredBreakMinutes, 60);
  assert.equal(suppressedCheck.suppressedBreakDailyMinutes, 40);
});

test('Domingo Fechado (closedWeekdays/fixedDsrWeekday), Folga Rotativa Seg..Sáb, Cobertura 83.33% e Alerta OJ 410 TST (>6 dias seguidos)', () => {
  const blueprint = buildReferenceWorkforceBlueprint({
    tenantId: BURGUER_PLUS_TENANT_ID,
    existingCargos: [
      { id: 'c-ger', name: 'Gerente', salary: 3360 },
      { id: 'c-sub', name: 'Sub Gerente', salary: 2730 },
      { id: 'c-mai', name: 'Maitre', salary: 2310 },
      { id: 'c-coz', name: 'Cozinheira', salary: 2100 }
    ]
  });
  const slots = deepFreeze(blueprint.slots);
  const sectorHours = deepFreeze(blueprint.sectorOperatingHours);

  // Compara cobertura 5x2 entre operação 7 dias (5/7 = 71.43%) vs operação 6 dias com Domingo fechado (5/6 = 83.33%)
  const roadmap7d = buildWorkforceRoadmapSummary({
    tenantId: BURGUER_PLUS_TENANT_ID,
    slots,
    operatingDaysPerWeek: 7
  });
  assert.equal(roadmap7d.fiveByTwoActiveRatio, Number(FIVE_BY_TWO_ACTIVE_RATIO.toFixed(4)));
  assert.equal(roadmap7d.fiveByTwoActivePercent, 71.43);

  const roadmapClosedSunday = buildWorkforceRoadmapSummary({
    tenantId: BURGUER_PLUS_TENANT_ID,
    slots,
    sectorOperatingHours: sectorHours,
    closedWeekdays: ['dom'],
    fixedDsrWeekday: 'dom'
  });
  assert.equal(roadmapClosedSunday.fiveByTwoActiveRatio, 0.8333);
  assert.equal(roadmapClosedSunday.fiveByTwoActivePercent, 83.33);

  // Simula Dezembro/2026 com Domingo Fechado (closedWeekdays: ['dom'], fixedDsrWeekday: 'dom')
  const simDec2026 = deepFreeze(
    simulate5x2MonthPattern(slots, '2026-12', {
      closedWeekdays: ['dom'],
      fixedDsrWeekday: 'dom',
      includeOpenVacancies: false
    })
  );

  const hiredSlots = slots.filter((s) => s.status === 'hired');
  const sundaysDec2026 = simDec2026.days.filter((d) => d.weekdayKey === 'dom');
  assert.equal(sundaysDec2026.length, 4); // 06, 13, 20, 27/12/2026

  // 1) Todos os Domingos marcados como 'dsr' com nota 'Folga Fixa (Estabelecimento Fechado)' e sem cobertura desnecessária
  for (const sun of sundaysDec2026) {
    for (const slot of hiredSlots) {
      const cell = getDayCell(simDec2026, slot.id, sun.dateISO);
      assert.equal(cell.state, 'dsr');
      assert.equal(cell.notes, FIXED_CLOSED_STORE_DSR_NOTE);
      assert.equal(cell.coveredBySlotId, null);
    }
  }

  // 2) Em uma semana completa Seg..Dom (2026-12-07 Seg a 2026-12-13 Dom), cada colaborador 5x2 trabalha EXATAMENTE 5 dias e folga 2 (Dom fixo + 1 Seg..Sáb)
  const fullWeekDates = [
    '2026-12-07',
    '2026-12-08',
    '2026-12-09',
    '2026-12-10',
    '2026-12-11',
    '2026-12-12',
    '2026-12-13'
  ];
  for (const slot of hiredSlots) {
    const states = fullWeekDates.map((dt) => getDayCell(simDec2026, slot.id, dt).state);
    const workCount = states.filter((st) => st === 'work' || st === 'cover').length;
    const restCount = states.filter((st) => st === 'off' || st === 'dsr').length;
    assert.equal(workCount, 5, `Slot ${slot.slotCode} deveria trabalhar 5 dias na semana`);
    assert.equal(restCount, 2, `Slot ${slot.slotCode} deveria descansar 2 dias na semana`);
  }

  // 3) Gerente (Julinha #02) e Sub Gerente (Karina #03) nunca folgam juntas de Segunda a Sábado!
  const julinha = slots.find((s) => s.slotCode === '02');
  const karina = slots.find((s) => s.slotCode === '03');
  for (const d of simDec2026.days.filter((x) => x.weekdayKey !== 'dom')) {
    const jOff = getDayCell(simDec2026, julinha.id, d.dateISO).state === 'off';
    const kOff = getDayCell(simDec2026, karina.id, d.dateISO).state === 'off';
    assert.equal(jOff && kOff, false, `Colisão de liderança em dia aberto ${d.dateISO}`);
  }

  // 4) Auditoria mensal com Domingo fechado: ZERO alertas falsos nos domingos fechados e ZERO violações OJ 410 TST na simulação
  const auditClosedSun = evaluateMonthScheduleAudit(slots, simDec2026, sectorHours, {
    closedWeekdays: ['dom'],
    fixedDsrWeekday: 'dom'
  });
  assert.equal(auditClosedSun.criticalRoleCollisions.length, 0);
  assert.equal(auditClosedSun.oj410ConsecutiveWorkWarnings.length, 0);
  assert.ok(
    auditClosedSun.uncoveredOffDays.every((u) => u.weekdayKey !== 'dom'),
    'Nenhum domingo fechado pode ser apontado como folga descoberta'
  );
  const sundayHeadcounts = auditClosedSun.dailySectorHeadcount.filter(
    (h) => h.weekdayKey === 'dom'
  );
  assert.ok(sundayHeadcounts.every((h) => h.isClosedDay === true && h.isUnderstaffed === false));

  // Com quadro completo (11 vagas preenchidas + Domingo fechado), 100% das folgas Seg..Sáb são cobertas!
  const simFullClosedSun = simulate5x2MonthPattern(slots, '2026-12', {
    closedWeekdays: ['dom'],
    fixedDsrWeekday: 'dom',
    includeOpenVacancies: true
  });
  assert.equal(simFullClosedSun.simulationSummary.uncoveredOffDaysCount, 0);
  const auditFullClosedSun = evaluateMonthScheduleAudit(slots, simFullClosedSun, sectorHours, {
    closedWeekdays: ['dom']
  });
  assert.equal(auditFullClosedSun.summary.offDayCoverageRatePercent, 100);

  // 5) Força 8 dias consecutivos de trabalho sem descanso para disparar alerta OJ 410 TST (> 6 dias seguidos)
  let oj410Schedule = simDec2026;
  const streak8Dates = [
    '2026-12-07',
    '2026-12-08',
    '2026-12-09',
    '2026-12-10',
    '2026-12-11',
    '2026-12-12',
    '2026-12-13',
    '2026-12-14'
  ];
  for (const dt of streak8Dates) {
    oj410Schedule = setDayCell(oj410Schedule, julinha.id, dt, { state: 'work', notes: '' });
  }
  const auditOj410 = evaluateMonthScheduleAudit(slots, oj410Schedule, sectorHours, {
    closedWeekdays: ['dom']
  });
  assert.ok(auditOj410.oj410ConsecutiveWorkWarnings.length >= 1);
  const julinhaWarning = auditOj410.oj410ConsecutiveWorkWarnings.find(
    (w) => w.slotId === julinha.id
  );
  assert.ok(julinhaWarning);
  assert.ok(julinhaWarning.consecutiveWorkDays >= 8);
  assert.ok(julinhaWarning.excessDaysCount >= 2);
});
