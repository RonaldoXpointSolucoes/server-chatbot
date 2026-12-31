import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_REMOTE_ADMIN_EMAIL,
  DEFAULT_XPOINT_RUSTDESK_HOST,
  DEFAULT_XPOINT_RUSTDESK_PUBLIC_KEY,
  LEGACY_GLOBAL_ALLOWED_EMAILS_KEY,
  LEGACY_VERIFIED_GOOGLE_EMAIL_KEY,
  isRemoteAccessEnabledForCompany,
  resolveRemoteAccessEnabled,
  getScopedAllowedEmailsStorageKey,
  getScopedVerifiedEmailStorageKey,
  readScopedAllowedGoogleEmails,
  writeScopedAllowedGoogleEmails,
  readScopedVerifiedGoogleEmail,
  writeScopedVerifiedGoogleEmail,
  clearLegacyGlobalRemoteStorage,
  clearScopedRemoteStorageForTenant,
  filterRecordsByTenant,
  isContactOwnedByTenant,
  parseAllowedEmailsInput,
  normalizeRustDeskId,
  formatRustDeskId,
  buildRustDeskLaunchUri,
  parseBulkRemoteMachinesInput,
  mergeCompanyRemoteMachines,
  getScopedCompanyRemoteConfig,
  canManageCompanyRemoteMachines,
} from './remoteAccess.mjs';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map.entries()),
  };
}

test('isRemoteAccessEnabledForCompany aplica bloqueio estrito por padrão (default-deny)', () => {
  assert.equal(isRemoteAccessEnabledForCompany(null), false);
  assert.equal(isRemoteAccessEnabledForCompany(undefined), false);
  assert.equal(isRemoteAccessEnabledForCompany({ id: '9057ca36-0b29-4fe5-89fb-be5e13387030', name: 'Burguer Plus' }), false);
  assert.equal(
    isRemoteAccessEnabledForCompany({
      id: '9057ca36-0b29-4fe5-89fb-be5e13387030',
      name: 'Burguer Plus',
      settings: { remote_access_enabled: false },
    }),
    false
  );
  assert.equal(
    isRemoteAccessEnabledForCompany({
      id: '9057ca36-0b29-4fe5-89fb-be5e13387030',
      name: 'Burguer Plus',
      settings: { remote_access_enabled: 'true' },
    }),
    false
  );
  assert.equal(
    isRemoteAccessEnabledForCompany({
      id: '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21',
      name: 'X-Point Soluções',
      settings: { remote_access_enabled: true },
    }),
    true
  );
});

test('resolveRemoteAccessEnabled nunca vaza habilitação da X-Point Soluções para a Burguer Plus via fallback', () => {
  const xpoint = {
    id: '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21',
    name: 'X-Point Soluções',
    settings: { remote_access_enabled: true },
  };
  const burguerHydratedOnly = {
    id: '9057ca36-0b29-4fe5-89fb-be5e13387030',
    name: 'Burguer Plus',
  };

  // Fallback pertence a outra empresa: deve retornar false
  assert.equal(resolveRemoteAccessEnabled(burguerHydratedOnly, xpoint), false);

  // Mesmo tenant no fallback quando primary ainda não carregou settings: pode usar
  assert.equal(
    resolveRemoteAccessEnabled({ id: xpoint.id, name: xpoint.name }, xpoint),
    true
  );

  // Quando primary já tem settings explícito false, prevalece sobre qualquer fallback
  assert.equal(
    resolveRemoteAccessEnabled({ ...xpoint, settings: { remote_access_enabled: false } }, xpoint),
    false
  );
});

test('chaves de armazenamento de e-mails liberados e sessão Google são estritamente isoladas por tenant', () => {
  const tenantXPoint = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
  const tenantBurguer = '9057ca36-0b29-4fe5-89fb-be5e13387030';

  assert.equal(getScopedAllowedEmailsStorageKey(null), null);
  assert.equal(getScopedAllowedEmailsStorageKey('undefined'), null);
  assert.equal(getScopedVerifiedEmailStorageKey(''), null);

  assert.notEqual(
    getScopedAllowedEmailsStorageKey(tenantXPoint),
    getScopedAllowedEmailsStorageKey(tenantBurguer)
  );
  assert.notEqual(
    getScopedVerifiedEmailStorageKey(tenantXPoint),
    getScopedVerifiedEmailStorageKey(tenantBurguer)
  );

  const storage = createMemoryStorage({
    [LEGACY_GLOBAL_ALLOWED_EMAILS_KEY]: JSON.stringify(['intruso@burguerplus.com']),
    [LEGACY_VERIFIED_GOOGLE_EMAIL_KEY]: 'intruso@burguerplus.com',
  });

  // Leitura com tenant nunca herda a chave global legada
  const xpointInitial = readScopedAllowedGoogleEmails(storage, tenantXPoint);
  assert.deepEqual(xpointInitial, [DEFAULT_REMOTE_ADMIN_EMAIL]);
  assert.equal(readScopedVerifiedGoogleEmail(storage, tenantXPoint), null);

  // Salvar na X-Point não vaza para Burguer Plus
  const savedXPoint = writeScopedAllowedGoogleEmails(storage, tenantXPoint, [
    'Suporte@XPointSolucoes.com.br',
    'invalid-email',
  ]);
  assert.deepEqual(savedXPoint, [DEFAULT_REMOTE_ADMIN_EMAIL, 'suporte@xpointsolucoes.com.br']);
  assert.deepEqual(readScopedAllowedGoogleEmails(storage, tenantBurguer), [DEFAULT_REMOTE_ADMIN_EMAIL]);

  writeScopedVerifiedGoogleEmail(storage, tenantXPoint, 'Suporte@XPointSolucoes.com.br');
  assert.equal(readScopedVerifiedGoogleEmail(storage, tenantXPoint), 'suporte@xpointsolucoes.com.br');
  assert.equal(readScopedVerifiedGoogleEmail(storage, tenantBurguer), null);

  // Limpeza global e por tenant remove corretamente
  clearLegacyGlobalRemoteStorage(storage);
  assert.equal(storage.getItem(LEGACY_GLOBAL_ALLOWED_EMAILS_KEY), null);
  assert.equal(storage.getItem(LEGACY_VERIFIED_GOOGLE_EMAIL_KEY), null);

  clearScopedRemoteStorageForTenant(storage, tenantXPoint);
  assert.deepEqual(readScopedAllowedGoogleEmails(storage, tenantXPoint), [DEFAULT_REMOTE_ADMIN_EMAIL]);
  assert.equal(readScopedVerifiedGoogleEmail(storage, tenantXPoint), null);
});

test('filterRecordsByTenant e isContactOwnedByTenant garantem isolamento da lista de clientes por empresa', () => {
  const xpointId = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
  const burguerId = '9057ca36-0b29-4fe5-89fb-be5e13387030';

  const mixed = [
    { id: 'c1', tenant_id: xpointId, name: 'Cliente XPoint 1' },
    { id: 'c2', tenant_id: burguerId, name: 'Cliente Burguer 1' },
    { id: 'c3', name: 'Registro legado já filtrado pela query' },
  ];

  const scopedToXPoint = filterRecordsByTenant(mixed, xpointId);
  assert.deepEqual(
    scopedToXPoint.map((r) => r.id),
    ['c1', 'c3']
  );

  assert.equal(isContactOwnedByTenant(mixed[0], xpointId), true);
  assert.equal(isContactOwnedByTenant(mixed[1], xpointId), false);
  assert.equal(isContactOwnedByTenant(null, xpointId), false);
});

test('parseAllowedEmailsInput higieniza lista separada por vírgula ou quebra de linha', () => {
  const parsed = parseAllowedEmailsInput(' A@gmail.com, b@xpoint.com.br\nA@gmail.com ; invalido ');
  assert.deepEqual(parsed, ['a@gmail.com', 'b@xpoint.com.br']);
});

test('normalizeRustDeskId e formatRustDeskId validam e formatam IDs do RustDesk', () => {
  assert.equal(normalizeRustDeskId(' 123 456 789 '), '123456789');
  assert.equal(normalizeRustDeskId('12-345-678-90'), '1234567890');
  assert.equal(normalizeRustDeskId('12345'), null);
  assert.equal(normalizeRustDeskId(''), null);
  assert.equal(normalizeRustDeskId(null), null);

  assert.equal(formatRustDeskId('123456789'), '123 456 789');
  assert.equal(formatRustDeskId('1234567890'), '1 234 567 890');
});

test('buildRustDeskLaunchUri gera deep-links oficiais do RustDesk com Relay X-Point, Custom e Público', () => {
  const machine = {
    rustdeskId: '123 456 789',
    unattendedPassword: 'Sec#123',
  };

  const xpointUri = buildRustDeskLaunchUri(machine, { mode: 'xpoint_relay' });
  assert.equal(
    xpointUri,
    `rustdesk://connect/123456789@${DEFAULT_XPOINT_RUSTDESK_HOST}?key=${encodeURIComponent(
      DEFAULT_XPOINT_RUSTDESK_PUBLIC_KEY
    )}&password=${encodeURIComponent('Sec#123')}`
  );

  const customUri = buildRustDeskLaunchUri(
    { rustdeskId: '987654321' },
    { mode: 'custom', host: 'rust.cliente.com.br:21116', publicKey: 'PUB_KEY_ABC=' }
  );
  assert.equal(
    customUri,
    `rustdesk://connect/987654321@rust.cliente.com.br:21116?key=${encodeURIComponent('PUB_KEY_ABC=')}`
  );

  const publicUri = buildRustDeskLaunchUri({ rustdeskId: '555666777' }, { mode: 'public' });
  assert.equal(publicUri, 'rustdesk://connection/new/555666777');

  const fileTransferUri = buildRustDeskLaunchUri(
    { rustdeskId: '123456789' },
    { mode: 'xpoint_relay' },
    { action: 'file-transfer', alias: 'Caixa 01 - X-Point' }
  );
  assert.equal(
    fileTransferUri,
    `rustdesk://file-transfer/123456789@${DEFAULT_XPOINT_RUSTDESK_HOST}?key=${encodeURIComponent(
      DEFAULT_XPOINT_RUSTDESK_PUBLIC_KEY
    )}&alias=${encodeURIComponent('Caixa 01 - X-Point')}`
  );
});

test('parseBulkRemoteMachinesInput automatiza importação de texto livre, CSV/Excel e JSON com inferência de setor', () => {
  const tenantXPoint = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';

  const bulkText = [
    'Caixa 01 Frente | 123 456 789 | Frente de Caixa / PDV | Senha@01 | 192.168.1.10',
    'Servidor Principal - 987 654 321',
    'Notebook Ronaldo: 456789123',
    '111 222 333',
    'Duplicado Caixa 01 | 123456789',
  ].join('\n');

  const parsedText = parseBulkRemoteMachinesInput(bulkText, { tenantId: tenantXPoint });
  assert.equal(parsedText.machines.length, 4);
  assert.equal(parsedText.skippedCount, 1);

  assert.equal(parsedText.machines[0].name, 'Caixa 01 Frente');
  assert.equal(parsedText.machines[0].rustdeskId, '123456789');
  assert.equal(parsedText.machines[0].groupName, 'Frente de Caixa / PDV');
  assert.equal(parsedText.machines[0].machineRole, 'pdv');
  assert.equal(parsedText.machines[0].unattendedPassword, 'Senha@01');
  assert.equal(parsedText.machines[0].localIp, '192.168.1.10');
  assert.equal(parsedText.machines[0].tenantId, tenantXPoint);

  assert.equal(parsedText.machines[1].name, 'Servidor Principal');
  assert.equal(parsedText.machines[1].rustdeskId, '987654321');
  assert.equal(parsedText.machines[1].machineRole, 'server');
  assert.equal(parsedText.machines[1].groupName, 'Servidores');

  assert.equal(parsedText.machines[2].name, 'Notebook Ronaldo');
  assert.equal(parsedText.machines[2].rustdeskId, '456789123');
  assert.equal(parsedText.machines[2].machineRole, 'notebook');

  assert.equal(parsedText.machines[3].rustdeskId, '111222333');
  assert.match(parsedText.machines[3].name, /111 222 333/);

  const jsonExport = JSON.stringify([
    {
      displayName: 'PDV Drive Thru',
      hostname: 'WIN-PDV-02',
      rustdeskId: '222 333 444',
      funcao: 'Caixa',
      ipMaq: '10.0.0.25',
    },
  ]);
  const parsedJson = parseBulkRemoteMachinesInput(jsonExport, { tenantId: tenantXPoint });
  assert.equal(parsedJson.machines.length, 1);
  assert.equal(parsedJson.machines[0].name, 'PDV Drive Thru');
  assert.equal(parsedJson.machines[0].hostname, 'WIN-PDV-02');
  assert.equal(parsedJson.machines[0].rustdeskId, '222333444');
  assert.equal(parsedJson.machines[0].localIp, '10.0.0.25');
  assert.equal(parsedJson.machines[0].tenantId, tenantXPoint);
});

test('getScopedCompanyRemoteConfig e mergeCompanyRemoteMachines garantem isolamento multi-tenant absoluto por empresa', () => {
  const tenantXPoint = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
  const tenantBurguer = '9057ca36-0b29-4fe5-89fb-be5e13387030';

  const xpointCompany = {
    id: tenantXPoint,
    name: 'X-Point Soluções',
    settings: {
      remote_access_enabled: true,
      remote_machines_config: {
        groupLabel: 'Grupo X-Point Soluções',
        machines: [
          {
            id: 'm1',
            tenantId: tenantXPoint,
            name: 'Servidor X-Point',
            rustdeskId: '123456789',
            groupName: 'Servidores',
            machineRole: 'server',
            isFavorite: true,
          },
          {
            id: 'm-leak',
            tenantId: tenantBurguer,
            name: 'Caixa Intruso Burguer',
            rustdeskId: '999888777',
            groupName: 'PDV',
            machineRole: 'pdv',
          },
        ],
      },
    },
  };

  // Quando logado na X-Point: vê somente a máquina da X-Point (descarta intruso de outro tenant)
  const scopedXPoint = getScopedCompanyRemoteConfig(xpointCompany, tenantXPoint);
  assert.equal(scopedXPoint.groupLabel, 'Grupo X-Point Soluções');
  assert.equal(scopedXPoint.machines.length, 1);
  assert.equal(scopedXPoint.machines[0].name, 'Servidor X-Point');

  // Quando logado na Burguer Plus: tentar ler objeto da X-Point retorna ZERO máquinas
  const scopedCrossTenant = getScopedCompanyRemoteConfig(xpointCompany, tenantBurguer);
  assert.equal(scopedCrossTenant.machines.length, 0);

  // Merge preserva favoritos e atualiza metadados por rustdeskId dentro do mesmo tenant
  const incoming = parseBulkRemoteMachinesInput(
    'Servidor X-Point Atualizado | 123 456 789 | Servidores\nPC Suporte 01 | 444 555 666 | Suporte',
    { tenantId: tenantXPoint }
  ).machines;

  const merged = mergeCompanyRemoteMachines(scopedXPoint.machines, incoming, {
    tenantId: tenantXPoint,
    mode: 'merge',
  });
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'm1');
  assert.equal(merged[0].name, 'Servidor X-Point Atualizado');
  assert.equal(merged[0].isFavorite, true);
  assert.equal(merged[1].rustdeskId, '444555666');
});

test('canManageCompanyRemoteMachines controla permissões de edição/automação do grupo de máquinas', () => {
  assert.equal(
    canManageCompanyRemoteMachines({
      userEmail: DEFAULT_REMOTE_ADMIN_EMAIL,
      userRole: 'agent',
      allowCompanyAdminManage: false,
    }),
    true
  );
  assert.equal(
    canManageCompanyRemoteMachines({
      userEmail: 'gestor@empresa.com',
      userRole: 'admin',
      allowCompanyAdminManage: true,
    }),
    true
  );
  assert.equal(
    canManageCompanyRemoteMachines({
      userEmail: 'gestor@empresa.com',
      userRole: 'admin',
      allowCompanyAdminManage: false,
    }),
    false
  );
  assert.equal(
    canManageCompanyRemoteMachines({
      userEmail: 'atendente@empresa.com',
      userRole: 'agent',
      allowCompanyAdminManage: true,
    }),
    false
  );
});
