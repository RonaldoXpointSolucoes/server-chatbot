export const STANDALONE_TENANT_ID = '00000000-0000-0000-0000-000000000000';
export const SUPORTE_XPOINT_INSTANCE_ID = 'b00f4ecc-b9c5-488d-9b7c-90e2189a1f4d';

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

const TECHNICAL_SUPPORT_IDENTITY_RE =
  /\b(suporte\s+t[eé]cnico|triagem\s+n1|autoatendimento\s+t[eé]cnico|helpdesk|service\s*desk)\b/i;

const TECHNICAL_SUPPORT_INBOX_RE =
  /\b(suporte\s+t[eé]cnico|suporte\s+x-?point|triagem\s+n1|autoatendimento\s+t[eé]cnico|helpdesk|service\s*desk)\b|^suporte(?:\s+|$|-)/i;

/**
 * Determina de forma determinística e em múltiplas camadas se o contexto atual
 * pertence a um robô ou caixa de Suporte Técnico N1/N2 (ex: "Suporte X-Point"),
 * impedindo qualquer vazamento de ferramentas, firewall ou fallback comercial do Totem Pro.
 */
export function isTechnicalSupportContext({
  botSettings = null,
  instanceConfig = null,
  instanceName = '',
  instanceId = ''
} = {}) {
  const bs = botSettings && typeof botSettings === 'object' ? botSettings : {};
  const bsNested = bs.settings && typeof bs.settings === 'object' ? bs.settings : {};
  const rawBotEndpoints = Array.isArray(bs.enabled_endpoints)
    ? bs.enabled_endpoints
    : Array.isArray(bsNested.enabled_endpoints)
      ? bsNested.enabled_endpoints
      : [];

  const explicitTotemEnabled =
    bs.totem_pro_enabled === true || bsNested.totem_pro_enabled === true;
  const explicitTotemDisabled =
    bs.totem_pro_enabled === false ||
    bs.disable_totem_pro === true ||
    bsNested.totem_pro_enabled === false ||
    bsNested.disable_totem_pro === true;
  const explicitTechSupport =
    bs.is_technical_support === true || bsNested.is_technical_support === true;

  if (explicitTotemDisabled || explicitTechSupport) {
    return true;
  }

  const primaryIdentityBlob = `${bs.name || ''} ${bs.role || ''} ${bs.category || ''}`.trim();
  if (!explicitTotemEnabled && TECHNICAL_SUPPORT_IDENTITY_RE.test(primaryIdentityBlob)) {
    return true;
  }

  const descriptionBlob = String(bs.description || '').trim();
  if (
    !explicitTotemEnabled &&
    !rawBotEndpoints.includes('totem_pro') &&
    TECHNICAL_SUPPORT_IDENTITY_RE.test(descriptionBlob)
  ) {
    return true;
  }

  const ic = instanceConfig && typeof instanceConfig === 'object' ? instanceConfig : {};
  const icNested = ic.settings && typeof ic.settings === 'object' ? ic.settings : {};
  const resolvedInstId = String(instanceId || ic.id || '').trim();
  if (
    resolvedInstId === SUPORTE_XPOINT_INSTANCE_ID &&
    !explicitTotemEnabled &&
    !rawBotEndpoints.includes('totem_pro')
  ) {
    return true;
  }

  const inboxLabel = String(
    instanceName || ic.display_name || ic.name || icNested.display_name || ''
  ).trim();

  if (
    inboxLabel &&
    !explicitTotemEnabled &&
    !rawBotEndpoints.includes('totem_pro') &&
    TECHNICAL_SUPPORT_INBOX_RE.test(inboxLabel)
  ) {
    return true;
  }

  return false;
}

/**
 * Resolves strict per-tenant / per-bot domain capabilities so non-gastronomy
 * tenants (software, clinic, retail, B2B) and general CRM bots never inherit
 * restaurant menu/order instructions, GastroFood tools, or hardcoded URLs.
 */
export function resolveBotDomainCapabilities({
  botSettings = null,
  companySettings = null,
  specialistRole = 'unified',
  instanceConfig = null,
  instanceName = '',
  instanceId = ''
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
  const isTechnicalSupportBot = isTechnicalSupportContext({
    botSettings: bs,
    instanceConfig,
    instanceName,
    instanceId
  });
  const hasTotemSiteSignal =
    /totem\.xpoint/i.test(totemExplicitUrl) ||
    /totem\.xpoint/i.test(institutionalSiteUrl) ||
    Boolean(bs.totem_pro_enabled || cs.totem_pro_enabled);
  const allowTotemProTools = !isTechnicalSupportBot && (hasTotemSiteSignal || rawBotEndpoints.includes('totem_pro'));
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
    isTechnicalSupportBot,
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
 * Detecta notificações internas automatizadas geradas pelo próprio motor (ex: ConnectionNotifier
 * disparando alertas de pareamento/queda via FoodNext para a caixa Suporte X-Point),
 * impedindo que robôs de IA respondam a alertas operacionais internos.
 */
export function isInternalSystemNotificationMessage(text = '') {
  const raw = String(text || '').trim();
  if (!raw) return false;
  return /\*\[X-Point\s+(?:Notifica[cç][oõ]es|Alerta\s+de\s+Falha)\]\*/i.test(raw);
}

const PRIMARY_CLOSING_ACK_EMOJIS = new Set([
  '👍',
  '👌',
  '🙏',
  '🤝',
  '✅',
  '🫡',
  '🙌',
  '👏'
]);

const ALLOWED_CLOSING_ACK_EMOJIS = new Set([
  ...PRIMARY_CLOSING_ACK_EMOJIS,
  '😊',
  '🙂',
  '😉',
  '❤',
  '❤️',
  '💙',
  '🎉',
  '🥂',
  '✨'
]);

const ALLOWED_CLOSING_ACK_UNITS = new Set([
  'ok',
  'okay',
  'okey',
  'okk',
  'okkk',
  'beleza',
  'blz',
  'blza',
  'certo',
  'certinho',
  'ta_bom',
  'ta_certo',
  'ta_otimo',
  'ta_joia',
  'ta_ok',
  'tudo_certo',
  'tudo_bem',
  'combinado',
  'fechado',
  'entendi',
  'entendido',
  'compreendido',
  'ciente',
  'perfeito',
  'show',
  'top',
  'joia',
  'otimo',
  'maravilha',
  'tranquilo',
  'obrigado',
  'obrigada',
  'muito_obrigado',
  'obg',
  'obgd',
  'brigado',
  'brigada',
  'valeu',
  'vlw',
  'grato',
  'grata',
  'agradecido',
  'agradecida',
  'igualmente',
  'amem',
  'pra_voces_tambem',
  'deus_abencoe',
  'tambem',
  'tbm',
  'pode_deixar',
  'ok_entao',
  'certo_entao',
  'beleza_entao'
]);

const TECHNICAL_PROBLEM_OR_CONTINUATION_RE =
  /\b(erro|mas|nao|ainda|problema|ajuda|porem|contudo|travad\w*|travou|parou|caiu|queda|falha|duvida|preciso|como|quando|onde|qual|quais|porque|caixa|totem|tef|rustdesk|acesso|sistema|nota|impressora|servidor|internet|rede)\b/;

const STAGE1_PROBLEM_OR_QUESTION_EXCLUSION_RE =
  /\b(erro|mas|nao|ainda|problema|ajuda|porem|contudo|entretanto|travad\w*|travou|parou|caiu|queda|falha|duvida|preciso|como|quando|onde|qual|quais|porque|continua\s+sem|sem\s+funcionar|sem\s+emitir|sem\s+imprimir)\b/;

const NEGATED_RESOLUTION_RE =
  /\b(?:nao|nem|nunca|jamais|ainda\s+nao|infelizmente\s+nao)\s+(?:deu\s+(?:tudo\s+)?certo|ta\s+certo|esta\s+certo|ficou\s+bom|funcion\w*|resolv\w*|normaliz\w*|voltou|emitiu|imprimiu|passou|destrav\w*)\b/;

const STAGE1_RESOLUTION_CONFIRMATION_RE =
  /\b(?:deu\s+(?:tudo\s+)?certo|tudo\s+certo|funcionou|resolveu|resolvido|normalizou|normalizado|voltou\s+a\s+funcionar|voltou\s+ao\s+normal|ja\s+emitiu|emitiu(?:\s+certinho|\s+normal|\s+o\s+cupom|\s+a\s+nota)?|imprimiu(?:\s+certinho|\s+normal)?|passou(?:\s+certinho|\s+normal|\s+o\s+cartao)?|destravou)\b/;

const STAGE1_CORDIAL_WISHES_RE =
  /\b(?:feliz\s+202\d|excelente\s+202\d|feliz\s+ano\s+novo|boas\s+festas|feliz\s+natal|bom\s+fi(?:m|nal)\s+de\s+semana|otimo\s+fi(?:m|nal)\s+de\s+semana|bom\s+feriado|otimo\s+feriado|bom\s+descanso|otimo\s+descanso|otimo\s+ano|excelente\s+ano|prospero\s+ano)\b/;

const ACTIONABLE_SUPPORT_OUTBOUND_PROMPT_RE =
  /\b(me\s+(?:inform\w*|pass\w*|envi\w*|mand\w*|confirm\w*|dig\w*|diz|avis\w*\s+se|fal\w*)|pode(?:ria)?\s+(?:me\s+)?(?:informar|passar|enviar|mandar|confirmar|testar)|qual\s+(?:[ée]\s+)?(?:a\s+|o\s+|sua\s+|seu\s+)?(?:loja|cnpj|problema|erro|d[uú]vida|duvida|id|c[oó]digo|codigo|caixa|sistema|equipamento|modelo|telefone)|posso\s+(?:acessar|conectar|entrar|reiniciar|atualizar|prosseguir|ligar|fechar)|podemos\s+(?:acessar|conectar|reiniciar|atualizar|testar|prosseguir)|quer\s+que\s+eu|deseja\s+que|prefere\s+que|gostaria\s+que|consegue\s+(?:testar|acessar|enviar|mandar|verificar|confirmar|abrir)|(?:ver\s+se|veja\s+se|saber\s+se|avis\w*\s+se|confirm\w*\s+se)\s+(?:funcionou|voltou\s+ao\s+normal|deu\s+certo|resolveu)|(?:funcionou|voltou\s+ao\s+normal|deu\s+certo\s+a[ií]|resolveu\s+a[ií])\s*\?)/i;

const RHETORICAL_STATUS_PROMISE_CONTEXT_RE =
  /\b(te\s+avis\w*|avisamos|avisarei|avisaremos|retornamos|retornarei|nos\s+derem\s+(?:um\s+)?retorno|tivermos\s+(?:retorno|novidades)|qualquer\s+d[uú]vida|à\s+disposi[cç][aã]o|a\s+disposicao|pode\s+deixar|j[aá]\s+abrimos|chamado|s[oó]\s+para\s+te\s+atualizar|passo\s+a\s+passo|orienta[cç][aã]o|procedimento)\b/i;

function normalizeSupportClosureText(rawText = '') {
  return String(rawText || '')
    .replace(/[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D\u{1F3FB}-\u{1F3FF}]/gu, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.,!;:\-'"()/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collapseClosingAckPhrases(alphaNorm = '') {
  return String(alphaNorm || '')
    .replace(/\bta\s+bom\b/g, 'ta_bom')
    .replace(/\bta\s+certo\b/g, 'ta_certo')
    .replace(/\bta\s+otimo\b/g, 'ta_otimo')
    .replace(/\bta\s+joia\b/g, 'ta_joia')
    .replace(/\bta\s+ok\b/g, 'ta_ok')
    .replace(/\btudo\s+certo\b/g, 'tudo_certo')
    .replace(/\btudo\s+bem\b/g, 'tudo_bem')
    .replace(/\bmuito\s+obrigad[oa]\b/g, 'muito_obrigado')
    .replace(/\b(?:pra|para)\s+(?:voce(?:s)?|vcs?)\s+(?:tambem|tbm)\b/g, 'pra_voces_tambem')
    .replace(/\bdeus\s+(?:te\s+|vos\s+|lhes\s+)?abencoe\b/g, 'deus_abencoe')
    .replace(/\bpode\s+deixar\b/g, 'pode_deixar')
    .replace(/\bok\s+entao\b/g, 'ok_entao')
    .replace(/\bcerto\s+entao\b/g, 'certo_entao')
    .replace(/\bbeleza\s+entao\b/g, 'beleza_entao')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Verifica se o texto enviado pelo cliente é estritamente uma confirmação curta,
 * ciência, agradecimento, retribuição ("igualmente", "amém") ou joinha (1 a 4 unidades léxicas),
 * sem interrogação, sem números/IDs/CNPJ e sem qualquer relato de problema ou ressalva.
 */
export function isPureTechnicalSupportClosingAckText(inboundText = '') {
  const raw = String(inboundText || '').trim();
  if (!raw || raw.length > 80) return false;
  if (raw.includes('?') || /\d/.test(raw) || /https?:\/\/|www\./i.test(raw)) {
    return false;
  }

  const pictographs = raw.match(/\p{Extended_Pictographic}/gu) || [];
  for (const emoji of pictographs) {
    if (!ALLOWED_CLOSING_ACK_EMOJIS.has(emoji)) {
      return false;
    }
  }
  const hasPrimaryAckEmoji = pictographs.some((e) => PRIMARY_CLOSING_ACK_EMOJIS.has(e));

  const alphaNorm = normalizeSupportClosureText(raw);

  if (!alphaNorm) {
    return hasPrimaryAckEmoji;
  }

  if (/[^\p{L}\s]/u.test(alphaNorm)) {
    return false;
  }

  if (TECHNICAL_PROBLEM_OR_CONTINUATION_RE.test(alphaNorm)) {
    return false;
  }

  const collapsed = collapseClosingAckPhrases(alphaNorm);

  const units = collapsed.split(' ').filter(Boolean);
  if (units.length === 0 || units.length > 4) {
    return false;
  }

  return units.every((unit) => ALLOWED_CLOSING_ACK_UNITS.has(unit));
}

/**
 * Verifica se a mensagem inbound é um eco curto de retribuição de votos pós-despedida
 * (ex.: "Obrigada, feliz 2027 pra vocês também!", "Valeu, boas festas!"), permitindo
 * apenas o ano `202\d` dentro de votos cordiais e zero palavras de problema/dúvida.
 */
export function isPurePostFarewellWishEchoAck(inboundText = '') {
  const raw = String(inboundText || '').trim();
  if (!raw || raw.length > 95) return false;
  if (raw.includes('?') || /https?:\/\/|www\./i.test(raw)) return false;

  const norm = normalizeSupportClosureText(raw);
  if (!norm) return false;
  if (TECHNICAL_PROBLEM_OR_CONTINUATION_RE.test(norm) || NEGATED_RESOLUTION_RE.test(norm)) {
    return false;
  }

  const strippedWishes = norm
    .replace(/\b(?:um\s+)?(?:feliz|excelente|otimo|prospero)\s+202\d\b/g, 'feliz_ano_echo')
    .replace(/\b(?:um\s+)?(?:feliz|excelente|otimo|prospero)\s+ano(?:\s+novo)?\b/g, 'feliz_ano_echo')
    .replace(/\bboas\s+festas\b/g, 'feliz_ano_echo')
    .replace(/\bfeliz\s+natal\b/g, 'feliz_ano_echo')
    .replace(/\b(?:um\s+)?(?:bom|otimo)\s+fi(?:m|nal)\s+de\s+semana\b/g, 'feliz_ano_echo')
    .replace(/\b(?:um\s+)?(?:bom|otimo)\s+(?:feriado|descanso)\b/g, 'feliz_ano_echo');

  if (!strippedWishes.includes('feliz_ano_echo')) {
    return false;
  }
  // Nenhum outro dígito (CNPJ, RustDesk, caixa 2, pedido) pode sobrar após remover `feliz 202X`
  if (/\d/.test(strippedWishes)) {
    return false;
  }

  const collapsed = collapseClosingAckPhrases(strippedWishes)
    .replace(/\be\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const units = collapsed.split(' ').filter(Boolean);
  if (units.length === 0 || units.length > 5) return false;

  return units.every((u) => u === 'feliz_ano_echo' || ALLOWED_CLOSING_ACK_UNITS.has(u));
}

export function isCandidateTechnicalSupportClosingAckOrWishEcho(inboundText = '') {
  return (
    isPureTechnicalSupportClosingAckText(inboundText) ||
    isPurePostFarewellWishEchoAck(inboundText)
  );
}

/**
 * Remove tags retóricas de encerramento de status (ex.: ", tá bom?", ", ok?", ", certo?", ", combinado?")
 * em comunicados/promessas de retorno no Suporte Técnico antes de verificar se houve pergunta real.
 */
export function stripTechnicalSupportRhetoricalClosures(outboundText = '') {
  const raw = String(outboundText || '').trim();
  if (!raw) return '';

  const hasStatusPromiseContext = RHETORICAL_STATUS_PROMISE_CONTEXT_RE.test(raw);

  return raw.replace(
    /([^.!?\n]*),\s*(?:t[aá]\s+bom|ta\s+bom|ok|okay|certo|certinho|combinado|beleza|tudo\s+bem|pode\s+ser)\s*\?+(?=\s|$|[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D.!])/giu,
    (fullMatch, clauseBeforeComma) => {
      const cleanClause = String(clauseBeforeComma || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
      const tailSubclause = cleanClause.split(/[,;:]/).pop()?.trim() || cleanClause;
      const startsAsDirectQuestion =
        /^(?:qual|quais|onde|quando|quem|por\s*que|porque|como\s+(?:posso|podemos|voce|esta|ficou|faco|faz)|posso|podemos|pode|poderia|quer|deseja|prefere|consegue|voce\s+(?:pode|quer|deseja|consegue))\b/.test(
          tailSubclause
        );
      if (startsAsDirectQuestion) {
        return fullMatch;
      }
      if (
        hasStatusPromiseContext ||
        RHETORICAL_STATUS_PROMISE_CONTEXT_RE.test(cleanClause) ||
        cleanClause.length >= 12
      ) {
        return `${clauseBeforeComma}.`;
      }
      return fullMatch;
    }
  );
}

const OUTBOUND_FINAL_FAREWELL_WISHES_RE =
  /\b(?:feliz\s+202\d|excelente\s+(?:e\s+feliz\s+)?202\d|feliz\s+ano\s+novo|otimo\s+ano(?:\s+novo)?|excelente\s+ano(?:\s+novo)?|prospero\s+ano(?:\s+novo)?|boas\s+festas|feliz\s+natal|bom\s+fi(?:m|nal)\s+de\s+semana|otimo\s+fi(?:m|nal)\s+de\s+semana|bom\s+feriado|otimo\s+feriado|bom\s+descanso|otimo\s+descanso|bom\s+trabalho|otimo\s+trabalho|otimas?\s+vendas|boa\s+pascoa|feliz\s+pascoa)\b/;

const OUTBOUND_FINAL_FAREWELL_CELEBRATION_RE =
  /\b(?:que\s+(?:otim[oa]|bom|maravilha|excelente)|fic(?:o|amos)\s+(?:muito\s+)?feliz(?:es)?|maravilha\s+que|otima\s+noticia|excelente\s+noticia)\b[\s\S]{0,110}\b(?:deu\s+(?:tudo\s+)?certo|tudo\s+certo|funcion\w*|resolv\w*|normaliz\w*|voltou|emitiu|imprimiu|destrav\w*)\b/;

const OUTBOUND_FINAL_FAREWELL_GRATITUDE_DISPOSAL_RE =
  /\b(?:agradecemos(?:\s+o\s+(?:retorno|contato|carinho|feedback))?|muito\s+obrigad[oa]|obrigad[oa]\s+pelo\s+(?:retorno|contato|carinho|feedback|votos)|obrigad[oa]\s+pelos\s+votos)\b[\s\S]{0,170}\b(?:a\s+disposicao|por\s+aqui|so\s+chamar|sempre\s+que\s+precisar|precisando)\b/;

const OUTBOUND_ESCALATION_OR_HOLD_RE =
  /\b(?:vou|estou)\s+(?:chamar|transferir|encaminhar|passar|acionar)\b|\bum\s+momento\b/;

/**
 * Determina se a última mensagem enviada pelo suporte JÁ foi uma mensagem final de encerramento/despedida
 * (comemorando a solução, agradecendo o retorno e/ou retribuindo votos cordiais, sem nenhuma pergunta pendente).
 */
export function isAlreadyFinalFarewellMessage(lastOutboundText = '') {
  const raw = String(lastOutboundText || '').trim();
  if (!raw) return false;

  const stripped = stripTechnicalSupportRhetoricalClosures(raw);
  if (stripped.includes('?')) {
    return false;
  }

  const normalizedPlain = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  if (ACTIONABLE_SUPPORT_OUTBOUND_PROMPT_RE.test(normalizedPlain)) {
    return false;
  }

  const norm = normalizeSupportClosureText(raw);
  if (!norm || OUTBOUND_ESCALATION_OR_HOLD_RE.test(norm)) {
    return false;
  }

  return (
    OUTBOUND_FINAL_FAREWELL_WISHES_RE.test(norm) ||
    OUTBOUND_FINAL_FAREWELL_CELEBRATION_RE.test(norm) ||
    OUTBOUND_FINAL_FAREWELL_GRATITUDE_DISPOSAL_RE.test(norm)
  );
}

/**
 * Extrai a frase natural de retribuição de votos cordiais a partir da mensagem do cliente.
 */
export function extractReciprocatedWishPhrase(inboundText = '') {
  const norm = normalizeSupportClosureText(inboundText);
  if (!norm) return null;

  const yearMatch = norm.match(/\b(?:feliz|excelente|otimo|prospero)\s+(202\d)\b/);
  if (yearMatch) {
    return `um excelente e Feliz ${yearMatch[1]}`;
  }
  if (/\b(?:feliz|otimo|excelente|prospero)\s+ano\s+novo\b/.test(norm)) {
    return 'um excelente e Feliz Ano Novo';
  }
  if (/\bboas\s+festas\b/.test(norm)) {
    return 'Boas Festas';
  }
  if (/\bfeliz\s+natal\b/.test(norm)) {
    return 'um Feliz Natal';
  }
  if (/\b(?:bom|otimo)\s+fi(?:m|nal)\s+de\s+semana\b/.test(norm)) {
    return 'um ótimo fim de semana';
  }
  if (/\b(?:bom|otimo)\s+feriado\b/.test(norm)) {
    return 'um ótimo feriado';
  }
  if (/\b(?:bom|otimo)\s+descanso\b/.test(norm)) {
    return 'um ótimo descanso';
  }
  if (/\b(?:otimo|excelente|prospero)\s+ano\b/.test(norm)) {
    return 'um excelente ano';
  }
  return null;
}

/**
 * Classifica o estágio do Protocolo de Encerramento em 2 Estágios do Suporte Técnico:
 * - `'stage1_needs_polite_closure'`: Cliente confirmou que o problema foi resolvido ("Sim deu certo", "Funcionou")
 *   E/OU enviou votos cordiais ("Feliz 2027", "Boas festas", "Bom fim de semana") ANTES de termos enviado nossa
 *   despedida/retribuição final -> OBRIGATÓRIO responder 1 única vez (máx. 2 linhas, 0 perguntas).
 * - `'stage2_post_farewell_silence'`: Nossa última mensagem JÁ foi a despedida final e o cliente respondeu apenas
 *   "Ok", "Obrigado", "Valeu, igualmente", "Amém", "👍", etc. -> 100% SILÊNCIO (0 mensagens).
 * - `'stage2_closing_ack_candidate'`: Confirmação curta ("Ok", "Obrigado") após aviso de status/instrução sem pergunta.
 * - `'active_support_turn'`: Dúvida ativa, negação ("Não deu certo") ou relato técnico em andamento.
 */
export function classifyTechnicalSupportClosureStage({
  inboundText = '',
  lastOutboundText = ''
} = {}) {
  const rawInbound = String(inboundText || '').trim();
  const isPostFinalFarewell = isAlreadyFinalFarewellMessage(lastOutboundText);

  if (!rawInbound) {
    return {
      stage: 'active_support_turn',
      hasResolutionConfirmation: false,
      hasCordialWishes: false,
      reciprocatedWishPhrase: null,
      isPostFinalFarewell
    };
  }

  const normInbound = normalizeSupportClosureText(rawInbound);
  const hasQuestionOrUrl = rawInbound.includes('?') || /https?:\/\/|www\./i.test(rawInbound);
  const hasNegatedResolution = NEGATED_RESOLUTION_RE.test(normInbound);
  const hasOngoingProblem = STAGE1_PROBLEM_OR_QUESTION_EXCLUSION_RE.test(normInbound);

  if (hasQuestionOrUrl || hasNegatedResolution || hasOngoingProblem) {
    return {
      stage: 'active_support_turn',
      hasResolutionConfirmation: false,
      hasCordialWishes: false,
      reciprocatedWishPhrase: null,
      isPostFinalFarewell
    };
  }

  const hasResolutionConfirmation = STAGE1_RESOLUTION_CONFIRMATION_RE.test(normInbound);
  const hasCordialWishes = STAGE1_CORDIAL_WISHES_RE.test(normInbound);
  const reciprocatedWishPhrase = hasCordialWishes
    ? extractReciprocatedWishPhrase(rawInbound)
    : null;

  if ((hasResolutionConfirmation || hasCordialWishes) && !isPostFinalFarewell) {
    return {
      stage: 'stage1_needs_polite_closure',
      hasResolutionConfirmation,
      hasCordialWishes,
      reciprocatedWishPhrase,
      isPostFinalFarewell: false
    };
  }

  if (isPostFinalFarewell && isCandidateTechnicalSupportClosingAckOrWishEcho(rawInbound)) {
    return {
      stage: 'stage2_post_farewell_silence',
      hasResolutionConfirmation,
      hasCordialWishes,
      reciprocatedWishPhrase,
      isPostFinalFarewell: true
    };
  }

  if (isPureTechnicalSupportClosingAckText(rawInbound)) {
    return {
      stage: 'stage2_closing_ack_candidate',
      hasResolutionConfirmation: false,
      hasCordialWishes: false,
      reciprocatedWishPhrase: null,
      isPostFinalFarewell
    };
  }

  return {
    stage: 'active_support_turn',
    hasResolutionConfirmation,
    hasCordialWishes,
    reciprocatedWishPhrase,
    isPostFinalFarewell
  };
}

/**
 * Fallback determinístico caloroso (máx. 2 linhas, ZERO perguntas) caso o LLM emita indevidamente
 * `[SILENCIO_ENCERRAMENTO]` durante o Estágio 1 (confirmação de solução e/ou votos cordiais).
 */
export function buildStage1PoliteClosureFallback({
  inboundText = '',
  lastOutboundText = ''
} = {}) {
  const stageInfo = classifyTechnicalSupportClosureStage({ inboundText, lastOutboundText });
  const wishPhrase =
    stageInfo.reciprocatedWishPhrase || extractReciprocatedWishPhrase(inboundText);

  if (stageInfo.hasResolutionConfirmation && wishPhrase) {
    return `Que ótimo que deu tudo certo! 😊\nAgradecemos o retorno e desejamos ${wishPhrase} para vocês também! Precisando, estamos à disposição.`;
  }

  if (wishPhrase) {
    return `Muito obrigada pelo retorno e pelos votos! 😊\nDesejamos ${wishPhrase} para vocês também! Precisando, estamos à disposição.`;
  }

  return `Que ótimo que deu tudo certo! 😊\nAgradecemos o retorno e seguimos à disposição sempre que precisar. Bom trabalho!`;
}

/**
 * Camada 1 Determinística: avalia se uma confirmação curta de encerramento ("Ok", "Obrigado", "Igualmente", "👍")
 * no Suporte Técnico deve ser silenciada sem acionar o LLM nem enviar nova bolha redundante no WhatsApp.
 * Respeita estritamente o Protocolo de 2 Estágios: NUNCA silencia Estágio 1 (confirmação de solução ou votos
 * antes da nossa despedida final), e SEMPRE silencia Estágio 2 (pós-despedida final ou pós-status sem pergunta).
 */
export function shouldSuppressTechnicalSupportClosingAck({
  isTechnicalSupport,
  inboundText,
  hasMedia = false,
  lastOutboundText = '',
  lastOutboundTimestamp = null,
  nowMs = Date.now(),
  maxSessionWindowMs = 12 * 60 * 60 * 1000
} = {}) {
  if (isTechnicalSupport !== true || Boolean(hasMedia)) {
    return false;
  }

  const rawOutbound = String(lastOutboundText || '').trim();
  if (!rawOutbound) {
    return false;
  }

  if (
    lastOutboundTimestamp !== null &&
    lastOutboundTimestamp !== undefined &&
    lastOutboundTimestamp !== ''
  ) {
    const outboundMs =
      typeof lastOutboundTimestamp === 'number'
        ? lastOutboundTimestamp
        : new Date(lastOutboundTimestamp).getTime();
    if (!Number.isFinite(outboundMs) || nowMs - outboundMs > maxSessionWindowMs) {
      return false;
    }
  }

  const closureStage = classifyTechnicalSupportClosureStage({
    inboundText,
    lastOutboundText: rawOutbound
  });

  if (closureStage.stage === 'stage1_needs_polite_closure') {
    return false;
  }

  const normalizedOutbound = rawOutbound
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  if (ACTIONABLE_SUPPORT_OUTBOUND_PROMPT_RE.test(normalizedOutbound)) {
    return false;
  }

  const strippedOutbound = stripTechnicalSupportRhetoricalClosures(rawOutbound);
  if (strippedOutbound.includes('?')) {
    return false;
  }

  if (closureStage.stage === 'stage2_post_farewell_silence') {
    return true;
  }

  return isPureTechnicalSupportClosingAckText(inboundText);
}

/**
 * Extrai das mensagens recentes da conversa o último texto outbound válido (dentro da janela de 12h)
 * e verifica se existe alguma mensagem inbound não-ack pendente após esse último outbound.
 */
export function extractRecentOutboundContextForSilentAck(
  messages = [],
  {
    nowMs = Date.now(),
    maxSessionWindowMs = 12 * 60 * 60 * 1000,
    currentInboundMessageId = null,
    currentInboundWhatsappId = null
  } = {}
) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return {
      lastOutboundText: '',
      lastOutboundTimestamp: null,
      hasPendingSubstantiveInbound: false
    };
  }

  const nonSystem = messages.filter((m) => m && m.sender_type !== 'system');
  if (nonSystem.length === 0) {
    return {
      lastOutboundText: '',
      lastOutboundTimestamp: null,
      hasPendingSubstantiveInbound: false
    };
  }

  // Garante ordem cronológica crescente (caso o array tenha vindo DESC ou ASC)
  const chronological = [...nonSystem].sort((a, b) => {
    const ta = a?.timestamp ? new Date(a.timestamp).getTime() : 0;
    const tb = b?.timestamp ? new Date(b.timestamp).getTime() : 0;
    if (!ta || !tb || ta === tb) return 0;
    return ta - tb;
  });

  let lastOutboundIdx = -1;
  for (let i = chronological.length - 1; i >= 0; i--) {
    const m = chronological[i];
    const isOutbound =
      m.sender_type === 'bot' ||
      m.sender_type === 'human' ||
      m.sender_type === 'agent' ||
      m.sender_type === 'automation' ||
      m.direction === 'outbound' ||
      m.direction === 'outgoing' ||
      m.role === 'model';
    if (isOutbound) {
      const txt = String(m.text_content || m.transcription || m.parts?.[0]?.text || '').trim();
      if (txt) {
        lastOutboundIdx = i;
        break;
      }
    }
  }

  if (lastOutboundIdx === -1) {
    return {
      lastOutboundText: '',
      lastOutboundTimestamp: null,
      hasPendingSubstantiveInbound: false
    };
  }

  const lastOutbound = chronological[lastOutboundIdx];
  const lastOutboundText = String(
    lastOutbound.text_content || lastOutbound.transcription || lastOutbound.parts?.[0]?.text || ''
  ).trim();
  const lastOutboundTimestamp = lastOutbound.timestamp || null;

  if (lastOutboundTimestamp) {
    const tsMs = new Date(lastOutboundTimestamp).getTime();
    if (Number.isFinite(tsMs) && nowMs - tsMs > maxSessionWindowMs) {
      return {
        lastOutboundText: '',
        lastOutboundTimestamp,
        hasPendingSubstantiveInbound: false
      };
    }
  }

  let hasPendingSubstantiveInbound = false;
  for (let j = lastOutboundIdx + 1; j < chronological.length; j++) {
    const trailing = chronological[j];
    if (!trailing) continue;
    if (currentInboundMessageId && trailing.id === currentInboundMessageId) continue;
    if (
      currentInboundWhatsappId &&
      trailing.whatsapp_message_id === currentInboundWhatsappId
    ) {
      continue;
    }
    const trailingHasMedia = Boolean(
      (trailing.message_type && trailing.message_type !== 'text') || trailing.media_url
    );
    const trailingText = String(
      trailing.text_content || trailing.transcription || trailing.parts?.[0]?.text || ''
    ).trim();
    if (
      trailingHasMedia ||
      (trailingText && !isCandidateTechnicalSupportClosingAckOrWishEcho(trailingText))
    ) {
      hasPendingSubstantiveInbound = true;
      break;
    }
  }

  return {
    lastOutboundText,
    lastOutboundTimestamp,
    hasPendingSubstantiveInbound
  };
}

const SILENT_CLOSURE_TOKEN_RE = /\[SIL[EÊ]NCIO_ENCERRAMENTO\]/i;
const NO_REPLY_EXACT_TOKEN_RE = /^\[NO_REPLY\]$/i;

/**
 * Camada 2 Pós-LLM: intercepta respostas contendo `[SILENCIO_ENCERRAMENTO]` ou iguais a `[NO_REPLY]`
 * (ou objetos `{ silentAck: true }`), garantindo silêncio limpo sem disparar fallback de contingência.
 * Quando `closureOptions` indica `stage1_needs_polite_closure` (cliente confirmou solução e/ou enviou votos
 * cordiais antes da nossa despedida final), sobrescreve `[SILENCIO_ENCERRAMENTO]` com uma despedida cordial
 * determinística (máx. 2 linhas, 0 perguntas) para que o Estágio 1 NUNCA fique sem resposta!
 */
export function interceptSilentClosureToken(responseInput, closureOptions = null) {
  if (responseInput && typeof responseInput === 'object' && responseInput.silentAck === true) {
    return { silentAck: true, overriddenStage1Closure: false, text: '' };
  }

  if (typeof responseInput !== 'string') {
    return { silentAck: false, overriddenStage1Closure: false, text: responseInput };
  }

  const trimmed = responseInput.trim();
  if (!trimmed) {
    return { silentAck: false, overriddenStage1Closure: false, text: responseInput };
  }

  if (SILENT_CLOSURE_TOKEN_RE.test(trimmed) || NO_REPLY_EXACT_TOKEN_RE.test(trimmed)) {
    if (
      closureOptions &&
      typeof closureOptions === 'object' &&
      closureOptions.isTechnicalSupport !== false &&
      (closureOptions.inboundText || closureOptions.lastOutboundText)
    ) {
      const stageInfo = classifyTechnicalSupportClosureStage({
        inboundText: closureOptions.inboundText || '',
        lastOutboundText: closureOptions.lastOutboundText || ''
      });
      if (stageInfo.stage === 'stage1_needs_polite_closure') {
        return {
          silentAck: false,
          overriddenStage1Closure: true,
          text: buildStage1PoliteClosureFallback({
            inboundText: closureOptions.inboundText || '',
            lastOutboundText: closureOptions.lastOutboundText || ''
          })
        };
      }
    }
    return { silentAck: true, overriddenStage1Closure: false, text: '' };
  }

  return { silentAck: false, overriddenStage1Closure: false, text: responseInput };
}

/**
 * Resolve as fontes de RAG excluídas conforme o perfil de domínio do robô.
 * Robôs de Suporte Técnico excluem fontes estritamente comerciais/catálogo de vendas
 * mesmo quando existirem documentos globais (`instance_id IS NULL`).
 */
export function resolveRagExcludedSources(domainCaps = {}) {
  const excluded = [];
  if (domainCaps?.shouldExcludeGastrofoodAutoHealRag) {
    excluded.push('gastrofood_auto_heal');
  }
  if (domainCaps?.isTechnicalSupportBot) {
    excluded.push('xpoint_official_website_rag', 'totem_pro_catalog_sync');
  }
  return excluded;
}

/**
 * Monta o bloco de disponibilidade 24/7 respeitando estritamente a diferença entre
 * Suporte Técnico N1/N2 (zero vendas/orçamentos) e Atendimento Comercial/Vendas 24/7.
 */
export function build24x7SelfServiceStatusPrompt({
  domainCaps = {},
  currentTimeStr = '00:00',
  nomeDiaAtual = 'Segunda-feira',
  horarioFuncionamento = '',
  isClosed = false
} = {}) {
  if (domainCaps?.isTechnicalSupportBot) {
    return (
      `\n\n### DISPONIBILIDADE DO SUPORTE TÉCNICO & AUTOATENDIMENTO N1 24/7 ###\n` +
      `- Modo Operacional Atual: ATIVO 24 HORAS (Autoatendimento Técnico N1 & Triagem Inteligente)\n` +
      `- Horário de Brasília Atual: ${currentTimeStr} (${nomeDiaAtual})\n` +
      `- Expediente da Equipe Técnica Humana N2 (Acessos Remotos): ${horarioFuncionamento || 'Segunda a Sexta, das 08h00 às 19h00'}\n` +
      `- DIRETRIZ OBRIGATÓRIA DE SUPORTE CONTÍNUO (24/7):\n` +
      `  • Seu autoatendimento técnico N1 funciona 24h para orientar e destravar a operação do cliente imediatamente com respostas curtas, diretas e fiéis à Base RAG.\n` +
      `  • Este canal é 100% Suporte Técnico multi-tecnologia: NUNCA ofereça produtos, orçamentos, planos ou gabinetes de totem.\n` +
      `  • Caso o chamado exija acesso remoto humano N2 via RustDesk (${isClosed ? 'atualmente fora do expediente técnico humano N2' : 'atualmente dentro do expediente técnico humano N2'}), colete de forma enxuta Loja/CNPJ, máquina/erro e ID do RustDesk e acione Escalar_humano.\n`
    );
  }

  return (
    `\n\n### DISPONIBILIDADE COMERCIAL & AUTOATENDIMENTO 24/7 ###\n` +
    `- Modo Operacional Atual: ATIVO 24 HORAS (Autoatendimento Digital e Vendas Online Contínuas)\n` +
    `- Horário de Brasília Atual: ${currentTimeStr} (${nomeDiaAtual})\n` +
    `- Expediente da Equipe Humana / Showroom: ${horarioFuncionamento || 'Segunda a Sexta, das 08h00 às 19h00'}\n` +
    `- DIRETRIZ OBRIGATÓRIA DE ATENDIMENTO CONTÍNUO (24/7):\n` +
    `  • NUNCA diga que a empresa está fechada para interromper uma venda ou orçamento.\n` +
    `  • NUNCA recuse passar valores, nunca diga para o cliente voltar amanhã e nunca encerre a conversa por conta do horário (${isClosed ? 'fora do horário comercial presencial' : 'em expediente presencial'}).\n` +
    `  • Responda preços, explique modelos/cores/kits, calcule frete real pelo CEP, envie link de configuração e gere pedidos com PIX ou Cartão normalmente a qualquer hora.\n` +
    `  • Só cite o horário do time humano (${horarioFuncionamento || 'Seg a Sex das 08h às 19h'}) se o cliente solicitar visita presencial, suporte remoto técnico ao vivo ou reunião humana.\n`
  );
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
 * Aceita `continuityContext` opcional (tanto na propriedade `options.continuityContext` quanto
 * como 2º argumento posicional) para impedir roteamento frio para `Luna Recepção` após
 * pedidos de desculpas humanos ou incidentes recentes em `D-1`/`D0`.
 */
export function buildBotRoutingPrompt(
  {
    candidates = [],
    historyText = '',
    textMessage = '',
    orchestratorInstructions = '',
    companySettings = null,
    outputMode = 'id_only',
    continuityContext = null
  } = {},
  positionalContinuityContext = null
) {
  const effectiveContinuity =
    (continuityContext && typeof continuityContext === 'object' ? continuityContext : null) ||
    (positionalContinuityContext && typeof positionalContinuityContext === 'object'
      ? positionalContinuityContext
      : null);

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

  const isReceptionOnlyBot = (b) => {
    const label = `${b?.name || ''} ${b?.role || ''} ${b?.description || ''}`;
    return /recep[cç][aã]o|boas[- ]?vindas|acolhimento\s+inicial/i.test(label);
  };

  const preferredContextualBot =
    candidates.find((b) => !isReceptionOnlyBot(b) && /\b(pedido|pedidos|atendimento|suporte|p[oó]s[- ]?venda|pos[- ]?venda|encantador)\b/i.test(`${b?.name || ''} ${b?.role || ''} ${b?.description || ''}`)) ||
    candidates.find((b) => !isReceptionOnlyBot(b)) ||
    null;

  const shouldSuppressColdReception = Boolean(
    effectiveContinuity?.suppressReceptionColdGreeting ||
    effectiveContinuity?.isHumanApologyOrRecovery ||
    effectiveContinuity?.hasRecentServiceIncident ||
    effectiveContinuity?.hasRecentHumanOperatorIntervention
  );

  let continuityRoutingOverrideBlock = '';
  if (shouldSuppressColdReception) {
    const targetRef = preferredContextualBot
      ? `"${preferredContextualBot.name}" (ID: "${preferredContextualBot.id}")`
      : 'o especialista principal de atendimento contextual / pedidos ("Luna Pedido")';

    const reasonDetails = [];
    if (effectiveContinuity?.lastHumanOperatorMessage?.text) {
      const hm = effectiveContinuity.lastHumanOperatorMessage;
      reasonDetails.push(
        `Última intervenção humana registrada (${hm.operatorName || 'Atendente'}${hm.timeBRT ? ` às ${hm.timeBRT}` : ''}): "${hm.text}"`
      );
    } else if (effectiveContinuity?.isHumanApologyOrRecovery) {
      reasonDetails.push('Houve pedido de desculpas / retratação recente de um atendente humano na conversa.');
    }
    if (effectiveContinuity?.hasRecentServiceIncident) {
      const d1Hint = Array.isArray(effectiveContinuity.d1SummaryLines) && effectiveContinuity.d1SummaryLines.length > 0
        ? ` (${effectiveContinuity.d1SummaryLines[0]})`
        : '';
      reasonDetails.push(`Há incidente/escalonamento recente em D-1/D0${d1Hint}.`);
    }

    continuityRoutingOverrideBlock = [
      '',
      '🚨 [PRIORIDADE MÁXIMA — REGRA 0 DE CONTINUIDADE PÓS-HUMANO / INCIDENTE (D-1 & D0)]:',
      ...(reasonDetails.length > 0 ? [`Contexto ativo detectado: ${reasonDetails.join(' | ')}`] : []),
      `- PROIBIÇÃO ESTRITA DE "Luna Recepção" / ROBÔ DE BOAS-VINDAS: Esta conversa NÃO é um primeiro contato frio! É TERMINANTEMENTE PROIBIDO escolher robô de Recepção/Boas-Vindas (ex: "Luna Recepção") que envia saudação genérica com disparo de link de cardápio.`,
      `- Respostas curtas de cortesia, aceitação ou agradecimento após pedido de desculpas humano (ex: "Ok", "Imagina", "Obrigado", "Obrigada", "Tudo bem", "Sem problemas", "Bom dia, tudo bem", "Mais tudo bem") e desabafos/relatos sobre o incidente (ex: "Foi decepcionante", "Fiquei esperando ontem", "Passei fome") DEVEM SER ROTEADOS OBRIGATORIAMENTE para ${targetRef} para manter 100% de continuidade empática e contextual!`,
      `- Somente roteie para "Luna Menu" se o cliente pedir explicitamente para consultar opções/sabores do cardápio sem iniciar pedido; em todos os demais casos (cortesia, desabafo, dúvida de atendimento ou pedido), escolha ${targetRef}.`
    ].join('\n');
  }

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
        ...(shouldSuppressColdReception
          ? [
              `1. Saudação inicial pura: SUSPENSA NESTA CONVERSA porque já há continuidade ativa / intervenção humana recente em D-1/D0 (siga obrigatoriamente a REGRA 0 acima e NÃO escolha "Luna Recepção").`
            ]
          : [
              '1. Saudação inicial pura / Abertura sem pedido nem dúvida específica: Se a mensagem for APENAS um cumprimento inicial ou abertura genérica (ex: "olá", "oi", "boa noite", "bom dia", "tudo bem?", "estão abertos?") e ainda NÃO houver pedido em andamento nesta sessão, roteie para o robô de Recepção/Acolhimento (ex: "Luna Recepção").'
            ]),
        '2. Pedido de Cardápio ou Dúvidas sobre Produtos: Se o cliente pedir para ver o cardápio/menu (ex: "gostaria do cardápio", "manda o cardápio", "cardápio", "menu") ou tirar dúvidas sobre opções, sabores, ingredientes, preços ou combos SEM ainda estar fechando itens específicos, roteie para o robô de Cardápio/Menu (ex: "Luna Menu").',
        '3. Montagem e Fechamento de Pedido (Prioridade de Continuidade): Se o cliente disser o que quer pedir/comprar OU se no histórico desta sessão o especialista de pedidos ("Luna Pedido") já estiver conduzindo a escolha de adicionais, entrega/retirada, CEP/endereço, forma de pagamento ou confirmação final, mantenha OBRIGATORIAMENTE com o robô de pedido ("Luna Pedido").',
        '4. Atendimento Humano / Problemas Graves / Continuidade Pós-Retratação Humana: Se o cliente pedir expressamente para falar com um atendente humano, relatar reclamação grave, ou responder a um pedido de desculpas enviado por um operador humano, roteie para o especialista principal contextual ("Luna Pedido") para acolher com empatia ou acionar transferência humana.',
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
${continuityRoutingOverrideBlock ? `${continuityRoutingOverrideBlock}\n` : ''}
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
