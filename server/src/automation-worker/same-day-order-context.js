/**
 * Consciência de Pedidos Realizados no Dia & Preservação de Mensagens Automáticas da Loja
 * (`same-day-order-context.js`)
 *
 * Resolve dois cenários críticos de perda de memória da IA em produção:
 * 1. Cliente faz pedido no Cardápio Digital / GastroFood -> Automação envia `"⭐ Segue seu pedido ⭐"` ->
 *    Operador resolve o ticket (`"✅ Resolvido por..."`) -> Segundos/minutos depois no mesmo dia o cliente
 *    faz uma pergunta sobre o item pedido (ex: Bruno Godinho: Pedido Nº 14440 "1x Feijoada Media" às 12:41,
 *    ticket resolvido às 12:42:22, pergunta "A média serve bem duas pessoas?" às 12:42:48).
 * 2. Sessão iniciada diretamente por mensagem `sender_type = 'automation'` (`role = 'model'`) antes da
 *    primeira mensagem do cliente: impede que o sanitizador do Gemini descarte o cupom inicial do pedido.
 */

const SAO_PAULO_TZ = 'America/Sao_Paulo';

export function getSaoPauloDateKey(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: SAO_PAULO_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d); // YYYY-MM-DD
}

export function formatSaoPauloTimeHHMM(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: SAO_PAULO_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(d);
}

export function getStartOfTodaySaoPauloIso(now = new Date()) {
  const ymd = getSaoPauloDateKey(now);
  if (!ymd) {
    const fallback = new Date();
    fallback.setHours(0, 0, 0, 0);
    return fallback.toISOString();
  }
  // Brasília (America/Sao_Paulo) opera permanentemente em UTC-03:00
  return `${ymd}T00:00:00.000-03:00`;
}

function parseOrderCouponDetails(txt = '') {
  const lines = String(txt || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const pedMatch = txt.match(/\*?Pedido\s*N[°ºo]?\*?\s*:\s*(\d+)/i);
  const senhaMatch = txt.match(/\*?Senha\s*N[°ºo]?\*?\s*:\s*(\d+)/i);
  const orderNumber = pedMatch?.[1] || (senhaMatch?.[1] ? `Senha ${senhaMatch[1]}` : '');

  const isPickup = /RETIRADA\s+NO\s+BALC[ÃA]O|RETIRAR\s+NA\s+LOJA/i.test(txt);
  const endMatch = txt.match(/\*?End(?:ere[çc]o)?\*?\s*:\s*([^\r\n]+)/i);
  const bairroMatch = txt.match(/\*?Bairro\*?\s*:\s*([^\r\n]+)/i);
  const cidadeMatch = txt.match(/\*?Cidade\*?\s*:\s*([^\r\n]+)/i);

  const addressParts = [endMatch?.[1], bairroMatch?.[1], cidadeMatch?.[1]]
    .map((s) => String(s || '').trim())
    .filter(Boolean);

  const items = [];
  for (const ln of lines) {
    const itemMatch = ln.match(/^(\d+)\s+([A-Za-zÀ-ÿ0-9][^\r\n]*?)\s+(R\$\s*\d+(?:[.,]\d{2})?)\s*$/i);
    if (itemMatch) {
      const qty = itemMatch[1].trim();
      const rawName = itemMatch[2].replace(/\s{2,}/g, ' ').trim();
      const price = itemMatch[3].replace(/\s+/g, ' ').trim();
      if (!/^(subtotal|taxa|total|desconto|troco|pagamento)/i.test(rawName)) {
        items.push(`${qty}x ${rawName} (${price})`);
      }
      continue;
    }
    if (items.length > 0 && /^-->\s*/.test(ln)) {
      const sub = ln.replace(/^-->\s*/, '').trim();
      if (sub) {
        items[items.length - 1] += ` [${sub}]`;
      }
    }
  }

  const subtotalMatch = txt.match(/\*?Subtotal\s*\*?\s*:\s*\*?\s*(R\$\s*\d+(?:[.,]\d{2})?|\d+(?:[.,]\d{2}))/i);
  const taxaMatch = txt.match(/\*?Taxa\s+de\s+entrega\s*\*?\s*:\s*\*?\s*(R\$\s*\d+(?:[.,]\d{2})?|\d+(?:[.,]\d{2}))/i);
  const totalMatch = txt.match(/(?:^|\r?\n)\s*\*?Total\s*\*?\s*:\s*\*?\s*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+(?:[.,]\d{2})?)/i);
  const pagtoMatch = txt.match(/\*?Pagamento\s*\*?\s*:\s*([^\r\n]+)/i);

  const totalRaw = totalMatch?.[1] ? totalMatch[1].trim() : '';
  const totalFormatted = totalRaw
    ? (totalRaw.toUpperCase().startsWith('R$') ? totalRaw : `R$ ${totalRaw}`)
    : '';

  return {
    orderNumber,
    fulfillment: isPickup ? 'pickup' : 'delivery',
    fulfillmentText: isPickup
      ? 'Retirada no Balcão'
      : (addressParts.length > 0 ? `Entrega (${addressParts.join(' - ')})` : 'Entrega'),
    items,
    itemsSummary: items.join('; '),
    subtotalFormatted: subtotalMatch?.[1]?.trim() || '',
    deliveryFeeFormatted: taxaMatch?.[1]?.trim() || '',
    totalFormatted,
    payment: pagtoMatch?.[1]?.replace(/^\*+|\*+$/g, '').trim() || ''
  };
}

/**
 * Extrai todos os pedidos realizados pelo cliente no DIA ATUAL (`America/Sao_Paulo`),
 * independentemente de o ticket ter sido marcado como `Resolvido` no meio do atendimento,
 * atualizando o status operacional conforme mensagens subsequentes de preparo/entrega.
 */
export function extractSameDayOrdersFromMessages(messages = [], { now = new Date() } = {}) {
  if (!Array.isArray(messages) || messages.length === 0) return [];
  const todayKey = getSaoPauloDateKey(now);
  if (!todayKey) return [];

  const chronological = [...messages]
    .filter((m) => m && m.timestamp && getSaoPauloDateKey(m.timestamp) === todayKey)
    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  const ordersMap = new Map();
  let lastOrderKey = null;

  for (const m of chronological) {
    const txt = String(m.text_content || '').trim();
    if (!txt) continue;
    const sender = String(m.sender_type || '').toLowerCase();
    const isStoreMsg =
      sender === 'automation' ||
      sender === 'bot' ||
      sender === 'human' ||
      sender === 'agent' ||
      m.direction === 'outbound';
    if (!isStoreMsg) continue;

    // 1. Cupom oficial do PDV / Cardápio Digital ("⭐ Segue seu pedido ⭐")
    if (/Segue\s+seu\s+pedido/i.test(txt)) {
      const parsed = parseOrderCouponDetails(txt);
      const key = parsed.orderNumber ? `order:${parsed.orderNumber}` : `auto:${m.id || m.timestamp}`;
      const existing = ordersMap.get(key);
      const entry = {
        key,
        orderNumber: parsed.orderNumber || existing?.orderNumber || 'S/N',
        timeHHMM: formatSaoPauloTimeHHMM(m.timestamp) || existing?.timeHHMM || '',
        timestamp: m.timestamp,
        fulfillment: parsed.fulfillment,
        fulfillmentText: parsed.fulfillmentText,
        items: parsed.items.length > 0 ? parsed.items : (existing?.items || []),
        itemsSummary: parsed.itemsSummary || existing?.itemsSummary || 'Itens conforme cupom enviado no chat',
        subtotalFormatted: parsed.subtotalFormatted || existing?.subtotalFormatted || '',
        deliveryFeeFormatted: parsed.deliveryFeeFormatted || existing?.deliveryFeeFormatted || '',
        totalFormatted: parsed.totalFormatted || existing?.totalFormatted || '',
        payment: parsed.payment || existing?.payment || '',
        statusLabel: existing?.statusLabel || 'EM PREPARO'
      };
      ordersMap.set(key, entry);
      lastOrderKey = key;
      continue;
    }

    // 2. Pedido confirmado diretamente pela IA no chat ainda sem cupom PDV
    if (
      sender === 'bot' &&
      /pedido\s+confirmado\s+e\s+enviado\s+para\s+a\s+(?:nossa\s+)?cozinha|pedido\s+registrado\s+com\s+sucesso/i.test(txt) &&
      ordersMap.size === 0
    ) {
      const numMatch = txt.match(/pedido\s*(?:n[°ºo]|#)?\s*(\d{2,8})/i);
      const key = numMatch?.[1] ? `order:${numMatch[1]}` : `bot:${m.id || m.timestamp}`;
      ordersMap.set(key, {
        key,
        orderNumber: numMatch?.[1] || 'Recente (via WhatsApp)',
        timeHHMM: formatSaoPauloTimeHHMM(m.timestamp),
        timestamp: m.timestamp,
        fulfillment: 'delivery',
        fulfillmentText: 'Confirmado via atendimento WhatsApp',
        items: [],
        itemsSummary: 'Pedido confirmado pela IA hoje nesta conversa',
        subtotalFormatted: '',
        deliveryFeeFormatted: '',
        totalFormatted: '',
        payment: '',
        statusLabel: 'CONFIRMADO / EM PREPARO'
      });
      lastOrderKey = key;
      continue;
    }

    // 3. Atualizações operacionais do mesmo dia (Saiu para entrega / Pronto / Concluído / Cancelado)
    const statusNumMatch = txt.match(/\*?Pedido\s*N[°ºo]?\*?\s*:\s*(\d+)/i);
    const targetKey = (statusNumMatch?.[1] && ordersMap.has(`order:${statusNumMatch[1]}`))
      ? `order:${statusNumMatch[1]}`
      : lastOrderKey;

    if (targetKey && ordersMap.has(targetKey)) {
      const target = ordersMap.get(targetKey);
      if (/SEU\s+PEDIDO\s+EST[ÁA]\s+A\s+CAMINHO|saiu\s+para\s+(?:a\s+)?entrega/i.test(txt)) {
        target.statusLabel = 'SAIU PARA ENTREGA';
      } else if (/SEU\s+PEDIDO\s+EST[ÁA]\s+PRONTO|pronto\s+para\s+retirada/i.test(txt)) {
        target.statusLabel = 'PRONTO PARA RETIRADA';
      } else if (/SEU\s+PEDIDO\s+FOI\s+CONCLU[ÍI]DO|pedido\s+entregue/i.test(txt)) {
        target.statusLabel = 'CONCLUÍDO / ENTREGUE';
      } else if (/SEU\s+PEDIDO\s+FOI\s+CANCELADO|pedido\s+cancelado/i.test(txt)) {
        target.statusLabel = 'CANCELADO';
      }
    }
  }

  return [...ordersMap.values()];
}

/**
 * Constrói a seção de prompt injetada no System Prompt da IA sempre que o cliente já possui
 * pedido(s) realizado(s) no dia atual.
 */
export function buildSameDayOrderContextPromptSection(messages = [], { now = new Date() } = {}) {
  const orders = extractSameDayOrdersFromMessages(messages, { now });
  if (orders.length === 0) return '';

  const orderLines = orders.map((o) => {
    const valParts = [];
    if (o.subtotalFormatted) valParts.push(`Subtotal: ${o.subtotalFormatted}`);
    if (o.deliveryFeeFormatted) valParts.push(`Taxa: ${o.deliveryFeeFormatted}`);
    if (o.totalFormatted) valParts.push(`Total: ${o.totalFormatted}`);
    if (o.payment) valParts.push(`Pagamento: ${o.payment}`);

    return (
      `- **Pedido Nº ${o.orderNumber}** (registrado hoje${o.timeHHMM ? ` às ${o.timeHHMM}` : ''} — Status atual: **${o.statusLabel}**):\n` +
      `  * Itens já pedidos: ${o.itemsSummary}\n` +
      `  * Modalidade: ${o.fulfillmentText}` +
      (valParts.length > 0 ? `\n  * Valores/Pagamento: ${valParts.join(' | ')}` : '')
    );
  }).join('\n');

  return (
    `\n\n### 🚨 PEDIDO(S) DO CLIENTE JÁ REALIZADO(S) HOJE (CONTEXTO OBRIGATÓRIO DO DIA) ###\n` +
    `ATENÇÃO CRÍTICA: Este cliente **JÁ REALIZOU PEDIDO HOJE** (via Cardápio Digital, PDV ou WhatsApp), conforme comprovado pelas mensagens de hoje desta conversa — mesmo que o ticket tenha sido marcado como Resolvido logo antes da nova mensagem do cliente:\n` +
    `${orderLines}\n\n` +
    `**REGRAS INVIOLÁVEIS DE INTERPRETAÇÃO COM PEDIDO EM ANDAMENTO HOJE:**\n` +
    `1. **NUNCA aja como se o cliente ainda não tivesse feito pedido** e **NUNCA tente adicionar/vender novamente o mesmo prato/item que já consta no pedido de hoje** (exemplo real: se o cliente já pediu \`1x Feijoada Media\` no Pedido acima e perguntar *"A média serve bem duas pessoas?"*, responda tirando a dúvida e tranquilizando-o sobre o pedido que **já está registrado/em preparo** — **JAMAIS** pergunte *"Gostaria que eu adicione a Feijoada Média para você?"* nem diga *"Já deixei separada para você, quer adicionar bebida?"* como se estivesse montando um carrinho do zero!).\n` +
    `2. Se após tirar uma dúvida sobre o pedido atual o cliente responder *"Perfeito"*, *"Ótimo"*, *"Beleza"*, *"Só isso"*, *"Só a feijoada"* ou *"Obrigado"*, entenda que ele está **satisfeito mantendo apenas o pedido que já fez hoje** — confirme com simpatia que o pedido dele segue em andamento normalmente e **NÃO ofereça bebidas/acompanhamentos nem inicie novo pedido**.\n` +
    `3. **SOMENTE** inicie adição de itens ou novo pedido se o cliente **pedir explicitamente** para acrescentar algo a mais (ex: *"Consegue incluir uma Coca 2L no meu pedido?"* ou *"Quero fazer outro pedido"*). Nesse caso, deixe 100% explícito se ele deseja complementar o Pedido Nº ${orders[orders.length - 1].orderNumber} já em andamento ou lançar um pedido separado.\n`
  );
}

export const ACTIVE_SESSION_GAP_MS = 8 * 60 * 60 * 1000; // 8h de inatividade encerra a sessão anterior
export const RESOLVED_SAME_DAY_CONTINUITY_MS = 6 * 60 * 60 * 1000; // retomada pós-Resolvido no mesmo dia (<= 6h)

export function isResolvedTicketMarker(m) {
  if (!m || m.sender_type !== 'system') return false;
  const txt = String(m.text_content || '');
  return txt.includes('Resolvido por') || txt.includes('Resolvido em lote');
}

function toMs(ts) {
  const ms = ts ? new Date(ts).getTime() : NaN;
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Calcula o índice inicial da sessão ativa de atendimento (mensagens em ordem cronológica).
 *
 * Regras:
 * - Hiato > 8h entre mensagens não-system inicia nova sessão.
 * - Marcador `✅ Resolvido por...` encerra a sessão anterior, EXCETO quando o cliente retoma a conversa
 *   no MESMO DIA (America/Sao_Paulo) em até 6h da última interação anterior ao marcador.
 *   Caso Mayara (19/12/2026): Feijoada Média para consumo no local às 15:29, ticket resolvido às 15:49,
 *   cliente retomou às 16:17 citando a pergunta da IA — a IA não pode sofrer amnésia do assunto do dia.
 *
 * Retorna `{ startIndex, preservedAcrossResolvedMarker }`.
 */
export function computeActiveSessionStart(chronological = [], {
  sessionGapMs = ACTIVE_SESSION_GAP_MS,
  resolvedContinuityMs = RESOLVED_SAME_DAY_CONTINUITY_MS
} = {}) {
  const list = Array.isArray(chronological) ? chronological : [];
  let startIndex = 0;
  let lastActiveTs = null;
  let pendingCut = null;
  let preservedAcrossResolvedMarker = false;

  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    if (!m) continue;
    if (isResolvedTicketMarker(m)) {
      if (!pendingCut) {
        pendingCut = { prevStart: startIndex, prevActiveTs: lastActiveTs };
      }
      startIndex = i + 1;
      continue;
    }
    if (m.sender_type === 'system') continue;

    const curTs = toMs(m.timestamp);
    if (pendingCut) {
      const { prevStart, prevActiveTs } = pendingCut;
      pendingCut = null;
      const keepThread =
        prevActiveTs !== null &&
        curTs !== null &&
        curTs >= prevActiveTs &&
        curTs - prevActiveTs <= resolvedContinuityMs &&
        getSaoPauloDateKey(prevActiveTs) === getSaoPauloDateKey(curTs);
      if (keepThread) {
        startIndex = prevStart;
        preservedAcrossResolvedMarker = true;
      } else {
        // Corte definitivo pelo Resolvido (outro dia ou hiato longo): a sessão recomeça aqui.
        if (curTs !== null) lastActiveTs = curTs;
        continue;
      }
    }

    if (curTs !== null) {
      if (lastActiveTs !== null && curTs - lastActiveTs > sessionGapMs) {
        startIndex = i;
        preservedAcrossResolvedMarker = false;
      }
      lastActiveTs = curTs;
    }
  }

  return { startIndex, preservedAcrossResolvedMarker };
}

/**
 * Retorna as mensagens (sem `system`) da sessão ativa, preservando o fio do mesmo dia através de `Resolvido por`.
 */
export function selectActiveSessionMessages(chronological = [], options = {}) {
  const list = Array.isArray(chronological) ? chronological : [];
  const { startIndex } = computeActiveSessionStart(list, options);
  return list.slice(startIndex).filter((m) => m && m.sender_type !== 'system');
}

const WORD_END = '(?![A-Za-zÀ-ÿ0-9])';
const DINE_IN_INTENT_REGEX = new RegExp(
  `\\b(?:iremos|vamos|vou|irei|estamos\\s+indo|estou\\s+indo|passamos|passo)\\s+(?:at[ée]\\s+(?:o\\s+|a\\s+|ao\\s+)?|a[oa]\\s+|n[oa]\\s+)?(?:local|loja|restaurante|sal[aã]o|a[ií])${WORD_END}` +
  `|\\b(?:comer|consumir|almo[çc]ar|jantar)\\s+(?:a[ií]|l[aá]|no\\s+local|no\\s+sal[aã]o|na\\s+loja|no\\s+restaurante)${WORD_END}` +
  `|\\bconsumo\\s+no\\s+(?:local|sal[aã]o)${WORD_END}`,
  'i'
);
const ADVANCE_ORDER_REGEX = /\b(?:adiantad[oa]|adiantar|deixar?\s+(?:o\s+pedido\s+)?(?:pronto|adiantado|encaminhado)|pode\s+deixar\s+o\s+pedido|j[aá]\s+deixa\s+(?:pronto|adiantado))(?![A-Za-zÀ-ÿ0-9])/i;

export function detectDineInIntent(text = '') {
  return DINE_IN_INTENT_REGEX.test(String(text || ''));
}

export function detectAdvanceOrderIntent(text = '') {
  return ADVANCE_ORDER_REGEX.test(String(text || ''));
}

function compactLine(txt = '', max = 260) {
  const clean = String(txt || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/**
 * Seção de prompt que mantém o fio do atendimento do MESMO DIA quando um operador marcou `Resolvido`
 * e o cliente retomou a conversa (opcionalmente citando uma mensagem anterior), incluindo o fluxo de
 * pedido adiantado para CONSUMO NO SALÃO / chegada em X minutos.
 */
export function buildSameDayResolvedContinuityPromptSection(messages = [], {
  now = new Date(),
  currentText = '',
  resolveText = (m) => String(m?.text_content || '')
} = {}) {
  const todayKey = getSaoPauloDateKey(now);
  if (!todayKey || !Array.isArray(messages) || messages.length === 0) return '';

  const today = [...messages]
    .filter((m) => m && m.timestamp && getSaoPauloDateKey(m.timestamp) === todayKey)
    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  let lastMarkerIdx = -1;
  for (let i = today.length - 1; i >= 0; i--) {
    if (isResolvedTicketMarker(today[i])) { lastMarkerIdx = i; break; }
  }

  const beforeMarker = lastMarkerIdx >= 0
    ? today.slice(0, lastMarkerIdx).filter((m) => m.sender_type !== 'system')
    : [];
  const hasResumedThread = lastMarkerIdx >= 0 && beforeMarker.length > 0;

  const clientTexts = today
    .filter((m) => m.sender_type !== 'system' && !(m.direction === 'outbound' || ['bot', 'human', 'agent', 'automation'].includes(String(m.sender_type || '').toLowerCase())))
    .map((m) => resolveText(m));
  const allClientText = `${clientTexts.join('\n')}\n${currentText || ''}`;
  const dineIn = detectDineInIntent(allClientText);
  const advance = detectAdvanceOrderIntent(`${currentText || ''}\n${clientTexts.slice(-3).join('\n')}`);

  if (!hasResumedThread && !(dineIn && advance)) return '';

  // Pedido já registrado hoje (cupom PDV / confirmação da IA): a seção 🚨 de pedidos do dia tem prioridade —
  // NUNCA reconfirmar/reoferecer itens já pedidos nem oferecer bebidas (ex: Bruno Godinho, Pedido 14440).
  const sameDayOrders = extractSameDayOrdersFromMessages(messages, { now });
  const hasOrderAlreadyPlacedToday = sameDayOrders.length > 0;
  const placedOrderRule =
    `PEDIDO JÁ REALIZADO HOJE (seção 🚨 acima): siga aquela seção — NÃO reconfirme nem reofereça itens já pedidos, NÃO ofereça bebidas/acompanhamentos e trate um pedido novo como SEPARADO somente se o cliente pedir explicitamente.`;

  let section = '';
  if (hasResumedThread) {
    const markerTime = formatSaoPauloTimeHHMM(today[lastMarkerIdx].timestamp);
    const recap = beforeMarker.slice(-6).map((m) => {
      const sender = String(m.sender_type || '').toLowerCase();
      const who = (sender === 'bot') ? 'IA' : (sender === 'human' || sender === 'agent') ? 'Atendente' : (sender === 'automation' ? 'Automação' : (m.direction === 'outbound' ? 'Loja' : 'Cliente'));
      return `  - [${formatSaoPauloTimeHHMM(m.timestamp)}] ${who}: "${compactLine(resolveText(m))}"`;
    }).join('\n');

    section +=
      `\n\n### 🧵 CONTINUIDADE DO ATENDIMENTO DE HOJE (TICKET MARCADO COMO RESOLVIDO${markerTime ? ` ÀS ${markerTime}` : ''}, MAS O CLIENTE RETOMOU O MESMO ASSUNTO) ###\n` +
      `O ticket foi encerrado por um operador, porém o cliente voltou a falar HOJE. O marcador "Resolvido" NÃO apaga o assunto do dia. Últimas mensagens antes do encerramento:\n` +
      `${recap}\n` +
      `REGRAS OBRIGATÓRIAS:\n` +
      (hasOrderAlreadyPlacedToday
        ? `1. Interprete a nova mensagem do cliente no contexto do atendimento de hoje (dúvidas sobre o pedido já registrado, horários, retirada/chegada). NUNCA recomece do zero, NUNCA cumprimente como primeiro contato e NUNCA misture um pedido novo ao pedido já finalizado sem o cliente pedir explicitamente.\n`
        : `1. Interprete a nova mensagem do cliente como CONTINUAÇÃO direta deste assunto (pratos, tamanhos, quantidades, modalidade e perguntas pendentes que a própria loja fez). NUNCA recomece do zero, NUNCA cumprimente como primeiro contato e NUNCA troque o produto em discussão por outro genérico (ex: se falavam de Feijoada Média, JAMAIS pergunte "Quais itens ou lanches vocês vão querer?").\n`) +
      `2. Se a mensagem começar com "[Respondendo à mensagem: ...]", o cliente CITOU (reply do WhatsApp) aquela mensagem: responda exatamente à pergunta/proposta citada.\n` +
      (hasOrderAlreadyPlacedToday
        ? `3. ${placedOrderRule}\n`
        : `3. Confirme de forma contextualizada o item de interesse já mencionado (ex: "Vi que você tinha interesse na Feijoada Média! Vai ser 1 Feijoada Média mesmo?") antes de seguir para as próximas etapas.\n`);
  }

  if (dineIn) {
    section +=
      `\n### 🍽️ PEDIDO ADIANTADO PARA CONSUMO NO SALÃO / CHEGADA EM X MINUTOS ###\n` +
      `O cliente indicou que VAI ATÉ A LOJA para comer no local${advance ? ' e pediu para DEIXAR O PEDIDO ADIANTADO' : ''}. Regras:\n` +
      `1. NÃO é delivery: NUNCA peça endereço, CEP, nem cobre/cite taxa de entrega. Trate a modalidade como RETIRADA/CONSUMO NO LOCAL (taxa R$ 0,00).\n` +
      (hasOrderAlreadyPlacedToday
        ? `2. ${placedOrderRule}\n`
        : `2. Confirme o(s) item(ns) já escolhido(s) na conversa e a quantidade (ex: "Vai ser 1 Feijoada Média mesmo para deixarmos adiantada para vocês no salão?") e ofereça UMA vez bebida/suco para acompanhar.\n` +
          `3. Registre no pedido/observação ("complement") que é CONSUMO NO SALÃO com previsão de chegada informada pelo cliente (ex: "Consumo no salão — cliente chega em ~15 min"), confirme o nome para identificação na chegada e siga normalmente com pagamento/resumo conforme as regras da loja (ou combine pagamento no local se a loja permitir).\n`);
  }

  return section;
}

/**
 * Garante o contrato do Gemini (`history[0].role === 'user'` e alternância estrita `user <-> model`)
 * SEM descartar mensagens iniciais enviadas pela loja/automação (como `"⭐ Segue seu pedido ⭐"`
 * quando o cliente responde diretamente ao cupom enviado pelo Cardápio Digital).
 */
export function preserveLeadingStoreContextInHistory(rawHistory = []) {
  const valid = (Array.isArray(rawHistory) ? rawHistory : []).filter(
    (m) => m && (m.role === 'user' || m.role === 'model') && m.parts?.[0]?.text && String(m.parts[0].text).trim() !== ''
  );
  if (valid.length === 0) return [];

  const hasAnyUserTurn = valid.some((m) => m.role === 'user');
  if (!hasAnyUserTurn) return [];

  const normalized = [];
  if (valid[0].role === 'model') {
    normalized.push({
      role: 'user',
      parts: [{ text: '[Contexto da sessão atual: mensagem automática/anterior enviada pela loja ao cliente]' }]
    });
  }

  for (const msg of valid) {
    const text = String(msg.parts[0].text);
    if (normalized.length > 0 && normalized[normalized.length - 1].role === msg.role) {
      normalized[normalized.length - 1].parts[0].text += '\n' + text;
    } else {
      normalized.push({
        role: msg.role,
        parts: [{ text }]
      });
    }
  }

  return normalized;
}

/**
 * Consulta todas as mensagens de hoje da conversa no Supabase (independentemente de cortes de ticket Resolvido)
 * e retorna os pedidos ativos do dia e o bloco de instrução correspondente.
 */
export async function fetchSameDayOrderContextForConversation({
  supabase,
  tenantId,
  conversationId,
  now = new Date(),
  currentText = '',
  resolveText = undefined
} = {}) {
  if (!supabase || !tenantId || !conversationId) {
    return { orders: [], promptSection: '', continuitySection: '', todayMessages: [] };
  }
  try {
    const startIso = getStartOfTodaySaoPauloIso(now);
    const { data, error } = await supabase
      .from('messages')
      .select('id, sender_type, direction, timestamp, text_content, transcription, message_type')
      .eq('tenant_id', tenantId)
      .eq('conversation_id', conversationId)
      .gte('timestamp', startIso)
      .order('timestamp', { ascending: true })
      .limit(80);

    if (error || !Array.isArray(data) || data.length === 0) {
      return { orders: [], promptSection: '', continuitySection: '', todayMessages: [] };
    }

    const orders = extractSameDayOrdersFromMessages(data, { now });
    const promptSection = orders.length > 0 ? buildSameDayOrderContextPromptSection(data, { now }) : '';
    const continuitySection = buildSameDayResolvedContinuityPromptSection(data, {
      now,
      currentText,
      ...(typeof resolveText === 'function' ? { resolveText } : {})
    });
    return { orders, promptSection, continuitySection, todayMessages: data };
  } catch (err) {
    console.warn('[SameDayOrderContext] Aviso ao consultar pedidos do dia na conversa:', err?.message || err);
    return { orders: [], promptSection: '', continuitySection: '', todayMessages: [] };
  }
}
