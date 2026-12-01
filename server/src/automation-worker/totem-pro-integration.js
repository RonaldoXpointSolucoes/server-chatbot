import { computeNormalizedHash, semanticChunkDocument } from '../api-gateway/knowledge-curator.js';

export const DEFAULT_TOTEM_SITE_URL = 'https://totem.xpointsolucoes.com.br';
export const DEFAULT_TOTEM_API_KEY = 'sk_f069b525379f002b983225c0f4e0cdac';
export const ASSEMBLY_SERVICE_PRICE_CENTS = 99900;
const CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;

let cachedCatalogSnapshot = null;
let cachedCatalogUrl = '';
let cachedCatalogAt = 0;

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function formatBrlFromCents(cents) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  }).format((Number(cents) || 0) / 100);
}

export function resolveTotemSiteBaseUrl(companySettings = {}, botSettings = {}) {
  const cs = companySettings && typeof companySettings === 'object' ? companySettings : {};
  const bs = botSettings && typeof botSettings === 'object' ? botSettings : {};
  const candidates = [
    bs.totem_site_url,
    cs.totem_site_url,
    cs.documentationLink,
    cs.siteUrl
  ]
    .map((v) => String(v || '').trim().replace(/\/+$/, ''))
    .filter(Boolean);

  for (const url of candidates) {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      return url;
    }
  }
  return DEFAULT_TOTEM_SITE_URL;
}

export function resolveTotemApiKey(companySettings = {}, botSettings = {}) {
  const cs = companySettings && typeof companySettings === 'object' ? companySettings : {};
  const bs = botSettings && typeof botSettings === 'object' ? botSettings : {};
  return String(
    bs.totem_api_key ||
    cs.totem_api_key ||
    process.env.TOTEM_PRO_API_KEY ||
    process.env.CHATBOOT_INTEGRATION_SECRET ||
    DEFAULT_TOTEM_API_KEY
  ).trim();
}

export function canonicalizeModelParam(query) {
  const q = normalizeText(query);
  if (!q || q.includes('parede') || q.includes('wall')) return 'cabinet-wall';
  if (q.includes('balcao') || q.includes('mesa') || q.includes('counter')) return 'cabinet-countertop';
  if (q.includes('piso') || q.includes('chao') || q.includes('floor')) return 'cabinet-floor';
  if (q.startsWith('cabinet-')) return q;
  return 'cabinet-wall';
}

export function canonicalizeColorParam(query) {
  const q = normalizeText(query);
  if (!q) return 'color-white';
  if (q.includes('black-white') || q.includes('black white') || q.includes('bicolor') || (q.includes('preto') && q.includes('branco'))) {
    return 'color-black-white';
  }
  if (q.includes('preto') || q.includes('black')) return 'color-black';
  if (q.includes('branco') || q.includes('white')) return 'color-white';
  if (q.startsWith('color-')) return q;
  return 'color-white';
}

export function buildConfiguratorUrl({ baseUrl = DEFAULT_TOTEM_SITE_URL, modelQuery, colorQuery, step = 1 } = {}) {
  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');
  const modelo = canonicalizeModelParam(modelQuery);
  const cor = canonicalizeColorParam(colorQuery);
  return `${cleanBase}/monte-seu-totem?modelo=${encodeURIComponent(modelo)}&etapa=${Number(step) || 1}&cor=${encodeURIComponent(cor)}`;
}

function findMatchingModel(models = [], query) {
  const active = models.filter((m) => m.active !== false);
  const q = normalizeText(query);
  if (!q) return active[0] || null;
  const canonicalSlug = canonicalizeModelParam(query);
  return (
    active.find((m) => normalizeText(m.id) === q || normalizeText(m.slug) === q) ||
    active.find((m) => normalizeText(m.slug) === canonicalSlug || normalizeText(m.id) === canonicalSlug) ||
    active.find((m) => normalizeText(m.name).includes(q)) ||
    active[0] ||
    null
  );
}

function findMatchingColor(colors = [], query) {
  const active = colors.filter((c) => c.active !== false);
  const q = normalizeText(query);
  const canonicalSlug = canonicalizeColorParam(query);
  return (
    active.find((c) => normalizeText(c.id) === q || normalizeText(c.slug) === q) ||
    active.find((c) => normalizeText(c.slug) === canonicalSlug || normalizeText(c.id) === canonicalSlug) ||
    active.find((c) => normalizeText(c.name).includes(q)) ||
    active.find((c) => normalizeText(c.slug).includes('white')) ||
    active[0] ||
    null
  );
}

function findOptionalItem(list = [], query, preferKit = false) {
  const q = normalizeText(query);
  if (!q || q === 'nenhum' || q === 'sem' || q === 'none' || q === 'apenas gabinete') return null;
  const active = list.filter((i) => i.active !== false);
  const exact = active.find((i) => normalizeText(i.id) === q || normalizeText(i.slug) === q || normalizeText(i.displayName) === q);
  if (exact) return exact;
  if (preferKit && (q.includes('kit') || q.includes('completo') || q.includes('all in one') || q.includes('all-in-one'))) {
    const kit = active.find((i) => Boolean(i.isKit) || normalizeText(i.displayName).includes('kit'));
    if (kit) return kit;
  }
  const tokens = q.split(/\s+/).filter((t) => t.length >= 2);
  let best = null;
  let bestScore = 0;
  for (const item of active) {
    const hay = normalizeText(`${item.displayName || ''} ${item.brand || ''} ${item.model || ''}`);
    let score = 0;
    for (const tk of tokens) {
      if (hay.includes(tk)) score += tk.length;
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return bestScore > 0 ? best : null;
}

export function calculateUnitBreakdownFromCatalog({
  model,
  color,
  monitor = null,
  printer = null,
  barcodeReader = null,
  includeAssemblyService = false
}) {
  const rawBase = Math.max(0, Number(model?.basePriceCents || 0));
  const pixBasePriceCents = Math.max(
    0,
    Number(model?.pixPriceCents) || (rawBase >= 120000 ? Math.round(rawBase * 0.825) : rawBase)
  );
  const colorAdjustmentCents = Math.max(0, Number(color?.priceAdjustmentCents || 0));
  let equipmentAdjustmentCents = 0;
  if (monitor && Boolean(monitor.isKit) && Array.isArray(monitor.kitItems)) {
    equipmentAdjustmentCents = monitor.kitItems
      .filter((i) => i.selected !== false && !i.paused)
      .reduce((acc, i) => acc + Math.max(0, Number(i.priceCents || 0)), 0);
  } else {
    equipmentAdjustmentCents =
      Math.max(0, Number(monitor?.priceAdjustmentCents || 0)) +
      Math.max(0, Number(printer?.priceAdjustmentCents || 0)) +
      Math.max(0, Number(barcodeReader?.priceAdjustmentCents || 0));
  }
  const assemblyCents = includeAssemblyService ? ASSEMBLY_SERVICE_PRICE_CENTS : 0;
  const unitPixCents = pixBasePriceCents + colorAdjustmentCents + equipmentAdjustmentCents + assemblyCents;
  const safeCardChargeCents = unitPixCents > 0 ? Math.ceil(unitPixCents / 0.95) : 0;
  const card10xTotalCents = safeCardChargeCents + Math.round(safeCardChargeCents * 0.2065);
  const card10xInstallmentCents = Math.round(card10xTotalCents / 10);

  return {
    pixBasePriceCents,
    colorAdjustmentCents,
    equipmentAdjustmentCents,
    assemblyCents,
    unitPixCents,
    card1xTotalCents: safeCardChargeCents,
    card10xTotalCents,
    card10xInstallmentCents
  };
}

export function buildFallbackTotemKnowledgeMarkdown(catalog, baseUrl = DEFAULT_TOTEM_SITE_URL) {
  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');
  const models = Array.isArray(catalog?.cabinetModels) ? catalog.cabinetModels.filter((m) => m.active !== false) : [];
  const colors = Array.isArray(catalog?.colors) ? catalog.colors.filter((c) => c.active !== false) : [];
  const monitors = Array.isArray(catalog?.monitors) ? catalog.monitors.filter((m) => m.active !== false) : [];
  const white = findMatchingColor(colors, 'branco');

  const lines = [
    '# Catálogo Oficial Totem Pro — X-Point Soluções (Sincronizado Ao Vivo)',
    '',
    '> Autoatendimento Comercial 24/7: Orçamentos, configuração em 3D, cálculo de frete por CEP, link compartilhável e pedidos com pagamento PIX/Cartão funcionam 24 horas por dia, 7 dias por semana.',
    `> Configurador 3D Oficial: ${cleanBase}/monte-seu-totem?modelo=cabinet-wall&etapa=1&cor=color-white`,
    '',
    '## 1. Modelos de Gabinete em MDF 15mm MaDeFibra BP — Corte Router CNC'
  ];

  for (const m of models) {
    const b = calculateUnitBreakdownFromCatalog({ model: m, color: white });
    const paramId = m.id?.startsWith('cabinet-') ? m.id : canonicalizeModelParam(m.slug || m.name);
    lines.push(
      `### ${m.name} (\`${paramId}\`)`,
      `- **À vista no PIX (cor padrão Branco):** ${formatBrlFromCents(b.unitPixCents)}`,
      `- **Cartão de Crédito:** ${formatBrlFromCents(b.card1xTotalCents)} (1x) ou 10x de ${formatBrlFromCents(b.card10xInstallmentCents)}`,
      `- **Descrição:** ${m.description || 'Gabinete em MDF 15mm de alta densidade (MaDeFibra BP) usinado com Corte Router CNC, fechadura de segurança e furação VESA.'}`,
      `- **Link direto:** ${buildConfiguratorUrl({ baseUrl: cleanBase, modelQuery: paramId, colorQuery: 'color-white', step: 1 })}`,
      ''
    );
  }

  lines.push('## 2. Cores e Acabamentos Eletrostáticos');
  for (const c of colors) {
    const adj = Number(c.priceAdjustmentCents || 0);
    lines.push(`- **${c.name}** (\`${c.slug}\`): ${adj > 0 ? `+ ${formatBrlFromCents(adj)}` : 'Incluso (R$ 0,00)'}`);
  }
  lines.push('');

  lines.push('## 3. Kits All-in-One e Periféricos Homologados');
  for (const mon of monitors) {
    const isKit = Boolean(mon.isKit);
    const val = Number(mon.priceAdjustmentCents || 0);
    lines.push(
      `- **${mon.displayName}**${isKit ? ' [KIT COMPLETO]' : ''}: ${val > 0 ? `+ ${formatBrlFromCents(val)}` : 'Furação CNC inclusa (cliente fornece equipamento)'}`
    );
  }
  lines.push(
    '',
    '## 4. Regras Técnicas CNC, Montagem e Logística',
    `- **Serviço de Montagem Completa de Fábrica:** + ${formatBrlFromCents(ASSEMBLY_SERVICE_PRICE_CENTS)} (Totem montado, cabeado e testado em bancada).`,
    '- **Recorte para impressora não homologada:** + R$ 150,00.',
    '- **Projeto CNC personalizado sob medida:** + R$ 850,00.',
    '- **Software & Suporte:** Kits com computador seguem com Windows Trial e suporte remoto TeamViewer/AnyDesk pela X-Point para drivers e sistemas.',
    '- **Pagamento:** PIX via Mercado Pago, Cartão até 10x ou condição 50% entrada + 50% entrega sob consulta.',
    '- **Envio Nacional:** Correios e transportadoras com cálculo exato por CEP para todo o Brasil.',
    '- **Atendimento Humano / Showroom (Taboão da Serra - SP):** Segunda a Sexta das 08h às 19h (atendimento digital via IA/Site 24h por dia).'
  );
  return lines.join('\n');
}

export async function fetchLiveCatalog({ baseUrl = DEFAULT_TOTEM_SITE_URL, forceRefresh = false, fetchImpl = fetch } = {}) {
  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');
  const now = Date.now();
  if (!forceRefresh && cachedCatalogSnapshot && cachedCatalogUrl === cleanBase && now - cachedCatalogAt < CATALOG_CACHE_TTL_MS) {
    return cachedCatalogSnapshot;
  }

  const res = await fetchImpl(`${cleanBase}/api/catalog`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(10000)
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ao consultar /api/catalog`);
  }
  const json = await res.json();
  const data = json?.data || json;
  cachedCatalogSnapshot = {
    source: json?.source || 'appwrite_database',
    cabinetModels: Array.isArray(data?.cabinetModels) ? data.cabinetModels : [],
    colors: Array.isArray(data?.colors) ? data.colors : [],
    monitors: Array.isArray(data?.monitors) ? data.monitors : [],
    printers: Array.isArray(data?.printers) ? data.printers : [],
    barcodeReaders: Array.isArray(data?.barcodeReaders) ? data.barcodeReaders : []
  };
  cachedCatalogUrl = cleanBase;
  cachedCatalogAt = now;
  return cachedCatalogSnapshot;
}

export async function getCatalogSummary({ baseUrl = DEFAULT_TOTEM_SITE_URL, filtroModelo = '', fetchImpl = fetch } = {}) {
  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');
  const catalog = await fetchLiveCatalog({ baseUrl: cleanBase, fetchImpl });
  const white = findMatchingColor(catalog.colors, 'branco');
  const normFilter = normalizeText(filtroModelo);

  const models = catalog.cabinetModels
    .filter((m) => m.active !== false)
    .filter((m) => !normFilter || normalizeText(`${m.name} ${m.slug} ${m.description}`).includes(normFilter))
    .map((m) => {
      const b = calculateUnitBreakdownFromCatalog({ model: m, color: white });
      const paramId = m.id?.startsWith('cabinet-') ? m.id : canonicalizeModelParam(m.slug || m.name);
      return {
        id: m.id,
        slug: paramId,
        nome: m.name,
        descricao: m.description,
        pix_valor_cents: b.unitPixCents,
        pix_valor_formatado: formatBrlFromCents(b.unitPixCents),
        cartao_1x_formatado: formatBrlFromCents(b.card1xTotalCents),
        cartao_10x_parcela_formatado: `10x de ${formatBrlFromCents(b.card10xInstallmentCents)}`,
        dimensoes_mm: m.dimensions || null,
        link_configurador: buildConfiguratorUrl({ baseUrl: cleanBase, modelQuery: paramId, colorQuery: 'color-white' })
      };
    });

  return {
    ok: true,
    fonte: catalog.source,
    site_configurador: `${cleanBase}/monte-seu-totem?modelo=cabinet-wall&etapa=1&cor=color-white`,
    modelos: models,
    cores: catalog.colors
      .filter((c) => c.active !== false)
      .map((c) => ({
        id: c.id,
        slug: c.slug,
        nome: c.name,
        acrescimo_formatado: Number(c.priceAdjustmentCents || 0) > 0
          ? `+ ${formatBrlFromCents(c.priceAdjustmentCents)}`
          : 'Incluso (R$ 0,00)'
      })),
    kits_e_monitores: catalog.monitors
      .filter((m) => m.active !== false)
      .slice(0, 12)
      .map((m) => ({
        id: m.id,
        nome: m.displayName,
        is_kit: Boolean(m.isKit),
        acrescimo_formatado: Number(m.priceAdjustmentCents || 0) > 0
          ? `+ ${formatBrlFromCents(m.priceAdjustmentCents)}`
          : 'Furação CNC inclusa (R$ 0,00)',
        itens_kit: Array.isArray(m.kitItems)
          ? m.kitItems.filter((i) => i.selected !== false && !i.paused).map((i) => `${i.name} (${formatBrlFromCents(i.priceCents)})`)
          : []
      })),
    servico_montagem_fabrica: `+ ${formatBrlFromCents(ASSEMBLY_SERVICE_PRICE_CENTS)}`
  };
}

export async function quoteShipping({
  baseUrl = DEFAULT_TOTEM_SITE_URL,
  cep,
  modelQuery = 'parede',
  quantity = 1,
  fetchImpl = fetch
} = {}) {
  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');
  const cleanCep = String(cep || '').replace(/\D/g, '');
  if (cleanCep.length !== 8) {
    return { ok: false, erro: 'CEP inválido. Informe exatamente 8 dígitos numéricos (ex: 06754160).' };
  }
  const modelId = canonicalizeModelParam(modelQuery);
  const qty = Math.max(1, Math.min(100, Math.round(Number(quantity) || 1)));

  const res = await fetchImpl(`${cleanBase}/api/shipping/quote`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      destinationCep: cleanCep,
      items: [{ modelId, quantity: qty }]
    }),
    signal: AbortSignal.timeout(12000)
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    return { ok: false, erro: json?.error || `Falha HTTP ${res.status} ao cotar frete.` };
  }

  return {
    ok: true,
    cep_destino: cleanCep,
    cidade_uf: json?.destination ? `${json.destination.city || ''}/${json.destination.state || ''}` : null,
    modelo: modelId,
    quantidade: qty,
    opcoes_frete: (json.quotes || [])
      .filter((q) => q.isAvailable !== false)
      .map((q) => ({
        id: q.id,
        transportadora: q.carrier,
        servico: q.name,
        valor_cents: q.priceCents,
        valor_formatado: formatBrlFromCents(q.priceCents),
        prazo_dias: q.deliveryDaysMin === q.deliveryDaysMax
          ? `${q.deliveryDaysMax} dia(s) úteis`
          : `${q.deliveryDaysMin} a ${q.deliveryDaysMax} dias úteis`
      }))
  };
}

export async function quoteTotemAndShare({
  baseUrl = DEFAULT_TOTEM_SITE_URL,
  apiKey = DEFAULT_TOTEM_API_KEY,
  modelQuery = 'parede',
  colorQuery = 'branco',
  monitorQuery = '',
  printerQuery = '',
  readerQuery = '',
  includeAssemblyService = false,
  quantity = 1,
  cep = '',
  couponCode = '',
  title = '',
  fetchImpl = fetch
} = {}) {
  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');

  // 1. Tenta API Concierge dedicada (se já publicada em produção no Totem-Landing)
  try {
    const conciergeRes = await fetchImpl(`${cleanBase}/api/integrations/ai-concierge`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey
      },
      body: JSON.stringify({
        action: 'quote',
        model: modelQuery,
        color: colorQuery,
        monitor: monitorQuery,
        printer: printerQuery,
        reader: readerQuery,
        includeAssemblyService: Boolean(includeAssemblyService),
        quantity: Number(quantity) || 1,
        cep,
        couponCode,
        title,
        generateShareLink: true
      }),
      signal: AbortSignal.timeout(12000)
    });
    if (conciergeRes.ok) {
      const json = await conciergeRes.json().catch(() => null);
      if (json?.ok) return json;
    }
  } catch {
    // Fallback automático para rotas já publicadas
  }

  // 2. Fallback soberano usando rotas públicas já ativas (/api/catalog + /api/shipping/quote + /api/carts/share)
  const catalog = await fetchLiveCatalog({ baseUrl: cleanBase, fetchImpl });
  const model = findMatchingModel(catalog.cabinetModels, modelQuery);
  const color = findMatchingColor(catalog.colors, colorQuery);
  if (!model || !color) {
    return { ok: false, erro: 'Catálogo indisponível para montar configuração.' };
  }

  const monitor = findOptionalItem(catalog.monitors, monitorQuery, true);
  const printer = findOptionalItem(catalog.printers, printerQuery, false);
  const barcodeReader = findOptionalItem(catalog.barcodeReaders, readerQuery, false);
  const qty = Math.max(1, Math.min(100, Math.round(Number(quantity) || 1)));
  const includeAssembly = Boolean(includeAssemblyService);

  const unit = calculateUnitBreakdownFromCatalog({
    model,
    color,
    monitor,
    printer,
    barcodeReader,
    includeAssemblyService: includeAssembly
  });

  const subtotalPixCents = unit.unitPixCents * qty;
  let shippingQuotes = [];
  if (cep && String(cep).replace(/\D/g, '').length === 8) {
    const shipRes = await quoteShipping({
      baseUrl: cleanBase,
      cep,
      modelQuery: model.slug || model.id,
      quantity: qty,
      fetchImpl
    }).catch(() => null);
    if (shipRes?.ok) shippingQuotes = shipRes.opcoes_frete || [];
  }

  const bestShipping = shippingQuotes[0] || null;
  const totalWithShippingPixCents = subtotalPixCents + (bestShipping ? bestShipping.valor_cents : 0);
  const cardSubtotal = subtotalPixCents > 0 ? Math.ceil(subtotalPixCents / 0.95) : 0;
  const cardSubtotal10x = Math.round((cardSubtotal * 1.2065) / 10);

  let shareUrl = null;
  let shareCode = null;
  try {
    const shareRes = await fetchImpl(`${cleanBase}/api/carts/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: title || `${model.name} (${color.name})`,
        couponCode: couponCode || null,
        items: [
          {
            modelId: model.id,
            colorId: color.id,
            monitorId: monitor?.id || null,
            printerId: printer?.id || null,
            readerId: barcodeReader?.id || null,
            includeAssemblyService: includeAssembly,
            quantity: qty
          }
        ]
      }),
      signal: AbortSignal.timeout(12000)
    });
    const shareJson = await shareRes.json().catch(() => null);
    if (shareRes.ok && shareJson?.ok) {
      shareCode = shareJson.shareCode;
      shareUrl = shareJson.shareUrl;
    }
  } catch {
    // link compartilhável opcional em caso de falha de rede
  }

  return {
    ok: true,
    source: `${catalog.source}_fallback`,
    configuration: {
      model: { id: model.id, slug: model.slug, name: model.name },
      color: { id: color.id, slug: color.slug, name: color.name, adjustmentCents: color.priceAdjustmentCents || 0 },
      monitorOrKit: monitor ? { id: monitor.id, name: monitor.displayName, isKit: Boolean(monitor.isKit) } : null,
      printer: printer ? { id: printer.id, name: printer.displayName } : null,
      barcodeReader: barcodeReader ? { id: barcodeReader.id, name: barcodeReader.displayName } : null,
      includeAssemblyService: includeAssembly,
      quantity: qty
    },
    pricing: {
      unitPixCents: unit.unitPixCents,
      unitPixFormatted: formatBrlFromCents(unit.unitPixCents),
      subtotalPixCents,
      subtotalPixFormatted: formatBrlFromCents(subtotalPixCents),
      subtotalCard1xCents: cardSubtotal,
      subtotalCard1xFormatted: formatBrlFromCents(cardSubtotal),
      subtotalCard10xInstallmentCents: cardSubtotal10x,
      subtotalCard10xInstallmentFormatted: formatBrlFromCents(cardSubtotal10x),
      shippingCents: bestShipping ? bestShipping.valor_cents : 0,
      shippingFormatted: formatBrlFromCents(bestShipping ? bestShipping.valor_cents : 0),
      totalPixWithShippingCents: totalWithShippingPixCents,
      totalPixWithShippingFormatted: formatBrlFromCents(totalWithShippingPixCents)
    },
    shippingQuotes,
    links: {
      configuratorUrl: buildConfiguratorUrl({
        baseUrl: cleanBase,
        modelQuery: model.slug || model.id,
        colorQuery: color.slug || color.id,
        step: 1
      }),
      shareCode,
      shareUrl
    }
  };
}

export async function createTotemOrder({
  baseUrl = DEFAULT_TOTEM_SITE_URL,
  apiKey = DEFAULT_TOTEM_API_KEY,
  payload,
  fetchImpl = fetch
} = {}) {
  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');
  const catalog = await fetchLiveCatalog({ baseUrl: cleanBase, fetchImpl });
  const model = findMatchingModel(catalog.cabinetModels, payload?.modelo || payload?.modelId || 'parede');
  const color = findMatchingColor(catalog.colors, payload?.cor || payload?.colorId || 'branco');
  if (!model || !color) {
    return { ok: false, erro: 'Modelo ou cor não encontrado no catálogo oficial.' };
  }

  const monitor = findOptionalItem(catalog.monitors, payload?.kit_ou_monitor || payload?.monitorId, true);
  const printer = findOptionalItem(catalog.printers, payload?.impressora || payload?.printerId, false);
  const reader = findOptionalItem(catalog.barcodeReaders, payload?.leitor || payload?.readerId, false);
  const quantity = Math.max(1, Math.min(100, Math.round(Number(payload?.quantidade || payload?.quantity) || 1)));

  let shippingOptionId = payload?.shipping_option_id || payload?.shippingOptionId || '';
  if (!shippingOptionId && payload?.cep) {
    const shipRes = await quoteShipping({
      baseUrl: cleanBase,
      cep: payload.cep,
      modelQuery: model.slug || model.id,
      quantity,
      fetchImpl
    }).catch(() => null);
    shippingOptionId = shipRes?.opcoes_frete?.[0]?.id || '';
  }

  if (!shippingOptionId) {
    return {
      ok: false,
      erro: 'Não foi possível determinar uma opção de frete válida para o CEP informado. Verifique o CEP e tente novamente.'
    };
  }

  const orderBody = {
    paymentMethod: payload?.metodo_pagamento === 'credit_card' ? 'credit_card' : 'pix',
    customer: {
      personType: String(payload?.cpf_cnpj || '').replace(/\D/g, '').length > 11 ? 'company' : 'individual',
      name: String(payload?.nome || '').trim(),
      email: String(payload?.email || '').trim().toLowerCase(),
      whatsapp: String(payload?.whatsapp || '').trim(),
      document: String(payload?.cpf_cnpj || '').replace(/\D/g, '')
    },
    deliveryAddress: {
      cep: String(payload?.cep || '').replace(/\D/g, ''),
      street: String(payload?.rua || '').trim(),
      number: String(payload?.numero || '').trim(),
      complement: String(payload?.complemento || '').trim(),
      neighborhood: String(payload?.bairro || '').trim(),
      city: String(payload?.cidade || '').trim(),
      state: String(payload?.estado || 'SP').trim().toUpperCase().slice(0, 2)
    },
    shippingOptionId,
    couponCode: payload?.cupom || undefined,
    campaignTracking: {
      hasTracking: true,
      source: 'whatsapp_ai_agent',
      capturedAt: new Date().toISOString()
    },
    items: [
      {
        modelId: model.id,
        cabinetName: model.name,
        colorId: color.id,
        colorName: color.name,
        monitorId: monitor?.id || null,
        printerId: printer?.id || null,
        readerId: reader?.id || null,
        includeAssemblyService: Boolean(payload?.incluir_montagem),
        customizationNotes: String(payload?.observacoes || ''),
        quantity
      }
    ]
  };

  // Tenta primeiro via API Concierge autenticada (retorna trackingUrl + metadata enxuta)
  try {
    const conciergeRes = await fetchImpl(`${cleanBase}/api/integrations/ai-concierge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({ action: 'create_order', ...orderBody }),
      signal: AbortSignal.timeout(15000)
    });
    if (conciergeRes.status !== 404) {
      const json = await conciergeRes.json().catch(() => ({}));
      if (conciergeRes.ok && json?.ok) return json;
      return { ok: false, erro: json?.error || `HTTP ${conciergeRes.status} ao gerar pedido.` };
    }
  } catch {
    // Segue para rota oficial /api/checkout/order já ativa em produção
  }

  const res = await fetchImpl(`${cleanBase}/api/checkout/order`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(orderBody),
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, erro: data?.error || `HTTP ${res.status} ao criar pedido no checkout.` };
  }

  const order = data.order || data;
  const oid = order.id;
  const statusToken = order.payment?.statusToken || '';
  const trackingUrl = oid && statusToken
    ? `${cleanBase}/checkout/retorno?orderId=${encodeURIComponent(oid)}&token=${encodeURIComponent(statusToken)}`
    : `${cleanBase}/cliente`;

  return {
    ok: true,
    orderId: oid,
    orderNumber: order.orderNumber,
    status: order.status,
    totalCents: order.totalCents,
    totalFormatted: formatBrlFromCents(order.totalCents),
    shippingMethod: order.shippingMethod?.name || order.shippingMethod?.carrier || null,
    paymentMethod: order.payment?.method || orderBody.paymentMethod,
    pixCode: order.payment?.pixCode || null,
    checkoutUrl: order.payment?.checkoutUrl || null,
    expiresAt: order.payment?.expiresAt || null,
    trackingUrl
  };
}

export async function lookupTotemOrderStatus({
  baseUrl = DEFAULT_TOTEM_SITE_URL,
  apiKey = DEFAULT_TOTEM_API_KEY,
  query = '',
  orderId = '',
  orderNumber = '',
  whatsapp = '',
  document = '',
  email = '',
  token = '',
  fetchImpl = fetch
} = {}) {
  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');

  // 1. Endpoint completo Concierge (busca por pedido, WhatsApp, CPF/CNPJ ou e-mail)
  try {
    const res = await fetchImpl(`${cleanBase}/api/integrations/ai-concierge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({
        action: 'order_status',
        query,
        orderId,
        orderNumber,
        whatsapp,
        document,
        email,
        syncPayment: true
      }),
      signal: AbortSignal.timeout(12000)
    });
    if (res.status !== 404) {
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.ok) return json;
    }
  } catch {
    // Fallback abaixo se Concierge ainda estiver pendente de deploy
  }

  // 2. Fallback via rota já publicada /api/checkout/status (quando houver orderId + token)
  if (orderId && token) {
    const res = await fetchImpl(
      `${cleanBase}/api/checkout/status?orderId=${encodeURIComponent(orderId)}&token=${encodeURIComponent(token)}&forceSync=1`,
      { method: 'GET', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) }
    );
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok) {
      return {
        ok: true,
        count: 1,
        orders: [
          {
            orderId,
            orderNumber: json.orderNumber,
            status: json.status,
            isPaid: json.isPaid,
            paymentStatusTitle: json.statusTranslation?.label || json.paymentStatus,
            totalFormatted: formatBrlFromCents(json.totalCents),
            pixCode: json.pixCode || null,
            checkoutUrl: json.checkoutUrl || null,
            customerPaymentUrl: `${cleanBase}/checkout/retorno?orderId=${encodeURIComponent(orderId)}&token=${encodeURIComponent(token)}`,
            items: json.items || []
          }
        ]
      };
    }
  }

  return {
    ok: false,
    erro: 'Pedido não localizado automaticamente sem o código/link de acompanhamento. O cliente pode acessar seus pedidos em ' + `${cleanBase}/cliente ou aguardar a publicação da API Concierge do Totem Pro.`
  };
}

export async function syncTotemProCatalogToRag({
  supabase,
  tenantId,
  baseUrl = DEFAULT_TOTEM_SITE_URL,
  generateEmbeddingsFn,
  instanceId = null,
  agentId = null,
  trigger = 'manual_sync',
  fetchImpl = fetch
} = {}) {
  if (!supabase) throw new Error('Supabase client obrigatório.');
  if (!tenantId) throw new Error('tenantId obrigatório.');

  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');
  let markdown = '';
  let source = 'live_catalog';
  let summary = null;

  try {
    const knowledgeRes = await fetchImpl(`${cleanBase}/api/integrations/ai-knowledge`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(12000)
    });
    if (knowledgeRes.ok) {
      const json = await knowledgeRes.json().catch(() => null);
      if (json?.ok && json?.markdown) {
        markdown = json.markdown;
        source = json.source || 'ai_knowledge_api';
        summary = json.summary || null;
      }
    }
  } catch {
    // Fallback para /api/catalog ao vivo
  }

  if (!markdown) {
    const catalog = await fetchLiveCatalog({ baseUrl: cleanBase, forceRefresh: true, fetchImpl });
    markdown = buildFallbackTotemKnowledgeMarkdown(catalog, cleanBase);
    source = catalog.source || 'catalog_api_fallback';
    summary = {
      modelsCount: catalog.cabinetModels.filter((m) => m.active !== false).length,
      colorsCount: catalog.colors.filter((c) => c.active !== false).length,
      monitorsCount: catalog.monitors.filter((m) => m.active !== false).length
    };
  }

  const docName = 'Catálogo Oficial Totem Pro — X-Point Soluções (Site Ao Vivo)';
  const { data: existingDocs } = await supabase
    .from('knowledge_documents')
    .select('id, name, metadata')
    .eq('tenant_id', tenantId);

  const oldIds = (existingDocs || [])
    .filter((d) => d.metadata?.source === 'totem_pro_catalog_sync' || d.name === docName)
    .map((d) => d.id);

  if (oldIds.length > 0) {
    await supabase.from('knowledge_chunks').delete().in('document_id', oldIds).eq('tenant_id', tenantId);
    await supabase.from('knowledge_documents').delete().in('id', oldIds).eq('tenant_id', tenantId);
  }

  const contentHash = computeNormalizedHash(markdown);
  const chunks = semanticChunkDocument(markdown, {
    documentName: docName,
    category: 'Catálogo Oficial Totem Pro'
  });

  const docMetadata = {
    size: Buffer.byteLength(markdown, 'utf-8'),
    category: 'Catálogo Oficial Totem Pro',
    source: 'totem_pro_catalog_sync',
    canonical: true,
    rag_version: '2.0',
    content_hash: contentHash,
    site_url: cleanBase,
    catalog_source: source,
    trigger,
    chunks_total: chunks.length,
    chunks_processed: 0,
    synced_at: new Date().toISOString()
  };

  const { data: createdDoc, error: docErr } = await supabase
    .from('knowledge_documents')
    .insert([
      {
        tenant_id: tenantId,
        agent_id: agentId || null,
        instance_id: instanceId || null,
        name: docName,
        type: 'text/markdown',
        status: 'processing',
        content_hash: contentHash,
        metadata: docMetadata
      }
    ])
    .select('id')
    .single();

  if (docErr) throw docErr;

  const rowsToInsert = [];
  for (let idx = 0; idx < chunks.length; idx++) {
    const chunkObj = chunks[idx];
    const chunkContent = typeof chunkObj === 'string' ? chunkObj : chunkObj.content;
    const embeddingInput = (typeof chunkObj === 'object' && chunkObj.embeddingText) ? chunkObj.embeddingText : chunkContent;
    const embedding = generateEmbeddingsFn ? await generateEmbeddingsFn(embeddingInput) : null;
    rowsToInsert.push({
      document_id: createdDoc.id,
      tenant_id: tenantId,
      agent_id: agentId || null,
      instance_id: instanceId || null,
      content: chunkContent,
      embedding,
      chunk_index: idx,
      metadata: {
        document_name: docName,
        section_title: typeof chunkObj === 'object' ? (chunkObj.sectionTitle || '') : '',
        category: 'Catálogo Oficial Totem Pro',
        chunk_hash: typeof chunkObj === 'object' ? (chunkObj.chunkHash || '') : '',
        word_count: typeof chunkObj === 'object' ? (chunkObj.wordCount || chunkContent.split(/\s+/).length) : chunkContent.split(/\s+/).length,
        source: 'totem_pro_catalog_sync',
        canonical: true,
        rag_version: '2.0'
      }
    });
  }

  for (let i = 0; i < rowsToInsert.length; i += 100) {
    const { error: chunkErr } = await supabase.from('knowledge_chunks').insert(rowsToInsert.slice(i, i + 100));
    if (chunkErr) throw chunkErr;
  }

  await supabase
    .from('knowledge_documents')
    .update({
      status: 'ready',
      metadata: {
        ...docMetadata,
        chunks_processed: rowsToInsert.length,
        current_status: 'Concluído com sucesso!',
        last_update: new Date().toISOString()
      }
    })
    .eq('id', createdDoc.id)
    .eq('tenant_id', tenantId);

  return {
    ok: true,
    documentId: createdDoc.id,
    documentName: docName,
    chunksCreated: rowsToInsert.length,
    source,
    summary
  };
}
