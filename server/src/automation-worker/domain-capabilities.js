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

  const totemExplicitUrl = String(bs.totem_site_url || cs.totem_site_url || '')
    .replace(/\/+$/, '')
    .trim();
  const institutionalSiteUrl = String(cs.siteUrl || cs.documentationLink || '')
    .replace(/\/+$/, '')
    .trim();
  const docUrl = totemExplicitUrl || institutionalSiteUrl;
  const rawBotEndpoints = Array.isArray(bs.enabled_endpoints) ? bs.enabled_endpoints : [];
  const hasTotemSiteSignal =
    /totem\.xpoint/i.test(totemExplicitUrl) ||
    /totem\.xpoint/i.test(institutionalSiteUrl) ||
    Boolean(bs.totem_pro_enabled || cs.totem_pro_enabled);
  const allowTotemProTools = hasTotemSiteSignal || rawBotEndpoints.includes('totem_pro');
  const totemSiteUrl = allowTotemProTools
    ? (totemExplicitUrl || (/totem\.xpoint/i.test(institutionalSiteUrl) ? institutionalSiteUrl : 'https://totem.xpointsolucoes.com.br'))
    : docUrl;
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
    totemSiteUrl,
    institutionalSiteUrl: institutionalSiteUrl || ( /xpointsolucoes\.com\.br/i.test(totemSiteUrl) ? 'https://xpointsolucoes.com.br' : '' )
  };
}

/**
 * Classifica a intenção comercial em empresas de Tecnologia Multi-Soluções (ex: X-Point Soluções):
 * - `'totem_hardware_specific'`: cliente mencionou explicitamente totem, gabinete CNC, parede/balcão/piso, MDF, kit de montagem, `totem.xpointsolucoes.com.br`, etc.
 * - `'software_erp_specific'`: cliente perguntou especificamente sobre sistemas, software, ERP, PDV, DataDivas, GastroFood, App Garçom, KDS, Cardápio Digital, delivery, iFood, fiscal/NF-e, ponto, comanda, balada, restaurante, pizzaria, açaiteria, etc.
 * - `'broad_solutions_discovery'`: abertura ampla ("Vim pelo site e quero conhecer as soluções da X-Point", "Quais soluções vocês têm?", "Olá, quero conhecer a empresa") onde o SDR DEVE primeiro qualificar a dor, o tipo de operação e qual linha de solução o cliente busca.
 */
export function classifyTechCommercialIntent(textMessage = '', historyText = '') {
  const normalize = (v) =>
    String(v || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

  const msg = normalize(textMessage);
  const hist = normalize(historyText);

  const totemRegex =
    /\b(totem|totens|gabinete|gabinetes|quiosque|mdf|madefibra|cnc|vesa|all-in-one|parede|balcao|piso|kit\s+de\s+montagem|totem\.xpoint|monte-seu-totem|\/montagem\/)\b/;
  const softwareRegex =
    /\b(software|softwares|sistema|sistemas|erp|pdv|frente\s+de\s+caixa|datadivas|data\s+divas|gastrofood|gastro\s+food|app\s+garcom|garcom|comanda|kds|gestor\s+de\s+pedidos|gestor\s+delivery|app\s+motoboy|motoboy|cardapio\s+digital|qr\s*code|painel\s+de\s+senha|gfood\s*nfe|nf-?e|nfc-?e|sat|fiscal|pontogestor|controle\s+de\s+ponto|financeiro\s+mobile|digital\s+influencer|ifood|stone|rede|tef|balada|casa\s+noturna|churrascaria|acaiteria|pizzaria|hamburgueria|lanchonete|padaria|cafeteria|fast\s*food|restaurante|bar\b|delivery)\b/;

  if (totemRegex.test(msg)) {
    return 'totem_hardware_specific';
  }
  if (softwareRegex.test(msg)) {
    return 'software_erp_specific';
  }
  if (totemRegex.test(hist) && !/\b(conhecer\s+as\s+solucoes|vim\s+pelo\s+site|outras\s+solucoes)\b/.test(msg)) {
    return 'totem_hardware_specific';
  }
  if (softwareRegex.test(hist)) {
    return 'software_erp_specific';
  }
  return 'broad_solutions_discovery';
}

/**
 * Gera a diretriz consultiva de SDR Multi-Soluções para empresas de tecnologia (como a X-Point Soluções),
 * evitando que leads amplos ("Vim pelo site e quero conhecer as soluções") recebam respostas engessadas
 * apenas de gabinetes MDF de totem sem antes qualificar o negócio e a dor do cliente.
 */
export function buildMultiSolutionSdrDirective({
  intent = 'broad_solutions_discovery',
  institutionalUrl = 'https://xpointsolucoes.com.br',
  totemSiteUrl = 'https://totem.xpointsolucoes.com.br'
} = {}) {
  const cleanSite = String(institutionalUrl || 'https://xpointsolucoes.com.br').replace(/\/+$/, '');
  const cleanTotem = String(totemSiteUrl || 'https://totem.xpointsolucoes.com.br').replace(/\/+$/, '');

  if (intent === 'totem_hardware_specific') {
    return (
      `\n\n### 🎯 FOCO IDENTIFICADO DO LEAD: TOTEM DE AUTOATENDIMENTO / HARDWARE TOTEM PRO ###\n` +
      `- O cliente já demonstrou interesse específico em Totem de Autoatendimento / Gabinete CNC (${cleanTotem}).\n` +
      `- Nota importante: caso o cliente seja do ramo de alimentação (restaurante, fast food, açaiteria, pizzaria, bar/balada, etc.) e também precise do **Software de Autoatendimento + ERP DataDivas / KDS / TEF**, lembre que a X-Point (+25 anos no mercado, ${cleanSite}/) fornece tanto o hardware (gabinete/kit) quanto o ecossistema completo de software integrado!\n`
    );
  }

  if (intent === 'software_erp_specific') {
    return (
      `\n\n### 🎯 POSTURA OBRIGATÓRIA DE SDR & CONSULTOR DE TECNOLOGIA (SOFTWARE & AUTOMAÇÃO FOOD SERVICE — +25 ANOS) ###\n` +
      `- A X-Point Soluções Tecnológicas (${cleanSite}/) possui **mais de 25 anos de mercado** construindo um dos ecossistemas de software e automação mais completos do Brasil para negócios de alimentação (fast food, restaurantes, hamburguerias, pizzarias, churrascarias, bares, baladas/casas noturnas, açaiterias, padarias, cafeterias, dark kitchens e redes).\n` +
      `- **COMO CONDUZIR ESTA RESPOSTA**:\n` +
      `  1. Responda diretamente sobre os softwares/módulos aplicáveis ao cenário do cliente usando a **Base RAG oficial da X-Point** (ERP DataDivas completo com PDV/Mesa/Comanda/Delivery/Estoque/Fiscal, App Garçom integrado às maquininhas SmartPOS Stone e Rede, Cardápio Digital QR Code & Delivery, GastroFood app próprio sem comissão, KDS Gestor de Pedidos com narração por voz na cozinha, Gestor Delivery + App Motoboy com PIX e rotas, Painel de Senha na TV, Totem de Autoatendimento, Financeiro Mobile, GFood NF-e, PontoGestor, Digital Influencer e Automação de WhatsApp com IA).\n` +
      `  2. Compartilhe o link oficial do nosso portal de soluções em linha destacada para o cliente explorar os detalhes:\n     🌐 ${cleanSite}/\n` +
      `  3. Faça **1 ou 2 perguntas consultivas de SDR** para entender a operação e a principal dor dele hoje (ex: formato de atendimento — salão/mesa, balcão/fast food, comanda/balada ou delivery — e qual gargalo ele mais quer resolver agora, ou se deseja agendar uma demonstração gratuita com especialista).\n` +
      `  4. **PROIBIÇÃO**: NÃO despeje perguntas sobre "gabinete em MDF 15mm Parede/Balcão/Piso" a menos que o cliente peça orçamento específico de gabinete/hardware de totem!\n`
    );
  }

  return (
    `\n\n### 🚨 POSTURA OBRIGATÓRIA DE SDR CONSULTIVO MULTI-SOLUÇÕES (ABERTURA AMPLA / LEAD VINDO DO SITE) ###\n` +
    `- O cliente enviou uma mensagem ampla querendo conhecer as soluções da X-Point (ex: *"Vim pelo site e quero conhecer as soluções da X-Point"*). Ele **AINDA NÃO DISSE** se busca **Software/ERP**, **Automação de Atendimento/Delivery**, **Totem de Autoatendimento** ou **Serviços/Implantação Completa**!\n` +
    `- **QUEM SOMOS**: A X-Point Soluções Tecnológicas tem **mais de 25 anos de experiência** desenvolvendo soluções completas de software e automação de última geração para todo o setor de alimentação (**vendeu alimento, temos a automação ideal**: restaurantes, fast food, hamburguerias, pizzarias, churrascarias, bares, baladas/casas noturnas, açaiterias, padarias, cafeterias e delivery), além da linha própria de Totens de Autoatendimento.\n` +
    `- **PROIBIÇÃO ESTRITA NESTE PRIMEIRO CONTATO AMPLO**:\n` +
    `  • **JAMAIS** assuma que o cliente quer apenas gabinete de totem em MDF CNC!\n` +
    `  • **É TERMINANTEMENTE PROIBIDO** perguntar logo de cara *"Parede, Balcão ou Piso?"* ou *"Apenas o gabinete CNC vs Kit de montagem?"* sem antes descobrir o que ele procura!\n` +
    `- **ROTEIRO EXATO DE SDR DE ALTA PERFORMANCE NESTA MENSAGEM**:\n` +
    `  1. Dê boas-vindas calorosas pelo primeiro nome e posicione brevemente nossa autoridade (+25 anos automatizando operações de alimentação e varejo de ponta a ponta).\n` +
    `  2. Apresente em **visão executiva enxuta (3 a 4 bullets curtos)** nossas frentes para ele se localizar rapidamente:\n` +
    `     • **Software de Gestão, PDV & ERP Completo (DataDivas)**: frente de caixa, mesas/comandas, estoque, financeiro e fiscal (NFC-e/NF-e);\n` +
    `     • **Operação de Salão, Cozinha & Balada**: App Garçom (inclusive direto nas maquininhas Stone/Rede), Cardápio Digital QR Code, KDS Cozinha com narração por voz e Painel de Senha na TV;\n` +
    `     • **Delivery Próprio & Integrações**: app/loja própria sem comissão (GastroFood), Gestor Delivery, App Motoboy com PIX/rotas e integração nativa com iFood, Rappi, Lalamove e TEF;\n` +
    `     • **Totens de Autoatendimento & IA no WhatsApp**: software + totens completos (Parede, Balcão e Piso) e atendimento automatizado com IA.\n` +
    `  3. Envie o link oficial do nosso site institucional em uma linha isolada para ele conhecer o portfólio completo:\n     🌐 ${cleanSite}/\n` +
    `  4. Conclua com **uma qualificação consultiva leve e direta de SDR**: pergunte **qual é o tipo/segmento do negócio dele** (restaurante, fast food, balada, churrascaria, açaiteria, outro segmento...) e **qual frente ou principal dor ele busca resolver agora** (sistema/software de gestão e delivery, totem de autoatendimento ou automação completa da operação)!\n`
  );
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
        'Regras fundamentais de roteamento (Autoatendimento Comercial B2B — Software Food Service +25 Anos & Totem Pro 24/7):',
        '1. Primeiro Contato Amplo ("Vim pelo site e quero conhecer as soluções da X-Point", "Quais soluções/sistemas vocês têm?"), Saudação Inicial ou Descoberta de Software/ERP/Restaurante/Delivery/Balada: Mensagens amplas vindas do site institucional (xpointsolucoes.com.br), cumprimentos iniciais ou perguntas sobre sistemas de gestão, ERP DataDivas, PDV, App Garçom, Cardápio Digital, GastroFood, KDS Cozinha, Gestor Delivery, App Motoboy, Fiscal/NF-e, PontoGestor ou automação para restaurante/fast food/balada/churrascaria/açaiteria (SEM pedir orçamento específico de gabinete/totem físico) devem ir OBRIGATORIAMENTE para o Qualificador de Leads / SDR.',
        '2. Orçamento e Configuração Específica de TOTEM FÍSICO / GABINETE CNC (Totem Pro): Mensagens que mencionem EXPLICITAMENTE totem de autoatendimento físico, gabinete (Parede, Balcão, Piso), MDF/CNC, kit de montagem com tela/impressora, frete por CEP de totem, prints do configurador/carrinho (totem.xpointsolucoes.com.br, "Kit de Montagem", "Total Atual") ou fechamento PIX/Cartão de totem devem ir para o Closer de Vendas.',
        '3. Objeções, Negociação de Valor, Indecisão ou Follow-up: Mensagens questionando custo, pedindo condição especial, desconto ou retomando proposta ("tá caro", "vou pensar", "consigo só o gabinete?", "tem 50%+50%?") devem ir para o Recuperador de Propostas Comerciais.',
        '4. Agendamento de Demonstração / Reunião Técnica / Visita ao Showroom: Mensagens pedindo demonstração do sistema, reunião por vídeo/Google Meet ou visita presencial à sede/showroom devem ir para o Agendador de Reuniões Comerciais.',
        '5. Pós-Venda, Rastreamento, Montagem, Drivers/Windows, Garantia ou Suporte a Cliente Ativo: Mensagens de quem já é cliente ou comprou totem/sistema e pede rastreio/status do pedido/suporte técnico devem ir para o Encantador de Clientes (Pós-Venda).',
        '6. Continuidade de Fluxo Ativo: Respostas curtas respondendo à qualificação do SDR (ex: informando o segmento do restaurante ou qual software procura) permanecem no Qualificador de Leads / SDR; se o lead responder que quer especificamente cotar Totem/Gabinete físico, avance para o Closer de Vendas.'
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
