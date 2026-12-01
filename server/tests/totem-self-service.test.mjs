import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBotRoutingPrompt,
  resolveBotDomainCapabilities
} from '../src/automation-worker/domain-capabilities.js';
import {
  buildConfiguratorUrl,
  calculateUnitBreakdownFromCatalog,
  canonicalizeColorParam,
  canonicalizeModelParam,
  createTotemOrder,
  quoteShipping,
  quoteTotemAndShare,
  syncTotemProCatalogToRag
} from '../src/automation-worker/totem-pro-integration.js';

const MOCK_CATALOG = {
  source: 'test_appwrite_catalog',
  cabinetModels: [
    {
      id: 'cabinet-wall',
      slug: 'cabinet-wall',
      name: 'Gabinete de Parede',
      basePriceCents: 120000,
      pixPriceCents: 99000,
      active: true
    },
    {
      id: 'cabinet-floor',
      slug: 'cabinet-floor',
      name: 'Gabinete de Piso',
      basePriceCents: 219000,
      pixPriceCents: 179000,
      active: true
    }
  ],
  colors: [
    { id: 'color-white', slug: 'color-white', name: 'Branco', priceAdjustmentCents: 0, active: true },
    { id: 'color-black', slug: 'color-black', name: 'Preto', priceAdjustmentCents: 18000, active: true },
    { id: 'color-black-white', slug: 'color-black-white', name: 'Black White', priceAdjustmentCents: 12000, active: true }
  ],
  monitors: [
    {
      id: 'kit-all-in-one',
      displayName: 'Kit All-in-One 21.5"',
      isKit: true,
      priceAdjustmentCents: 350000,
      kitItems: [{ id: 'cpu', name: 'All-in-One Touch 21.5"', priceCents: 350000, selected: true }],
      active: true
    }
  ],
  printers: [],
  barcodeReaders: []
};

test('resolveBotDomainCapabilities activates 24/7 Self-Service and Totem Pro tools for X-Point without leaking food mode', () => {
  const xpointCaps = resolveBotDomainCapabilities({
    botSettings: { name: 'Qualificador de Leads / SDR', enabled_endpoints: ['cep'] },
    companySettings: {
      selectedCategory: 'software',
      documentationLink: 'https://totem.xpointsolucoes.com.br',
      horarios_estrutura: [{ dia: 'Segunda-feira', aberto: true, periodos: [{ inicio: '08:00', fim: '19:00' }] }]
    }
  });

  assert.equal(xpointCaps.isExplicitNonFoodCategory, true);
  assert.equal(xpointCaps.is24x7SelfServiceAi, true);
  assert.equal(xpointCaps.allowTotemProTools, true);
  assert.equal(xpointCaps.totemSiteUrl, 'https://totem.xpointsolucoes.com.br');
  assert.equal(xpointCaps.allowFoodMenuPrompt, false);

  const restaurantCaps = resolveBotDomainCapabilities({
    botSettings: { name: 'Luna Pedido', enabled_endpoints: ['cardapio', 'pedido'] },
    companySettings: { selectedCategory: 'gastronomia', link_cardapio: 'https://www.burguerplus.com.br' },
    specialistRole: 'order'
  });

  assert.equal(restaurantCaps.is24x7SelfServiceAi, false);
  assert.equal(restaurantCaps.allowTotemProTools, false);
  assert.equal(restaurantCaps.allowFoodMenuPrompt, true);
});

test('buildBotRoutingPrompt separates B2B Totem Pro routing from restaurant rules cleanly', () => {
  const candidates = [
    { id: 'sdr-1', name: 'Qualificador de Leads / SDR', description: 'Qualifica primeiro contato B2B' },
    { id: 'closer-1', name: 'Closer de Vendas', description: 'Orçamentos, preços, frete, links e pedidos' }
  ];

  const b2bPrompt = buildBotRoutingPrompt({
    candidates,
    textMessage: 'Quanto custa o gabinete de piso?',
    companySettings: { selectedCategory: 'software', documentationLink: 'https://totem.xpointsolucoes.com.br' },
    outputMode: 'id_only'
  });

  assert.ok(b2bPrompt.includes('Autoatendimento Comercial B2B / Totem Pro 24/7'));
  assert.ok(b2bPrompt.includes('Closer de Vendas'));
  assert.equal(b2bPrompt.includes('Plus Bacon'), false);
  assert.equal(b2bPrompt.includes('Luna Menu'), false);

  const foodPrompt = buildBotRoutingPrompt({
    candidates: [{ id: 'menu-1', name: 'Luna Menu', description: 'Cardápio' }],
    textMessage: 'Quero ver os sabores',
    companySettings: { selectedCategory: 'gastronomia' },
    outputMode: 'json'
  });
  assert.ok(foodPrompt.includes('Luna Menu'));
  assert.ok(foodPrompt.includes('"agentId"'));
});

test('totem-pro-integration slug resolution, price breakdown, fallback quote + share + order + RAG sync work end-to-end', async () => {
  assert.equal(canonicalizeModelParam('gabinete de balcao'), 'cabinet-countertop');
  assert.equal(canonicalizeModelParam('totem piso chao'), 'cabinet-floor');
  assert.equal(canonicalizeColorParam('preto com branco'), 'color-black-white');
  assert.equal(
    buildConfiguratorUrl({ modelQuery: 'piso', colorQuery: 'preto', step: 2 }),
    'https://totem.xpointsolucoes.com.br/monte-seu-totem?modelo=cabinet-floor&etapa=2&cor=color-black'
  );

  const unit = calculateUnitBreakdownFromCatalog({
    model: MOCK_CATALOG.cabinetModels[1],
    color: MOCK_CATALOG.colors[1],
    includeAssemblyService: true
  });
  // 179000 + 18000 + 99900 = 296900 cents (R$ 2.969,00 PIX)
  assert.equal(unit.unitPixCents, 296900);
  assert.equal(unit.card1xTotalCents, Math.ceil(296900 / 0.95));

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/api/integrations/ai-concierge')) {
      return new Response('Not Found', { status: 404 });
    }
    if (u.includes('/api/integrations/ai-knowledge')) {
      return new Response('Not Found', { status: 404 });
    }
    if (u.includes('/api/catalog')) {
      return new Response(JSON.stringify({ ok: true, source: 'mock', data: MOCK_CATALOG }), { status: 200 });
    }
    if (u.includes('/api/shipping/quote')) {
      return new Response(JSON.stringify({
        ok: true,
        destination: { city: 'Taboão da Serra', state: 'SP' },
        quotes: [{ id: 'correios_sedex', carrier: 'Correios', name: 'SEDEX', priceCents: 6500, deliveryDaysMin: 2, deliveryDaysMax: 3, isAvailable: true }]
      }), { status: 200 });
    }
    if (u.includes('/api/carts/share')) {
      return new Response(JSON.stringify({
        ok: true,
        shareCode: 'MNT-XYZ999',
        shareUrl: 'https://totem.xpointsolucoes.com.br/montagem/MNT-XYZ999'
      }), { status: 201 });
    }
    if (u.includes('/api/checkout/order')) {
      const parsed = JSON.parse(init.body || '{}');
      assert.equal(parsed.shippingOptionId, 'correios_sedex');
      return new Response(JSON.stringify({
        ok: true,
        order: {
          id: 'ord_live_1',
          orderNumber: 'TOT-2026-ABCDEF',
          status: 'awaiting_payment',
          totalCents: 203500,
          shippingMethod: { name: 'SEDEX' },
          payment: { method: 'pix', pixCode: '000201PIXCODE', statusToken: 'tok_abc' }
        }
      }), { status: 201 });
    }
    throw new Error(`Unexpected URL in mockFetch: ${u}`);
  };

  const ship = await quoteShipping({ cep: '06754-160', modelQuery: 'piso', fetchImpl: mockFetch });
  assert.equal(ship.ok, true);
  assert.equal(ship.opcoes_frete[0].id, 'correios_sedex');

  const quote = await quoteTotemAndShare({
    modelQuery: 'piso',
    colorQuery: 'preto',
    cep: '06754160',
    fetchImpl: mockFetch
  });
  assert.equal(quote.ok, true);
  assert.equal(quote.pricing.unitPixCents, 197000);
  assert.equal(quote.pricing.totalPixWithShippingCents, 203500);
  assert.equal(quote.links.shareUrl, 'https://totem.xpointsolucoes.com.br/montagem/MNT-XYZ999');

  const order = await createTotemOrder({
    payload: {
      nome: 'Ronaldo Teste',
      email: 'ronaldo@xpoint.com.br',
      whatsapp: '11975960999',
      cpf_cnpj: '12345678909',
      cep: '06754160',
      rua: 'Praca Miguel Ortega',
      numero: '340',
      bairro: 'Parque Assuncao',
      cidade: 'Taboao da Serra',
      estado: 'SP',
      modelo: 'piso',
      cor: 'preto',
      metodo_pagamento: 'pix'
    },
    fetchImpl: mockFetch
  });
  assert.equal(order.ok, true);
  assert.equal(order.orderNumber, 'TOT-2026-ABCDEF');
  assert.equal(order.pixCode, '000201PIXCODE');
  assert.ok(order.trackingUrl.includes('/checkout/retorno?orderId=ord_live_1&token=tok_abc'));

  // Test RAG sync Supabase schema
  const insertedDocs = [];
  const insertedChunks = [];
  const mockSupabase = {
    from(table) {
      return {
        select() {
          return {
            eq: async () => ({ data: [] })
          };
        },
        delete() {
          return { in: () => ({ eq: async () => ({ error: null }) }) };
        },
        insert(rows) {
          if (table === 'knowledge_documents') {
            insertedDocs.push(...rows);
            return { select: () => ({ single: async () => ({ data: { id: 'doc-totem-1' }, error: null }) }) };
          }
          if (table === 'knowledge_chunks') {
            insertedChunks.push(...rows);
            return Promise.resolve({ error: null });
          }
          return Promise.resolve({ error: null });
        },
        update(patch) {
          return { eq: () => ({ eq: async () => {
            if (insertedDocs[0]) Object.assign(insertedDocs[0], patch);
            return { error: null };
          } }) };
        }
      };
    }
  };

  const syncRes = await syncTotemProCatalogToRag({
    supabase: mockSupabase,
    tenantId: '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21',
    generateEmbeddingsFn: async () => new Array(384).fill(0.01),
    fetchImpl: mockFetch
  });

  assert.equal(syncRes.ok, true);
  assert.equal(insertedDocs[0].name, 'Catálogo Oficial Totem Pro — X-Point Soluções (Site Ao Vivo)');
  assert.equal(insertedDocs[0].type, 'text/markdown');
  assert.equal(insertedDocs[0].status, 'ready');
  assert.ok(insertedChunks.length >= 1);
  assert.equal(insertedChunks[0].metadata.source, 'totem_pro_catalog_sync');
});
