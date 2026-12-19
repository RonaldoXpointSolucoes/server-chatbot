import test from 'node:test';
import assert from 'node:assert/strict';

import {
  extractGastrofoodPromoPrice,
  resolveGastrofoodEffectivePrice,
  applyGastrofoodPromotionsToProducts,
  applyGastrofoodPromotionsToSteps,
  extractGastrofoodProductUuidFromUrlOrText,
  extractAllGastrofoodProductUuidsFromText,
  parseGastrofoodStepsResponse,
  searchCatalogAndSubitems,
  formatStepsForAITool,
  buildOfficialGastrofoodFinalizePayload,
  computeStepOptionsPricingAndBuildCustomItems,
  formatGastrofoodRagPriceLine,
  buildGastrofoodPriceText
} from '../src/automation-worker/gastrofood-menu-helper.js';
import {
  fetchGastrofoodActivePromotions,
  applyGastrofoodPromotionOverlayToCache,
  seedGastrofoodBasePrices,
  detectGastrofoodPriceContestation,
  extractCitedPriceFromText,
  verifyGastrofoodLivePrice,
  buildGastrofoodLivePromoVerificationNote,
  buildGastrofoodPromotionsBatchUrl,
  buildGastrofoodProductLiveUrl,
  parseGastrofoodPromotionRows,
  persistGastrofoodPromotionSnapshot,
  getGastrofoodPromoTtlMs,
  resolveGastrofoodApiOrigin,
  GASTROFOOD_PROMO_BASE_URL,
  __resetGastrofoodPromotionsStateForTests
} from '../src/automation-worker/gastrofood-promotions.js';
import { gastrofoodCache } from '../src/automation-worker/gastrofood-cache.js';
import { normalizeUrlsInText } from '../src/flow-runtime/url-helper.js';
import { resolveBotDomainCapabilities } from '../src/automation-worker/domain-capabilities.js';

const BURGUER_PLUS_STORE_ID = '6D0187D9-E905-4479-AB15-B908F0222607';
const HAYASHI_STORE_ID = 'BEC78957-2EFD-4DE9-A4B2-A267ECDBE3A8';
const PLUS_MEGA_ID = '75B03D61-FEF8-4001-88B7-E8E76FB5E4DC';
const PLUS_SALADA_ID = '02A4DCC8-0355-4547-A1AE-F52793B060F4';
const COSTELA_ID = 'BD37751F-AE4E-4D7A-B764-DCDD98B941DF';
const LANCHES_GROUP_ID = '4E7B2DA5-1111-4222-8333-944455556666';
const BACON_OPT_ID = 'A1B2C3D4-0000-4000-8000-00000000BAC0';
const CHEDDAR_OPT_ID = 'A1B2C3D4-0000-4000-8000-0000000CEDA0';
const ADICIONAIS_STEP_ID = 'C0FFEE00-1234-4567-89AB-CDEF00000001';

const LIVE_DISABLED = process.env.SKIP_LIVE_GASTROFOOD_TESTS === '1';

function buildBaseCatalog() {
  return {
    grupos: [{ id: LANCHES_GROUP_ID, descricao: 'Lanches', ativo: true }],
    produtos: [
      { id: PLUS_MEGA_ID, grupo_id: LANCHES_GROUP_ID, codigo: '37', codigo_pdv: '47', name: 'Plus Mega', description: 'Burger duplo', price: 42, ativo: true },
      { id: PLUS_SALADA_ID, grupo_id: LANCHES_GROUP_ID, codigo: '12', codigo_pdv: '22', name: 'Lanche - Plus Salada', description: 'Burger com salada', price: 30, ativo: true },
      { id: COSTELA_ID, grupo_id: LANCHES_GROUP_ID, codigo: '50', codigo_pdv: '60', name: 'Costela Burguer', description: 'Costela', price: 65, ativo: true }
    ]
  };
}

function buildPromoMap(entries) {
  return new Map(entries.map(([id, basePrice, promoPrice, name = '']) => [id.toUpperCase(), { productId: id.toUpperCase(), basePrice, promoPrice, name }]));
}

function buildAdicionaisSteps(productId) {
  return [{
    id: `${ADICIONAIS_STEP_ID}_${productId}`,
    raw_passo_id: ADICIONAIS_STEP_ID,
    produto_id: productId,
    pergunta: 'Adicionais',
    qtd_min: 0,
    qtd_max: 5,
    qtd_free: 0,
    numero_passo: 1,
    tipo_calc_custom: 0,
    obrigatorio: false,
    ativo: true,
    status: 1,
    opcoes: [
      { id: `${BACON_OPT_ID}_${ADICIONAIS_STEP_ID}_${productId}`, raw_opcao_id: BACON_OPT_ID, produto_opcao_id: BACON_OPT_ID, passo_id: `${ADICIONAIS_STEP_ID}_${productId}`, codigo: '901', codigo_pdv: '901', descricao: 'Bacon', preco: 5.5, ativo: true, status: 1 },
      { id: `${CHEDDAR_OPT_ID}_${ADICIONAIS_STEP_ID}_${productId}`, raw_opcao_id: CHEDDAR_OPT_ID, produto_opcao_id: CHEDDAR_OPT_ID, passo_id: `${ADICIONAIS_STEP_ID}_${productId}`, codigo: '902', codigo_pdv: '902', descricao: 'Cheddar', preco: 8, ativo: true, status: 1 }
    ]
  }];
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

function bnProdutoRow(id, name, basePrice, promoPrice) {
  return {
    IdProduto: id,
    Descricao: name,
    Status: 1,
    MostrarDelivery: true,
    PrecoPromocao: promoPrice,
    PrecoApartirDe: 0,
    ListaPreco: [{ IdPreco: 'X', Preco: basePrice, Modulo: 0 }]
  };
}

// ---------------------------------------------------------------------------------------------
// 1. Canonical price helpers
// ---------------------------------------------------------------------------------------------

test('extractGastrofoodPromoPrice reads PrecoPromocao / pricePromotional / preco_promocional and ignores <= 0', () => {
  assert.equal(extractGastrofoodPromoPrice({ PrecoPromocao: 39 }), 39);
  assert.equal(extractGastrofoodPromoPrice({ precoPromocao: '29,90' }), 29.9);
  assert.equal(extractGastrofoodPromoPrice({ pricePromotional: 49 }), 49);
  assert.equal(extractGastrofoodPromoPrice({ preco_promocional: 27.9 }), 27.9);
  assert.equal(extractGastrofoodPromoPrice({ PrecoPromocao: 0 }), 0);
  assert.equal(extractGastrofoodPromoPrice({ PrecoPromocao: -5 }), 0);
  assert.equal(extractGastrofoodPromoPrice(null), 0);
  assert.equal(extractGastrofoodPromoPrice({}), 0);
});

test('resolveGastrofoodEffectivePrice mirrors storefront rule price = promo > 0 ? promo : base', () => {
  assert.deepEqual(resolveGastrofoodEffectivePrice({ basePrice: 42, promoPrice: 39 }), {
    preco_original: 42, preco_promocional: 39, em_promocao: true, price: 39
  });
  assert.deepEqual(resolveGastrofoodEffectivePrice({ basePrice: 42, promoPrice: 0 }), {
    preco_original: 42, preco_promocional: null, em_promocao: false, price: 42
  });
  assert.deepEqual(resolveGastrofoodEffectivePrice({ basePrice: 30 }), {
    preco_original: 30, preco_promocional: null, em_promocao: false, price: 30
  });
});

test('applyGastrofoodPromotionsToProducts is pure by default and preserves immutable preco_original', () => {
  const { produtos } = buildBaseCatalog();
  const promoMap = buildPromoMap([[PLUS_MEGA_ID, 42, 39], [PLUS_SALADA_ID, 30, 29]]);
  const overlaid = applyGastrofoodPromotionsToProducts(produtos, promoMap);

  assert.equal(produtos[0].price, 42, 'original array must not be mutated');
  assert.equal(produtos[0].preco_original, undefined);

  const mega = overlaid.find(p => p.id === PLUS_MEGA_ID);
  assert.deepEqual(
    { preco_original: mega.preco_original, preco_promocional: mega.preco_promocional, em_promocao: mega.em_promocao, price: mega.price },
    { preco_original: 42, preco_promocional: 39, em_promocao: true, price: 39 }
  );
  const salada = overlaid.find(p => p.id === PLUS_SALADA_ID);
  assert.equal(salada.price, 29);
  const costela = overlaid.find(p => p.id === COSTELA_ID);
  assert.deepEqual(
    { preco_original: costela.preco_original, preco_promocional: costela.preco_promocional, em_promocao: costela.em_promocao, price: costela.price },
    { preco_original: 65, preco_promocional: null, em_promocao: false, price: 65 }
  );
});

test('applyGastrofoodPromotionsToProducts reverts IMMEDIATELY to base when a promotion ends (mutate mode, idempotent)', () => {
  const { produtos } = buildBaseCatalog();
  const promoMap = buildPromoMap([[PLUS_MEGA_ID, 42, 39]]);

  applyGastrofoodPromotionsToProducts(produtos, promoMap, { mutate: true });
  applyGastrofoodPromotionsToProducts(produtos, promoMap, { mutate: true }); // idempotent re-apply
  assert.equal(produtos[0].price, 39);
  assert.equal(produtos[0].preco_original, 42);

  // Promotion ended: absent from the live map
  applyGastrofoodPromotionsToProducts(produtos, new Map(), { mutate: true });
  assert.equal(produtos[0].price, 42);
  assert.equal(produtos[0].preco_original, 42);
  assert.equal(produtos[0].preco_promocional, null);
  assert.equal(produtos[0].em_promocao, false);

  // Promotion entry with promoPrice <= 0 also reverts
  applyGastrofoodPromotionsToProducts(produtos, buildPromoMap([[PLUS_MEGA_ID, 42, 0]]), { mutate: true });
  assert.equal(produtos[0].price, 42);

  // Lowercase / braced IDs still match the UPPER map key
  const lowered = [{ id: `{${PLUS_MEGA_ID.toLowerCase()}}`, name: 'Plus Mega', price: 42 }];
  applyGastrofoodPromotionsToProducts(lowered, promoMap, { mutate: true });
  assert.equal(lowered[0].price, 39);
});

test('applyGastrofoodPromotionsToSteps overlays complement option PrecoPromocao and reverts when it ends', () => {
  const passos = new Map([[PLUS_MEGA_ID, buildAdicionaisSteps(PLUS_MEGA_ID)]]);
  applyGastrofoodPromotionsToSteps(passos, buildPromoMap([[BACON_OPT_ID, 5.5, 4]]));
  const bacon = passos.get(PLUS_MEGA_ID)[0].opcoes[0];
  assert.equal(bacon.preco, 4);
  assert.equal(bacon.preco_original, 5.5);
  assert.equal(bacon.em_promocao, true);
  const cheddar = passos.get(PLUS_MEGA_ID)[0].opcoes[1];
  assert.equal(cheddar.preco, 8);
  assert.equal(cheddar.preco_original, undefined, 'untouched options keep their shape');

  applyGastrofoodPromotionsToSteps(passos, new Map());
  assert.equal(bacon.preco, 5.5);
  assert.equal(bacon.em_promocao, false);
});

test('seedGastrofoodBasePrices + applyGastrofoodPromotionOverlayToCache keep Supabase price as base and overlay effective price', () => {
  const rows = [{ id: PLUS_MEGA_ID, name: 'Plus Mega', price: 42, preco_original: 40, preco_promocional: 35 }]; // stale persisted columns
  const cache = { produtos: seedGastrofoodBasePrices(rows), adicionais: new Map() };
  assert.equal(cache.produtos[0].preco_original, 42, 'base re-seeded from cardapio_produtos.price');
  applyGastrofoodPromotionOverlayToCache(cache, { promoMap: buildPromoMap([[PLUS_MEGA_ID, 42, 39]]), version: 7, source: 'live_batch' });
  assert.equal(cache.produtos[0].price, 39);
  assert.equal(cache.promoVersion, 7);
  applyGastrofoodPromotionOverlayToCache(cache, { promoMap: new Map(), version: 8 });
  assert.equal(cache.produtos[0].price, 42);
});

// ---------------------------------------------------------------------------------------------
// 2. UUID extraction (`-` and `%2D` from normalizeUrlsInText)
// ---------------------------------------------------------------------------------------------

test('extractGastrofoodProductUuidFromUrlOrText handles hyphens, %2D, %2d, bare UUIDs and invalid input', () => {
  assert.equal(
    extractGastrofoodProductUuidFromUrlOrText('https://www.burguerplus.com.br/loja/burguerplus/produto/75B03D61-FEF8-4001-88B7-E8E76FB5E4DC'),
    PLUS_MEGA_ID
  );
  assert.equal(
    extractGastrofoodProductUuidFromUrlOrText('🍔 https://www.burguerplus.com.br/loja/burguerplus/produto/75B03D61%2DFEF8%2D4001%2D88B7%2DE8E76FB5E4DC'),
    PLUS_MEGA_ID
  );
  assert.equal(
    extractGastrofoodProductUuidFromUrlOrText('/produto/75b03d61%2dfef8%2d4001%2d88b7%2de8e76fb5e4dc'),
    PLUS_MEGA_ID
  );
  assert.equal(extractGastrofoodProductUuidFromUrlOrText('75b03d61-fef8-4001-88b7-e8e76fb5e4dc'), PLUS_MEGA_ID);
  assert.equal(extractGastrofoodProductUuidFromUrlOrText('Ta 39 no link..'), '');
  assert.equal(extractGastrofoodProductUuidFromUrlOrText(''), '');
  assert.equal(extractGastrofoodProductUuidFromUrlOrText(null), '');
  assert.equal(extractGastrofoodProductUuidFromUrlOrText('00000000-0000-0000-0000-000000000000'), '');

  // Round-trip with the real URL normalizer used for bot messages
  const botText = normalizeUrlsInText(`Segue o link: https://www.burguerplus.com.br/loja/burguerplus/produto/${PLUS_MEGA_ID}`);
  assert.match(botText, /%2D/);
  assert.equal(extractGastrofoodProductUuidFromUrlOrText(botText), PLUS_MEGA_ID);

  const many = extractAllGastrofoodProductUuidsFromText(
    `a /produto/${PLUS_MEGA_ID} b /produto/${PLUS_SALADA_ID.replace(/-/g, '%2D')} c /produto/${PLUS_MEGA_ID}`
  );
  assert.deepEqual(many, [PLUS_MEGA_ID, PLUS_SALADA_ID]);
});

// ---------------------------------------------------------------------------------------------
// 3. ProdutoComPassos parsing + AI tool formatting
// ---------------------------------------------------------------------------------------------

test('parseGastrofoodStepsResponse captures preco_original, preco_promocional, em_promocao and effective price (+ option PrecoPromocao)', () => {
  const stepsData = {
    product: {
      IdProduto: PLUS_MEGA_ID,
      Codigo: '37',
      CodigoPdv: '47',
      Descricao: 'Plus Mega',
      Status: 1,
      MostrarDelivery: true,
      PrecoPromocao: 39,
      ListaPreco: [{ Preco: 42 }]
    },
    passos: [{
      IdProdutoPassos: ADICIONAIS_STEP_ID,
      Pergunta: 'Adicionais',
      QtdMin: 0,
      QtdMax: 5,
      NumeroPasso: 1,
      TipoCalcCustom: 0,
      Status: 1,
      ListaProdutos: [
        { IdProduto: BACON_OPT_ID, Codigo: '901', CodigoPdv: '901', Descricao: 'Bacon', Status: 1, PrecoPromocao: 0, ListaPreco: [{ Preco: 5.5 }] },
        { IdProduto: CHEDDAR_OPT_ID, Codigo: '902', CodigoPdv: '902', Descricao: 'Cheddar', Status: 1, PrecoPromocao: 6, ListaPreco: [{ Preco: 8 }] }
      ]
    }]
  };
  const { productMeta, passos } = parseGastrofoodStepsResponse(stepsData, PLUS_MEGA_ID);
  assert.equal(productMeta.price, 39);
  assert.equal(productMeta.preco_original, 42);
  assert.equal(productMeta.preco_promocional, 39);
  assert.equal(productMeta.em_promocao, true);
  assert.equal(productMeta.codigo, '37');

  const [bacon, cheddar] = passos[0].opcoes;
  assert.equal(bacon.preco, 5.5);
  assert.equal(bacon.em_promocao, undefined);
  assert.equal(cheddar.preco, 6);
  assert.equal(cheddar.preco_original, 8);
  assert.equal(cheddar.em_promocao, true);

  const noPromo = parseGastrofoodStepsResponse({ product: { IdProduto: COSTELA_ID, Descricao: 'Costela', Status: 1, PrecoPromocao: 0, ListaPreco: [{ Preco: 65 }] }, passos: [] }, COSTELA_ID);
  assert.equal(noPromo.productMeta.price, 65);
  assert.equal(noPromo.productMeta.em_promocao, false);
  assert.equal(noPromo.productMeta.preco_promocional, null);
});

test('searchCatalogAndSubitems emits preco_original/preco_promocional/em_promocao and "De R$ 42,00 por R$ 39,00 (PROMOÇÃO ATIVA)"', () => {
  const { grupos, produtos } = buildBaseCatalog();
  const overlaid = applyGastrofoodPromotionsToProducts(produtos, buildPromoMap([[PLUS_MEGA_ID, 42, 39]]));
  const result = searchCatalogAndSubitems({ produtos: overlaid, grupos, passosByProduto: new Map(), termo: 'plus mega' });
  const mega = result.resultados.find(r => r.id === PLUS_MEGA_ID);
  assert.ok(mega, 'Plus Mega must be found');
  assert.equal(mega.preco, 39);
  assert.equal(mega.preco_exibicao, 39);
  assert.equal(mega.preco_original, 42);
  assert.equal(mega.preco_promocional, 39);
  assert.equal(mega.em_promocao, true);
  assert.equal(mega.preco_texto, 'De R$ 42,00 por R$ 39,00 (PROMOÇÃO ATIVA)');

  const all = searchCatalogAndSubitems({ produtos: overlaid, grupos, passosByProduto: new Map(), termo: '' });
  const costela = all.resultados.find(r => r.id === COSTELA_ID);
  assert.equal(costela.em_promocao, false);
  assert.equal(costela.preco_promocional, null);
  assert.equal(costela.preco_texto, 'R$ 65,00');
});

test('formatStepsForAITool returns effective preco_base plus preco_original/em_promocao/preco_texto', () => {
  const [mega] = applyGastrofoodPromotionsToProducts([buildBaseCatalog().produtos[0]], buildPromoMap([[PLUS_MEGA_ID, 42, 39]]));
  const formatted = formatStepsForAITool(mega, buildAdicionaisSteps(PLUS_MEGA_ID));
  assert.equal(formatted.preco_base, 39);
  assert.equal(formatted.preco_original, 42);
  assert.equal(formatted.preco_promocional, 39);
  assert.equal(formatted.em_promocao, true);
  assert.equal(formatted.preco_texto, 'De R$ 42,00 por R$ 39,00 (PROMOÇÃO ATIVA)');
  assert.equal(formatted.passos.length, 1);

  assert.equal(buildGastrofoodPriceText({ price: 0 }, 17), 'A partir de R$ 17,00');
  assert.equal(buildGastrofoodPriceText({ price: 42 }), 'R$ 42,00');
});

// ---------------------------------------------------------------------------------------------
// 4. FinalizeOrder payload (BnPedido #14439 / #14445 contract)
// ---------------------------------------------------------------------------------------------

function buildOrderCatalog(promoEntries = [[PLUS_MEGA_ID, 42, 39], [PLUS_SALADA_ID, 30, 29]]) {
  const { grupos, produtos } = buildBaseCatalog();
  applyGastrofoodPromotionsToProducts(produtos, buildPromoMap(promoEntries), { mutate: true });
  return {
    grupos,
    produtos,
    passosByProduto: new Map([[PLUS_SALADA_ID, buildAdicionaisSteps(PLUS_SALADA_ID)]])
  };
}

function baseJsOrder(items, extra = {}) {
  return {
    jsOrder: {
      module: 2,
      fkStore: BURGUER_PLUS_STORE_ID,
      pagto: 'Pix',
      custumer: { IdUsuario: '9EA3F679-5565-4DA0-930F-0971A8B8A3CD', NomeRazao: 'Guilherme', Telefone: '11963714400' },
      items,
      ...extra
    }
  };
}

test('FinalizeOrder: 2x Plus Mega in promotion => items[0].price 39, subTotal 78, discount 0, no fkPromotion', () => {
  const catalog = buildOrderCatalog();
  const result = buildOfficialGastrofoodFinalizePayload(
    baseJsOrder([{ id: PLUS_MEGA_ID, name: 'Plus Mega', amount: 2, price: 42 }]),
    { defaultStoreId: BURGUER_PLUS_STORE_ID, catalog }
  );
  const { jsOrder } = result.payload;
  assert.equal(jsOrder.items.length, 1);
  assert.equal(jsOrder.items[0].price, 39);
  assert.equal(jsOrder.items[0].amount, 2);
  assert.equal(jsOrder.subTotal, 78);
  assert.equal(jsOrder.discount, 0);
  assert.equal(jsOrder.received, 78);
  assert.equal('fkPromotion' in jsOrder, false);
  assert.equal('fkPromotion' in jsOrder.items[0], false);
  assert.equal(jsOrder.subTotal, Number(jsOrder.items.reduce((a, it) => a + it.amount * it.price, 0).toFixed(2)));
});

test('FinalizeOrder: promo base + paid addons (#14445 pattern) => price = 29 + 5.5 + 8 = 42.5', () => {
  const catalog = buildOrderCatalog();
  const result = buildOfficialGastrofoodFinalizePayload(
    baseJsOrder([{
      id: PLUS_SALADA_ID,
      name: 'Lanche - Plus Salada',
      amount: 1,
      price: 30,
      itemsCuston: [{ name: 'Bacon', amount: 1 }, { name: 'Cheddar', amount: 1 }]
    }]),
    { defaultStoreId: BURGUER_PLUS_STORE_ID, catalog }
  );
  const { jsOrder } = result.payload;
  assert.equal(jsOrder.items[0].price, 42.5);
  assert.equal(jsOrder.items[0].itemsCuston.length, 2);
  assert.equal(jsOrder.subTotal, 42.5);
  assert.equal(jsOrder.discount, 0);

  const direct = computeStepOptionsPricingAndBuildCustomItems({
    product: catalog.produtos.find(p => p.id === PLUS_SALADA_ID),
    steps: catalog.passosByProduto.get(PLUS_SALADA_ID),
    requestedOptions: [{ name: 'Bacon', amount: 2 }]
  });
  assert.equal(direct.unit_total, 40); // 29 + 2 x 5.5
});

test('FinalizeOrder anti-fraud: hallucinated item.price and LLM discount are overridden by the catalog effective price', () => {
  const catalog = buildOrderCatalog();
  const result = buildOfficialGastrofoodFinalizePayload(
    baseJsOrder([{ id: PLUS_MEGA_ID, name: 'Plus Mega', amount: 1, price: 30 }], { discount: 10, subTotal: 20 }),
    { defaultStoreId: BURGUER_PLUS_STORE_ID, catalog }
  );
  const { jsOrder } = result.payload;
  assert.equal(jsOrder.items[0].price, 39, 'unverified LLM price 30 must be replaced by catalog 39');
  assert.equal(jsOrder.discount, 0, 'LLM-invented discount must never reach FinalizeOrder');
  assert.equal(jsOrder.subTotal, 39);
  assert.equal(jsOrder.received, 39);

  // Item matched by name only (no id) also uses catalog effective price
  const byName = buildOfficialGastrofoodFinalizePayload(
    baseJsOrder([{ name: 'Plus Mega', amount: 1, price: 35 }]),
    { defaultStoreId: BURGUER_PLUS_STORE_ID, catalog }
  );
  assert.equal(byName.payload.jsOrder.items[0].price, 39);

  // Idempotent re-sanitization (as done after the pre-order firewall) keeps 39
  const resanitized = buildOfficialGastrofoodFinalizePayload(result.payload, { defaultStoreId: BURGUER_PLUS_STORE_ID, catalog });
  assert.equal(resanitized.payload.jsOrder.items[0].price, 39);
  assert.equal(resanitized.payload.jsOrder.subTotal, 39);
});

test('FinalizeOrder after promotion ENDS: overlay reverted => base price 42 is submitted', () => {
  const catalog = buildOrderCatalog();
  applyGastrofoodPromotionsToProducts(catalog.produtos, new Map(), { mutate: true });
  const result = buildOfficialGastrofoodFinalizePayload(
    baseJsOrder([{ id: PLUS_MEGA_ID, name: 'Plus Mega', amount: 2, price: 39 }]),
    { defaultStoreId: BURGUER_PLUS_STORE_ID, catalog }
  );
  assert.equal(result.payload.jsOrder.items[0].price, 42);
  assert.equal(result.payload.jsOrder.subTotal, 84);
});

// ---------------------------------------------------------------------------------------------
// 5. RAG price line
// ---------------------------------------------------------------------------------------------

test('formatGastrofoodRagPriceLine shows "De R$ X por R$ Y (PROMOÇÃO)" from overlay or persisted preco_promocional', () => {
  assert.equal(
    formatGastrofoodRagPriceLine({ price: 42, preco_promocional: 39 }),
    'Preço: De R$ 42,00 por R$ 39,00 (PROMOÇÃO)\n'
  );
  assert.equal(
    formatGastrofoodRagPriceLine({ price: 39, preco_original: 42, preco_promocional: 39, em_promocao: true }),
    'Preço: De R$ 42,00 por R$ 39,00 (PROMOÇÃO)\n'
  );
  assert.equal(formatGastrofoodRagPriceLine({ price: 42, preco_original: 42, preco_promocional: null, em_promocao: false }), 'Preço: R$ 42,00\n');
  assert.equal(formatGastrofoodRagPriceLine({ price: 0 }, 17), 'Preço: A partir de R$ 17,00\n');
});

// ---------------------------------------------------------------------------------------------
// 6. Contestation detection
// ---------------------------------------------------------------------------------------------

test('detectGastrofoodPriceContestation flags price contests, promotions and product links (and ignores ordinary messages)', () => {
  const guilherme = detectGastrofoodPriceContestation('Ta 39 no link..');
  assert.equal(guilherme.isContest, true);
  assert.equal(guilherme.citedPrice, 39);

  const site = detectGastrofoodPriceContestation('no site está R$ 39');
  assert.equal(site.isContest, true);
  assert.equal(site.citedPrice, 39);

  assert.equal(detectGastrofoodPriceContestation('está na promoção').isContest, true);
  assert.equal(detectGastrofoodPriceContestation('Esse preço está errado, não era 29,90?').isContest, true);
  assert.equal(detectGastrofoodPriceContestation('tem desconto hoje?').isContest, true);

  const link = detectGastrofoodPriceContestation(`olha esse https://www.burguerplus.com.br/loja/burguerplus/produto/${PLUS_MEGA_ID.replace(/-/g, '%2D')}`);
  assert.equal(link.isContest, true);
  assert.deepEqual(link.productUuids, [PLUS_MEGA_ID]);
  assert.ok(link.reasons.includes('link_produto'));

  for (const ordinary of ['Boa noite', 'quero 2 plus mega', 'por favor me manda o cardápio', 'Qual o valor da entrega?', 'O plus mega', 'pode ser no pix']) {
    assert.equal(detectGastrofoodPriceContestation(ordinary).isContest, false, `"${ordinary}" must not trigger`);
  }

  assert.equal(extractCitedPriceFromText('no app aparece 39,90'), 39.9);
  assert.equal(extractCitedPriceFromText('sem preço aqui'), null);
});

// ---------------------------------------------------------------------------------------------
// 7. Live promotion fetcher (mocked network)
// ---------------------------------------------------------------------------------------------

test('fetchGastrofoodActivePromotions batch: correct OData URL (no $select), Bearer token, short TTL cache and bypass', async () => {
  __resetGastrofoodPromotionsStateForTests();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse({ value: [bnProdutoRow(PLUS_MEGA_ID, 'Plus Mega', 42, 39), bnProdutoRow(PLUS_SALADA_ID, 'Lanche - Plus Salada', 30, 29)] });
  };
  const settings = { gfood_store_id: BURGUER_PLUS_STORE_ID, cardapio_json_url: 'https://service.xpointsolucoes.com.br:8443/v6/server/nuvem/ProdutoPdvService/GetCardapioCompleto' };

  const first = await fetchGastrofoodActivePromotions(settings, { tenantId: 'tenant-batch', fetchImpl, ttlMs: 60000 });
  assert.equal(first.ok, true);
  assert.equal(first.source, 'live_batch');
  assert.equal(first.promoMap.get(PLUS_MEGA_ID).promoPrice, 39);
  assert.equal(first.promoMap.get(PLUS_MEGA_ID).basePrice, 42);
  assert.equal(calls.length, 1);
  const decodedUrl = decodeURIComponent(calls[0].url);
  assert.ok(decodedUrl.startsWith('https://service.xpointsolucoes.com.br:8443/v6/server/nuvem/BnProduto?'));
  assert.ok(decodedUrl.includes(`$filter=(FkGrupo/FkUsuario eq ${BURGUER_PLUS_STORE_ID}) and (PrecoPromocao gt 0)`));
  assert.ok(decodedUrl.includes('$expand=ListaPreco'));
  assert.equal(decodedUrl.includes('$select'), false);
  assert.match(calls[0].init.headers.Authorization, /^Bearer ey/);
  assert.equal(calls[0].init.method, 'GET');

  const second = await fetchGastrofoodActivePromotions(settings, { tenantId: 'tenant-batch', fetchImpl, ttlMs: 60000 });
  assert.equal(second.source, 'cache');
  assert.equal(calls.length, 1, 'fresh TTL must not hit GastroFood again');

  const bypass = await fetchGastrofoodActivePromotions(settings, { tenantId: 'tenant-batch', fetchImpl, bypassCache: true, minBypassIntervalMs: 0 });
  assert.equal(bypass.source, 'live_batch');
  assert.equal(calls.length, 2, 'bypassCache must force a live fetch');

  // Custom token from settings wins
  await fetchGastrofoodActivePromotions({ ...settings, cardapio_json_token: 'abc123' }, { tenantId: 'tenant-token', fetchImpl });
  assert.equal(calls[2].init.headers.Authorization, 'Bearer abc123');
});

test('fetchGastrofoodActivePromotions never throws: network failure keeps last known promo map (stale) or empty map', async () => {
  __resetGastrofoodPromotionsStateForTests();
  const settings = { gfood_store_id: BURGUER_PLUS_STORE_ID };
  const okFetch = async () => jsonResponse({ value: [bnProdutoRow(PLUS_MEGA_ID, 'Plus Mega', 42, 39)] });
  const failingFetch = async () => { throw new Error('The operation was aborted due to timeout'); };

  await fetchGastrofoodActivePromotions(settings, { tenantId: 'tenant-stale', fetchImpl: okFetch });
  const stale = await fetchGastrofoodActivePromotions(settings, { tenantId: 'tenant-stale', fetchImpl: failingFetch, bypassCache: true, minBypassIntervalMs: 0 });
  assert.equal(stale.ok, false);
  assert.equal(stale.source, 'stale');
  assert.equal(stale.promoMap.get(PLUS_MEGA_ID).promoPrice, 39);
  assert.match(stale.error, /timeout/);

  const none = await fetchGastrofoodActivePromotions(settings, { tenantId: 'tenant-none', fetchImpl: failingFetch });
  assert.equal(none.ok, false);
  assert.equal(none.promoMap.size, 0);

  const http500 = await fetchGastrofoodActivePromotions(settings, { tenantId: 'tenant-500', fetchImpl: async () => jsonResponse({ error: 'x' }, 500) });
  assert.equal(http500.ok, false);
  assert.equal(http500.promoMap.size, 0);

  const noStore = await fetchGastrofoodActivePromotions({}, { tenantId: 'tenant-nostore', fetchImpl: okFetch });
  assert.equal(noStore.ok, false);
  assert.equal(noStore.source, 'no_store');
});

test('fetchGastrofoodActivePromotions single-product mode detects newly ACTIVATED and newly DEACTIVATED promotions', async () => {
  __resetGastrofoodPromotionsStateForTests();
  const settings = { gfood_store_id: BURGUER_PLUS_STORE_ID };
  let livePromo = 0;
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('BnProduto(')) return jsonResponse(bnProdutoRow(PLUS_MEGA_ID, 'Plus Mega', 42, livePromo));
    return jsonResponse({ value: [] });
  };

  // Batch says no promo
  await fetchGastrofoodActivePromotions(settings, { tenantId: 'tenant-single', fetchImpl });
  assert.equal(gastrofoodCache.getPromotions('tenant-single').map.size, 0);

  // Merchant activates promo -> single live check via %2D link picks it up
  livePromo = 39;
  const activated = await fetchGastrofoodActivePromotions(settings, {
    tenantId: 'tenant-single',
    fetchImpl,
    productId: `/produto/${PLUS_MEGA_ID.replace(/-/g, '%2D')}`
  });
  assert.equal(activated.ok, true);
  assert.equal(activated.product.promoPrice, 39);
  assert.equal(activated.promoMap.get(PLUS_MEGA_ID).promoPrice, 39);
  assert.ok(calls.at(-1).endsWith(`/v6/server/nuvem/BnProduto(${PLUS_MEGA_ID})?$expand=ListaPreco`));

  const cache = { produtos: seedGastrofoodBasePrices([{ id: PLUS_MEGA_ID, name: 'Plus Mega', price: 42 }]) };
  applyGastrofoodPromotionOverlayToCache(cache, activated);
  assert.equal(cache.produtos[0].price, 39);

  // Merchant ends promo -> single live check removes it and price reverts at once
  livePromo = 0;
  const deactivated = await fetchGastrofoodActivePromotions(settings, { tenantId: 'tenant-single', fetchImpl, productId: PLUS_MEGA_ID });
  assert.equal(deactivated.ok, true);
  assert.equal(deactivated.product.promoPrice, 0);
  assert.equal(deactivated.promoMap.has(PLUS_MEGA_ID), false);
  applyGastrofoodPromotionOverlayToCache(cache, deactivated);
  assert.equal(cache.produtos[0].price, 42);
});

test('promo TTL is configurable via GASTROFOOD_PROMO_TTL_SECONDS (default 90s) and origin derives from cardapio_json_url', () => {
  assert.equal(getGastrofoodPromoTtlMs({}), 90000);
  assert.equal(getGastrofoodPromoTtlMs({ GASTROFOOD_PROMO_TTL_SECONDS: '45' }), 45000);
  assert.equal(getGastrofoodPromoTtlMs({ GASTROFOOD_PROMO_TTL_SECONDS: 'abc' }), 90000);
  assert.equal(resolveGastrofoodApiOrigin({}), GASTROFOOD_PROMO_BASE_URL);
  assert.equal(resolveGastrofoodApiOrigin({ cardapio_json_url: 'https://other.example.com:8443/v6/server/nuvem/ProdutoPdvService/GetCardapioCompleto' }), 'https://other.example.com:8443');
  assert.equal(buildGastrofoodProductLiveUrl('https://h', PLUS_MEGA_ID), `https://h/v6/server/nuvem/BnProduto(${PLUS_MEGA_ID})?$expand=ListaPreco`);
  assert.ok(buildGastrofoodPromotionsBatchUrl('https://h', BURGUER_PLUS_STORE_ID).includes('$expand=ListaPreco'));
  const parsed = parseGastrofoodPromotionRows({ value: [bnProdutoRow(PLUS_MEGA_ID, 'Plus Mega', 42, 39), bnProdutoRow(COSTELA_ID, 'Costela', 65, 0)] });
  assert.equal(parsed.size, 1);
});

// ---------------------------------------------------------------------------------------------
// 8. Live price verification tool core
// ---------------------------------------------------------------------------------------------

test('verifyGastrofoodLivePrice: link with %2D + cited 39 => cliente_tem_razao true, PROMOÇÃO ATIVA, overlay updated', async () => {
  __resetGastrofoodPromotionsStateForTests();
  const fetchImpl = async () => jsonResponse(bnProdutoRow(PLUS_MEGA_ID, 'Plus Mega', 42, 39));
  const catalogProducts = seedGastrofoodBasePrices(buildBaseCatalog().produtos);
  const res = await verifyGastrofoodLivePrice({
    companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
    tenantId: 'tenant-verify',
    catalogProducts,
    urlProduto: `https://www.burguerplus.com.br/loja/burguerplus/produto/${PLUS_MEGA_ID.replace(/-/g, '%2D')}`,
    precoCitadoCliente: '39',
    fetchImpl
  });
  assert.equal(res.verificado, true);
  assert.equal(res.produto_id, PLUS_MEGA_ID);
  assert.equal(res.nome, 'Plus Mega');
  assert.equal(res.preco_original, 42);
  assert.equal(res.preco_promocional, 39);
  assert.equal(res.preco_vigente, 39);
  assert.equal(res.em_promocao, true);
  assert.equal(res.preco_citado_cliente, 39);
  assert.equal(res.cliente_tem_razao, true);
  assert.equal(res.fonte, 'GastroFood BnProduto ao vivo');
  assert.match(res.resumo_preco, /de R\$ 42,00 por R\$ 39,00/);
  assert.ok(Date.parse(res.verificado_em) > 0);
  assert.equal(gastrofoodCache.getPromotions('tenant-verify').map.get(PLUS_MEGA_ID).promoPrice, 39);
});

test('verifyGastrofoodLivePrice: NO live promotion => cliente_tem_razao false with official price guidance (no invented discount)', async () => {
  __resetGastrofoodPromotionsStateForTests();
  const fetchImpl = async () => jsonResponse(bnProdutoRow(PLUS_MEGA_ID, 'Plus Mega', 42, 0));
  const res = await verifyGastrofoodLivePrice({
    companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
    tenantId: 'tenant-verify-no',
    catalogProducts: buildBaseCatalog().produtos,
    nomeProduto: 'plus mega',
    precoCitadoCliente: 39,
    fetchImpl
  });
  assert.equal(res.verificado, true);
  assert.equal(res.produto_id, PLUS_MEGA_ID);
  assert.equal(res.em_promocao, false);
  assert.equal(res.preco_vigente, 42);
  assert.equal(res.preco_promocional, null);
  assert.equal(res.cliente_tem_razao, false);
  assert.match(res.orientacao, /NUNCA invente descontos/);
});

test('verifyGastrofoodLivePrice: unknown product and network failure never claim live verification', async () => {
  __resetGastrofoodPromotionsStateForTests();
  const unknown = await verifyGastrofoodLivePrice({
    companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
    tenantId: 'tenant-verify-unknown',
    catalogProducts: buildBaseCatalog().produtos,
    nomeProduto: 'pizza de abacaxi',
    fetchImpl: async () => { throw new Error('should not be called'); }
  });
  assert.equal(unknown.verificado, false);
  assert.match(unknown.orientacao, /link do produto/);

  const failure = await verifyGastrofoodLivePrice({
    companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
    tenantId: 'tenant-verify-fail',
    catalogProducts: buildBaseCatalog().produtos,
    produtoId: PLUS_MEGA_ID,
    precoCitadoCliente: 39,
    fetchImpl: async () => { throw new Error('ETIMEDOUT'); }
  });
  assert.equal(failure.verificado, false);
  assert.equal(failure.cliente_tem_razao, null);
  assert.match(failure.orientacao, /NÃO afirme que conferiu no sistema/);
});

test('buildGastrofoodLivePromoVerificationNote renders the concise turn-context note', () => {
  const note = buildGastrofoodLivePromoVerificationNote({
    batchResult: { ok: true, promoMap: buildPromoMap([[PLUS_MEGA_ID, 42, 39, 'Plus Mega'], [PLUS_SALADA_ID, 30, 29, 'Lanche - Plus Salada']]) },
    productChecks: [{ ok: true, product: { productId: PLUS_MEGA_ID, name: 'Plus Mega', basePrice: 42, promoPrice: 39 } }],
    citedPrice: 39,
    verifiedAt: '2026-12-19T22:44:30.000Z'
  });
  assert.match(note, /\[VERIFICAÇÃO AUTOMÁTICA DE PROMOÇÕES AO VIVO GASTROFOOD\]/);
  assert.match(note, /Preço citado pelo cliente: R\$ 39,00/);
  assert.match(note, /Plus Mega — PROMOÇÃO ATIVA: de R\$ 42,00 por R\$ 39,00/);
  assert.match(note, /Lanche - Plus Salada: de R\$ 30,00 por R\$ 29,00/);

  const failed = buildGastrofoodLivePromoVerificationNote({ batchResult: { ok: false, error: 'timeout' } });
  assert.match(failed, /falhou agora/);
});

// ---------------------------------------------------------------------------------------------
// 9. Optional persistence with safe fallback
// ---------------------------------------------------------------------------------------------

function buildFakeSupabase({ missingColumn = false } = {}) {
  const ops = [];
  const builder = (table) => {
    const state = { table, filters: [], payload: null };
    const chain = {
      update(payload) { state.payload = payload; return chain; },
      eq(col, val) { state.filters.push(['eq', col, val]); return chain; },
      not(col, op, val) { state.filters.push(['not', col, op, val]); return chain; },
      then(resolve) {
        ops.push(state);
        resolve(missingColumn
          ? { error: { code: 'PGRST204', message: "Could not find the 'preco_promocional' column of 'cardapio_produtos' in the schema cache" } }
          : { error: null });
      }
    };
    return chain;
  };
  return { ops, from: builder };
}

test('persistGastrofoodPromotionSnapshot keeps price untouched, persists promo columns, skips unchanged and disables itself when columns are missing', async () => {
  __resetGastrofoodPromotionsStateForTests();
  const sb = buildFakeSupabase();
  const promoMap = buildPromoMap([[PLUS_MEGA_ID, 42, 39]]);
  const catalog = seedGastrofoodBasePrices(buildBaseCatalog().produtos);
  const r1 = await persistGastrofoodPromotionSnapshot({ supabase: sb, tenantId: 't-persist', promoMap, catalogProducts: catalog });
  assert.equal(r1.persisted, true);
  const updateMega = sb.ops.find(o => o.filters.some(f => f[1] === 'id' && f[2] === PLUS_MEGA_ID));
  assert.equal(updateMega.payload.preco_promocional, 39);
  assert.equal(updateMega.payload.preco_original, 42);
  assert.equal('price' in updateMega.payload, false, 'cardapio_produtos.price must remain the base price');
  const clearOp = sb.ops.find(o => o.payload.preco_promocional === null);
  assert.ok(clearOp, 'ended promotions must be cleared');

  const r2 = await persistGastrofoodPromotionSnapshot({ supabase: sb, tenantId: 't-persist', promoMap, catalogProducts: catalog });
  assert.equal(r2.reason, 'unchanged');

  const sbMissing = buildFakeSupabase({ missingColumn: true });
  const r3 = await persistGastrofoodPromotionSnapshot({ supabase: sbMissing, tenantId: 't-missing', promoMap, catalogProducts: catalog });
  assert.equal(r3.persisted, false);
  assert.equal(r3.reason, 'columns_missing');
  const r4 = await persistGastrofoodPromotionSnapshot({ supabase: sbMissing, tenantId: 't-missing-2', promoMap, catalogProducts: catalog });
  assert.equal(r4.reason, 'columns_missing');
  assert.equal(sbMissing.ops.length, 1, 'after detecting missing columns no further writes are attempted');
  __resetGastrofoodPromotionsStateForTests();
});

// ---------------------------------------------------------------------------------------------
// 10. Totem price firewall must never block GastroFood promo phrasing
// ---------------------------------------------------------------------------------------------

test('GastroFood food tenants never run the Totem price firewall, so "De R$ 42,00 por R$ 39,00" cannot be false-positive blocked', () => {
  const caps = resolveBotDomainCapabilities({
    botSettings: { id: 'd233', name: 'Luna Pedido', enabled_endpoints: ['cardapio', 'adicionais', 'pedido'] },
    companySettings: {
      selectedCategory: 'gastronomia',
      link_cardapio: 'https://www.burguerplus.com.br/',
      cardapio_json_url: 'https://service.xpointsolucoes.com.br:8443/v6/server/nuvem/ProdutoPdvService/GetCardapioCompleto',
      gfood_store_id: BURGUER_PLUS_STORE_ID
    },
    specialistRole: 'order'
  });
  assert.equal(Boolean(caps.allowTotemProTools), false);
  assert.ok(caps.effectiveEnabledEndpoints.includes('cardapio'));
});

// ---------------------------------------------------------------------------------------------
// 11. LIVE read-only checks against GastroFood BnProduto (NEVER calls FinalizeOrder)
// ---------------------------------------------------------------------------------------------

test('LIVE (read-only): Burguer Plus batch promotions => Plus Mega 42 -> 39 and Lanche - Plus Salada 30 -> 29', { skip: LIVE_DISABLED }, async () => {
  __resetGastrofoodPromotionsStateForTests();
  const res = await fetchGastrofoodActivePromotions({ gfood_store_id: BURGUER_PLUS_STORE_ID }, { tenantId: 'live-burguer-plus', bypassCache: true });
  assert.equal(res.ok, true, `live batch failed: ${res.error}`);
  const mega = res.promoMap.get(PLUS_MEGA_ID);
  assert.ok(mega, 'Plus Mega must be in the live promo list');
  assert.equal(mega.basePrice, 42);
  assert.equal(mega.promoPrice, 39);
  const salada = res.promoMap.get(PLUS_SALADA_ID);
  assert.ok(salada, 'Lanche - Plus Salada must be in the live promo list');
  assert.equal(salada.basePrice, 30);
  assert.equal(salada.promoPrice, 29);

  // Build the official payload from the live overlay (no network write): 2x Plus Mega = 78.00
  const catalog = buildBaseCatalog();
  seedGastrofoodBasePrices(catalog.produtos);
  applyGastrofoodPromotionOverlayToCache(catalog, res);
  const built = buildOfficialGastrofoodFinalizePayload(
    baseJsOrder([{ id: PLUS_MEGA_ID, name: 'Plus Mega', amount: 2, price: 42 }]),
    { defaultStoreId: BURGUER_PLUS_STORE_ID, catalog: { ...catalog, passosByProduto: new Map() } }
  );
  assert.equal(built.payload.jsOrder.items[0].price, 39);
  assert.equal(built.payload.jsOrder.subTotal, 78);
});

test('LIVE (read-only): single-product BnProduto(Plus Mega) verification via %2D link', { skip: LIVE_DISABLED }, async () => {
  __resetGastrofoodPromotionsStateForTests();
  const res = await verifyGastrofoodLivePrice({
    companySettings: { gfood_store_id: BURGUER_PLUS_STORE_ID },
    tenantId: 'live-burguer-plus-single',
    catalogProducts: buildBaseCatalog().produtos,
    urlProduto: `https://www.burguerplus.com.br/loja/burguerplus/produto/${PLUS_MEGA_ID.replace(/-/g, '%2D')}`,
    precoCitadoCliente: 39
  });
  assert.equal(res.verificado, true, res.erro);
  assert.equal(res.preco_original, 42);
  assert.equal(res.preco_vigente, 39);
  assert.equal(res.em_promocao, true);
  assert.equal(res.cliente_tem_razao, true);
});

test('LIVE (read-only): Hayashi Sushi batch promotions are returned with base and promo prices', { skip: LIVE_DISABLED }, async () => {
  __resetGastrofoodPromotionsStateForTests();
  const res = await fetchGastrofoodActivePromotions({ gfood_store_id: HAYASHI_STORE_ID }, { tenantId: 'live-hayashi', bypassCache: true });
  assert.equal(res.ok, true, `live batch failed: ${res.error}`);
  assert.ok(res.promoMap.size >= 1, 'Hayashi Sushi must have at least one active promotion');
  for (const entry of res.promoMap.values()) {
    assert.ok(entry.promoPrice > 0);
    assert.ok(entry.name.length > 0);
  }
  __resetGastrofoodPromotionsStateForTests();
});
