import crypto from 'node:crypto';

/**
 * Pure domain helpers for GastroFood menu indexing, Spec #3 strict availability filtering,
 * nested subitem search, `TipoCalcCustom` (`0` = soma com `QtdFree`, `1` = média/rateio, `2` = maior preço),
 * and Spec #4 official `FinalizeOrder` `{ jsOrder }` payload normalization (`origin: 13`, unit price summed).
 */

export const GASTROFOOD_CHATBOT_CRM_ORIGIN = 13;
export const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const GUEST_DUMMY_CUSTOMER_UUID = '9EA3F679-5565-4DA0-930F-0971A8B8A3CD';
const HARDCODED_FAKE_LAT = '-23.604002';
const HARDCODED_FAKE_LON = '-46.763923';
const UUID_REGEX = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export const ZERO_VALUE_EXCEPTIONS = [
  'catchup', 'ketchup', 'guardanapo', 'molho', 'maionese',
  'mostarda', 'barbecue', 'brinde', 'cortesia', 'adicional',
  'sache', 'canudo', 'talher', 'limao', 'gelo', 'copo'
];

const SEARCH_STOPWORDS = new Set([
  'de', 'da', 'do', 'dos', 'das', 'e', 'o', 'a', 'os', 'as',
  'um', 'uma', 'com', 'para', 'no', 'na', 'nos', 'nas', 'em', 'por'
]);

const MODIFIER_TOKENS = new Set(['zero', 'light', 'diet', 'max', 'sem', 'caffeine']);

/**
 * Strips accents, normalizes beverage volume units (`600ml` -> `600 ml`),
 * replaces punctuation with spaces, and returns lowercase clean text.
 */
export function normalizeSearchText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/(\d+)\s*(ml|l|g|kg)\b/gi, '$1 $2')
    .replace(/[-_/.,:;!?()[\]{}'"]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Normaliza grafias culinárias equivalentes em PT-BR (ex.: muçarela/mussarela, caramelisada/caramelizada)
 * sem alterar o contrato de `normalizeSearchText`.
 */
function applyCulinarySpellingAliases(normText = '') {
  return String(normText || '')
    .replace(/\bmucarela\b/g, 'mussarela')
    .replace(/\bcalabreza\b/g, 'calabresa')
    .replace(/\bcaramelisad([ao]s?)\b/g, 'caramelizad$1')
    .replace(/\bchedar\b/g, 'cheddar');
}

/**
 * Converte números vindos de LLMs/APIs (incluindo "R$ 63,00", "5,50", null, NaN)
 * em Double finito seguro, evitando serialização `null` (TJSONNull no GastroFood).
 */
export function toSafeGastrofoodNumber(value, fallback = 0) {
  const safeFallback = (typeof fallback === 'number' && Number.isFinite(fallback)) ? fallback : 0;
  if (value === null || value === undefined || value === '') return safeFallback;
  if (typeof value === 'number') return Number.isFinite(value) ? value : safeFallback;
  let str = String(value).trim();
  if (!str) return safeFallback;
  str = str.replace(/R\$/gi, '').replace(/\s+/g, '');
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(str)) {
    str = str.replace(/\./g, '').replace(',', '.');
  } else if (/^-?\d+(,\d+)$/.test(str)) {
    str = str.replace(',', '.');
  }
  const num = Number(str);
  return Number.isFinite(num) ? num : safeFallback;
}

/**
 * Splits normalized text into search tokens (drops stop-words when requested).
 */
export function tokenizeSearchTerms(value, { keepStopwords = false } = {}) {
  const norm = normalizeSearchText(value);
  if (!norm) return [];
  const raw = norm.split(' ').filter(Boolean);
  if (keepStopwords) return raw;
  const filtered = raw.filter(t => !SEARCH_STOPWORDS.has(t));
  return filtered.length > 0 ? filtered : raw;
}

/**
 * Strips trailing product/passo suffix from composite Supabase IDs (`<opt>_<step>_<prod>`)
 * and strips surrounding curly braces `{...}` if present.
 */
export function extractRawGastrofoodId(compositeId) {
  if (!compositeId) return '';
  const str = String(compositeId).replace(/[{}]/g, '').trim();
  if (!str.includes('_')) return str;
  return str.split('_')[0];
}

/**
 * Extracts a canonical uppercase UUID (without `{}`) if valid; returns `''` otherwise.
 * Rejects `ZERO_UUID` unless `allowZeroUuid` is explicitly set.
 */
export function extractValidGastrofoodUuid(value, { allowZeroUuid = false } = {}) {
  if (!value) return '';
  const raw = extractRawGastrofoodId(value);
  if (!UUID_REGEX.test(raw)) return '';
  const upper = raw.toUpperCase();
  if (!allowZeroUuid && upper === ZERO_UUID) return '';
  return upper;
}

/**
 * Wraps a valid UUID in `{...}` as required by XData `ValidateGroupsByDisponibility`
 * and `ValidateProductsByDisponibility` root JSON array payloads.
 */
export function formatBracedGastrofoodUuid(value) {
  const uuid = extractValidGastrofoodUuid(value);
  return uuid ? `{${uuid}}` : '';
}

function ensureBagUuid(candidate) {
  const existing = extractValidGastrofoodUuid(candidate);
  return existing ? existing.toLowerCase() : crypto.randomUUID();
}

function normalizePhoneDigitsWithoutDdi(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) {
    return digits.slice(2);
  }
  return digits.slice(0, 15);
}

/**
 * Normalizes payment strings into the official GastroFood / DataDivas descriptions:
 * `"Pix Online"`, `"Pix"`, `"Dinheiro"`, `"Debito com Maquininha"`, `"Cartao Credito"`.
 */
export function normalizeGastrofoodPaymentMethod(rawPagto, { isPixOnline = false } = {}) {
  if (isPixOnline) return 'Pix Online';
  const raw = String(rawPagto || '').trim();
  if (!raw) return 'Dinheiro';
  const norm = normalizeSearchText(raw);

  if (/\bpix\s+(online|automatico|qr\s*code|app|integrado)\b/.test(norm) || norm === 'pixonline') {
    return 'Pix Online';
  }
  if (/\bpix\b/.test(norm)) {
    return 'Pix';
  }
  if (/\bdebito\b/.test(norm)) {
    return 'Debito com Maquininha';
  }
  if (/\bcredito\b/.test(norm) || /\bcartao\b/.test(norm)) {
    return 'Cartao Credito';
  }
  if (/\bdinheiro\b/.test(norm) || /\bespecie\b/.test(norm)) {
    return 'Dinheiro';
  }
  return raw.slice(0, 30);
}

/**
 * Checks whether a R$ 0,00 catalog item is a legitimate free courtesy/condiment.
 */
export function isLegitimateZeroValueItem(name, description = '') {
  const text = normalizeSearchText(`${name || ''} ${description || ''}`);
  if (!text) return false;
  return ZERO_VALUE_EXCEPTIONS.some(term => text.includes(term));
}

/**
 * Extracts price from GastroFood option payloads (`ListaPreco[0].Preco` or direct fields).
 */
export function extractOptionPrice(option) {
  if (!option || typeof option !== 'object') return 0;
  if (Array.isArray(option.ListaPreco) && option.ListaPreco.length > 0) {
    const firstPrice = Number(option.ListaPreco[0]?.Preco ?? option.ListaPreco[0]?.preco ?? 0);
    if (!Number.isNaN(firstPrice)) return firstPrice;
  }
  const candidate = option.preco ?? option.price ?? option.Preco ?? option.Price ?? option.valor ?? 0;
  const parsed = Number(candidate);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * GastroFood product promotion = static `BnProduto.PrecoPromocao` (Double). The official web storefront applies it
 * unconditionally whenever `PrecoPromocao > 0` (no schedule/percentage/FK). Returns `0` when absent/invalid.
 */
export function extractGastrofoodPromoPrice(raw) {
  if (!raw || typeof raw !== 'object') return 0;
  const candidate = raw.PrecoPromocao ?? raw.precoPromocao ?? raw.pricePromotional ?? raw.preco_promocional ?? 0;
  const parsed = toSafeGastrofoodNumber(candidate, 0);
  return parsed > 0 ? Number(parsed.toFixed(2)) : 0;
}

/**
 * Canonical effective price rule (mirrors the storefront `product.price`):
 * `price = promoPrice > 0 ? promoPrice : basePrice`. `preco_original` is always the base price.
 */
export function resolveGastrofoodEffectivePrice({ basePrice = 0, promoPrice = 0 } = {}) {
  const base = Number(Math.max(0, toSafeGastrofoodNumber(basePrice, 0)).toFixed(2));
  const promo = toSafeGastrofoodNumber(promoPrice, 0);
  if (promo > 0) {
    const promoRounded = Number(promo.toFixed(2));
    return {
      preco_original: base,
      preco_promocional: promoRounded,
      em_promocao: true,
      price: promoRounded
    };
  }
  return {
    preco_original: base,
    preco_promocional: null,
    em_promocao: false,
    price: base
  };
}

function resolveImmutableBasePrice(entity, priceKey = 'price') {
  const rawOriginal = entity?.preco_original;
  if (rawOriginal !== null && rawOriginal !== undefined && rawOriginal !== '') {
    const parsed = toSafeGastrofoodNumber(rawOriginal, NaN);
    if (Number.isFinite(parsed)) return parsed;
  }
  return toSafeGastrofoodNumber(entity?.[priceKey], 0);
}

function normalizePromoMapKey(id) {
  return String(id || '').replace(/[{}]/g, '').trim().toUpperCase();
}

function lookupPromoEntry(promoMap, id) {
  if (!promoMap || !id) return null;
  const key = normalizePromoMapKey(extractRawGastrofoodId(id));
  if (!key) return null;
  if (promoMap instanceof Map) return promoMap.get(key) || null;
  if (typeof promoMap === 'object') return promoMap[key] || null;
  return null;
}

/**
 * Applies the live promotion overlay to catalog products.
 * - `promoMap`: `Map<UPPER(IdProduto), { basePrice, promoPrice }>` (absent = no promotion).
 * - Always recalculates from the immutable `preco_original` (seeded from `price` on first pass), so promotions that
 *   end revert immediately to the base price without waiting for the 60-minute `GetCardapioCompleto` lock.
 * - Default is pure (returns new objects). `{ mutate: true }` updates the same objects in place (keeps references
 *   held by the in-memory cache stable).
 */
export function applyGastrofoodPromotionsToProducts(produtos, promoMap, { mutate = false } = {}) {
  const list = Array.isArray(produtos) ? produtos : [];
  return list.map(p => {
    if (!p || typeof p !== 'object') return p;
    const base = resolveImmutableBasePrice(p, 'price');
    const entry = lookupPromoEntry(promoMap, p.id ?? p.IdProduto);
    const effective = resolveGastrofoodEffectivePrice({
      basePrice: base,
      promoPrice: entry ? entry.promoPrice : 0
    });
    const target = mutate ? p : { ...p };
    target.preco_original = effective.preco_original;
    target.preco_promocional = effective.preco_promocional;
    target.em_promocao = effective.em_promocao;
    target.price = effective.price;
    return target;
  });
}

/**
 * Applies the same overlay to step options (`cardapio_opcoes`) keyed by `produto_opcao_id`
 * (complement products are also `BnProduto` rows with their own `PrecoPromocao`). Mutates in place.
 */
export function applyGastrofoodPromotionsToSteps(passosByProduto, promoMap) {
  if (!passosByProduto) return passosByProduto;
  const lists = passosByProduto instanceof Map ? [...passosByProduto.values()] : Object.values(passosByProduto);
  for (const steps of lists) {
    for (const st of (Array.isArray(steps) ? steps : [])) {
      for (const opt of (Array.isArray(st?.opcoes) ? st.opcoes : [])) {
        if (!opt || typeof opt !== 'object') continue;
        const optUuid = extractValidGastrofoodUuid(opt.produto_opcao_id || '');
        const entry = optUuid ? lookupPromoEntry(promoMap, optUuid) : null;
        const hadOverlay = opt.preco_original !== undefined && opt.preco_original !== null;
        if (!entry && !hadOverlay && !(Number(opt.preco_promocional) > 0)) continue;
        const base = resolveImmutableBasePrice(opt, 'preco');
        const eff = resolveGastrofoodEffectivePrice({ basePrice: base, promoPrice: entry ? entry.promoPrice : 0 });
        opt.preco_original = eff.preco_original;
        opt.preco_promocional = eff.preco_promocional;
        opt.em_promocao = eff.em_promocao;
        opt.preco = eff.price;
      }
    }
  }
  return passosByProduto;
}

const PRODUCT_URL_UUID_REGEX = /\/produto\/([0-9a-f]{8})(?:-|%2d)([0-9a-f]{4})(?:-|%2d)([0-9a-f]{4})(?:-|%2d)([0-9a-f]{4})(?:-|%2d)([0-9a-f]{12})/i;
const ANY_UUID_REGEX = /\b([0-9a-f]{8})(?:-|%2d)([0-9a-f]{4})(?:-|%2d)([0-9a-f]{4})(?:-|%2d)([0-9a-f]{4})(?:-|%2d)([0-9a-f]{12})\b/i;

/**
 * Extracts the canonical uppercase product UUID from a storefront link (`/produto/<UUID>`), accepting both
 * standard hyphens and `%2D` (produced by `normalizeUrlsInText`), or from a bare UUID text. Returns `''` if none.
 */
export function extractGastrofoodProductUuidFromUrlOrText(text) {
  if (!text) return '';
  const raw = String(text);
  const m = raw.match(PRODUCT_URL_UUID_REGEX) || raw.match(ANY_UUID_REGEX);
  if (!m) return '';
  const uuid = `${m[1]}-${m[2]}-${m[3]}-${m[4]}-${m[5]}`.toUpperCase();
  return uuid === ZERO_UUID ? '' : uuid;
}

/**
 * Extracts ALL distinct product UUIDs from storefront links (`/produto/<UUID>`) inside a text.
 */
export function extractAllGastrofoodProductUuidsFromText(text) {
  if (!text) return [];
  const out = new Set();
  const re = new RegExp(PRODUCT_URL_UUID_REGEX.source, 'gi');
  for (const m of String(text).matchAll(re)) {
    const uuid = `${m[1]}-${m[2]}-${m[3]}-${m[4]}-${m[5]}`.toUpperCase();
    if (uuid !== ZERO_UUID) out.add(uuid);
  }
  return [...out];
}

export function formatBrlPrice(value) {
  return `R$ ${Number(toSafeGastrofoodNumber(value, 0)).toFixed(2).replace('.', ',')}`;
}

/**
 * Human price text for a catalog product, e.g. `De R$ 42,00 por R$ 39,00 (PROMOÇÃO ATIVA)`.
 */
export function buildGastrofoodPriceText(product, minDisplayPrice = null, { promoSuffix = ' (PROMOÇÃO ATIVA)' } = {}) {
  const effective = toSafeGastrofoodNumber(product?.price, 0);
  const promo = toSafeGastrofoodNumber(product?.preco_promocional, 0);
  const original = resolveImmutableBasePrice(product, 'price');
  if (product?.em_promocao === true && promo > 0) {
    return `De ${formatBrlPrice(original)} por ${formatBrlPrice(promo)}${promoSuffix}`;
  }
  const minPrice = toSafeGastrofoodNumber(minDisplayPrice, 0);
  if (effective === 0 && minPrice > 0) {
    return `A partir de ${formatBrlPrice(minPrice)}`;
  }
  return formatBrlPrice(effective);
}

/**
 * RAG price line (`Preço: De R$ 42,00 por R$ 39,00 (PROMOÇÃO)`), using in-memory overlay fields or persisted
 * `cardapio_produtos.preco_promocional` (base `price` is preserved in Supabase).
 */
export function formatGastrofoodRagPriceLine(product, minDisplayPrice = 0) {
  const base = resolveImmutableBasePrice(product, 'price');
  const promo = toSafeGastrofoodNumber(product?.preco_promocional, 0);
  if (promo > 0 && product?.em_promocao !== false) {
    return `Preço: De ${formatBrlPrice(base)} por ${formatBrlPrice(promo)} (PROMOÇÃO)\n`;
  }
  const basePrice = toSafeGastrofoodNumber(product?.price, 0);
  const minPrice = toSafeGastrofoodNumber(minDisplayPrice, 0);
  return basePrice === 0 && minPrice > 0
    ? `Preço: A partir de ${formatBrlPrice(minPrice)}\n`
    : `Preço: ${formatBrlPrice(basePrice)}\n`;
}

function hasExplicitNonOneStatus(entity) {
  if (!entity || typeof entity !== 'object') return false;
  const rawStatus = entity.Status ?? entity.status;
  if (rawStatus === undefined || rawStatus === null || rawStatus === '') return false;
  return Number(rawStatus) !== 1;
}

/**
 * Spec #3 — Validates whether a catalog group should be visible for Delivery/Chatbot:
 * - `TipoGrupo === 1` when defined (excludes `TipoGrupo === 2` internal step/complement groups)
 * - `MostrarDelivery !== false` / `delivery !== false`
 * - `TemProduto !== false`
 * - `Status === 1` when defined (`0, 2, 3` excluded)
 * - `ativo / active !== false`
 * Backwards-compatible with cached Supabase rows that omit XData PascalCase fields.
 */
export function shouldKeepCatalogGroup(group) {
  if (!group || typeof group !== 'object') return false;
  if (group.ativo === false || group.active === false || group.Ativo === false || group.Active === false) {
    return false;
  }
  if (hasExplicitNonOneStatus(group)) {
    return false;
  }
  const rawTipo = group.TipoGrupo ?? group.tipo_grupo ?? group.tipoGrupo;
  if (rawTipo !== undefined && rawTipo !== null && rawTipo !== '' && Number(rawTipo) !== 1) {
    return false;
  }
  if (
    group.MostrarDelivery === false ||
    group.mostrar_delivery === false ||
    group.mostrarDelivery === false ||
    group.delivery === false ||
    group.Delivery === false
  ) {
    return false;
  }
  if (group.TemProduto === false || group.tem_produto === false || group.temProduto === false) {
    return false;
  }
  return true;
}

/**
 * Spec #3 — Checks whether a `ProdutoComPassos` step is active (`Status === 1` and `FkGrupo.Status === 1` when defined).
 * Note: `ps.FkGrupo.TipoGrupo` on steps is naturally `2` (internal step group), so `TipoGrupo` is NOT required to be `1` here.
 */
export function isCatalogStepActive(step) {
  if (!step || typeof step !== 'object') return false;
  if (step.Ativo === false || step.ativo === false || step.active === false || step.Active === false) {
    return false;
  }
  if (hasExplicitNonOneStatus(step)) {
    return false;
  }
  const fkGrupo = step.FkGrupo || step.fkGrupo || null;
  if (fkGrupo && typeof fkGrupo === 'object') {
    if (fkGrupo.Ativo === false || fkGrupo.ativo === false || fkGrupo.active === false) return false;
    if (hasExplicitNonOneStatus(fkGrupo)) return false;
  }
  return true;
}

/**
 * Spec #3 — Checks whether a step option in `ProdutoComPassos` / `cardapio_opcoes` is active (`Status === 1` when defined).
 */
export function isCatalogOptionActive(option) {
  if (!option || typeof option !== 'object') return false;
  if (option.Ativo === false || option.ativo === false || option.active === false || option.Active === false) {
    return false;
  }
  if (hasExplicitNonOneStatus(option)) {
    return false;
  }
  return true;
}

/**
 * Parses live GastroFood `ProdutoComPassos` response into canonical step & option objects,
 * strictly enforcing Spec #3 (`Status === 1` on product, steps, `FkGrupo`, and options).
 */
export function parseGastrofoodStepsResponse(stepsData, productId) {
  const productRaw = stepsData?.product && typeof stepsData.product === 'object' ? stepsData.product : null;
  let productMeta = null;

  if (productRaw) {
    const rawProdStatus = productRaw.Status ?? productRaw.status;
    const prodMostrarDelivery = productRaw.MostrarDelivery ?? productRaw.mostrar_delivery ?? productRaw.delivery;
    const parentGroup = productRaw.FkGrupo || productRaw.fkGrupo || null;
    const prodActive =
      productRaw.Ativo !== false &&
      productRaw.ativo !== false &&
      productRaw.active !== false &&
      prodMostrarDelivery !== false &&
      !hasExplicitNonOneStatus(productRaw) &&
      (!parentGroup || shouldKeepCatalogGroup(parentGroup));

    productMeta = {
      id: String(productRaw.IdProduto || productRaw.id || productId || ''),
      grupo_id: parentGroup?.IdGrupo ? String(parentGroup.IdGrupo) : null,
      codigo: String(productRaw.Codigo || productRaw.code || '').trim(),
      codigo_pdv: String(productRaw.CodigoPdv || productRaw.externalCode || '').trim(),
      name: String(productRaw.Descricao || productRaw.name || '').trim(),
      // `price` = effective (storefront rule: PrecoPromocao > 0 ? PrecoPromocao : ListaPreco[0].Preco);
      // `preco_original` = immutable base persisted in `cardapio_produtos.price`.
      ...resolveGastrofoodEffectivePrice({
        basePrice: extractOptionPrice(productRaw),
        promoPrice: extractGastrofoodPromoPrice(productRaw)
      }),
      status: (rawProdStatus !== undefined && rawProdStatus !== null && rawProdStatus !== '') ? Number(rawProdStatus) : 1,
      mostrar_delivery: prodMostrarDelivery !== false,
      ativo: prodActive
    };
  }

  let passosList = [];
  if (Array.isArray(stepsData)) passosList = stepsData;
  else if (Array.isArray(stepsData?.passos)) passosList = stepsData.passos;
  else if (Array.isArray(stepsData?.ListaPassos)) passosList = stepsData.ListaPassos;
  else if (Array.isArray(stepsData?.data?.passos)) passosList = stepsData.data.passos;
  else if (Array.isArray(stepsData?.data)) passosList = stepsData.data;

  const resolvedProductId = String(productId || productMeta?.id || '');
  const passos = [];

  for (let i = 0; i < passosList.length; i++) {
    const ps = passosList[i];
    if (!isCatalogStepActive(ps)) continue;

    const rawPassoId = extractRawGastrofoodId(ps.IdProdutoPassos || ps.id || ps.Id || ps.PassoId || `step_${i}`);
    const compositePassoId = resolvedProductId && !rawPassoId.includes('_')
      ? `${rawPassoId}_${resolvedProductId}`
      : rawPassoId;

    const perguntaText = String(
      ps.Pergunta || ps.pergunta || ps.SubTitulo || ps.sub_titulo || ps.FkGrupo?.Descricao || ps.Nome || ps.nome || 'Opções'
    ).trim() || 'Opções';
    const subTituloText = String(ps.SubTitulo || ps.sub_titulo || '').trim();

    const qtdMin = Math.max(0, Number(ps.QtdMin ?? ps.qtd_min ?? 0) || 0);
    const rawMax = Number(ps.QtdMax ?? ps.qtd_max ?? 1);
    const qtdMax = Math.max(qtdMin, Number.isNaN(rawMax) ? 1 : rawMax);
    const qtdFree = Math.max(0, Number(ps.QtdFree ?? ps.qtd_free ?? 0) || 0);
    const rawNumPasso = Number(ps.NumeroPasso ?? ps.numero_passo ?? ps.ordem ?? (i + 1));
    const numeroPasso = Number.isFinite(rawNumPasso) ? rawNumPasso : (i + 1);
    const rawTipoCalc = Number(ps.TipoCalcCustom ?? ps.tipo_calc_custom ?? 0);
    const tipoCalcCustom = Number.isFinite(rawTipoCalc) && [0, 1, 2].includes(rawTipoCalc) ? rawTipoCalc : 0;
    const obrigatorio = Boolean(ps.Obrigatoriedade === true || ps.obrigatorio === true);
    const passoAdicionais = Boolean(ps.PassoAdicionais === true || ps.passo_adicionais === true);
    const fkGrupoId = extractValidGastrofoodUuid(ps.FkGrupo?.IdGrupo || ps.fk_grupo_id || '') || null;

    const rawOpcoes = Array.isArray(ps.ListaProdutos)
      ? ps.ListaProdutos
      : (Array.isArray(ps.opcoes) ? ps.opcoes : (Array.isArray(ps.Itens) ? ps.Itens : []));

    const opcoes = [];
    for (let j = 0; j < rawOpcoes.length; j++) {
      const opt = rawOpcoes[j];
      if (!isCatalogOptionActive(opt)) continue;

      const descricao = String(opt.Descricao || opt.descricao || opt.Name || opt.name || '').trim();
      if (!descricao) continue; // Guards corrupt blank GastroFood rows like Código 1064

      const rawOptSource = String(opt.IdProduto || opt.produto_opcao_id || opt.id || opt.Id || opt.Codigo || `opt_${j}`);
      const cleanRawOptId = extractRawGastrofoodId(rawOptSource);
      const compositeOptId = rawOptSource.includes('_')
        ? rawOptSource
        : `${cleanRawOptId}_${compositePassoId}`;
      const optionProductUuid = extractValidGastrofoodUuid(opt.IdProduto || opt.produto_opcao_id || cleanRawOptId) || null;

      const rawOrdem = Number(opt.Ordem ?? opt.ordem ?? j);
      opcoes.push({
        id: compositeOptId,
        raw_opcao_id: cleanRawOptId,
        produto_opcao_id: optionProductUuid,
        passo_id: compositePassoId,
        codigo: String(opt.Codigo || opt.codigo || opt.code || '').trim(),
        codigo_pdv: String(opt.CodigoPdv || opt.codigo_pdv || opt.externalCode || '').trim(),
        descricao,
        ...(() => {
          const optEff = resolveGastrofoodEffectivePrice({
            basePrice: extractOptionPrice(opt),
            promoPrice: extractGastrofoodPromoPrice(opt)
          });
          return optEff.em_promocao
            ? { preco: optEff.price, preco_original: optEff.preco_original, preco_promocional: optEff.preco_promocional, em_promocao: true }
            : { preco: optEff.price };
        })(),
        imagem: opt.Imagem || opt.imagem || null,
        ativo: true,
        status: 1,
        ordem: Number.isFinite(rawOrdem) ? rawOrdem : j
      });
    }

    const rawPassoOrdem = Number(ps.NumeroPasso ?? ps.ordem ?? i);
    passos.push({
      id: compositePassoId,
      raw_passo_id: rawPassoId,
      fk_grupo_id: fkGrupoId,
      produto_id: resolvedProductId,
      pergunta: perguntaText,
      sub_titulo: subTituloText || perguntaText,
      qtd_min: qtdMin,
      qtd_max: qtdMax,
      qtd_free: qtdFree,
      numero_passo: numeroPasso,
      tipo_calc_custom: tipoCalcCustom,
      obrigatorio,
      passo_adicionais: passoAdicionais,
      ordem: Number.isFinite(rawPassoOrdem) ? rawPassoOrdem : i,
      ativo: true,
      status: 1,
      opcoes
    });
  }

  passos.sort((a, b) => (a.numero_passo ?? a.ordem ?? 0) - (b.numero_passo ?? b.ordem ?? 0));
  return { productMeta, passos };
}

/**
 * Spec #3 — Determines whether a product is valid and available for Delivery/Chatbot:
 * - Enforces `ativo/active !== false`, `Status === 1` (rejects `0, 2, 3`), `MostrarDelivery/delivery !== false`,
 *   and parent group validity when provided.
 * - Keeps R$ 0,00 products that derive pricing/choices from active steps (like Refrigerante 600ml, 2L, Açaí, Pizza).
 */
export function shouldKeepCatalogProduct(product, productSteps = [], group = null) {
  if (!product || typeof product !== 'object') return false;
  if (product.ativo === false || product.active === false || product.Ativo === false || product.Active === false) {
    return false;
  }
  if (hasExplicitNonOneStatus(product)) {
    return false;
  }
  if (
    product.MostrarDelivery === false ||
    product.mostrar_delivery === false ||
    product.mostrarDelivery === false ||
    product.delivery === false ||
    product.Delivery === false
  ) {
    return false;
  }

  const parentGroup = group || product.FkGrupo || product.fkGrupo || null;
  if (parentGroup && !shouldKeepCatalogGroup(parentGroup)) {
    return false;
  }

  const price = Number(product.price ?? product.preco ?? product.Price ?? product.Preco ?? 0);
  if (price > 0) return true;
  if (isLegitimateZeroValueItem(product.name || product.Descricao || product.descricao, product.description || '')) {
    return true;
  }
  if (
    Array.isArray(productSteps) &&
    productSteps.some(st => isCatalogStepActive(st) && Array.isArray(st.opcoes) && st.opcoes.some(o => isCatalogOptionActive(o)))
  ) {
    return true;
  }
  return false;
}

/**
 * Convenience Spec #3 catalog filter for `GetCardapioCompleto` / cached catalogs.
 */
export function filterGastrofoodCatalog({ grupos = [], produtos = [], passosByProduto = null } = {}) {
  const groupList = Array.isArray(grupos) ? grupos : [];
  const validGroups = groupList.filter(g => shouldKeepCatalogGroup(g));
  const groupMapById = new Map();
  for (const g of groupList) {
    const gid = String(g?.id ?? g?.IdGrupo ?? g?.code ?? '').trim();
    if (gid) groupMapById.set(gid, g);
  }

  const getSteps = (produtoId) => {
    if (!passosByProduto) return [];
    if (passosByProduto instanceof Map) return passosByProduto.get(produtoId) || [];
    return passosByProduto?.[produtoId] || [];
  };

  const validProducts = (Array.isArray(produtos) ? produtos : []).filter(p => {
    const gid = String(p?.grupo_id ?? p?.groupId ?? p?.GrupoId ?? p?.FkGrupo?.IdGrupo ?? '').trim();
    const matchedGroup = gid && groupMapById.has(gid) ? groupMapById.get(gid) : null;
    return shouldKeepCatalogProduct(p, getSteps(p?.id), matchedGroup);
  });

  return { grupos: validGroups, produtos: validProducts };
}

/**
 * Returns a product's effective minimum display price (computing minimum required option cost
 * for "A partir de" zero-base items while respecting `TipoCalcCustom` 0, 1, and 2).
 */
export function computeProductMinDisplayPrice(product, productSteps = []) {
  const base = Number(product?.price || 0);
  if (base > 0) return Number(base.toFixed(2));
  if (!Array.isArray(productSteps) || productSteps.length === 0) return 0;

  let addedFromSteps = 0;
  for (const st of productSteps) {
    if (!isCatalogStepActive(st) || !Array.isArray(st.opcoes)) continue;
    const activeOpts = st.opcoes.filter(o => isCatalogOptionActive(o));
    if (activeOpts.length === 0) continue;

    const minNeeded = Math.max(0, Number(st.qtd_min ?? 0));
    const freeQuota = Math.max(0, Number(st.qtd_free ?? 0));
    const isRequired = Boolean(st.obrigatorio || minNeeded > 0);
    if (!isRequired) continue;

    const effectiveNeeded = Math.max(1, minNeeded);
    if (freeQuota >= effectiveNeeded) continue;
    const paidSlots = Math.max(0, effectiveNeeded - freeQuota);
    if (paidSlots === 0) continue;

    const typeCalc = Number(st.tipo_calc_custom ?? st.TipoCalcCustom ?? 0) || 0;
    const priced = activeOpts.map(o => Number(o.preco || 0)).filter(p => p >= 0).sort((a, b) => a - b);
    if (priced.length > 0) {
      const nonZero = priced.filter(p => p > 0);
      const minOpt = nonZero.length > 0 && priced[0] === 0 && minNeeded > 0 && activeOpts.length === nonZero.length
        ? nonZero[0]
        : priced[0];
      // For TipoCalcCustom 1 (média) and 2 (maior preço), choosing `effectiveNeeded` units of the cheapest option costs `1 * minOpt`!
      if (typeCalc === 1 || typeCalc === 2) {
        addedFromSteps += minOpt;
      } else {
        addedFromSteps += minOpt * paidSlots;
      }
    }
  }
  return Number((base + addedFromSteps).toFixed(2));
}

function scoreTextMatch(queryRaw, candidateRaw) {
  const qNorm = applyCulinarySpellingAliases(normalizeSearchText(queryRaw));
  const cNorm = applyCulinarySpellingAliases(normalizeSearchText(candidateRaw));
  if (!qNorm || !cNorm) return 0;
  if (qNorm === cNorm) return 1000;

  const qTokens = tokenizeSearchTerms(qNorm);
  const cTokens = tokenizeSearchTerms(cNorm);
  if (qTokens.length === 0 || cTokens.length === 0) return 0;

  let score = 0;
  if (cNorm.startsWith(qNorm)) score = 700;
  else if (qNorm.startsWith(cNorm) && cNorm.length >= 3) score = 650;
  else if (cNorm.includes(qNorm)) score = 580;
  else if (qNorm.includes(cNorm) && cNorm.length >= 3) score = 540;

  const cSet = new Set(cTokens);
  const overlap = qTokens.filter(t => cSet.has(t) || cTokens.some(ct => ct.startsWith(t) || (ct.length >= 4 && t.startsWith(ct))));
  const overlapRatioQuery = overlap.length / qTokens.length;
  const overlapRatioCand = overlap.length / cTokens.length;

  if (score === 0 && overlap.length > 0) {
    score = Math.round(overlapRatioQuery * 380 + overlapRatioCand * 140);
  } else if (score > 0) {
    score += Math.round(overlapRatioCand * 80);
  }

  for (const mod of MODIFIER_TOKENS) {
    const qHas = qTokens.includes(mod);
    const cHas = cTokens.includes(mod);
    if (qHas && !cHas) score -= 220;
    else if (!qHas && cHas) score -= 90;
  }

  score -= Math.min(40, Math.abs(cTokens.length - qTokens.length) * 8);
  return Math.max(0, score);
}

function computeNestedContainerScore(queryRaw, opt, optScore, parentProduct, activeSteps) {
  const qTokens = tokenizeSearchTerms(queryRaw);
  const optTokens = tokenizeSearchTerms(opt.descricao);
  const parentTokens = tokenizeSearchTerms(parentProduct?.name || '');
  const combinedSet = new Set([...optTokens, ...parentTokens]);

  let matchedTokens = 0;
  for (const t of qTokens) {
    if (combinedSet.has(t) || [...combinedSet].some(ct => ct.startsWith(t) || (ct.length >= 4 && t.startsWith(ct)))) {
      matchedTokens++;
    }
  }
  const tokenCoverageRatio = qTokens.length > 0 ? (matchedTokens / qTokens.length) : 0;
  const coverageAdjustment = tokenCoverageRatio === 1 ? 260 : (tokenCoverageRatio < 0.7 ? -220 : 0);

  const activeCount = (activeSteps || []).filter(s => isCatalogStepActive(s)).length;
  let simplicityAdjustment = 0;
  if (activeCount <= 1) simplicityAdjustment = 240;
  else if (activeCount === 2) simplicityAdjustment = 140;
  else simplicityAdjustment = -(activeCount - 2) * 140;

  const isComboParent = normalizeSearchText(parentProduct?.name || '').includes('combo');
  const queryMentionsCombo = normalizeSearchText(queryRaw).includes('combo');
  const comboPenalty = (isComboParent && !queryMentionsCombo) ? -160 : 0;

  return Math.max(0, Math.round(optScore + coverageAdjustment + simplicityAdjustment + comboPenalty));
}

/**
 * Searches parent products AND nested subitems/flavors/sides (`cardapio_opcoes`),
 * strictly respecting Spec #3 group, product, step, and option availability flags.
 */
export function searchCatalogAndSubitems({ produtos = [], grupos = [], passosByProduto = new Map(), termo = '', limit = 15 }) {
  const resolveCatalogPromoFields = (p) => {
    const promo = toSafeGastrofoodNumber(p?.preco_promocional, 0);
    const emPromocao = p?.em_promocao === true && promo > 0;
    return {
      preco_original: resolveImmutableBasePrice(p, 'price'),
      preco_promocional: emPromocao ? promo : null,
      em_promocao: emPromocao
    };
  };
  const grupoMap = new Map();
  const rawGroupById = new Map();
  for (const g of (grupos || [])) {
    const gid = String(g?.id ?? g?.IdGrupo ?? '').trim();
    if (!gid) continue;
    rawGroupById.set(gid, g);
    if (shouldKeepCatalogGroup(g)) {
      grupoMap.set(gid, g.descricao || g.description || g.Descricao || 'Geral');
    }
  }

  const getSteps = (produtoId) => {
    if (passosByProduto instanceof Map) return passosByProduto.get(produtoId) || [];
    return passosByProduto?.[produtoId] || [];
  };

  const activeProducts = (produtos || []).filter(p => {
    const gid = String(p?.grupo_id ?? p?.groupId ?? p?.GrupoId ?? '').trim();
    const matchedGroup = gid && rawGroupById.has(gid) ? rawGroupById.get(gid) : null;
    return shouldKeepCatalogProduct(p, getSteps(p?.id), matchedGroup);
  });
  const cleanTerm = normalizeSearchText(termo);

  const ranked = [];
  const subitemHighlights = [];

  for (const p of activeProducts) {
    const gid = String(p?.grupo_id ?? p?.groupId ?? '').trim();
    const catName = grupoMap.get(gid) || p.categoria || 'Geral';
    const steps = getSteps(p.id).filter(st => isCatalogStepActive(st));
    const minDisplayPrice = computeProductMinDisplayPrice(p, steps);

    const parentScore = cleanTerm
      ? Math.max(
          scoreTextMatch(cleanTerm, p.name),
          Math.round(scoreTextMatch(cleanTerm, p.description || '') * 0.65),
          Math.round(scoreTextMatch(cleanTerm, catName) * 0.55)
        )
      : 100;

    const matchedSubitems = [];
    let bestOptionRankScore = 0;

    for (const st of steps) {
      for (const opt of (st.opcoes || [])) {
        if (!isCatalogOptionActive(opt)) continue;
        const optScore = cleanTerm ? scoreTextMatch(cleanTerm, opt.descricao) : 0;
        if (optScore >= 240) {
          const nestedRankScore = computeNestedContainerScore(cleanTerm, opt, optScore, p, steps);
          if (nestedRankScore > bestOptionRankScore) bestOptionRankScore = nestedRankScore;
          const freeQuota = Number(st.qtd_free ?? 0);
          const typeCalc = Number(st.tipo_calc_custom ?? 0) || 0;
          const optPrice = Number(opt.preco || 0);
          const includedInBase = freeQuota > 0 && Number(p.price || 0) > 0;
          const cotaInfo = includedInBase
            ? `Incluso na cota grátis do passo (${freeQuota} grátis; após cota +R$ ${optPrice.toFixed(2)})`
            : typeCalc === 1
              ? `R$ ${optPrice.toFixed(2)} (cobrado pela média das opções escolhidas neste passo)`
              : typeCalc === 2
                ? `R$ ${optPrice.toFixed(2)} (cobrado pelo maior preço entre as opções escolhidas neste passo)`
                : optPrice > 0
                  ? `R$ ${optPrice.toFixed(2)}${Number(p.price || 0) === 0 ? ' (preço desta opção)' : ' (adicional)'}`
                  : 'Grátis (R$ 0,00)';

          const matchEntry = {
            produto_pai_id: p.id,
            produto_pai_nome: p.name,
            produto_pai_preco: minDisplayPrice,
            passo_id: st.raw_passo_id || extractRawGastrofoodId(st.id),
            passo_nome: st.pergunta || st.sub_titulo,
            numero_passo: st.numero_passo ?? 1,
            tipo_calc_custom: typeCalc,
            qtd_free: freeQuota,
            opcao_id: opt.produto_opcao_id || opt.raw_opcao_id || extractRawGastrofoodId(opt.id),
            opcao_codigo: opt.codigo || '',
            opcao_codigo_pdv: opt.codigo_pdv || '',
            opcao_nome: opt.descricao,
            preco_opcao: optPrice,
            cota_gratis_info: cotaInfo,
            _score: nestedRankScore
          };
          matchedSubitems.push(matchEntry);
          subitemHighlights.push(matchEntry);
        }
      }
    }

    const combinedScore = Math.max(parentScore, bestOptionRankScore);
    if (!cleanTerm || combinedScore >= 220) {
      matchedSubitems.sort((a, b) => b._score - a._score);
      const formattedPassosResumo = steps.map(st => {
        const free = Number(st.qtd_free ?? 0);
        const obg = Boolean(st.obrigatorio || Number(st.qtd_min || 0) > 0);
        return `${st.pergunta || st.sub_titulo}${obg ? ' [OBRIGATÓRIO]' : ''}${free > 0 ? ` [${free} grátis]` : ''}`;
      });

      const promoFields = resolveCatalogPromoFields(p);
      ranked.push({
        id: p.id,
        codigo: p.codigo || '',
        codigo_pdv: p.codigo_pdv || '',
        nome: p.name,
        categoria: catName,
        preco: Number(p.price || 0),
        preco_exibicao: minDisplayPrice,
        ...promoFields,
        preco_texto: buildGastrofoodPriceText(p, minDisplayPrice),
        descricao: p.description ? String(p.description).slice(0, 180) : '',
        possui_passos: steps.length > 0,
        passos_resumo: formattedPassosResumo,
        subitens_correspondentes: matchedSubitems.slice(0, 8).map(({ _score, ...rest }) => rest),
        _score: combinedScore
      });
    }
  }

  ranked.sort((a, b) => b._score - a._score || a.preco_exibicao - b.preco_exibicao);
  subitemHighlights.sort((a, b) => b._score - a._score || a.produto_pai_preco - b.produto_pai_preco);

  return {
    total_disponivel: activeProducts.length,
    resultados: ranked.slice(0, limit).map(({ _score, ...rest }) => rest),
    encontrados_como_sabores_ou_adicionais: subitemHighlights.slice(0, 12).map(({ _score, ...rest }) => rest)
  };
}

/**
 * Collects all distinct valid GastroFood `BnProduto` UUIDs (`produto_opcao_id` / `raw_opcao_id` / `id` prefix)
 * across active and cached-inactive step options (plus optional `productId`) for batch `ValidateProductsByDisponibility`.
 */
export function collectStepProductUuidsForDisponibility(steps = [], productId = '') {
  const uuids = [];
  const seen = new Set();
  const pushIfValid = (candidate) => {
    const clean = extractValidGastrofoodUuid(candidate);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      uuids.push(clean);
    }
  };
  if (productId) pushIfValid(productId);
  for (const st of (Array.isArray(steps) ? steps : [])) {
    if (!st || typeof st !== 'object') continue;
    for (const opt of (Array.isArray(st.opcoes) ? st.opcoes : [])) {
      if (!opt || typeof opt !== 'object') continue;
      pushIfValid(opt.produto_opcao_id || opt.raw_opcao_id || opt.id);
    }
    for (const inactiveOpt of (Array.isArray(st._inactiveOpcoes) ? st._inactiveOpcoes : [])) {
      if (!inactiveOpt || typeof inactiveOpt !== 'object') continue;
      pushIfValid(inactiveOpt.produto_opcao_id || inactiveOpt.raw_opcao_id || inactiveOpt.id);
    }
  }
  return uuids;
}

/**
 * Filters step options in memory against a live/cached `availableSet` (normalized uppercase UUIDs without `{}`)
 * returned by `filterAvailableGastrofoodProductIds`, tracking newly paused options (for DB self-healing `{ ativo: false }`)
 * and previously inactive options that became available again (`reactivatedOptionUuids`).
 */
export function applyLiveDisponibilityToProductSteps(steps = [], availableSet = null, { mutate = true, restoreReactivated = false } = {}) {
  if (!(availableSet instanceof Set)) {
    return {
      steps: Array.isArray(steps) ? steps : [],
      newlyUnavailableOptionUuids: [],
      newlyUnavailableOptionRowIds: [],
      reactivatedOptionUuids: []
    };
  }

  const newlyUnavailableUuidsSet = new Set();
  const newlyUnavailableRowIds = [];
  const reactivatedUuidsSet = new Set();

  const nextSteps = (Array.isArray(steps) ? steps : []).map((st) => {
    if (!st || typeof st !== 'object') return st;
    const activeOpts = Array.isArray(st.opcoes) ? st.opcoes : [];
    const inactiveOpts = Array.isArray(st._inactiveOpcoes) ? [...st._inactiveOpcoes] : [];
    const keptOpts = [];

    for (const opt of activeOpts) {
      if (!opt || typeof opt !== 'object') continue;
      const optUuid = extractValidGastrofoodUuid(opt.produto_opcao_id || opt.raw_opcao_id || opt.id);
      if (optUuid && !availableSet.has(optUuid)) {
        newlyUnavailableUuidsSet.add(optUuid);
        if (opt.id) newlyUnavailableRowIds.push(opt.id);
        const pausedClone = { ...opt, ativo: false };
        if (!inactiveOpts.some((io) => String(io?.id || '') === String(pausedClone.id || ''))) {
          inactiveOpts.push(pausedClone);
        }
        continue;
      }
      keptOpts.push(opt);
    }

    const remainingInactiveOpts = [];
    for (const inact of inactiveOpts) {
      if (!inact || typeof inact !== 'object') continue;
      const inactUuid = extractValidGastrofoodUuid(inact.produto_opcao_id || inact.raw_opcao_id || inact.id);
      if (inactUuid && availableSet.has(inactUuid) && !newlyUnavailableUuidsSet.has(inactUuid)) {
        reactivatedUuidsSet.add(inactUuid);
        if (restoreReactivated) {
          const restoredOpt = { ...inact, ativo: true };
          if (!keptOpts.some((ko) => String(ko?.id || '') === String(restoredOpt.id || ''))) {
            keptOpts.push(restoredOpt);
          }
          continue;
        }
      }
      remainingInactiveOpts.push(inact);
    }

    if (restoreReactivated && reactivatedUuidsSet.size > 0) {
      keptOpts.sort((a, b) => (Number(a?.ordem ?? 0) - Number(b?.ordem ?? 0)) || String(a?.descricao || '').localeCompare(String(b?.descricao || '')));
    }

    const finalInactive = restoreReactivated ? remainingInactiveOpts : inactiveOpts;

    if (mutate) {
      st.opcoes = keptOpts;
      st._inactiveOpcoes = finalInactive;
      return st;
    }
    return {
      ...st,
      opcoes: keptOpts,
      _inactiveOpcoes: finalInactive
    };
  });

  return {
    steps: nextSteps,
    newlyUnavailableOptionUuids: [...newlyUnavailableUuidsSet],
    newlyUnavailableOptionRowIds: newlyUnavailableRowIds,
    reactivatedOptionUuids: [...reactivatedUuidsSet]
  };
}

/**
 * Formats steps cleanly for Gemini tool responses so the model understands mandatory flags,
 * `qtd_gratis`, `tipo_calc_custom` (0=soma, 1=média, 2=maior preço), and exact option codes/prices.
 */
export function formatStepsForAITool(product, steps = [], { availableSet = null } = {}) {
  const effectiveSteps = (availableSet instanceof Set)
    ? applyLiveDisponibilityToProductSteps(steps, availableSet, { mutate: false }).steps
    : (steps || []);
  const basePrice = Number(product?.price || 0);
  const formattedPassos = effectiveSteps
    .filter(st => isCatalogStepActive(st))
    .sort((a, b) => (a.numero_passo ?? a.ordem ?? 0) - (b.numero_passo ?? b.ordem ?? 0))
    .map(st => {
      const qtdMin = Number(st.qtd_min ?? 0);
      const qtdMax = Number(st.qtd_max ?? 1);
      const qtdFree = Number(st.qtd_free ?? 0);
      const typeCalc = Number(st.tipo_calc_custom ?? st.TipoCalcCustom ?? 0) || 0;
      const obrigatorio = Boolean(st.obrigatorio || qtdMin > 0);
      const rawPassoId = st.raw_passo_id || extractRawGastrofoodId(st.id);
      const rawNumPasso = Number(st.numero_passo ?? 1);

      let regraCobranca = '';
      if (typeCalc === 1) {
        regraCobranca = `Cobrança pela MÉDIA (rateio) dos preços das opções selecionadas neste passo.`;
      } else if (typeCalc === 2) {
        regraCobranca = `Cobrança pelo MAIOR PREÇO entre as opções selecionadas neste passo.`;
      } else if (qtdFree > 0) {
        regraCobranca = `${qtdFree} unidade(s)/item(ns) GRÁTIS já inclusos na cota deste passo (valor R$ 0,00). Itens extras além dos ${qtdFree} grátis serão cobrados pelo valor unitário de cada opção.`;
      } else if (basePrice === 0) {
        regraCobranca = `Produto com preço definido pela escolha deste passo (some o preço da opção escolhida).`;
      } else {
        regraCobranca = `Cada item selecionado soma seu respectivo preço adicional ao valor base do produto.`;
      }

      return {
        passo_id: rawPassoId,
        numero_passo: Number.isFinite(rawNumPasso) ? rawNumPasso : 1,
        tipo_calc_custom: typeCalc,
        pergunta: st.pergunta || st.sub_titulo || 'Opções',
        obrigatorio,
        qtd_minima: qtdMin,
        qtd_maxima: qtdMax,
        qtd_gratis: qtdFree,
        regra_cobranca: regraCobranca,
        opcoes: (st.opcoes || [])
          .filter(o => isCatalogOptionActive(o) && String(o.descricao || '').trim().length > 0)
          .map(o => {
            const p = Number(o.preco || 0);
            const optId = o.produto_opcao_id || o.raw_opcao_id || extractRawGastrofoodId(o.id);
            return {
              id: optId,
              codigo: o.codigo || '',
              codigo_pdv: o.codigo_pdv || '',
              descricao: o.descricao,
              preco: p,
              texto_preco: typeCalc === 1
                ? `R$ ${p.toFixed(2).replace('.', ',')} (média entre escolhas)`
                : typeCalc === 2
                  ? `R$ ${p.toFixed(2).replace('.', ',')} (prevalece o maior preço)`
                  : qtdFree > 0
                    ? `R$ 0,00 dentro dos ${qtdFree} grátis (após cota: +R$ ${p.toFixed(2).replace('.', ',')})`
                    : (p > 0 ? `+R$ ${p.toFixed(2).replace('.', ',')}` : 'Grátis')
            };
          })
      };
    });

  const promoPrice = toSafeGastrofoodNumber(product?.preco_promocional, 0);
  const emPromocao = product?.em_promocao === true && promoPrice > 0;
  return {
    produto_id: product?.id || '',
    codigo: product?.codigo || '',
    codigo_pdv: product?.codigo_pdv || '',
    produto: product?.name || '',
    preco_base: basePrice,
    preco_original: resolveImmutableBasePrice(product, 'price'),
    preco_promocional: emPromocao ? promoPrice : null,
    em_promocao: emPromocao,
    preco_texto: buildGastrofoodPriceText(product),
    possui_passos: formattedPassos.length > 0,
    passos: formattedPassos
  };
}

function isBooleanNegativeInput(value) {
  const norm = normalizeSearchText(value);
  return norm === 'nao' || norm.startsWith('nao ') || norm.startsWith('sem ') || norm === 'nenhum' || norm === 'nenhuma';
}

/**
 * Matches a single requested custom option against the active steps of a product.
 * Supports UUID `id` (`produto_opcao_id`), numeric `Codigo`, `CodigoPdv`, exact text, or fuzzy synonym match.
 */
export function matchOptionAcrossSteps(steps = [], requestedOpt = {}) {
  const reqId = extractRawGastrofoodId(requestedOpt.id || '');
  const reqCode = String(requestedOpt.code || requestedOpt.codigo || '').trim();
  const reqCodePdv = String(requestedOpt.codePdv || requestedOpt.codigo_pdv || '').trim();
  const reqFkPasso = extractRawGastrofoodId(requestedOpt.fkPasso || requestedOpt.stepId || '');
  const reqName = String(requestedOpt.name || requestedOpt.descricao || requestedOpt.opcao || '').trim();

  const activeSteps = (steps || []).filter(st => isCatalogStepActive(st));
  const candidateSteps = reqFkPasso
    ? activeSteps.filter(st => extractRawGastrofoodId(st.id) === reqFkPasso || st.raw_passo_id === reqFkPasso)
    : activeSteps;
  const searchSteps = candidateSteps.length > 0 ? candidateSteps : activeSteps;

  let bestMatch = null;
  let bestScore = -1;

  for (const st of searchSteps) {
    for (const opt of (st.opcoes || [])) {
      if (!isCatalogOptionActive(opt)) continue;
      const optRawId = opt.raw_opcao_id || extractRawGastrofoodId(opt.id);
      const optProdUuid = opt.produto_opcao_id ? extractRawGastrofoodId(opt.produto_opcao_id) : '';

      if (
        (reqCode && opt.codigo && reqCode === opt.codigo) ||
        (reqId && (
          optRawId.toUpperCase() === reqId.toUpperCase() ||
          String(opt.id || '').toUpperCase() === reqId.toUpperCase() ||
          (optProdUuid && optProdUuid.toUpperCase() === reqId.toUpperCase())
        ))
      ) {
        return { step: st, option: opt, score: 2000 };
      }
      if (reqCodePdv && reqCodePdv !== 'C' && opt.codigo_pdv && reqCodePdv === opt.codigo_pdv) {
        return { step: st, option: opt, score: 1900 };
      }

      if (reqName) {
        let s = scoreTextMatch(reqName, opt.descricao);
        const optNorm = normalizeSearchText(opt.descricao);
        if (optNorm === 'nao' && isBooleanNegativeInput(reqName)) {
          s = Math.max(s, 850);
        }
        if (s > bestScore) {
          bestScore = s;
          bestMatch = { step: st, option: opt, score: s };
        }
      }
    }
  }

  // Guard against silently swapping an exact-ID, exact-code, or exact-name paused option (in `_inactiveOpcoes` or `ativo: false`,
  // e.g. "Banana Frita" or "Arroz puxado no Brocolis") for a partially similar active option (e.g. "Fritas" or "Arroz Branco")!
  if (!bestMatch || bestScore < 1000) {
    for (const st of searchSteps) {
      const inactivePool = [
        ...(Array.isArray(st._inactiveOpcoes) ? st._inactiveOpcoes : []),
        ...(Array.isArray(st.opcoes) ? st.opcoes.filter((o) => !isCatalogOptionActive(o)) : [])
      ];
      for (const inact of inactivePool) {
        if (!inact || typeof inact !== 'object') continue;
        const inactRawId = inact.raw_opcao_id || extractRawGastrofoodId(inact.id);
        const inactProdUuid = inact.produto_opcao_id ? extractRawGastrofoodId(inact.produto_opcao_id) : '';
        if (
          (reqCode && inact.codigo && reqCode === String(inact.codigo).trim()) ||
          (reqId && (
            inactRawId.toUpperCase() === reqId.toUpperCase() ||
            String(inact.id || '').toUpperCase() === reqId.toUpperCase() ||
            (inactProdUuid && inactProdUuid.toUpperCase() === reqId.toUpperCase())
          )) ||
          (reqCodePdv && reqCodePdv !== 'C' && inact.codigo_pdv && reqCodePdv === String(inact.codigo_pdv).trim())
        ) {
          return null;
        }
        if (reqName && inact.descricao) {
          const inactScore = Math.max(
            scoreTextMatch(reqName, inact.descricao),
            ...expandPausedItemSearchAliases(inact.descricao).map((al) => scoreTextMatch(reqName, al))
          );
          if (inactScore >= 750 && inactScore > bestScore) {
            return null;
          }
        }
      }
    }
  }

  return bestMatch && bestScore >= 240 ? bestMatch : null;
}

function buildCustomItemEntry({ option, requestedIdBag, amount, price, numberPasso, typeCalc, rawPassoId }) {
  const optUuid = extractValidGastrofoodUuid(option.produto_opcao_id || option.raw_opcao_id || option.id);
  const rawCodeCandidate = option.codigo || (!optUuid ? (option.raw_opcao_id || extractRawGastrofoodId(option.id)) : '');
  const optCode = sanitizeGastrofoodShortCode(rawCodeCandidate, '0', 20);
  const optCodePdv = sanitizeGastrofoodShortCode(option.codigo_pdv || optCode, optCode || 'C', 20);
  const optName = String(option.descricao || '').trim().slice(0, 60);

  const entry = {};
  if (optUuid) entry.id = optUuid;
  entry.idBag = ensureBagUuid(requestedIdBag);
  entry.code = optCode;
  entry.codePdv = optCodePdv;
  entry.name = optName;
  entry.amount = amount;
  entry.price = Number(toSafeGastrofoodNumber(price, 0).toFixed(2));
  entry.numberPasso = numberPasso;
  entry.typeCalc = typeCalc;
  entry.fkPasso = sanitizeGastrofoodStepGuid(rawPassoId);
  return entry;
}

/**
 * Applies `TipoCalcCustom` (`0` = soma com `QtdFree`, `1` = média/rateio, `2` = maior preço),
 * validates mandatory/max bounds, and returns exact GastroFood `itemsCuston` entries,
 * selected option UUIDs, extra cost, and unit total (`base_price + extras_total`).
 */
export function computeStepOptionsPricingAndBuildCustomItems({ product, steps = [], requestedOptions = [] }) {
  const basePrice = Number(product?.price || 0);
  const selectionsByStep = new Map();
  const unmatchedOptions = [];
  const selectedOptionUuids = [];
  const optionLabelsByUuid = {};

  for (const req of (requestedOptions || [])) {
    if (!req) continue;
    const reqObj = typeof req === 'string' ? { name: req, amount: 1 } : req;
    const amount = Math.max(1, Number(toSafeGastrofoodNumber(reqObj.amount ?? reqObj.quantity ?? reqObj.qtd, 1)) || 1);
    const match = matchOptionAcrossSteps(steps, reqObj);

    if (!match) {
      unmatchedOptions.push(reqObj);
      continue;
    }

    const optUuid = extractValidGastrofoodUuid(match.option.produto_opcao_id || match.option.raw_opcao_id || match.option.id);
    if (optUuid) {
      selectedOptionUuids.push(optUuid);
      optionLabelsByUuid[optUuid.toLowerCase()] = String(match.option.descricao || '').trim();
    }

    const stepKey = match.step.id;
    if (!selectionsByStep.has(stepKey)) selectionsByStep.set(stepKey, []);
    selectionsByStep.get(stepKey).push({
      option: match.option,
      amount,
      idBag: reqObj.idBag,
      step: match.step
    });
  }

  const itemsCuston = [];
  const missingMandatorySteps = [];
  const exceededMaxSteps = [];
  let extrasTotal = 0;

  for (const st of (steps || [])) {
    if (!isCatalogStepActive(st)) continue;
    const rawPassoId = st.raw_passo_id || extractRawGastrofoodId(st.id);
    const rawNumPasso = Number(st.numero_passo ?? st.NumeroPasso ?? 1);
    const numberPasso = Number.isFinite(rawNumPasso) ? rawNumPasso : 1;
    const rawTypeCalc = Number(st.tipo_calc_custom ?? st.TipoCalcCustom ?? 0);
    const typeCalc = Number.isFinite(rawTypeCalc) && [0, 1, 2].includes(rawTypeCalc) ? rawTypeCalc : 0;
    const qtdMin = Math.max(0, Number(st.qtd_min ?? 0));
    const qtdMax = Math.max(0, Number(st.qtd_max ?? 0));
    const freeQuota = Math.max(0, Number(st.qtd_free ?? 0));
    const isMandatory = Boolean(st.obrigatorio || qtdMin > 0);

    const stepSelections = selectionsByStep.get(st.id) || [];
    const selectedTotal = stepSelections.reduce((acc, s) => acc + s.amount, 0);

    if (stepSelections.length > 0) {
      if (typeCalc === 1) {
        // TipoCalcCustom = 1: Média / rateio across selected options of this step
        if (freeQuota >= selectedTotal) {
          for (const sel of stepSelections) {
            itemsCuston.push(buildCustomItemEntry({
              option: sel.option,
              requestedIdBag: sel.idBag,
              amount: sel.amount,
              price: 0,
              numberPasso,
              typeCalc,
              rawPassoId
            }));
          }
        } else {
          const weightedSum = stepSelections.reduce((acc, s) => acc + (s.amount * Number(s.option.preco || 0)), 0);
          const stepAvgTotal = Number((weightedSum / selectedTotal).toFixed(2));
          // Expand per-unit apportioned prices and adjust final cent remainder so sum(amount * price) === stepAvgTotal
          let accumulated = 0;
          const totalSelections = stepSelections.length;
          for (let idx = 0; idx < totalSelections; idx++) {
            const sel = stepSelections[idx];
            const optPrice = Number(sel.option.preco || 0);
            const isLast = idx === totalSelections - 1;
            const unitRateado = Number((optPrice / selectedTotal).toFixed(2));

            if (!isLast) {
              accumulated = Number((accumulated + unitRateado * sel.amount).toFixed(2));
              itemsCuston.push(buildCustomItemEntry({
                option: sel.option,
                requestedIdBag: sel.idBag,
                amount: sel.amount,
                price: unitRateado,
                numberPasso,
                typeCalc,
                rawPassoId
              }));
            } else if (sel.amount === 1) {
              const finalUnitPrice = Number(Math.max(0, stepAvgTotal - accumulated).toFixed(2));
              itemsCuston.push(buildCustomItemEntry({
                option: sel.option,
                requestedIdBag: sel.idBag,
                amount: 1,
                price: finalUnitPrice,
                numberPasso,
                typeCalc,
                rawPassoId
              }));
            } else {
              const firstQty = sel.amount - 1;
              const firstSubtotal = Number((unitRateado * firstQty).toFixed(2));
              const lastUnitPrice = Number(Math.max(0, stepAvgTotal - accumulated - firstSubtotal).toFixed(2));
              if (Math.abs(lastUnitPrice - unitRateado) < 0.001) {
                itemsCuston.push(buildCustomItemEntry({
                  option: sel.option,
                  requestedIdBag: sel.idBag,
                  amount: sel.amount,
                  price: unitRateado,
                  numberPasso,
                  typeCalc,
                  rawPassoId
                }));
              } else {
                itemsCuston.push(buildCustomItemEntry({
                  option: sel.option,
                  requestedIdBag: sel.idBag,
                  amount: firstQty,
                  price: unitRateado,
                  numberPasso,
                  typeCalc,
                  rawPassoId
                }));
                itemsCuston.push(buildCustomItemEntry({
                  option: sel.option,
                  requestedIdBag: undefined,
                  amount: 1,
                  price: lastUnitPrice,
                  numberPasso,
                  typeCalc,
                  rawPassoId
                }));
              }
            }
          }
          extrasTotal += stepAvgTotal;
        }
      } else if (typeCalc === 2) {
        // TipoCalcCustom = 2: Maior preço among selected options of this step
        if (freeQuota >= selectedTotal) {
          for (const sel of stepSelections) {
            itemsCuston.push(buildCustomItemEntry({
              option: sel.option,
              requestedIdBag: sel.idBag,
              amount: sel.amount,
              price: 0,
              numberPasso,
              typeCalc,
              rawPassoId
            }));
          }
        } else {
          const maxPrice = Number(
            Math.max(0, ...stepSelections.map(s => Number(s.option.preco || 0))).toFixed(2)
          );
          let maxAssigned = false;
          for (const sel of stepSelections) {
            const optPrice = Number(Number(sel.option.preco || 0).toFixed(2));
            if (!maxAssigned && optPrice === maxPrice && maxPrice > 0) {
              maxAssigned = true;
              if (sel.amount === 1) {
                itemsCuston.push(buildCustomItemEntry({
                  option: sel.option,
                  requestedIdBag: sel.idBag,
                  amount: 1,
                  price: maxPrice,
                  numberPasso,
                  typeCalc,
                  rawPassoId
                }));
              } else {
                itemsCuston.push(buildCustomItemEntry({
                  option: sel.option,
                  requestedIdBag: sel.idBag,
                  amount: 1,
                  price: maxPrice,
                  numberPasso,
                  typeCalc,
                  rawPassoId
                }));
                itemsCuston.push(buildCustomItemEntry({
                  option: sel.option,
                  requestedIdBag: undefined,
                  amount: sel.amount - 1,
                  price: 0,
                  numberPasso,
                  typeCalc,
                  rawPassoId
                }));
              }
            } else {
              itemsCuston.push(buildCustomItemEntry({
                option: sel.option,
                requestedIdBag: sel.idBag,
                amount: sel.amount,
                price: 0,
                numberPasso,
                typeCalc,
                rawPassoId
              }));
            }
          }
          extrasTotal += maxPrice;
        }
      } else {
        // TipoCalcCustom = 0: Soma padrão respeitando QtdFree
        let freeRemaining = freeQuota;
        for (const sel of stepSelections) {
          const { option, amount } = sel;
          const optPrice = Number(option.preco || 0);

          if (freeRemaining >= amount) {
            itemsCuston.push(buildCustomItemEntry({
              option,
              requestedIdBag: sel.idBag,
              amount,
              price: 0,
              numberPasso,
              typeCalc: 0,
              rawPassoId
            }));
            freeRemaining -= amount;
          } else if (freeRemaining > 0) {
            const freeQty = freeRemaining;
            const paidQty = amount - freeRemaining;
            freeRemaining = 0;
            itemsCuston.push(buildCustomItemEntry({
              option,
              requestedIdBag: sel.idBag,
              amount: freeQty,
              price: 0,
              numberPasso,
              typeCalc: 0,
              rawPassoId
            }));
            itemsCuston.push(buildCustomItemEntry({
              option,
              requestedIdBag: undefined,
              amount: paidQty,
              price: optPrice,
              numberPasso,
              typeCalc: 0,
              rawPassoId
            }));
            extrasTotal += optPrice * paidQty;
          } else {
            itemsCuston.push(buildCustomItemEntry({
              option,
              requestedIdBag: sel.idBag,
              amount,
              price: optPrice,
              numberPasso,
              typeCalc: 0,
              rawPassoId
            }));
            extrasTotal += optPrice * amount;
          }
        }
      }
    }

    const requiredCount = Math.max(qtdMin, st.obrigatorio ? 1 : 0);
    const activeOptions = (st.opcoes || []).filter(o => isCatalogOptionActive(o));
    if (isMandatory && activeOptions.length > 0 && selectedTotal < requiredCount) {
      missingMandatorySteps.push({
        passo_id: rawPassoId,
        pergunta: st.pergunta || st.sub_titulo,
        qtd_minima: requiredCount,
        selecionado: selectedTotal,
        opcoes_disponiveis: activeOptions.slice(0, 15).map(o => ({
          id: o.produto_opcao_id || o.raw_opcao_id || extractRawGastrofoodId(o.id),
          codigo: o.codigo,
          descricao: o.descricao,
          preco: Number(o.preco || 0)
        }))
      });
    }
    if (qtdMax > 0 && selectedTotal > qtdMax) {
      exceededMaxSteps.push({
        passo_id: rawPassoId,
        pergunta: st.pergunta || st.sub_titulo,
        qtd_maxima: qtdMax,
        selecionado: selectedTotal
      });
    }
  }

  return {
    base_price: Number(basePrice.toFixed(2)),
    extras_total: Number(extrasTotal.toFixed(2)),
    unit_total: Number((basePrice + extrasTotal).toFixed(2)),
    itemsCuston,
    selected_option_uuids: selectedOptionUuids,
    option_labels_by_uuid: optionLabelsByUuid,
    unmatched_options: unmatchedOptions,
    missing_mandatory_steps: missingMandatorySteps,
    exceeded_max_steps: exceededMaxSteps
  };
}

function findProductForOrderItem(rawItem, produtos = [], passosByProduto = new Map(), groupMapById = new Map()) {
  const rawIdOrCode = extractRawGastrofoodId(rawItem.id || rawItem.code || rawItem.codigo || '');
  const rawCodeOnly = extractRawGastrofoodId(rawItem.code || rawItem.codigo || '');
  const rawCodePdv = String(rawItem.codePdv || rawItem.codigo_pdv || '').trim();
  const rawName = String(rawItem.name || '').trim();

  // 1. Direct UUID or numeric Codigo match
  if (rawIdOrCode) {
    const byId = produtos.find(p =>
      String(p.id || '').toUpperCase() === rawIdOrCode.toUpperCase() ||
      (p.codigo && String(p.codigo).trim() === rawIdOrCode)
    );
    if (byId) return { product: byId, promotedOption: null };
  }
  if (rawCodeOnly && rawCodeOnly !== rawIdOrCode) {
    const byCode = produtos.find(p => p.codigo && String(p.codigo).trim() === rawCodeOnly);
    if (byCode) return { product: byCode, promotedOption: null };
  }
  if (rawCodePdv) {
    const byPdv = produtos.find(p => p.codigo_pdv && String(p.codigo_pdv).trim() === rawCodePdv);
    if (byPdv) return { product: byPdv, promotedOption: null };
  }

  const getSteps = (pid) => (passosByProduto instanceof Map ? (passosByProduto.get(pid) || []) : (passosByProduto?.[pid] || []));
  const validProducts = produtos.filter(p => {
    const gid = String(p?.grupo_id ?? p?.groupId ?? p?.GrupoId ?? '').trim();
    const grp = gid && groupMapById.has(gid) ? groupMapById.get(gid) : null;
    return shouldKeepCatalogProduct(p, getSteps(p.id), grp);
  });

  if (rawName) {
    let bestParent = null;
    let bestParentScore = 0;
    for (const p of validProducts) {
      const s = scoreTextMatch(rawName, p.name);
      if (s > bestParentScore) {
        bestParentScore = s;
        bestParent = p;
      }
    }
    if (bestParent && bestParentScore === 1000) {
      return { product: bestParent, promotedOption: null };
    }

    // Guard against silently swapping an exact-name paused real product (e.g. "Combo Plus Burguer" Status=3)
    // for a similarly named active product (e.g. "Combo Plus Big Burguer").
    const exactInactiveMatch = produtos.find(p => {
      if (validProducts.includes(p)) return false;
      const hasRealPriceOrSteps = Number(p?.price || 0) > 0 || getSteps(p?.id).length > 0;
      return hasRealPriceOrSteps && scoreTextMatch(rawName, p.name) === 1000;
    });
    if (exactInactiveMatch) {
      return { product: exactInactiveMatch, promotedOption: null };
    }

    if (bestParent && bestParentScore >= 450) {
      return { product: bestParent, promotedOption: null };
    }

    // 3. Fallback: LLM might have ordered a nested child option (e.g. "Coca Cola 600ml") as a top-level item!
    // CRITICAL SAFETY RULE: Only promote a nested option into a parent container product when:
    //   (a) the parent product is a zero-price selector container (`Number(p.price || 0) === 0`, e.g. "Refrigerante 600 ml", "Adicionais"), OR
    //   (b) the item query explicitly mentions the parent dish too (`parentNameScore >= 300`), OR
    //   (c) `desiredPrice > 0` closely matches `p.price + opt.preco` (`<= R$ 1.00`).
    // Never promote a standalone R$ 3,50 sauce ("Molho Verde") into a paid R$ 24,00 dish ("Porcao De Salame")!
    const desiredPrice = toSafeGastrofoodNumber(rawItem.price, 0);
    let bestNested = null;
    let bestNestedScore = 0;

    for (const p of validProducts) {
      const parentBasePrice = Number(p.price || 0);
      const parentNameScore = scoreTextMatch(rawName, p.name);
      const steps = getSteps(p.id);
      for (const st of steps) {
        if (!isCatalogStepActive(st)) continue;
        for (const opt of (st.opcoes || [])) {
          if (!isCatalogOptionActive(opt)) continue;
          const optScore = Math.max(
            scoreTextMatch(rawName, opt.descricao),
            scoreTextMatch(rawName, `${opt.descricao} ${p.name}`)
          );
          if (optScore < 240) continue;
          const effPrice = parentBasePrice > 0 && Number(st.qtd_free || 0) > 0
            ? parentBasePrice
            : parentBasePrice + Number(opt.preco || 0);
          const isZeroPriceContainer = parentBasePrice <= 0;
          const mandatoryStepCount = steps.filter(x => isCatalogStepActive(x) && (Boolean(x.obrigatorio) || Number(x.qtd_min || 0) >= 1)).length;
          const isSingleMandatoryFlavorSelector =
            mandatoryStepCount === 1 &&
            (Boolean(st.obrigatorio) || Number(st.qtd_min || 0) >= 1);
          const hasExplicitPriceConflict = desiredPrice > 0 && Math.abs(effPrice - desiredPrice) > 1.0;
          const priceMatchesParentPlusOption = desiredPrice > 0 && Math.abs(effPrice - desiredPrice) <= 1.0;
          if (hasExplicitPriceConflict && parentNameScore < 300) {
            continue;
          }
          if (!isZeroPriceContainer && !isSingleMandatoryFlavorSelector && parentNameScore < 300 && !priceMatchesParentPlusOption) {
            continue;
          }

          let s = computeNestedContainerScore(rawName, opt, optScore, p, steps);
          if (desiredPrice > 0 && Math.abs(effPrice - desiredPrice) < 0.05) {
            s += 180;
          }
          if (s > bestNestedScore) {
            bestNestedScore = s;
            bestNested = {
              product: p,
              promotedOption: {
                id: opt.produto_opcao_id || undefined,
                name: opt.descricao,
                code: opt.codigo,
                fkPasso: st.raw_passo_id || extractRawGastrofoodId(st.id),
                amount: 1
              }
            };
          }
        }
      }
    }
    if (bestNested && bestNestedScore >= 320) {
      return bestNested;
    }
    if (bestParent && bestParentScore >= 240) {
      return { product: bestParent, promotedOption: null };
    }
  }

  return { product: null, promotedOption: null };
}

/**
 * Ensures `Codigo` (`BnPedidoItem.Codigo: VARCHAR(20)`, `BnItemCustomizado.Codigo: VARCHAR(20)`)
 * and `CodigoPdv` NEVER receive a 36-char UUID and NEVER exceed `maxLen` (20 chars).
 */
export function sanitizeGastrofoodShortCode(rawVal, fallback = '0', maxLen = 20) {
  const safeFallback = String(fallback ?? '0').replace(/[{}]/g, '').trim();
  const cleanFallback = (!safeFallback || UUID_REGEX.test(safeFallback))
    ? '0'
    : safeFallback.slice(0, maxLen);

  if (rawVal === null || rawVal === undefined) return cleanFallback;
  const extracted = extractRawGastrofoodId(String(rawVal));
  if (!extracted || UUID_REGEX.test(extracted)) {
    return cleanFallback;
  }
  return extracted.slice(0, maxLen) || cleanFallback;
}

/**
 * Normalizes unit type so `BnGestorPedidoDetalhe.TipoUnitario: VARCHAR(2)` never overflows.
 */
function sanitizeGastrofoodUnitary(rawUnitary) {
  const norm = String(rawUnitary || 'UN').trim().toUpperCase();
  if (!norm || norm.startsWith('UN')) return 'UN';
  if (norm.startsWith('KG') || norm.startsWith('QUIL')) return 'KG';
  if (norm.startsWith('PC') || norm.startsWith('PEC') || norm.startsWith('PÇ')) return 'PC';
  if (norm.startsWith('LT') || norm.startsWith('LIT')) return 'LT';
  if (norm.startsWith('CX')) return 'CX';
  return norm.replace(/[^A-Z]/g, '').slice(0, 2) || 'UN';
}

/**
 * Guarantees `BnItemCustomizado.FkPasso` (`Guid` in XData/Postgres) never receives empty `""` or >36-char composite IDs.
 */
function sanitizeGastrofoodStepGuid(rawPassoId, { strictGuid = false } = {}) {
  const validUuid = extractValidGastrofoodUuid(rawPassoId, { allowZeroUuid: true });
  if (validUuid) return validUuid;
  const raw = String(rawPassoId ?? '').replace(/[{}]/g, '').trim();
  if (!raw || strictGuid) return ZERO_UUID;
  return raw.slice(0, 36);
}

/**
 * Searches all steps across the store catalog to resolve cross-dish extras (such as "Molho verde" R$ 3,50
 * added onto "Salmão Grelhado" or sent as a standalone extra item) to their real short `codigo` ("1840"),
 * `codigo_pdv` ("C"), `produto_opcao_id` UUID, and valid `fkPasso` UUID.
 */
function findGlobalCatalogOption(rawCandidate = {}, passosByProduto = new Map(), { includeInactiveFallback = false } = {}) {
  if (!rawCandidate || !passosByProduto) return null;
  const candUuid = extractValidGastrofoodUuid(
    rawCandidate.id || rawCandidate.produto_opcao_id || rawCandidate.code || rawCandidate.codigo || ''
  );
  const candShortCode = (!candUuid && (rawCandidate.code || rawCandidate.codigo))
    ? String(rawCandidate.code || rawCandidate.codigo).trim()
    : '';
  const rawName = String(rawCandidate.name || rawCandidate.descricao || '').trim();
  const aliasName = rawName.replace(/\bmaionese\s+verde\b/gi, 'molho verde');
  const desiredPrice = toSafeGastrofoodNumber(rawCandidate.price ?? rawCandidate.preco, -1);

  const stepCollections = passosByProduto instanceof Map
    ? Array.from(passosByProduto.values())
    : Object.values(passosByProduto || {});

  const scanPool = (useInactive) => {
    let best = null;
    let bestScore = -1;

    for (const steps of stepCollections) {
      if (!Array.isArray(steps)) continue;
      for (const st of steps) {
        if (!useInactive && !isCatalogStepActive(st)) continue;
        const stepGuid = extractValidGastrofoodUuid(st.raw_passo_id || extractRawGastrofoodId(st.id), { allowZeroUuid: true }) || ZERO_UUID;
        const isPaidAddonStep = Number(st.qtd_free || 0) === 0;
        const optsList = useInactive ? (st._inactiveOpcoes || []) : (st.opcoes || []);

        for (const opt of optsList) {
          if (!opt || typeof opt !== 'object') continue;
          if (!useInactive && !isCatalogOptionActive(opt)) continue;
          const optUuid = extractValidGastrofoodUuid(opt.produto_opcao_id || opt.raw_opcao_id || extractRawGastrofoodId(opt.id));
          const optPrice = Number(opt.preco || 0);

          let score = 0;
          if (candUuid && optUuid && candUuid.toUpperCase() === optUuid.toUpperCase()) {
            score = 2000;
          } else if (candShortCode && opt.codigo && String(opt.codigo).trim() === candShortCode) {
            score = 1700;
          } else if (rawName) {
            const s1 = scoreTextMatch(rawName, opt.descricao);
            const s2 = aliasName !== rawName ? scoreTextMatch(aliasName, opt.descricao) : 0;
            const textScore = Math.max(s1, s2);
            if (textScore >= 700) {
              score = textScore;
            }
          }

          if (score <= 0) continue;
          if (isPaidAddonStep) score += 40;
          if (desiredPrice >= 0 && Math.abs(optPrice - desiredPrice) < 0.05) score += 80;
          if (opt.codigo && !UUID_REGEX.test(String(opt.codigo).trim())) score += 25;

          if (score > bestScore) {
            bestScore = score;
            best = {
              option: opt,
              step: st,
              optUuid,
              stepGuid,
              shortCode: sanitizeGastrofoodShortCode(opt.codigo, '0', 20),
              codePdv: sanitizeGastrofoodShortCode(opt.codigo_pdv || opt.codigo, 'C', 20),
              price: optPrice,
              isInactiveMatch: useInactive
            };
          }
        }
      }
    }

    return best;
  };

  const activeBest = scanPool(false);
  if (activeBest || !includeInactiveFallback) return activeBest;
  return scanPool(true);
}

function sanitizeEstimatedDeliveryInMinutes(rawVal, moduleNum = 1) {
  const str = String(rawVal ?? '').trim();
  const defaultStr = moduleNum === 2 ? '15 mins' : '30 mins';
  if (!str) return defaultStr;
  if (/^\d+\s*mins?$/i.test(str)) {
    const n = Number(str.match(/\d+/)[0]);
    return (n > 0 ? `${n} ${n === 1 ? 'min' : 'mins'}` : defaultStr).slice(0, 20);
  }
  const match = str.match(/\d+/);
  if (!match) return defaultStr;
  const mins = Number(match[0]);
  return (mins > 0 ? `${mins} ${mins === 1 ? 'min' : 'mins'}` : defaultStr).slice(0, 20);
}

function sanitizeAddressDistance(rawDist) {
  if (rawDist === null || rawDist === undefined) return '';
  const str = String(rawDist).trim();
  if (!str) return '';
  const cleaned = str.replace(/\s*km\s*/gi, '').trim();
  const numeric = Number(cleaned.replace(',', '.'));
  if (!Number.isFinite(numeric) || numeric <= 0) return '';
  return cleaned.replace('.', ',').slice(0, 20);
}

function sanitizeCoordinate(rawCoord, fakeValue) {
  const str = String(rawCoord ?? '').trim();
  if (!str || str === '0' || str === fakeValue) return '';
  const n = Number(str.replace(',', '.'));
  if (!Number.isFinite(n) || Math.abs(n) < 0.0001) return '';
  if (str.length <= 20) return str;
  return Number(n.toFixed(7)).toString().slice(0, 20);
}

function splitStreetNumberAndOverflow(rawNumero = '', rawComplemento = '') {
  const numStr = String(rawNumero ?? '').trim();
  let compStr = String(rawComplemento ?? '').trim();
  if (numStr.length <= 10) {
    return {
      numero: numStr,
      complemento: compStr.slice(0, 50)
    };
  }
  const leadMatch = numStr.match(/^(\d+[A-Za-z]?)\b[\s,-]*(.*)$/);
  if (leadMatch && leadMatch[1].length <= 10) {
    const overflow = String(leadMatch[2] || '').trim();
    if (overflow && !compStr.toLowerCase().includes(overflow.toLowerCase())) {
      compStr = [overflow, compStr].filter(Boolean).join(' - ');
    }
    return {
      numero: leadMatch[1],
      complemento: compStr.slice(0, 50)
    };
  }
  return {
    numero: numStr.slice(0, 10),
    complemento: compStr.slice(0, 50)
  };
}

function buildOfficialAddressObject(rawAddress = {}, client = {}) {
  const rawIdEnd = extractValidGastrofoodUuid(rawAddress.IdEndereco || rawAddress.idEndereco || '', { allowZeroUuid: true });
  const cepDigits = String(rawAddress.Cep ?? rawAddress.cep ?? client.cep ?? '').replace(/\D/g, '').slice(0, 8);
  const rawLat = sanitizeCoordinate(rawAddress.Latitude ?? rawAddress.latitude ?? rawAddress.lat, HARDCODED_FAKE_LAT);
  const rawLon = sanitizeCoordinate(rawAddress.Longitude ?? rawAddress.longitude ?? rawAddress.lng ?? rawAddress.lon, HARDCODED_FAKE_LON);
  const hasRealPair = Boolean(rawLat && rawLon);
  const rawNumInput = rawAddress.Numero ?? rawAddress.numero ?? rawAddress.number ?? client.number ?? '';
  const rawCompInput = rawAddress.Complemento ?? rawAddress.complemento ?? rawAddress.complement ?? client.complement ?? '';
  const { numero, complemento } = splitStreetNumberAndOverflow(rawNumInput, rawCompInput);

  return {
    IdEndereco: rawIdEnd || ZERO_UUID,
    Cep: cepDigits,
    Logradouro: String(rawAddress.Logradouro ?? rawAddress.logradouro ?? rawAddress.rua ?? rawAddress.street ?? client.address ?? client.street ?? '').trim().slice(0, 100),
    Numero: numero,
    Bairro: String(rawAddress.Bairro ?? rawAddress.bairro ?? rawAddress.neighborhood ?? client.neighborhood ?? '').trim().slice(0, 50),
    Cidade: String(rawAddress.Cidade ?? rawAddress.cidade ?? rawAddress.city ?? client.city ?? '').trim().slice(0, 50),
    Uf: (String(rawAddress.Uf ?? rawAddress.uf ?? rawAddress.estado ?? rawAddress.state ?? client.state ?? 'SP').trim().slice(0, 2).toUpperCase() || 'SP'),
    Complemento: complemento,
    Referencia: String(rawAddress.Referencia ?? rawAddress.referencia ?? rawAddress.reference ?? client.reference ?? '').trim().slice(0, 50),
    Bloco: String(rawAddress.Bloco ?? rawAddress.bloco ?? rawAddress.block ?? client.block ?? '').trim().slice(0, 20),
    Ap: String(rawAddress.Ap ?? rawAddress.ap ?? rawAddress.apartamento ?? rawAddress.apartment ?? client.apartment ?? client.ap ?? '').trim().slice(0, 20),
    Distancia: sanitizeAddressDistance(rawAddress.Distancia ?? rawAddress.distancia),
    Tempo: String(rawAddress.Tempo ?? rawAddress.tempo ?? '').trim().slice(0, 20),
    Latitude: hasRealPair ? rawLat : '',
    Longitude: hasRealPair ? rawLon : ''
  };
}

export function buildOfficialCustumerObject(jsOrder = {}, client = {}) {
  const srcCust = jsOrder.custumer || jsOrder.customer || {};
  const candidateUuid =
    extractValidGastrofoodUuid(srcCust.IdUsuario || srcCust.idUsuario || srcCust.id) ||
    extractValidGastrofoodUuid(jsOrder.fkCustomer || client.id) ||
    GUEST_DUMMY_CUSTOMER_UUID;

  const codigo = String(
    srcCust.Codigo ?? srcCust.codigo ?? client.Codigo ?? client.codigo ?? ''
  ).trim().slice(0, 20);

  const nomeRazao = String(
    srcCust.NomeRazao ?? srcCust.nomeRazao ?? srcCust.name ?? jsOrder.name ?? client.name ?? 'Cliente'
  ).trim().slice(0, 60) || 'Cliente';

  const fantasia = String(srcCust.Fantasia ?? srcCust.fantasia ?? '').trim().slice(0, 60);
  const cpfCnpj = String(srcCust.CpfCnpj ?? srcCust.cpfCnpj ?? jsOrder.cpf ?? '').replace(/\D/g, '').slice(0, 14);
  const rawDdi = String(srcCust.Ddi ?? srcCust.ddi ?? '55').replace(/\D/g, '').slice(0, 4);
  const ddi = rawDdi || '55';
  const telefone = normalizePhoneDigitsWithoutDdi(srcCust.Telefone ?? srcCust.telefone ?? srcCust.phone ?? client.phone ?? '').slice(0, 15);

  return {
    IdUsuario: candidateUuid,
    ...(codigo ? { Codigo: codigo } : {}),
    NomeRazao: nomeRazao,
    Fantasia: fantasia,
    CpfCnpj: cpfCnpj,
    Ddi: ddi,
    Telefone: telefone
  };
}

function parseRawCustomArray(item = {}) {
  const rawList =
    (Array.isArray(item.itemsCuston) && item.itemsCuston) ||
    (Array.isArray(item.customItems) && item.customItems) ||
    (Array.isArray(item.adicionais) && item.adicionais) ||
    (Array.isArray(item.opcoes) && item.opcoes) ||
    (Array.isArray(item.passos_escolhidos) && item.passos_escolhidos) ||
    (Array.isArray(item.passos) && item.passos) ||
    (Array.isArray(item.subitems) && item.subitems) ||
    [];
  return [...rawList];
}

function normalizeFallbackCustomEntry(c = {}, passosByProduto = null) {
  const globalMatch = passosByProduto ? findGlobalCatalogOption(c, passosByProduto, { includeInactiveFallback: true }) : null;
  const optUuid = globalMatch?.optUuid || extractValidGastrofoodUuid(c.id || c.produto_opcao_id || c.code || c.codigo || '');
  const shortCode = globalMatch
    ? globalMatch.shortCode
    : sanitizeGastrofoodShortCode(c.code || c.codigo || (!optUuid ? c.id : ''), '0', 20);
  const shortCodePdv = globalMatch
    ? globalMatch.codePdv
    : sanitizeGastrofoodShortCode(c.codePdv || c.codigo_pdv || shortCode, shortCode !== '0' ? shortCode : 'C', 20);
  const cleanFkPasso = globalMatch
    ? globalMatch.stepGuid
    : sanitizeGastrofoodStepGuid(c.fkPasso || c.stepId || '');
  const rawNumPasso = Number(toSafeGastrofoodNumber(c.numberPasso ?? globalMatch?.step?.numero_passo, 1));
  const rawTypeCalc = Number(toSafeGastrofoodNumber(c.typeCalc ?? globalMatch?.step?.tipo_calc_custom, 0));

  const explicitPrice = (c.price !== undefined && c.price !== null && c.price !== '')
    ? toSafeGastrofoodNumber(c.price, 0)
    : (globalMatch ? globalMatch.price : 0);

  const entry = {};
  if (optUuid) entry.id = optUuid;
  entry.idBag = ensureBagUuid(c.idBag);
  entry.code = shortCode;
  entry.codePdv = shortCodePdv;
  entry.name = String(c.name || c.descricao || globalMatch?.option?.descricao || '').trim().slice(0, 60);
  entry.amount = Math.max(1, Number(toSafeGastrofoodNumber(c.amount ?? c.quantity ?? c.qtd, 1)) || 1);
  entry.price = Number(explicitPrice.toFixed(2));
  entry.numberPasso = Number.isFinite(rawNumPasso) ? rawNumPasso : 1;
  entry.typeCalc = [0, 1, 2].includes(rawTypeCalc) ? rawTypeCalc : 0;
  entry.fkPasso = cleanFkPasso;
  return entry;
}

/**
 * Spec #4 — Builds the exact official `{ jsOrder }` payload for `PedidoCardapioService/FinalizeOrder`
 * without any root `AGuidEstab` / `AIdEstab` / `GuidEstab` / `AIdStore` keys and without duplicate
 * `"customer"`, `"troco"`, or `"total"` keys inside `jsOrder`.
 *
 * Guarantees:
 * - `origin: 13` (`oriChatBootCrm = 13`)
 * - `items[i].price` = unit price ALREADY summed with per-unit paid `itemsCuston` addons (`TipoCalcCustom` 0, 1, 2)
 * - `subTotal === Number(items.reduce((acc, it) => acc + (it.amount * it.price), 0).toFixed(2))`
 * - `custumer` (with `u`, `Ddi: "55"`, `Fantasia`, `CpfCnpj`)
 * - `address` included ONLY for `module === 1` and omitted for `module === 2`
 * - Returns `{ payload: { jsOrder }, missingMandatoryWarnings, exceededMaxWarnings, unavailableCatalogItems, availabilityTargets }`
 *
 * Accepts flexible call signatures:
 * - `buildOfficialGastrofoodFinalizePayload(payload, { defaultStoreId, catalog, isPixOnline })`
 * - `buildOfficialGastrofoodFinalizePayload(payload, defaultStoreId, catalog, extraOptions)`
 * - `buildOfficialGastrofoodFinalizePayload(payload, catalog, defaultStoreId)`
 */
export function buildOfficialGastrofoodFinalizePayload(
  payload,
  optionsOrStoreId = {},
  maybeCatalog = null,
  extraOptions = {}
) {
  const emptyTargets = {
    groupUuids: [],
    productUuids: [],
    bracedGroupUuids: [],
    bracedProductUuids: [],
    labelsByUuid: {}
  };

  if (!payload || typeof payload !== 'object') {
    return {
      payload,
      missingMandatoryWarnings: [],
      exceededMaxWarnings: [],
      unavailableCatalogItems: [],
      availabilityTargets: emptyTargets
    };
  }

  let opts = {};
  if (typeof optionsOrStoreId === 'string' || optionsOrStoreId === null) {
    opts = {
      ...extraOptions,
      defaultStoreId: typeof optionsOrStoreId === 'string' ? optionsOrStoreId : (extraOptions?.defaultStoreId || null),
      catalog: maybeCatalog && typeof maybeCatalog === 'object' ? maybeCatalog : (extraOptions?.catalog || null)
    };
  } else if (optionsOrStoreId && typeof optionsOrStoreId === 'object') {
    if (Array.isArray(optionsOrStoreId.produtos) || optionsOrStoreId.passosByProduto) {
      opts = {
        ...extraOptions,
        catalog: optionsOrStoreId,
        defaultStoreId: typeof maybeCatalog === 'string' ? maybeCatalog : (extraOptions?.defaultStoreId || null)
      };
    } else {
      opts = { ...optionsOrStoreId };
    }
  }

  const cloned = JSON.parse(JSON.stringify(payload));
  const srcOrder = (cloned.jsOrder && typeof cloned.jsOrder === 'object') ? cloned.jsOrder : cloned;
  const client = (srcOrder.client && typeof srcOrder.client === 'object') ? srcOrder.client : {};

  const catalog = opts.catalog || null;
  const produtos = Array.isArray(catalog?.produtos) ? catalog.produtos : [];
  const grupos = Array.isArray(catalog?.grupos) ? catalog.grupos : [];
  const passosByProduto = catalog?.passosByProduto || new Map();

  const groupMapById = new Map();
  for (const g of grupos) {
    const gid = String(g?.id ?? g?.IdGrupo ?? '').trim();
    if (gid) groupMapById.set(gid, g);
  }

  const rawStoreCandidate =
    srcOrder.fkStore ||
    opts.defaultStoreId ||
    cloned.AGuidEstab ||
    cloned.GuidEstab ||
    cloned.AIdEstab ||
    cloned.AIdStore ||
    srcOrder.storeId ||
    cloned.storeId ||
    '';
  const fkStore = extractValidGastrofoodUuid(rawStoreCandidate) || String(rawStoreCandidate || '').replace(/[{}]/g, '').trim().toUpperCase();

  const rawMod = Number(toSafeGastrofoodNumber(srcOrder.module, 1));
  const moduleNum = rawMod === 2 ? 2 : 1;

  const missingMandatoryWarnings = [];
  const exceededMaxWarnings = [];
  const unavailableCatalogItems = [];
  const groupUuidSet = new Set();
  const productUuidSet = new Set();
  const labelsByUuid = {};

  const addGroupUuid = (uuidCandidate, label = '') => {
    const u = extractValidGastrofoodUuid(uuidCandidate);
    if (!u) return;
    groupUuidSet.add(u);
    if (label) labelsByUuid[u.toLowerCase()] = String(label).trim();
  };

  const addProductUuid = (uuidCandidate, label = '') => {
    const u = extractValidGastrofoodUuid(uuidCandidate);
    if (!u) return;
    productUuidSet.add(u);
    if (label) labelsByUuid[u.toLowerCase()] = String(label).trim();
  };

  const rawItems = Array.isArray(srcOrder.items) ? srcOrder.items : [];

  // Detect whether fallback items (when no catalog match exists) already have addons summed into `item.price`
  const rawOrderSubTotal = toSafeGastrofoodNumber(srcOrder.subTotal, 0);
  let fallbackSumAssumingBase = 0;
  let fallbackSumAssumingAlreadySummed = 0;
  for (const rawIt of rawItems) {
    const amt = Math.max(1, Number(toSafeGastrofoodNumber(rawIt?.amount ?? rawIt?.quantity ?? rawIt?.qtd, 1)) || 1);
    const p = toSafeGastrofoodNumber(rawIt?.price ?? rawIt?.unitaryPrice, 0);
    const cust = parseRawCustomArray(rawIt).map(normalizeFallbackCustomEntry);
    const cSum = cust.reduce((acc, c) => acc + (c.price * c.amount), 0);
    fallbackSumAssumingBase += (p + cSum) * amt;
    fallbackSumAssumingAlreadySummed += Math.max(p, cSum) * amt;
  }
  const fallbackPricesAlreadyIncludeCustom =
    rawOrderSubTotal > 0 &&
    Math.abs(fallbackSumAssumingAlreadySummed - rawOrderSubTotal) < 0.05 &&
    Math.abs(fallbackSumAssumingBase - rawOrderSubTotal) >= 0.05;

  const normalizedItems = rawItems.map(item => {
    const amount = Math.max(1, Number(toSafeGastrofoodNumber(item?.amount ?? item?.quantity ?? item?.qtd, 1)) || 1);
    const { product, promotedOption } = findProductForOrderItem(item || {}, produtos, passosByProduto, groupMapById);
    const rawCustom = parseRawCustomArray(item || {});

    if (promotedOption && rawCustom.length === 0) {
      rawCustom.push(promotedOption);
    }

    if (product) {
      const steps = passosByProduto instanceof Map
        ? (passosByProduto.get(product.id) || [])
        : (passosByProduto?.[product.id] || []);

      const prodUuid = extractValidGastrofoodUuid(product.id || item?.id);
      const prodGroupId = String(product.grupo_id ?? product.groupId ?? product.GrupoId ?? product.FkGrupo?.IdGrupo ?? '').trim();
      const matchedGroup = prodGroupId && groupMapById.has(prodGroupId) ? groupMapById.get(prodGroupId) : (product.FkGrupo || null);

      addProductUuid(prodUuid, product.name || item?.name || '');
      addGroupUuid(prodGroupId, matchedGroup?.descricao || matchedGroup?.description || matchedGroup?.Descricao || '');

      if (!shouldKeepCatalogProduct(product, steps, matchedGroup)) {
        unavailableCatalogItems.push({
          uuid: prodUuid || String(product.id || ''),
          code: String(product.codigo || ''),
          name: String(product.name || item?.name || '').trim(),
          reason: matchedGroup && !shouldKeepCatalogGroup(matchedGroup) ? 'group_unavailable' : 'product_unavailable'
        });
      }

      const parentCode = sanitizeGastrofoodShortCode(
        product.codigo || item?.code || (!prodUuid ? product.id : ''),
        '1',
        20
      );
      const parentCodePdv = sanitizeGastrofoodShortCode(
        product.codigo_pdv || item?.codePdv || parentCode,
        parentCode || '0',
        20
      );
      const parentName = String(product.name || item?.name || '').trim().slice(0, 100);
      const imgProd = String(product.image || product.imagem || product.Image || item?.imgProd || item?.image || '').trim();

      if (steps.length > 0) {
        const computed = computeStepOptionsPricingAndBuildCustomItems({
          product,
          steps,
          requestedOptions: rawCustom
        });

        for (const optUuid of computed.selected_option_uuids) {
          addProductUuid(optUuid, computed.option_labels_by_uuid[optUuid.toLowerCase()] || '');
        }

        for (const miss of computed.missing_mandatory_steps) {
          missingMandatoryWarnings.push({ produto: product.name, ...miss });
        }
        for (const exc of computed.exceeded_max_steps) {
          exceededMaxWarnings.push({ produto: product.name, ...exc });
        }

        const fallbackCustom = computed.unmatched_options.map(u => {
          const normFallback = normalizeFallbackCustomEntry(u, passosByProduto);
          if (normFallback.id) addProductUuid(normFallback.id, normFallback.name);
          return normFallback;
        });

        const allCustom = [...computed.itemsCuston, ...fallbackCustom];
        const fallbackExtra = fallbackCustom.reduce((sum, c) => sum + (c.price * c.amount), 0);
        // CRITICAL SPEC #4: `items[i].price` MUST be the per-unit total ALREADY summed with paid addons!
        const unitPriceSummed = Number((computed.unit_total + fallbackExtra).toFixed(2));

        const outItem = {};
        if (prodUuid) outItem.id = prodUuid;
        outItem.idBag = ensureBagUuid(item?.idBag);
        outItem.code = parentCode;
        outItem.codePdv = parentCodePdv;
        outItem.name = parentName;
        outItem.amount = amount;
        outItem.unitary = sanitizeGastrofoodUnitary(item?.unitary);
        outItem.price = unitPriceSummed;
        outItem.complement = String(item?.complement || item?.notes || item?.observacao || '').trim().slice(0, 200);
        outItem.generatesPoints = Boolean(item?.generatesPoints === true);
        outItem.imgProd = imgProd;
        outItem.itemsCuston = allCustom;
        return outItem;
      }

      // Product matched in catalog without steps: still preserve any explicit fallback custom items if present
      const fallbackCustom = rawCustom.map(c => {
        const normC = normalizeFallbackCustomEntry(c, passosByProduto);
        if (normC.id) addProductUuid(normC.id, normC.name);
        return normC;
      });
      const fallbackExtra = fallbackCustom.reduce((sum, c) => sum + (c.price * c.amount), 0);
      // `product.price` is the EFFECTIVE catalog price (promotion overlay already applied: 39 instead of 42).
      // The LLM `item.price` is only used when the catalog has no base price (R$ 0,00 items).
      const catalogBasePrice = Number(product.price ?? 0);
      const basePrice = catalogBasePrice > 0
        ? catalogBasePrice
        : (fallbackPricesAlreadyIncludeCustom
            ? Math.max(0, toSafeGastrofoodNumber(item?.price, 0) - fallbackExtra)
            : toSafeGastrofoodNumber(item?.price, 0));
      const unitPriceSummed = Number((basePrice + fallbackExtra).toFixed(2));

      const outItem = {};
      if (prodUuid) outItem.id = prodUuid;
      outItem.idBag = ensureBagUuid(item?.idBag);
      outItem.code = parentCode;
      outItem.codePdv = parentCodePdv;
      outItem.name = parentName;
      outItem.amount = amount;
      outItem.unitary = sanitizeGastrofoodUnitary(item?.unitary);
      outItem.price = unitPriceSummed;
      outItem.complement = String(item?.complement || item?.notes || item?.observacao || '').trim().slice(0, 200);
      outItem.generatesPoints = Boolean(item?.generatesPoints === true);
      outItem.imgProd = imgProd;
      outItem.itemsCuston = fallbackCustom;
      return outItem;
    }

    // Fallback when product is not found in catalog (or catalog was not supplied)
    const globalOptMatch = produtos.length > 0 ? findGlobalCatalogOption(item, passosByProduto) : null;
    const itemUuid = globalOptMatch?.optUuid || extractValidGastrofoodUuid(item?.id || item?.code || '');
    if (itemUuid) addProductUuid(itemUuid, globalOptMatch?.option?.descricao || item?.name || '');

    const normalizedCustom = rawCustom.map(c => {
      const normC = normalizeFallbackCustomEntry(c, passosByProduto);
      if (normC.id) addProductUuid(normC.id, normC.name);
      return normC;
    });

    const rawPrice = toSafeGastrofoodNumber(
      item?.price ?? item?.unitaryPrice,
      globalOptMatch ? globalOptMatch.price : 0
    );
    const customExtras = normalizedCustom.reduce((sum, c) => sum + (c.price * c.amount), 0);
    const unitPriceSummed = fallbackPricesAlreadyIncludeCustom
      ? Number(Math.max(rawPrice, customExtras).toFixed(2))
      : Number((rawPrice + customExtras).toFixed(2));

    const shortCode = globalOptMatch
      ? globalOptMatch.shortCode
      : sanitizeGastrofoodShortCode(item?.code || item?.codigo || (!itemUuid ? item?.id : ''), '1', 20);
    const shortCodePdv = globalOptMatch
      ? globalOptMatch.codePdv
      : sanitizeGastrofoodShortCode(item?.codePdv || item?.codigo_pdv || shortCode, shortCode || '0', 20);

    const outItem = {};
    if (itemUuid) outItem.id = itemUuid;
    outItem.idBag = ensureBagUuid(item?.idBag);
    outItem.code = shortCode;
    outItem.codePdv = shortCodePdv;
    outItem.name = String(globalOptMatch?.option?.descricao || item?.name || '').trim().slice(0, 100);
    outItem.amount = amount;
    outItem.unitary = sanitizeGastrofoodUnitary(item?.unitary);
    outItem.price = unitPriceSummed;
    outItem.complement = String(item?.complement || item?.notes || item?.observacao || '').trim().slice(0, 200);
    outItem.generatesPoints = Boolean(item?.generatesPoints === true);
    outItem.imgProd = String(item?.imgProd || item?.image || '').trim();
    outItem.itemsCuston = normalizedCustom;
    if (globalOptMatch && normalizedCustom.length === 0) {
      Object.defineProperty(outItem, '_orphanGlobalOptionMeta', {
        value: globalOptMatch,
        enumerable: false,
        configurable: true
      });
    }
    return outItem;
  });

  // Fold standalone orphan addon options (e.g. "1x Molho Verde R$ 3,50" ordered alongside "1x Salmão Grelhado R$ 54,00")
  // into the primary dish's `itemsCuston` when a single-unit primary dish exists, keeping PDV integration 100% native!
  const primarySingleDish = normalizedItems.find(it => !it._orphanGlobalOptionMeta && it.amount === 1);
  const finalItems = [];
  if (primarySingleDish && normalizedItems.some(it => Boolean(it._orphanGlobalOptionMeta))) {
    for (const it of normalizedItems) {
      if (!it._orphanGlobalOptionMeta) {
        finalItems.push(it);
        continue;
      }
      const meta = it._orphanGlobalOptionMeta;
      const customAddon = {
        ...(meta.optUuid ? { id: meta.optUuid } : {}),
        idBag: ensureBagUuid(it.idBag),
        code: meta.shortCode,
        codePdv: meta.codePdv,
        name: it.name,
        amount: it.amount,
        price: it.price,
        numberPasso: Number(meta.step?.numero_passo ?? 1) || 1,
        typeCalc: [0, 1, 2].includes(Number(meta.step?.tipo_calc_custom)) ? Number(meta.step.tipo_calc_custom) : 0,
        fkPasso: meta.stepGuid || ZERO_UUID
      };
      primarySingleDish.itemsCuston = [...(primarySingleDish.itemsCuston || []), customAddon];
      primarySingleDish.price = Number((primarySingleDish.price + (customAddon.price * customAddon.amount)).toFixed(2));
    }
  } else {
    for (const it of normalizedItems) {
      if (it._orphanGlobalOptionMeta) delete it._orphanGlobalOptionMeta;
      finalItems.push(it);
    }
  }

  // Mathematical invariant required by GastroFood / DataDivas PDV:
  // subTotal MUST equal sum(item.amount * item.price)
  const itemsSumSubTotal = Number(
    finalItems.reduce((acc, it) => acc + (it.amount * it.price), 0).toFixed(2)
  );
  const subTotal = finalItems.length > 0
    ? itemsSumSubTotal
    : Number(Math.max(0, toSafeGastrofoodNumber(srcOrder.subTotal, 0)).toFixed(2));

  const txDelivery = moduleNum === 2
    ? 0
    : Number(Math.max(0, toSafeGastrofoodNumber(srcOrder.txDelivery !== undefined ? srcOrder.txDelivery : srcOrder.deliveryTax, 0)).toFixed(2));
  // Product promotions (`BnProduto.PrecoPromocao`) are ALREADY embedded in `items[i].price` via the catalog's effective
  // `product.price` (storefront + BnPedido #14439/#14445 contract: `Valor = promo + paid addons`, `Desconto = 0`,
  // `FkPromocao = ""`). Never accept an LLM-invented `discount` (anti-fraud); only explicit coupon flows may opt in.
  const discount = opts.allowDiscount === true
    ? Number(Math.max(0, toSafeGastrofoodNumber(srcOrder.discount, 0)).toFixed(2))
    : 0;
  const netOrderDue = Number(Math.max(0, subTotal + txDelivery - discount).toFixed(2));

  const pagto = normalizeGastrofoodPaymentMethod(srcOrder.pagto || srcOrder.paymentMethod, {
    isPixOnline: Boolean(opts.isPixOnline === true)
  });

  const parsedReceived = Number(toSafeGastrofoodNumber(srcOrder.received, netOrderDue).toFixed(2));
  const received = pagto === 'Dinheiro'
    ? Number(Math.max(netOrderDue, parsedReceived).toFixed(2))
    : netOrderDue;

  const custumer = buildOfficialCustumerObject(srcOrder, client);
  const cpf = String(srcOrder.cpf ?? '').replace(/\D/g, '').slice(0, 14);
  const estimatedDeliveryInMinutes = sanitizeEstimatedDeliveryInMinutes(srcOrder.estimatedDeliveryInMinutes, moduleNum);

  const officialJsOrder = {
    idBag: ensureBagUuid(srcOrder.idBag),
    fkStore,
    fkCustomer: custumer.IdUsuario,
    origin: GASTROFOOD_CHATBOT_CRM_ORIGIN,
    module: moduleNum,
    subTotal,
    txDelivery,
    discount,
    pagto,
    received,
    cpf,
    estimatedDeliveryInMinutes,
    custumer
  };

  if (moduleNum === 1) {
    const srcAddress = (srcOrder.address && typeof srcOrder.address === 'object')
      ? srcOrder.address
      : (client.address && typeof client.address === 'object' ? client.address : {});
    officialJsOrder.address = buildOfficialAddressObject(srcAddress, client);
  }

  officialJsOrder.items = finalItems;

  const groupUuids = [...groupUuidSet];
  const productUuids = [...productUuidSet];

  return {
    payload: {
      jsOrder: officialJsOrder
    },
    missingMandatoryWarnings,
    exceededMaxWarnings,
    unavailableCatalogItems,
    availabilityTargets: {
      groupUuids,
      productUuids,
      bracedGroupUuids: groupUuids.map(u => `{${u}}`),
      bracedProductUuids: productUuids.map(u => `{${u}}`),
      labelsByUuid
    }
  };
}

/**
 * Idempotent final sanitizer that strips any accidental root keys (`AGuidEstab`, `AIdEstab`, `GuidEstab`, `AIdStore`)
 * or forbidden `jsOrder` keys (`customer`, `troco`, `total`, `storeId`) after downstream enrichment (such as firewall quotes),
 * while preserving verified customer/quote updates and enforcing `origin: 13` and `received >= (subTotal + txDelivery - discount)`.
 */
export function sanitizeOfficialGastrofoodFinalizePayload(payload, options = {}) {
  return buildOfficialGastrofoodFinalizePayload(payload, options).payload;
}

/**
 * Emergency compactor invoked ONLY if GastroFood/FireDAC returns a PostgreSQL `value too long`
 * constraint error (`result: false`), strictly clamping every VARCHAR(<=20) and Guid column
 * before a safe single retry inside the order mutex.
 */
export function compactGastrofoodPayloadForVarcharRetry(payload, options = {}) {
  const sanitized = sanitizeOfficialGastrofoodFinalizePayload(payload, options);
  const jsOrder = sanitized?.jsOrder;
  if (!jsOrder || typeof jsOrder !== 'object') return sanitized;

  jsOrder.cpf = String(jsOrder.cpf || '').replace(/\D/g, '').slice(0, 14);
  jsOrder.estimatedDeliveryInMinutes = sanitizeEstimatedDeliveryInMinutes(jsOrder.estimatedDeliveryInMinutes, jsOrder.module);

  if (jsOrder.custumer && typeof jsOrder.custumer === 'object') {
    const compactCodigo = String(jsOrder.custumer.Codigo ?? jsOrder.custumer.codigo ?? '').trim().slice(0, 20);
    if (compactCodigo) {
      jsOrder.custumer.Codigo = compactCodigo;
    } else {
      delete jsOrder.custumer.Codigo;
    }
    delete jsOrder.custumer.codigo;
    jsOrder.custumer.Ddi = String(jsOrder.custumer.Ddi || '55').replace(/\D/g, '').slice(0, 4) || '55';
    jsOrder.custumer.Telefone = normalizePhoneDigitsWithoutDdi(jsOrder.custumer.Telefone || '').slice(0, 15);
    jsOrder.custumer.CpfCnpj = String(jsOrder.custumer.CpfCnpj || '').replace(/\D/g, '').slice(0, 14);
    jsOrder.custumer.NomeRazao = String(jsOrder.custumer.NomeRazao || 'Cliente').slice(0, 50);
    jsOrder.custumer.Fantasia = String(jsOrder.custumer.Fantasia || '').slice(0, 50);
  }

  if (jsOrder.address && typeof jsOrder.address === 'object') {
    const { numero, complemento } = splitStreetNumberAndOverflow(jsOrder.address.Numero, jsOrder.address.Complemento);
    jsOrder.address.Cep = String(jsOrder.address.Cep || '').replace(/\D/g, '').slice(0, 8);
    jsOrder.address.Numero = numero;
    jsOrder.address.Complemento = complemento;
    jsOrder.address.Bairro = String(jsOrder.address.Bairro || '').slice(0, 50);
    jsOrder.address.Cidade = String(jsOrder.address.Cidade || '').slice(0, 50);
    jsOrder.address.Referencia = String(jsOrder.address.Referencia || '').slice(0, 50);
    jsOrder.address.Uf = String(jsOrder.address.Uf || 'SP').slice(0, 2).toUpperCase() || 'SP';
    jsOrder.address.Bloco = String(jsOrder.address.Bloco || '').slice(0, 15);
    jsOrder.address.Ap = String(jsOrder.address.Ap || '').slice(0, 15);
    jsOrder.address.Distancia = sanitizeAddressDistance(jsOrder.address.Distancia).slice(0, 15);
    jsOrder.address.Tempo = String(jsOrder.address.Tempo || '').slice(0, 15);
    jsOrder.address.Latitude = sanitizeCoordinate(jsOrder.address.Latitude, HARDCODED_FAKE_LAT);
    jsOrder.address.Longitude = sanitizeCoordinate(jsOrder.address.Longitude, HARDCODED_FAKE_LON);
  }

  for (const it of (jsOrder.items || [])) {
    it.code = sanitizeGastrofoodShortCode(it.code, '1', 18);
    it.codePdv = sanitizeGastrofoodShortCode(it.codePdv, it.code || '0', 18);
    it.unitary = sanitizeGastrofoodUnitary(it.unitary);
    it.name = String(it.name || 'Item').slice(0, 100);
    it.complement = String(it.complement || '').slice(0, 180);
    for (const c of (it.itemsCuston || [])) {
      c.code = sanitizeGastrofoodShortCode(c.code, '0', 18);
      c.codePdv = sanitizeGastrofoodShortCode(c.codePdv, 'C', 18);
      c.fkPasso = sanitizeGastrofoodStepGuid(c.fkPasso, { strictGuid: true });
      c.name = String(c.name || 'Opcao').slice(0, 60);
    }
  }

  return sanitized;
}

/**
 * Resolves items against catalog + steps, enforces `TipoCalcCustom` (`0`, `1`, `2`) and `QtdFree`,
 * sets `items[i].price` to the per-unit price ALREADY summed with addons so `subTotal === sum(amount * price)`,
 * and outputs the official Spec #4 `{ payload: { jsOrder }, missingMandatoryWarnings, availabilityTargets }`.
 */
export function resolveAndNormalizeGastrofoodOrder(
  payload,
  catalog = { produtos: [], grupos: [], passosByProduto: new Map() },
  defaultStoreId = null
) {
  return buildOfficialGastrofoodFinalizePayload(payload, {
    catalog,
    defaultStoreId
  });
}

// ============================================================================
// LIVE STORE-WIDE AVAILABILITY RADAR, QUERY MATCHERS & POST-GENERATION GUARD
// ============================================================================

export const CUSTOMER_AVAILABILITY_CHALLENGE_REGEX =
  /\b(n[aã]o\s+tem|acabou|esgotou|em\s+falta|indispon[ií]ve(?:l|is)?|pausad[oa]s?|tem\s+.+\s+(?:hoje|hj)|(?:hoje|hj)\s+(?:n[aã]o\s+)?tem)\b/i;

/**
 * Detects when inbound customer text questions whether an item/accompaniment is available today
 * (e.g. "Hj não tem arroz com brócolis nem purê?", "Acabou o purê?", "Tem feijoada hoje?"),
 * triggering `forceRefresh = true` on `evaluateStoreWideLiveCatalogAvailability`.
 */
export function isCustomerAvailabilityChallenge(text = '') {
  if (!text) return false;
  const raw = String(text);
  if (CUSTOMER_AVAILABILITY_CHALLENGE_REGEX.test(raw)) return true;
  const norm = normalizeSearchText(raw);
  return /\b(nao\s+tem|acabou|esgotou|em\s+falta|indisponive(?:l|is)?|pausad[oa]s?|tem\s+.+\s+(?:hoje|hj)|(?:hoje|hj)\s+(?:nao\s+)?tem)\b/.test(norm);
}

function normalizeCulinaryItemTypo(raw = '') {
  let cleaned = String(raw || '').trim();
  if (!cleaned) return '';
  cleaned = cleaned
    .replace(/\barros\b/gi, 'arroz')
    .replace(/\bbrocolis\b/gi, 'brócolis')
    .replace(/^(?:o|a|os|as|um|uma|de|do|da)\s+/i, '')
    .trim();
  if (/^pure$/i.test(cleaned)) return 'purê';
  return cleaned;
}

/**
 * Extracts conversation-scoped operator-prohibited items from `continuityContext`
 * (`continuityContext?.prohibitedItems` + `continuityContext?.activeOperatorDirectives`),
 * safely handling optional chaining when populated by `conversation-continuity-engine.js`.
 */
export function extractOperatorProhibitedItemsFromContinuity(continuityContext = null) {
  if (!continuityContext || typeof continuityContext !== 'object') return [];
  const results = [];
  const seenNorm = new Set();

  const pushCandidate = (val) => {
    const rawStr = typeof val === 'string' ? val : (val?.nome || val?.name || '');
    const fixed = normalizeCulinaryItemTypo(rawStr);
    const norm = normalizeSearchText(fixed);
    if (!norm || norm.length < 3 || seenNorm.has(norm)) return;
    seenNorm.add(norm);
    results.push(fixed);
  };

  if (Array.isArray(continuityContext.prohibitedItems)) {
    for (const item of continuityContext.prohibitedItems) pushCandidate(item);
  }

  const directives = Array.isArray(continuityContext.activeOperatorDirectives)
    ? continuityContext.activeOperatorDirectives
    : [];
  for (const dir of directives) {
    if (!dir || typeof dir !== 'object') continue;
    const list = dir.prohibitedItems || dir.prohibited_items || [];
    if (Array.isArray(list)) {
      for (const item of list) pushCandidate(item);
    }
    const dirText = String(dir.directiveText || dir.operator_directive || '').trim();
    if (dirText && (!Array.isArray(list) || list.length === 0)) {
      const nemChunks = dirText.split(/\bnem\s+(?:o|a|os|as)?\s*/i).slice(1);
      for (const chunk of nemChunks) {
        const phrase = String(chunk || '')
          .split(/[,;.!?]|\b(?:explique|diga|fale|avise|corrija|pois|porque|que|agora|hoje|la\s+no)\b/i)[0]
          .trim();
        if (phrase && phrase.split(/\s+/).length <= 5) pushCandidate(phrase);
      }
    }
  }

  return results;
}

/**
 * Expands normalized culinary aliases for paused items so customer phrases like
 * "arroz com brócolis" <-> "Arroz puxado no Brocolis" and "purê de batata" <-> "Purê"
 * match deterministically in both tool queries and post-generation guards.
 */
export function expandPausedItemSearchAliases(rawName = '') {
  const fixed = normalizeCulinaryItemTypo(rawName);
  const baseNorm = applyCulinarySpellingAliases(normalizeSearchText(fixed));
  if (!baseNorm) return [];
  const aliases = new Set([baseNorm]);

  if (baseNorm.includes('arroz') && baseNorm.includes('brocolis')) {
    aliases.add('arroz puxado no brocolis');
    aliases.add('arroz com brocolis');
    aliases.add('arroz de brocolis');
    aliases.add('arroz no brocolis');
  }
  if (baseNorm === 'pure' || baseNorm === 'pure de batata' || baseNorm === 'pure de batatas') {
    aliases.add('pure');
    aliases.add('pure de batata');
    aliases.add('pure de batatas');
  }
  if (baseNorm === 'fritas' || baseNorm === 'batata frita') {
    aliases.add(baseNorm);
  }
  if (baseNorm.includes('macarrao') && baseNorm.includes('alho') && baseNorm.includes('oleo')) {
    aliases.add('macarrao alho e oleo');
    aliases.add('macarrao alho oleo');
  }
  if (baseNorm.includes('macarrao') && baseNorm.includes('molho') && baseNorm.includes('vermelho')) {
    aliases.add('macarrao com molho vermelho');
    aliases.add('macarrao molho vermelho');
  }

  return [...aliases];
}

export function isItemProhibitedByOperator(itemName = '', operatorProhibitedItems = []) {
  if (!itemName || !Array.isArray(operatorProhibitedItems) || operatorProhibitedItems.length === 0) {
    return false;
  }
  const candNorm = applyCulinarySpellingAliases(normalizeSearchText(itemName));
  if (!candNorm) return false;
  const candAliases = new Set(expandPausedItemSearchAliases(itemName));

  for (const prohib of operatorProhibitedItems) {
    for (const pAlias of expandPausedItemSearchAliases(prohib)) {
      if (!pAlias || pAlias.length < 3) continue;
      if (candAliases.has(pAlias) || candNorm === pAlias) return true;
      if (scoreTextMatch(pAlias, itemName) >= 650) return true;
    }
  }
  return false;
}

/**
 * Applies live `availableProductSet` across an entire `passosMap` (mutating global cache when `mutate: true`),
 * and optionally returns a conversation-scoped shallow clone with `operatorProhibitedItems` stripped out
 * without mutating global cache for other customers' conversations.
 */
export function applyLiveDisponibilityToPassosMap(
  passosMap,
  availableSet = null,
  { mutate = true, restoreReactivated = false, operatorProhibitedItems = [] } = {}
) {
  if (!(passosMap instanceof Map)) {
    return {
      passosMap: new Map(),
      newlyUnavailableOptionUuids: [],
      reactivatedOptionUuids: []
    };
  }

  const newlyUnavailableSet = new Set();
  const reactivatedSet = new Set();
  const targetMap = mutate ? passosMap : new Map();

  if (availableSet instanceof Set) {
    for (const [prodId, steps] of passosMap.entries()) {
      const res = applyLiveDisponibilityToProductSteps(steps, availableSet, {
        mutate,
        restoreReactivated
      });
      for (const u of res.newlyUnavailableOptionUuids) newlyUnavailableSet.add(u);
      for (const r of res.reactivatedOptionUuids) reactivatedSet.add(r);
      targetMap.set(prodId, res.steps);
    }
  } else if (!mutate) {
    for (const [prodId, steps] of passosMap.entries()) {
      targetMap.set(prodId, steps);
    }
  }

  let effectiveMap = targetMap;
  if (Array.isArray(operatorProhibitedItems) && operatorProhibitedItems.length > 0) {
    const scopedMap = new Map();
    for (const [prodId, steps] of targetMap.entries()) {
      const nextSteps = (Array.isArray(steps) ? steps : []).map((st) => {
        if (!st || typeof st !== 'object') return st;
        const activeOpts = Array.isArray(st.opcoes) ? st.opcoes : [];
        const inactiveOpts = Array.isArray(st._inactiveOpcoes) ? [...st._inactiveOpcoes] : [];
        const kept = [];
        let changed = false;
        for (const opt of activeOpts) {
          if (isItemProhibitedByOperator(opt?.descricao, operatorProhibitedItems)) {
            changed = true;
            inactiveOpts.push({ ...opt, ativo: false, _blockedByOperator: true });
          } else {
            kept.push(opt);
          }
        }
        return changed ? { ...st, opcoes: kept, _inactiveOpcoes: inactiveOpts } : st;
      });
      scopedMap.set(prodId, nextSteps);
    }
    effectiveMap = scopedMap;
  }

  return {
    passosMap: effectiveMap,
    newlyUnavailableOptionUuids: [...newlyUnavailableSet],
    reactivatedOptionUuids: [...reactivatedSet]
  };
}

/**
 * Builds the high-authority `[🚫 RADAR AO VIVO GASTROFOOD — ITENS, CATEGORIAS E ACOMPANHAMENTOS INDISPONÍVEIS/PAUSADOS AGORA]`
 * prompt block overriding stale RAG chunks (`cardapio_digital_auto_healed.txt` / `auto-rag-trainer`) and `customer_profile` favorites.
 */
export function buildLiveCatalogUnavailablePromptBlock({
  pausedGroups = [],
  pausedMainProducts = [],
  pausedStepOptions = [],
  operatorProhibitedItems = []
} = {}) {
  const cleanGroups = (Array.isArray(pausedGroups) ? pausedGroups : [])
    .map((g) => String(g?.nome || g?.name || '').trim())
    .filter(Boolean);
  const cleanProds = (Array.isArray(pausedMainProducts) ? pausedMainProducts : [])
    .map((p) => {
      const n = String(p?.nome || p?.name || '').trim();
      if (!n) return '';
      return p?.grupoNome ? `${n} (${p.grupoNome})` : n;
    })
    .filter(Boolean);
  const cleanOpts = (Array.isArray(pausedStepOptions) ? pausedStepOptions : [])
    .map((o) => {
      const n = String(o?.nome || o?.name || '').trim();
      if (!n) return '';
      const norm = normalizeSearchText(n);
      let label = n;
      if (norm.includes('arroz') && norm.includes('brocolis') && !norm.includes('arroz com brocolis')) {
        label = `${n} ("arroz com brócolis")`;
      } else if (norm === 'pure') {
        label = `${n} ("purê de batata")`;
      }
      if (o?.globallyUnavailable === false && Array.isArray(o?.parentNames) && o.parentNames.length > 0) {
        return `${label} [pausado em: ${o.parentNames.slice(0, 2).join(', ')}]`;
      }
      return label;
    })
    .filter(Boolean);
  const cleanOpProhib = (Array.isArray(operatorProhibitedItems) ? operatorProhibitedItems : [])
    .map((x) => String(x || '').trim())
    .filter(Boolean);

  if (
    cleanGroups.length === 0 &&
    cleanProds.length === 0 &&
    cleanOpts.length === 0 &&
    cleanOpProhib.length === 0
  ) {
    return '';
  }

  const lines = [
    `### [🚫 RADAR AO VIVO GASTROFOOD — ITENS, CATEGORIAS E ACOMPANHAMENTOS INDISPONÍVEIS/PAUSADOS AGORA] ###`
  ];
  if (cleanOpProhib.length > 0) {
    lines.push(`- ⛔ BLOQUEADOS PELO OPERADOR NESTA CONVERSA: ${cleanOpProhib.join(', ')}`);
  }
  if (cleanGroups.length > 0) {
    lines.push(`- Categorias Pausadas/Indisponíveis Agora: ${cleanGroups.slice(0, 20).join(', ')}`);
  }
  if (cleanProds.length > 0) {
    lines.push(`- Pratos/Produtos Principais Pausados Agora: ${cleanProds.slice(0, 45).join(', ')}`);
  }
  if (cleanOpts.length > 0) {
    lines.push(`- Acompanhamentos, Sabores e Complementos Pausados/Esgotados Agora: ${cleanOpts.slice(0, 60).join(', ')}`);
  }
  lines.push(
    `É TERMINANTEMENTE PROIBIDO dizer que temos, oferecer como opção, sugerir do histórico do cliente ou incluir em resumo de pedido qualquer item listado acima como INDISPONÍVEL/PAUSADO — mesmo que apareça em trechos antigos da Base RAG, em mensagens anteriores ou nos favoritos do cliente! Se o cliente perguntar por qualquer um deles (ex: "Hoje não tem X?") ou pedir para incluir, confirme imediatamente que infelizmente está esgotado/indisponível hoje no sistema e ofereça apenas opções ativas.`
  );

  return lines.join('\n');
}

const AVAILABILITY_QUESTION_FILLER_RE =
  /\b(hoje|hj|nao|tem|temos|teria|acabou|esgotou|falta|ainda|sera|que|por|acaso|algum|alguma|acompanhamento|acompanhamentos|adicional|adicionais|opcao|opcoes|porcao)\b/g;

/**
 * Matches a user/tool search query (including compound queries like "Hj não tem arroz com brócolis nem purê?")
 * against `pausedMainProducts`, `pausedStepOptions`, `pausedGroups`, and `operatorProhibitedItems`.
 */
export function matchPausedCatalogItemsByQuery(
  queryText = '',
  {
    pausedMainProducts = [],
    pausedStepOptions = [],
    pausedGroups = [],
    operatorProhibitedItems = []
  } = {}
) {
  const rawQuery = String(queryText || '').trim();
  if (!rawQuery) {
    return { names: [], items: [], optionsOnly: [], productsOnly: [], groupsOnly: [] };
  }

  const fullNorm = applyCulinarySpellingAliases(normalizeSearchText(rawQuery));
  const strippedFull = fullNorm.replace(AVAILABILITY_QUESTION_FILLER_RE, ' ').replace(/\s+/g, ' ').trim();
  const rawClauses = rawQuery
    .split(/\b(?:nem|ou)\b|[,;/+?]|\s+e\s+/i)
    .map((part) => applyCulinarySpellingAliases(normalizeSearchText(part)).replace(AVAILABILITY_QUESTION_FILLER_RE, ' ').replace(/\s+/g, ' ').trim())
    .filter((part) => part.length >= 3);

  const probeQueries = [...new Set([fullNorm, strippedFull, ...rawClauses].filter((q) => q && q.length >= 3))];
  if (probeQueries.length === 0) {
    return { names: [], items: [], optionsOnly: [], productsOnly: [], groupsOnly: [] };
  }

  const matchedItems = [];
  const seenKey = new Set();

  const matchesAnyProbe = (candidateName) => {
    const aliases = expandPausedItemSearchAliases(candidateName);
    if (aliases.length === 0) return 0;
    let best = 0;

    for (const probe of probeQueries) {
      const probeTokens = tokenizeSearchTerms(probe);
      if (probeTokens.length === 0) continue;
      const probeTokenSet = new Set(probeTokens);

      for (const alias of aliases) {
        if (probe === alias) return 1000;
        const aliasTokens = tokenizeSearchTerms(alias);
        if (aliasTokens.length === 0) continue;

        // Exact multi-token containment inside compound query (e.g. "arroz com brocolis" inside "hj nao tem arroz com brocolis nem pure")
        const allAliasTokensInProbe =
          aliasTokens.every((at) => at.length >= 3 && probeTokenSet.has(at));
        if (allAliasTokensInProbe) {
          best = Math.max(best, 820);
          continue;
        }

        const s = scoreTextMatch(probe, alias);
        // Guard against single generic shared word (e.g. query "arroz branco" must NOT match "Arroz puxado no Brocolis")
        if (s >= 380) {
          if (probeTokens.length >= 2 && aliasTokens.length >= 2) {
            const shared = aliasTokens.filter((at) => probeTokenSet.has(at));
            if (shared.length < Math.min(2, probeTokens.length)) continue;
          } else if (probeTokens.length === 1 && aliasTokens.length >= 3) {
            // Single generic token like "arroz" or "macarrao" against 3-token item: only include if distinctive (>= 5 chars & not "arroz"/"molho"/"pao")
            const singleTok = probeTokens[0];
            if (['arroz', 'molho', 'carne', 'frango', 'batata', 'salada', 'coca'].includes(singleTok)) {
              continue;
            }
          }
          best = Math.max(best, s);
        }
      }
    }
    return best;
  };

  for (const opt of (Array.isArray(pausedStepOptions) ? pausedStepOptions : [])) {
    const nome = String(opt?.nome || opt?.name || '').trim();
    if (!nome) continue;
    if (opt?.globallyUnavailable === false) continue;
    const sc = matchesAnyProbe(nome);
    const key = `opt:${normalizeSearchText(nome)}`;
    if (sc >= 380 && !seenKey.has(key)) {
      seenKey.add(key);
      matchedItems.push({
        tipo: 'acompanhamento_ou_complemento',
        id: opt.id || '',
        nome,
        status_ao_vivo: 'ESGOTADO/PAUSADO AGORA NO GASTROFOOD',
        indisponivel_agora: true,
        _score: sc
      });
    }
  }

  for (const prod of (Array.isArray(pausedMainProducts) ? pausedMainProducts : [])) {
    const nome = String(prod?.nome || prod?.name || '').trim();
    if (!nome) continue;
    const sc = matchesAnyProbe(nome);
    const key = `prod:${normalizeSearchText(nome)}`;
    if (sc >= 380 && !seenKey.has(key)) {
      seenKey.add(key);
      matchedItems.push({
        tipo: 'produto_principal',
        id: prod.id || '',
        nome,
        ...(prod.grupoNome ? { categoria: prod.grupoNome } : {}),
        status_ao_vivo: 'ESGOTADO/PAUSADO AGORA NO GASTROFOOD',
        indisponivel_agora: true,
        _score: sc
      });
    }
  }

  for (const grp of (Array.isArray(pausedGroups) ? pausedGroups : [])) {
    const nome = String(grp?.nome || grp?.name || '').trim();
    if (!nome) continue;
    const sc = matchesAnyProbe(nome);
    const key = `grp:${normalizeSearchText(nome)}`;
    if (sc >= 480 && !seenKey.has(key)) {
      seenKey.add(key);
      matchedItems.push({
        tipo: 'categoria',
        id: grp.id || '',
        nome,
        status_ao_vivo: 'CATEGORIA PAUSADA/INDISPONÍVEL AGORA NO GASTROFOOD',
        indisponivel_agora: true,
        _score: sc
      });
    }
  }

  for (const rawOp of (Array.isArray(operatorProhibitedItems) ? operatorProhibitedItems : [])) {
    const nome = String(rawOp || '').trim();
    if (!nome) continue;
    const sc = matchesAnyProbe(nome);
    const normKey = normalizeSearchText(nome);
    if (sc >= 380 && !seenKey.has(`opt:${normKey}`) && !seenKey.has(`prod:${normKey}`) && !seenKey.has(`op:${normKey}`)) {
      seenKey.add(`op:${normKey}`);
      matchedItems.push({
        tipo: 'bloqueado_pelo_operador',
        id: '',
        nome,
        status_ao_vivo: 'INDISPONÍVEL HOJE (CONFIRMADO PELO OPERADOR DA LOJA)',
        indisponivel_agora: true,
        _score: sc
      });
    }
  }

  matchedItems.sort((a, b) => b._score - a._score);
  const cleanItems = matchedItems.map(({ _score, ...rest }) => rest);

  return {
    names: [...new Set(cleanItems.map((i) => i.nome))],
    items: cleanItems,
    optionsOnly: cleanItems.filter((i) => i.tipo === 'acompanhamento_ou_complemento' || i.tipo === 'bloqueado_pelo_operador'),
    productsOnly: cleanItems.filter((i) => i.tipo === 'produto_principal'),
    groupsOnly: cleanItems.filter((i) => i.tipo === 'categoria')
  };
}

/**
 * Searches active step options directly across `passosMap` when `Consultar_adicionais_produto`
 * is called with an accompaniment name (e.g. "farofa", "legumes a vapor") instead of a parent dish.
 */
export function findActiveStepOptionMatchesByQuery(queryText = '', { products = [], passosMap = null } = {}) {
  const cleanQ = applyCulinarySpellingAliases(normalizeSearchText(queryText))
    .replace(AVAILABILITY_QUESTION_FILLER_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanQ || cleanQ.length < 3 || !(passosMap instanceof Map)) return [];

  const activeProductById = new Map();
  for (const p of (Array.isArray(products) ? products : [])) {
    if (p?.id && p.ativo !== false) activeProductById.set(String(p.id), p);
  }

  const byOptNorm = new Map();
  for (const [prodId, steps] of passosMap.entries()) {
    const parentProd = activeProductById.get(String(prodId));
    if (!parentProd) continue;
    for (const st of (Array.isArray(steps) ? steps : [])) {
      if (!isCatalogStepActive(st)) continue;
      for (const opt of (Array.isArray(st.opcoes) ? st.opcoes : [])) {
        if (!isCatalogOptionActive(opt)) continue;
        const desc = String(opt.descricao || '').trim();
        if (!desc) continue;
        const sc = scoreTextMatch(cleanQ, desc);
        if (sc >= 480) {
          const norm = normalizeSearchText(desc);
          if (!byOptNorm.has(norm)) {
            byOptNorm.set(norm, {
              id: opt.produto_opcao_id || opt.raw_opcao_id || extractRawGastrofoodId(opt.id),
              nome: desc,
              preco: Number(opt.preco || 0),
              disponivel_nos_produtos: [],
              _score: sc
            });
          }
          const entry = byOptNorm.get(norm);
          if (sc > entry._score) entry._score = sc;
          if (entry.disponivel_nos_produtos.length < 6 && !entry.disponivel_nos_produtos.includes(parentProd.name)) {
            entry.disponivel_nos_produtos.push(parentProd.name);
          }
        }
      }
    }
  }

  return [...byOptNorm.values()]
    .sort((a, b) => b._score - a._score)
    .slice(0, 8)
    .map(({ _score, ...rest }) => rest);
}

/**
 * Collects up to `limit` real active meal accompaniment names (from steps with `qtd_free > 0` or "acompanhamento")
 * so tool results and deterministic guards can suggest 100% live-verified active options.
 */
export function collectActiveAccompanimentSampleNames({ products = [], passosMap = null, limit = 10 } = {}) {
  if (!(passosMap instanceof Map)) return [];
  const activeProdIds = new Set(
    (Array.isArray(products) ? products : [])
      .filter((p) => p?.id && p.ativo !== false)
      .map((p) => String(p.id))
  );

  const names = [];
  const seen = new Set();
  for (const [prodId, steps] of passosMap.entries()) {
    if (activeProdIds.size > 0 && !activeProdIds.has(String(prodId))) continue;
    for (const st of (Array.isArray(steps) ? steps : [])) {
      if (!isCatalogStepActive(st)) continue;
      const qTitle = normalizeSearchText(`${st.pergunta || ''} ${st.sub_titulo || ''}`);
      const isAccompStep = Number(st.qtd_free || 0) >= 2 || qTitle.includes('acompanhamento') || qTitle.includes('guarnic');
      if (!isAccompStep) continue;
      for (const opt of (Array.isArray(st.opcoes) ? st.opcoes : [])) {
        if (!isCatalogOptionActive(opt)) continue;
        const desc = String(opt.descricao || '').trim();
        const norm = normalizeSearchText(desc);
        if (!desc || norm.length < 3 || norm === 'nao' || norm === 'sim' || seen.has(norm)) continue;
        seen.add(norm);
        names.push(desc);
        if (names.length >= limit) return names;
      }
    }
  }
  return names;
}

const ORDER_SUMMARY_DETECTION_RE =
  /(?:📋\s*)?resumo\s+do\s+(?:seu\s+)?pedido|confira\s+o\s+(?:seu\s+)?pedido|seu\s+pedido\s+ficou\s+assim|itens\s+do\s+pedido|(?:subtotal|taxa\s+de\s+entrega|forma\s+de\s+pagamento)[\s\S]{0,260}total\s*:/i;

const CLAUSE_NEGATION_OR_APOLOGY_NORM_RE =
  /\b(nao\s+(?:tem|temos|teremos|ha|possuimos|esta|estao|conseguimos|vai\s+ter|inclui|acompanha|disponive(?:l|is))|sem\s+|nem\s+|em\s+falta|falta\s+d[eo]s?\s+|acab(?:ou|aram)|esgot(?:ou|ado|ada|ados|adas|aram)|indisponive(?:l|is)|pausad[oa]s?|infelizmente|desculp(?:a|e|as|em)|perdao|sinto\s+muito|retir(?:ar|ei|ou|amos|ado|ada)|remov(?:er|i|eu|emos|ido|ida)|tir(?:ar|ei|ou|amos|ado|ada)|substitui(?:r|u|mos|do|da|cao)?|troc(?:ar|ou|amos|ado|ada)|troquei|no\s+lugar\s+d[eo]|exceto|menos\s+(?:o|a)?)\b/;

function escapeRegExpLiteral(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Post-Generation Anti-Paused-Item Guard:
 * Inspects the AI's generated response for any affirmative leak of a paused/prohibited item
 * (inside a `📋 RESUMO DO (SEU) PEDIDO`, a false `"Temos sim... disponível"` claim, or an offered choices list),
 * ignoring clauses that legitimately deny/apologize for the item (`"não temos purê"`, `"sem purê"`, `"acabou"`).
 */
export function inspectResponseForPausedCatalogLeak({
  responseText = '',
  inboundText = '',
  pausedMainProducts = [],
  pausedStepOptions = [],
  operatorProhibitedItems = [],
  activeProductNames = [],
  activeOptionNames = []
} = {}) {
  const rawText = String(responseText || '').trim();
  if (!rawText) {
    return { ok: true, leakedItems: [], inOrderSummary: false, isAvailabilityClaim: false };
  }

  const forbiddenEntries = [];
  const seenForbidden = new Set();

  const registerForbidden = (displayName, globallyUnavailable = true) => {
    if (globallyUnavailable === false) return;
    const cleanDisplay = String(displayName || '').trim();
    if (!cleanDisplay) return;
    const aliases = expandPausedItemSearchAliases(cleanDisplay).filter((a) => a.length >= 4);
    if (aliases.length === 0) return;
    const key = aliases[0];
    if (seenForbidden.has(key)) return;
    seenForbidden.add(key);
    forbiddenEntries.push({
      displayName: cleanDisplay,
      aliases
    });
  };

  for (const opt of (Array.isArray(pausedStepOptions) ? pausedStepOptions : [])) {
    registerForbidden(opt?.nome || opt?.name, opt?.globallyUnavailable);
  }
  for (const prod of (Array.isArray(pausedMainProducts) ? pausedMainProducts : [])) {
    registerForbidden(prod?.nome || prod?.name, true);
  }
  for (const opItem of (Array.isArray(operatorProhibitedItems) ? operatorProhibitedItems : [])) {
    registerForbidden(opItem, true);
  }

  if (forbiddenEntries.length === 0) {
    return { ok: true, leakedItems: [], inOrderSummary: false, isAvailabilityClaim: false };
  }

  // Build normalized active phrase masks (longer multi-word active names that contain a single-word paused token, e.g. "Milk Shake de Banana" vs paused "Banana")
  const activeMultiWordNorms = [
    ...(Array.isArray(activeProductNames) ? activeProductNames : []),
    ...(Array.isArray(activeOptionNames) ? activeOptionNames : [])
  ]
    .map((n) => applyCulinarySpellingAliases(normalizeSearchText(n)))
    .filter((n) => n.length >= 6 && n.includes(' '));

  const inOrderSummary = ORDER_SUMMARY_DETECTION_RE.test(rawText);
  const isAvailabilityClaim =
    isCustomerAvailabilityChallenge(inboundText) ||
    /\b(temos\s+sim|est[aá](?:o)?\s+dispon[ií]ve(?:l|is)|tem\s+sim|ainda\s+temos)\b/i.test(rawText);

  // Split text into clauses on newlines, sentence terminators, and adversative conjunctions ("mas", "porém", "entretanto")
  const rawClauses = rawText
    .split(/\r?\n|[.!?]+|\b(?:mas|por[eé]m|contudo|entretanto|todavia)\b/i)
    .map((c) => c.trim())
    .filter(Boolean);

  const leakedSet = new Set();
  const leakedItems = [];

  for (const clause of rawClauses) {
    let normClause = applyCulinarySpellingAliases(normalizeSearchText(clause));
    if (!normClause || normClause.length < 4) continue;
    if (CLAUSE_NEGATION_OR_APOLOGY_NORM_RE.test(normClause)) {
      continue;
    }

    // Mask out active multi-word product/option names that might contain a shorter single-word paused option
    for (const activePhrase of activeMultiWordNorms) {
      if (
        normClause.includes(activePhrase) &&
        !forbiddenEntries.some((fe) => fe.aliases.includes(activePhrase))
      ) {
        const phraseRe = new RegExp(`\\b${escapeRegExpLiteral(activePhrase)}\\b`, 'g');
        normClause = normClause.replace(phraseRe, ' __ACTIVE_ITEM__ ');
      }
    }

    for (const entry of forbiddenEntries) {
      if (leakedSet.has(entry.displayName)) continue;
      for (const alias of entry.aliases) {
        if (alias.length < 4) continue;
        const boundaryRe = new RegExp(`\\b${escapeRegExpLiteral(alias)}\\b`, 'i');
        if (boundaryRe.test(normClause)) {
          leakedSet.add(entry.displayName);
          leakedItems.push(entry.displayName);
          break;
        }
      }
    }
  }

  return {
    ok: leakedItems.length === 0,
    leakedItems,
    inOrderSummary,
    isAvailabilityClaim
  };
}

/**
 * Deterministic fallback rewrite when a paused/prohibited item still leaks after retry (or at MAX_LOOPS),
 * ensuring the bot NEVER confirms an unavailable item in an order summary or says "Temos sim".
 */
export function buildDeterministicPausedItemRewrite({
  leakedItems = [],
  inOrderSummary = false,
  clientFirstName = '',
  activeAlternatives = []
} = {}) {
  const cleanLeaked = [...new Set((Array.isArray(leakedItems) ? leakedItems : []).filter(Boolean))];
  const greetingName = clientFirstName ? `, ${clientFirstName}` : '';
  const itemsLabel = cleanLeaked.length > 1
    ? `${cleanLeaked.slice(0, -1).join(', ')} e ${cleanLeaked[cleanLeaked.length - 1]}`
    : (cleanLeaked[0] || 'esse item');
  const cleanAlts = (Array.isArray(activeAlternatives) ? activeAlternatives : [])
    .filter((a) => !cleanLeaked.some((l) => normalizeSearchText(l) === normalizeSearchText(a)))
    .slice(0, 8);

  if (inOrderSummary) {
    return (
      `Oi${greetingName}! Antes de fechar o resumo do seu pedido, conferi agora em tempo real no sistema da nossa cozinha e vi que infelizmente **${itemsLabel}** está indisponível/esgotado hoje. 🙏\n\n` +
      (cleanAlts.length > 0
        ? `Como opções ativas disponíveis agora temos: **${cleanAlts.join(', ')}**.\n\nQual você prefere colocar no lugar para eu já atualizar o seu resumo certinho? 😊`
        : `Qual outra opção ativa do nosso cardápio você prefere colocar no lugar (ou prefere retirar) para eu fechar o resumo do seu pedido? 😊`)
    );
  }

  return (
    `Oi${greetingName}! Conferi agora mesmo em tempo real no nosso sistema e, infelizmente, hoje estamos sem **${itemsLabel}** (está esgotado/indisponível no momento). 🙏\n\n` +
    (cleanAlts.length > 0
      ? `Como opções disponíveis hoje temos: **${cleanAlts.join(', ')}**! Qual dessas opções você prefere? 😊`
      : `Posso te mostrar outras opções disponíveis agora no nosso cardápio para você escolher? 😊`)
  );
}
