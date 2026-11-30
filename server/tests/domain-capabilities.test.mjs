import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isExplicitNonFoodCategory,
  resolveBotDomainCapabilities
} from '../src/automation-worker/domain-capabilities.js';

test('X-Point Soluções (software) blocks GastroFood menu/order/tracking leakage even if bot has legacy endpoints', () => {
  const caps = resolveBotDomainCapabilities({
    botSettings: {
      id: '000b0958-4441-4275-92ee-99c1057e9f90',
      name: 'Qualificador de Leads / SDR',
      enabled_endpoints: ['cardapio', 'adicionais', 'cep', 'cliente', 'cadastro', 'pix', 'pedido', 'status']
    },
    companySettings: {
      selectedCategory: 'software',
      link_cardapio: 'https://www.burguerplus.com.br',
      cardapio_json_url: 'https://service.xpointsolucoes.com.br/legacy'
    },
    specialistRole: 'unified'
  });

  assert.equal(isExplicitNonFoodCategory({ selectedCategory: 'software' }), true);
  assert.equal(caps.isExplicitNonFoodCategory, true);
  assert.equal(caps.effectiveLinkCardapio, '');
  assert.equal(caps.allowFoodMenuPrompt, false);
  assert.equal(caps.allowOrderStateMachine, false);
  assert.equal(caps.allowOrderTrackingGuidelines, false);
  assert.equal(caps.allowRealtimeOrderDraft, false);
  assert.equal(caps.shouldSyncCardapio, false);
  assert.equal(caps.shouldExcludeGastrofoodAutoHealRag, true);
  assert.deepEqual(caps.effectiveEnabledEndpoints, ['cep', 'cliente', 'cadastro']);
});

test('General CRM bot without food category and with empty endpoints disables food prompts cleanly', () => {
  const caps = resolveBotDomainCapabilities({
    botSettings: {
      id: '7303166c-25e0-4105-b737-2ecaa334027d',
      name: 'Comercial Core',
      enabled_endpoints: []
    },
    companySettings: {
      selectedCategory: '',
      link_cardapio: ''
    },
    specialistRole: 'unified'
  });

  assert.equal(caps.hasFoodTenantSignals, false);
  assert.equal(caps.allowFoodMenuPrompt, false);
  assert.equal(caps.allowOrderStateMachine, false);
  assert.equal(caps.allowOrderTrackingGuidelines, false);
  assert.equal(caps.effectiveLinkCardapio, '');
  assert.deepEqual(caps.effectiveEnabledEndpoints, []);
});

test('Burguer Plus (gastronomia) preserves full menu, reception link, and order state machine capabilities', () => {
  const companySettings = {
    selectedCategory: 'gastronomia',
    link_cardapio: 'https://www.burguerplus.com.br/',
    cardapio_json_url: 'https://service.xpointsolucoes.com.br:8443/cardapio'
  };

  const reception = resolveBotDomainCapabilities({
    botSettings: { id: 'ce77', name: 'Luna Recepção', enabled_endpoints: [] },
    companySettings,
    specialistRole: 'reception'
  });
  assert.equal(reception.effectiveLinkCardapio, 'https://www.burguerplus.com.br');
  assert.equal(reception.allowFoodMenuPrompt, false);
  assert.equal(reception.allowOrderStateMachine, false);
  assert.equal(reception.allowOrderTrackingGuidelines, true);
  assert.equal(reception.shouldSyncCardapio, true);

  const menu = resolveBotDomainCapabilities({
    botSettings: { id: 'f29e', name: 'Luna Menu', enabled_endpoints: ['cardapio', 'adicionais'] },
    companySettings,
    specialistRole: 'menu'
  });
  assert.equal(menu.allowFoodMenuPrompt, true);
  assert.equal(menu.allowOrderStateMachine, false);
  assert.equal(menu.effectiveLinkCardapio, 'https://www.burguerplus.com.br');

  const pedido = resolveBotDomainCapabilities({
    botSettings: {
      id: 'd233db28-cf3a-494b-91f9-f0e258e6bb88',
      name: 'Luna Pedido',
      enabled_endpoints: ['cardapio', 'adicionais', 'cep', 'cliente', 'cadastro', 'pix', 'pedido', 'status']
    },
    companySettings,
    specialistRole: 'order'
  });
  assert.equal(pedido.allowFoodMenuPrompt, true);
  assert.equal(pedido.allowOrderStateMachine, true);
  assert.equal(pedido.allowRealtimeOrderDraft, true);
  assert.equal(pedido.shouldExcludeGastrofoodAutoHealRag, false);
});
