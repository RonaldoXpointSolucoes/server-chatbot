import test from 'node:test';
import assert from 'node:assert/strict';
import dotenv from 'dotenv';

import {
  fetchTenantHrWorkspace,
  importExistingCollaboratorsToSlots,
  inferScheduleDaysFromCompanySettings,
  upsertTenantHrSettings,
  upsertSectorOperatingHours,
  createSectorForUnit,
  upsertWorkforceSlot,
  deleteWorkforceSlot,
  hireCollaboratorIntoVacancy,
  fetchMonthlySchedule,
  saveMonthlySchedule,
  resetMonthlySchedule,
  generateUniqueCollaboratorPin,
  isSyntheticTotemSharedProfile
} from './hrWorkforceService.ts';

import {
  BURGUER_PLUS_TENANT_ID,
  assignOffDayRelief,
  buildWorkforceRoadmapSummary,
  simulate5x2MonthPattern
} from '../utils/hrWorkforceEngine.mjs';

dotenv.config();

// ============================================================================
// Lightweight In-Memory Supabase Mock (Zero Live DB Mutations During Write Tests)
// ============================================================================

function createInMemorySupabaseMock(initialTables = {}) {
  const store = {
    units: [],
    sectors: [],
    cargos: [],
    users_profiles: [],
    tenant_users: [],
    user_unit_permissions: [],
    user_sector_permissions: [],
    checklists: [],
    checklist_items: [],
    hr_tenant_settings: [],
    hr_workforce_slots: [],
    hr_monthly_schedules: [],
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

test('Live Supabase PostgREST: fetchTenantHrWorkspace & fetchMonthlySchedule load Burguer Plus 11 slots, 3 sectors, checklists & unlocked draft_empty schedule', async () => {
  const workspace = await fetchTenantHrWorkspace(BURGUER_PLUS_TENANT_ID);

  assert.equal(workspace.tenantId, BURGUER_PLUS_TENANT_ID);
  assert.equal(workspace.activeUnitId, 'e6812fe6-a5a2-4b90-9199-da48ac5533a2');
  assert.equal(workspace.units.length, 1);

  // Verify Dec/2026 EC 141/2026 42h/504m/div-210 + Closed Sunday DSR settings on live Burguer Plus
  assert.equal(workspace.settings.legislationRegime, 'ec141_2026_42h');
  assert.equal(workspace.settings.legalWeeklyHours, 42);
  assert.equal(workspace.settings.legalDailyMinutes, 504);
  assert.equal(workspace.settings.monthlyDivisor, 210);
  assert.deepEqual(workspace.settings.closedWeekdays, ['dom']);
  assert.equal(workspace.settings.fixedDsrWeekday, 'dom');
  assert.equal(workspace.settings.nightShiftRate, 0.2);

  // 3 sectors: BAR, COZINHA, SALÃO
  const sectorNames = workspace.sectors.map((s) => s.name).sort();
  assert.deepEqual(sectorNames, ['BAR', 'COZINHA', 'SALÃO']);

  const cozinha = workspace.sectors.find((s) => s.name === 'COZINHA');
  const salao = workspace.sectors.find((s) => s.name === 'SALÃO');
  const bar = workspace.sectors.find((s) => s.name === 'BAR');
  assert.equal(cozinha?.openTime, '07:00');
  assert.equal(cozinha?.closeTime, '23:00');
  assert.equal(salao?.openTime, '11:00');
  assert.equal(salao?.closeTime, '23:00');
  assert.equal(bar?.openTime, '11:00');
  assert.equal(bar?.closeTime, '23:00');

  // 11 workforce slots (01..11): 8 hired + 3 urgent open vacancies
  assert.equal(workspace.slots.length, 11);
  assert.deepEqual(
    workspace.slots.map((s) => s.slotCode),
    ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11']
  );

  const hiredSlots = workspace.slots.filter((s) => s.status === 'hired');
  const openVacancies = workspace.slots.filter((s) => s.status === 'open_vacancy');
  assert.equal(hiredSlots.length, 8);
  assert.equal(openVacancies.length, 3);
  assert.ok(openVacancies.every((s) => s.urgency === 'urgent' && s.profileId === null));

  // Verify collaborator PINs & read-only chat login badges from tenant_users
  const julinhaSlot = workspace.slots.find((s) => s.slotCode === '02');
  assert.equal(julinhaSlot?.collaboratorName, 'Julinha');
  assert.equal(julinhaSlot?.collaboratorPin, '12122');
  assert.equal(julinhaSlot?.isLeadership, true);
  assert.equal(julinhaSlot?.metadata?.hasChatLogin, true);
  assert.equal(julinhaSlot?.metadata?.chatRole, 'company_admin');

  const karinaSlot = workspace.slots.find((s) => s.slotCode === '03');
  assert.equal(karinaSlot?.collaboratorName, 'Karina');
  assert.equal(karinaSlot?.collaboratorPin, '30303');
  assert.equal(karinaSlot?.isLeadership, true);

  const gabrielSlot = workspace.slots.find((s) => s.slotCode === '06');
  assert.equal(gabrielSlot?.collaboratorName, 'Gabriel');
  assert.match(String(gabrielSlot?.collaboratorPin || ''), /^[0-9]{5}$/);

  // Verify checklists loaded with real task counts from checklist_items & cargoIds
  assert.ok(workspace.checklists.length >= 6);
  const contagem = workspace.checklists.find((c) => c.title === 'CONTAGEM PRODUTOS');
  assert.ok(contagem && contagem.tasksCount > 0);
  assert.ok(contagem.cargoIds.length >= 2);

  // Seamless compatibility with hrWorkforceEngine roadmap summary
  const roadmap = buildWorkforceRoadmapSummary({
    tenantId: workspace.tenantId,
    slots: workspace.slots,
    sectorOperatingHours: workspace.sectorOperatingHours,
    checklistTemplates: workspace.checklistTemplates
  });
  assert.equal(roadmap.targetHeadcount, 11);
  assert.equal(roadmap.hiredCount, 8);
  assert.equal(roadmap.openVacanciesCount, 3);
  assert.equal(roadmap.urgentVacanciesCount, 3);
  assert.ok(roadmap.checklistCoverage.tasksAssignedToOpenVacanciesCount > 0);

  // Verify monthly schedule defaults to unlocked `draft_empty` with zero pre-locked DB cells
  const schedule = await fetchMonthlySchedule(
    BURGUER_PLUS_TENANT_ID,
    workspace.activeUnitId,
    '2027-01',
    workspace.slots
  );
  assert.equal(schedule.status, 'draft_empty');
  assert.equal(schedule.slotOrder.length, 11);
  const firstDayIso = schedule.days[0].dateISO;
  assert.equal(schedule.cells[workspace.slots[0].id][firstDayIso].state, 'unset');
});

// ============================================================================
// 2. Multi-Tenant Isolation, Synthetic Totem Filtering & Idempotent Onboarding
// ============================================================================

test('Multi-tenant isolation, Equipe Geral filtering, and idempotent importExistingCollaboratorsToSlots', async () => {
  const mock = createInMemorySupabaseMock({
    units: [
      { id: 'u-a', tenant_id: 'tenant-a', name: 'Loja A', is_active: true },
      { id: 'u-b', tenant_id: 'tenant-b', name: 'Loja B', is_active: true }
    ],
    sectors: [
      {
        id: 'sec-a-salao',
        tenant_id: 'tenant-a',
        unit_id: 'u-a',
        name: 'SALÃO',
        open_time: '10:00',
        close_time: '22:00',
        operating_days: ['seg', 'ter', 'qua', 'qui', 'sex', 'sab'],
        min_active_headcount: 2
      },
      { id: 'sec-b', tenant_id: 'tenant-b', unit_id: 'u-b', name: 'ESTOQUE' }
    ],
    cargos: [
      {
        id: 'cg-garcom',
        tenant_id: 'tenant-a',
        sector_id: 'sec-a-salao',
        name: 'Garçom',
        start_time: '10:00',
        end_time: '22:00',
        breaks: [{ id: 'b1', title: 'Almoço', start_time: '14:00', end_time: '15:00' }],
        salary: 2100,
        scale_regime: '5x2',
        is_active: true
      }
    ],
    users_profiles: [
      {
        id: 'prof-ana',
        tenant_id: 'tenant-a',
        name: 'Ana Paula',
        email: 'ana@loja-a.com',
        pin: '51234',
        role: 'operator',
        is_active: true,
        cargo_id: 'cg-garcom'
      },
      {
        id: 'prof-shared',
        tenant_id: 'tenant-a',
        name: 'Equipe Geral (Compartilhado)',
        email: 'totem@loja-a.com',
        pin: '00000',
        role: 'operator',
        is_active: true,
        cargo_id: null
      },
      {
        id: 'prof-other-tenant',
        tenant_id: 'tenant-b',
        name: 'Bruno Outro Tenant',
        email: 'bruno@loja-b.com',
        pin: '61234',
        role: 'operator',
        is_active: true
      }
    ],
    tenant_users: [
      {
        id: 'tu-ana',
        tenant_id: 'tenant-a',
        user_id: 'prof-ana',
        email: 'ana@loja-a.com',
        role: 'agent'
      }
    ]
  });

  assert.equal(isSyntheticTotemSharedProfile({ name: 'Equipe Geral (Compartilhado)' }), true);
  assert.equal(isSyntheticTotemSharedProfile({ name: 'Ana Paula' }), false);

  const wsInitial = await fetchTenantHrWorkspace('tenant-a', 'u-a', { client: mock.client });
  assert.equal(wsInitial.collaborators.length, 1);
  assert.equal(wsInitial.collaborators[0].name, 'Ana Paula');
  assert.equal(wsInitial.collaborators[0].hasChatLogin, true);
  assert.equal(wsInitial.collaborators[0].chatRole, 'agent');

  const pass1 = await importExistingCollaboratorsToSlots('tenant-a', 'u-a', { client: mock.client });
  assert.equal(pass1.importedCount, 1);
  assert.equal(pass1.skippedExistingCount, 0);
  assert.equal(pass1.allSlots.length, 1);
  assert.equal(pass1.allSlots[0].collaboratorName, 'Ana Paula');
  assert.equal(pass1.allSlots[0].baseSalary, 2100);
  assert.equal(pass1.allSlots[0].breakMinutes, 60);

  // Second run must be 100% idempotent
  const pass2 = await importExistingCollaboratorsToSlots('tenant-a', 'u-a', { client: mock.client });
  assert.equal(pass2.importedCount, 0);
  assert.equal(pass2.skippedExistingCount, 1);
  assert.equal(pass2.allSlots.length, 1);

  // Zero writes to tenant_users
  assert.equal(
    mock.writeLog.some((w) => w.table === 'tenant_users'),
    false,
    'Expected ZERO mutations on tenant_users'
  );
});

// ============================================================================
// 3. Slot CRUD, PIN & tenant_users Safety, 1-Click Hiring & Schedule Lifecycle
// ============================================================================

test('Slot CRUD preserves existing PINs & tenant_users, supports 1-click hiring, and manages monthly schedules', async () => {
  const mock = createInMemorySupabaseMock({
    units: [{ id: 'u-1', tenant_id: 't-1', name: 'Matriz', is_active: true }],
    sectors: [
      {
        id: 's-coz',
        tenant_id: 't-1',
        unit_id: 'u-1',
        name: 'COZINHA',
        open_time: '07:00',
        close_time: '23:00',
        operating_days: ['seg', 'ter', 'qua', 'qui', 'sex', 'sab'],
        min_active_headcount: 2
      }
    ],
    cargos: [
      {
        id: 'c-chef',
        tenant_id: 't-1',
        sector_id: 's-coz',
        name: 'Chefe de Cozinha',
        start_time: '07:00',
        end_time: '18:00',
        salary: 3200,
        scale_regime: '5x2',
        is_active: true
      }
    ],
    users_profiles: [
      {
        id: 'p-maria',
        tenant_id: 't-1',
        name: 'Maria',
        email: 'maria@empresa.com',
        pin: '77555',
        role: 'company_admin',
        is_active: true,
        cargo_id: 'c-chef'
      }
    ],
    tenant_users: [
      {
        id: 'tu-maria',
        tenant_id: 't-1',
        user_id: 'p-maria',
        email: 'maria@empresa.com',
        role: 'company_admin',
        allowed_instances: ['inst-1']
      }
    ],
    checklists: [
      {
        id: 'chk-1',
        tenant_id: 't-1',
        sector_id: 's-coz',
        title: 'Abertura Cozinha',
        responsible_ids: ['p-maria'],
        cargo_ids: ['c-chef'],
        is_active: true
      }
    ],
    checklist_items: [
      { id: 'item-1', checklist_id: 'chk-1', title: 'Ligar chapa', is_required: true, sort_order: 1 },
      { id: 'item-2', checklist_id: 'chk-1', title: 'Checar validade', is_required: true, sort_order: 2 }
    ]
  });

  // Settings & Sectors CRUD
  const settings = await upsertTenantHrSettings(
    't-1',
    'u-1',
    { defaultScaleRegime: '5x2', legalWeeklyHours: 44, targetHeadcount: 4 },
    { client: mock.client }
  );
  assert.equal(settings.targetHeadcount, 4);
  assert.equal(settings.legalDailyMinutes, 528);

  const barSector = await createSectorForUnit(
    't-1',
    'u-1',
    { name: 'BAR', openTime: '11:00', closeTime: '23:00', minActiveHeadcount: 1 },
    { client: mock.client }
  );
  assert.equal(barSector.name, 'BAR');

  const updatedBar = await upsertSectorOperatingHours(
    't-1',
    barSector.id,
    { openTime: '12:00', closeTime: '23:30', minActiveHeadcount: 2 },
    { client: mock.client }
  );
  assert.equal(updatedBar.openTime, '12:00');
  assert.equal(updatedBar.closeTime, '23:30');
  assert.equal(updatedBar.minActiveHeadcount, 2);

  // Create hired slot for Maria WITHOUT sending PIN (must NOT wipe '77555' or touch tenant_users)
  const mariaSlot = await upsertWorkforceSlot(
    't-1',
    {
      unitId: 'u-1',
      sectorId: 's-coz',
      cargoId: 'c-chef',
      title: 'Chefe de Cozinha',
      status: 'hired',
      profileId: 'p-maria',
      collaboratorPhone: '11999990000',
      collaboratorPin: '', // empty string must NEVER wipe existing PIN!
      contractualStartTime: '07:00',
      contractualEndTime: '18:00',
      breakMinutes: 60,
      baseSalary: 3500
    },
    { client: mock.client }
  );
  assert.equal(mariaSlot.collaboratorPin, '77555');
  assert.equal(mariaSlot.collaboratorPhone, '11999990000');
  assert.equal(mock.store.users_profiles[0].role, 'company_admin');
  assert.deepEqual(mock.store.tenant_users[0].allowed_instances, ['inst-1']);

  // Create urgent open vacancy slot with linked checklist
  const vacancySlot = await upsertWorkforceSlot(
    't-1',
    {
      unitId: 'u-1',
      sectorId: 's-coz',
      title: 'Chapeiro Noturno',
      status: 'open_vacancy',
      urgency: 'urgent',
      contractualStartTime: '11:00',
      contractualEndTime: '23:00',
      breakMinutes: 60,
      baseSalary: 2200,
      checklistIds: ['chk-1']
    },
    { client: mock.client }
  );
  assert.equal(vacancySlot.status, 'open_vacancy');
  assert.equal(vacancySlot.profileId, null);
  assert.equal(vacancySlot.urgency, 'urgent');
  assert.ok(mock.store.checklists[0].cargo_ids.includes(vacancySlot.cargoId));

  // 1-Click Hiring into Open Vacancy (auto-generates unique 5-digit PIN & binds checklists)
  const generatedPin = await generateUniqueCollaboratorPin({ client: mock.client });
  assert.match(generatedPin, /^[0-9]{5}$/);
  assert.notEqual(generatedPin, '77555');

  const hireRes = await hireCollaboratorIntoVacancy(
    't-1',
    {
      slotId: vacancySlot.id,
      newCollaborator: {
        name: 'Carlos Chapeiro',
        phone: '11988887777'
      },
      baseSalary: 2350
    },
    { client: mock.client }
  );
  assert.equal(hireRes.slot.status, 'hired');
  assert.equal(hireRes.collaborator.name, 'Carlos Chapeiro');
  assert.match(String(hireRes.collaborator.pin), /^[0-9]{5}$/);
  assert.equal(hireRes.slot.baseSalary, 2350);
  assert.ok(hireRes.updatedChecklistIds.includes('chk-1'));
  assert.ok(mock.store.checklists[0].responsible_ids.includes(hireRes.collaborator.id));
  assert.ok(mock.store.checklists[0].responsible_ids.includes('p-maria'));

  // Monthly schedule lifecycle: empty -> simulate + relief -> save -> reload -> reset
  const wsAfterHire = await fetchTenantHrWorkspace('t-1', 'u-1', { client: mock.client });
  const emptySched = await fetchMonthlySchedule('t-1', 'u-1', '2026-12', wsAfterHire.slots, {
    client: mock.client
  });
  assert.equal(emptySched.status, 'draft_empty');

  const simulated = simulate5x2MonthPattern(wsAfterHire.slots, '2026-12', {
    tenantId: 't-1',
    unitId: 'u-1'
  });
  assert.equal(simulated.status, 'simulated');

  const reliefAssigned = assignOffDayRelief(
    simulated,
    '2026-12-07',
    mariaSlot.id,
    hireRes.slot.id,
    { slots: wsAfterHire.slots }
  );
  assert.equal(reliefAssigned.ok, true);
  assert.equal(reliefAssigned.schedule.status, 'draft_editing');

  const savedSched = await saveMonthlySchedule(
    't-1',
    'u-1',
    '2026-12',
    reliefAssigned.schedule,
    { client: mock.client, updatedBy: 'p-maria' }
  );
  assert.equal(savedSched.status, 'draft_editing');

  const reloadedSched = await fetchMonthlySchedule('t-1', 'u-1', '2026-12', wsAfterHire.slots, {
    client: mock.client
  });
  assert.equal(reloadedSched.status, 'draft_editing');
  assert.equal(
    reloadedSched.cells[mariaSlot.id]['2026-12-07'].coveredBySlotId,
    hireRes.slot.id
  );
  assert.ok(
    reloadedSched.cells[hireRes.slot.id]['2026-12-07'].coversForSlotIds.includes(mariaSlot.id)
  );

  const resetSched = await resetMonthlySchedule('t-1', 'u-1', '2026-12', wsAfterHire.slots, {
    client: mock.client
  });
  assert.equal(resetSched.status, 'draft_empty');
  assert.equal(resetSched.cells[mariaSlot.id]['2026-12-07'].state, 'unset');

  // deleteWorkforceSlot removes ONLY the slot row, keeping users_profiles intact
  const profilesBeforeDelete = mock.store.users_profiles.length;
  const delRes = await deleteWorkforceSlot('t-1', hireRes.slot.id, { client: mock.client });
  assert.equal(delRes.deleted, true);
  assert.equal(mock.store.users_profiles.length, profilesBeforeDelete);
  assert.equal(
    mock.writeLog.some((w) => w.table === 'tenant_users'),
    false,
    'Expected ZERO mutations on tenant_users across entire lifecycle'
  );
});

// ============================================================================
// 4. Smart Multi-Tenant Pre-Fill from companies.settings & Full 2026 HR Settings Persistence
// ============================================================================

test('Smart Multi-Tenant Pre-Fill auto-detects closed weekdays from companies.settings.horarios_estrutura & persists all 2026 HR settings', async () => {
  const inferred = inferScheduleDaysFromCompanySettings({
    horarios_estrutura: [
      { dia: 'Segunda-feira', aberto: true },
      { dia: 'Terça-feira', aberto: true },
      { dia: 'Quarta-feira', aberto: true },
      { dia: 'Quinta-feira', aberto: true },
      { dia: 'Sexta-feira', aberto: true },
      { dia: 'Sábado', aberto: true },
      { dia: 'Domingo', aberto: false }
    ]
  });
  assert.equal(inferred.hasScheduleInfo, true);
  assert.deepEqual(inferred.closedWeekdays, ['dom']);
  assert.equal(inferred.fixedDsrWeekday, 'dom');
  assert.deepEqual(inferred.operatingDays, ['seg', 'ter', 'qua', 'qui', 'sex', 'sab']);

  const mock = createInMemorySupabaseMock({
    companies: [
      {
        id: 'tenant-new-bistro',
        name: 'Bistrô Domingo Fechado',
        settings: {
          horarios_estrutura: [
            { dia: 'Segunda-feira', aberto: false },
            { dia: 'Terça-feira', aberto: true },
            { dia: 'Quarta-feira', aberto: true },
            { dia: 'Quinta-feira', aberto: true },
            { dia: 'Sexta-feira', aberto: true },
            { dia: 'Sábado', aberto: true },
            { dia: 'Domingo', aberto: false }
          ]
        }
      }
    ],
    units: [{ id: 'u-bistro', tenant_id: 'tenant-new-bistro', name: 'Matriz Bistrô', is_active: true }],
    sectors: [
      {
        id: 'sec-bistro-salao',
        tenant_id: 'tenant-new-bistro',
        unit_id: 'u-bistro',
        name: 'SALÃO',
        open_time: '12:00',
        close_time: '23:30',
        operating_days: ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'],
        min_active_headcount: 2
      }
    ],
    cargos: [
      {
        id: 'cg-bistro-1',
        tenant_id: 'tenant-new-bistro',
        sector_id: 'sec-bistro-salao',
        name: 'Garçom',
        scale_regime: '5x2',
        legal_weekly_hours: 44,
        legal_daily_minutes: 528,
        monthly_divisor: 220,
        is_active: true
      }
    ],
    hr_workforce_slots: [
      {
        id: 'slot-bistro-1',
        tenant_id: 'tenant-new-bistro',
        unit_id: 'u-bistro',
        sector_id: 'sec-bistro-salao',
        cargo_id: 'cg-bistro-1',
        slot_number: 1,
        slot_code: '01',
        title: 'Garçom',
        status: 'open_vacancy',
        vacancy_urgency: 'urgent',
        scale_regime: '5x2',
        legal_weekly_hours: 44,
        legal_daily_minutes: 528,
        monthly_divisor: 220,
        contractual_start_time: '12:00',
        contractual_end_time: '23:30',
        break_minutes: 60,
        sort_order: 1
      }
    ]
  });

  // Before onboarding confirmation: auto-detects closed Sunday + Monday from companies.settings!
  const wsBefore = await fetchTenantHrWorkspace('tenant-new-bistro', 'u-bistro', {
    client: mock.client
  });
  assert.equal(wsBefore.settings.onboardingCompleted, false);
  assert.equal(wsBefore.settings.preFilledFromCompanySchedule, true);
  assert.deepEqual(wsBefore.settings.closedWeekdays, ['seg', 'dom']);
  assert.equal(wsBefore.settings.fixedDsrWeekday, 'dom');
  assert.deepEqual(wsBefore.settings.operatingDays, ['ter', 'qua', 'qui', 'sex', 'sab']);
  assert.equal(wsBefore.settings.legalWeeklyHours, 42);
  assert.equal(wsBefore.settings.legalDailyMinutes, 504);
  assert.equal(wsBefore.settings.monthlyDivisor, 210);

  // Confirm onboarding & sync existing 5x2 slots/cargos + sectors
  const confirmed = await upsertTenantHrSettings(
    'tenant-new-bistro',
    'u-bistro',
    {
      onboardingCompleted: true,
      legislationRegime: 'ec141_2026_42h',
      legislationRegimeYear: 2026,
      closedWeekdays: ['dom'],
      fixedDsrWeekday: 'dom',
      nightShiftRate: 0.25,
      nightShiftStart: '22:00',
      nightShiftEnd: '05:00',
      applyReducedNightHour: true,
      allowCct30MinBreak: false,
      taxRegime: 'simples_nacional',
      cctUnionName: 'Sinthoresp SP',
      cctBaseMonth: 10,
      accountingOfficeName: 'Contábil Plus',
      accountingOfficeEmail: 'dp@contabilplus.com.br',
      accountingOfficePhone: '11999991111',
      syncExistingSlotsAndCargos: true,
      syncSectorOperatingDays: true
    },
    { client: mock.client }
  );

  assert.equal(confirmed.onboardingCompleted, true);
  assert.equal(confirmed.legislationRegime, 'ec141_2026_42h');
  assert.equal(confirmed.legalWeeklyHours, 42);
  assert.equal(confirmed.legalDailyMinutes, 504);
  assert.equal(confirmed.monthlyDivisor, 210);
  assert.deepEqual(confirmed.closedWeekdays, ['dom']);
  assert.deepEqual(confirmed.operatingDays, ['seg', 'ter', 'qua', 'qui', 'sex', 'sab']);
  assert.equal(confirmed.fixedDsrWeekday, 'dom');
  assert.equal(confirmed.nightShiftRate, 0.25);
  assert.equal(confirmed.cctUnionName, 'Sinthoresp SP');
  assert.equal(confirmed.cctBaseMonth, 10);
  assert.equal(confirmed.accountingOfficeName, 'Contábil Plus');

  const wsAfter = await fetchTenantHrWorkspace('tenant-new-bistro', 'u-bistro', {
    client: mock.client
  });
  assert.equal(wsAfter.slots[0].weeklyLegalHours, 42);
  assert.equal(wsAfter.slots[0].legalDailyMinutes, 504);
  assert.equal(wsAfter.slots[0].monthlyDivisor, 210);
  assert.equal(wsAfter.cargos[0].legalWeeklyHours, 42);
  assert.deepEqual(wsAfter.sectors[0].operatingDays, ['seg', 'ter', 'qua', 'qui', 'sex', 'sab']);
});
