import { computeNormalizedHash, semanticChunkDocument } from '../api-gateway/knowledge-curator.js';
import StructuredLogger, { SUBSYSTEMS } from '../telemetry/StructuredLogger.js';

export const DEFAULT_TOTEM_SITE_URL = 'https://totem.xpointsolucoes.com.br';
export const DEFAULT_TOTEM_API_KEY = 'sk_f069b525379f002b983225c0f4e0cdac';
export const ASSEMBLY_SERVICE_PRICE_CENTS = 99900;
const CATALOG_CACHE_TTL_MS = 2 * 60 * 1000;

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

export function buildConfiguratorUrl({
  baseUrl = DEFAULT_TOTEM_SITE_URL,
  modelQuery,
  colorQuery,
  step = 1,
  purchaseMode = null,
  monitorId = null,
  removedKitItemIds = [],
  cutoutMonitorId = null,
  printerId = null,
  readerId = null,
  includeAssemblyService = false
} = {}) {
  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');
  const search = new URLSearchParams();
  search.set('modelo', canonicalizeModelParam(modelQuery));
  search.set('etapa', String(Number(step) || 1));
  search.set('cor', canonicalizeColorParam(colorQuery));
  if (purchaseMode) search.set('modo', purchaseMode);
  if (monitorId) search.set('monitor', monitorId);
  if (Array.isArray(removedKitItemIds) && removedKitItemIds.length > 0) {
    search.set('kitRemovidos', removedKitItemIds.join(','));
  }
  if (cutoutMonitorId) search.set('recorteMonitor', cutoutMonitorId);
  if (printerId) search.set('impressora', printerId);
  if (readerId) search.set('leitor', readerId);
  if (includeAssemblyService && purchaseMode === 'kit') {
    search.set('montagem', '1');
  }
  return `${cleanBase}/monte-seu-totem?${search.toString()}`;
}

function matchesKitRemovalToken(sub, rawToken) {
  const token = normalizeText(rawToken);
  if (!token) return false;
  const subId = normalizeText(sub?.id);
  const subName = normalizeText(sub?.name);
  const subCat = normalizeText(sub?.category);

  if (subId && subId === token) return true;
  if (subName && subName.includes(token)) return true;

  if ((token === 'impressora' || token === 'printer' || token === 'sem impressora') && (subCat === 'printer' || subId === 'kit-imp-001')) {
    return true;
  }
  if ((token === 'monitor' || token === 'tela' || token === 'pc' || token === 'computador' || token === 'all in one' || token === 'sem monitor') && (subCat === 'monitor' || subId.startsWith('kit-monitor'))) {
    return true;
  }
  if ((token.includes('cooler') || token.includes('ventilacao') || token.includes('exaust')) && subId.includes('cool')) {
    return true;
  }
  if ((token.includes('botao') || token.includes('liga')) && subId.includes('bot')) {
    return true;
  }
  if ((token.includes('regua') || token.includes('tomada')) && subId.includes('reg')) {
    return true;
  }
  if (token.includes('cabo') && token.includes('energia') && subId.includes('cab-energia')) {
    return true;
  }
  if (token.includes('parafuso') && subId.includes('par')) {
    return true;
  }
  if (token.includes('organizador') && subId.includes('org')) {
    return true;
  }
  if ((token.includes('fio') || token.includes('conector')) && subId.includes('fio-con')) {
    return true;
  }
  if (token.includes('c14') && subId === 'kit-c14') {
    return true;
  }
  if ((token.includes('acessorio') || token.includes('eletrico')) && subCat === 'accessory') {
    return true;
  }
  return false;
}

export function applyRemovedKitItems(monitor, removedKitItemIds = [], explicitKitItems = []) {
  if (!monitor || !monitor.isKit || !Array.isArray(monitor.kitItems)) {
    return monitor;
  }
  const removedList = Array.isArray(removedKitItemIds)
    ? removedKitItemIds
    : typeof removedKitItemIds === 'string' && removedKitItemIds.trim()
    ? removedKitItemIds.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  const explicitList = Array.isArray(explicitKitItems) ? explicitKitItems : [];

  const updatedKitItems = monitor.kitItems.map((sub) => {
    if (sub.paused) {
      return { ...sub, paused: true, selected: false };
    }
    const removedByToken = removedList.some((tok) => matchesKitRemovalToken(sub, tok));
    const explicitMatch = explicitList.find(
      (f) =>
        (f.id && normalizeText(f.id) === normalizeText(sub.id)) ||
        (f.name && normalizeText(f.name) === normalizeText(sub.name))
    );
    const selected = explicitMatch
      ? Boolean(explicitMatch.selected)
      : removedByToken
      ? false
      : sub.selected !== false;
    return { ...sub, selected };
  });

  const activeTotalCents = updatedKitItems
    .filter((i) => i.selected !== false && !i.paused)
    .reduce((acc, i) => acc + Math.max(0, Number(i.priceCents || 0)), 0);

  return {
    ...monitor,
    kitItems: updatedKitItems,
    priceAdjustmentCents: activeTotalCents
  };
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
  const isKitSelected = Boolean(monitor && (monitor.isKit === true || normalizeText(monitor.displayName).includes('kit')));
  let equipmentAdjustmentCents = 0;
  if (isKitSelected && Array.isArray(monitor.kitItems)) {
    equipmentAdjustmentCents = monitor.kitItems
      .filter((i) => i.selected !== false && !i.paused)
      .reduce((acc, i) => acc + Math.max(0, Number(i.priceCents || 0)), 0);
  } else if (isKitSelected) {
    equipmentAdjustmentCents = Math.max(0, Number(monitor?.priceAdjustmentCents || 0));
  }
  const assemblyCents = isKitSelected && includeAssemblyService ? ASSEMBLY_SERVICE_PRICE_CENTS : 0;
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

  lines.push('## 3. Modalidades no Configurador (Etapa 3): Apenas Gabinete vs Gabinete + Kit de Montagem');
  lines.push(
    '- **OPÇÃO A — Quero APENAS o Gabinete (Furação Grátis + R$ 0,00):** Cliente já possui ou comprará tela, impressora e leitor à parte. Selecionar qualquer monitor homologado nesta etapa soma **+ R$ 0,00** (recebe apenas a usinagem CNC exata no chassi MDF — **NÃO acompanha monitor/PC/impressora**).',
    '- **OPÇÃO B — Quero Gabinete + Kit de Montagem (Vai tudo DESMONTADO por padrão):** Inclui gabinete + hardware ativo do Kit. Por padrão, todo kit é enviado **DESMONTADO** em caixas lacradas com parafusos e manual (`Montar por Conta Própria: R$ 0,00`). Se o cliente quiser receber **100% Montado, Cabeado e Testado em Bancada (Plug & Play)**, deve contratar o serviço opcional de **Montagem Completa de Fábrica (+ R$ 999,00)**.',
    '- **Personalização Peça a Peça:** O cliente pode remover ou manter itens individuais dentro do kit (ex: remover a impressora térmica). Quando desmarca monitor ou impressora do kit, escolhe o modelo próprio apenas para recorte CNC grátis (+ R$ 0,00).'
  );
  lines.push('');

  lines.push('### Kits de Hardware e Recortes CNC Homologados');
  for (const mon of monitors) {
    const isKit = Boolean(mon.isKit);
    const val = isKit && Array.isArray(mon.kitItems)
      ? mon.kitItems.filter((i) => i.selected !== false && !i.paused).reduce((acc, i) => acc + Math.max(0, Number(i.priceCents || 0)), 0)
      : Number(mon.priceAdjustmentCents || 0);
    lines.push(
      `- **${mon.displayName}** (\`${mon.id}\`)${isKit ? ' [KIT DE MONTAGEM — VAI DESMONTADO]' : ' [APENAS RECORTE CNC — NÃO INCLUI TELA]'}: ${val > 0 ? `+ ${formatBrlFromCents(val)}` : 'Furação CNC inclusa (R$ 0,00 — cliente fornece equipamento)'}`
    );
    if (isKit && Array.isArray(mon.kitItems) && mon.kitItems.length > 0) {
      lines.push(
        `  - Peças individuais: ${mon.kitItems.map((i) => `${i.name} [${i.id}]: ${i.paused ? 'INDISPONÍVEL/SEM ESTOQUE' : formatBrlFromCents(i.priceCents || 0)}`).join(' | ')}`
      );
    }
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
  const activeModels = (catalog.cabinetModels || []).filter((m) => m.active !== false);
  if (activeModels.length === 0) {
    return { ok: false, liveVerified: false, erro: 'Catálogo ao vivo sem modelos ativos.' };
  }
  const white = findMatchingColor(catalog.colors, 'branco');
  const normFilter = normalizeText(filtroModelo);

  const combinedAuthorizedCents = new Set([0, ASSEMBLY_SERVICE_PRICE_CENTS, 15000, 85000]);
  const kitsList = catalog.monitors.filter((m) => m.active !== false && Boolean(m.isKit));
  const cutoutMonitorsList = catalog.monitors.filter((m) => m.active !== false && !m.isKit);

  const models = activeModels
    .filter((m) => !normFilter || normalizeText(`${m.name} ${m.slug} ${m.description}`).includes(normFilter))
    .map((m) => {
      const b = calculateUnitBreakdownFromCatalog({ model: m, color: white });
      const paramId = m.id?.startsWith('cabinet-') ? m.id : canonicalizeModelParam(m.slug || m.name);

      for (const col of (catalog.colors || []).filter((c) => c.active !== false)) {
        const cb = calculateUnitBreakdownFromCatalog({ model: m, color: col });
        combinedAuthorizedCents.add(cb.unitPixCents);
        combinedAuthorizedCents.add(cb.card1xTotalCents);
        combinedAuthorizedCents.add(cb.card10xTotalCents);
        combinedAuthorizedCents.add(cb.card10xInstallmentCents);

        for (const kit of kitsList) {
          const kbDisassembled = calculateUnitBreakdownFromCatalog({ model: m, color: col, monitor: kit, includeAssemblyService: false });
          combinedAuthorizedCents.add(kbDisassembled.unitPixCents);
          combinedAuthorizedCents.add(kbDisassembled.card1xTotalCents);
          combinedAuthorizedCents.add(kbDisassembled.card10xTotalCents);
          combinedAuthorizedCents.add(kbDisassembled.card10xInstallmentCents);

          const kbAssembled = calculateUnitBreakdownFromCatalog({ model: m, color: col, monitor: kit, includeAssemblyService: true });
          combinedAuthorizedCents.add(kbAssembled.unitPixCents);
          combinedAuthorizedCents.add(kbAssembled.card1xTotalCents);
          combinedAuthorizedCents.add(kbAssembled.card10xTotalCents);
          combinedAuthorizedCents.add(kbAssembled.card10xInstallmentCents);
        }
      }

      return {
        id: m.id,
        slug: paramId,
        nome: m.name,
        descricao: m.description,
        pix_valor_cents: b.unitPixCents,
        pix_valor_formatado: formatBrlFromCents(b.unitPixCents),
        cartao_1x_cents: b.card1xTotalCents,
        cartao_1x_formatado: formatBrlFromCents(b.card1xTotalCents),
        cartao_10x_total_cents: b.card10xTotalCents,
        cartao_10x_total_formatado: formatBrlFromCents(b.card10xTotalCents),
        cartao_10x_parcela_cents: b.card10xInstallmentCents,
        cartao_10x_parcela_formatado: `10x de ${formatBrlFromCents(b.card10xInstallmentCents)}`,
        dimensoes_mm: m.dimensions || null,
        link_configurador: buildConfiguratorUrl({ baseUrl: cleanBase, modelQuery: paramId, colorQuery: 'color-white' })
      };
    });

  return {
    ok: true,
    liveVerified: true,
    fonte: catalog.source,
    site_configurador: `${cleanBase}/monte-seu-totem?modelo=cabinet-wall&etapa=1&cor=color-white`,
    fluxo_configurador_etapas: [
      'Etapa 1 (Formato): Parede, Balcão ou Piso em MDF 15mm MaDeFibra BP CNC.',
      'Etapa 2 (Acabamento): Branco TX (incluso), Preto TX ou Black & White.',
      'Etapa 3A (Apenas Gabinete): Furação CNC Grátis (+ R$ 0,00). O cliente informa monitor/impressora/leitor só para usinagem — NÃO acompanha eletrônicos.',
      'Etapa 3B (Gabinete + Kit de Montagem): Hardware incluso, VAI DESMONTADO por padrão (+ R$ 0,00 mão de obra). Montagem completa de fábrica (Plug & Play) é opcional por + R$ 999,00. Qualquer peça do kit pode ser removida individualmente.',
      'Etapa 4 (Impressora): Tectoy Q4 / Epson TM-T20 (berço grátis). Fora do padrão: taxa R$ 150,00 (Bematech MP4200HS incompatível).',
      'Etapa 5 (Leitor 2D): Gabinete liso ou janela com acrílico cristal (+ R$ 0,00).'
    ],
    modelos: models,
    cores: catalog.colors
      .filter((c) => c.active !== false)
      .map((c) => ({
        id: c.id,
        slug: c.slug,
        nome: c.name,
        acrescimo_cents: Number(c.priceAdjustmentCents || 0),
        acrescimo_formatado: Number(c.priceAdjustmentCents || 0) > 0
          ? `+ ${formatBrlFromCents(c.priceAdjustmentCents)}`
          : 'Incluso (R$ 0,00)'
      })),
    kits_de_hardware_completos: kitsList.map((m) => {
      const kitItems = Array.isArray(m.kitItems) ? m.kitItems : [];
      const activeCents = kitItems
        .filter((i) => i.selected !== false && !i.paused)
        .reduce((acc, i) => acc + Math.max(0, Number(i.priceCents || 0)), 0);
      return {
        id: m.id,
        nome: m.displayName,
        is_kit: true,
        vai_desmontado_por_padrao: true,
        acrescimo_cents: activeCents,
        acrescimo_formatado: `+ ${formatBrlFromCents(activeCents)} (DESMONTADO — somente gabinete + peças lacradas; montagem de fábrica opcional + ${formatBrlFromCents(ASSEMBLY_SERVICE_PRICE_CENTS)})`,
        itens: kitItems.map((i) => ({
          id: i.id,
          name: i.name,
          category: i.category || 'accessory',
          priceCents: Number(i.priceCents || 0),
          priceFormatted: formatBrlFromCents(i.priceCents || 0),
          paused: Boolean(i.paused),
          pausedReason: i.pausedReason || null,
          selected: i.selected !== false
        }))
      };
    }),
    monitores_apenas_recorte_cnc_gratis: cutoutMonitorsList.slice(0, 12).map((m) => ({
      id: m.id,
      nome: m.displayName,
      is_kit: false,
      acrescimo_cents: 0,
      observacao: 'APENAS FURAÇÃO CNC GRÁTIS (R$ 0,00) — NÃO INCLUI TELA/MONITOR FÍSICO.'
    })),
    impressoras_recorte_gratis: (catalog.printers || []).filter((p) => p.active !== false).map((p) => ({
      id: p.id,
      nome: p.displayName,
      acrescimo_cents: Number(p.priceAdjustmentCents || 0)
    })),
    leitores_recorte_gratis: (catalog.barcodeReaders || []).filter((r) => r.active !== false).map((r) => ({
      id: r.id,
      nome: r.displayName,
      acrescimo_cents: Number(r.priceAdjustmentCents || 0)
    })),
    servico_montagem_fabrica_cents: ASSEMBLY_SERVICE_PRICE_CENTS,
    servico_montagem_fabrica: `+ ${formatBrlFromCents(ASSEMBLY_SERVICE_PRICE_CENTS)} (Opcional exclusivo para Kits — transforma kit desmontado em totem 100% montado e testado)`,
    taxas_especiais_cnc: [
      { id: 'custom_printer_cutout', nome: 'Adaptação impressora fora do padrão', priceCents: 15000, formatted: 'R$ 150,00' },
      { id: 'custom_cnc_project', nome: 'Projeto CNC estrutural personalizado', priceCents: 85000, formatted: 'R$ 850,00' }
    ],
    valores_combinados_autorizados_cents: Array.from(combinedAuthorizedCents).sort((a, b) => a - b)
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
    liveVerified: true,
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
  cutoutMonitorQuery = '',
  printerQuery = '',
  readerQuery = '',
  purchaseMode = null,
  removedKitItemIds = [],
  kitItems = [],
  includeAssemblyService = false,
  quantity = 1,
  cep = '',
  couponCode = '',
  title = '',
  fetchImpl = fetch
} = {}) {
  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');
  const cleanRemovedList = Array.isArray(removedKitItemIds)
    ? removedKitItemIds.map((x) => String(x || '').trim()).filter(Boolean)
    : typeof removedKitItemIds === 'string' && removedKitItemIds.trim()
    ? removedKitItemIds.split(',').map((s) => s.trim()).filter(Boolean)
    : [];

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
        cutoutMonitor: cutoutMonitorQuery,
        printer: printerQuery,
        reader: readerQuery,
        purchaseMode,
        removedKitItemIds: cleanRemovedList,
        kitItems: Array.isArray(kitItems) && kitItems.length > 0 ? kitItems : undefined,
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
      // Garante que endpoints legados sem suporte a kitRemovidos/purchaseMode caiam no fallback soberano sobre /api/catalog ao vivo
      const supportsGranularPricing = Array.isArray(json?.pricing?.allowedPricesCents) && typeof json?.configuration?.isKit === 'boolean';
      if (json?.ok && json?.pricing?.unitPixCents > 0 && supportsGranularPricing) {
        return { ...json, liveVerified: true };
      }
    }
  } catch {
    // Fallback automático para rotas ao vivo já publicadas (/api/catalog + /api/shipping/quote + /api/carts/share)
  }

  // 2. Fallback soberano usando exclusivamente rotas HTTP AO VIVO do site (/api/catalog + /api/shipping/quote + /api/carts/share)
  const catalog = await fetchLiveCatalog({ baseUrl: cleanBase, fetchImpl });
  const model = findMatchingModel(catalog.cabinetModels, modelQuery);
  const color = findMatchingColor(catalog.colors, colorQuery);
  if (!model || !color) {
    return { ok: false, liveVerified: false, erro: 'Catálogo indisponível para montar configuração.' };
  }

  const rawMonitorCandidate =
    purchaseMode === 'cabinet'
      ? findOptionalItem((catalog.monitors || []).filter((m) => !m.isKit), monitorQuery, false)
      : findOptionalItem(catalog.monitors, monitorQuery, purchaseMode === 'kit');

  let monitor = rawMonitorCandidate;
  const cutoutMonitor = cutoutMonitorQuery
    ? findOptionalItem((catalog.monitors || []).filter((m) => !m.isKit), cutoutMonitorQuery, false)
    : null;

  if (monitor && Boolean(monitor.isKit)) {
    monitor = applyRemovedKitItems(monitor, cleanRemovedList, kitItems);
  }

  const printer = findOptionalItem(catalog.printers, printerQuery, false);
  const barcodeReader = findOptionalItem(catalog.barcodeReaders, readerQuery, false);
  const qty = Math.max(1, Math.min(100, Math.round(Number(quantity) || 1)));
  const isKit = Boolean(monitor && (monitor.isKit === true || normalizeText(monitor.displayName).includes('kit')));
  const includeAssembly = Boolean(isKit && includeAssemblyService);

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
  const shippingCents = bestShipping ? bestShipping.valor_cents : 0;
  const totalWithShippingPixCents = subtotalPixCents + shippingCents;
  const cardSubtotal = subtotalPixCents > 0 ? Math.ceil(subtotalPixCents / 0.95) : 0;
  const cardSubtotal10xTotal = cardSubtotal + Math.round(cardSubtotal * 0.2065);
  const cardSubtotal10x = Math.round(cardSubtotal10xTotal / 10);
  const cardTotalWithShipping1x = totalWithShippingPixCents > 0 ? Math.ceil(totalWithShippingPixCents / 0.95) : 0;
  const cardTotalWithShipping10xTotal = cardTotalWithShipping1x + Math.round(cardTotalWithShipping1x * 0.2065);
  const cardTotalWithShipping10x = Math.round(cardTotalWithShipping10xTotal / 10);

  const kitItemsList = isKit && Array.isArray(monitor?.kitItems) ? monitor.kitItems : [];
  const removedIdsResolved = kitItemsList.filter((i) => !i.paused && i.selected === false).map((i) => i.id);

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
            cutoutMonitorId: cutoutMonitor?.id || null,
            cutoutMonitorName: cutoutMonitor?.displayName || null,
            ...(isKit && kitItemsList.length > 0
              ? {
                  kitItems: kitItemsList.map((k) => ({
                    id: k.id,
                    name: k.name,
                    category: k.category,
                    selected: !k.paused && k.selected !== false
                  }))
                }
              : {}),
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

  const includedKitItems = kitItemsList.filter((i) => i.selected !== false && !i.paused);
  const removedKitItemsObj = kitItemsList.filter((i) => i.selected === false && !i.paused);
  const allowedPricesSet = new Set([
    0,
    unit.pixBasePriceCents,
    unit.colorAdjustmentCents,
    unit.equipmentAdjustmentCents,
    unit.assemblyCents,
    unit.unitPixCents,
    unit.card1xTotalCents,
    unit.card10xTotalCents,
    unit.card10xInstallmentCents,
    subtotalPixCents,
    cardSubtotal,
    cardSubtotal10xTotal,
    cardSubtotal10x,
    shippingCents,
    totalWithShippingPixCents,
    cardTotalWithShipping1x,
    cardTotalWithShipping10xTotal,
    cardTotalWithShipping10x,
    ASSEMBLY_SERVICE_PRICE_CENTS,
    ...kitItemsList.map((k) => Math.max(0, Number(k.priceCents || 0))),
    ...shippingQuotes.map((q) => Math.max(0, Number(q.valor_cents || 0)))
  ]);

  return {
    ok: true,
    liveVerified: true,
    source: `${catalog.source}_fallback`,
    configuration: {
      model: { id: model.id, slug: model.slug, name: model.name },
      color: { id: color.id, slug: color.slug, name: color.name, adjustmentCents: color.priceAdjustmentCents || 0 },
      purchaseMode: isKit ? 'kit' : 'cabinet',
      isKit,
      isCutoutOnlyMonitor: Boolean(monitor && !isKit),
      shipsDisassembled: Boolean(isKit && !includeAssembly),
      assemblyModeLabel: !isKit
        ? 'Apenas Gabinete CNC sob medida para equipamentos próprios (sem tela/eletrônicos)'
        : includeAssembly
        ? 'Kit 100% Montado, Cabeado e Testado de Fábrica (Plug & Play)'
        : 'Kit Enviado DESMONTADO em caixas lacradas (Gabinete CNC + peças para montagem própria)',
      monitorOrKit: monitor ? { id: monitor.id, name: monitor.displayName, isKit } : null,
      cutoutMonitor: cutoutMonitor ? { id: cutoutMonitor.id, name: cutoutMonitor.displayName } : null,
      printer: printer ? { id: printer.id, name: printer.displayName } : null,
      barcodeReader: barcodeReader ? { id: barcodeReader.id, name: barcodeReader.displayName } : null,
      includeAssemblyService: includeAssembly,
      quantity: qty
    },
    kitDetails: isKit
      ? {
          totalHardwareCents: unit.equipmentAdjustmentCents,
          totalHardwareFormatted: formatBrlFromCents(unit.equipmentAdjustmentCents),
          includedCount: includedKitItems.length,
          removedCount: removedKitItemsObj.length,
          includedItems: includedKitItems.map((i) => ({
            id: i.id,
            name: i.name,
            category: i.category,
            priceCents: Number(i.priceCents || 0),
            priceFormatted: formatBrlFromCents(i.priceCents || 0)
          })),
          removedItems: removedKitItemsObj.map((i) => ({
            id: i.id,
            name: i.name,
            category: i.category,
            priceCents: Number(i.priceCents || 0),
            priceFormatted: formatBrlFromCents(i.priceCents || 0)
          }))
        }
      : null,
    pricing: {
      cabinetPixCents: unit.pixBasePriceCents,
      cabinetPixFormatted: formatBrlFromCents(unit.pixBasePriceCents),
      colorAdjustmentCents: unit.colorAdjustmentCents,
      colorAdjustmentFormatted: formatBrlFromCents(unit.colorAdjustmentCents),
      kitHardwareCents: unit.equipmentAdjustmentCents,
      kitHardwareFormatted: formatBrlFromCents(unit.equipmentAdjustmentCents),
      assemblyServiceCents: unit.assemblyCents,
      assemblyServiceFormatted: formatBrlFromCents(unit.assemblyCents),
      unitPixCents: unit.unitPixCents,
      unitPixFormatted: formatBrlFromCents(unit.unitPixCents),
      subtotalPixCents,
      subtotalPixFormatted: formatBrlFromCents(subtotalPixCents),
      subtotalCard1xCents: cardSubtotal,
      subtotalCard1xFormatted: formatBrlFromCents(cardSubtotal),
      subtotalCard10xTotalCents: cardSubtotal10xTotal,
      subtotalCard10xTotalFormatted: formatBrlFromCents(cardSubtotal10xTotal),
      subtotalCard10xInstallmentCents: cardSubtotal10x,
      subtotalCard10xInstallmentFormatted: formatBrlFromCents(cardSubtotal10x),
      shippingCents,
      shippingFormatted: formatBrlFromCents(shippingCents),
      totalPixWithShippingCents: totalWithShippingPixCents,
      totalPixWithShippingFormatted: formatBrlFromCents(totalWithShippingPixCents),
      totalCard1xWithShippingCents: cardTotalWithShipping1x,
      totalCard1xWithShippingFormatted: formatBrlFromCents(cardTotalWithShipping1x),
      totalCard10xTotalWithShippingCents: cardTotalWithShipping10xTotal,
      totalCard10xTotalWithShippingFormatted: formatBrlFromCents(cardTotalWithShipping10xTotal),
      totalCard10xInstallmentCents: cardTotalWithShipping10x,
      totalCard10xInstallmentFormatted: formatBrlFromCents(cardTotalWithShipping10x),
      allowedPricesCents: Array.from(allowedPricesSet).sort((a, b) => a - b)
    },
    shippingQuotes,
    links: {
      configuratorUrl: buildConfiguratorUrl({
        baseUrl: cleanBase,
        modelQuery: model.slug || model.id,
        colorQuery: color.slug || color.id,
        step: monitor || isKit ? 6 : 3,
        purchaseMode: isKit ? 'kit' : monitor ? 'cabinet' : null,
        monitorId: monitor?.id || null,
        removedKitItemIds: removedIdsResolved,
        cutoutMonitorId: cutoutMonitor?.id || null,
        printerId: printer?.id || null,
        readerId: barcodeReader?.id || null,
        includeAssemblyService: includeAssembly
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

  let monitor = findOptionalItem(catalog.monitors, payload?.kit_ou_monitor || payload?.monitorId, true);
  const cutoutMonitor = payload?.monitor_para_recorte || payload?.cutoutMonitorId
    ? findOptionalItem((catalog.monitors || []).filter((m) => !m.isKit), payload?.monitor_para_recorte || payload?.cutoutMonitorId, false)
    : null;
  const removedList = Array.isArray(payload?.itens_removidos_do_kit)
    ? payload.itens_removidos_do_kit
    : Array.isArray(payload?.removedKitItemIds)
    ? payload.removedKitItemIds
    : [];
  if (monitor && Boolean(monitor.isKit) && removedList.length > 0) {
    monitor = applyRemovedKitItems(monitor, removedList);
  }
  const printer = findOptionalItem(catalog.printers, payload?.impressora || payload?.printerId, false);
  const reader = findOptionalItem(catalog.barcodeReaders, payload?.leitor || payload?.readerId, false);
  const quantity = Math.max(1, Math.min(100, Math.round(Number(payload?.quantidade || payload?.quantity) || 1)));
  const isKitOrder = Boolean(monitor && monitor.isKit);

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
        cutoutMonitorId: cutoutMonitor?.id || null,
        cutoutMonitorName: cutoutMonitor?.displayName || null,
        ...(isKitOrder && Array.isArray(monitor?.kitItems)
          ? {
              kitItems: monitor.kitItems.map((k) => ({
                id: k.id,
                selected: !k.paused && k.selected !== false
              }))
            }
          : {}),
        printerId: printer?.id || null,
        readerId: reader?.id || null,
        includeAssemblyService: Boolean(isKitOrder && payload?.incluir_montagem),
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
      if (conciergeRes.ok && json?.ok) return { ...json, liveVerified: true };
      return { ok: false, liveVerified: false, erro: json?.error || `HTTP ${conciergeRes.status} ao gerar pedido.` };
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
    StructuredLogger.error({
      subsystem: SUBSYSTEMS.AUTOMATION_AI,
      code: 'TOTEM_PRO_CREATE_ORDER_FAILED',
      message: `[TotemPro] Falha HTTP ${res.status} ao criar pedido no checkout Totem Pro: ${data?.error || 'erro desconhecido'}`,
      httpStatus: res.status
    });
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
    liveVerified: true,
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
      if (res.ok && json?.ok) return { ...json, liveVerified: true };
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
        liveVerified: true,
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

/**
 * Pré-cadastra ou atualiza cliente + endereço na base oficial do Totem Pro (totem.xpointsolucoes.com.br).
 */
export async function upsertTotemCustomer({
  baseUrl = DEFAULT_TOTEM_SITE_URL,
  apiKey = DEFAULT_TOTEM_API_KEY,
  cliente = {},
  endereco = null,
  cep = '',
  fetchImpl = fetch
} = {}) {
  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');
  const cleanCep = String(endereco?.cep || cep || '').replace(/\D/g, '');
  const cleanDoc = String(cliente?.cpf_cnpj || cliente?.document || '').replace(/\D/g, '');

  const payload = {
    action: 'upsert_customer',
    customer: {
      name: String(cliente?.nome || cliente?.name || '').trim(),
      email: String(cliente?.email || '').trim().toLowerCase(),
      whatsapp: String(cliente?.whatsapp || '').trim(),
      document: cleanDoc,
      personType: cleanDoc.length === 14 ? 'company' : (cliente?.personType || 'individual')
    },
    ...(endereco || cleanCep.length === 8
      ? {
          deliveryAddress: {
            cep: cleanCep,
            street: String(endereco?.rua || endereco?.street || '').trim(),
            number: String(endereco?.numero || endereco?.number || '').trim(),
            complement: String(endereco?.complemento || endereco?.complement || '').trim(),
            neighborhood: String(endereco?.bairro || endereco?.neighborhood || '').trim(),
            city: String(endereco?.cidade || endereco?.city || '').trim(),
            state: String(endereco?.estado || endereco?.state || '').trim().toUpperCase().slice(0, 2)
          },
          cep: cleanCep
        }
      : {})
  };

  try {
    const res = await fetchImpl(`${cleanBase}/api/integrations/ai-concierge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12000)
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json?.ok) {
      return { ...json, liveVerified: true };
    }
    StructuredLogger.warn({
      subsystem: SUBSYSTEMS.AUTOMATION_AI,
      code: 'TOTEM_PRO_UPSERT_CUSTOMER_HTTP_ERROR',
      message: `[TotemPro] HTTP ${res.status} ao pré-cadastrar cliente no Totem Pro: ${json?.error || 'falha'}`,
      httpStatus: res.status
    });
    return {
      ok: false,
      liveVerified: false,
      erro: json?.error || `HTTP ${res.status} ao pré-cadastrar cliente no Totem Pro.`
    };
  } catch (err) {
    StructuredLogger.warn({
      subsystem: SUBSYSTEMS.AUTOMATION_AI,
      code: 'TOTEM_PRO_UPSERT_CUSTOMER_NETWORK_ERROR',
      message: `[TotemPro] Falha de conexão ao pré-cadastrar cliente no Totem Pro: ${err?.message || err}`
    });
    return {
      ok: false,
      liveVerified: false,
      erro: `Falha de conexão ao pré-cadastrar cliente no Totem Pro: ${err?.message || err}`
    };
  }
}

/**
 * Monta um carrinho pronto multi-item na plataforma oficial Totem Pro (totem.xpointsolucoes.com.br)
 * com pré-preenchimento opcional de dados do cliente, endereço, frete e método de pagamento.
 */
export async function createSharedCartTotem({
  baseUrl = DEFAULT_TOTEM_SITE_URL,
  apiKey = DEFAULT_TOTEM_API_KEY,
  itens = null,
  modelo = '',
  cor = 'branco',
  modalidade = null,
  kit_ou_monitor = '',
  monitor_para_recorte = '',
  itens_removidos_do_kit = [],
  impressora = '',
  leitor = '',
  incluir_montagem = false,
  quantidade = 1,
  cep = '',
  cupom = '',
  titulo = '',
  cliente = null,
  endereco = null,
  metodo_pagamento = null,
  shipping_option_id = '',
  observacoes = '',
  fetchImpl = fetch
} = {}) {
  const cleanBase = String(baseUrl || DEFAULT_TOTEM_SITE_URL).replace(/\/+$/, '');
  const rawItemsInput = Array.isArray(itens) && itens.length > 0
    ? itens
    : [
        {
          modelo: modelo || 'parede',
          cor: cor || 'branco',
          modalidade,
          kit_ou_monitor,
          monitor_para_recorte,
          itens_removidos_do_kit,
          impressora,
          leitor,
          incluir_montagem,
          quantidade
        }
      ];

  const mappedItems = rawItemsInput.map((it) => ({
    model: it.modelo || it.model || it.modelQuery || 'parede',
    color: it.cor || it.color || it.colorQuery || 'branco',
    purchaseMode: it.modalidade || it.purchaseMode || null,
    monitor: it.kit_ou_monitor || it.monitor || it.monitorQuery || '',
    cutoutMonitor: it.monitor_para_recorte || it.cutoutMonitor || '',
    removedKitItemIds: Array.isArray(it.itens_removidos_do_kit)
      ? it.itens_removidos_do_kit
      : Array.isArray(it.removedKitItemIds)
      ? it.removedKitItemIds
      : undefined,
    printer: it.impressora || it.printer || '',
    reader: it.leitor || it.reader || '',
    includeAssemblyService: Boolean(it.incluir_montagem ?? it.includeAssemblyService),
    quantity: Math.max(1, Math.min(100, Math.round(Number(it.quantidade || it.quantity) || 1)))
  }));

  const cleanDoc = String(cliente?.cpf_cnpj || cliente?.document || '').replace(/\D/g, '');
  const cleanCep = String(endereco?.cep || cep || '').replace(/\D/g, '');
  const hasCustomer = Boolean(
    cliente && (cliente.nome || cliente.name || cliente.email || cliente.whatsapp || cleanDoc)
  );

  const conciergePayload = {
    action: 'create_shared_cart',
    items: mappedItems.map((m) => ({
      modelQuery: m.model,
      colorQuery: m.color,
      purchaseMode: m.purchaseMode,
      monitorQuery: m.monitor,
      cutoutMonitorQuery: m.cutoutMonitor,
      removedKitItemIds: m.removedKitItemIds,
      printerQuery: m.printer,
      readerQuery: m.reader,
      includeAssemblyService: m.includeAssemblyService,
      quantity: m.quantity
    })),
    cep: cleanCep || undefined,
    couponCode: cupom || undefined,
    title: titulo || undefined,
    shippingOptionId: shipping_option_id || undefined,
    paymentMethod: metodo_pagamento === 'credit_card' ? 'credit_card' : metodo_pagamento === 'pix' ? 'pix' : undefined,
    notes: observacoes || undefined,
    ...(hasCustomer
      ? {
          customer: {
            name: String(cliente.nome || cliente.name || '').trim(),
            email: String(cliente.email || '').trim().toLowerCase(),
            whatsapp: String(cliente.whatsapp || '').trim(),
            document: cleanDoc,
            personType: cleanDoc.length === 14 ? 'company' : (cliente.personType || 'individual')
          }
        }
      : {}),
    ...(endereco || cleanCep.length === 8
      ? {
          deliveryAddress: {
            cep: cleanCep,
            street: String(endereco?.rua || endereco?.street || '').trim(),
            number: String(endereco?.numero || endereco?.number || '').trim(),
            complement: String(endereco?.complemento || endereco?.complement || '').trim(),
            neighborhood: String(endereco?.bairro || endereco?.neighborhood || '').trim(),
            city: String(endereco?.cidade || endereco?.city || '').trim(),
            state: String(endereco?.estado || endereco?.state || '').trim().toUpperCase().slice(0, 2)
          }
        }
      : {})
  };

  try {
    const res = await fetchImpl(`${cleanBase}/api/integrations/ai-concierge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify(conciergePayload),
      signal: AbortSignal.timeout(15000)
    });

    if (res.status !== 400 && res.status !== 404) {
      const json = await res.json().catch(() => ({}));
      if (res.ok && json?.ok) {
        return { ...json, liveVerified: true };
      }
      return {
        ok: false,
        liveVerified: false,
        erro: json?.error || `HTTP ${res.status} ao montar carrinho pronto no Totem Pro.`
      };
    }

    // Fallback limpo caso o deploy do Concierge novo ainda não tenha ido ao ar (usa quoteTotemAndShare para 1 item)
    if (mappedItems.length === 1) {
      const single = mappedItems[0];
      const fallbackQuote = await quoteTotemAndShare({
        baseUrl: cleanBase,
        apiKey,
        modelQuery: single.model,
        colorQuery: single.color,
        purchaseMode: single.purchaseMode,
        monitorQuery: single.monitor,
        cutoutMonitorQuery: single.cutoutMonitor,
        removedKitItemIds: single.removedKitItemIds || [],
        printerQuery: single.printer,
        readerQuery: single.reader,
        includeAssemblyService: single.includeAssemblyService,
        quantity: single.quantity,
        cep: cleanCep,
        couponCode: cupom,
        title: titulo,
        fetchImpl
      });
      if (fallbackQuote?.ok) {
        return {
          ...fallbackQuote,
          shareCode: fallbackQuote.links?.shareCode || null,
          shareUrl: fallbackQuote.links?.shareUrl || null,
          checkoutUrl: fallbackQuote.links?.shareCode
            ? `${cleanBase}/checkout?montagem=${encodeURIComponent(fallbackQuote.links.shareCode)}`
            : fallbackQuote.links?.shareUrl || null,
          items: [
            {
              modelId: fallbackQuote.configuration?.model?.id,
              modelName: fallbackQuote.configuration?.model?.name,
              colorId: fallbackQuote.configuration?.color?.id,
              colorName: fallbackQuote.configuration?.color?.name,
              isKit: fallbackQuote.configuration?.isKit,
              monitorName: fallbackQuote.configuration?.monitorOrKit?.name || null,
              cutoutMonitorName: fallbackQuote.configuration?.cutoutMonitor?.name || null,
              printerName: fallbackQuote.configuration?.printer?.name || null,
              readerName: fallbackQuote.configuration?.barcodeReader?.name || null,
              includeAssemblyService: fallbackQuote.configuration?.includeAssemblyService,
              quantity: fallbackQuote.configuration?.quantity || 1,
              unitPixCents: fallbackQuote.pricing?.unitPixCents,
              unitPixFormatted: fallbackQuote.pricing?.unitPixFormatted,
              subtotalPixCents: fallbackQuote.pricing?.subtotalPixCents,
              subtotalPixFormatted: fallbackQuote.pricing?.subtotalPixFormatted
            }
          ],
          customerPreRegistered: false,
          liveVerified: fallbackQuote.liveVerified !== false
        };
      }
    }

    return {
      ok: false,
      liveVerified: false,
      erro: 'Endpoint de carrinho multi-item aguardando publicação em totem.xpointsolucoes.com.br.'
    };
  } catch (err) {
    StructuredLogger.warn({
      subsystem: SUBSYSTEMS.AUTOMATION_AI,
      code: 'TOTEM_PRO_SHARED_CART_ERROR',
      message: `[TotemPro] Falha ao montar carrinho pronto no Totem Pro: ${err?.message || err}`
    });
    return {
      ok: false,
      liveVerified: false,
      erro: `Falha ao montar carrinho pronto no Totem Pro: ${err?.message || err}`
    };
  }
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
