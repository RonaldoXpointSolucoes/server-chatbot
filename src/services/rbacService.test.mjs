import test from 'node:test';
import assert from 'node:assert/strict';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

import {
  SYSTEM_RBAC_PROFILE_UUIDS,
  persistActiveRbacSession,
  readActiveRbacSession,
  clearActiveRbacSession,
  refreshCurrentUserRbacContext,
  fetchTenantRbacProfiles,
  createTenantCustomProfile,
  updateTenantCustomProfile,
  deleteTenantCustomProfile,
  fetchTenantRbacUsers,
  createTenantRbacUser,
  updateTenantRbacUser,
  setTenantUserActiveStatus,
  deleteTenantRbacUser,
  linkGoogleToTenantUser,
  unlinkGoogleFromTenantUser,
  authenticateWithVerifiedGoogle,
  logSecurityAuditEvent,
  fetchTenantSecurityAuditLogs,
  sendUserRouteHeartbeat,
  redactSecuritySnapshotJs,
  resetHeartbeatThrottleForTests
} from './rbacService.ts';

dotenv.config();

const XPOINT_TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
const BURGUER_PLUS_TENANT_ID = '9057ca36-0b29-4fe5-89fb-be5e13387030';

const SERVICE_ROLE_KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.VITE_SUPABASE_SERVICE_ROLE_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inl6YnhzeGFiem5jZHp1eHZscHB0Iiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3NTIyMDcwMywiZXhwIjoyMDkwNzk2NzAzfQ.rU4sjTTwrIu1YrF-bkHKN9vvfBUGr2cIWppepT1uY0k';

// ============================================================================
// In-Memory Supabase Mock (Zero Live DB Mutations During Write Lifecycle Tests)
// ============================================================================

function createInMemoryRbacSupabaseMock(initialTables = {}) {
  const store = {
    companies: [],
    rbac_profiles: [],
    tenant_users: [],
    users_profiles: [],
    tenant_security_audit_logs: [],
    operation_logs: [],
    ...Object.fromEntries(
      Object.entries(initialTables).map(([k, rows]) => [
        k,
        rows.map((r) => structuredClone(r))
      ])
    )
  };

  let seq = 1;

  function buildQuery(tableName) {
    let op = 'select';
    let payload = null;
    let expectSingle = false;
    let maybeSingleMode = false;
    const filters = [];
    let orderCol = null;
    let orderAsc = true;
    let rowLimit = null;

    const execute = () => {
      const table = store[tableName] || (store[tableName] = []);
      const matches = (row) => filters.every((fn) => fn(row));
      let resultRows = [];

      if (op === 'select') {
        resultRows = table.filter(matches).map((r) => structuredClone(r));
        if (orderCol) {
          resultRows.sort((a, b) => {
            const va = a[orderCol];
            const vb = b[orderCol];
            if (va === vb) return 0;
            if (va == null) return 1;
            if (vb == null) return -1;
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
            id: item.id || `00000000-0000-4000-b000-${String(seq++).padStart(12, '0')}`,
            created_at: item.created_at || new Date().toISOString(),
            ...structuredClone(item)
          };
          table.push(cloned);
          resultRows.push(structuredClone(cloned));
        }
      } else if (op === 'update') {
        for (let i = 0; i < table.length; i += 1) {
          if (matches(table[i])) {
            table[i] = { ...table[i], ...structuredClone(payload) };
            resultRows.push(structuredClone(table[i]));
          }
        }
      } else if (op === 'delete') {
        const kept = [];
        for (const row of table) {
          if (matches(row)) {
            resultRows.push(structuredClone(row));
          } else {
            kept.push(row);
          }
        }
        store[tableName] = kept;
      }

      if (expectSingle) {
        if (resultRows.length === 0) {
          return { data: null, error: { code: 'PGRST116', message: '0 rows' } };
        }
        return { data: resultRows[0], error: null };
      }
      if (maybeSingleMode) {
        return { data: resultRows[0] ?? null, error: null };
      }
      return { data: resultRows, error: null };
    };

    const builder = {
      select() {
        return builder;
      },
      insert(val) {
        op = 'insert';
        payload = val;
        return builder;
      },
      update(val) {
        op = 'update';
        payload = val;
        return builder;
      },
      delete() {
        op = 'delete';
        return builder;
      },
      eq(col, val) {
        filters.push((r) => r[col] === val);
        return builder;
      },
      ilike(col, val) {
        const needle = String(val || '').toLowerCase();
        filters.push((r) => String(r[col] || '').toLowerCase() === needle);
        return builder;
      },
      gte(col, val) {
        filters.push((r) => String(r[col] || '') >= String(val));
        return builder;
      },
      lte(col, val) {
        filters.push((r) => String(r[col] || '') <= String(val));
        return builder;
      },
      order(col, opts) {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      limit(n) {
        rowLimit = n;
        return builder;
      },
      single() {
        expectSingle = true;
        return builder;
      },
      maybeSingle() {
        maybeSingleMode = true;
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
    from(tableName) {
      return buildQuery(tableName);
    },
    async rpc() {
      return { data: null, error: { message: 'RPC not implemented in mock' } };
    }
  };
}

// ============================================================================
// 1. Live Supabase PostgREST Security & Multi-Tenant Read-Only Verification
// ============================================================================

test('Live PostgREST: anon key is strictly blocked from dumping tenant_users, audit logs, and session RPC', async () => {
  const url = process.env.VITE_SUPABASE_URL;
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY;
  assert.ok(url && anonKey, 'VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must exist in .env');

  const anonClient = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });

  const tuRes = await anonClient.from('tenant_users').select('*');
  assert.equal((tuRes.data || []).length, 0, 'anon MUST receive 0 tenant_users rows');
  assert.ok(tuRes.error, 'anon tenant_users dump MUST fail with permission denied');

  const auditRes = await anonClient.from('tenant_security_audit_logs').select('*');
  assert.equal((auditRes.data || []).length, 0, 'anon MUST receive 0 security audit log rows');
  assert.ok(auditRes.error, 'anon security audit logs query MUST fail with permission denied');

  const rpcRes = await anonClient.rpc('resolve_google_or_user_session', {
    p_verified_email: 'ronaldo.xpointsolucoes@gmail.com'
  });
  assert.ok(
    rpcRes.error || rpcRes.data?.authorized === false,
    'anon MUST NOT be able to spoof p_verified_email on resolve_google_or_user_session'
  );
});

test('Live DB: operation_logs historical secrets are 100% redacted & rbac_profiles seeds + tenant user isolation hold', async () => {
  const url = process.env.VITE_SUPABASE_URL;
  const srvClient = createClient(url, SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });

  // 1. Verify operation_logs contains zero raw passwords/keys on sensitive tables
  const { data: opLogs, error: opErr } = await srvClient
    .from('operation_logs')
    .select('id, table_name, before_state, after_state')
    .in('table_name', ['tenant_users', 'companies', 'face_auth'])
    .limit(500);
  assert.equal(opErr, null);
  for (const row of opLogs || []) {
    for (const snap of [row.before_state, row.after_state]) {
      if (snap && typeof snap === 'object') {
        assert.equal('password' in snap, false, `operation_logs ${row.id} leaked password`);
        assert.equal('evolution_api_key' in snap, false, `operation_logs ${row.id} leaked evolution_api_key`);
        assert.equal('global_api_key' in snap, false, `operation_logs ${row.id} leaked global_api_key`);
      }
    }
  }

  // 2. Verify seeded built-in profiles on Burguer Plus
  const bpProfiles = await fetchTenantRbacProfiles(BURGUER_PLUS_TENANT_ID, { client: srvClient });
  const slugs = bpProfiles.map((p) => p.slug);
  assert.ok(slugs.includes('system_admin'));
  assert.ok(slugs.includes('system_manager'));
  assert.ok(slugs.includes('system_finance_hr'));
  assert.ok(slugs.includes('system_agent'));
  assert.ok(slugs.includes('supervisor_atendimento'));

  // 3. Verify strict multi-tenant user isolation between X-Point Soluções and Burguer Plus
  const [bpUsers, xpUsers] = await Promise.all([
    fetchTenantRbacUsers(BURGUER_PLUS_TENANT_ID, { client: srvClient }),
    fetchTenantRbacUsers(XPOINT_TENANT_ID, { client: srvClient })
  ]);

  assert.ok(bpUsers.length >= 5, 'Burguer Plus should have its 5 backfilled users');
  assert.ok(xpUsers.length >= 1, 'X-Point should have its users');

  const bpIds = new Set(bpUsers.map((u) => u.id));
  for (const u of bpUsers) {
    assert.equal(u.tenantId, BURGUER_PLUS_TENANT_ID);
    assert.equal(u.tenant_id, BURGUER_PLUS_TENANT_ID);
    assert.equal('password' in u, false, 'fetchTenantRbacUsers MUST NEVER expose raw password');
    assert.equal(typeof u.hasPassword, 'boolean');
    assert.ok(u.allowedCompanies.includes(BURGUER_PLUS_TENANT_ID));
  }

  for (const u of xpUsers) {
    assert.equal(u.tenantId, XPOINT_TENANT_ID);
    assert.equal(bpIds.has(u.id), false, 'Zero cross-tenant user leakage between X-Point and Burguer Plus');
    assert.equal('password' in u, false);
  }

  // Verify Julinha is system_admin (not downgraded to agent!) and linked to HR 360º collaborator_profile_id
  const julinha = bpUsers.find((u) => u.email === 'julinha@burguerplus.com.br');
  assert.ok(julinha, 'Julinha exists in Burguer Plus');
  assert.equal(julinha.rbacProfileId, 'system_admin');
  assert.equal(julinha.hasPassword, true);
  assert.ok(julinha.collaboratorProfileId, 'Julinha linked to HR 360º collaborator_profile_id');

  // Verify Karina had her empty allowed_companies backfilled to include Burguer Plus
  const karina = bpUsers.find((u) => u.email === 'karina@burguerplus.com.br');
  assert.ok(karina, 'Karina exists in Burguer Plus');
  assert.ok(karina.allowedCompanies.includes(BURGUER_PLUS_TENANT_ID));
  assert.ok(karina.collaboratorProfileId, 'Karina linked to HR 360º collaborator_profile_id');

  // 4. Verify live RPC blocks unknown Google accounts without falling back to allComps[0] (session_resume = read-only, 0 audit writes)
  const { data: unauthRpc, error: unauthErr } = await srvClient.rpc('resolve_google_or_user_session', {
    p_login_method: 'session_resume',
    p_verified_email: 'random-unauthorized-attacker-999@gmail.com'
  });
  assert.equal(unauthErr, null);
  assert.equal(unauthRpc.authorized, false);
  assert.equal(unauthRpc.code, 'EMAIL_NOT_AUTHORIZED');

  // 5. Verify live refreshCurrentUserRbacContext for Ronaldo (multi-company master) vs Marcela (agent)
  clearActiveRbacSession();
  const ronaldoBpCtx = await refreshCurrentUserRbacContext(BURGUER_PLUS_TENANT_ID, {
    client: srvClient,
    currentUserEmail: 'ronaldo.xpointsolucoes@gmail.com'
  });
  assert.equal(ronaldoBpCtx.isMasterAdmin, true);
  assert.equal(ronaldoBpCtx.isCompanyOwner, true);
  assert.equal(ronaldoBpCtx.permissions.hr.export_sensitive, true);
  assert.equal(ronaldoBpCtx.permissions.cash_bi.view, true);

  const marcelaCtx = await refreshCurrentUserRbacContext(BURGUER_PLUS_TENANT_ID, {
    client: srvClient,
    currentUserEmail: 'marcela@burguerplus.com.br'
  });
  assert.equal(marcelaCtx.isMasterAdmin, false);
  assert.equal(marcelaCtx.isCompanyOwner, false);
  assert.equal(marcelaCtx.profileId, 'system_agent');
  assert.equal(marcelaCtx.permissions.chat.view, true);
  assert.equal(marcelaCtx.permissions.hr.export_sensitive, false);
  assert.equal(marcelaCtx.permissions.cash_bi.view, false);
  clearActiveRbacSession();
});

// ============================================================================
// 2. Active Session Persistence Helpers
// ============================================================================

test('Active RBAC session persistence: persistActiveRbacSession, readActiveRbacSession & clearActiveRbacSession', () => {
  clearActiveRbacSession();
  assert.equal(readActiveRbacSession(), null);

  const saved = persistActiveRbacSession({
    tenantId: BURGUER_PLUS_TENANT_ID,
    tenantUserId: 'a5393d07-6402-4892-a9e5-7f98a1f2650a',
    userEmail: 'financeiro@burguerplus.com.br',
    userName: ' Paula Financeiro ',
    googleEmail: 'paula.fin@gmail.com',
    rbacProfileId: SYSTEM_RBAC_PROFILE_UUIDS.system_finance_hr,
    isMasterAdmin: false,
    isCompanyOwner: false,
    keepLogged: true
  });

  assert.equal(saved.rbacProfileId, 'system_finance_hr');
  assert.equal(saved.permissions.cash_bi.view, true);
  assert.equal(saved.permissions.hr.export_sensitive, true);
  assert.equal(saved.permissions.chat.view, false);

  const loaded = readActiveRbacSession();
  assert.ok(loaded);
  assert.equal(loaded.tenantId, BURGUER_PLUS_TENANT_ID);
  assert.equal(loaded.rbacProfileId, 'system_finance_hr');
  assert.equal(loaded.googleEmail, 'paula.fin@gmail.com');
  assert.equal(loaded.isMasterAdmin, false);
  assert.equal(loaded.permissions.hr.export_sensitive, true);
  assert.equal(loaded.permissions.chat.view, false);

  clearActiveRbacSession();
  assert.equal(readActiveRbacSession(), null);
});

// ============================================================================
// 3. Custom RBAC Profile Lifecycle & Strict Per-Tenant Isolation
// ============================================================================

test('Custom RBAC profile lifecycle: create, isolate per tenant, block system mutations, update, and delete with fallback reassignment', async () => {
  const TENANT_A = '11111111-1111-4111-8111-111111111111';
  const TENANT_B = '22222222-2222-4222-8222-222222222222';

  const mock = createInMemoryRbacSupabaseMock({
    companies: [
      { id: TENANT_A, name: 'Empresa A', email: 'dono@empresaa.com', status: 'active' },
      { id: TENANT_B, name: 'Empresa B', email: 'dono@empresab.com', status: 'active' }
    ]
  });

  const actorA = {
    name: 'Admin Empresa A',
    email: 'dono@empresaa.com',
    role: 'admin',
    profileName: 'Administrador da Empresa'
  };

  // 1. Create custom profile in Tenant A cloned from supervisor_atendimento
  const created = await createTenantCustomProfile(
    TENANT_A,
    {
      name: 'Líder de Turno Noturno',
      description: 'Supervisiona atendimento e escala sem ver salários',
      badgeColor: 'purple',
      baseProfileId: 'supervisor_atendimento',
      permissions: {
        hr: { view: true, create_edit: true, delete_manage: false, export_sensitive: false }
      }
    },
    actorA,
    { client: mock }
  );

  assert.equal(created.isSystem, false);
  assert.equal(created.tenantId, TENANT_A);
  assert.equal(created.badgeColor, 'purple');
  assert.equal(created.permissions.chat.control_ai, true);
  assert.equal(created.permissions.hr.view, true);
  assert.equal(created.permissions.hr.export_sensitive, false);

  // 2. Verify Tenant B CANNOT see, update, or delete Tenant A's custom profile
  const profilesB = await fetchTenantRbacProfiles(TENANT_B, { client: mock });
  assert.equal(
    profilesB.some((p) => p.dbId === created.dbId),
    false,
    'Custom profile of Tenant A MUST NEVER appear in Tenant B'
  );

  await assert.rejects(
    () =>
      updateTenantCustomProfile(
        TENANT_B,
        created.dbId,
        { name: 'Hack Cross-Tenant' },
        actorA,
        { client: mock }
      ),
    /não encontrado/i
  );

  // 3. Verify built-in system profiles are strictly immutable
  await assert.rejects(
    () =>
      updateTenantCustomProfile(
        TENANT_A,
        'system_admin',
        { name: 'Alterar Admin' },
        actorA,
        { client: mock }
      ),
    /imutáveis/i
  );
  await assert.rejects(
    () => deleteTenantCustomProfile(TENANT_A, 'system_agent', 'system_agent', actorA, { client: mock }),
    /não podem ser excluídos/i
  );

  // 4. Assign a user in Tenant A to this custom profile, update profile, then delete profile and verify fallback reassignment
  const userA = await createTenantRbacUser(
    TENANT_A,
    {
      email: 'lider@empresaa.com',
      fullName: 'Carlos Líder',
      password: 'SuperSecretPassword!123',
      rbacProfileId: created.dbId
    },
    actorA,
    { client: mock }
  );
  assert.equal(userA.rbacProfileId, created.dbId);
  assert.equal('password' in userA, false);
  assert.equal(userA.hasPassword, true);

  const profilesAWithCount = await fetchTenantRbacProfiles(TENANT_A, { client: mock });
  const customInList = profilesAWithCount.find((p) => p.dbId === created.dbId);
  assert.equal(customInList?.assignedUsersCount, 1);

  const updatedProf = await updateTenantCustomProfile(
    TENANT_A,
    created.dbId,
    {
      name: 'Líder Sênior Noturno',
      permissions: { vouchers: { view: true, create_edit: true, delete_manage: true, export_sensitive: false } }
    },
    actorA,
    { client: mock }
  );
  assert.equal(updatedProf.name, 'Líder Sênior Noturno');
  assert.equal(updatedProf.permissions.vouchers.delete_manage, true);

  const delRes = await deleteTenantCustomProfile(
    TENANT_A,
    created.dbId,
    'system_agent',
    actorA,
    { client: mock }
  );
  assert.equal(delRes.reassignedUsersCount, 1);
  assert.equal(delRes.fallbackProfileId, 'system_agent');

  const usersAfterDelete = await fetchTenantRbacUsers(TENANT_A, { client: mock });
  assert.equal(usersAfterDelete[0].rbacProfileId, 'system_agent');
});

// ============================================================================
// 4. User Management, Google Link/Login without Escalation & Redacted Audit Logs
// ============================================================================

test('User management, Google OAuth link/unlink/login resolution & redacted security audit + heartbeat', async () => {
  resetHeartbeatThrottleForTests();
  clearActiveRbacSession();

  const TENANT_X = '33333333-3333-4333-8333-333333333333';
  const TENANT_Y = '44444444-4444-4444-8444-444444444444';
  const COLLAB_ID = '55555555-5555-4555-8555-555555555555';

  const mock = createInMemoryRbacSupabaseMock({
    companies: [
      { id: TENANT_X, name: 'X-Point MockFirst (allComps[0])', email: 'master@xpoint.com', status: 'active' },
      { id: TENANT_Y, name: 'Restaurante Y', email: 'dono@restaurantey.com', status: 'active' }
    ],
    users_profiles: [
      { id: COLLAB_ID, tenant_id: TENANT_Y, name: 'Ana Financeiro', email: 'ana@restaurantey.com', is_active: true }
    ]
  });

  const actorY = {
    name: 'Dono Restaurante Y',
    email: 'dono@restaurantey.com',
    role: 'admin',
    profileName: 'Administrador da Empresa'
  };

  // 1. Create Google-only user first (no password) -> auto-links HR collaborator in TENANT_Y
  const ana = await createTenantRbacUser(
    TENANT_Y,
    {
      email: 'ana@restaurantey.com',
      fullName: 'Ana Financeiro',
      googleEmail: 'ana.pessoal@gmail.com',
      rbacProfileId: 'system_finance_hr',
      allowedInstances: ['inst-y-1']
    },
    actorY,
    { client: mock }
  );

  assert.equal(ana.hasPassword, false);
  assert.equal(ana.isGoogleLinked, true);
  assert.equal(ana.googleEmail, 'ana.pessoal@gmail.com');
  assert.equal(ana.collaboratorProfileId, COLLAB_ID);
  assert.deepEqual(ana.authMethods, ['google']);

  // 2. Unlinking Google while user has NO password MUST be rejected to prevent lockout
  await assert.rejects(
    () => unlinkGoogleFromTenantUser(TENANT_Y, ana.id, actorY, { client: mock }),
    /evitando bloqueio total da conta/i
  );

  // 3. Google login resolves strictly to TENANT_Y with system_finance_hr & /conferencia-caixa landing path
  const googleAuthOk = await authenticateWithVerifiedGoogle(
    {
      email: 'ana.pessoal@gmail.com',
      googleSub: 'google-sub-12345',
      fullName: 'Ana Pessoal'
    },
    { client: mock }
  );
  assert.equal(googleAuthOk.authorized, true);
  assert.equal(googleAuthOk.activeTenantId, TENANT_Y);
  assert.equal(googleAuthOk.rbacContext?.profileId, 'system_finance_hr');
  assert.equal(googleAuthOk.permissions?.cash_bi.view, true);
  assert.equal(googleAuthOk.permissions?.chat.view, false);
  assert.equal(googleAuthOk.defaultLandingPath, '/conferencia-caixa');

  // 4. Unauthorized Google email MUST NEVER fall back to allComps[0] (TENANT_X)!
  const googleAuthBlocked = await authenticateWithVerifiedGoogle(
    {
      email: 'invasor.externo@gmail.com',
      googleSub: 'google-sub-999',
      fullName: 'Invasor',
      targetTenantId: TENANT_Y
    },
    { client: mock }
  );
  assert.equal(googleAuthBlocked.authorized, false);
  assert.equal(googleAuthBlocked.code, 'EMAIL_NOT_AUTHORIZED');
  assert.equal(googleAuthBlocked.activeTenantId, null);
  assert.equal(googleAuthBlocked.authorizedCompanies.length, 0);

  // 5. Update user with a new password, then verify empty password update preserves it, and verify zero password leak in logs
  const anaWithPass = await updateTenantRbacUser(
    TENANT_Y,
    ana.id,
    { password: 'NovaSenhaForte#2026', allowedInstances: ['inst-y-1', 'inst-y-2'] },
    actorY,
    { client: mock }
  );
  assert.equal(anaWithPass.hasPassword, true);
  assert.equal('password' in anaWithPass, false);

  const anaKeepPass = await updateTenantRbacUser(
    TENANT_Y,
    ana.id,
    { password: '   ', fullName: 'Ana Paula Financeiro' },
    actorY,
    { client: mock }
  );
  assert.equal(anaKeepPass.hasPassword, true);
  assert.equal(anaKeepPass.fullName, 'Ana Paula Financeiro');

  // Now unlinking Google succeeds because password is present, and re-linking works cleanly
  const anaUnlinked = await unlinkGoogleFromTenantUser(TENANT_Y, ana.id, actorY, { client: mock });
  assert.equal(anaUnlinked.isGoogleLinked, false);
  assert.deepEqual(anaUnlinked.authMethods, ['password']);

  const anaRelinked = await linkGoogleToTenantUser(
    TENANT_Y,
    ana.id,
    { email: 'ana.corporativo@gmail.com', googleSub: 'sub-777' },
    actorY,
    { client: mock }
  );
  assert.equal(anaRelinked.googleEmail, 'ana.corporativo@gmail.com');
  assert.deepEqual(anaRelinked.authMethods, ['password', 'google']);

  // 6. Cross-tenant mutation attempt from TENANT_X on TENANT_Y's user MUST fail
  await assert.rejects(
    () => updateTenantRbacUser(TENANT_X, ana.id, { fullName: 'Cross Tenant Hack' }, actorY, { client: mock }),
    /não encontrado no escopo desta empresa/i
  );

  // 7. Heartbeat throttling + sensitive route milestone logging
  const hb1 = await sendUserRouteHeartbeat(TENANT_Y, '/chat', {
    client: mock,
    currentTenantUserId: ana.id,
    currentUserEmail: 'ana@restaurantey.com',
    currentUserName: 'Ana Paula Financeiro',
    nowMs: 1_000_000
  });
  assert.equal(hb1.sent, true);
  assert.equal(hb1.loggedSensitiveMilestone, false);

  const hb2Throttled = await sendUserRouteHeartbeat(TENANT_Y, '/chat', {
    client: mock,
    currentTenantUserId: ana.id,
    currentUserEmail: 'ana@restaurantey.com',
    nowMs: 1_010_000
  });
  assert.equal(hb2Throttled.sent, false, 'Same route within 30s must be throttled');

  const hb3Sensitive = await sendUserRouteHeartbeat(TENANT_Y, '/rh/folha', {
    client: mock,
    currentTenantUserId: ana.id,
    currentUserEmail: 'ana@restaurantey.com',
    currentUserName: 'Ana Paula Financeiro',
    nowMs: 1_015_000
  });
  assert.equal(hb3Sensitive.sent, true);
  assert.equal(hb3Sensitive.loggedSensitiveMilestone, true);

  const usersLive = await fetchTenantRbacUsers(TENANT_Y, { client: mock });
  assert.equal(usersLive[0].isOnlineNow, true);
  assert.equal(usersLive[0].lastActiveRoute, '/rh/folha');
  assert.equal(usersLive[0].lastActiveActivityPtBr, 'RH • Folha & Contabilidade');

  // 8. Deactivating user blocks Google login and logs login_google_blocked
  await setTenantUserActiveStatus(TENANT_Y, ana.id, false, 'Férias / Afastamento', actorY, {
    client: mock
  });
  const blockedInactive = await authenticateWithVerifiedGoogle(
    { email: 'ana.corporativo@gmail.com', targetTenantId: TENANT_Y },
    { client: mock }
  );
  assert.equal(blockedInactive.authorized, false);
  assert.equal(blockedInactive.code, 'USER_INACTIVE');

  // 9. Delete user & inspect all audit logs + operation_logs for strict tenant scoping and zero secret leakage
  await deleteTenantRbacUser(TENANT_Y, ana.id, 'Encerramento de contrato', actorY, { client: mock });

  const logsY = await fetchTenantSecurityAuditLogs(TENANT_Y, { limit: 50 }, { client: mock });
  const logsX = await fetchTenantSecurityAuditLogs(TENANT_X, { limit: 50 }, { client: mock });
  assert.equal(logsX.length, 0, 'Zero audit logs from TENANT_Y may appear in TENANT_X');
  assert.ok(logsY.length >= 7);

  const actionsLogged = new Set(logsY.map((l) => l.eventAction));
  assert.ok(actionsLogged.has('user_created'));
  assert.ok(actionsLogged.has('login_google'));
  assert.ok(actionsLogged.has('login_google_blocked'));
  assert.ok(actionsLogged.has('user_updated'));
  assert.ok(actionsLogged.has('google_account_unlinked'));
  assert.ok(actionsLogged.has('google_account_linked'));
  assert.ok(actionsLogged.has('sensitive_route_accessed'));
  assert.ok(actionsLogged.has('user_deactivated'));
  assert.ok(actionsLogged.has('user_deleted'));

  const serializedAudit = JSON.stringify(logsY) + JSON.stringify(mock.store.operation_logs);
  assert.equal(
    serializedAudit.includes('NovaSenhaForte#2026'),
    false,
    'Plaintext password MUST NEVER appear in tenant_security_audit_logs or operation_logs'
  );

  // Direct unit check on redactSecuritySnapshotJs
  const redacted = redactSecuritySnapshotJs({
    id: 'u1',
    password: 'MySecretPassword',
    evolution_api_key: 'evo-secret',
    global_api_key: 'global-secret',
    full_name: 'Teste'
  });
  assert.deepEqual(redacted, { id: 'u1', full_name: 'Teste', has_password: true });

  clearActiveRbacSession();
});
