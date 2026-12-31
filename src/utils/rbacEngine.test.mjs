import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALL_BUILT_IN_RBAC_PROFILES,
  DEFAULT_AGENT_PERMISSIONS,
  FULL_ADMIN_PERMISSIONS,
  RBAC_MODULES_BY_KEY,
  RBAC_MODULES_CATALOG,
  RBAC_MODULE_KEYS,
  RBAC_PRESET_TEMPLATES,
  SUPERVISOR_ATENDIMENTO_TEMPLATE,
  SYSTEM_RBAC_PROFILES,
  SYSTEM_RBAC_PROFILES_BY_ID,
  SYSTEM_RBAC_PROFILE_UUIDS,
  canAccessPath,
  cloneProfilePermissions,
  computeTenantUserAuditDiff,
  createCustomRbacProfile,
  describeRouteActivityPtBr,
  extractUserRbacBinding,
  filterTenantScopedUsers,
  getRequiredModuleForPath,
  hasModulePermission,
  isMasterPlatformAdmin,
  isMasterSuperAdmin,
  mapLegacyRoleToSystemProfileId,
  normalizePermissionsMatrix,
  normalizeRoutePathname,
  resolveDefaultLandingPath,
  resolveEffectivePermissions,
  resolveEffectiveRbacContext,
  resolveRbacProfileById,
  resolveUserEffectivePermissions,
  sanitizeTenantCustomProfiles,
  setModuleCapability,
  toggleAllModuleCapabilities
} from './rbacEngine.mjs';

test('RBAC catalog defines all 11 SaaS modules and granular capabilities', () => {
  assert.equal(RBAC_MODULE_KEYS.length, 11);
  assert.equal(RBAC_MODULES_CATALOG.length, 11);

  const expectedModules = [
    'chat',
    'contacts',
    'crm',
    'checklists',
    'hr',
    'cash_bi',
    'vouchers',
    'automation_ai',
    'instances',
    'users_rbac',
    'audit_logs'
  ];
  assert.deepEqual([...RBAC_MODULE_KEYS], expectedModules);

  const chatCaps = RBAC_MODULES_BY_KEY.chat.capabilities.map((c) => c.key);
  assert.deepEqual(chatCaps, [
    'view',
    'create_edit',
    'delete_manage',
    'view_all_conversations',
    'control_ai'
  ]);

  const hrSensitiveCap = RBAC_MODULES_BY_KEY.hr.capabilities.find(
    (c) => c.key === 'export_sensitive'
  );
  assert.ok(hrSensitiveCap);
  assert.equal(hrSensitiveCap.isSensitive, true);
  assert.match(hrSensitiveCap.label, /Salários.*Folha.*TRCT/i);
});

test('SYSTEM_RBAC_PROFILES provides the 4 built-in system profiles + 5th supervisor_atendimento preset', () => {
  assert.equal(SYSTEM_RBAC_PROFILES.length, 4);
  for (const profile of SYSTEM_RBAC_PROFILES) {
    assert.equal(profile.isSystem, true);
  }

  const ids = SYSTEM_RBAC_PROFILES.map((p) => p.id);
  assert.deepEqual(ids, [
    'system_admin',
    'system_manager',
    'system_finance_hr',
    'system_agent'
  ]);

  // 1) system_admin: full company access
  const adminPerms = SYSTEM_RBAC_PROFILES_BY_ID.system_admin.permissions;
  for (const modKey of RBAC_MODULE_KEYS) {
    assert.equal(adminPerms[modKey].view, true, `admin should view ${modKey}`);
  }
  assert.equal(adminPerms.hr.export_sensitive, true);
  assert.equal(adminPerms.cash_bi.export_sensitive, true);
  assert.equal(adminPerms.users_rbac.delete_manage, true);

  // 2) system_manager: operational full access, HR roster/5x2 without sensitive payroll, no destructive RBAC deletion
  const managerPerms = SYSTEM_RBAC_PROFILES_BY_ID.system_manager.permissions;
  assert.equal(managerPerms.chat.view_all_conversations, true);
  assert.equal(managerPerms.chat.control_ai, true);
  assert.equal(managerPerms.contacts.delete_manage, true);
  assert.equal(managerPerms.crm.delete_manage, true);
  assert.equal(managerPerms.checklists.delete_manage, true);
  assert.equal(managerPerms.hr.view, true);
  assert.equal(managerPerms.hr.create_edit, true);
  assert.equal(managerPerms.hr.export_sensitive, false);
  assert.equal(managerPerms.vouchers.view, true);
  assert.equal(managerPerms.automation_ai.view, true);
  assert.equal(managerPerms.automation_ai.create_edit, true);
  assert.equal(managerPerms.audit_logs.view, true);
  assert.equal(managerPerms.users_rbac.delete_manage, false);

  // 3) system_finance_hr: full Cash/BI + full HR 360 including export_sensitive (Salaries/Payroll/TRCT) + Vouchers + Contacts view + Logs view
  const finHrPerms = SYSTEM_RBAC_PROFILES_BY_ID.system_finance_hr.permissions;
  assert.equal(finHrPerms.cash_bi.view, true);
  assert.equal(finHrPerms.cash_bi.export_sensitive, true);
  assert.equal(finHrPerms.hr.view, true);
  assert.equal(finHrPerms.hr.create_edit, true);
  assert.equal(finHrPerms.hr.delete_manage, true);
  assert.equal(finHrPerms.hr.export_sensitive, true);
  assert.equal(finHrPerms.vouchers.view, true);
  assert.equal(finHrPerms.contacts.view, true);
  assert.equal(finHrPerms.contacts.create_edit, false);
  assert.equal(finHrPerms.audit_logs.view, true);
  assert.equal(finHrPerms.chat.view, false);
  assert.equal(finHrPerms.users_rbac.view, false);

  // 4) system_agent: Chat, Contacts view/edit, CRM view/edit, Checklists view; strictly false on cash_bi, hr, users_rbac, audit_logs, instances
  const agentPerms = SYSTEM_RBAC_PROFILES_BY_ID.system_agent.permissions;
  assert.equal(agentPerms.chat.view, true);
  assert.equal(agentPerms.chat.create_edit, true);
  assert.equal(agentPerms.chat.view_all_conversations, false);
  assert.equal(agentPerms.chat.control_ai, false);
  assert.equal(agentPerms.contacts.view, true);
  assert.equal(agentPerms.contacts.create_edit, true);
  assert.equal(agentPerms.crm.view, true);
  assert.equal(agentPerms.crm.create_edit, true);
  assert.equal(agentPerms.checklists.view, true);
  assert.equal(agentPerms.cash_bi.view, false);
  assert.equal(agentPerms.hr.view, false);
  assert.equal(agentPerms.hr.export_sensitive, false);
  assert.equal(agentPerms.users_rbac.view, false);
  assert.equal(agentPerms.audit_logs.view, false);
  assert.equal(agentPerms.instances.view, false);

  // 5) supervisor_atendimento preset template
  assert.equal(RBAC_PRESET_TEMPLATES.length, 1);
  assert.equal(ALL_BUILT_IN_RBAC_PROFILES.length, 5);
  assert.equal(SUPERVISOR_ATENDIMENTO_TEMPLATE.id, 'supervisor_atendimento');
  assert.equal(SUPERVISOR_ATENDIMENTO_TEMPLATE.isTemplate, true);
  assert.equal(SUPERVISOR_ATENDIMENTO_TEMPLATE.permissions.chat.view_all_conversations, true);
  assert.equal(SUPERVISOR_ATENDIMENTO_TEMPLATE.permissions.chat.control_ai, true);
  assert.equal(SUPERVISOR_ATENDIMENTO_TEMPLATE.permissions.instances.view, true);
  assert.equal(SUPERVISOR_ATENDIMENTO_TEMPLATE.permissions.audit_logs.view, true);
  assert.equal(SUPERVISOR_ATENDIMENTO_TEMPLATE.permissions.cash_bi.view, false);
  assert.equal(SUPERVISOR_ATENDIMENTO_TEMPLATE.permissions.hr.view, false);
});

test('normalizePermissionsMatrix & cloneProfilePermissions enforce immutability and view=false cascade', () => {
  const normalized = normalizePermissionsMatrix({
    hr: {
      view: false,
      create_edit: true,
      export_sensitive: true
    },
    chat: {
      view: true,
      create_edit: true
    }
  });

  // When view is false, all sub-capabilities MUST be forced to false
  assert.equal(normalized.hr.view, false);
  assert.equal(normalized.hr.create_edit, false);
  assert.equal(normalized.hr.export_sensitive, false);
  assert.equal(normalized.chat.view, true);
  assert.equal(normalized.chat.create_edit, true);
  assert.equal(normalized.chat.control_ai, false);

  // Deep clone does not mutate built-in system profiles
  const cloned = cloneProfilePermissions('supervisor_atendimento');
  cloned.chat.control_ai = false;
  assert.equal(SUPERVISOR_ATENDIMENTO_TEMPLATE.permissions.chat.control_ai, true);
});

test('Custom Profile Builder helpers create, toggle, and sanitize tenant-scoped profiles', () => {
  let matrix = cloneProfilePermissions('system_agent');
  // Enabling a sub-capability on a disabled module auto-enables view
  matrix = setModuleCapability(matrix, 'cash_bi', 'export_sensitive', true);
  assert.equal(matrix.cash_bi.view, true);
  assert.equal(matrix.cash_bi.export_sensitive, true);

  // Disabling view cascades all sub-capabilities to false
  matrix = setModuleCapability(matrix, 'cash_bi', 'view', false);
  assert.equal(matrix.cash_bi.view, false);
  assert.equal(matrix.cash_bi.export_sensitive, false);

  matrix = toggleAllModuleCapabilities(matrix, 'vouchers', true);
  assert.equal(matrix.vouchers.view, true);
  assert.equal(matrix.vouchers.delete_manage, true);
  assert.equal(matrix.vouchers.export_sensitive, true);

  // Cannot hijack system_admin ID when creating a custom profile
  const custom = createCustomRbacProfile({
    id: 'system_admin',
    tenantId: 'tenant-123',
    name: 'Líder de Turno',
    baseProfileId: 'supervisor_atendimento',
    permissions: { hr: { view: true, create_edit: true, export_sensitive: false } }
  });
  assert.notEqual(custom.id, 'system_admin');
  assert.equal(custom.isSystem, false);
  assert.equal(custom.tenantId, 'tenant-123');
  assert.equal(custom.permissions.hr.view, true);
  assert.equal(custom.permissions.hr.export_sensitive, false);
  assert.equal(custom.permissions.chat.control_ai, true);

  const sanitized = sanitizeTenantCustomProfiles(
    [
      custom,
      { id: 'system_admin', name: 'Spoof System', permissions: {} },
      { id: 'other_tenant_prof', tenantId: 'tenant-999', name: 'Vazado', permissions: {} }
    ],
    'tenant-123'
  );
  assert.equal(sanitized.length, 1);
  assert.equal(sanitized[0].id, custom.id);
  assert.ok(resolveRbacProfileById(custom.id, sanitized));
});

test('resolveEffectivePermissions guarantees 100% backward compatibility with legacy roles & overrides', () => {
  assert.equal(mapLegacyRoleToSystemProfileId('admin'), 'system_admin');
  assert.equal(mapLegacyRoleToSystemProfileId('company_admin'), 'system_admin');
  assert.equal(mapLegacyRoleToSystemProfileId('Administrador'), 'system_admin');
  assert.equal(mapLegacyRoleToSystemProfileId('agent'), 'system_agent');
  assert.equal(mapLegacyRoleToSystemProfileId('operator'), 'system_agent');
  assert.equal(mapLegacyRoleToSystemProfileId(null), 'system_agent');

  const legacyAdmin = resolveEffectivePermissions({ legacyRole: 'admin' });
  assert.deepEqual(legacyAdmin, normalizePermissionsMatrix(FULL_ADMIN_PERMISSIONS));

  const legacyCompanyAdmin = resolveEffectivePermissions({ legacyRole: 'company_admin' });
  assert.equal(legacyCompanyAdmin.hr.export_sensitive, true);
  assert.equal(legacyCompanyAdmin.users_rbac.delete_manage, true);

  const legacyOperator = resolveEffectivePermissions({ legacyRole: 'operator' });
  assert.deepEqual(legacyOperator, normalizePermissionsMatrix(DEFAULT_AGENT_PERMISSIONS));

  // Explicit RBAC profile overrides legacy role ('admin' downgraded to 'system_manager'), supporting both slug and DB UUID
  const managerFromProfile = resolveEffectivePermissions({
    legacyRole: 'admin',
    rbacProfile: SYSTEM_RBAC_PROFILE_UUIDS.system_manager
  });
  assert.equal(managerFromProfile.hr.view, true);
  assert.equal(managerFromProfile.hr.export_sensitive, false);
  assert.equal(managerFromProfile.users_rbac.delete_manage, false);

  // extractUserRbacBinding supports DB `custom_permissions_override` and ignores empty `{}`
  const dbBinding = extractUserRbacBinding({
    role: 'agent',
    rbac_profile_id: SYSTEM_RBAC_PROFILE_UUIDS.system_manager,
    custom_permissions_override: {}
  });
  assert.equal(dbBinding.customOverrides, null);
  const dbUserPerms = resolveUserEffectivePermissions({
    role: 'agent',
    rbac_profile_id: SYSTEM_RBAC_PROFILE_UUIDS.system_manager,
    custom_permissions_override: { hr: { export_sensitive: true } }
  });
  assert.equal(dbUserPerms.hr.export_sensitive, true);

  // Per-user customOverrides on top of system_manager
  const managerWithPayroll = resolveEffectivePermissions({
    legacyRole: 'agent',
    rbacProfile: SYSTEM_RBAC_PROFILES_BY_ID.system_manager,
    customOverrides: {
      hr: { export_sensitive: true },
      vouchers: { view: false }
    }
  });
  assert.equal(managerWithPayroll.hr.export_sensitive, true);
  assert.equal(managerWithPayroll.vouchers.view, false);
  assert.equal(managerWithPayroll.vouchers.create_edit, false);

  // Company owner CANNOT lock themselves out even if restrictive profile/overrides exist
  const ownerPerms = resolveEffectivePermissions({
    legacyRole: 'agent',
    rbacProfile: 'system_agent',
    customOverrides: { users_rbac: { view: false } },
    isCompanyOwner: true
  });
  assert.equal(ownerPerms.users_rbac.delete_manage, true);
  assert.equal(ownerPerms.hr.export_sensitive, true);

  // Context metadata summary
  const ctx = resolveEffectiveRbacContext({ rbacProfile: 'system_finance_hr' });
  assert.equal(ctx.profileId, 'system_finance_hr');
  assert.equal(ctx.summary.hasSensitiveHrAccess, true);
  assert.equal(ctx.summary.hasFinancialBiAccess, true);
  assert.equal(ctx.summary.hasFullCompanyAccess, false);

  // Inactive user resolves to zero permissions
  const inactiveUserPerms = resolveUserEffectivePermissions({
    role: 'admin',
    is_active: false
  });
  assert.equal(inactiveUserPerms.chat.view, false);
  assert.equal(inactiveUserPerms.users_rbac.view, false);
  assert.equal(extractUserRbacBinding({ role: 'admin', status: 'blocked' }).isActive, false);
});

test('getRequiredModuleForPath & canAccessPath enforce granular routes including /rh/folha & /rh/provisoes', () => {
  // Exact module + capability assertions for every SaaS route
  const expectedRouteMap = [
    ['/chat', 'chat', 'view'],
    ['/chat/closed-tickets', 'chat', 'view'],
    ['/contacts', 'contacts', 'view'],
    ['/crm', 'crm', 'view'],
    ['/crm/kanban/board-99', 'crm', 'view'],
    ['/checklist/dashboard', 'checklists', 'view'],
    ['/checklist/builder', 'checklists', 'view'],
    ['/checklist/settings', 'checklists', 'view'],
    ['/rh/folha', 'hr', 'export_sensitive'],
    ['/rh/provisoes', 'hr', 'export_sensitive'],
    ['/rh/colaboradores', 'hr', 'view'],
    ['/rh/escala', 'hr', 'view'],
    ['/rh/ponto', 'hr', 'view'],
    ['/rh/configuracoes', 'hr', 'view'],
    ['/conferencia-caixa', 'cash_bi', 'view'],
    ['/vouchers', 'vouchers', 'view'],
    ['/voucher-gestao', 'vouchers', 'view'],
    ['/flows', 'automation_ai', 'view'],
    ['/flows/abc-123/edit', 'automation_ai', 'view'],
    ['/knowledge', 'automation_ai', 'view'],
    ['/instances', 'instances', 'view'],
    ['/instances/inst-1/settings', 'instances', 'view'],
    ['/settings/agents', 'users_rbac', 'view'],
    ['/settings/logs', 'audit_logs', 'view'],
    ['/settings/inboxes', 'instances', 'view'],
    ['/settings/inboxes/inst-1', 'instances', 'view'],
    ['/settings/bots', 'automation_ai', 'view'],
    ['/settings/prompt-builder', 'automation_ai', 'view'],
    ['/settings/automation', 'automation_ai', 'view'],
    ['/settings/ticket-auto-resolve', 'automation_ai', 'view'],
    ['/settings/account', 'users_rbac', 'view'],
    ['/settings/labels', 'chat', 'create_edit'],
    ['/settings/canned-responses', 'automation_ai', 'view'],
    ['/settings/integrations', 'users_rbac', 'view']
  ];

  for (const [route, expectedMod, expectedCap] of expectedRouteMap) {
    const req = getRequiredModuleForPath(route);
    assert.equal(req.module, expectedMod, `Route ${route} module mismatch`);
    assert.equal(req.capability, expectedCap, `Route ${route} capability mismatch`);
  }

  const adminPerms = resolveEffectivePermissions({ rbacProfile: 'system_admin' });
  const managerPerms = resolveEffectivePermissions({ rbacProfile: 'system_manager' });
  const finHrPerms = resolveEffectivePermissions({ rbacProfile: 'system_finance_hr' });
  const agentPerms = resolveEffectivePermissions({ rbacProfile: 'system_agent' });

  // Operational manager CAN access /rh/escala and /rh/colaboradores, CANNOT access /rh/folha or /rh/provisoes
  assert.equal(canAccessPath('/rh/colaboradores', managerPerms), true);
  assert.equal(canAccessPath('/rh/escala', managerPerms), true);
  assert.equal(canAccessPath('/rh/folha', managerPerms), false);
  assert.equal(canAccessPath('/rh/provisoes', managerPerms), false);

  // Path traversal / trailing slash / query string / case bypass defense on sensitive payroll route!
  assert.equal(canAccessPath('/RH/FOLHA/?competencia=2026-12#resumo', managerPerms), false);
  assert.equal(canAccessPath('/rh/escala/../folha', managerPerms), false);
  assert.equal(normalizeRoutePathname('/rh/escala/../folha/?a=1'), '/rh/folha');

  // Finance/HR CAN access /rh/folha, /rh/provisoes, /conferencia-caixa, CANNOT access /chat or /settings/agents
  assert.equal(canAccessPath('/rh/folha', finHrPerms), true);
  assert.equal(canAccessPath('/rh/provisoes', finHrPerms), true);
  assert.equal(canAccessPath('/conferencia-caixa', finHrPerms), true);
  assert.equal(canAccessPath('/chat', finHrPerms), false);
  assert.equal(canAccessPath('/settings/agents', finHrPerms), false);
  assert.equal(resolveDefaultLandingPath(finHrPerms), '/conferencia-caixa');

  // Agent CAN access /chat, /contacts, /crm, /checklist/dashboard; CANNOT access sensitive/admin routes
  assert.equal(canAccessPath('/chat', agentPerms), true);
  assert.equal(canAccessPath('/contacts', agentPerms), true);
  assert.equal(canAccessPath('/crm/kanban/1', agentPerms), true);
  assert.equal(canAccessPath('/checklist/dashboard', agentPerms), true);
  assert.equal(canAccessPath('/conferencia-caixa', agentPerms), false);
  assert.equal(canAccessPath('/rh/colaboradores', agentPerms), false);
  assert.equal(canAccessPath('/rh/folha', agentPerms), false);
  assert.equal(canAccessPath('/settings/agents', agentPerms), false);
  assert.equal(canAccessPath('/settings/logs', agentPerms), false);
  assert.equal(canAccessPath('/instances', agentPerms), false);
  assert.equal(resolveDefaultLandingPath(agentPerms), '/chat');

  // Master SaaS /admin route is blocked even for tenant system_admin unless Master Platform Admin
  assert.equal(canAccessPath('/admin', adminPerms, { userEmail: 'dono@cliente.com.br', userRole: 'admin' }), false);
  assert.equal(
    canAccessPath('/admin', adminPerms, {
      userEmail: 'ronaldo.xpointsolucoes@gmail.com',
      userRole: 'admin'
    }),
    true
  );

  // hasModulePermission helper works with matrix or context
  assert.equal(hasModulePermission(finHrPerms, 'hr', 'export_sensitive'), true);
  assert.equal(hasModulePermission(managerPerms, 'hr', 'export_sensitive'), false);
});

test('filterTenantScopedUsers strictly blocks cross-tenant, null, undefined, and duplicate user rows', () => {
  const mixedUsers = [
    { id: 'u1', full_name: 'Ana', tenant_id: 'tenant-alpha' },
    { id: 'u2', full_name: 'Beto', tenant_id: 'tenant-beta' },
    { id: 'u3', full_name: 'Sem Tenant Null', tenant_id: null },
    { id: 'u4', full_name: 'Sem Tenant Undefined', tenant_id: undefined },
    { id: 'u5', full_name: 'String Undefined', tenant_id: 'undefined' },
    { id: 'u6', full_name: 'Carla', tenant_id: ' tenant-alpha ' },
    { id: 'u1', full_name: 'Ana Duplicada Realtime', tenant_id: 'tenant-alpha' }
  ];

  const scoped = filterTenantScopedUsers(mixedUsers, 'tenant-alpha');
  assert.deepEqual(
    scoped.map((u) => u.id),
    ['u1', 'u6']
  );

  assert.deepEqual(filterTenantScopedUsers(mixedUsers, null), []);
  assert.deepEqual(filterTenantScopedUsers(mixedUsers, 'undefined'), []);
  assert.deepEqual(filterTenantScopedUsers(null, 'tenant-alpha'), []);
});

test('isMasterPlatformAdmin / isMasterSuperAdmin hides Master SaaS controls from normal tenant admins', () => {
  assert.equal(isMasterPlatformAdmin, isMasterSuperAdmin);

  // Authorized Master SaaS Owner / Platform Admin
  assert.equal(isMasterPlatformAdmin('ronaldo.xpointsolucoes@gmail.com', 'admin'), true);
  assert.equal(isMasterPlatformAdmin('RONALDO.XPOINTSOLUCOES@GMAIL.COM ', 'agent'), true);
  assert.equal(isMasterPlatformAdmin('devops@xpoint.com.br', 'saas_admin'), true);
  assert.equal(isMasterPlatformAdmin('devops@xpoint.com.br', 'master_admin'), true);

  // Normal tenant owners/admins/managers/agents MUST NEVER see Master SaaS controls
  assert.equal(isMasterPlatformAdmin('dono@burguerplus.com.br', 'admin'), false);
  assert.equal(isMasterPlatformAdmin('gerente@empresa.com.br', 'company_admin'), false);
  assert.equal(isMasterPlatformAdmin('operador@empresa.com.br', 'agent'), false);
  assert.equal(isMasterPlatformAdmin(null, 'admin'), false);
  assert.equal(isMasterPlatformAdmin('', ''), false);
});

test('describeRouteActivityPtBr & computeTenantUserAuditDiff produce executive pt-BR labels and masked diffs', () => {
  assert.equal(describeRouteActivityPtBr('/rh/folha'), 'RH • Folha & Contabilidade');
  assert.equal(describeRouteActivityPtBr('/chat'), 'Atendimento no Chat');
  assert.equal(describeRouteActivityPtBr('/conferencia-caixa'), 'Conferência de Caixa & BI');
  assert.equal(describeRouteActivityPtBr('/settings/agents'), 'Configurações • Usuários & Perfis RBAC');
  assert.equal(describeRouteActivityPtBr('/settings/logs'), 'Configurações • Logs & Auditoria');

  const beforeUser = {
    id: 'u-10',
    tenant_id: 'tenant-1',
    full_name: 'Marcos Silva',
    email: 'marcos@empresa.com',
    password: 'oldSecretPassword123',
    role: 'agent',
    rbac_profile_id: 'system_agent',
    is_active: true,
    allowed_instances: ['inst-1']
  };

  const afterUser = {
    ...beforeUser,
    password: 'newSuperSecretPassword999',
    role: 'admin',
    rbac_profile_id: 'system_finance_hr',
    allowed_instances: ['inst-1', 'inst-2']
  };

  const diff = computeTenantUserAuditDiff(beforeUser, afterUser, {
    instanceLabelsById: {
      'inst-1': 'FoodNext Principal',
      'inst-2': 'Salão VIP'
    }
  });

  assert.equal(diff.operation, 'UPDATE');
  assert.equal(diff.hasChanges, true);
  assert.ok(diff.securityCriticalCount >= 4);

  // Security check: plaintext passwords MUST NEVER appear anywhere in diff JSON
  const serializedDiff = JSON.stringify(diff);
  assert.equal(serializedDiff.includes('oldSecretPassword123'), false);
  assert.equal(serializedDiff.includes('newSuperSecretPassword999'), false);

  const profileChange = diff.changes.find((c) => c.field === 'rbac_profile_id');
  assert.ok(profileChange);
  assert.equal(profileChange.beforeFormatted, 'Atendente / Operador');
  assert.equal(profileChange.afterFormatted, 'Financeiro & RH / DP');

  const inboxChange = diff.changes.find((c) => c.field === 'allowed_instances');
  assert.ok(inboxChange);
  assert.equal(inboxChange.afterFormatted, 'FoodNext Principal, Salão VIP');

  const hrSensitiveChange = diff.changes.find(
    (c) => c.field === 'permissions.hr.export_sensitive'
  );
  assert.ok(hrSensitiveChange);
  assert.equal(hrSensitiveChange.beforeFormatted, 'Bloqueado');
  assert.equal(hrSensitiveChange.afterFormatted, 'Liberado');

  // INSERT & DELETE audit diffs
  const insertDiff = computeTenantUserAuditDiff(null, afterUser);
  assert.equal(insertDiff.operation, 'INSERT');
  assert.equal(insertDiff.hasChanges, true);
  assert.equal(JSON.stringify(insertDiff).includes('newSuperSecretPassword999'), false);

  const deleteDiff = computeTenantUserAuditDiff(beforeUser, null);
  assert.equal(deleteDiff.operation, 'DELETE');
  assert.equal(deleteDiff.hasChanges, true);
  assert.equal(JSON.stringify(deleteDiff).includes('oldSecretPassword123'), false);
});
