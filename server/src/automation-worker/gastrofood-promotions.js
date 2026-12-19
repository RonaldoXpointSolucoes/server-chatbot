import { gastrofoodCache } from './gastrofood-cache.js';
import {
  normalizeSearchText,
  toSafeGastrofoodNumber,
  extractOptionPrice,
  extractGastrofoodPromoPrice,
  extractValidGastrofoodUuid,
  extractGastrofoodProductUuidFromUrlOrText,
  extractAllGastrofoodProductUuidsFromText,
  applyGastrofoodPromotionsToProducts,
  applyGastrofoodPromotionsToSteps,
  formatBrlPrice
} from './gastrofood-menu-helper.js';

/**
 * Live GastroFood product promotions (`BnProduto.PrecoPromocao`) with a short per-tenant TTL overlay,
 * completely independent from the 60-minute `GetCardapioCompleto` lock (which does NOT return `PrecoPromocao`).
 *
 * - Batch:  GET {origin}/v6/server/nuvem/BnProduto?$filter=(FkGrupo/FkUsuario eq {store}) and (PrecoPromocao gt 0)&$expand=ListaPreco
 * - Single: GET {origin}/v6/server/nuvem/BnProduto({uuid})?$expand=ListaPreco  (detects activation AND deactivation)
 * Never combine `$select` with `$expand=ListaPreco` (XData drops ListaPreco). Never throws.
 */

export const GASTROFOOD_PROMO_BASE_URL = 'https://service.xpointsolucoes.com.br:8443';
// Public storefront bearer token (same `GASTROFOOD_DEFAULT_TOKEN` used by agent.js and by the official web store bundle).
export const GASTROFOOD_PUBLIC_DEFAULT_TOKEN = 'Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJpYXQiOjE1OTgyNzA4NTksImV4cCI6MTg5MzQxMzI1OX0.mhHkRKeJgvfHmKDe4cZFKLAJKUBVplIlB5GJVBMkjQw';
export const DEFAULT_GASTROFOOD_PROMO_TTL_SECONDS = 90;
export const GASTROFOOD_PROMO_FETCH_TIMEOUT_MS = 8000;
export const LIVE_PRICE_SOURCE_LABEL = 'GastroFood BnProduto ao vivo';

const FAILURE_BACKOFF_MS = 30 * 1000;
const BYPASS_FAILURE_BACKOFF_MS = 10 * 1000;
const inflightBatchFetches = new Map();
const lastFailureAtByKey = new Map();
const lastPersistedSignatureByTenant = new Map();
let promoColumnsUnavailable = false;

export function getGastrofoodPromoTtlMs(env = process.env) {
  const raw = Number(env?.GASTROFOOD_PROMO_TTL_SECONDS);
  const secs = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_GASTROFOOD_PROMO_TTL_SECONDS;
  return Math.round(secs * 1000);
}

export function resolveGastrofoodStoreId(companySettings = {}) {
  const cs = companySettings || {};
  return extractValidGastrofoodUuid(
    cs.gfood_store_id || cs.gfood_guid || cs.gastrofood_store_id || cs.id_gastro_food || ''
  );
}

export function resolveGastrofoodApiOrigin(companySettings = {}) {
  const raw = String(companySettings?.cardapio_json_url || '').trim();
  if (raw && raw.includes('/v6/')) {
    try {
      const u = new URL(raw);
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin;
    } catch (_) { /* fallback */ }
  }
  return GASTROFOOD_PROMO_BASE_URL;
}

export function buildGastrofoodPromotionsBatchUrl(origin, storeId) {
  const filter = `(FkGrupo/FkUsuario eq ${storeId}) and (PrecoPromocao gt 0)`;
  return `${origin}/v6/server/nuvem/BnProduto?$filter=${encodeURIComponent(filter)}&$expand=ListaPreco`;
}

export function buildGastrofoodProductLiveUrl(origin, productUuid) {
  return `${origin}/v6/server/nuvem/BnProduto(${productUuid})?$expand=ListaPreco`;
}

function resolveAuthHeader(companySettings, defaultToken) {
  const token = String(companySettings?.cardapio_json_token || defaultToken || GASTROFOOD_PUBLIC_DEFAULT_TOKEN).trim();
  return token.startsWith('Bearer ') ? token : `Bearer ${token}`;
}

/**
 * Converts one raw `BnProduto` row into a canonical promotion entry.
 */
export function parseGastrofoodPromotionRow(row) {
  if (!row || typeof row !== 'object') return null;
  const productId = extractValidGastrofoodUuid(row.IdProduto || row.id || '');
  if (!productId) return null;
  const basePrice = Array.isArray(row.ListaPreco) && row.ListaPreco.length > 0
    ? Number(toSafeGastrofoodNumber(extractOptionPrice({ ListaPreco: row.ListaPreco }), 0).toFixed(2))
    : 0;
  return {
    productId,
    name: String(row.Descricao || row.name || '').trim(),
    basePrice,
    promoPrice: extractGastrofoodPromoPrice(row),
    status: row.Status !== undefined && row.Status !== null ? Number(row.Status) : null,
    mostrarDelivery: row.MostrarDelivery !== false,
    ultimaAtualizacao: row.UltimaAtualizacao || null
  };
}

/**
 * Parses an OData `{ value: [...] }` (batch) or single-entity response into `Map<UPPER(IdProduto), entry>`
 * keeping only rows with `PrecoPromocao > 0`.
 */
export function parseGastrofoodPromotionRows(json) {
  const rows = Array.isArray(json?.value)
    ? json.value
    : (Array.isArray(json) ? json : (json && typeof json === 'object' && json.IdProduto ? [json] : []));
  const map = new Map();
  for (const row of rows) {
    const entry = parseGastrofoodPromotionRow(row);
    if (entry && entry.promoPrice > 0) map.set(entry.productId, entry);
  }
  return map;
}

function promoMapSignature(map) {
  if (!(map instanceof Map)) return '';
  return [...map.entries()]
    .map(([k, v]) => `${k}:${Number(v?.promoPrice || 0).toFixed(2)}:${Number(v?.basePrice || 0).toFixed(2)}`)
    .sort()
    .join('|');
}

function snapshot(record, extra = {}) {
  return {
    ok: false,
    promoMap: record?.map instanceof Map ? record.map : new Map(),
    fetchedAt: record?.fetchedAt || null,
    version: record?.version || 0,
    source: 'none',
    ...extra
  };
}

function safeLog(logFn, payload) {
  if (typeof logFn !== 'function') return;
  try { logFn(payload); } catch (_) { /* never break on logging */ }
}

/**
 * Fetches GastroFood active promotions for a tenant (batch, short TTL) or a single product (always live).
 * Returns `{ ok, promoMap, fetchedAt, version, source, product?, changed?, error? }` and NEVER throws:
 * on network failure it keeps the last known promo map (or an empty map = base prices).
 */
export async function fetchGastrofoodActivePromotions(companySettings = {}, {
  productId = null,
  bypassCache = false,
  tenantId = null,
  fetchImpl = globalThis.fetch,
  logFn = null,
  ttlMs = null,
  timeoutMs = GASTROFOOD_PROMO_FETCH_TIMEOUT_MS,
  defaultToken = GASTROFOOD_PUBLIC_DEFAULT_TOKEN,
  minBypassIntervalMs = 3000
} = {}) {
  const storeId = resolveGastrofoodStoreId(companySettings);
  const cacheKey = tenantId ? String(tenantId) : storeId;
  const origin = resolveGastrofoodApiOrigin(companySettings);
  const effectiveTtl = Number(ttlMs) > 0 ? Number(ttlMs) : getGastrofoodPromoTtlMs();
  const headers = { Accept: 'application/json', Authorization: resolveAuthHeader(companySettings, defaultToken) };
  const known = cacheKey ? gastrofoodCache.getPromotions(cacheKey) : null;

  if (typeof fetchImpl !== 'function') {
    return snapshot(known, { source: known ? 'stale' : 'none', error: 'fetch indisponível' });
  }

  // ---------- Single-product live check (activation AND deactivation) ----------
  if (productId) {
    const uuid = extractGastrofoodProductUuidFromUrlOrText(productId) || extractValidGastrofoodUuid(productId);
    if (!uuid) {
      return snapshot(known, { source: known ? 'cache' : 'none', error: 'produto_id inválido para verificação ao vivo' });
    }
    const url = buildGastrofoodProductLiveUrl(origin, uuid);
    safeLog(logFn, { direction: 'request', action: 'Consultar Promoção Produto (ao vivo)', method: 'GET', url, payload: { productId: uuid }, tenantId });
    try {
      const res = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 404) {
        safeLog(logFn, { direction: 'error', action: 'Consultar Promoção Produto (ao vivo)', method: 'GET', url, status: 404, error: 'Produto não encontrado', tenantId });
        const recordAfterRemoval = cacheKey ? gastrofoodCache.upsertPromotionEntry(cacheKey, uuid, null) : known;
        return snapshot(recordAfterRemoval, { ok: false, source: 'live_product', notFound: true, productId: uuid, error: 'Produto não encontrado no GastroFood' });
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const entry = parseGastrofoodPromotionRow(json);
      if (!entry) throw new Error('Resposta BnProduto sem IdProduto');
      const record = cacheKey
        ? gastrofoodCache.upsertPromotionEntry(cacheKey, uuid, entry.promoPrice > 0 ? entry : null)
        : null;
      safeLog(logFn, {
        direction: 'response', action: 'Consultar Promoção Produto (ao vivo)', method: 'GET', url, status: res.status,
        response: { produto: entry.name, preco_original: entry.basePrice, preco_promocional: entry.promoPrice }, tenantId
      });
      return {
        ok: true,
        source: 'live_product',
        product: entry,
        promoMap: record?.map instanceof Map ? record.map : (entry.promoPrice > 0 ? new Map([[uuid, entry]]) : new Map()),
        fetchedAt: Date.now(),
        version: record?.version || 0
      };
    } catch (err) {
      safeLog(logFn, { direction: 'error', action: 'Consultar Promoção Produto (ao vivo)', method: 'GET', url, error: err?.message, tenantId });
      return snapshot(known, { source: known ? 'stale' : 'none', error: err?.message || String(err) });
    }
  }

  // ---------- Batch mode (short TTL per tenant) ----------
  if (!storeId || !cacheKey) {
    return snapshot(known, { source: 'no_store', error: 'gfood_store_id ausente nas configurações da empresa' });
  }

  const now = Date.now();
  if (!bypassCache && known && gastrofoodCache.isPromotionsFresh(cacheKey, effectiveTtl)) {
    return snapshot(known, { ok: true, source: 'cache' });
  }
  if (bypassCache && known?.fetchedAt && (now - known.fetchedAt) < minBypassIntervalMs) {
    return snapshot(known, { ok: true, source: 'cache_recent_bypass' });
  }
  const lastFailureAt = lastFailureAtByKey.get(cacheKey) || 0;
  const backoff = bypassCache ? BYPASS_FAILURE_BACKOFF_MS : FAILURE_BACKOFF_MS;
  if (lastFailureAt && (now - lastFailureAt) < backoff) {
    return snapshot(known, { source: known ? 'stale' : 'none', error: 'GastroFood indisponível (backoff após falha recente)' });
  }
  if (inflightBatchFetches.has(cacheKey)) {
    return inflightBatchFetches.get(cacheKey);
  }

  const url = buildGastrofoodPromotionsBatchUrl(origin, storeId);
  const promise = (async () => {
    safeLog(logFn, { direction: 'request', action: 'Consultar Promoções', method: 'GET', url, payload: { storeId, bypassCache }, tenantId });
    try {
      const res = await fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const map = parseGastrofoodPromotionRows(json);
      const previousSignature = promoMapSignature(known?.map);
      const record = gastrofoodCache.setPromotions(cacheKey, map, Date.now(), 'live_batch');
      lastFailureAtByKey.delete(cacheKey);
      safeLog(logFn, {
        direction: 'response', action: 'Consultar Promoções', method: 'GET', url, status: res.status,
        response: {
          summary: `${map.size} produto(s) com PrecoPromocao > 0`,
          promocoes: [...map.values()].slice(0, 40).map(e => ({ id: e.productId, nome: e.name, de: e.basePrice, por: e.promoPrice }))
        },
        tenantId
      });
      return {
        ok: true,
        source: 'live_batch',
        promoMap: record.map,
        fetchedAt: record.fetchedAt,
        version: record.version,
        changed: !known || previousSignature !== promoMapSignature(record.map)
      };
    } catch (err) {
      lastFailureAtByKey.set(cacheKey, Date.now());
      safeLog(logFn, { direction: 'error', action: 'Consultar Promoções', method: 'GET', url, error: err?.message, tenantId });
      return snapshot(known, { source: known ? 'stale' : 'none', error: err?.message || String(err) });
    } finally {
      inflightBatchFetches.delete(cacheKey);
    }
  })();
  inflightBatchFetches.set(cacheKey, promise);
  return promise;
}

/**
 * Applies a promo map onto an in-memory cardápio cache (`{ produtos, adicionais }`) IN PLACE,
 * recalculating every product from its immutable `preco_original`.
 */
export function applyGastrofoodPromotionOverlayToCache(cache, promoResult) {
  if (!cache || !Array.isArray(cache.produtos) || cache.produtos.length === 0) return cache;
  const promoMap = promoResult?.promoMap instanceof Map ? promoResult.promoMap : new Map();
  applyGastrofoodPromotionsToProducts(cache.produtos, promoMap, { mutate: true });
  if (cache.adicionais) applyGastrofoodPromotionsToSteps(cache.adicionais, promoMap);
  cache.promoVersion = promoResult?.version || 0;
  cache.promoTimestamp = Date.now();
  cache.promoSource = promoResult?.source || 'none';
  return cache;
}

/**
 * Seeds the immutable base price (`preco_original = price`) for freshly loaded catalog rows
 * (`cardapio_produtos.price` / `GetCardapioCompleto.price` are ALWAYS the base price).
 */
export function seedGastrofoodBasePrices(produtos = []) {
  for (const p of (Array.isArray(produtos) ? produtos : [])) {
    if (!p || typeof p !== 'object') continue;
    p.preco_original = Number(toSafeGastrofoodNumber(p.price, 0).toFixed(2));
    p.preco_promocional = null;
    p.em_promocao = false;
  }
  return produtos;
}

// ---------------------------------------------------------------------------------------------
// Price contestation detection (deterministic pre-turn protection)
// ---------------------------------------------------------------------------------------------

const URL_STRIP_REGEX = /(https?:\/\/[^\s]+|www\.[^\s]+)/gi;
const PROMO_WORDS_REGEX = /\b(promo|promocao|promocoes|promocional|desconto|descontos|oferta|ofertas|mais barato|mais barata|baratinho)\b/;
const SOURCE_WORDS_REGEX = /\b(link|site|cardapio|app|aplicativo|anuncio|instagram|insta|story|stories|ifood|loja|pagina)\b/;
const PRICE_TOKEN_REGEX = /(r\$\s*\d)|(\b\d{1,3}(?:[.,]\d{1,2})?\s*(?:reais|real|conto|contos|pila)\b)|(\b\d{2,3}(?:[.,]\d{2})?\b)/;
const DISPUTE_WORDS_REGEX = /\b(errado|errada|diferente|divergente|cobrou|cobrando|cobraram|nao era|nao e esse|achei que|pensei que|mais caro|mais cara|subiu|aumentou|mudou)\b/;
const PRICE_WORD_REGEX = /\b(preco|precos|valor|valores)\b/;
const PRICE_QUESTION_REGEX = /\b(errado|errada|diferente|divergente|certo|correto|confere|conferir|verifica|verificar|mudou|atualizado|subiu|baixou)\b/;

/**
 * Detects whether a customer message contests/questions a price, cites a promotion/link,
 * or contains a storefront product link (`/produto/<UUID>`, with `-` or `%2D`).
 */
export function detectGastrofoodPriceContestation(text) {
  const raw = String(text || '');
  const productUuids = extractAllGastrofoodProductUuidsFromText(raw);
  const withoutUrls = raw.replace(URL_STRIP_REGEX, ' ');
  const norm = normalizeSearchText(withoutUrls.replace(/r\$/gi, ' r$ ')).replace(/r \$/g, 'r$');
  const normWithCurrency = String(withoutUrls)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  const reasons = [];
  if (productUuids.length > 0) reasons.push('link_produto');
  if (PROMO_WORDS_REGEX.test(norm)) reasons.push('promocao');
  const hasPriceToken = PRICE_TOKEN_REGEX.test(normWithCurrency);
  if (hasPriceToken && SOURCE_WORDS_REGEX.test(norm)) reasons.push('preco_citado_fonte');
  if (hasPriceToken && DISPUTE_WORDS_REGEX.test(norm)) reasons.push('preco_contestado');
  if (PRICE_WORD_REGEX.test(norm) && PRICE_QUESTION_REGEX.test(norm)) reasons.push('questiona_preco');

  return {
    isContest: reasons.length > 0,
    reasons,
    productUuids,
    citedPrice: reasons.length > 0 ? extractCitedPriceFromText(withoutUrls) : null
  };
}

/**
 * Extracts the first price cited by the customer (`R$ 39`, `39,00`, `39 reais`, `Ta 39 no link`).
 */
export function extractCitedPriceFromText(text) {
  const raw = String(text || '').replace(URL_STRIP_REGEX, ' ');
  const explicit = raw.match(/r\$\s*(\d{1,4}(?:[.,]\d{1,2})?)/i);
  const reais = raw.match(/\b(\d{1,4}(?:[.,]\d{1,2})?)\s*(?:reais|real|conto|contos|pila)\b/i);
  const bare = raw.match(/(?:^|[^\d/:.-])(\d{2,3}(?:[.,]\d{2})?)(?![\d/:-])/);
  const candidate = explicit?.[1] || reais?.[1] || bare?.[1] || null;
  if (!candidate) return null;
  const num = toSafeGastrofoodNumber(candidate, NaN);
  return Number.isFinite(num) && num > 0 && num < 5000 ? Number(num.toFixed(2)) : null;
}

// ---------------------------------------------------------------------------------------------
// Live price verification (tool `Verificar_preco_promocao_ao_vivo`)
// ---------------------------------------------------------------------------------------------

export function findCatalogProductByName(produtos = [], nomeProduto = '') {
  const qNorm = normalizeSearchText(nomeProduto);
  if (!qNorm) return null;
  const scored = (Array.isArray(produtos) ? produtos : [])
    .map(p => {
      const pNorm = normalizeSearchText(p?.name || '');
      let s = 0;
      if (!pNorm) return { p, s };
      if (pNorm === qNorm) s = 1000;
      else if (pNorm.startsWith(qNorm) || qNorm.startsWith(pNorm)) s = 700;
      else if (pNorm.includes(qNorm)) s = 550;
      else if (qNorm.includes(pNorm) && pNorm.length >= 4) s = 450;
      else {
        const qTokens = qNorm.split(' ').filter(t => t.length >= 3);
        const hits = qTokens.filter(t => pNorm.includes(t)).length;
        if (qTokens.length > 0 && hits === qTokens.length) s = 400;
      }
      if (s > 0 && p?.ativo === false) s -= 200;
      return { p, s };
    })
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s);
  return scored[0]?.p || null;
}

export function findCatalogProductById(produtos = [], productId = '') {
  const uuid = extractValidGastrofoodUuid(productId);
  const raw = String(productId || '').trim();
  return (Array.isArray(produtos) ? produtos : []).find(p => {
    const pid = String(p?.id || '').trim();
    if (!pid) return false;
    if (uuid && pid.replace(/[{}]/g, '').toUpperCase() === uuid) return true;
    return pid === raw || (p?.codigo && String(p.codigo) === raw);
  }) || null;
}

/**
 * Resolves the product (link -> id -> name), performs the single-product live `BnProduto(<UUID>)` check
 * (bypassing every cache), updates the tenant promo overlay and returns the verification verdict.
 */
export async function verifyGastrofoodLivePrice({
  companySettings = {},
  tenantId = null,
  catalogProducts = [],
  produtoId = '',
  nomeProduto = '',
  urlProduto = '',
  precoCitadoCliente = null,
  fetchImpl = globalThis.fetch,
  logFn = null,
  defaultToken = GASTROFOOD_PUBLIC_DEFAULT_TOKEN
} = {}) {
  const verifiedAt = new Date().toISOString();
  let resolvedUuid = extractGastrofoodProductUuidFromUrlOrText(urlProduto)
    || extractGastrofoodProductUuidFromUrlOrText(produtoId)
    || '';
  let catalogProduct = resolvedUuid ? findCatalogProductById(catalogProducts, resolvedUuid) : null;
  if (!catalogProduct && produtoId) {
    catalogProduct = findCatalogProductById(catalogProducts, produtoId);
    if (catalogProduct && !resolvedUuid) resolvedUuid = extractValidGastrofoodUuid(catalogProduct.id);
  }
  if (!catalogProduct && !resolvedUuid && nomeProduto) {
    catalogProduct = findCatalogProductByName(catalogProducts, nomeProduto);
    if (catalogProduct) resolvedUuid = extractValidGastrofoodUuid(catalogProduct.id);
  }

  const citedRaw = precoCitadoCliente === null || precoCitadoCliente === undefined || precoCitadoCliente === ''
    ? null
    : toSafeGastrofoodNumber(precoCitadoCliente, NaN);
  const precoCitado = Number.isFinite(citedRaw) && citedRaw > 0 ? Number(citedRaw.toFixed(2)) : null;

  if (!resolvedUuid) {
    return {
      verificado: false,
      erro: `Não foi possível identificar o produto "${nomeProduto || produtoId || urlProduto}" no cardápio para verificação ao vivo.`,
      preco_citado_cliente: precoCitado,
      fonte: LIVE_PRICE_SOURCE_LABEL,
      verificado_em: verifiedAt,
      orientacao: 'Peça gentilmente ao cliente o nome exato do produto ou o link do produto e chame Verificar_preco_promocao_ao_vivo novamente. Não confirme nem negue promoção sem verificação ao vivo.'
    };
  }

  const live = await fetchGastrofoodActivePromotions(companySettings, {
    productId: resolvedUuid,
    bypassCache: true,
    tenantId,
    fetchImpl,
    logFn,
    defaultToken
  });

  if (!live.ok || !live.product) {
    const cachedEntry = live.promoMap instanceof Map ? live.promoMap.get(resolvedUuid) : null;
    const fallbackBase = catalogProduct ? toSafeGastrofoodNumber(catalogProduct.preco_original ?? catalogProduct.price, 0) : null;
    return {
      verificado: false,
      produto_id: resolvedUuid,
      nome: catalogProduct?.name || cachedEntry?.name || '',
      produto_nao_encontrado: Boolean(live.notFound),
      preco_original: cachedEntry?.basePrice ?? fallbackBase,
      preco_promocional: cachedEntry?.promoPrice ?? null,
      preco_vigente: cachedEntry?.promoPrice ?? (catalogProduct ? toSafeGastrofoodNumber(catalogProduct.price, 0) : null),
      em_promocao: Boolean(cachedEntry && cachedEntry.promoPrice > 0),
      preco_citado_cliente: precoCitado,
      cliente_tem_razao: null,
      fonte: 'Cache local (GastroFood indisponível no momento)',
      erro: live.error || 'Falha na verificação ao vivo',
      verificado_em: verifiedAt,
      orientacao: 'A verificação ao vivo falhou temporariamente. NÃO afirme que conferiu no sistema. Informe com gentileza que vai confirmar o valor e, se o cliente insistir, use o link oficial do produto como referência ou ofereça confirmar em instantes.'
    };
  }

  const entry = live.product;
  const catalogBase = catalogProduct
    ? toSafeGastrofoodNumber(catalogProduct.preco_original ?? catalogProduct.price, 0)
    : 0;
  const precoOriginal = entry.basePrice > 0 ? entry.basePrice : catalogBase;
  const emPromocao = entry.promoPrice > 0;
  const precoVigente = emPromocao ? entry.promoPrice : precoOriginal;
  const nome = entry.name || catalogProduct?.name || '';

  let clienteTemRazao;
  if (precoCitado !== null) {
    clienteTemRazao = Math.abs(precoCitado - precoVigente) < 0.01;
  } else {
    clienteTemRazao = emPromocao;
  }

  const resumo = emPromocao
    ? `PROMOÇÃO ATIVA confirmada ao vivo no GastroFood: ${nome} de ${formatBrlPrice(precoOriginal)} por ${formatBrlPrice(precoVigente)}.`
    : `Sem promoção ativa no GastroFood agora: ${nome} custa ${formatBrlPrice(precoVigente)} (preço oficial vigente).`;

  const orientacao = clienteTemRazao
    ? `O cliente TEM RAZÃO. Reconheça com naturalidade (ex.: "Você tem razão! O ${nome} está em promoção: de ${formatBrlPrice(precoOriginal)} por ${formatBrlPrice(precoVigente)} 🎉"), use ${formatBrlPrice(precoVigente)} por unidade no resumo/pedido e siga o atendimento normalmente, SEM pausar e SEM escalar humano.`
    : emPromocao
      ? `O preço vigente confirmado ao vivo é ${formatBrlPrice(precoVigente)} (promoção ativa: de ${formatBrlPrice(precoOriginal)} por ${formatBrlPrice(precoVigente)}). Informe esse valor com gentileza e siga o pedido.`
      : `A verificação ao vivo NÃO encontrou promoção ativa. Explique com gentileza que o preço oficial vigente é ${formatBrlPrice(precoVigente)}, envie o link do produto e NUNCA invente descontos.`;

  return {
    verificado: true,
    produto_id: entry.productId,
    nome,
    produto_no_cardapio: Boolean(catalogProduct),
    preco_original: precoOriginal,
    preco_promocional: emPromocao ? entry.promoPrice : null,
    preco_vigente: precoVigente,
    em_promocao: emPromocao,
    preco_citado_cliente: precoCitado,
    cliente_tem_razao: clienteTemRazao,
    resumo_preco: resumo,
    fonte: LIVE_PRICE_SOURCE_LABEL,
    verificado_em: verifiedAt,
    orientacao
  };
}

/**
 * Builds the concise `[VERIFICAÇÃO AUTOMÁTICA DE PROMOÇÕES AO VIVO GASTROFOOD]` turn-context note.
 */
export function buildGastrofoodLivePromoVerificationNote({
  batchResult = null,
  productChecks = [],
  citedPrice = null,
  catalogProducts = [],
  verifiedAt = new Date().toISOString(),
  maxListed = 15
} = {}) {
  const lines = ['', '', '### [VERIFICAÇÃO AUTOMÁTICA DE PROMOÇÕES AO VIVO GASTROFOOD] ###'];
  lines.push(`- Verificado agora (${verifiedAt}) direto no GastroFood (BnProduto ao vivo) porque o cliente questionou preço/promoção ou enviou link de produto. O cache de preços JÁ foi atualizado.`);
  if (citedPrice !== null && citedPrice !== undefined) {
    lines.push(`- Preço citado pelo cliente: ${formatBrlPrice(citedPrice)}.`);
  }

  for (const check of (Array.isArray(productChecks) ? productChecks : [])) {
    if (!check) continue;
    if (check.ok && check.product) {
      const e = check.product;
      lines.push(e.promoPrice > 0
        ? `- Produto do link: ${e.name} — PROMOÇÃO ATIVA: de ${formatBrlPrice(e.basePrice)} por ${formatBrlPrice(e.promoPrice)}.`
        : `- Produto do link: ${e.name} — SEM promoção ativa; preço oficial ${formatBrlPrice(e.basePrice)}.`);
    } else if (check.notFound) {
      lines.push(`- Produto do link (${check.productId || 'UUID'}) não foi encontrado no GastroFood.`);
    } else {
      lines.push(`- Não foi possível verificar ao vivo o produto do link (${check.error || 'falha temporária'}).`);
    }
  }

  const nameById = new Map();
  for (const p of (Array.isArray(catalogProducts) ? catalogProducts : [])) {
    const id = extractValidGastrofoodUuid(p?.id);
    if (id) nameById.set(id, p.name);
  }

  if (batchResult?.ok) {
    const promos = [...(batchResult.promoMap instanceof Map ? batchResult.promoMap.values() : [])];
    if (promos.length === 0) {
      lines.push('- Promoções ativas da loja agora: NENHUMA.');
    } else {
      lines.push(`- Promoções ativas da loja agora (${promos.length}):`);
      for (const e of promos.slice(0, maxListed)) {
        lines.push(`  • ${nameById.get(e.productId) || e.name}: de ${formatBrlPrice(e.basePrice)} por ${formatBrlPrice(e.promoPrice)}`);
      }
    }
  } else if (batchResult) {
    lines.push(`- A consulta em lote de promoções falhou agora (${batchResult.error || 'indisponível'}); use Verificar_preco_promocao_ao_vivo antes de confirmar ou negar promoção.`);
  }

  lines.push('- REGRA: se o cliente estiver certo (promoção ativa confirmada acima), reconheça com naturalidade e siga o pedido com o preço promocional, sem pausar nem escalar humano. Se NÃO houver promoção, informe com gentileza o preço oficial e o link, sem inventar descontos. Se o produto não estiver claro, chame Verificar_preco_promocao_ao_vivo.');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// Optional persistence (Supabase `cardapio_produtos.preco_original / preco_promocional / promo_sync_at`)
// ---------------------------------------------------------------------------------------------

export function isMissingColumnError(error) {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || error.details || '');
  return code === '42703' || code === 'PGRST204' || /column .* does not exist|could not find the .* column/i.test(msg);
}

export function arePromoColumnsAvailable() {
  return !promoColumnsUnavailable;
}

export function markPromoColumnsUnavailable() {
  promoColumnsUnavailable = true;
}

/**
 * Persists the promotion snapshot (only when it changed) keeping `cardapio_produtos.price` as the BASE price.
 * Silently disables itself if the optional columns do not exist yet.
 */
export async function persistGastrofoodPromotionSnapshot({ supabase, tenantId, promoMap, catalogProducts = [] } = {}) {
  if (promoColumnsUnavailable || !supabase || !tenantId || !(promoMap instanceof Map)) {
    return { persisted: false, reason: promoColumnsUnavailable ? 'columns_missing' : 'invalid_args' };
  }
  const signature = promoMapSignature(promoMap);
  if (lastPersistedSignatureByTenant.get(String(tenantId)) === signature) {
    return { persisted: false, reason: 'unchanged' };
  }

  const idByKey = new Map();
  const baseByKey = new Map();
  for (const p of (Array.isArray(catalogProducts) ? catalogProducts : [])) {
    const key = extractValidGastrofoodUuid(p?.id);
    if (!key) continue;
    idByKey.set(key, String(p.id));
    baseByKey.set(key, toSafeGastrofoodNumber(p.preco_original ?? p.price, 0));
  }
  const hasCatalog = idByKey.size > 0;
  const nowIso = new Date().toISOString();
  const activeIds = [];

  try {
    for (const [key, entry] of promoMap.entries()) {
      if (hasCatalog && !idByKey.has(key)) continue;
      const actualId = idByKey.get(key) || key;
      activeIds.push(actualId);
      const { error } = await supabase
        .from('cardapio_produtos')
        .update({
          preco_original: baseByKey.has(key) ? baseByKey.get(key) : entry.basePrice,
          preco_promocional: entry.promoPrice,
          promo_sync_at: nowIso
        })
        .eq('tenant_id', tenantId)
        .eq('id', actualId);
      if (error) {
        if (isMissingColumnError(error)) {
          promoColumnsUnavailable = true;
          return { persisted: false, reason: 'columns_missing' };
        }
        console.warn(`[GastrofoodPromotions] Aviso ao persistir promoção ${actualId}:`, error.message);
      }
    }

    let clearQuery = supabase
      .from('cardapio_produtos')
      .update({ preco_promocional: null, promo_sync_at: nowIso })
      .eq('tenant_id', tenantId)
      .not('preco_promocional', 'is', null);
    if (activeIds.length > 0) {
      clearQuery = clearQuery.not('id', 'in', `(${activeIds.map(id => `"${id}"`).join(',')})`);
    }
    const { error: clearErr } = await clearQuery;
    if (clearErr) {
      if (isMissingColumnError(clearErr)) {
        promoColumnsUnavailable = true;
        return { persisted: false, reason: 'columns_missing' };
      }
      console.warn('[GastrofoodPromotions] Aviso ao limpar promoções encerradas:', clearErr.message);
    }
    lastPersistedSignatureByTenant.set(String(tenantId), signature);
    return { persisted: true, active: activeIds.length };
  } catch (err) {
    console.warn('[GastrofoodPromotions] Falha não-crítica ao persistir snapshot de promoções:', err?.message);
    return { persisted: false, reason: err?.message };
  }
}

/**
 * Test-only helper to reset module-level state between tests.
 */
export function __resetGastrofoodPromotionsStateForTests() {
  inflightBatchFetches.clear();
  lastFailureAtByKey.clear();
  lastPersistedSignatureByTenant.clear();
  promoColumnsUnavailable = false;
  gastrofoodCache.clearPromotions();
}
