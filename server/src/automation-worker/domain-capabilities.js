export const FOOD_DOMAIN_ENDPOINTS = ['cardapio', 'adicionais', 'pedido', 'pix', 'status'];
export const ALL_FOOD_FALLBACK_ENDPOINTS = [
  'cardapio',
  'adicionais',
  'cep',
  'cliente',
  'cadastro',
  'pix',
  'pedido',
  'status'
];

export function normalizeBusinessCategory(companySettings = {}) {
  return String(companySettings?.selectedCategory || '').trim().toLowerCase();
}

export function isExplicitNonFoodCategory(companySettings = {}) {
  const category = normalizeBusinessCategory(companySettings);
  return Boolean(category && category !== 'gastronomia');
}

/**
 * Resolves strict per-tenant / per-bot domain capabilities so non-gastronomy
 * tenants (software, clinic, retail, B2B) and general CRM bots never inherit
 * restaurant menu/order instructions, GastroFood tools, or hardcoded URLs.
 */
export function resolveBotDomainCapabilities({
  botSettings = null,
  companySettings = null,
  specialistRole = 'unified'
} = {}) {
  const cs = companySettings && typeof companySettings === 'object' ? companySettings : {};
  const bs = botSettings && typeof botSettings === 'object' ? botSettings : {};
  const category = normalizeBusinessCategory(cs);
  const nonFoodCategory = isExplicitNonFoodCategory(cs);

  const rawLinkCardapio = String(cs.link_cardapio || '').replace(/\/+$/, '').trim();
  const rawCardapioJsonUrl = String(bs.cardapio_json_url || cs.cardapio_json_url || '').trim();

  const hasFoodTenantSignals = !nonFoodCategory && (
    category === 'gastronomia' ||
    Boolean(rawLinkCardapio) ||
    Boolean(rawCardapioJsonUrl)
  );

  const rawEndpoints = Array.isArray(bs.enabled_endpoints)
    ? bs.enabled_endpoints.map((ep) => String(ep || '').trim()).filter(Boolean)
    : (hasFoodTenantSignals ? [...ALL_FOOD_FALLBACK_ENDPOINTS] : []);

  const effectiveEnabledEndpoints = nonFoodCategory
    ? rawEndpoints.filter((ep) => !FOOD_DOMAIN_ENDPOINTS.includes(ep))
    : rawEndpoints;

  const hasMenuEndpoint =
    effectiveEnabledEndpoints.includes('cardapio') ||
    effectiveEnabledEndpoints.includes('adicionais');
  const hasOrderEndpoint = effectiveEnabledEndpoints.includes('pedido');
  const hasOrderStatusEndpoint = effectiveEnabledEndpoints.includes('status');

  const allowFoodMenuPrompt = !nonFoodCategory && (
    hasMenuEndpoint ||
    specialistRole === 'menu' ||
    specialistRole === 'order' ||
    (specialistRole === 'unified' && (hasMenuEndpoint || hasOrderEndpoint))
  );

  const allowOrderStateMachine = !nonFoodCategory && (
    hasOrderEndpoint ||
    specialistRole === 'order' ||
    (specialistRole === 'unified' && hasOrderEndpoint)
  );

  const allowOrderTrackingGuidelines = !nonFoodCategory && (
    hasOrderEndpoint ||
    hasOrderStatusEndpoint ||
    specialistRole === 'order' ||
    specialistRole === 'status' ||
    category === 'gastronomia'
  );

  const effectiveLinkCardapio = (
    !nonFoodCategory &&
    rawLinkCardapio &&
    (allowFoodMenuPrompt || specialistRole === 'reception' || category === 'gastronomia')
  )
    ? rawLinkCardapio
    : '';

  const allowRealtimeOrderDraft = !nonFoodCategory && (
    bs.id === 'd233db28-cf3a-494b-91f9-f0e258e6bb88' ||
    specialistRole === 'order' ||
    hasOrderEndpoint
  );

  return {
    category,
    isExplicitNonFoodCategory: nonFoodCategory,
    hasFoodTenantSignals,
    effectiveEnabledEndpoints,
    allowFoodMenuPrompt,
    allowOrderStateMachine,
    allowOrderTrackingGuidelines,
    allowRealtimeOrderDraft,
    effectiveLinkCardapio,
    shouldSyncCardapio: !nonFoodCategory && Boolean(rawLinkCardapio && String(cs.cardapio_json_url || '').trim()),
    shouldExcludeGastrofoodAutoHealRag: nonFoodCategory || (!hasFoodTenantSignals && !hasMenuEndpoint && !hasOrderEndpoint)
  };
}
