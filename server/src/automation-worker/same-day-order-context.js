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
  now = new Date()
} = {}) {
  if (!supabase || !tenantId || !conversationId) {
    return { orders: [], promptSection: '', todayMessages: [] };
  }
  try {
    const startIso = getStartOfTodaySaoPauloIso(now);
    const { data, error } = await supabase
      .from('messages')
      .select('id, sender_type, direction, timestamp, text_content')
      .eq('tenant_id', tenantId)
      .eq('conversation_id', conversationId)
      .gte('timestamp', startIso)
      .order('timestamp', { ascending: true })
      .limit(80);

    if (error || !Array.isArray(data) || data.length === 0) {
      return { orders: [], promptSection: '', todayMessages: [] };
    }

    const orders = extractSameDayOrdersFromMessages(data, { now });
    const promptSection = orders.length > 0 ? buildSameDayOrderContextPromptSection(data, { now }) : '';
    return { orders, promptSection, todayMessages: data };
  } catch (err) {
    console.warn('[SameDayOrderContext] Aviso ao consultar pedidos do dia na conversa:', err?.message || err);
    return { orders: [], promptSection: '', todayMessages: [] };
  }
}
