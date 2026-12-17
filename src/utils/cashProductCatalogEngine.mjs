/**
 * Motor puro deterministico de Catalogo Unificado de Produtos (PDV + Estoque + NF-e),
 * conversao de unidades (inteiras/fracionadas), matching rigoroso por volume/peso
 * e aprendizado permanente de regras por fornecedor.
 */

const UNIT_ALIASES = new Map([
  ['UN', 'UN'],
  ['UNID', 'UN'],
  ['UNIDADE', 'UN'],
  ['UNIDADES', 'UN'],
  ['UND', 'UN'],
  ['PC', 'UN'],
  ['PÇ', 'UN'],
  ['PECA', 'UN'],
  ['PECAS', 'UN'],
  ['DOSE', 'UN'],
  ['TACA', 'UN'],
  ['CX', 'CX'],
  ['CXA', 'CX'],
  ['CAIXA', 'CX'],
  ['CAIXAS', 'CX'],
  ['DZ', 'DZ'],
  ['DUZIA', 'DZ'],
  ['DUZIAS', 'DZ'],
  ['PCT', 'PCT'],
  ['PT', 'PCT'],
  ['PACOTE', 'PCT'],
  ['PACOTES', 'PCT'],
  ['PACK', 'PCT'],
  ['SH', 'PCT'],
  ['LAT', 'LAT'],
  ['LATA', 'LAT'],
  ['LATAS', 'LAT'],
  ['GAR', 'GAR'],
  ['GFA', 'GAR'],
  ['GF', 'GAR'],
  ['GARRAFA', 'GAR'],
  ['GARRAFAS', 'GAR'],
  ['FD', 'FD'],
  ['FARDO', 'FD'],
  ['FARDOS', 'FD'],
  ['KG', 'KG'],
  ['KILO', 'KG'],
  ['KILOS', 'KG'],
  ['QUILO', 'KG'],
  ['QUILOS', 'KG'],
  ['QUILOGRAMA', 'KG'],
  ['QUILOGRAMAS', 'KG'],
  ['G', 'GR'],
  ['GR', 'GR'],
  ['GRAMA', 'GR'],
  ['GRAMAS', 'GR'],
  ['L', 'LT'],
  ['LT', 'LT'],
  ['LITRO', 'LT'],
  ['LITROS', 'LT'],
  ['ML', 'ML'],
  ['MILILITRO', 'ML'],
  ['MILILITROS', 'ML']
]);

const FRACTIONAL_UNITS = new Set(['KG', 'GR', 'LT', 'ML']);

const VARIANT_GROUPS = Object.freeze({
  sugarFree: ['DIET', 'ZERO', 'SEM ACUCAR'],
  light: ['LIGHT'],
  gas: ['COM GAS', 'SEM GAS'],
  flavorOrStyle: [
    'BRANCO',
    'PRETO',
    'MORANGO',
    'LIMAO',
    'LARANJA',
    'UVA',
    'MARACUJA',
    'ABACAXI',
    'PESSEGO',
    'MELANCIA',
    'TANGERINA',
    'GUARANA',
    'COLA',
    'TONICA',
    'CITRUS',
    'TRADICIONAL',
    'AO LEITE',
    'MEIO AMARGO',
    'CHOCOLATE'
  ]
});

const NOISE_MATCH_TOKENS = new Set([
  'DE',
  'DA',
  'DO',
  'DAS',
  'DOS',
  'EM',
  'COM',
  'SEM',
  'PARA',
  'P',
  'C',
  'N',
  'E',
  'A',
  'O',
  'SH',
  'NPAL',
  'FOOD',
  'RESF',
  'RESFRIADO',
  'RESFRIADA',
  'CONG',
  'CONGELADO',
  'CONGELADA',
  'CAIXA',
  'CX',
  'PCT',
  'PACOTE',
  'UN',
  'UNID',
  'UNIDADE',
  'GARRAFA',
  'GF',
  'VD',
  'VIDRO',
  'LATA',
  'PET',
  'TIPO',
  'BR',
  'CHP',
  'PRECO',
  'UNITARIO',
  'FINAL',
  'TP',
  'PACK',
  'SIX'
]);

function stripAccentsUpper(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .trim();
}

function sanitizeDigits(raw) {
  return String(raw || '').replace(/\D/g, '');
}

function roundQty(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(6));
}

function stemTokenPt(token) {
  if (!token || token.length <= 4) return token;
  if (token === 'FATIADO' || token === 'FATIADA' || token === 'FATIAS') return 'FATI';
  if (token === 'TEMPERADO' || token === 'TEMPERADA') return 'TEMPER';
  if (token.endsWith('OES')) return token.slice(0, -3) + 'AO';
  if (token.endsWith('AIS')) return token.slice(0, -3) + 'AL';
  if (token.endsWith('S') && !token.endsWith('SS') && !/^\d/.test(token)) {
    return token.slice(0, -1);
  }
  return token;
}

/**
 * Normaliza codigos de unidade para o padrao do catalogo (inteiras e fracionadas).
 */
export function normalizeCatalogUnit(rawUnit) {
  const clean = stripAccentsUpper(rawUnit).replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'UN';
  if (UNIT_ALIASES.has(clean)) return UNIT_ALIASES.get(clean);
  // Ex.: "5KG", "1KG", "500G" como unidade de planilha significa pacote fechado
  if (/^\d+(?:KG|GR|G|LT|L|ML|UN)$/.test(clean)) return 'PCT';
  return clean;
}

/**
 * Retorna true para unidades fracionadas (KG, GR, LT, ML).
 */
export function isFractionalUnit(unit) {
  return FRACTIONAL_UNITS.has(normalizeCatalogUnit(unit));
}

/**
 * Normaliza nomes de produtos para indexacao, busca e matching preservando specs de volume/peso.
 */
export function normalizeProductNameForMatch(text) {
  let s = stripAccentsUpper(text);
  if (!s) return '';
  // Normaliza decimais com virgula para ponto (1,05KG -> 1.05KG)
  s = s.replace(/(\d),(\d)/g, '$1.$2');
  // Normaliza "330M L", "350 ML", "2 LITROS", "1 L", "500 G", "5 KG"
  s = s.replace(/(\d+(?:\.\d+)?)\s*M\s+L\b/g, '$1ML');
  s = s.replace(/(\d+(?:\.\d+)?)\s*ML\b/g, '$1ML');
  s = s.replace(/(\d+(?:\.\d+)?)\s*LITROS?\b/g, '$1L');
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:LT|L)\b/g, '$1L');
  s = s.replace(/(\d+(?:\.\d+)?)\s*KG\b/g, '$1KG');
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:GR|G)\b/g, '$1G');
  // Normaliza "C/12", "C_24", "C/ 12" -> "C12"
  s = s.replace(/\bC\s*[/_-]\s*(\d+)\b/g, 'C$1');
  // Remove sufixo numerico de preco solto no xProd da Ambev (ex: "BARRIL KEG 50L 13,1000" -> "13.1000")
  s = s.replace(/\s+\d+\.\d{4}$/, '');
  // Preserva ponto apenas entre digitos; transforma outros separadores em espacos
  s = s.replace(/[^\w.\s]/g, ' ');
  s = s.replace(/(?<!\d)\.(?!\d)/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

/**
 * Extrai especificacoes de volume (ml), peso (g), embalagem (C/12) e modificadores de variante.
 */
function extractProductSpecs(rawText) {
  const norm = normalizeProductNameForMatch(rawText);
  const volumesMl = [];
  const weightsG = [];
  let packCount = null;

  for (const m of norm.matchAll(/\b(\d+(?:\.\d+)?)(ML|L)\b/g)) {
    const val = Number.parseFloat(m[1]);
    if (Number.isFinite(val) && val > 0) {
      volumesMl.push(Math.round(val * (m[2] === 'L' ? 1000 : 1)));
    }
  }
  for (const m of norm.matchAll(/\b(\d+(?:\.\d+)?)(KG|G)\b/g)) {
    const val = Number.parseFloat(m[1]);
    if (Number.isFinite(val) && val > 0) {
      weightsG.push(Math.round(val * (m[2] === 'KG' ? 1000 : 1)));
    }
  }

  const packMatch =
    norm.match(/\bC(\d{1,4})\b/) ||
    norm.match(/\b(\d{1,3})\s*X\s*\d+(?:\.\d+)?(?:G|KG|ML|L)?\b/);
  if (packMatch) {
    const parsedPack = Number(packMatch[1]);
    if (Number.isFinite(parsedPack) && parsedPack > 1) packCount = parsedPack;
  } else if (/\bSIX\s+PACK\b/.test(norm)) {
    packCount = 6;
  } else if (/\bLONG\s+NECK\b|\bLN\b/.test(norm)) {
    // Mantem sem packCount fixo se nao informado
  }

  const flags = {
    isDiet: /\bDIET\b/.test(norm),
    isZero: /\bZERO\b|\bSEM\s+ACUCAR\b/.test(norm),
    hasComGas: /\bCOM\s+GAS\b|\bC\/\s*GAS\b/.test(stripAccentsUpper(rawText)),
    hasSemGas: /\bSEM\s+GAS\b/.test(norm),
    isLight: /\bLIGHT\b/.test(norm)
  };

  const rawTokens = norm
    .split(' ')
    .map((t) => t.trim())
    .filter(Boolean);

  const tokens = rawTokens
    .filter((t) => !NOISE_MATCH_TOKENS.has(t))
    .filter((t) => !/^C\d+$/.test(t))
    .map((t) => (t === 'LN' ? 'LONG' : t))
    .map(stemTokenPt);

  return {
    norm,
    volumesMl,
    weightsG,
    packCount,
    flags,
    tokens: Array.from(new Set(tokens))
  };
}

function areSpecsCompatible(specsA, specsB) {
  // 1. Conflito de volume explicito (ex.: 350ML vs 2000ML)
  if (specsA.volumesMl.length > 0 && specsB.volumesMl.length > 0) {
    const hasVolumeMatch = specsA.volumesMl.some((va) =>
      specsB.volumesMl.some((vb) => Math.abs(va - vb) <= Math.max(va, vb) * 0.05)
    );
    if (!hasVolumeMatch) {
      return {
        compatible: false,
        reason: `Conflito de volume (${specsA.volumesMl[0]}ml vs ${specsB.volumesMl[0]}ml)`
      };
    }
  }

  // 2. Conflito de peso explicito (ex.: 500G vs 5000G), permitindo comparacao se um lado nao tem peso no nome
  if (specsA.weightsG.length > 0 && specsB.weightsG.length > 0) {
    const hasWeightMatch = specsA.weightsG.some((wa) =>
      specsB.weightsG.some((wb) => Math.abs(wa - wb) <= Math.max(wa, wb) * 0.05)
    );
    if (!hasWeightMatch) {
      return {
        compatible: false,
        reason: `Conflito de peso (${specsA.weightsG[0]}g vs ${specsB.weightsG[0]}g)`
      };
    }
  }

  // 3. Conflito de variante (DIET / ZERO / LIGHT / COM GAS)
  const sugarA = specsA.flags.isDiet || specsA.flags.isZero;
  const sugarB = specsB.flags.isDiet || specsB.flags.isZero;
  if (sugarA !== sugarB) {
    return { compatible: false, reason: 'Variante Diet/Zero diverge da versao tradicional' };
  }
  if (specsA.flags.isDiet !== specsB.flags.isDiet) {
    return { compatible: false, reason: 'Variante DIET vs ZERO requer confirmacao manual' };
  }
  if (specsA.flags.isLight !== specsB.flags.isLight) {
    return { compatible: false, reason: 'Variante Light diverge da versao tradicional' };
  }
  if (specsA.flags.hasComGas !== specsB.flags.hasComGas || specsA.flags.hasSemGas !== specsB.flags.hasSemGas) {
    return { compatible: false, reason: 'Variante Com Gas vs Sem Gas diverge' };
  }

  return { compatible: true, reason: '' };
}

function readProductField(prod, camelKey, snakeKey, fallback) {
  if (!prod || typeof prod !== 'object') return fallback;
  if (prod[camelKey] !== undefined && prod[camelKey] !== null) return prod[camelKey];
  if (prod[snakeKey] !== undefined && prod[snakeKey] !== null) return prod[snakeKey];
  return fallback;
}

function normalizeCatalogProductRecord(raw) {
  const name = String(readProductField(raw, 'name', 'name', '')).trim();
  const baseUnit = normalizeCatalogUnit(readProductField(raw, 'baseUnit', 'base_unit', 'UN'));
  const pdvCodesRaw = readProductField(raw, 'pdvCodes', 'pdv_codes', []);
  const eanCodesRaw = readProductField(raw, 'eanCodes', 'ean_codes', []);
  const pdvCodes = Array.isArray(pdvCodesRaw)
    ? Array.from(new Set(pdvCodesRaw.map((c) => String(c || '').trim()).filter((c) => c && c !== '000000')))
    : [];
  const eanCodes = Array.isArray(eanCodesRaw)
    ? Array.from(new Set(eanCodesRaw.map((c) => String(c || '').trim()).filter((c) => c && !/^sem\s*gtin$/i.test(c))))
    : [];

  return {
    id: raw?.id || null,
    tenantId: readProductField(raw, 'tenantId', 'tenant_id', null),
    pdvCodes,
    eanCodes,
    name,
    normalizedName: String(readProductField(raw, 'normalizedName', 'normalized_name', '') || normalizeProductNameForMatch(name)),
    itemType: String(readProductField(raw, 'itemType', 'item_type', 'PRODUTO') || 'PRODUTO').toUpperCase(),
    category: String(readProductField(raw, 'category', 'category', '') || '').trim(),
    baseUnit,
    allowFractional: Boolean(readProductField(raw, 'allowFractional', 'allow_fractional', isFractionalUnit(baseUnit))),
    defaultSupplierCnpj: sanitizeDigits(readProductField(raw, 'defaultSupplierCnpj', 'default_supplier_cnpj', '')),
    defaultSupplierName: String(readProductField(raw, 'defaultSupplierName', 'default_supplier_name', '') || '').trim(),
    minStockQty: Number(readProductField(raw, 'minStockQty', 'min_stock_qty', 0)) || 0,
    maxStockQty: Number(readProductField(raw, 'maxStockQty', 'max_stock_qty', 0)) || 0,
    currentStockQty: Number(readProductField(raw, 'currentStockQty', 'current_stock_qty', 0)) || 0,
    lastCostCents: Math.round(Number(readProductField(raw, 'lastCostCents', 'last_cost_cents', 0)) || 0),
    avgCostCents: Math.round(Number(readProductField(raw, 'avgCostCents', 'avg_cost_cents', 0)) || 0),
    salePriceCents: Math.round(Number(readProductField(raw, 'salePriceCents', 'sale_price_cents', 0)) || 0),
    metadata: readProductField(raw, 'metadata', 'metadata', {}) || {}
  };
}

function makeSlugId(normName, idx) {
  const slug = normName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `cat-${slug || 'item'}-${idx}`;
}

/**
 * Semeia ou atualiza o catalogo de produtos a partir dos itens vendidos no PDV (ou planilhas de estoque).
 */
export function seedCatalogFromPdvItems(soldItems = [], existingCatalog = [], options = {}) {
  const catalog = (Array.isArray(existingCatalog) ? existingCatalog : []).map(normalizeCatalogProductRecord);
  const byCode = new Map();
  const byNormName = new Map();

  const indexProduct = (prod, index) => {
    for (const code of prod.pdvCodes) {
      if (code && !byCode.has(code)) byCode.set(code, index);
    }
    if (prod.normalizedName && !byNormName.has(prod.normalizedName)) {
      byNormName.set(prod.normalizedName, index);
    }
  };

  catalog.forEach((p, idx) => indexProduct(p, idx));

  let createdCount = 0;
  let updatedCount = 0;
  const touchedUpdatedIds = new Set();

  for (const rawItem of Array.isArray(soldItems) ? soldItems : []) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    if (rawItem.isAggregateRow) continue;

    const code = String(rawItem.code ?? rawItem.pdvCode ?? rawItem.codigo ?? '').trim();
    const cleanCode = code && code !== '000000' ? code : '';
    const rawName = String(rawItem.product ?? rawItem.name ?? rawItem.description ?? '').trim();
    if (!rawName) continue;

    const normalizedName = normalizeProductNameForMatch(rawName);
    if (!normalizedName) continue;

    const baseUnit = normalizeCatalogUnit(rawItem.unit ?? rawItem.baseUnit ?? rawItem.base_unit ?? 'UN');
    const category = String(rawItem.group ?? rawItem.category ?? rawItem.subGroup ?? '').trim();
    const itemType = String(rawItem.itemType ?? options.itemType ?? 'PRODUTO').toUpperCase();
    const qty = Number(rawItem.qty ?? 0) || 0;
    const totalCents = Math.round(Number(rawItem.totalCents ?? 0) || 0);
    const rawUnitCents = Math.round(Number(rawItem.unitCents ?? rawItem.salePriceCents ?? 0) || 0);
    const inferredSaleCents =
      rawUnitCents > 0
        ? rawUnitCents
        : (qty > 0 && totalCents > 0 ? Math.round(totalCents / qty) : 0);

    const lastCostCents = Math.round(Number(rawItem.lastCostCents ?? rawItem.unitPriceCents ?? 0) || 0);
    const supplierName = String(rawItem.supplierName ?? '').trim();
    const minStockQty = Number(rawItem.minStockQty ?? 0) || 0;
    const maxStockQty = Number(rawItem.maxStockQty ?? 0) || 0;
    const hasCurrentStock = rawItem.currentStockQty !== undefined && rawItem.currentStockQty !== null;
    const currentStockQty = hasCurrentStock ? Number(rawItem.currentStockQty) || 0 : undefined;

    let matchIdx = cleanCode && byCode.has(cleanCode) ? byCode.get(cleanCode) : undefined;
    if (matchIdx === undefined && byNormName.has(normalizedName)) {
      matchIdx = byNormName.get(normalizedName);
    }

    if (matchIdx === undefined) {
      const nextProd = normalizeCatalogProductRecord({
        id: rawItem.id || makeSlugId(normalizedName, catalog.length + 1),
        tenantId: options.tenantId || null,
        pdvCodes: cleanCode ? [cleanCode] : [],
        eanCodes: Array.isArray(rawItem.eanCodes) ? rawItem.eanCodes : [],
        name: rawName,
        normalizedName,
        itemType,
        category,
        baseUnit,
        allowFractional: isFractionalUnit(baseUnit),
        defaultSupplierCnpj: sanitizeDigits(rawItem.supplierCnpj || ''),
        defaultSupplierName: supplierName,
        minStockQty,
        maxStockQty,
        currentStockQty: currentStockQty ?? 0,
        lastCostCents,
        avgCostCents: lastCostCents,
        salePriceCents: inferredSaleCents,
        metadata: {
          seededFrom: rawItem.source || 'pdv',
          pdvSoldQty: qty > 0 ? qty : 0
        }
      });
      const newIndex = catalog.length;
      catalog.push(nextProd);
      indexProduct(nextProd, newIndex);
      createdCount += 1;
    } else {
      const existing = catalog[matchIdx];
      let changed = false;

      if (cleanCode && !existing.pdvCodes.includes(cleanCode)) {
        existing.pdvCodes.push(cleanCode);
        byCode.set(cleanCode, matchIdx);
        changed = true;
      }
      if (!existing.category && category) {
        existing.category = category;
        changed = true;
      }
      if (inferredSaleCents > 0 && existing.salePriceCents !== inferredSaleCents) {
        existing.salePriceCents = inferredSaleCents;
        changed = true;
      }
      if (lastCostCents > 0 && existing.lastCostCents === 0) {
        existing.lastCostCents = lastCostCents;
        if (existing.avgCostCents === 0) existing.avgCostCents = lastCostCents;
        changed = true;
      }
      if (supplierName && !existing.defaultSupplierName) {
        existing.defaultSupplierName = supplierName;
        changed = true;
      }
      if (minStockQty > 0 && existing.minStockQty === 0) {
        existing.minStockQty = minStockQty;
        changed = true;
      }
      if (maxStockQty > 0 && existing.maxStockQty === 0) {
        existing.maxStockQty = maxStockQty;
        changed = true;
      }
      if (hasCurrentStock && currentStockQty !== existing.currentStockQty) {
        existing.currentStockQty = currentStockQty;
        changed = true;
      }
      if (qty > 0) {
        existing.metadata = {
          ...(existing.metadata || {}),
          pdvSoldQty: Number(((existing.metadata?.pdvSoldQty || 0) + qty).toFixed(4))
        };
      }

      const trackKey = existing.id || existing.normalizedName;
      if (changed && !touchedUpdatedIds.has(trackKey)) {
        touchedUpdatedIds.add(trackKey);
        updatedCount += 1;
      }
    }
  }

  return {
    catalog,
    createdCount,
    updatedCount
  };
}

function resolveConversionFactorForTarget(nfeItem, targetUnit, specsNfe) {
  const uCom = normalizeCatalogUnit(nfeItem?.uCom || nfeItem?.commercialUnit || 'UN');
  const uTrib = normalizeCatalogUnit(nfeItem?.uTrib || nfeItem?.tribUnit || uCom);
  const xmlFactor = Number(nfeItem?.conversionFactor || 0) > 0 ? Number(nfeItem.conversionFactor) : 1;
  const target = normalizeCatalogUnit(targetUnit || uTrib || uCom);

  if (target === uCom) {
    return { factor: 1, hint: `1 ${uCom} = 1 ${target}` };
  }
  if (target === uTrib) {
    return {
      factor: roundQty(xmlFactor),
      hint: `1 ${uCom} = ${roundQty(xmlFactor)} ${target} (XML uTrib)`
    };
  }
  if (target === 'GR' && uTrib === 'KG') {
    const f = roundQty(xmlFactor * 1000);
    return { factor: f, hint: `1 ${uCom} = ${f} GR (via XML KG)` };
  }
  if (target === 'KG' && uTrib === 'GR') {
    const f = roundQty(xmlFactor / 1000);
    return { factor: f, hint: `1 ${uCom} = ${f} KG (via XML GR)` };
  }
  if (target === 'ML' && uTrib === 'LT') {
    const f = roundQty(xmlFactor * 1000);
    return { factor: f, hint: `1 ${uCom} = ${f} ML (via XML LT)` };
  }
  if (target === 'LT' && uTrib === 'ML') {
    const f = roundQty(xmlFactor / 1000);
    return { factor: f, hint: `1 ${uCom} = ${f} LT (via XML ML)` };
  }
  // Fallback: embalagem na descricao (ex.: C/12, C/24, 5KG) quando uCom == uTrib == CX
  if (target === 'UN' && specsNfe?.packCount && ['CX', 'PCT', 'FD', 'DZ'].includes(uCom)) {
    return {
      factor: specsNfe.packCount,
      hint: `1 ${uCom} = ${specsNfe.packCount} UN (embalagem na descricao)`
    };
  }
  if (target === 'UN' && uCom === 'DZ') {
    return { factor: 12, hint: '1 DZ = 12 UN' };
  }
  if (target === 'KG' && specsNfe?.weightsG?.length > 0 && ['CX', 'PCT', 'FD'].includes(uCom)) {
    const kg = roundQty((specsNfe.weightsG[0] * (specsNfe.packCount || 1)) / 1000);
    if (kg > 0) {
      return { factor: kg, hint: `1 ${uCom} = ${kg} KG (peso na descricao)` };
    }
  }

  return {
    factor: roundQty(xmlFactor),
    hint: `1 ${uCom} = ${roundQty(xmlFactor)} ${target}`
  };
}

function buildMappingHint(nfeItem) {
  const uCom = String(nfeItem?.uCom || 'UN').trim();
  const uTrib = String(nfeItem?.uTrib || uCom).trim();
  const factor = Number(nfeItem?.conversionFactor || 1);
  if (normalizeCatalogUnit(uCom) !== normalizeCatalogUnit(uTrib) && factor !== 1) {
    return `1 ${uCom} = ${roundQty(factor)} ${uTrib} (conforme XML)`;
  }
  const specs = extractProductSpecs(nfeItem?.xProd || '');
  if (specs.packCount) {
    return `Embalagem c/ ${specs.packCount} un (${uCom})`;
  }
  if (specs.weightsG.length > 0) {
    const kg = specs.weightsG[0] >= 1000 ? `${specs.weightsG[0] / 1000} KG` : `${specs.weightsG[0]}G`;
    return `${uCom} • ${kg}`;
  }
  if (specs.volumesMl.length > 0) {
    const vol = specs.volumesMl[0] >= 1000 ? `${specs.volumesMl[0] / 1000}L` : `${specs.volumesMl[0]}ML`;
    return `${uCom} • ${vol}`;
  }
  return `Unidade direta (${uCom})`;
}

const SUPPLIER_GENERIC_TOKENS = new Set([
  'LTDA',
  'SA',
  'EIRELI',
  'ME',
  'EPP',
  'COOP',
  'COOPERATIVA',
  'CENTRAL',
  'ALIMENTOS',
  'COMERCIO',
  'DISTRIBUIDORA',
  'INDUSTRIA',
  'BRASILEIRA',
  'BEBIDAS',
  'COMPANHIA',
  'CIA',
  'CDD',
  'EMBU',
  'BARUERI',
  'SP',
  'DE',
  'DA',
  'DO',
  'E'
]);

function extractSupplierBrandTokens(nfeDoc) {
  const raw = `${nfeDoc?.supplier?.name || ''} ${nfeDoc?.supplier?.tradeName || ''}`;
  const norm = normalizeProductNameForMatch(raw);
  return new Set(
    norm
      .split(' ')
      .map((t) => stemTokenPt(t.trim()))
      .filter((t) => t.length >= 3 && !SUPPLIER_GENERIC_TOKENS.has(t))
  );
}

function scoreCatalogCandidate(nfeItem, nfeSpecs, catalogProd, supplierTokens = new Set()) {
  const catSpecs = extractProductSpecs(catalogProd.name || catalogProd.normalizedName);
  const compat = areSpecsCompatible(nfeSpecs, catSpecs);

  const setB = new Set(catSpecs.tokens);
  const filteredATokens = nfeSpecs.tokens.filter((t) => setB.has(t) || !supplierTokens.has(t));
  const setA = new Set(filteredATokens.length > 0 ? filteredATokens : nfeSpecs.tokens);
  if (setA.size === 0 || setB.size === 0) {
    return { score: 0, compatible: false, reason: 'Sem tokens comparaveis' };
  }

  if (nfeSpecs.norm && catSpecs.norm && nfeSpecs.norm === catSpecs.norm) {
    return {
      score: compat.compatible ? 0.98 : 0.45,
      compatible: compat.compatible,
      reason: compat.compatible ? 'Nome normalizado identico' : compat.reason
    };
  }

  let intersection = 0;
  for (const t of setA) {
    if (setB.has(t)) intersection += 1;
  }
  if (intersection === 0) {
    return { score: 0, compatible: false, reason: '' };
  }

  const union = new Set([...setA, ...setB]).size;
  const jaccard = intersection / union;
  const covA = intersection / setA.size;
  const covB = intersection / setB.size;
  const dice = (2 * intersection) / (setA.size + setB.size);

  // Penaliza palavras extras do catalogo nao presentes na NF-e; penalidade maior quando ha conflito bilateral (ex: Antarctica vs Kuat)
  const unmatchedCatalogTokens = [...setB].filter((t) => !setA.has(t));
  const unmatchedNfeTokens = [...setA].filter((t) => !setB.has(t));
  const perTokenPenalty = unmatchedNfeTokens.length > 0 ? 0.14 : 0.05;
  const unmatchedPenalty = Math.min(0.35, unmatchedCatalogTokens.length * perTokenPenalty);

  let rawScore = dice * 0.45 + Math.max(covA, covB) * 0.35 + jaccard * 0.2 - unmatchedPenalty;

  // Bonus quando volume ou peso explicitos coincidem exatamente
  const sameVol =
    nfeSpecs.volumesMl.length > 0 &&
    catSpecs.volumesMl.length > 0 &&
    nfeSpecs.volumesMl[0] === catSpecs.volumesMl[0];
  const sameWeight =
    nfeSpecs.weightsG.length > 0 &&
    catSpecs.weightsG.length > 0 &&
    nfeSpecs.weightsG[0] === catSpecs.weightsG[0];
  if (sameVol || sameWeight) rawScore += 0.08;

  if (!compat.compatible) {
    // Mantem como sugestao fraca para revisao humana, mas bloqueia auto-match
    rawScore = Math.min(0.45, rawScore * 0.45);
  }

  const clamped = Number(Math.max(0, Math.min(0.97, rawScore)).toFixed(4));
  const reasonParts = [];
  if (!compat.compatible) {
    reasonParts.push(compat.reason);
  } else {
    reasonParts.push(`${intersection} termos em comum`);
    if (sameVol) reasonParts.push(`${nfeSpecs.volumesMl[0]}ml identico`);
    if (sameWeight) reasonParts.push(`${nfeSpecs.weightsG[0]}g identico`);
  }

  return {
    score: clamped,
    compatible: compat.compatible,
    reason: reasonParts.join(' • ')
  };
}

/**
 * Faz o matching de todos os itens de uma NF-e contra o catalogo unificado + regras do fornecedor.
 */
export function matchNfeItemsAgainstCatalog({ nfeDoc, catalogProducts = [], supplierMappings = [] } = {}) {
  const rawItems = Array.isArray(nfeDoc?.items) ? nfeDoc.items : [];
  const supplierCnpj = sanitizeDigits(nfeDoc?.supplier?.cnpj || nfeDoc?.supplierCnpj || '');
  const supplierTokens = extractSupplierBrandTokens(nfeDoc);

  const catalog = (Array.isArray(catalogProducts) ? catalogProducts : []).map(normalizeCatalogProductRecord);
  const catalogById = new Map();
  const catalogByEan = new Map();
  for (const prod of catalog) {
    if (prod.id) catalogById.set(String(prod.id), prod);
    for (const ean of prod.eanCodes) {
      if (ean && !catalogByEan.has(ean)) catalogByEan.set(ean, prod);
    }
  }

  const activeMappings = (Array.isArray(supplierMappings) ? supplierMappings : []).filter(
    (m) => m && m.is_active !== false && m.isActive !== false
  );

  let autoMatched = 0;
  let manualPending = 0;

  const matchedItems = rawItems.map((nfeItem) => {
    const cProd = String(nfeItem?.cProd || nfeItem?.supplierItemCode || '').trim();
    const cEAN = String(nfeItem?.cEAN || '').trim();
    const cEANTrib = String(nfeItem?.cEANTrib || '').trim();
    const nfeSpecs = extractProductSpecs(nfeItem?.xProd || nfeItem?.description || '');
    const mappingHint = buildMappingHint(nfeItem);

    // 1. Regra permanente do fornecedor
    const supplierRule = activeMappings.find((m) => {
      const mCnpj = sanitizeDigits(readProductField(m, 'supplierCnpj', 'supplier_cnpj', ''));
      const mCode = String(readProductField(m, 'supplierItemCode', 'supplier_item_code', '')).trim();
      const mEan = String(readProductField(m, 'supplierEan', 'supplier_ean', '')).trim();
      if (supplierCnpj && mCnpj && mCnpj !== supplierCnpj) return false;
      if (cProd && mCode && mCode === cProd) return true;
      if (!mCode && mEan && (mEan === cEAN || mEan === cEANTrib)) return true;
      return false;
    });

    if (supplierRule) {
      const targetProdId = String(readProductField(supplierRule, 'catalogProductId', 'catalog_product_id', '') || '');
      const targetProd = catalogById.get(targetProdId) || null;
      const targetUnit = normalizeCatalogUnit(
        readProductField(supplierRule, 'targetUnit', 'target_unit', '') ||
          targetProd?.baseUnit ||
          nfeItem?.uTrib ||
          'UN'
      );
      const rawRuleFactor = Number(readProductField(supplierRule, 'conversionFactor', 'conversion_factor', 0));
      const conversionFactor = rawRuleFactor > 0
        ? roundQty(rawRuleFactor)
        : resolveConversionFactorForTarget(nfeItem, targetUnit, nfeSpecs).factor;
      const stockQtyDelta = roundQty((Number(nfeItem?.qCom || 0) || 0) * conversionFactor);
      const unitCostInTargetCents = nfeItem?.isBonification
        ? 0
        : (stockQtyDelta > 0 ? Math.round((Number(nfeItem?.netTotalCents || 0) || 0) / stockQtyDelta) : 0);

      autoMatched += 1;
      return {
        ...nfeItem,
        matchStatus: 'auto_matched',
        matchMethod: 'supplier_rule',
        matchConfidence: 1,
        matchedProductId: targetProd?.id || targetProdId || null,
        matchedProductName: targetProd?.name || String(readProductField(supplierRule, 'catalogProductName', 'catalog_product_name', '') || ''),
        conversionFactor,
        targetUnit,
        stockQtyDelta,
        unitCostInTargetCents,
        suggestions: targetProd
          ? [
              {
                productId: targetProd.id,
                productName: targetProd.name,
                baseUnit: targetProd.baseUnit,
                pdvCodes: targetProd.pdvCodes,
                score: 1,
                suggestedConversionFactor: conversionFactor,
                unitHint: `Regra salva: 1 ${nfeItem.uCom} = ${conversionFactor} ${targetUnit}`,
                reason: 'Regra permanente do fornecedor'
              }
            ]
          : [],
        mappingHint
      };
    }

    // 2. Match exato por EAN (cEAN ou cEANTrib)
    const eanMatchProd = (cEANTrib && catalogByEan.get(cEANTrib)) || (cEAN && catalogByEan.get(cEAN)) || null;
    if (eanMatchProd) {
      const catSpecs = extractProductSpecs(eanMatchProd.name || eanMatchProd.normalizedName);
      const compat = areSpecsCompatible(nfeSpecs, catSpecs);
      if (compat.compatible) {
        const conv = resolveConversionFactorForTarget(nfeItem, eanMatchProd.baseUnit, nfeSpecs);
        const stockQtyDelta = roundQty((Number(nfeItem?.qCom || 0) || 0) * conv.factor);
        const unitCostInTargetCents = nfeItem?.isBonification
          ? 0
          : (stockQtyDelta > 0 ? Math.round((Number(nfeItem?.netTotalCents || 0) || 0) / stockQtyDelta) : 0);

        autoMatched += 1;
        return {
          ...nfeItem,
          matchStatus: 'auto_matched',
          matchMethod: 'ean_exact',
          matchConfidence: 0.99,
          matchedProductId: eanMatchProd.id,
          matchedProductName: eanMatchProd.name,
          conversionFactor: conv.factor,
          targetUnit: eanMatchProd.baseUnit,
          stockQtyDelta,
          unitCostInTargetCents,
          suggestions: [
            {
              productId: eanMatchProd.id,
              productName: eanMatchProd.name,
              baseUnit: eanMatchProd.baseUnit,
              pdvCodes: eanMatchProd.pdvCodes,
              score: 0.99,
              suggestedConversionFactor: conv.factor,
              unitHint: conv.hint,
              reason: 'Codigo de barras EAN/GTIN identico'
            }
          ],
          mappingHint
        };
      }
    }

    // 3. Ranqueamento por similaridade nominal + guarda rigorosa de volume/peso/variante
    const ranked = [];
    for (const prod of catalog) {
      const res = scoreCatalogCandidate(nfeItem, nfeSpecs, prod, supplierTokens);
      if (res.score >= 0.2) {
        const conv = resolveConversionFactorForTarget(nfeItem, prod.baseUnit, nfeSpecs);
        ranked.push({
          productId: prod.id,
          productName: prod.name,
          baseUnit: prod.baseUnit,
          pdvCodes: prod.pdvCodes,
          score: res.score,
          compatible: res.compatible,
          suggestedConversionFactor: conv.factor,
          unitHint: conv.hint,
          reason: res.reason
        });
      }
    }
    ranked.sort((a, b) => b.score - a.score);
    const topSuggestions = ranked.slice(0, 5).map(({ compatible: _c, ...rest }) => rest);

    const best = ranked[0];
    const second = ranked[1];
    const isUnambiguousMargin = !second || best.score - second.score >= 0.08;

    if (best && best.compatible && best.score >= 0.84 && isUnambiguousMargin) {
      const conversionFactor = best.suggestedConversionFactor;
      const targetUnit = best.baseUnit;
      const stockQtyDelta = roundQty((Number(nfeItem?.qCom || 0) || 0) * conversionFactor);
      const unitCostInTargetCents = nfeItem?.isBonification
        ? 0
        : (stockQtyDelta > 0 ? Math.round((Number(nfeItem?.netTotalCents || 0) || 0) / stockQtyDelta) : 0);

      autoMatched += 1;
      return {
        ...nfeItem,
        matchStatus: 'auto_matched',
        matchMethod: best.score >= 0.96 ? 'name_exact' : 'name_similarity',
        matchConfidence: best.score,
        matchedProductId: best.productId,
        matchedProductName: best.productName,
        conversionFactor,
        targetUnit,
        stockQtyDelta,
        unitCostInTargetCents,
        suggestions: topSuggestions,
        mappingHint
      };
    }

    manualPending += 1;
    const fallbackFactor = topSuggestions[0]?.suggestedConversionFactor || Number(nfeItem?.conversionFactor || 1) || 1;
    const fallbackTargetUnit = normalizeCatalogUnit(topSuggestions[0]?.baseUnit || nfeItem?.uTrib || nfeItem?.uCom || 'UN');

    return {
      ...nfeItem,
      matchStatus: 'manual_pending',
      matchMethod: 'none',
      matchConfidence: best ? best.score : 0,
      matchedProductId: null,
      matchedProductName: '',
      conversionFactor: fallbackFactor,
      targetUnit: fallbackTargetUnit,
      stockQtyDelta: 0,
      unitCostInTargetCents: Number(nfeItem?.effectiveUnitCostCents || 0),
      suggestions: topSuggestions,
      mappingHint
    };
  });

  return {
    items: matchedItems,
    stats: {
      total: matchedItems.length,
      autoMatched,
      manualPending
    }
  };
}

/**
 * Gera regra permanente de associacao fornecedor + item NF-e -> produto do catalogo.
 */
export function learnSupplierMappingRule({
  tenantId = null,
  supplierCnpj = '',
  supplierName = '',
  nfeItem = {},
  catalogProduct = {},
  customConversionFactor
} = {}) {
  const targetUnit = normalizeCatalogUnit(
    readProductField(catalogProduct, 'baseUnit', 'base_unit', nfeItem?.uTrib || 'UN')
  );
  const nfeSpecs = extractProductSpecs(nfeItem?.xProd || nfeItem?.description || '');
  const numericCustom = Number(customConversionFactor);
  const conversionFactor =
    Number.isFinite(numericCustom) && numericCustom > 0
      ? roundQty(numericCustom)
      : resolveConversionFactorForTarget(nfeItem, targetUnit, nfeSpecs).factor;

  return {
    tenantId,
    supplierCnpj: sanitizeDigits(supplierCnpj),
    supplierName: String(supplierName || '').trim(),
    supplierItemCode: String(nfeItem?.cProd ?? nfeItem?.supplierItemCode ?? '').trim(),
    supplierEan: String(nfeItem?.cEAN || nfeItem?.cEANTrib || nfeItem?.ean || '').trim(),
    supplierDescription: String(nfeItem?.xProd ?? nfeItem?.description ?? '').trim(),
    supplierUnit: normalizeCatalogUnit(nfeItem?.uCom ?? nfeItem?.commercialUnit ?? 'UN'),
    catalogProductId: catalogProduct?.id || null,
    catalogProductName: String(catalogProduct?.name || '').trim(),
    conversionFactor,
    targetUnit,
    confidence: 1,
    sourceOrigin: 'manual_user',
    isActive: true
  };
}
