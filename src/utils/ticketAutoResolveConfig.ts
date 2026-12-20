import type {
  CompanyDomainContext,
  InboxTicketAutoResolveMode,
  InboxTicketAutoResolveOverride,
  TicketAutoResolveConfig,
  TicketAutoResolvePreset
} from '../types/ticketAutoResolve.ts';

export const QUICK_INACTIVITY_MINUTE_CHIPS: readonly number[] = [5, 10, 15, 30, 60, 120];
export const QUICK_HUMAN_INACTIVITY_MINUTE_CHIPS: readonly number[] = [15, 30, 45, 60, 120];
export const QUICK_PIX_GRACE_MINUTE_CHIPS: readonly number[] = [15, 25, 35, 45, 60];

export const MIN_AUTO_RESOLVE_MINUTES = 1;
export const MAX_AUTO_RESOLVE_MINUTES = 1440;

const VALID_PRESETS = new Set<TicketAutoResolvePreset>([
  'fast_food',
  'b2b_commercial',
  'topic_only',
  'custom'
]);

const VALID_INBOX_MODES = new Set<InboxTicketAutoResolveMode>([
  'inherit',
  'custom',
  'disabled'
]);

const B2B_NON_FOOD_KEYWORDS_REGEX =
  /\b(x-?point|solu[cç][oõ]es|tecnologia|software|saas|sistemas|automac[aã]o|totem|consultoria|ag[eê]ncia|imobili[aá]ria|cl[ií]nica|advocacia|contabilidade|b2b|corporativo|comercial)\b/i;

const FOOD_KEYWORDS_REGEX =
  /\b(burguer|burger|pizza|pizzaria|sushi|grill|churras|lanches|restaurante|delivery|food|camar[aã]o|frigideira|pesqueiro|acai|a[cç]a[ií]|padaria|confeitaria|bar|bistr[oô]|hamburgueria)\b/i;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function toBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

export function clampAutoResolveMinutes(
  value: unknown,
  fallback: number,
  min = MIN_AUTO_RESOLVE_MINUTES,
  max = MAX_AUTO_RESOLVE_MINUTES
): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) {
    return Math.min(max, Math.max(min, Math.round(fallback)));
  }
  return Math.min(max, Math.max(min, Math.round(numeric)));
}

/**
 * Infere o preset padrão ideal para empresas que ainda não salvaram
 * explicitamente `companies.settings.ticket_auto_resolve`, espelhando 100%
 * os sinais de `domain-capabilities.js` (`selectedCategory`, `totem_pro_enabled`,
 * `siteUrl`/`documentationLink`/`totem_site_url`, `link_cardapio`/`cardapio_json_url`).
 */
export function inferDefaultPresetForCompany(
  companyMeta?: CompanyDomainContext | null
): 'fast_food' | 'b2b_commercial' {
  if (!companyMeta) return 'fast_food';

  const settings = isPlainRecord(companyMeta.settings) ? companyMeta.settings : null;
  const selectedCategory = String(settings?.selectedCategory || '')
    .trim()
    .toLowerCase();
  const isExplicitNonFoodCategory = Boolean(
    selectedCategory && selectedCategory !== 'gastronomia'
  );

  const totemExplicitUrl = String(settings?.totem_site_url || '')
    .replace(/\/+$/, '')
    .trim();
  const institutionalSiteUrl = String(
    settings?.siteUrl || settings?.documentationLink || ''
  )
    .replace(/\/+$/, '')
    .trim();
  const hasTotemOrXpointSignal =
    Boolean(settings?.totem_pro_enabled) ||
    /totem\.xpoint|xpointsolucoes/i.test(totemExplicitUrl) ||
    /totem\.xpoint|xpointsolucoes/i.test(institutionalSiteUrl);

  if (isExplicitNonFoodCategory || hasTotemOrXpointSignal) {
    return 'b2b_commercial';
  }

  const rawLinkCardapio = String(settings?.link_cardapio || '')
    .replace(/\/+$/, '')
    .trim();
  const rawCardapioJsonUrl = String(settings?.cardapio_json_url || '').trim();
  const hasFoodTenantSignals =
    selectedCategory === 'gastronomia' ||
    Boolean(rawLinkCardapio) ||
    Boolean(rawCardapioJsonUrl);

  if (hasFoodTenantSignals) {
    return 'fast_food';
  }

  const rawCategory = [
    companyMeta.category,
    companyMeta.businessType,
    typeof settings?.business_category === 'string' ? settings.business_category : '',
    typeof settings?.segment === 'string' ? settings.segment : '',
    typeof settings?.industry === 'string' ? settings.industry : ''
  ]
    .filter(Boolean)
    .join(' ');

  const companyName = String(companyMeta.name || '').trim();
  const combined = `${companyName} ${rawCategory}`.trim();

  if (!combined) return 'fast_food';
  if (FOOD_KEYWORDS_REGEX.test(combined) && !/\bx-?point\b/i.test(companyName)) {
    return 'fast_food';
  }
  if (B2B_NON_FOOD_KEYWORDS_REGEX.test(combined)) {
    return 'b2b_commercial';
  }
  return 'fast_food';
}

export function normalizeInboxOverride(
  raw: unknown,
  fallbackInactivityMinutes = 15
): InboxTicketAutoResolveOverride {
  if (!isPlainRecord(raw)) {
    return { mode: 'inherit' };
  }

  const rawMode = String(raw.mode || 'inherit').trim() as InboxTicketAutoResolveMode;
  const mode: InboxTicketAutoResolveMode = VALID_INBOX_MODES.has(rawMode) ? rawMode : 'inherit';

  if (mode === 'inherit' || mode === 'disabled') {
    return { mode };
  }

  const normalized: InboxTicketAutoResolveOverride = {
    mode: 'custom',
    topic_completion_enabled: toBoolean(raw.topic_completion_enabled, true),
    inactivity_enabled: toBoolean(raw.inactivity_enabled, true),
    inactivity_minutes: clampAutoResolveMinutes(
      raw.inactivity_minutes,
      fallbackInactivityMinutes
    ),
    apply_inactivity_to_human_replies: toBoolean(raw.apply_inactivity_to_human_replies, false),
    human_inactivity_minutes: clampAutoResolveMinutes(raw.human_inactivity_minutes, 45)
  };

  return normalized;
}

export function normalizeInboxOverridesMap(
  rawMap: unknown,
  fallbackInactivityMinutes = 15
): Record<string, InboxTicketAutoResolveOverride> {
  if (!isPlainRecord(rawMap)) return {};
  const result: Record<string, InboxTicketAutoResolveOverride> = {};

  for (const [instanceId, overrideVal] of Object.entries(rawMap)) {
    const cleanId = String(instanceId || '').trim();
    if (!cleanId) continue;
    const normalized = normalizeInboxOverride(overrideVal, fallbackInactivityMinutes);
    result[cleanId] = normalized;
  }

  return result;
}

/**
 * Detecta se a combinação de regras A + B corresponde exatamente a um dos 3 presets
 * de segmento SaaS, retornando `'custom'` caso contrário.
 */
export function detectMatchingPreset(
  cfg: Pick<
    TicketAutoResolveConfig,
    | 'topic_completion_enabled'
    | 'resolve_closed_store_ack'
    | 'resolve_farewell_and_thanks'
    | 'resolve_on_pdv_order_completed'
    | 'inactivity_enabled'
    | 'inactivity_minutes'
  >
): TicketAutoResolvePreset {
  const allTopicSignalsOn =
    cfg.topic_completion_enabled === true &&
    cfg.resolve_closed_store_ack === true &&
    cfg.resolve_farewell_and_thanks === true;

  if (
    allTopicSignalsOn &&
    cfg.resolve_on_pdv_order_completed === true &&
    cfg.inactivity_enabled === true &&
    cfg.inactivity_minutes === 15
  ) {
    return 'fast_food';
  }

  if (
    allTopicSignalsOn &&
    cfg.resolve_on_pdv_order_completed === false &&
    cfg.inactivity_enabled === true &&
    cfg.inactivity_minutes === 60
  ) {
    return 'b2b_commercial';
  }

  if (cfg.topic_completion_enabled === true && cfg.inactivity_enabled === false) {
    return 'topic_only';
  }

  return 'custom';
}

/**
 * Constrói uma configuração completa a partir de um preset de 1 clique,
 * preservando travas de segurança e `inbox_overrides` existentes.
 */
export function buildPresetTicketAutoResolveConfig(
  preset: TicketAutoResolvePreset,
  current?: Partial<TicketAutoResolveConfig> | null
): TicketAutoResolveConfig {
  const baseSafety = {
    enabled: toBoolean(current?.enabled, true),
    apply_inactivity_to_human_replies: toBoolean(
      current?.apply_inactivity_to_human_replies,
      false
    ),
    human_inactivity_minutes: clampAutoResolveMinutes(current?.human_inactivity_minutes, 45),
    pix_grace_minutes: clampAutoResolveMinutes(current?.pix_grace_minutes, 35),
    protect_human_handoff: toBoolean(current?.protect_human_handoff, true),
    protect_delivery_bridge: toBoolean(current?.protect_delivery_bridge, true),
    protect_post_delivery_issues: toBoolean(current?.protect_post_delivery_issues, true),
    unpause_ai_on_resolve: toBoolean(current?.unpause_ai_on_resolve, true),
    log_system_message: toBoolean(current?.log_system_message, true)
  };

  if (preset === 'fast_food') {
    return {
      ...baseSafety,
      preset: 'fast_food',
      topic_completion_enabled: true,
      resolve_closed_store_ack: true,
      resolve_farewell_and_thanks: true,
      resolve_on_pdv_order_completed: true,
      inactivity_enabled: true,
      inactivity_minutes: 15,
      inbox_overrides: normalizeInboxOverridesMap(current?.inbox_overrides, 15)
    };
  }

  if (preset === 'b2b_commercial') {
    return {
      ...baseSafety,
      preset: 'b2b_commercial',
      topic_completion_enabled: true,
      resolve_closed_store_ack: true,
      resolve_farewell_and_thanks: true,
      resolve_on_pdv_order_completed: false,
      inactivity_enabled: true,
      inactivity_minutes: 60,
      inbox_overrides: normalizeInboxOverridesMap(current?.inbox_overrides, 60)
    };
  }

  if (preset === 'topic_only') {
    const fallbackMinutes = clampAutoResolveMinutes(current?.inactivity_minutes, 15);
    return {
      ...baseSafety,
      preset: 'topic_only',
      topic_completion_enabled: true,
      resolve_closed_store_ack: true,
      resolve_farewell_and_thanks: true,
      resolve_on_pdv_order_completed: toBoolean(current?.resolve_on_pdv_order_completed, true),
      inactivity_enabled: false,
      inactivity_minutes: fallbackMinutes,
      inbox_overrides: normalizeInboxOverridesMap(current?.inbox_overrides, fallbackMinutes)
    };
  }

  // 'custom'
  const customMinutes = clampAutoResolveMinutes(current?.inactivity_minutes, 15);
  return {
    ...baseSafety,
    preset: 'custom',
    topic_completion_enabled: toBoolean(current?.topic_completion_enabled, true),
    resolve_closed_store_ack: toBoolean(current?.resolve_closed_store_ack, true),
    resolve_farewell_and_thanks: toBoolean(current?.resolve_farewell_and_thanks, true),
    resolve_on_pdv_order_completed: toBoolean(current?.resolve_on_pdv_order_completed, true),
    inactivity_enabled: toBoolean(current?.inactivity_enabled, true),
    inactivity_minutes: customMinutes,
    inbox_overrides: normalizeInboxOverridesMap(current?.inbox_overrides, customMinutes)
  };
}

/**
 * Normaliza qualquer objeto vindo de `companies.settings.ticket_auto_resolve`
 * garantindo tipos estritos, limites seguros e defaults inteligentes por segmento.
 */
export function normalizeTicketAutoResolveConfig(
  rawConfig: unknown,
  companyMeta?: CompanyDomainContext | null
): TicketAutoResolveConfig {
  const defaultPreset = inferDefaultPresetForCompany(companyMeta);
  const defaultBase = buildPresetTicketAutoResolveConfig(defaultPreset);

  if (!isPlainRecord(rawConfig)) {
    return defaultBase;
  }

  const inactivityMinutes = clampAutoResolveMinutes(
    rawConfig.inactivity_minutes,
    defaultBase.inactivity_minutes
  );

  const partialNormalized = {
    enabled: toBoolean(rawConfig.enabled, defaultBase.enabled),
    topic_completion_enabled: toBoolean(
      rawConfig.topic_completion_enabled,
      defaultBase.topic_completion_enabled
    ),
    resolve_closed_store_ack: toBoolean(
      rawConfig.resolve_closed_store_ack,
      defaultBase.resolve_closed_store_ack
    ),
    resolve_farewell_and_thanks: toBoolean(
      rawConfig.resolve_farewell_and_thanks,
      defaultBase.resolve_farewell_and_thanks
    ),
    resolve_on_pdv_order_completed: toBoolean(
      rawConfig.resolve_on_pdv_order_completed,
      defaultBase.resolve_on_pdv_order_completed
    ),
    inactivity_enabled: toBoolean(rawConfig.inactivity_enabled, defaultBase.inactivity_enabled),
    inactivity_minutes: inactivityMinutes,
    apply_inactivity_to_human_replies: toBoolean(
      rawConfig.apply_inactivity_to_human_replies,
      false
    ),
    human_inactivity_minutes: clampAutoResolveMinutes(rawConfig.human_inactivity_minutes, 45),
    pix_grace_minutes: clampAutoResolveMinutes(rawConfig.pix_grace_minutes, 35),
    protect_human_handoff: toBoolean(rawConfig.protect_human_handoff, true),
    protect_delivery_bridge: toBoolean(rawConfig.protect_delivery_bridge, true),
    protect_post_delivery_issues: toBoolean(rawConfig.protect_post_delivery_issues, true),
    unpause_ai_on_resolve: toBoolean(rawConfig.unpause_ai_on_resolve, true),
    log_system_message: toBoolean(rawConfig.log_system_message, true),
    inbox_overrides: normalizeInboxOverridesMap(rawConfig.inbox_overrides, inactivityMinutes)
  };

  const rawPreset = String(rawConfig.preset || '').trim() as TicketAutoResolvePreset;
  const detectedPreset = detectMatchingPreset(partialNormalized);
  const preset: TicketAutoResolvePreset =
    rawPreset === 'custom'
      ? 'custom'
      : VALID_PRESETS.has(rawPreset) && rawPreset === detectedPreset
        ? rawPreset
        : detectedPreset;

  return {
    ...partialNormalized,
    preset
  };
}

/**
 * Aplica edição manual nos campos de `TicketAutoResolveConfig`,
 * recalculando automaticamente o `preset` (mudando para `'custom'` quando diverge).
 */
export function applyTicketAutoResolvePatch(
  current: TicketAutoResolveConfig,
  patch: Partial<TicketAutoResolveConfig>
): TicketAutoResolveConfig {
  const merged: TicketAutoResolveConfig = {
    ...current,
    ...patch,
    inactivity_minutes: clampAutoResolveMinutes(
      patch.inactivity_minutes ?? current.inactivity_minutes,
      current.inactivity_minutes
    ),
    human_inactivity_minutes: clampAutoResolveMinutes(
      patch.human_inactivity_minutes ?? current.human_inactivity_minutes,
      current.human_inactivity_minutes
    ),
    pix_grace_minutes: clampAutoResolveMinutes(
      patch.pix_grace_minutes ?? current.pix_grace_minutes,
      current.pix_grace_minutes
    ),
    inbox_overrides: normalizeInboxOverridesMap(
      patch.inbox_overrides ?? current.inbox_overrides,
      clampAutoResolveMinutes(
        patch.inactivity_minutes ?? current.inactivity_minutes,
        current.inactivity_minutes
      )
    )
  };

  if (patch.preset && VALID_PRESETS.has(patch.preset)) {
    merged.preset = patch.preset;
  } else {
    merged.preset = detectMatchingPreset(merged);
  }

  return merged;
}

/**
 * Calcula a configuração efetiva para uma instância/caixa específica do WhatsApp
 * considerando `inbox_overrides[instanceId]`.
 */
export function resolveEffectiveInboxAutoResolveConfig(
  config: TicketAutoResolveConfig,
  instanceId?: string | null
): TicketAutoResolveConfig {
  if (!instanceId) return config;
  const override = config.inbox_overrides?.[instanceId];
  if (!override || override.mode === 'inherit') {
    return config;
  }
  if (override.mode === 'disabled') {
    return {
      ...config,
      enabled: false
    };
  }

  return {
    ...config,
    topic_completion_enabled:
      override.topic_completion_enabled !== undefined &&
      override.topic_completion_enabled !== null
        ? toBoolean(override.topic_completion_enabled, config.topic_completion_enabled)
        : config.topic_completion_enabled,
    inactivity_enabled:
      override.inactivity_enabled !== undefined && override.inactivity_enabled !== null
        ? toBoolean(override.inactivity_enabled, config.inactivity_enabled)
        : config.inactivity_enabled,
    inactivity_minutes:
      override.inactivity_minutes !== undefined && override.inactivity_minutes !== null
        ? clampAutoResolveMinutes(override.inactivity_minutes, config.inactivity_minutes)
        : config.inactivity_minutes,
    apply_inactivity_to_human_replies:
      override.apply_inactivity_to_human_replies !== undefined &&
      override.apply_inactivity_to_human_replies !== null
        ? toBoolean(
            override.apply_inactivity_to_human_replies,
            config.apply_inactivity_to_human_replies
          )
        : config.apply_inactivity_to_human_replies,
    human_inactivity_minutes:
      override.human_inactivity_minutes !== undefined &&
      override.human_inactivity_minutes !== null
        ? clampAutoResolveMinutes(override.human_inactivity_minutes, config.human_inactivity_minutes)
        : config.human_inactivity_minutes
  };
}

/**
 * Mescla `ticket_auto_resolve` no JSON `companies.settings` preservando 100%
 * de quaisquer chaves existentes ou desconhecidas (ex: `inbox_ai_overrides`, `contactGroups`, etc.).
 */
export function mergeTicketAutoResolveIntoCompanySettings(
  latestCompanySettings: unknown,
  nextAutoResolveConfig: TicketAutoResolveConfig | Partial<TicketAutoResolveConfig>,
  companyMeta?: CompanyDomainContext | null
): Record<string, unknown> {
  const safeBase: Record<string, unknown> = isPlainRecord(latestCompanySettings)
    ? { ...latestCompanySettings }
    : {};

  const normalizedConfig = normalizeTicketAutoResolveConfig(nextAutoResolveConfig, companyMeta);

  // Mantém `inbox_overrides` enxuto removendo entradas `inherit` redundantes ao persistir
  const compactOverrides: Record<string, InboxTicketAutoResolveOverride> = {};
  if (normalizedConfig.inbox_overrides) {
    for (const [instId, ov] of Object.entries(normalizedConfig.inbox_overrides)) {
      if (ov && (ov.mode === 'custom' || ov.mode === 'disabled')) {
        compactOverrides[instId] = ov;
      }
    }
  }

  return {
    ...safeBase,
    ticket_auto_resolve: {
      ...normalizedConfig,
      inbox_overrides: compactOverrides
    }
  };
}

/**
 * Formata o badge de status em tempo real para o cabeçalho e menu `[ 🎫 Tickets | ⋮ ]`.
 */
export function formatTicketAutoResolveStatusBadge(
  config: TicketAutoResolveConfig,
  compact = false
): string {
  if (!config.enabled) {
    return 'Desativado';
  }

  const hasTopic = Boolean(config.topic_completion_enabled);
  const hasInactivity = Boolean(config.inactivity_enabled);

  if (hasInactivity && hasTopic) {
    return compact
      ? `Ativo • ${config.inactivity_minutes}m`
      : `Ativo • ${config.inactivity_minutes} min + Fim de Assunto`;
  }

  if (hasInactivity) {
    return compact
      ? `Ativo • ${config.inactivity_minutes}m`
      : `Ativo • ${config.inactivity_minutes} min`;
  }

  if (hasTopic) {
    return compact ? 'Ativo • IA' : 'Ativo • Fim de Assunto (IA)';
  }

  return compact ? 'Sem regra' : 'Ativo • Sem regra selecionada';
}

const OPEN_CONVERSATION_STATUSES = new Set(['bot', 'open', 'pending', 'unassigned']);
const RESOLVED_CONVERSATION_STATUSES = new Set(['resolved', 'closed']);

/**
 * Determina se o painel direito do `ChatDashboard` deve avançar automaticamente
 * para o próximo ticket aberto (ou `null` para Tela Clean 100% / Tickets 0)
 * quando a conversa ativa transita de aberta para resolvida remotamente.
 */
export function shouldAutoAdvanceResolvedActiveChat(params: {
  ticketMode: boolean;
  prevChatKey: string | null | undefined;
  currentChatKey: string | null | undefined;
  prevStatus: string | null | undefined;
  currentStatus: string | null | undefined;
  hasDraftInput: boolean;
  isPinnedFromSearch: boolean;
  hasActiveSearchTerm?: boolean;
  isClosedTicketsView?: boolean;
}): boolean {
  if (!params.ticketMode) return false;
  if (params.isClosedTicketsView) return false;
  if (!params.prevChatKey || !params.currentChatKey) return false;
  if (params.prevChatKey !== params.currentChatKey) return false;
  if (params.hasDraftInput) return false;
  if (params.isPinnedFromSearch || params.hasActiveSearchTerm) return false;

  const prevNorm = String(params.prevStatus || '').trim().toLowerCase();
  const currNorm = String(params.currentStatus || '').trim().toLowerCase();

  return OPEN_CONVERSATION_STATUSES.has(prevNorm) && RESOLVED_CONVERSATION_STATUSES.has(currNorm);
}
