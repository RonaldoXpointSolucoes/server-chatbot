import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFailClosedTotemFallback,
  createTotemVerificationLedger,
  extractMonetaryAmountsFromText,
  extractPixReferencesFromText,
  parseBrazilianCurrencyToCents,
  sanitizeTotemRagChunksForPrompt,
  validateTotemResponseAgainstLedger
} from '../src/automation-worker/totem-price-firewall.js';

const MOCK_LIVE_CATALOG_TOOL_RESULT = {
  ok: true,
  liveVerified: true,
  fonte: 'appwrite_database',
  modelos: [
    {
      id: 'cabinet-wall',
      slug: 'cabinet-wall',
      nome: 'Gabinete de Parede',
      pix_valor_cents: 99000,
      cartao_1x_cents: 104211,
      cartao_10x_total_cents: 125731,
      cartao_10x_parcela_cents: 12573
    },
    {
      id: 'cabinet-countertop',
      slug: 'cabinet-countertop',
      nome: 'Gabinete de Balcão',
      pix_valor_cents: 110000,
      cartao_1x_cents: 115790,
      cartao_10x_total_cents: 139701,
      cartao_10x_parcela_cents: 13970
    },
    {
      id: 'cabinet-floor',
      slug: 'cabinet-floor',
      nome: 'Gabinete de Piso',
      pix_valor_cents: 179000,
      cartao_1x_cents: 188422,
      cartao_10x_total_cents: 227331,
      cartao_10x_parcela_cents: 22733
    }
  ],
  cores: [
    { id: 'color-white', slug: 'color-white', nome: 'Branco TX', acrescimo_cents: 0 },
    { id: 'color-black', slug: 'color-black', nome: 'Preto TX', acrescimo_cents: 18000 },
    { id: 'color-black-white', slug: 'color-black-white', nome: 'Black & White', acrescimo_cents: 12000 }
  ],
  kits_de_hardware_completos: [
    {
      id: 'kit-grasep-215-i7',
      nome: 'Kit de Montagem — All-in-One Grasep 21,5" Touch Core i7',
      acrescimo_cents: 379300,
      itens: [
        { id: 'kit-monitor-grasep-dai25t', name: 'PC All-in-One Grasep 21,5"', priceCents: 298000, paused: false },
        { id: 'KIT-IMP-001', name: 'IMPRESSORA PDV - VT-8360', priceCents: 45000, paused: false },
        { id: 'KIT-COOL-002', name: 'Cooler Ventoinha 120x120', priceCents: 9200, paused: false }
      ]
    }
  ],
  servico_montagem_fabrica_cents: 99900,
  taxas_especiais_cnc: [
    { id: 'custom_printer_cutout', priceCents: 15000 },
    { id: 'custom_cnc_project', priceCents: 85000 }
  ]
};

const MOCK_LIVE_QUOTE_WITHOUT_PRINTER = {
  ok: true,
  liveVerified: true,
  source: 'appwrite_live',
  configuration: {
    model: { id: 'cabinet-wall', name: 'Gabinete de Parede' },
    color: { id: 'color-white', name: 'Branco TX' },
    isKit: true,
    shipsDisassembled: true,
    includeAssemblyService: false
  },
  kitDetails: {
    totalHardwareCents: 334300,
    includedItems: [
      { id: 'kit-monitor-grasep-dai25t', name: 'PC All-in-One Grasep 21,5"', priceCents: 298000 }
    ],
    removedItems: [
      { id: 'KIT-IMP-001', name: 'IMPRESSORA PDV - VT-8360', priceCents: 45000 }
    ]
  },
  pricing: {
    cabinetPixCents: 99000,
    colorAdjustmentCents: 0,
    kitHardwareCents: 334300,
    assemblyServiceCents: 0,
    unitPixCents: 433300,
    subtotalPixCents: 433300,
    subtotalCard1xCents: 456106,
    subtotalCard10xInstallmentCents: 55029,
    shippingCents: 0,
    totalPixWithShippingCents: 433300,
    allowedPricesCents: [0, 99000, 298000, 45000, 334300, 433300, 456106, 55029, 99900]
  }
};

test('parseBrazilianCurrencyToCents parses PT-BR and shorthand integers accurately', () => {
  assert.equal(parseBrazilianCurrencyToCents('2.499,00'), 249900);
  assert.equal(parseBrazilianCurrencyToCents('990,00'), 99000);
  assert.equal(parseBrazilianCurrencyToCents('990'), 99000);
  assert.equal(parseBrazilianCurrencyToCents('4.783,00'), 478300);
  assert.equal(parseBrazilianCurrencyToCents('125,73'), 12573);
  assert.equal(parseBrazilianCurrencyToCents('0,00'), 0);
});

test('extractMonetaryAmountsFromText ignores dimensions, hours, CEPs and catches hidden prices', () => {
  const specsOnly =
    'O Gabinete de Parede em MDF 15mm tem tela de 21,5 polegadas, furação VESA 100x100, impressora 80mm, RAM 16GB, SSD 128GB, CEP 40261065, pagamento até 09h30 e 50% de sinal em até 10x no cartão.';
  assert.deepEqual(extractMonetaryAmountsFromText(specsOnly), []);

  const explicitAndImplicit =
    'O valor fica em R$ 2.499,00 à vista ou 10x de 125,73, e o adicional custa 150 reais.';
  const extracted = extractMonetaryAmountsFromText(explicitAndImplicit).map((m) => m.cents);
  assert.deepEqual(extracted, [249900, 12573, 15000]);
});

test('Firewall BLOCKS hallucinated R$ 2.499,00 when no tool was called or even when catalog tool WAS called', () => {
  const hallucinatedMsg =
    'O valor desse conjunto completo com o gabinete de parede + monitor fica em R$ 2.499,00 à vista no PIX ou em até 10x no cartão de crédito.';

  const emptyLedger = createTotemVerificationLedger();
  const blockNoTool = validateTotemResponseAgainstLedger({ text: hallucinatedMsg, ledger: emptyLedger });
  assert.equal(blockNoTool.ok, false);
  assert.ok(blockNoTool.violations.some((v) => v.code === 'NO_LIVE_PRICE_VALIDATION'));

  const catalogLedger = createTotemVerificationLedger();
  catalogLedger.recordToolResult('Consultar_catalogo_totem', MOCK_LIVE_CATALOG_TOOL_RESULT);
  const blockWithCatalog = validateTotemResponseAgainstLedger({ text: hallucinatedMsg, ledger: catalogLedger });
  assert.equal(blockWithCatalog.ok, false);
  assert.ok(blockWithCatalog.violations.some((v) => v.code === 'UNVERIFIED_PRICE_AMOUNT'));
  assert.deepEqual(blockWithCatalog.unverifiedAmountsCents, [249900]);
});

test('Firewall BLOCKS any PIX key or EMV code unless returned by Criar_pedido_totem or Consultar_pedido_totem', () => {
  const catalogLedger = createTotemVerificationLedger();
  catalogLedger.recordToolResult('Consultar_catalogo_totem', MOCK_LIVE_CATALOG_TOOL_RESULT);

  // Payment option mention WITHOUT exposing any key is allowed
  const okOptionMsg = 'O Gabinete de Parede Branco custa R$ 990,00 no PIX ou 10x de R$ 125,73 no cartão.';
  assert.equal(validateTotemResponseAgainstLedger({ text: okOptionMsg, ledger: catalogLedger }).ok, true);

  // Value mention under "PIX:" ("PIX: R$ 990,00") is allowed once verified in ledger; key disclosure stays blocked
  const pixPriceLabelMsg = 'Resumo do seu orçamento:\n• PIX: R$ 990,00 à vista\n• Cartão 1x: R$ 1.042,11';
  assert.equal(validateTotemResponseAgainstLedger({ text: pixPriceLabelMsg, ledger: catalogLedger }).ok, true);

  // Customer CNPJ mentioned alongside PIX payment option wording elsewhere in the message is allowed
  const clientCnpjWithPixMsg = 'Anotei seu CNPJ 50.304.377/0001-02 para o faturamento! O Gabinete de Parede custa R$ 990,00 no PIX.';
  assert.equal(validateTotemResponseAgainstLedger({ text: clientCnpjWithPixMsg, ledger: catalogLedger }).ok, true);

  // Static leaked UUID PIX key from Playbook -> BLOCKED!
  const leakedStaticKeyMsg = 'Para fechar, pague R$ 990,00 na chave PIX 194dc499-e284-4249-9ecc-9182440e3edf (Banco Cora).';
  const resUuid = validateTotemResponseAgainstLedger({ text: leakedStaticKeyMsg, ledger: catalogLedger });
  assert.equal(resUuid.ok, false);
  assert.ok(resUuid.violations.some((v) => v.code === 'UNVERIFIED_PIX_KEY'));

  // Static CNPJ PIX key -> BLOCKED!
  const leakedCnpjKeyMsg = 'Você pode transferir via chave PIX CNPJ 35.912.495/0001-00.';
  const resCnpj = validateTotemResponseAgainstLedger({ text: leakedCnpjKeyMsg, ledger: catalogLedger });
  assert.equal(resCnpj.ok, false);
  assert.ok(resCnpj.violations.some((v) => v.code === 'UNVERIFIED_PIX_KEY'));

  // Verified order EMV PIX code returned live by Criar_pedido_totem -> ALLOWED when exact, BLOCKED if tampered!
  const realPixEmv =
    '00020101021226820014br.gov.bcb.pix2560pix-qr.mercadopago.com/instore/o/v2/abc12345678905204000053039865802BR5910XPOINT6009SAOPAULO6304ABCD';
  catalogLedger.recordToolResult('Criar_pedido_totem', {
    ok: true,
    liveVerified: true,
    totalCents: 478300,
    shippingCents: 0,
    pixCode: realPixEmv
  });
  const okOrderMsg = `Pedido confirmado! Total R$ 4.783,00.\nPIX Copia e Cola:\n${realPixEmv}`;
  assert.equal(validateTotemResponseAgainstLedger({ text: okOrderMsg, ledger: catalogLedger }).ok, true);

  const tamperedOrderMsg = `Pedido confirmado! PIX Copia e Cola:\n${realPixEmv.replace('ABCD', 'WXYZ')}`;
  assert.equal(validateTotemResponseAgainstLedger({ text: tamperedOrderMsg, ledger: catalogLedger }).ok, false);
});

test('Firewall validates custom kit quote (Parede Branco + Kit sem impressora = R$ 4.333,00) & disassembled/assembly rules', () => {
  const ledger = createTotemVerificationLedger();
  ledger.recordToolResult('Gerar_configuracao_totem', MOCK_LIVE_QUOTE_WITHOUT_PRINTER);

  const customMsg =
    'Removendo a impressora térmica (R$ 450,00), o Gabinete de Parede Branco (R$ 990,00) + Kit parcial (R$ 3.343,00) fica R$ 4.333,00 no PIX — vai tudo desmontado na caixa. Se quiser ele 100% montado e testado de fábrica, soma R$ 999,00 do serviço de montagem.';
  const valid = validateTotemResponseAgainstLedger({ text: customMsg, ledger });
  assert.equal(valid.ok, true);

  const tamperedMsg =
    'Removendo a impressora fica R$ 3.900,00 no PIX.';
  const invalid = validateTotemResponseAgainstLedger({ text: tamperedMsg, ledger });
  assert.equal(invalid.ok, false);
  assert.deepEqual(invalid.unverifiedAmountsCents, [390000]);
});

test('Failed live API tool calls NEVER authorize any price or PIX, and fail-closed fallback stays 100% clean', () => {
  const ledger = createTotemVerificationLedger();
  ledger.recordToolResult('Consultar_catalogo_totem', {
    ok: false,
    liveVerified: false,
    erro: 'Timeout site oficial'
  });
  ledger.recordToolResult('Gerar_configuracao_totem', {
    ok: false,
    erro: 'HTTP 503'
  });

  assert.equal(ledger.verifiedLiveCalls, 0);
  const priceDuringOutage = 'O Gabinete de Parede custa R$ 990,00 no PIX.';
  assert.equal(validateTotemResponseAgainstLedger({ text: priceDuringOutage, ledger }).ok, false);

  const safeFallback = buildFailClosedTotemFallback({
    userMessage: 'Quanto custa o gabinete com tela 21.5?',
    hasActiveSession: true
  });
  assert.equal(extractMonetaryAmountsFromText(safeFallback).length, 0);
  assert.equal(extractPixReferencesFromText(safeFallback).length, 0);
  assert.equal(safeFallback.includes('/monte-seu-totem'), false);
  assert.equal(/seja\s+(?:muito\s+)?bem[- ]vind/i.test(safeFallback), false);
});

test('sanitizeTotemRagChunksForPrompt strips static PIX keys and obsolete AITEK/off-domain pricing chunks', () => {
  const dirtyChunks = [
    {
      document_name: 'Playbook & Conhecimento — Caixa Comercial X-Point',
      content: 'Chave PIX Oficial: 194dc499-e284-4249-9ecc-9182440e3edf (Banco Cora, Xpoint St.). Despacho no dia útil seguinte.'
    },
    {
      document_name: 'Auto-Aprendizado Dinâmico (Conversas)',
      content: 'O totem monitor AITEK 24 polegadas custa R$6.900,00 e o AITEK 24 ALL IN ONE R$ 6.300,00.'
    },
    {
      document_name: 'Auto-Aprendizado Dinâmico (Conversas)',
      content: 'A vaga de Garçom oferece salário bruto entre R$2.900 e R$3.100.'
    },
    {
      document_name: 'Catálogo Oficial Totem Pro — X-Point Soluções (Site Ao Vivo)',
      content: 'Gabinete em MDF 15mm MaDeFibra BP com furação universal VESA 75/100 e corte CNC.'
    }
  ];

  const cleaned = sanitizeTotemRagChunksForPrompt(dirtyChunks);
  assert.equal(cleaned.some((c) => c.content.includes('194dc499')), false);
  assert.equal(cleaned.some((c) => c.content.includes('6.900')), false);
  assert.equal(cleaned.some((c) => c.content.includes('Garçom')), false);
  assert.ok(cleaned.some((c) => c.content.includes('VESA 75/100')));
});
