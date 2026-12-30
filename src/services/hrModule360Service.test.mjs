import test from 'node:test';
import assert from 'node:assert/strict';
import dotenv from 'dotenv';

import {
  fetchHrModule360Overview,
  upsertCollaborator360,
  upsertEstablishmentContextSettings,
  fetchVacations,
  upsertVacationRecord,
  deleteVacationRecord,
  fetchPayrollCompetencies,
  fetchPayrollEntries,
  saveImportedPayrollBatch,
  deletePayrollCompetency,
  fetchTerminationSimulations,
  saveTerminationSimulation,
  deleteTerminationSimulation,
  fetchTimeclockConfig,
  upsertTimeclockConfig,
  fetchAttendanceEvents,
  upsertAttendanceEvent,
  deleteAttendanceEvent,
  detectClosedWeekdaysFromCompanySettings,
  isSyntheticTotemProfile
} from './hrModule360Service.ts';

import { simulateTerminationTrct } from '../utils/hrCltCalculations.mjs';
import { BURGUER_PLUS_TENANT_ID } from '../utils/hrWorkforceEngine.mjs';

dotenv.config();

// ============================================================================
// Lightweight In-Memory Supabase Mock (Zero Live DB Mutations During Write Tests)
// ============================================================================

function createInMemorySupabaseMock(initialTables = {}) {
  const store = {
    companies: [],
    units: [],
    sectors: [],
    cargos: [],
    users_profiles: [],
    tenant_users: [],
    user_unit_permissions: [],
    user_sector_permissions: [],
    checklists: [],
    hr_tenant_settings: [],
    hr_workforce_slots: [],
    hr_vacations: [],
    hr_payroll_competencies: [],
    hr_payroll_entries: [],
    hr_termination_simulations: [],
    hr_timeclock_configs: [],
    hr_attendance_events: [],
    ...Object.fromEntries(
      Object.entries(initialTables).map(([k, rows]) => [
        k,
        rows.map((r) => structuredClone(r))
      ])
    )
  };

  const writeLog = [];
  let autoIdSeq = 1;

  function buildQuery(tableName) {
    let op = 'select';
    let payload = null;
    let expectSingle = false;
    const filters = [];
    let orderCol = null;
    let orderAsc = true;
    let rowLimit = null;

    const execute = () => {
      const table = store[tableName] || (store[tableName] = []);
      const matchesFilters = (row) => filters.every((fn) => fn(row));

      if (op !== 'select') {
        writeLog.push({ table: tableName, op, payload: structuredClone(payload) });
      }

      let resultRows = [];

      if (op === 'select') {
        resultRows = table.filter(matchesFilters).map((r) => structuredClone(r));
        if (orderCol) {
          resultRows.sort((a, b) => {
            const va = a[orderCol];
            const vb = b[orderCol];
            if (va === vb) return 0;
            if (va == null) return 1;
            if (vb == null) return -1;
            if (typeof va === 'number' && typeof vb === 'number') {
              return orderAsc ? va - vb : vb - va;
            }
            return orderAsc
              ? String(va).localeCompare(String(vb))
              : String(vb).localeCompare(String(va));
          });
        }
        if (rowLimit !== null && rowLimit >= 0) {
          resultRows = resultRows.slice(0, rowLimit);
        }
      } else if (op === 'insert') {
        const items = Array.isArray(payload) ? payload : [payload];
        for (const item of items) {
          const cloned = {
            id: item.id || `mock-id-${autoIdSeq++}`,
            created_at: item.created_at || new Date().toISOString(),
            updated_at: item.updated_at || new Date().toISOString(),
            ...structuredClone(item)
          };
          table.push(cloned);
          resultRows.push(structuredClone(cloned));
        }
      } else if (op === 'update') {
        for (let i = 0; i < table.length; i += 1) {
          if (matchesFilters(table[i])) {
            table[i] = { ...table[i], ...structuredClone(payload) };
            resultRows.push(structuredClone(table[i]));
          }
        }
      } else if (op === 'delete') {
        const remaining = [];
        for (const row of table) {
          if (matchesFilters(row)) {
            resultRows.push(structuredClone(row));
          } else {
            remaining.push(row);
          }
        }
        store[tableName] = remaining;
      }

      if (expectSingle) {
        if (resultRows.length !== 1) {
          return {
            data: null,
            error: {
              code: 'PGRST116',
              message: `Expected 1 row in ${tableName}, got ${resultRows.length}`
            }
          };
        }
        return { data: resultRows[0], error: null };
      }

      return { data: resultRows, error: null };
    };

    const builder = {
      select() {
        return builder;
      },
      insert(data) {
        op = 'insert';
        payload = data;
        return builder;
      },
      update(data) {
        op = 'update';
        payload = data;
        return builder;
      },
      delete() {
        op = 'delete';
        return builder;
      },
      eq(col, val) {
        filters.push((row) => String(row[col] ?? '') === String(val ?? ''));
        return builder;
      },
      gte(col, val) {
        filters.push((row) => String(row[col] ?? '') >= String(val ?? ''));
        return builder;
      },
      lte(col, val) {
        filters.push((row) => String(row[col] ?? '') <= String(val ?? ''));
        return builder;
      },
      is(col, val) {
        filters.push((row) => (val === null ? row[col] == null : row[col] === val));
        return builder;
      },
      not(col, operator, val) {
        if (operator === 'is' && val === null) {
          filters.push((row) => row[col] !== null && row[col] !== undefined);
        }
        return builder;
      },
      in(col, values) {
        const set = new Set((values || []).map((v) => String(v)));
        filters.push((row) => set.has(String(row[col] ?? '')));
        return builder;
      },
      order(col, opts = {}) {
        orderCol = col;
        orderAsc = opts.ascending !== false;
        return builder;
      },
      limit(n) {
        rowLimit = Number(n);
        return builder;
      },
      single() {
        expectSingle = true;
        return builder;
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve().then(execute).then(onFulfilled, onRejected);
      }
    };

    return builder;
  }

  return {
    store,
    writeLog,
    client: {
      from(tableName) {
        return buildQuery(tableName);
      }
    }
  };
}

// ============================================================================
// 1. Live PostgREST Verification Against Burguer Plus (Read-Only)
// ============================================================================

test('Live Supabase PostgREST: fetchHrModule360Overview hydrates Burguer Plus 360º collaborators, 42h/Sunday-closed settings & readiness', async () => {
  const overview = await fetchHrModule360Overview(BURGUER_PLUS_TENANT_ID);

  assert.equal(overview.tenantId, BURGUER_PLUS_TENANT_ID);
  assert.equal(overview.activeUnitId, 'e6812fe6-a5a2-4b90-9199-da48ac5533a2');
  assert.ok(overview.companyName && overview.companyName.length > 0);
  assert.equal(overview.cnpj, '39768487000192');

  // Verify EC 141/2026 42h / 504m / div 210 + Closed Sunday + unconfirmed onboarding modal flag
  assert.equal(overview.settings.legislationRegime, 'ec141_2026_42h');
  assert.equal(overview.settings.legalWeeklyHours, 42);
  assert.equal(overview.settings.legalDailyMinutes, 504);
  assert.equal(overview.settings.monthlyDivisor, 210);
  assert.deepEqual(overview.settings.closedWeekdays, ['dom']);
  assert.equal(overview.settings.fixedDsrWeekday, 'dom');
  assert.equal(overview.settings.onboardingCompleted, false);

  assert.equal(overview.readiness.requiresParameterizationModal, true);
  assert.equal(overview.readiness.counts.urgentOpenVacanciesCount, 3);
  assert.equal(overview.readiness.counts.sectorsCount, 3);

  // Verify 360º collaborators & ecosystem badges (Chat, PIN, Slot 5x2, Checklists, Backfilled Salary)
  assert.ok(overview.collaborators.length >= 14);
  assert.equal(
    overview.collaborators.some((c) => isSyntheticTotemProfile(c)),
    false
  );

  const julinha = overview.collaborators.find((c) => c.name === 'Julinha');
  assert.ok(julinha);
  assert.equal(julinha.totemPin, '12122');
  assert.equal(julinha.hasChatLogin, true);
  assert.equal(julinha.chatRole, 'company_admin');
  assert.equal(julinha.slotCode, '02');
  assert.ok(julinha.assignedChecklistsCount >= 1);

  const giselle = overview.collaborators.find((c) => c.name === 'Giselle');
  assert.ok(giselle);
  assert.equal(giselle.baseSalary, 1800);
  assert.equal(giselle.hasChatLogin, true);
  assert.equal(giselle.slotCode, '01');

  const israel = overview.collaborators.find((c) => c.name === 'Israel');
  assert.ok(israel);
  assert.equal(israel.isActive, false);
  assert.equal(israel.lifecycleStatus, 'terminated');
});

// ============================================================================
// 2. Multi-Tenant Isolation, Smart Closed-Day Detection & Collaborator 360º Safety
// ============================================================================

test('Multi-tenant isolation, horarios_estrutura Sunday-closed prefill, and PIN/tenant_users preservation on upsertCollaborator360', async () => {
  assert.deepEqual(
    detectClosedWeekdaysFromCompanySettings({
      horarios_estrutura: [
        { dia: 'Segunda-feira', aberto: true },
        { dia: 'Domingo', aberto: false }
      ]
    }),
    ['dom']
  );

  const mock = createInMemorySupabaseMock({
    companies: [
      {
        id: 'tenant-a',
        name: 'Bistrô Alfa',
        settings: {
          cnpj: '12345678000199',
          horarios_estrutura: [
            { dia: 'Segunda', aberto: true },
            { dia: 'Domingo', aberto: false }
          ]
        }
      },
      { id: 'tenant-b', name: 'Outro Tenant' }
    ],
    units: [
      { id: 'u-a', tenant_id: 'tenant-a', name: 'Matriz Alfa', is_active: true },
      { id: 'u-b', tenant_id: 'tenant-b', name: 'Matriz Beta', is_active: true }
    ],
    sectors: [
      {
        id: 'sec-coz',
        tenant_id: 'tenant-a',
        unit_id: 'u-a',
        name: 'COZINHA',
        open_time: '08:00',
        close_time: '22:00',
        operating_days: ['seg', 'ter', 'qua', 'qui', 'sex', 'sab']
      }
    ],
    cargos: [
      {
        id: 'cg-chef',
        tenant_id: 'tenant-a',
        sector_id: 'sec-coz',
        name: 'Chef Executivo',
        salary: 3500,
        is_active: true
      }
    ],
    users_profiles: [
      {
        id: 'p-maria',
        tenant_id: 'tenant-a',
        name: 'Maria Silva',
        email: 'maria@alfa.com',
        pin: '77555',
        role: 'company_admin',
        is_active: true,
        cargo_id: 'cg-chef'
      },
      {
        id: 'p-totem',
        tenant_id: 'tenant-a',
        name: 'Equipe Geral (Compartilhado)',
        email: 'totem@alfa.com',
        pin: '00000',
        role: 'operator',
        is_active: true
      },
      {
        id: 'p-beta',
        tenant_id: 'tenant-b',
        name: 'Pedro Outro Tenant',
        email: 'pedro@beta.com',
        pin: '88888',
        role: 'operator',
        is_active: true
      }
    ],
    tenant_users: [
      {
        id: 'tu-maria',
        tenant_id: 'tenant-a',
        user_id: 'p-maria',
        email: 'maria@alfa.com',
        role: 'company_admin',
        allowed_instances: ['inst-1', 'inst-2']
      }
    ],
    hr_workforce_slots: [
      {
        id: 'slot-1',
        tenant_id: 'tenant-a',
        unit_id: 'u-a',
        sector_id: 'sec-coz',
        cargo_id: 'cg-chef',
        profile_id: 'p-maria',
        slot_code: '01',
        title: 'Chef Executivo',
        status: 'hired',
        base_salary: 3500
      }
    ]
  });

  const initial = await fetchHrModule360Overview('tenant-a', 'u-a', { client: mock.client });
  assert.equal(initial.collaborators.length, 1);
  assert.equal(initial.collaborators[0].name, 'Maria Silva');
  assert.equal(initial.collaborators[0].allowedInstancesCount, 2);
  assert.deepEqual(initial.settings.closedWeekdays, ['dom']);
  assert.equal(initial.settings.fixedDsrWeekday, 'dom');

  // Update Maria WITHOUT sending PIN -> must preserve '77555', preserve role, sync slot salary, and NEVER write to tenant_users
  const updatedMaria = await upsertCollaborator360(
    'tenant-a',
    {
      id: 'p-maria',
      name: 'Maria Silva',
      cpf: '123.456.789-01',
      hireDate: '2025-03-10',
      baseSalary: 4200,
      vtDaily: 18.5,
      vtOptIn: true,
      dependentsCount: 2,
      pixKey: '12345678901',
      pixKeyType: 'cpf',
      pin: '' // Empty string must NOT wipe existing PIN!
    },
    { client: mock.client }
  );

  assert.equal(updatedMaria.pin, '77555');
  assert.equal(updatedMaria.cpf, '12345678901');
  assert.equal(updatedMaria.hireDate, '2025-03-10');
  assert.equal(updatedMaria.baseSalary, 4200);
  assert.equal(updatedMaria.dependentsCount, 2);
  assert.equal(mock.store.hr_workforce_slots[0].base_salary, 4200);

  // Create brand-new collaborator without PIN -> auto-generates 5-digit PIN & permissions
  const createdJoao = await upsertCollaborator360(
    'tenant-a',
    {
      name: 'João Auxiliar',
      cargoId: 'cg-chef',
      contractType: 'experiencia',
      lifecycleStatus: 'experiencia',
      hireDate: '2026-12-01',
      baseSalary: 1950
    },
    { client: mock.client }
  );
  assert.match(String(createdJoao.pin), /^[0-9]{5}$/);
  assert.notEqual(createdJoao.pin, '77555');
  assert.equal(createdJoao.contractType, 'experiencia');
  assert.equal(createdJoao.sectorId, 'sec-coz');

  // Verify ZERO writes to tenant_users and ZERO cross-tenant leaks on tenant-b
  assert.equal(
    mock.writeLog.some((w) => w.table === 'tenant_users'),
    false,
    'Expected ZERO mutations on tenant_users'
  );
  assert.equal(mock.store.users_profiles.find((p) => p.id === 'p-beta').base_salary, undefined);
});

// ============================================================================
// 3. Settings, Vacations, Payroll Import + Enrichment, TRCT & Timeclock CRUD
// ============================================================================

test('Settings, Vacations, Payroll Import (+ 360º Enrichment), TRCT Simulations & Timeclock CRUD', async () => {
  const mock = createInMemorySupabaseMock({
    units: [{ id: 'u-1', tenant_id: 't-1', name: 'Loja Centro', is_active: true }],
    users_profiles: [
      {
        id: 'p-1',
        tenant_id: 't-1',
        name: 'Carla Mendes',
        email: 'carla@loja.com',
        pin: '11223',
        role: 'operator',
        is_active: true
      }
    ],
    hr_workforce_slots: [
      {
        id: 's-1',
        tenant_id: 't-1',
        unit_id: 'u-1',
        profile_id: 'p-1',
        slot_code: '01',
        title: 'Atendente',
        status: 'hired'
      }
    ],
    hr_vacations: [
      {
        id: 'vac-other-tenant',
        tenant_id: 't-2',
        profile_id: 'p-other',
        acquisitive_start: '2025-01-01',
        acquisitive_end: '2025-12-31',
        concessive_start: '2026-01-01',
        concessive_end: '2026-12-31',
        status: 'scheduled'
      }
    ]
  });

  // 1. Establishment Context Settings
  const savedSettings = await upsertEstablishmentContextSettings(
    't-1',
    'u-1',
    {
      onboardingCompleted: true,
      legislationRegime: 'ec141_2026_42h',
      closedWeekdays: ['dom'],
      fixedDsrWeekday: 'dom',
      cctUnionName: 'Sinthoresp SP',
      cctBaseMonth: 6,
      accountingOfficeName: 'Contábil Exata',
      accountingOfficeEmail: 'dp@exata.com.br'
    },
    { client: mock.client }
  );
  assert.equal(savedSettings.onboardingCompleted, true);
  assert.equal(savedSettings.legalWeeklyHours, 42);
  assert.equal(savedSettings.monthlyDivisor, 210);
  assert.deepEqual(savedSettings.operatingDays, ['seg', 'ter', 'qua', 'qui', 'sex', 'sab']);
  assert.equal(savedSettings.cctUnionName, 'Sinthoresp SP');

  // 2. Vacations CRUD + Tenant Isolation
  const vac = await upsertVacationRecord(
    't-1',
    {
      profileId: 'p-1',
      unitId: 'u-1',
      acquisitiveStart: '2025-05-01',
      acquisitiveEnd: '2026-04-30',
      concessiveStart: '2026-05-01',
      concessiveEnd: '2027-04-30',
      entitledDays: 30,
      enjoyedDays: 20,
      soldAbonoDays: 10,
      enjoymentStart: '2027-01-11',
      enjoymentEnd: '2027-01-30',
      status: 'scheduled',
      netAmount: 2950.4
    },
    { client: mock.client }
  );
  assert.equal(vac.status, 'scheduled');
  assert.equal((await fetchVacations('t-1', { client: mock.client })).length, 1);
  // Attempting to delete t-2's vacation as t-1 must NOT affect t-2!
  await deleteVacationRecord('t-1', 'vac-other-tenant', { client: mock.client });
  assert.equal(mock.store.hr_vacations.some((v) => v.id === 'vac-other-tenant'), true);
  await deleteVacationRecord('t-1', vac.id, { client: mock.client });
  assert.equal((await fetchVacations('t-1', { client: mock.client })).length, 0);

  // 3. Payroll Import + Automatic Collaborator 360º Enrichment
  const payrollBatch = {
    ok: true,
    competence: '2026-12',
    payrollType: 'mensal',
    detectedFormat: 'dp_summary_sheet',
    companyName: 'Loja Centro LTDA',
    cnpj: '11222333000144',
    entries: [
      {
        profileId: 'p-1',
        competence: '2026-12',
        accountingCode: '0042',
        collaboratorName: 'Carla Mendes',
        collaboratorCpf: '529.982.247-25',
        roleTitle: 'Atendente',
        cbo: '5211-10',
        baseSalaryCents: 225000,
        workedHours: 210,
        overtime50Hours: 12,
        overtime100Hours: 0,
        overtimeCents: 19286,
        nightHours: 0,
        nightShiftCents: 0,
        dsrCents: 3857,
        commissionsCents: 0,
        benefitsEarningsCents: 0,
        grossEarningsCents: 248143,
        inssDiscountCents: 19899,
        irrfDiscountCents: 0,
        vtDiscountCents: 13500,
        advancesValesDiscountCents: 0,
        absencesDiscountCents: 0,
        totalDiscountsCents: 33399,
        netCents: 214744,
        fgtsCents: 19851,
        inssBaseCents: 248143,
        irrfBaseCents: 248143,
        fgtsBaseCents: 248143,
        paymentStatus: 'pending',
        paidAt: null,
        rubrics: [],
        sourceFileName: 'folha-12-2026.xlsx',
        matchConfidence: 100,
        matchedBy: 'exact_name',
        metadata: {}
      }
    ],
    guides: [
      {
        docType: 'gfd_fgts',
        fileName: 'gfd-12-2026.pdf',
        competence: '2026-12',
        dueDate: '2027-01-20',
        cnpj: '11222333000144',
        companyName: 'Loja Centro LTDA',
        identifierCode: null,
        totalCents: 19851,
        fgtsCents: 19851,
        inssEmployeeCents: 0,
        inssPatronalCents: 0,
        irrfCents: 0,
        isThirteenth: false,
        taxBreakdown: {}
      }
    ],
    totals: {
      collaboratorsCount: 1,
      matchedCount: 1,
      unmatchedCount: 0,
      totalGrossCents: 248143,
      totalOvertimeCents: 19286,
      totalNightShiftCents: 0,
      totalDiscountsCents: 33399,
      totalNetCents: 214744,
      totalFgtsCents: 19851,
      totalInssEmployeeCents: 19899,
      totalInssPatronalCents: 0,
      totalIrrfCents: 0,
      gfdFgtsCents: 19851,
      gfdDueDate: '2027-01-20',
      darfTotalCents: 0,
      darfDueDate: null
    },
    sourceFiles: [
      {
        fileName: 'folha-12-2026.xlsx',
        docType: 'dp_summary_sheet',
        importedAt: '2026-12-30T18:00:00Z',
        entriesCount: 1,
        totalCents: 214744
      }
    ],
    warnings: [],
    errors: []
  };

  const savedPayroll = await saveImportedPayrollBatch('t-1', payrollBatch, {
    unitId: 'u-1',
    competence: '2026-12',
    payrollType: 'mensal',
    syncCollaboratorSalariesAndDocs: true,
    client: mock.client
  });
  assert.equal(savedPayroll.competency.status, 'reconciled');
  assert.equal(savedPayroll.entries.length, 1);
  assert.equal(savedPayroll.syncedCollaboratorsCount, 1);

  // Verify Carla's users_profiles and linked slot were automatically enriched!
  assert.equal(mock.store.users_profiles[0].base_salary, 2250);
  assert.equal(mock.store.users_profiles[0].cpf, '52998224725');
  assert.equal(mock.store.users_profiles[0].accounting_code, '0042');
  assert.equal(mock.store.users_profiles[0].cbo, '5211-10');
  assert.equal(mock.store.hr_workforce_slots[0].base_salary, 2250);

  assert.equal((await fetchPayrollCompetencies('t-1', { client: mock.client })).length, 1);
  assert.equal(
    (await fetchPayrollEntries('t-1', savedPayroll.competency.id, { client: mock.client })).length,
    1
  );
  await deletePayrollCompetency('t-1', savedPayroll.competency.id, { client: mock.client });
  assert.equal((await fetchPayrollCompetencies('t-1', { client: mock.client })).length, 0);

  // 4. TRCT Termination Simulation CRUD
  const trctBreakdown = simulateTerminationTrct({
    collaboratorName: 'Carla Mendes',
    modality: 'sem_justa_causa',
    noticeType: 'indenizado',
    hireDate: '2024-06-01',
    terminationDate: '2026-12-15',
    baseSalary: 2250,
    fgtsBalance: 4500
  });
  const savedSim = await saveTerminationSimulation(
    't-1',
    {
      profileId: 'p-1',
      collaboratorName: 'Carla Mendes',
      modality: 'sem_justa_causa',
      noticeType: 'indenizado',
      hireDate: '2024-06-01',
      terminationDate: '2026-12-15',
      baseSalary: 2250,
      fgtsBalance: 4500,
      breakdown: trctBreakdown
    },
    { client: mock.client }
  );
  assert.ok(savedSim.netEmployeeTotal > 0);
  assert.ok(savedSim.fgtsFineTotal > 0);
  assert.equal((await fetchTerminationSimulations('t-1', { client: mock.client })).length, 1);
  await deleteTerminationSimulation('t-1', savedSim.id, { client: mock.client });
  assert.equal((await fetchTerminationSimulations('t-1', { client: mock.client })).length, 0);

  // 5. Timeclock Config & Attendance Events CRUD
  const defaultTc = await fetchTimeclockConfig('t-1', 'u-1', { client: mock.client });
  assert.equal(defaultTc.provider, 'totem_pin');
  assert.equal(defaultTc.toleranceDailyMinutes, 10);

  const updatedTc = await upsertTimeclockConfig(
    't-1',
    'u-1',
    {
      provider: 'control_id',
      overtimeBankEnabled: true,
      apiBaseUrl: 'https://rep.loja.com/api'
    },
    { client: mock.client }
  );
  assert.equal(updatedTc.provider, 'control_id');
  assert.equal(updatedTc.overtimeBankEnabled, true);

  const attEvt = await upsertAttendanceEvent(
    't-1',
    {
      profileId: 'p-1',
      unitId: 'u-1',
      workDate: '2026-12-20',
      eventType: 'absence_medical',
      justification: 'Atestado odontológico CID K02'
    },
    { client: mock.client }
  );
  assert.equal(attEvt.eventType, 'absence_medical');
  assert.equal(
    (await fetchAttendanceEvents('t-1', { profileId: 'p-1' }, { client: mock.client })).length,
    1
  );
  await deleteAttendanceEvent('t-1', attEvt.id, { client: mock.client });
  assert.equal((await fetchAttendanceEvents('t-1', {}, { client: mock.client })).length, 0);
});
