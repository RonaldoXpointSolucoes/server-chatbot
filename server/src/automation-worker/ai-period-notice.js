/**
 * Motor Determinístico de Recado / Pausa Programada por Período da IA (`companies.settings.ai_period_notice`)
 *
 * Responsabilidades:
 * 1. Normalização defensiva do contrato compartilhado `companies.settings.ai_period_notice`.
 * 2. Parsing e formatação oficial no fuso `America/Sao_Paulo` (`-03:00`), independente do timezone do SO/container.
 * 3. Avaliação em tempo real (`disabled` | `scheduled` | `active` | `expired`) com despausa instantânea no exato milissegundo de `end_at`.
 * 4. Detecção anti-repetição na sessão ativa (`hasPeriodNoticeAlreadyBeenAnnouncedInSession`) para conversa contextual natural sem "disco arranhado".
 * 5. Diretriz Soberana de Prompt (`buildAiPeriodNoticeSovereignPrompt`) sobrepondo `horarios_estrutura`, `ANextOpening` do GastroFood, RAG legado e protegendo prints Vision de checkout fechado contra escalonamento falso de bug.
 * 6. Auto-expiração idempotente e não-bloqueante no banco (`autoExpireCompanyPeriodNoticeInDb`), disparando Supabase Realtime para atualizar abas abertas.
 */

export const VALID_AI_PERIOD_NOTICE_PRESETS = Object.freeze([
  'recesso',
  'ferias',
  'feriado',
  'manutencao',
  'personalizado'
]);

const PRESET_DEFAULT_TITLES = Object.freeze({
  recesso: 'Recesso Programado',
  ferias: 'Férias Coletivas',
  feriado: 'Pausa de Feriado',
  manutencao: 'Pausa para Manutenção',
  personalizado: 'Recado Programado'
});

const PORTUGUESE_STOPWORDS = new Set([
  'para', 'como', 'mais', 'muito', 'muita', 'pelo', 'pela', 'pelos', 'pelas',
  'isso', 'esse', 'essa', 'este', 'esta', 'aqui', 'voce', 'voces', 'nosso',
  'nossa', 'nossos', 'nossas', 'seus', 'suas', 'tudo', 'todos', 'todas',
  'sera', 'serao', 'esta', 'estao', 'estamos', 'seja', 'qualquer', 'alguma'
]);

function safeTrimString(val) {
  return typeof val === 'string' ? val.trim() : '';
}

export function normalizeTextForPeriodMatch(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveDefaultPresetTitle(preset) {
  return PRESET_DEFAULT_TITLES[preset] || PRESET_DEFAULT_TITLES.personalizado;
}

/**
 * Normaliza defensivamente o objeto `companies.settings.ai_period_notice`.
 */
export function normalizeAiPeriodNoticeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      enabled: false,
      preset: 'recesso',
      title: '',
      start_at: '',
      end_at: '',
      message: '',
      block_orders: true,
      keep_contextual_ai: true,
      updated_by: null,
      updated_at: null,
      auto_unpaused_at: null
    };
  }

  const rawPreset = safeTrimString(raw.preset).toLowerCase();
  const preset = VALID_AI_PERIOD_NOTICE_PRESETS.includes(rawPreset)
    ? rawPreset
    : 'personalizado';

  return {
    enabled: raw.enabled === true,
    preset,
    title: safeTrimString(raw.title),
    start_at: safeTrimString(raw.start_at),
    end_at: safeTrimString(raw.end_at),
    message: safeTrimString(raw.message),
    block_orders: typeof raw.block_orders === 'boolean' ? raw.block_orders : true,
    keep_contextual_ai: typeof raw.keep_contextual_ai === 'boolean' ? raw.keep_contextual_ai : true,
    updated_by: safeTrimString(raw.updated_by) || null,
    updated_at: safeTrimString(raw.updated_at) || null,
    auto_unpaused_at: safeTrimString(raw.auto_unpaused_at) || null
  };
}

function isValidIsoCalendarDate(yearStr, monthStr, dayStr, hourStr = '00', minStr = '00', secStr = '00') {
  const y = Number(yearStr);
  const m = Number(monthStr);
  const d = Number(dayStr);
  const hh = Number(hourStr);
  const mm = Number(minStr);
  const ss = Number(secStr);
  if (
    !Number.isInteger(y) ||
    m < 1 || m > 12 ||
    d < 1 || d > 31 ||
    hh < 0 || hh > 23 ||
    mm < 0 || mm > 59 ||
    ss < 0 || ss > 59
  ) {
    return false;
  }
  const probe = new Date(Date.UTC(y, m - 1, d, hh, mm, ss));
  return (
    probe.getUTCFullYear() === y &&
    probe.getUTCMonth() === m - 1 &&
    probe.getUTCDate() === d &&
    probe.getUTCHours() === hh &&
    probe.getUTCMinutes() === mm &&
    probe.getUTCSeconds() === ss
  );
}

/**
 * Converte string ISO / `YYYY-MM-DD` / `YYYY-MM-DDTHH:mm` / `Date` / epoch ms para epoch ms.
 * Strings sem offset explícito são interpretadas estritamente em `America/Sao_Paulo` (`-03:00`):
 * - `YYYY-MM-DD` em `start_at` -> `00:00:00.000-03:00`
 * - `YYYY-MM-DD` em `end_at` (`isEndOfDayIfDateOnly: true`) -> `23:59:59.999-03:00`
 */
export function parseSaoPauloDateTimeToMs(rawVal, { isEndOfDayIfDateOnly = false } = {}) {
  if (typeof rawVal === 'number') {
    return Number.isFinite(rawVal) ? rawVal : NaN;
  }
  if (rawVal instanceof Date) {
    const ms = rawVal.getTime();
    return Number.isFinite(ms) ? ms : NaN;
  }
  if (typeof rawVal !== 'string') {
    return NaN;
  }

  const trimmed = rawVal.trim();
  if (!trimmed) return NaN;

  // Apenas data: "YYYY-MM-DD"
  const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnlyMatch) {
    if (!isValidIsoCalendarDate(dateOnlyMatch[1], dateOnlyMatch[2], dateOnlyMatch[3])) {
      return NaN;
    }
    const suffix = isEndOfDayIfDateOnly ? 'T23:59:59.999-03:00' : 'T00:00:00.000-03:00';
    return Date.parse(`${trimmed}${suffix}`);
  }

  // Data e hora local sem fuso explícito (ex: "2027-01-04T11:00" ou "2027-01-04 11:00:00")
  const localMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d{1,3})?)?$/
  );
  if (localMatch) {
    const [, y, m, d, hh, mm, ss = '00', msPart = ''] = localMatch;
    if (!isValidIsoCalendarDate(y, m, d, hh, mm, ss)) {
      return NaN;
    }
    return Date.parse(`${y}-${m}-${d}T${hh}:${mm}:${ss}${msPart}-03:00`);
  }

  // ISO com fuso explícito (valida calendário para evitar rollover silencioso como 2027-02-29 -> Mar 01)
  const offsetMatch = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i
  );
  if (offsetMatch) {
    const [, y, m, d, hh, mm, ss = '00'] = offsetMatch;
    if (!isValidIsoCalendarDate(y, m, d, hh, mm, ss)) {
      return NaN;
    }
  }

  return Date.parse(trimmed);
}

function extractSaoPauloParts(ms) {
  if (!Number.isFinite(ms)) return null;
  const dtf = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const parts = dtf.formatToParts(new Date(ms));
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = part.value;
    }
  }
  if (!map.day || !map.month || !map.year) return null;
  const hour = map.hour === '24' ? '00' : (map.hour || '00');
  const minute = map.minute || '00';
  return {
    day: map.day,
    month: map.month,
    year: map.year,
    hour,
    minute
  };
}

/**
 * Formata data/hora de forma limpa no fuso `America/Sao_Paulo`:
 * - Completo (padrão): `"04/01/2027 às 11:00"` (ou `"04/01/2027"` quando `00:00`)
 * - Curto (`{ short: true }`): `"04/01 às 11:00"` (ou `"04/01"` quando `00:00`)
 */
export function formatSaoPauloDateTimePtBr(isoOrMs, { short = false } = {}) {
  const ms = typeof isoOrMs === 'number'
    ? isoOrMs
    : parseSaoPauloDateTimeToMs(isoOrMs, { isEndOfDayIfDateOnly: false });
  const parts = extractSaoPauloParts(ms);
  if (!parts) return '';

  const dateLabel = short
    ? `${parts.day}/${parts.month}`
    : `${parts.day}/${parts.month}/${parts.year}`;

  if (parts.hour === '00' && parts.minute === '00') {
    return dateLabel;
  }

  return `${dateLabel} às ${parts.hour}:${parts.minute}`;
}

export function formatSaoPauloShortDateTimePtBr(isoOrMs) {
  return formatSaoPauloDateTimePtBr(isoOrMs, { short: true });
}

function resolveNowMs(now = Date.now()) {
  if (typeof now === 'number' && Number.isFinite(now)) return now;
  if (now instanceof Date && Number.isFinite(now.getTime())) return now.getTime();
  if (typeof now === 'string') {
    const parsed = parseSaoPauloDateTimeToMs(now);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

/**
 * Avalia deterministicamente o estado atual do Recado / Pausa por Período:
 * - `'disabled'`: desativado, sem mensagem válida, sem `end_at` válido ou `start_at >= end_at`
 * - `'scheduled'`: `enabled && Number.isFinite(startMs) && nowMs < startMs`
 * - `'active'`: `enabled && (!Number.isFinite(startMs) || nowMs >= startMs) && nowMs < endMs`
 * - `'expired'`: `enabled && nowMs >= endMs` (despausa instantânea no exato milissegundo em que `end_at` é atingido!)
 */
export function evaluateAiPeriodNotice(rawConfig, now = Date.now()) {
  const cfg = normalizeAiPeriodNoticeConfig(rawConfig);
  const nowMs = resolveNowMs(now);

  const startMs = cfg.start_at
    ? parseSaoPauloDateTimeToMs(cfg.start_at, { isEndOfDayIfDateOnly: false })
    : NaN;
  const endMs = cfg.end_at
    ? parseSaoPauloDateTimeToMs(cfg.end_at, { isEndOfDayIfDateOnly: true })
    : NaN;

  const hasValidStart = Number.isFinite(startMs);
  const hasValidEnd = Number.isFinite(endMs);
  const formattedStartBr = hasValidStart ? formatSaoPauloDateTimePtBr(startMs) : '';
  const formattedEndBr = hasValidEnd ? formatSaoPauloDateTimePtBr(endMs) : '';
  const shortStartBr = hasValidStart ? formatSaoPauloDateTimePtBr(startMs, { short: true }) : '';
  const shortEndBr = hasValidEnd ? formatSaoPauloDateTimePtBr(endMs, { short: true }) : '';
  const effectiveTitle = cfg.title || resolveDefaultPresetTitle(cfg.preset);

  let status = 'disabled';
  if (
    !cfg.enabled ||
    !cfg.message ||
    !hasValidStart ||
    !hasValidEnd ||
    startMs >= endMs
  ) {
    status = 'disabled';
  } else if (nowMs >= endMs) {
    status = 'expired';
  } else if (nowMs < startMs) {
    status = 'scheduled';
  } else {
    status = 'active';
  }

  return {
    status,
    isActive: status === 'active',
    isScheduled: status === 'scheduled',
    isExpired: status === 'expired',
    blockOrders: cfg.block_orders !== false,
    keepContextualAi: cfg.keep_contextual_ai !== false,
    title: effectiveTitle,
    message: cfg.message,
    preset: cfg.preset,
    startMs: hasValidStart ? startMs : null,
    endMs: hasValidEnd ? endMs : null,
    formattedStartBr,
    formattedEndBr,
    shortStartBr,
    shortEndBr,
    config: cfg
  };
}

export function isAiPeriodNoticeActive(rawConfig, now = Date.now()) {
  return evaluateAiPeriodNotice(rawConfig, now).isActive;
}

function extractDistinctiveNoticeTokens(message = '') {
  const norm = normalizeTextForPeriodMatch(message)
    .replace(/[^a-z0-9\s]/g, ' ');
  const tokens = [];
  for (const word of norm.split(/\s+/)) {
    if (word.length < 4) continue;
    if (PORTUGUESE_STOPWORDS.has(word)) continue;
    if (!tokens.includes(word)) {
      tokens.push(word);
    }
  }
  return tokens;
}

/**
 * Verifica nas mensagens recentes do robô na sessão ativa (`activeSessionMsgs`, após `startMs`)
 * se o comunicado de recesso / data de retorno já foi entregue ao cliente nesta conversa.
 */
export function hasPeriodNoticeAlreadyBeenAnnouncedInSession({
  activeSessionMsgs = [],
  periodNotice = null
} = {}) {
  if (!periodNotice?.isActive || !Array.isArray(activeSessionMsgs) || activeSessionMsgs.length === 0) {
    return false;
  }

  const endParts = Number.isFinite(periodNotice.endMs)
    ? extractSaoPauloParts(periodNotice.endMs)
    : null;
  const ddmmSlash = endParts ? `${endParts.day}/${endParts.month}` : '';
  const ddmmUnpadded = endParts
    ? `${Number(endParts.day)}/${Number(endParts.month)}`
    : '';
  const normShortEnd = normalizeTextForPeriodMatch(periodNotice.shortEndBr || '');
  const normTitle = normalizeTextForPeriodMatch(periodNotice.title || '');
  const normMessage = normalizeTextForPeriodMatch(periodNotice.message || '');
  const messageSnippet = normMessage.length >= 28 ? normMessage.slice(0, 42) : '';
  const distinctiveTokens = extractDistinctiveNoticeTokens(periodNotice.message || '');

  const PERIOD_CONTEXT_REGEX =
    /\b(recesso|ferias|feriado|manutencao|pausa\s+programada|retornaremos|retornamos|voltaremos|voltamos|reabriremos|reabrimos|atividades\s+normais)\b/;

  for (const msg of activeSessionMsgs) {
    if (!msg || typeof msg !== 'object') continue;
    const sender = safeTrimString(msg.sender_type).toLowerCase();
    const direction = safeTrimString(msg.direction).toLowerCase();

    const isBotOrStoreOutbound =
      sender === 'bot' ||
      sender === 'ia' ||
      (sender !== 'client' &&
        sender !== 'system' &&
        (direction === 'outgoing' || direction === 'outbound'));
    if (!isBotOrStoreOutbound) continue;

    // Ignora mensagens anteriores ao início do período (com 60s de tolerância de relógio)
    if (Number.isFinite(periodNotice.startMs) && msg.timestamp) {
      const msgMs = Date.parse(String(msg.timestamp));
      if (Number.isFinite(msgMs) && msgMs < periodNotice.startMs - 60_000) {
        continue;
      }
    }

    const rawText = safeTrimString(msg.text_content || msg.body || msg.content);
    if (!rawText) continue;
    const normText = normalizeTextForPeriodMatch(rawText);
    if (!normText) continue;

    const mentionsReturnDate = Boolean(
      (ddmmSlash && normText.includes(ddmmSlash)) ||
      (ddmmUnpadded && normText.includes(ddmmUnpadded)) ||
      (normShortEnd && normText.includes(normShortEnd))
    );

    const mentionsPeriodContext =
      PERIOD_CONTEXT_REGEX.test(normText) ||
      (normTitle.length >= 5 && normText.includes(normTitle));

    if (mentionsReturnDate && mentionsPeriodContext) {
      return true;
    }

    if (messageSnippet && normText.includes(messageSnippet)) {
      return true;
    }

    if (distinctiveTokens.length >= 4) {
      let hitCount = 0;
      for (const tok of distinctiveTokens) {
        if (normText.includes(tok)) hitCount += 1;
      }
      if (hitCount / distinctiveTokens.length >= 0.6) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Detecta se o cliente pediu explicitamente atendimento humano na mensagem atual.
 */
export function isExplicitCustomerHumanRequest(textMessage = '') {
  const norm = normalizeTextForPeriodMatch(textMessage);
  if (!norm) return false;
  return /\b(falar\s+com\s+(um\s+|uma\s+)?(atendente|humano|pessoa|alguem|gerente|suporte|operador)|chamar\s+(um\s+)?(atendente|humano|gerente)|atendente\s+humano|quero\s+(um\s+)?(atendente|humano)|transferir?\s+para\s+(atendente|humano)|me\s+passa\s+para\s+(um\s+)?(atendente|humano))\b/.test(
    norm
  );
}

/**
 * Detecta se o texto/imagem/motivo refere-se a bloqueio ou mensagem de erro ao tentar pedir
 * no site / cardápio digital / checkout durante o período de recesso ativo (ex.: caso Marco Antonio
 * enviando print com `error.message catch`, `loja fechada` ou carrinho bloqueado).
 */
export function isClosedCheckoutOrSiteErrorDuringPeriodNotice({
  textMessage = '',
  motivo = '',
  dificuldade = ''
} = {}) {
  if (isExplicitCustomerHumanRequest(textMessage)) {
    return false;
  }

  const combinedNorm = normalizeTextForPeriodMatch(
    `${safeTrimString(textMessage)} ${safeTrimString(motivo)} ${safeTrimString(dificuldade)}`
  );
  if (!combinedNorm) return false;

  const hasDigitalChannelOrVisionSignal =
    /\b(analise\s+visual|gemini\s+vision|imagem\s+enviada|print|site|cardapio\s+digital|cardapio\s+online|link|app|aplicativo|checkout|carrinho|finalizar\s+pedido|fechar\s+pedido)\b/.test(
      combinedNorm
    ) || /error\.message|\bcatch\b/.test(combinedNorm);

  const hasClosedOrCheckoutErrorSignal =
    /error\.message|\bcatch\b|\b(loja\s+fechada|estabelecimento\s+fechado|fora\s+do\s+horario|fechado\s+no\s+momento|nao\s+esta\s+aceitando\s+pedidos|pedidos\s+bloqueados|bloquead[oa]|erro\s+ao\s+(finalizar|enviar|fazer|fechar)|nao\s+consigo\s+(pedir|finalizar|fechar|comprar)|deu\s+erro|dando\s+erro|bug\s+no\s+site|problema\s+no\s+site|erro\s+no\s+(site|cardapio|sistema|app|link))\b/.test(
      combinedNorm
    );

  return hasDigitalChannelOrVisionSignal && hasClosedOrCheckoutErrorSignal;
}

/**
 * Constrói o bloco soberano de prompt para quando `periodNotice.isActive === true`.
 */
export function buildAiPeriodNoticeSovereignPrompt({
  periodNotice,
  alreadyAnnouncedInSession = false
} = {}) {
  if (!periodNotice?.isActive) return '';

  const periodWindowDesc = periodNotice.formattedStartBr
    ? `de **${periodNotice.formattedStartBr}** até **${periodNotice.formattedEndBr}**`
    : `até **${periodNotice.formattedEndBr}**`;

  const conversationalGuidance = !periodNotice.keepContextualAi
    ? [
        `- 3. **COMUNICADO OFICIAL DO ESTABELECIMENTO (MODO OBJETIVO DE PAUSA)**:`,
        `  • Recado oficial configurado pela direção: "${periodNotice.message}"`,
        alreadyAnnouncedInSession
          ? `  • Este cliente JÁ recebeu o aviso completo nesta sessão: responda de forma educada, breve e cordial sem repetir o texto inteiro palavra por palavra, apenas reforçando gentilmente que retornamos em **${periodNotice.formattedEndBr}**.`
          : `  • Comunique com simpatia o recado oficial acima e a data exata de retorno (**${periodNotice.formattedEndBr}**), mantendo a resposta breve, acolhedora e focada no aviso do período.`
      ].join('\n')
    : !alreadyAnnouncedInSession
    ? [
        `- 3. **COMUNICADO OFICIAL DO ESTABELECIMENTO (1ª RESPOSTA NESTA SESSÃO — AVISAR COM CALOR HUMANO + CONTEXTO)**:`,
        `  • Recado oficial configurado pelo lojista: "${periodNotice.message}"`,
        `  • Como este é o **primeiro aviso do período nesta conversa**, comunique de forma natural, calorosa e acolhedora a mensagem oficial acima e a data/horário de retorno (**${periodNotice.formattedEndBr}**), **AO MESMO TEMPO em que lê e responde diretamente ao contexto exato do que o cliente enviou** (texto, transcrição de áudio ou análise de imagem/foto)!`,
        `  • Se o cliente já fez uma pergunta específica (ex.: preço de um item, ingrediente, endereço, horário de retorno ou saudação de boas festas), responda a pergunta dele na mesma mensagem com total atenção e simpatia!`
      ].join('\n')
    : [
        `- 3. **INTELIGÊNCIA CONVERSACIONAL ANTI-REPETIÇÃO (AVISO JÁ ENTREGUE NESTA SESSÃO — NÃO SEJA UM ROBÔ REPETITIVO!)**:`,
        `  • Referência interna do recado oficial: "${periodNotice.message}"`,
        `  • ⛔ **PROIBIDO REPETIR O COMUNICADO COMPLETO COMO DISCO ARRANHADO**: você **JÁ AVISOU** este cliente sobre **${periodNotice.title}** e o retorno em **${periodNotice.formattedEndBr}** nesta mesma conversa!`,
        `  • Converse normalmente com inteligência contextual e empatia humana: retribua votos (ex.: "Feliz Ano Novo!", "Boas festas!", "Muito obrigado pelo carinho!"), responda dúvidas de cardápio, produtos, preços, acompanhamentos, promoções ou endereço usando livremente as ferramentas de leitura (\`Consultar_produtos_cardapio\`, \`Consultar_adicionais_produto\`, \`Verificar_preco_promocao_ao_vivo\`), e mencione brevemente que os pedidos reabrem em **${periodNotice.formattedEndBr}** APENAS se o cliente pedir para fazer/lançar um pedido agora.`
      ].join('\n');

  const orderBlockGuidance = periodNotice.blockOrders !== false
    ? `- 5. **BLOQUEIO SOBERANO DE LANÇAMENTO DE PEDIDOS E PIX ATÉ ${periodNotice.formattedEndBr}**:\n` +
      `  • Enquanto este período estiver ativo, é **TERMINANTEMENTE PROIBIDO** montar "Resumo do Pedido" para entrega/retirada imediata, prometer envio para a cozinha agora ou chamar ferramentas de criação/conversão de pedido e cobrança (\`Enviar_pedido_gastrofood\`, \`Iniciar_transacao_pix\`, \`Alterar_pagamento_pedido_pendente\`, \`Criar_pedido_totem\`).`
    : `- 5. **PEDIDOS LIBERADOS PELA CONFIGURAÇÃO DO PERÍODO**:\n` +
      `  • O lojista optou por manter \`block_orders = false\`; siga as instruções do recado oficial acima.`;

  return (
    `\n\n### [🏖️ RECADO / PAUSA PROGRAMADA POR PERÍODO DA EMPRESA — DIRETRIZ SOBERANA] ###\n` +
    `- 1. **STATUS OFICIAL VIGENTE**: A empresa encontra-se neste momento em **${periodNotice.title}** (${periodWindowDesc}), e retomará automaticamente o atendimento e as operações normais somente após **${periodNotice.formattedEndBr}**.\n` +
    `- 2. **PRECEDÊNCIA SOBERANA SOBRE HORÁRIOS HABITUAIS E GASTROFOOD (\`ANextOpening\`)**:\n` +
    `  • É **TERMINANTEMENTE PROIBIDO** dizer "abrimos hoje às...", "abrimos amanhã", "abrimos segunda-feira", "voltamos às 18h" ou "encerramos o atendimento apenas por hoje" com base na tabela semanal habitual ou no \`ANextOpening\` do ERP GastroFood!\n` +
    `  • A **ÚNICA** data/horário verdadeira de retorno e reabertura é **${periodNotice.formattedEndBr}** (sobrepõe qualquer trecho da Base RAG, correções antigas ou instruções de rotina diária).\n` +
    `${conversationalGuidance}\n` +
    `- 4. **GUARDA DE VISÃO COMPUTACIONAL / PRINT DE CARDÁPIO DIGITAL OU CHECKOUT BLOQUEADO**:\n` +
    `  • Se o cliente enviar print/foto (\`[Imagem enviada pelo Cliente — Análise Visual (Gemini Vision)]\`) ou relatar mensagem/erro ao tentar pedir no site, aplicativo ou cardápio digital (ex.: \`error.message catch\`, \`loja fechada\`, \`estabelecimento fechado\`, carrinho ou botão de finalizar bloqueado):\n` +
    `    1) Explique com gentileza e tranquilidade que o site/cardápio digital bloqueia a finalização de pedidos justamente porque estamos fechados para **${periodNotice.title}** até **${periodNotice.formattedEndBr}** — **NÃO se trata de um bug ou defeito técnico**!\n` +
    `    2) **NÃO chame \`Escalar_humano\`** e **NÃO gere alerta de erro técnico** por esse motivo (só chame \`Escalar_humano\` se o cliente pedir explicitamente para falar com um atendente humano!).\n` +
    `${orderBlockGuidance}\n`
  );
}

/**
 * Desativa automaticamente (`enabled: false, auto_unpaused_at: nowIso`) o `ai_period_notice`
 * no banco de dados quando `Date.parse(end_at) <= nowMs`.
 * Re-lê `companies.settings` antes do `update` para preservar integralmente todas as demais chaves
 * e dispara o evento UPDATE do Supabase Realtime para atualizar abas abertas dos operadores.
 *
 * Função idempotente e non-throwing.
 */
export async function autoExpireCompanyPeriodNoticeInDb({
  supabaseClient,
  tenantId,
  now = new Date()
} = {}) {
  try {
    const cleanTenantId = safeTrimString(tenantId);
    if (!cleanTenantId || typeof supabaseClient?.from !== 'function') {
      return { ok: false, expired: false, reason: 'missing_supabase_or_tenant' };
    }

    const nowMs = resolveNowMs(now);
    const nowIso = new Date(nowMs).toISOString();

    const { data: companyRow, error: readErr } = await supabaseClient
      .from('companies')
      .select('id, settings')
      .eq('id', cleanTenantId)
      .maybeSingle();

    if (readErr || !companyRow) {
      return {
        ok: false,
        expired: false,
        reason: readErr?.message || 'company_not_found'
      };
    }

    const currentSettings =
      companyRow.settings &&
      typeof companyRow.settings === 'object' &&
      !Array.isArray(companyRow.settings)
        ? companyRow.settings
        : {};

    const currentNotice = currentSettings.ai_period_notice;
    if (!currentNotice || typeof currentNotice !== 'object' || currentNotice.enabled !== true) {
      return { ok: true, expired: false, reason: 'already_disabled' };
    }

    const endMs = parseSaoPauloDateTimeToMs(currentNotice.end_at, {
      isEndOfDayIfDateOnly: true
    });
    if (!Number.isFinite(endMs) || endMs > nowMs) {
      return { ok: true, expired: false, reason: 'not_expired_yet' };
    }

    const updatedNotice = {
      ...currentNotice,
      enabled: false,
      auto_unpaused_at: nowIso
    };
    const nextSettings = {
      ...currentSettings,
      ai_period_notice: updatedNotice
    };

    const updateBuilder = supabaseClient
      .from('companies')
      .update({ settings: nextSettings })
      .eq('id', cleanTenantId);

    let updateError = null;
    if (typeof updateBuilder?.select === 'function') {
      const sel = updateBuilder.select('id, settings');
      const res = typeof sel?.maybeSingle === 'function' ? await sel.maybeSingle() : await sel;
      updateError = res?.error || null;
    } else {
      const res = await updateBuilder;
      updateError = res?.error || null;
    }

    if (updateError) {
      return { ok: false, expired: false, reason: updateError.message || 'update_failed' };
    }

    // Limpa cache de 4s do EventProcessor se carregado em memória
    import('../event-processor/index.js')
      .then((mod) => {
        mod?.EventProcessor?.tenantAiConfigCache?.delete?.(cleanTenantId);
      })
      .catch(() => {});

    return {
      ok: true,
      expired: true,
      tenantId: cleanTenantId,
      auto_unpaused_at: nowIso,
      settings: nextSettings
    };
  } catch (err) {
    return {
      ok: false,
      expired: false,
      reason: err?.message || String(err)
    };
  }
}
