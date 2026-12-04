export const STANDALONE_TENANT_ID = '00000000-0000-0000-0000-000000000000';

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

  const docUrl = String(bs.totem_site_url || cs.totem_site_url || cs.documentationLink || cs.siteUrl || '')
    .replace(/\/+$/, '')
    .trim();
  const rawBotEndpoints = Array.isArray(bs.enabled_endpoints) ? bs.enabled_endpoints : [];
  const hasTotemSiteSignal = /totem\.xpoint/i.test(docUrl) || Boolean(bs.totem_pro_enabled || cs.totem_pro_enabled);
  const allowTotemProTools = hasTotemSiteSignal || rawBotEndpoints.includes('totem_pro');
  const totemSiteUrl = allowTotemProTools ? (docUrl || 'https://totem.xpointsolucoes.com.br') : docUrl;
  const explicitSelfServiceDisabled =
    bs.ai_24_7 === false ||
    bs.self_service_24_7 === false ||
    cs.ai_24_7 === false ||
    cs.ai_24_7_self_service === false;
  const is24x7SelfServiceAi =
    !explicitSelfServiceDisabled &&
    (nonFoodCategory || allowTotemProTools || bs.ai_24_7 === true || cs.ai_24_7_self_service === true);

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
    shouldExcludeGastrofoodAutoHealRag: nonFoodCategory || (!hasFoodTenantSignals && !hasMenuEndpoint && !hasOrderEndpoint),
    is24x7SelfServiceAi,
    allowTotemProTools,
    totemSiteUrl
  };
}

/**
 * Gera o prompt de orquestração adaptado ao domínio da empresa (B2B/Totem vs Gastronomia)
 * sem acoplar regras de cardápio/hamburgueria a tenants não alimentícios.
 */
export function buildBotRoutingPrompt({
  candidates = [],
  historyText = '',
  textMessage = '',
  orchestratorInstructions = '',
  companySettings = null,
  outputMode = 'id_only'
} = {}) {
  const cs = companySettings && typeof companySettings === 'object' ? companySettings : {};
  const nonFood = isExplicitNonFoodCategory(cs);
  const roleBlob = candidates.map((b) => `${b?.name || ''} ${b?.role || ''} ${b?.category || ''}`).join(' ').toLowerCase();
  const hasB2BCommercialRoles =
    nonFood ||
    roleBlob.includes('qualificador') ||
    roleBlob.includes('sdr') ||
    roleBlob.includes('closer') ||
    roleBlob.includes('recuperador') ||
    roleBlob.includes('agendador') ||
    roleBlob.includes('pós-venda') ||
    roleBlob.includes('pos-venda') ||
    roleBlob.includes('encantador') ||
    /totem\.xpoint/i.test(String(cs.documentationLink || cs.totem_site_url || ''));

  const agentList = candidates
    .map((b) => `- ID: "${b.id}" | Nome: "${b.name}" | Descrição: "${b.description || 'Sem descrição.'}"`)
    .join('\n');

  const routingRules = hasB2BCommercialRoles
    ? [
        'Regras fundamentais de roteamento (Autoatendimento Comercial B2B / Totem Pro 24/7):',
        '1. Primeiro Contato / Saudação Inicial Genérica: Mensagens APENAS de cumprimento ("olá", "oi", "bom dia", "boa noite", "tudo bem?") sem pergunta direta de preço/produto/foto/pedido devem ir para o Qualificador de Leads / SDR (ou Recepção).',
        '2. Preços, Dúvidas de Opções / Configuração ("estou confuso", "qual escolher"), Customização de Kit Peça a Peça, Prints do Configurador/Carrinho do Site, Fotos de Anúncio/Equipamento, Recomendação Técnica, Catálogo, Frete por CEP e Fechamento (PIX/Cartão): Mensagens perguntando valores ("quanto custa o gabinete", "valor do totem", "quais modelos", "frete para CEP", "quero comprar", "gerar link", "fazer pedido"), relatando dúvida/confusão entre opções ("são tantas opções que estou confuso", "qual ideal para clínica/loja"), pedindo alteração de peças do kit ("sem impressora", "montado vs desmontado"), enviando print/foto de configuração ou carrinho do nosso site oficial (totem.xpointsolucoes.com.br, "Kit de Montagem", "Total Atual", "Adicionar ao Carrinho") — MESMO acompanhadas de saudação automática do site — ou print de anúncio (Mercado Livre) ou foto de equipamento/tela touch devem ir OBRIGATORIAMENTE para o Closer de Vendas (Vendas & Orçamentos), mesmo fora do horário comercial presencial.',
        '3. Objeções, Negociação de Valor, Indecisão ou Follow-up: Mensagens questionando custo, pedindo condição especial, desconto ou retomando proposta ("tá caro", "vou pensar", "consigo só o gabinete?", "tem 50%+50%?") devem ir para o Recuperador de Propostas Comerciais.',
        '4. Agendamento de Reunião Técnica / Visita ao Showroom: Mensagens pedindo reunião por vídeo/Google Meet ou visita presencial à fábrica devem ir para o Agendador de Reuniões Comerciais.',
        '5. Pós-Venda, Rastreamento, Montagem, Drivers/Windows, Garantia ou Pedido Existente: Mensagens de quem já comprou ou pede rastreio/status do pedido/suporte técnico devem ir para o Encantador de Clientes (Pós-Venda).',
        '6. Continuidade de Fluxo Ativo: Respostas curtas com dados solicitados (CEP, cor, modelo, CNPJ/CPF, e-mail, forma de pagamento) devem permanecer no especialista que estava conduzindo a última resposta no histórico.'
      ].join('\n')
    : [
        'Regras fundamentais e estritas de roteamento:',
        '1. Saudação inicial pura / Abertura sem pedido nem dúvida específica: Se a mensagem for APENAS um cumprimento inicial ou abertura genérica (ex: "olá", "oi", "boa noite", "bom dia", "tudo bem?", "estão abertos?") e ainda NÃO houver pedido em andamento nesta sessão, roteie para o robô de Recepção/Acolhimento (ex: "Luna Recepção").',
        '2. Pedido de Cardápio ou Dúvidas sobre Produtos: Se o cliente pedir para ver o cardápio/menu (ex: "gostaria do cardápio", "manda o cardápio", "cardápio", "menu") ou tirar dúvidas sobre opções, sabores, ingredientes, preços ou combos SEM ainda estar fechando itens específicos, roteie para o robô de Cardápio/Menu (ex: "Luna Menu").',
        '3. Montagem e Fechamento de Pedido (Prioridade de Continuidade): Se o cliente disser o que quer pedir/comprar OU se no histórico desta sessão o especialista de pedidos ("Luna Pedido") já estiver conduzindo a escolha de adicionais, entrega/retirada, CEP/endereço, forma de pagamento ou confirmação final, mantenha OBRIGATORIAMENTE com o robô de pedido ("Luna Pedido").',
        '4. Atendimento Humano / Problemas Graves: Se o cliente pedir expressamente para falar com um atendente humano ou relatar reclamação grave, priorize o especialista correspondente ou mantenha o especialista atual para acionar a transferência humana.',
        '5. Estabilidade: Evite trocar de especialista sem mudança clara de intenção do cliente.'
      ].join('\n');

  const responseInstruction =
    outputMode === 'json'
      ? `Responda ESTRITAMENTE em formato JSON válido sem markdown:\n{\n  "intent": "classificação curta da intenção",\n  "agentId": "id_do_robô_escolhido",\n  "reasoning": "Justificativa objetiva de um parágrafo"\n}`
      : `Responda APENAS com o ID exato do agente escolhido, sem markdown e sem aspas. Exemplo: ${candidates[0]?.id || ''}`;

  return `Você é o Orquestrador de atendimento inteligente. Analise a mensagem atual do cliente e o histórico da sessão ativa para escolher qual agente especialista deve responder agora.

Agentes especialistas disponíveis para responder:
${agentList}
${historyText ? `\n${historyText}\n` : ''}
Mensagem atual do cliente:
"${textMessage}"

${routingRules}
${orchestratorInstructions ? `\nDiretrizes adicionais do Orquestrador:\n${orchestratorInstructions}\n` : ''}

${responseInstruction}`;
}

/**
 * Resolves whether Generative AI ("IA ON") is effectively active for a specific inbox.
 * Matches panel precedence (`MainSidebar` / `ChatDashboard`):
 * 1. Returns `false` if `tenantId` is missing/standalone or `instanceId` is missing.
 * 2. Returns `false` if `instanceConfig` disables bots (`bot_active === false` or API-only without chat).
 * 3. Explicit boolean `companyData.settings.inbox_ai_overrides[instanceId]` overrides `global_ai_enabled`.
 * 4. Otherwise falls back to `companyData.global_ai_enabled === true` (or `!== false` when `requireExplicitCompanyGlobal` is false).
 */
export function resolveEffectiveInboxAiEnabled({
  tenantId = null,
  instanceId = null,
  companyData = null,
  instanceConfig = null,
  requireExplicitCompanyGlobal = true
} = {}) {
  if (!tenantId || tenantId === STANDALONE_TENANT_ID) {
    return false;
  }
  if (!instanceId) {
    return false;
  }

  if (instanceConfig && typeof instanceConfig === 'object') {
    const icSettings =
      instanceConfig.settings && typeof instanceConfig.settings === 'object'
        ? instanceConfig.settings
        : instanceConfig;
    const isExclusivelyApiOnly = icSettings.is_api_only === true && icSettings.chat_enabled !== true;
    const botActive = icSettings.bot_active !== false && !isExclusivelyApiOnly;
    if (!botActive) {
      return false;
    }
  }

  if (!companyData || typeof companyData !== 'object') {
    return false;
  }

  const inboxOverrides = companyData?.settings?.inbox_ai_overrides;
  const hasInboxOverride =
    Boolean(inboxOverrides) &&
    typeof inboxOverrides === 'object' &&
    typeof inboxOverrides[instanceId] === 'boolean';

  if (hasInboxOverride) {
    return inboxOverrides[instanceId] === true;
  }

  if (requireExplicitCompanyGlobal) {
    return companyData.global_ai_enabled === true;
  }
  return companyData.global_ai_enabled !== false;
}

export function parseInboxTestNumbers(botTestNumbers = '') {
  return String(botTestNumbers || '')
    .split(',')
    .map((n) => n.replace(/\D/g, ''))
    .filter((n) => n.length > 0);
}

export function isPhoneInSandboxWhitelist(phoneOrJid = '', botTestNumbers = '') {
  const testNumbers = parseInboxTestNumbers(botTestNumbers);
  if (testNumbers.length === 0) {
    return { hasSandbox: false, allowed: true };
  }
  const cleanPhone = String(phoneOrJid || '')
    .split('@')[0]
    .split(':')[0]
    .replace(/\D/g, '');
  if (!cleanPhone) {
    return { hasSandbox: true, allowed: false };
  }
  const allowed = testNumbers.some(
    (tn) => cleanPhone.endsWith(tn) || tn.endsWith(cleanPhone)
  );
  return { hasSandbox: true, allowed };
}

/**
 * Resolves whether Generative AI is actively enabled right now for a SPECIFIC conversation.
 * Requires BOTH inbox IA ON and active conversation state (not temporary/definitive pause,
 * not handled manually in 'open' status, not snoozed, and matching sandbox whitelist if set).
 */
export function resolveEffectiveConversationAiActive({
  tenantId = null,
  instanceId = null,
  companyData = null,
  instanceConfig = null,
  conversationId = null,
  conversationData = null,
  contactData = null,
  phone = null,
  jid = null,
  isMemHumanPaused = false,
  isDbHumanGuarded = false,
  hasHumanOutboundInBatch = false,
  requireConversationRecord = true,
  nowMs = Date.now()
} = {}) {
  const inboxOn = resolveEffectiveInboxAiEnabled({
    tenantId,
    instanceId,
    companyData,
    instanceConfig,
    requireExplicitCompanyGlobal: true
  });
  if (!inboxOn) {
    return { active: false, reason: 'inbox_ai_disabled' };
  }

  const icSettings =
    instanceConfig?.settings && typeof instanceConfig.settings === 'object'
      ? instanceConfig.settings
      : instanceConfig;
  const targetPhone = phone || contactData?.phone || jid || contactData?.whatsapp_jid || '';
  const sandbox = isPhoneInSandboxWhitelist(targetPhone, icSettings?.bot_test_numbers || '');
  if (sandbox.hasSandbox && !sandbox.allowed) {
    return { active: false, reason: 'outside_sandbox_whitelist' };
  }

  if (hasHumanOutboundInBatch || isMemHumanPaused || isDbHumanGuarded) {
    return { active: false, reason: 'recent_human_operator' };
  }

  if (contactData && typeof contactData === 'object') {
    if (contactData.bot_status === 'paused') {
      return { active: false, reason: 'contact_bot_paused' };
    }
    if (contactData.bot_paused_until) {
      const pauseUntilMs = new Date(contactData.bot_paused_until).getTime();
      if (Number.isFinite(pauseUntilMs) && pauseUntilMs > nowMs) {
        return { active: false, reason: 'contact_temp_paused' };
      }
    }
  }

  if (!conversationData || typeof conversationData !== 'object') {
    if (requireConversationRecord || conversationId) {
      return { active: false, reason: 'conversation_not_found' };
    }
    return { active: false, reason: 'missing_conversation_context' };
  }

  if (conversationData.ai_paused === true) {
    return {
      active: false,
      reason: contactData?.bot_paused_until ? 'conversation_temp_paused' : 'conversation_ai_paused'
    };
  }

  const convStatus = String(conversationData.status || '').trim().toLowerCase();
  const snoozedUntilMs = conversationData.snoozed_until
    ? new Date(conversationData.snoozed_until).getTime()
    : 0;
  if (convStatus === 'snoozed' || (Number.isFinite(snoozedUntilMs) && snoozedUntilMs > nowMs)) {
    return { active: false, reason: 'conversation_snoozed' };
  }

  if (convStatus === 'open') {
    if (sandbox.hasSandbox && sandbox.allowed) {
      return { active: true, reason: 'sandbox_override_open' };
    }
    return { active: false, reason: 'conversation_open_human' };
  }

  if (convStatus !== 'bot' && convStatus !== 'teste_robo') {
    return { active: false, reason: `conversation_status_${convStatus || 'unknown'}` };
  }

  return { active: true, reason: 'conversation_ai_active' };
}
