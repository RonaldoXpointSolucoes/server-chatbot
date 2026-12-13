import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTenantInstanceTokenSet,
  extractExplicitContactInstanceId,
  isInstanceOwnedByTenantTokens,
  isContactValidForActiveTenant,
  canAcceptIncomingContactForTenant,
  canMergeExistingWithIncomingContact,
  shouldAcceptNotificationForActiveTenant,
  filterInstancesForActiveTenant,
  sanitizeContactsForActiveTenant
} from './tenantChatIsolation.mjs';

const BURGUER_PLUS_TENANT_ID = '9057ca36-0b29-4fe5-89fb-be5e13387030';
const XPOINT_TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';

const BP_ANDROID_INSTANCE_ID = '70be6e2e-a87a-4545-8d7d-46907c1cf327';
const BP_IPHONE_INSTANCE_ID = 'bbf0e8d4-d9e5-4eb9-934a-dd76f09e29aa';
const XPOINT_RONALDO_WEB_INSTANCE_ID = '5c78d358-d449-41c4-b396-a04ab20a39e4';

const burguerPlusRawInstances = [
  { id: BP_ANDROID_INSTANCE_ID, display_name: 'Android', tenant_id: BURGUER_PLUS_TENANT_ID },
  { id: BP_IPHONE_INSTANCE_ID, display_name: 'iPhone', tenant_id: BURGUER_PLUS_TENANT_ID }
];

const xpointRawInstances = [
  { id: XPOINT_RONALDO_WEB_INSTANCE_ID, display_name: 'Ronaldo-Web', tenant_id: XPOINT_TENANT_ID }
];

test('Cenário Real Sônia: bloqueia card da caixa Ronaldo-Web (X-Point) dentro da empresa Burguer Plus mesmo para super-admin Ronaldo', () => {
  const bpTokens = buildTenantInstanceTokenSet(burguerPlusRawInstances);

  // Card legítimo da Sônia na Burguer Plus (caixa Android)
  const soniaBurguerPlusCard = {
    id: `ccb69976-c3c9-4219-924f-9499822feb52_${BP_ANDROID_INSTANCE_ID}`,
    tenant_id: BURGUER_PLUS_TENANT_ID,
    instance_id: BP_ANDROID_INSTANCE_ID,
    conv_id: '00a47b3f-473f-40e1-8323-2a336d55e702',
    name: 'Sonia Eletricas E Reparos Em Geral',
    phone: '5511965180799'
  };

  // Card vazado da Sônia na Ronaldo-Web (X-Point), mesmo que tenant_id tenha sido sobrescrito por colisão de telefone
  const poisonedSoniaRonaldoWebCard = {
    id: `589c5300-cff4-41e5-b08c-276004ef5be9_${XPOINT_RONALDO_WEB_INSTANCE_ID}`,
    tenant_id: BURGUER_PLUS_TENANT_ID, // Mutado acidentalmente antes da correção
    instance_id: XPOINT_RONALDO_WEB_INSTANCE_ID,
    conv_id: 'f1dee125-1d90-46eb-9c41-db277000d4a3',
    name: 'Sonia Eletricas E Reparos Em Geral',
    phone: '5511965180799'
  };

  assert.equal(
    isContactValidForActiveTenant(soniaBurguerPlusCard, {
      activeTenantId: BURGUER_PLUS_TENANT_ID,
      validTenantInstanceTokens: bpTokens
    }),
    true
  );

  assert.equal(
    isContactValidForActiveTenant(poisonedSoniaRonaldoWebCard, {
      activeTenantId: BURGUER_PLUS_TENANT_ID,
      validTenantInstanceTokens: bpTokens
    }),
    false,
    'Conversa da caixa Ronaldo-Web NUNCA pode ser válida dentro da empresa Burguer Plus'
  );

  // Quando a empresa ativa é X-Point Soluções, o card original da Ronaldo-Web é válido
  const xpointTokens = buildTenantInstanceTokenSet(xpointRawInstances);
  const legitimateSoniaXPointCard = {
    ...poisonedSoniaRonaldoWebCard,
    tenant_id: XPOINT_TENANT_ID
  };
  assert.equal(
    isContactValidForActiveTenant(legitimateSoniaXPointCard, {
      activeTenantId: XPOINT_TENANT_ID,
      validTenantInstanceTokens: xpointTokens
    }),
    true
  );
});

test('upsertContactLocally: impede fusão por mesmo telefone/JID (5511965180799) quando tenant_id difere', () => {
  const existingXPointCard = {
    id: `589c5300-cff4-41e5-b08c-276004ef5be9_${XPOINT_RONALDO_WEB_INSTANCE_ID}`,
    tenant_id: XPOINT_TENANT_ID,
    instance_id: XPOINT_RONALDO_WEB_INSTANCE_ID,
    conv_id: 'f1dee125-1d90-46eb-9c41-db277000d4a3',
    phone: '5511965180799',
    whatsapp_jid: '5511965180799@s.whatsapp.net'
  };

  // Evento Realtime UPDATE da tabela contacts na Burguer Plus (sem ID composto e sem conv_id)
  const incomingBurguerPlusContactRow = {
    id: 'ccb69976-c3c9-4219-924f-9499822feb52',
    tenant_id: BURGUER_PLUS_TENANT_ID,
    instance_id: BP_IPHONE_INSTANCE_ID,
    phone: '5511965180799',
    whatsapp_jid: '5511965180799@s.whatsapp.net',
    name: 'Sonia Eletricas E Reparos Em Geral'
  };

  assert.equal(
    canMergeExistingWithIncomingContact(
      existingXPointCard,
      incomingBurguerPlusContactRow,
      BURGUER_PLUS_TENANT_ID
    ),
    false,
    'Contatos com o mesmo telefone em empresas distintas jamais podem ser mesclados'
  );

  // Mas dois registros da MESMA empresa (Burguer Plus) podem atualizar metadados
  const existingBurguerPlusCard = {
    id: `ccb69976-c3c9-4219-924f-9499822feb52_${BP_ANDROID_INSTANCE_ID}`,
    tenant_id: BURGUER_PLUS_TENANT_ID,
    instance_id: BP_ANDROID_INSTANCE_ID,
    conv_id: '00a47b3f-473f-40e1-8323-2a336d55e702',
    phone: '5511965180799',
    whatsapp_jid: '5511965180799@s.whatsapp.net'
  };

  assert.equal(
    canMergeExistingWithIncomingContact(
      existingBurguerPlusCard,
      incomingBurguerPlusContactRow,
      BURGUER_PLUS_TENANT_ID
    ),
    true
  );
});

test('canAcceptIncomingContactForTenant: rejeita payloads de outra empresa ou de caixa pertencente a outra empresa', () => {
  const bpTokens = buildTenantInstanceTokenSet(burguerPlusRawInstances);

  assert.equal(
    canAcceptIncomingContactForTenant(
      {
        id: `589c5300-cff4-41e5-b08c-276004ef5be9_${XPOINT_RONALDO_WEB_INSTANCE_ID}`,
        tenant_id: XPOINT_TENANT_ID,
        instance_id: XPOINT_RONALDO_WEB_INSTANCE_ID,
        conv_id: 'f1dee125-1d90-46eb-9c41-db277000d4a3',
        phone: '5511965180799'
      },
      { activeTenantId: BURGUER_PLUS_TENANT_ID, validTenantInstanceTokens: bpTokens }
    ),
    false
  );

  // Mesmo sem tenant_id no payload, se traz conv_id/compositeId de caixa estrangeira (Ronaldo-Web), rejeita
  assert.equal(
    canAcceptIncomingContactForTenant(
      {
        id: `589c5300-cff4-41e5-b08c-276004ef5be9_${XPOINT_RONALDO_WEB_INSTANCE_ID}`,
        instance_id: XPOINT_RONALDO_WEB_INSTANCE_ID,
        conv_id: 'f1dee125-1d90-46eb-9c41-db277000d4a3',
        phone: '5511965180799'
      },
      { activeTenantId: BURGUER_PLUS_TENANT_ID, validTenantInstanceTokens: bpTokens }
    ),
    false
  );

  // Aceita rascunho local temporário de vCard na empresa atual
  assert.equal(
    canAcceptIncomingContactForTenant(
      {
        id: 'temp_1797031576325',
        tenant_id: BURGUER_PLUS_TENANT_ID,
        phone: '5511999998888'
      },
      { activeTenantId: BURGUER_PLUS_TENANT_ID, validTenantInstanceTokens: bpTokens }
    ),
    true
  );
});

test('shouldAcceptNotificationForActiveTenant: bloqueia deep-link de notificação da X-Point quando Burguer Plus está ativa', () => {
  const bpTokens = buildTenantInstanceTokenSet(burguerPlusRawInstances);

  assert.equal(
    shouldAcceptNotificationForActiveTenant({
      activeTenantId: BURGUER_PLUS_TENANT_ID,
      payloadTenantId: null,
      conversationTenantId: XPOINT_TENANT_ID,
      contactTenantId: XPOINT_TENANT_ID,
      targetInstanceId: XPOINT_RONALDO_WEB_INSTANCE_ID,
      validTenantInstanceTokens: bpTokens
    }),
    false
  );

  assert.equal(
    shouldAcceptNotificationForActiveTenant({
      activeTenantId: BURGUER_PLUS_TENANT_ID,
      payloadTenantId: BURGUER_PLUS_TENANT_ID,
      conversationTenantId: BURGUER_PLUS_TENANT_ID,
      contactTenantId: BURGUER_PLUS_TENANT_ID,
      targetInstanceId: BP_ANDROID_INSTANCE_ID,
      validTenantInstanceTokens: bpTokens
    }),
    true
  );
});

test('filterInstancesForActiveTenant: remove caixas de outras empresas do mesmo grupo econômico (economic_group_id)', () => {
  const mixedEconomicGroupInstances = [
    { id: BP_ANDROID_INSTANCE_ID, display_name: 'Android', tenant_id: BURGUER_PLUS_TENANT_ID },
    { id: BP_IPHONE_INSTANCE_ID, display_name: 'iPhone', tenant_id: BURGUER_PLUS_TENANT_ID },
    { id: XPOINT_RONALDO_WEB_INSTANCE_ID, display_name: 'Ronaldo-Web', tenant_id: XPOINT_TENANT_ID }
  ];

  const isolated = filterInstancesForActiveTenant(mixedEconomicGroupInstances, BURGUER_PLUS_TENANT_ID);
  assert.deepEqual(
    isolated.map((i) => i.id),
    [BP_ANDROID_INSTANCE_ID, BP_IPHONE_INSTANCE_ID]
  );
});

test('sanitizeContactsForActiveTenant: higieniza snapshot em cache contaminado com conversas de outra empresa/caixa', () => {
  const bpTokens = buildTenantInstanceTokenSet(burguerPlusRawInstances);
  const snapshot = [
    {
      id: `ccb69976-c3c9-4219-924f-9499822feb52_${BP_ANDROID_INSTANCE_ID}`,
      tenant_id: BURGUER_PLUS_TENANT_ID,
      instance_id: BP_ANDROID_INSTANCE_ID,
      name: 'Sonia (Burguer Plus)'
    },
    {
      id: `589c5300-cff4-41e5-b08c-276004ef5be9_${XPOINT_RONALDO_WEB_INSTANCE_ID}`,
      tenant_id: BURGUER_PLUS_TENANT_ID, // Contaminado
      instance_id: XPOINT_RONALDO_WEB_INSTANCE_ID,
      name: 'Sonia (Ronaldo-Web Vazada)'
    },
    {
      id: `11111111-2222-3333-4444-555555555555_${XPOINT_RONALDO_WEB_INSTANCE_ID}`,
      tenant_id: XPOINT_TENANT_ID,
      instance_id: XPOINT_RONALDO_WEB_INSTANCE_ID,
      name: 'Outro Cliente X-Point'
    }
  ];

  const clean = sanitizeContactsForActiveTenant(snapshot, {
    activeTenantId: BURGUER_PLUS_TENANT_ID,
    validTenantInstanceTokens: bpTokens
  });

  assert.equal(clean.length, 1);
  assert.equal(clean[0].id, `ccb69976-c3c9-4219-924f-9499822feb52_${BP_ANDROID_INSTANCE_ID}`);
});

test('extractExplicitContactInstanceId e isInstanceOwnedByTenantTokens resolvem display_name e UUID com segurança', () => {
  const bpTokens = buildTenantInstanceTokenSet(burguerPlusRawInstances);
  const mockResolveId = (nameOrId) => (nameOrId === 'Android' ? BP_ANDROID_INSTANCE_ID : null);

  assert.equal(
    extractExplicitContactInstanceId({ id: `abc_${BP_IPHONE_INSTANCE_ID}`, instance_id: BP_ANDROID_INSTANCE_ID }),
    BP_IPHONE_INSTANCE_ID
  );
  assert.equal(
    extractExplicitContactInstanceId({ id: 'abc_default', instance_id: 'default' }),
    null
  );
  assert.equal(
    isInstanceOwnedByTenantTokens('Android', bpTokens, mockResolveId),
    true
  );
  assert.equal(
    isInstanceOwnedByTenantTokens('Ronaldo-Web', bpTokens, mockResolveId),
    false
  );

  // Rascunho temporário de vCard (temp_<timestamp>) não deve ser confundido com sufixo de instância
  assert.equal(
    extractExplicitContactInstanceId({ id: 'temp_1797031576325' }),
    null
  );
  assert.equal(
    isContactValidForActiveTenant(
      { id: 'temp_1797031576325', phone: '5511999990000' },
      { activeTenantId: BURGUER_PLUS_TENANT_ID, validTenantInstanceTokens: bpTokens }
    ),
    true
  );
});

