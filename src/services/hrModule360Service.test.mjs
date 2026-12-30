import test from 'node:test';
import assert from 'node:assert/strict';
import dotenv from 'dotenv';

import {
  fetchHrModule360Overview,
  upsertCollaborator360,
  createCargoQuick,
  terminateCollaborator360,
  reactivateCollaborator360,
  deleteCollaborator360,
  fetchHrAuditLogs,
  fetchCollaboratorHistoricalDossier,
  resolveCurrentHrActor,
  computeCollaboratorFieldDiffs,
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
    hr_audit_logs: [],
    operation_logs: [],
    alerts: [],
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
  assert.ok(israel.archivedAt, 'Expected backfilled archivedAt on terminated Israel');
  assert.equal(
    overview.readiness.collaboratorGaps.some((g) => g.profileId === israel.id),
    false,
    'Terminated collaborator Israel must NEVER pollute active readiness gaps'
  );

  // Verify overview checklists & workforceSlots arrays + live hr_audit_logs PostgREST readability
  assert.ok(Array.isArray(overview.checklists) && overview.checklists.length >= 1);
  assert.ok(Array.isArray(overview.workforceSlots) && overview.workforceSlots.length >= 11);
  assert.ok(Array.isArray(julinha.assignedChecklistIds) && julinha.assignedChecklistIds.length >= 1);
  assert.equal(julinha.workforceSlotStatus, 'hired');
  assert.equal(julinha.slotScaleRegime, '5x2');

  const liveAuditLogs = await fetchHrAuditLogs(BURGUER_PLUS_TENANT_ID, { limit: 5 });
  assert.ok(Array.isArray(liveAuditLogs));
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

// ============================================================================
// 4. Full 360º Editing, Field Diffs, Actor Resolution, Termination, Reactivation,
//    Safe Permanent Deletion & Historical Dossier Preservation
// ============================================================================

test('Full 360º edit + pt-BR field diffs, terminateCollaborator360, reactivateCollaborator360 & deleteCollaborator360 permanent audit retention', async () => {
  const mock = createInMemorySupabaseMock({
    units: [
      { id: 'u-matriz', tenant_id: 't-audit', name: 'Unidade Matriz', is_active: true },
      { id: 'u-filial', tenant_id: 't-audit', name: 'Unidade Filial', is_active: true }
    ],
    sectors: [
      { id: 'sec-salao', tenant_id: 't-audit', unit_id: 'u-matriz', name: 'SALÃO' },
      { id: 'sec-bar', tenant_id: 't-audit', unit_id: 'u-matriz', name: 'BAR' }
    ],
    cargos: [
      { id: 'cg-garcom', tenant_id: 't-audit', sector_id: 'sec-salao', name: 'Garçom', salary: 1900, is_active: true }
    ],
    checklists: [
      {
        id: 'chk-abertura',
        tenant_id: 't-audit',
        sector_id: 'sec-salao',
        title: 'Abertura Salão',
        is_active: true,
        responsible_ids: ['p-lucas'],
        cargo_ids: []
      },
      {
        id: 'chk-fechamento',
        tenant_id: 't-audit',
        sector_id: 'sec-bar',
        title: 'Fechamento Bar',
        is_active: true,
        responsible_ids: [],
        cargo_ids: []
      }
    ],
    users_profiles: [
      {
        id: 'p-lucas',
        tenant_id: 't-audit',
        name: 'Lucas Oliveira',
        email: 'lucas@empresa.com',
        phone: '11999990001',
        pin: '54321',
        role: 'operator',
        is_active: true,
        lifecycle_status: 'active',
        contract_type: 'clt',
        cargo_id: 'cg-garcom',
        base_salary: 1900,
        hire_date: '2025-02-01',
        cpf: '11122233344',
        rehire_eligible: true
      },
      {
        id: 'p-duplicado',
        tenant_id: 't-audit',
        name: 'Cadastro Duplicado Teste',
        email: 'dup@empresa.com',
        pin: '65432',
        role: 'operator',
        is_active: true,
        lifecycle_status: 'onboarding',
        contract_type: 'experiencia',
        cargo_id: 'cg-garcom',
        base_salary: 1850
      }
    ],
    tenant_users: [
      {
        id: 'tu-admin',
        tenant_id: 't-audit',
        user_id: 'p-duplicado',
        email: 'dup@empresa.com',
        full_name: 'Admin Login Intacto',
        role: 'company_admin',
        allowed_instances: ['inst-main']
      }
    ],
    user_unit_permissions: [
      { user_id: 'p-lucas', unit_id: 'u-matriz' },
      { user_id: 'p-duplicado', unit_id: 'u-matriz' }
    ],
    user_sector_permissions: [
      { user_id: 'p-lucas', sector_id: 'sec-salao' },
      { user_id: 'p-duplicado', sector_id: 'sec-salao' }
    ],
    hr_workforce_slots: [
      {
        id: 'slot-lucas',
        tenant_id: 't-audit',
        unit_id: 'u-matriz',
        sector_id: 'sec-salao',
        cargo_id: 'cg-garcom',
        profile_id: 'p-lucas',
        slot_number: 1,
        slot_code: '01',
        title: 'Garçom',
        status: 'hired',
        scale_regime: '5x2',
        contractual_start_time: '11:00',
        contractual_end_time: '23:00',
        break_minutes: 60,
        base_salary: 1900,
        checklist_ids: ['chk-abertura'],
        sort_order: 1
      },
      {
        id: 'slot-dup',
        tenant_id: 't-audit',
        unit_id: 'u-matriz',
        sector_id: 'sec-salao',
        cargo_id: 'cg-garcom',
        profile_id: 'p-duplicado',
        slot_number: 2,
        slot_code: '02',
        title: 'Garçom Apoio',
        status: 'hired',
        scale_regime: '5x2',
        contractual_start_time: '12:00',
        contractual_end_time: '22:00',
        break_minutes: 60,
        base_salary: 1850,
        checklist_ids: [],
        sort_order: 2
      }
    ],
    hr_payroll_entries: [
      {
        id: 'pe-lucas-1',
        tenant_id: 't-audit',
        competency_id: 'comp-1',
        profile_id: 'p-lucas',
        competence: '2026-11',
        collaborator_name: 'Lucas Oliveira',
        base_salary_cents: 190000,
        net_cents: 175000,
        payment_status: 'paid'
      },
      {
        id: 'pe-dup-1',
        tenant_id: 't-audit',
        competency_id: 'comp-1',
        profile_id: 'p-duplicado',
        competence: '2026-11',
        collaborator_name: 'Cadastro Duplicado Teste',
        base_salary_cents: 185000,
        net_cents: 170000,
        payment_status: 'paid'
      }
    ],
    hr_vacations: [
      {
        id: 'vac-lucas-1',
        tenant_id: 't-audit',
        profile_id: 'p-lucas',
        acquisitive_start: '2025-02-01',
        acquisitive_end: '2026-01-31',
        concessive_start: '2026-02-01',
        concessive_end: '2027-01-31',
        status: 'available',
        entitled_days: 30,
        enjoyed_days: 30
      }
    ],
    hr_attendance_events: [
      {
        id: 'att-lucas-1',
        tenant_id: 't-audit',
        profile_id: 'p-lucas',
        work_date: '2026-12-10',
        event_type: 'clock_in',
        source: 'totem_pin',
        status: 'valid'
      }
    ]
  });

  // Verify resolveCurrentHrActor from simulated localStorage when explicit actor is omitted
  const prevLocalStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem(k) {
      if (k === 'client_user') {
        return JSON.stringify({
          id: 'actor-99',
          full_name: 'Ronaldo Clemente',
          email: 'ronaldo.xpointsolucoes@gmail.com',
          role: 'company_admin'
        });
      }
      return null;
    }
  };

  try {
    const resolvedActor = await resolveCurrentHrActor(null, { client: mock.client });
    assert.equal(resolvedActor.name, 'Ronaldo Clemente');
    assert.equal(resolvedActor.email, 'ronaldo.xpointsolucoes@gmail.com');
    assert.equal(resolvedActor.userId, 'actor-99');

    // 1. Inline Quick Cargo Creation + Full 360º Edit (role, salary, bank, address, checklists, create_slot, new PIN)
    const sommelierCargo = await createCargoQuick(
      't-audit',
      { name: 'Sommelier & Maitre', sectorId: 'sec-bar', salary: 3200 },
      { client: mock.client }
    );
    assert.equal(sommelierCargo.name, 'Sommelier & Maitre');
    assert.equal(sommelierCargo.sectorId, 'sec-bar');

    const editedLucas = await upsertCollaborator360(
      't-audit',
      {
        id: 'p-lucas',
        name: 'Lucas Oliveira Santos',
        role: 'manager',
        cargoId: sommelierCargo.id,
        sectorId: 'sec-bar',
        unitIds: ['u-matriz', 'u-filial'],
        sectorIds: ['sec-salao', 'sec-bar'],
        baseSalary: 3450,
        vrDaily: 32,
        vaMonthly: 420,
        pixKeyType: 'email',
        pixKey: 'lucas.pix@empresa.com',
        bankInfo: { bankCode: '341', bankName: 'Itaú', branch: '0001', account: '99887', accountDigit: '5', accountType: 'corrente' },
        addressInfo: { zipCode: '06754-000', street: 'Av. Brasil', number: '500', city: 'Taboão da Serra', state: 'SP' },
        emergencyContact: { name: 'Ana Oliveira', relationship: 'Esposa', phone: '11988887777' }
      },
      {
        client: mock.client,
        generateNewPin: true,
        syncAssignedChecklistIds: ['chk-fechamento'],
        slotAction: {
          mode: 'create_slot',
          slotTitle: 'Sommelier Líder',
          sectorId: 'sec-bar',
          cargoId: sommelierCargo.id,
          contractualStartTime: '14:00',
          contractualEndTime: '22:24',
          breakMinutes: 60,
          scaleRegime: '5x2'
        }
      }
    );

    assert.equal(editedLucas.name, 'Lucas Oliveira Santos');
    assert.equal(editedLucas.role, 'manager');
    assert.equal(editedLucas.baseSalary, 3450);
    assert.NotEqual?.(editedLucas.pin, '54321');
    assert.notEqual(editedLucas.pin, '54321');
    assert.match(String(editedLucas.pin), /^[0-9]{5}$/);
    assert.deepEqual(editedLucas.assignedChecklistIds, ['chk-fechamento']);
    assert.deepEqual(editedLucas.unitIds.sort(), ['u-filial', 'u-matriz']);
    assert.deepEqual(editedLucas.sectorIds.sort(), ['sec-bar', 'sec-salao']);
    assert.equal(editedLucas.slotCode, '03');
    assert.equal(editedLucas.slotStartTime, '14:00');
    assert.equal(editedLucas.slotEndTime, '22:24');

    // Old slot-lucas must have been released to open_vacancy
    const oldSlot = mock.store.hr_workforce_slots.find((s) => s.id === 'slot-lucas');
    assert.equal(oldSlot.status, 'open_vacancy');
    assert.equal(oldSlot.profile_id, null);

    // Check field-by-field pt-BR diffs & actor recorded in hr_audit_logs + operation_logs
    const editLogs = await fetchHrAuditLogs(
      't-audit',
      { targetCollaboratorId: 'p-lucas', action: 'update' },
      { client: mock.client }
    );
    assert.equal(editLogs.length, 1);
    assert.equal(editLogs[0].actorName, 'Ronaldo Clemente');
    assert.equal(editLogs[0].actorEmail, 'ronaldo.xpointsolucoes@gmail.com');
    const changedFieldNames = editLogs[0].changedFields.map((f) => f.field);
    assert.ok(changedFieldNames.includes('name'));
    assert.ok(changedFieldNames.includes('baseSalary'));
    assert.ok(changedFieldNames.includes('role'));
    assert.ok(changedFieldNames.includes('pin'));
    assert.ok(changedFieldNames.includes('pixKey'));
    assert.ok(changedFieldNames.includes('bankInfo.bankName'));
    assert.ok(changedFieldNames.includes('addressInfo.city'));
    assert.ok(changedFieldNames.includes('assignedChecklistIds'));
    assert.ok(changedFieldNames.includes('workforceSlot'));

    // Direct unit check on computeCollaboratorFieldDiffs
    const sampleDiffs = computeCollaboratorFieldDiffs(
      { baseSalary: 1900, pixKey: null },
      { baseSalary: 2500, pixKey: '11999990001' }
    );
    assert.equal(sampleDiffs.length, 2);
    assert.equal(sampleDiffs[0].label, 'Salário Base (R$)');

    // 2. terminateCollaborator360: archives in Desligados, hides from readiness, releases 5x2 slot, removes from active checklists, keeps dossier intact
    const terminatedLucas = await terminateCollaborator360(
      't-audit',
      {
        profileId: 'p-lucas',
        terminationDate: '2026-12-30',
        terminationModality: 'sem_justa_causa',
        terminationReason: 'Reestruturação operacional de fim de ano',
        terminationNotes: 'Aviso indenizado pago no TRCT',
        rehireEligible: true,
        releaseWorkforceSlotAsVacancy: true,
        removeFromActiveChecklists: true,
        clearTotemPin: true
      },
      {
        client: mock.client,
        actor: { userId: 'u-gestora', name: 'Julinha Gestora', email: 'julinha@empresa.com', role: 'company_admin' }
      }
    );

    assert.equal(terminatedLucas.isActive, false);
    assert.equal(terminatedLucas.lifecycleStatus, 'terminated');
    assert.equal(terminatedLucas.terminationDate, '2026-12-30');
    assert.equal(terminatedLucas.terminationModality, 'sem_justa_causa');
    assert.equal(terminatedLucas.terminatedByName, 'Julinha Gestora');
    assert.equal(terminatedLucas.pin, null);
    assert.ok(terminatedLucas.archivedAt);
    assert.equal(terminatedLucas.workforceSlotId, null);
    assert.deepEqual(terminatedLucas.assignedChecklistIds, []);

    const slot03 = mock.store.hr_workforce_slots.find((s) => s.slot_code === '03');
    assert.equal(slot03.status, 'open_vacancy');
    assert.equal(slot03.profile_id, null);

    // Confirm terminated Lucas (even if we strip his CPF) NEVER appears in active readiness gaps
    mock.store.users_profiles.find((p) => p.id === 'p-lucas').cpf = null;
    const overviewAfterTerm = await fetchHrModule360Overview('t-audit', 'u-matriz', { client: mock.client });
    assert.equal(
      overviewAfterTerm.readiness.collaboratorGaps.some((g) => g.profileId === 'p-lucas'),
      false,
      'Terminated collaborator must be completely ignored by evaluateEstablishmentReadiness'
    );

    // Confirm historical dossier remains 100% intact for terminated collaborator
    const lucasDossier = await fetchCollaboratorHistoricalDossier('t-audit', 'p-lucas', {
      client: mock.client
    });
    assert.ok(lucasDossier.collaborator);
    assert.equal(lucasDossier.collaborator.lifecycleStatus, 'terminated');
    assert.equal(lucasDossier.payrollEntries.length, 1);
    assert.equal(lucasDossier.vacations.length, 1);
    assert.equal(lucasDossier.attendanceEvents.length, 1);
    assert.equal(lucasDossier.auditLogs[0].action, 'terminate');
    assert.equal(lucasDossier.auditLogs[0].actorName, 'Julinha Gestora');

    // 3. reactivateCollaborator360: restores to active, links back to slot03, auto-generates PIN & logs 'reactivate'
    const reactivatedLucas = await reactivateCollaborator360(
      't-audit',
      {
        profileId: 'p-lucas',
        lifecycleStatus: 'active',
        hireDate: '2027-01-05',
        targetSlotId: slot03.id,
        reason: 'Recontratação aprovada pela diretoria'
      },
      { client: mock.client }
    );
    assert.equal(reactivatedLucas.isActive, true);
    assert.equal(reactivatedLucas.lifecycleStatus, 'active');
    assert.equal(reactivatedLucas.archivedAt, null);
    assert.equal(reactivatedLucas.terminationDate, null);
    assert.equal(reactivatedLucas.slotCode, '03');
    assert.match(String(reactivatedLucas.pin), /^[0-9]{5}$/);

    const reactivateLogs = await fetchHrAuditLogs(
      't-audit',
      { targetCollaboratorId: 'p-lucas', action: 'reactivate' },
      { client: mock.client }
    );
    assert.equal(reactivateLogs.length, 1);

    // 4. deleteCollaborator360: enforces mandatory reason, cleans slot & permissions, preserves tenant_users, and retains permanent audit + operation_logs snapshot!
    await assert.rejects(
      () => deleteCollaborator360('t-audit', { profileId: 'p-duplicado', reason: '   ' }, { client: mock.client }),
      /motivo/i
    );

    const delResult = await deleteCollaborator360(
      't-audit',
      {
        profileId: 'p-duplicado',
        reason: 'Cadastro criado em duplicidade durante implantação',
        releaseWorkforceSlotAsVacancy: true
      },
      {
        client: mock.client,
        actor: { userId: 'actor-99', name: 'Ronaldo Clemente', email: 'ronaldo.xpointsolucoes@gmail.com', role: 'super_admin' }
      }
    );

    assert.equal(delResult.ok, true);
    assert.equal(delResult.deletedProfileId, 'p-duplicado');
    assert.equal(mock.store.users_profiles.some((p) => p.id === 'p-duplicado'), false);
    // tenant_users admin login MUST NEVER be deleted!
    assert.equal(mock.store.tenant_users.some((tu) => tu.id === 'tu-admin'), true);
    // Occupied slot-dup released to open_vacancy
    const releasedDupSlot = mock.store.hr_workforce_slots.find((s) => s.id === 'slot-dup');
    assert.equal(releasedDupSlot.profile_id, null);
    assert.equal(releasedDupSlot.status, 'open_vacancy');

    // Confirm hr_audit_logs retains actor, reason, target_collaborator_id, and before_snapshot AFTER deletion!
    const deleteAuditLogs = await fetchHrAuditLogs(
      't-audit',
      { targetCollaboratorId: 'p-duplicado', action: 'delete' },
      { client: mock.client }
    );
    assert.equal(deleteAuditLogs.length, 1);
    assert.equal(deleteAuditLogs[0].targetCollaboratorId, 'p-duplicado');
    assert.equal(deleteAuditLogs[0].targetCollaboratorName, 'Cadastro Duplicado Teste');
    assert.equal(deleteAuditLogs[0].actorName, 'Ronaldo Clemente');
    assert.equal(deleteAuditLogs[0].reason, 'Cadastro criado em duplicidade durante implantação');
    assert.ok(deleteAuditLogs[0].beforeSnapshot);
    assert.equal(deleteAuditLogs[0].beforeSnapshot.name, 'Cadastro Duplicado Teste');
    assert.equal(deleteAuditLogs[0].beforeSnapshot.historicalCounts.payrollEntries, 1);

    // Confirm operation_logs mirror ALSO retains actor, reason, and before_snapshot AFTER deletion!
    const opDeleteLog = mock.store.operation_logs.find(
      (l) => l.action === 'DELETE' && l.record_id === 'p-duplicado'
    );
    assert.ok(opDeleteLog, 'Expected DELETE mirror row in operation_logs');
    assert.equal(opDeleteLog.table_name, 'users_profiles');
    assert.equal(opDeleteLog.user_name, 'Ronaldo Clemente');
    assert.equal(opDeleteLog.before_state.name, 'Cadastro Duplicado Teste');
    assert.equal(opDeleteLog.after_state.reason, 'Cadastro criado em duplicidade durante implantação');
    assert.ok(opDeleteLog.after_state.before_snapshot);

    // Confirm fetchCollaboratorHistoricalDossier reconstructs deleted collaborator dossier from hr_audit_logs!
    const deletedDossier = await fetchCollaboratorHistoricalDossier('t-audit', 'p-duplicado', {
      client: mock.client
    });
    assert.equal(deletedDossier.collaborator, null);
    assert.ok(deletedDossier.deletedSnapshot);
    assert.equal(deletedDossier.deletedSnapshot.name, 'Cadastro Duplicado Teste');
    assert.equal(deletedDossier.payrollEntries.length, 1);
    assert.equal(deletedDossier.auditLogs.length, 1);
  } finally {
    globalThis.localStorage = prevLocalStorage;
  }
});
