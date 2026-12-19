import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifyTechCommercialIntent,
  buildMultiSolutionSdrDirective
} from '../src/automation-worker/domain-capabilities.js';

import {
  sanitizeTotemRagChunksForPrompt,
  validateTotemResponseAgainstLedger,
  createTotemVerificationLedger
} from '../src/automation-worker/totem-price-firewall.js';

test('X-Point SDR — classifyTechCommercialIntent detects broad "Vim pelo site e quero conhecer as soluções da X-Point" vs specific Totem hardware vs Software ERP', () => {
  // 1. Caso real Uprofeta: "Olá! Vim pelo site e quero conhecer as soluções da X-Point."
  assert.equal(
    classifyTechCommercialIntent('Olá! Vim pelo site e quero conhecer as soluções da X-Point.', ''),
    'broad_solutions_discovery'
  );

  // 2. Pergunta ampla sobre automação para restaurante / balada / açaiteria
  assert.equal(
    classifyTechCommercialIntent('Boa tarde, tenho uma hamburgueria e quero conhecer os sistemas de vocês', ''),
    'software_erp_specific'
  );
  assert.equal(
    classifyTechCommercialIntent('Vocês atendem balada, churrascaria e açaiteria com PDV e comanda?', ''),
    'software_erp_specific'
  );

  // 3. Lead específico de Totem / Gabinete CNC / Configurador 3D
  assert.equal(
    classifyTechCommercialIntent('Quero orçamento de um totem de autoatendimento de piso com kit completo', ''),
    'totem_hardware_specific'
  );
  assert.equal(
    classifyTechCommercialIntent('Qual o valor só do gabinete de parede em MDF?', ''),
    'totem_hardware_specific'
  );

  // 4. Diretiva SDR para descoberta ampla exige qualificação consultiva, URL xpointsolucoes.com.br e proíbe pular direto para Parede/Balcão/Piso
  const directive = buildMultiSolutionSdrDirective({
    intent: 'broad_solutions_discovery',
    institutionalUrl: 'https://xpointsolucoes.com.br',
    totemSiteUrl: 'https://totem.xpointsolucoes.com.br'
  });
  assert.match(directive, /https:\/\/xpointsolucoes\.com\.br/i);
  assert.match(directive, /PROIBIÇÃO ESTRITA NESTE PRIMEIRO CONTATO AMPLO/i);
  assert.match(directive, /Parede, Balcão ou Piso/i);
  assert.match(directive, /25 anos/i);
});

test('X-Point RAG & Firewall — sanitizeTotemRagChunksForPrompt preserves ERP DataDivas canonical chunks while still blocking restaurant PDV receipt noise', () => {
  const chunks = [
    {
      content: 'O ERP DataDivas da X-Point Soluções integra PDV, Atendimento de Mesa, Delivery, Fiscal e KDS.',
      metadata: { source: 'xpoint_official_website_rag', canonical: true }
    },
    {
      content: 'O DataDivas funciona integrado ao App Garçom nas maquininhas Stone e Rede.',
      metadata: { source: 'manual_doc', canonical: false }
    },
    {
      content: '⭐Segue seu pedido⭐\nPedido N°: 14440\n1 Feijoada Media R$ 78,00\n-DataDivas',
      metadata: { source: 'auto-rag-trainer', canonical: false }
    }
  ];

  const sanitized = sanitizeTotemRagChunksForPrompt(chunks);
  assert.equal(sanitized.length, 2);
  assert.match(sanitized[0].content, /ERP DataDivas/);
  assert.match(sanitized[1].content, /DataDivas funciona integrado ao App Garçom/);
});

test('X-Point Firewall — validateTotemResponseAgainstLedger allows official monthly SaaS software plan prices (/mês) when authorized while blocking unverified Totem cabinet prices', () => {
  const ledger = createTotemVerificationLedger();

  // Resposta sobre planos mensais de software (R$ 99,00/mês, R$ 399,00/mês, R$ 599,00/mês) com autorização explícita de planos SaaS
  const saasPlanCheck = validateTotemResponseAgainstLedger({
    text: 'Nossos planos de software com o ERP DataDivas começam a partir de R$ 99,00/mês no Plano Básico, R$ 399,00/mês no Intermediário e R$ 599,00/mês no Premium.',
    ledger,
    authorizedRecurringPlanCents: [9900, 39900, 59900]
  });
  assert.equal(saasPlanCheck.ok, true);

  // Resposta tentando chutar preço de gabinete/totem (ex: R$ 2.499,00) sem chamar API ao vivo continua 100% bloqueada!
  const unverifiedTotemCheck = validateTotemResponseAgainstLedger({
    text: 'O gabinete de piso do totem fica em R$ 2.499,00.',
    ledger,
    authorizedRecurringPlanCents: [9900, 39900, 59900]
  });
  assert.equal(unverifiedTotemCheck.ok, false);
});
