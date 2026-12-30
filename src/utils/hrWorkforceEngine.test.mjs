import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BURGUER_PLUS_REFERENCE_SECTOR_HOURS,
  BURGUER_PLUS_REFERENCE_SLOTS,
  BURGUER_PLUS_TENANT_ID,
  FIVE_BY_TWO_ACTIVE_RATIO,
  applyWeekTemplateToMonth,
  assignOffDayRelief,
  buildMonthCalendarDays,
  buildReferenceWorkforceBlueprint,
  buildWorkforceRoadmapSummary,
  calculateWorkforceSlotHoursAndCost,
  clearMonthSchedule,
  computeUncoveredTimeWindows,
  createEmptyMonthSchedule,
  evaluateMonthScheduleAudit,
  getDayCell,
  hydrateMonthSchedule,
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
  assert.equal(summary.fiveByTwoActiveRatio, Number(FIVE_BY_TWO_ACTIVE_RATIO.toFixed(4)));

  // SALÃO: 5 contratados, 0 vagas em aberto -> sustenta rotação 5x2 (min 3 ativos/dia >= 2 exigidos)
  const salao = summary.sectors.find((s) => s.sectorId === 'uuid-sec-salao');
  assert.equal(salao.targetSlotsCount, 5);
  assert.equal(salao.hiredSlotsCount, 5);
  assert.equal(salao.hiredMinActivePerDay, 3);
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

  // Verifica cálculo real de horas normais e extras no mês para Julinha (11:00-23:00 c/ 1h pausa = 11h/dia = 8.8h normal + 2.2h HE)
  const julinhaSlot = slots.find((s) => s.slotCode === '02');
  const julinhaMonthly = auditCleanLeadership.collaboratorMonthlyHours.find(
    (c) => c.slotId === julinhaSlot.id
  );
  assert.ok(julinhaMonthly.workedDaysCount >= 21 && julinhaMonthly.workedDaysCount <= 23);
  assert.equal(
    julinhaMonthly.actualNormalHours,
    Number((julinhaMonthly.workedDaysCount * 8.8).toFixed(2))
  );
  assert.equal(
    julinhaMonthly.actualOvertimeHours,
    Number((julinhaMonthly.workedDaysCount * 2.2).toFixed(2))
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
