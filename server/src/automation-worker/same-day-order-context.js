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

import {
  classifyPdvKdsAutomationMessage,
  getSaoPauloDateKey,
  formatSaoPauloTimeHHMM
} from './pdv-kds-lifecycle.js';

export { getSaoPauloDateKey, formatSaoPauloTimeHHMM };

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
  const classified = classifyPdvKdsAutomationMessage(txt);
  const lines = String(txt || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const pedMatch = txt.match(/\*?Pedido\s*N[°ºo]?\s*\*?\s*:\s*\*?\s*(\d+)/i);
  const senhaMatch = txt.match(/\*?Senha\s*N[°ºo]?\s*\*?\s*:\s*\*?\s*(\d+)/i);
  const orderNumber = pedMatch?.[1] || (senhaMatch?.[1] ? `Senha ${senhaMatch[1]}` : '');
  const isTotem = Boolean(senhaMatch?.[1] && !pedMatch?.[1]);

  const isPickup = isTotem || /RETIRADA\s+NO\s+BALC[ÃA]O|RETIRAR\s+NA\s+LOJA/i.test(txt);
  const endMatch = txt.match(/\*?End(?:ere[çc]o)?\s*\*?\s*:\s*\*?\s*([^\r\n]+)/i);
  const bairroMatch = txt.match(/\*?Bairro\s*\*?\s*:\s*\*?\s*([^\r\n]+)/i);
  const cidadeMatch = txt.match(/\*?Cidade\s*\*?\s*:\s*\*?\s*([^\r\n]+)/i);
  const compMatch = txt.match(/\*?Complemento\s*\*?\s*:\s*\*?\s*([^\r\n]+)/i);
  const refMatch = txt.match(/\*?Ponto\s+de\s+refer[êe]ncia\s*\*?\s*:\s*\*?\s*([^\r\n]+)/i);

  const addressParts = [endMatch?.[1], bairroMatch?.[1], cidadeMatch?.[1]]
    .map((s) => String(s || '').replace(/^\*+|\*+$/g, '').trim())
    .filter(Boolean);

  const items = Array.isArray(classified?.items) && classified.items.length > 0 ? [...classified.items] : [];
  if (items.length === 0) {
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
  }

  const subtotalMatch = txt.match(/\*?Subtotal\s*\*?\s*:\s*\*?\s*(R\$\s*\d+(?:[.,]\d{2})?|\d+(?:[.,]\d{2}))/i);
  const taxaMatch = txt.match(/\*?Taxa\s+de\s+entrega\s*\*?\s*:\s*\*?\s*(R\$\s*\d+(?:[.,]\d{2})?|\d+(?:[.,]\d{2}))/i);
  const totalMatch = txt.match(/(?:^|\r?\n)\s*(?:[🌟💰⭐*\s]*)\*?Total\s*\*?\s*:\s*\*?\s*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+(?:[.,]\d{2})?)/i);
  const pagtoMatch = txt.match(/\*?Pagamento\s*\*?\s*:\s*\*?\s*([^\r\n]+)/i);

  const totalRaw = totalMatch?.[1] ? totalMatch[1].trim() : '';
  const totalFormatted = totalRaw
    ? (totalRaw.toUpperCase().startsWith('R$') ? totalRaw : `R$ ${totalRaw}`)
    : (classified?.totalFormatted || '');

  return {
    orderNumber,
    senhaNumber: senhaMatch?.[1] || '',
    fulfillment: isTotem ? 'totem' : (isPickup ? 'pickup' : 'delivery'),
    fulfillmentText: isTotem
      ? `Salão / Totem (${orderNumber || 'Balcão'})`
      : isPickup
      ? 'Retirada no Balcão'
      : (addressParts.length > 0 ? `Entrega (${addressParts.join(' - ')})` : 'Entrega'),
    addressSummary: addressParts.join(' - '),
    complement: compMatch?.[1]?.replace(/^\*+|\*+$/g, '').trim() || '',
    reference: refMatch?.[1]?.replace(/^\*+|\*+$/g, '').trim() || '',
    items,
    itemsSummary: items.join('; '),
    subtotalFormatted: subtotalMatch?.[1]?.trim() || classified?.subtotalFormatted || '',
    deliveryFeeFormatted: taxaMatch?.[1]?.trim() || classified?.deliveryFeeFormatted || '',
    totalFormatted,
    payment: pagtoMatch?.[1]?.replace(/^\*+|\*+$/g, '').trim() || classified?.payment || ''
  };
}

function formatSimpleBrl(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return '';
  const [intPart, decPart] = num.toFixed(2).split('.');
  return `R$ ${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${decPart}`;
}

const BOT_ORDER_CREATED_REGEX =
  /(?:seu\s+)?pedido\s+(?:foi\s+)?(?:gerado|registrado|confirmado|criado|lan[çc]ado)\s+(?:com\s+sucesso|e\s+enviado\s+para\s+a\s+(?:nossa\s+)?cozinha)|pedido\s+confirmado\s+e\s+enviado\s+para\s+a\s+(?:nossa\s+)?cozinha/i;

const PIX_SHORT_LINK_EXTRACT_REGEX =
  /(?:https?:\/\/[^\s"'<>]+\/pix\/([A-Za-z0-9]{6,24})|\/pix\/([A-Za-z0-9]{6,24}))/i;

const PIX_PENDING_SIGNAL_REGEX =
  /(?:\/pix\/[A-Za-z0-9]{6,24}|000201[0-9A-Za-z]{15,}|br\.gov\.bcb\.pix|aguarda(?:ndo)?\s+(?:a\s+)?(?:confirma[cç][aã]o|pagamento|comprovante)[^\r\n]*\bpix\b|\bpix\s+online\b[^\r\n]*(?:aguarda|liberar|cozinha))/i;

const PIX_PAYMENT_RESOLVED_IN_CHAT_REGEX =
  /(?:pagamento\s+(?:via\s+pix\s+|pix\s+)?(?:confirmado|aprovado|recebido|identificado)|comprovante\s+pix\s+validado|(?:convertido|alterado|atualizado)\s+para\s+(?:cart[aã]o|cr[eé]dito|d[eé]bito|dinheiro)[^\r\n]*(?:liberado|enviado|cozinha|preparo))/i;

const PDV_CONFIRMATION_COUPON_REGEX =
  /Segue\s+seu\s+pedido|SEU\s+PEDIDO\s+EST[ÁA]\s+SENDO\s+PREPARADO/i;

/**
 * Extrai todos os pedidos realizados pelo cliente no DIA ATUAL (`America/Sao_Paulo`),
 * independentemente de o ticket ter sido marcado como `Resolvido` no meio do atendimento,
 * atualizando o status operacional conforme mensagens subsequentes de preparo/entrega.
 */
export function extractSameDayOrdersFromMessages(
  messages = [],
  { now = new Date(), pendingPixLinks = [], resolvedPixLinks = [] } = {}
) {
  const safeMsgs = Array.isArray(messages) ? messages : [];
  const safePendingLinks = Array.isArray(pendingPixLinks) ? pendingPixLinks : [];
  const safeResolvedLinks = Array.isArray(resolvedPixLinks) ? resolvedPixLinks : [];

  if (safeMsgs.length === 0 && safePendingLinks.length === 0) return [];
  const todayKey = getSaoPauloDateKey(now);
  if (!todayKey) return [];

  const resolvedShortCodes = new Set(
    safeResolvedLinks
      .map((r) => String(r?.short_code || r?.shortCode || '').trim())
      .filter(Boolean)
  );
  const resolvedOrderNumbers = new Set(
    safeResolvedLinks
      .map((r) => String(r?.order_number || r?.orderNumber || '').replace(/^#/, '').trim())
      .filter(Boolean)
  );

  const chronological = [...safeMsgs]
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

    // 1. Cupom oficial do PDV / Cardápio Digital ("⭐ Segue seu pedido ⭐") OU Confirmação Desktop PDV ("✨ SEU PEDIDO ESTÁ SENDO PREPARADO! ✨")
    const classified = classifyPdvKdsAutomationMessage(txt);
    if (
      PDV_CONFIRMATION_COUPON_REGEX.test(txt) ||
      classified.kind === 'PDV_ORDER_COUPON' ||
      classified.kind === 'PDV_TOTEM_ORDER_COUPON' ||
      classified.kind === 'PDV_PREP_CONFIRMATION'
    ) {
      const parsed = parseOrderCouponDetails(txt);
      const key = parsed.orderNumber
        ? `order:${parsed.orderNumber}`
        : (lastOrderKey && (ordersMap.get(lastOrderKey)?.orderNumber === 'S/N' || ordersMap.get(lastOrderKey)?.isPendingPix)
            ? lastOrderKey
            : `auto:${m.id || m.timestamp}`);
      const existing = ordersMap.get(key);
      const prevWasPendingPix = existing?.stage === 'PIX_PENDENTE' || existing?.isPendingPix === true;
      const nextStage = (!existing?.stage || prevWasPendingPix) ? 'EM_PREPARO' : existing.stage;
      const nextStatusLabel = (!existing?.statusLabel || prevWasPendingPix) ? 'EM PREPARO' : existing.statusLabel;

      const entry = {
        key,
        orderNumber: parsed.orderNumber || existing?.orderNumber || 'S/N',
        senhaNumber: parsed.senhaNumber || existing?.senhaNumber || '',
        timeHHMM: formatSaoPauloTimeHHMM(m.timestamp) || existing?.timeHHMM || '',
        timestamp: existing?.timestamp || m.timestamp,
        prepStartedAt: existing?.prepStartedAt || m.timestamp,
        readyAt: existing?.readyAt || null,
        dispatchedAt: existing?.dispatchedAt || null,
        completedAt: existing?.completedAt || null,
        courierName: existing?.courierName || null,
        etaMinutes: existing?.etaMinutes ?? null,
        reviewUrl: existing?.reviewUrl || null,
        fulfillment: parsed.fulfillment,
        fulfillmentText: parsed.fulfillmentText,
        items: parsed.items.length > 0 ? parsed.items : (existing?.items || []),
        itemsSummary: parsed.itemsSummary || existing?.itemsSummary || 'Itens conforme cupom enviado no chat',
        subtotalFormatted: parsed.subtotalFormatted || existing?.subtotalFormatted || '',
        deliveryFeeFormatted: parsed.deliveryFeeFormatted || existing?.deliveryFeeFormatted || '',
        totalFormatted: parsed.totalFormatted || existing?.totalFormatted || '',
        payment: parsed.payment || existing?.payment || '',
        stage: nextStage,
        statusLabel: nextStatusLabel,
        hasPdvConfirmation: true,
        isPendingPix: false,
        pixShortCode: existing?.pixShortCode || ''
      };
      ordersMap.set(key, entry);
      lastOrderKey = key;
      continue;
    }

    // 2. Pedido confirmado/gerado diretamente pela IA no chat OU link de cobrança `/pix/<shortCode>` ainda sem cupom PDV
    const pixLinkMatch = txt.match(PIX_SHORT_LINK_EXTRACT_REGEX);
    const extractedShortCode = pixLinkMatch?.[1] || pixLinkMatch?.[2] || '';
    const isBotOrderConfirmation = BOT_ORDER_CREATED_REGEX.test(txt);
    const hasPixPendingSignal =
      Boolean(extractedShortCode) ||
      (sender === 'bot' && PIX_PENDING_SIGNAL_REGEX.test(txt) && !PIX_PAYMENT_RESOLVED_IN_CHAT_REGEX.test(txt));

    if (sender === 'bot' && (isBotOrderConfirmation || Boolean(extractedShortCode))) {
      const numMatch =
        txt.match(/\*?Pedido\s*(?:N[°ºo]\.?|#)\s*\*?\s*:?\s*\*?\s*#?(\d{2,8})/i) ||
        txt.match(/\bpedido\s+#?(\d{3,8})\b/i);
      const extractedOrderNum = numMatch?.[1] ? String(numMatch[1]).trim() : '';
      const valMatch = txt.match(
        /(?:\*?total\*?|\*?valor\*?)\s*:?\s*\*?\s*(R\$\s*\d{1,3}(?:\.\d{3})*,\d{2}|R\$\s*\d+(?:[.,]\d{2})?)/i
      );
      const extractedTotal = valMatch?.[1] ? valMatch[1].replace(/\s+/g, ' ').trim() : '';

      const key = extractedOrderNum
        ? `order:${extractedOrderNum}`
        : (Boolean(extractedShortCode) && lastOrderKey
            ? lastOrderKey
            : (ordersMap.size === 0 ? `bot:${m.id || m.timestamp}` : null));

      if (key) {
        const existing = ordersMap.get(key);
        const alreadyConfirmedInPdv = Boolean(existing?.hasPdvConfirmation);
        const isResolvedInPixTable =
          (extractedShortCode && resolvedShortCodes.has(extractedShortCode)) ||
          (extractedOrderNum && resolvedOrderNumbers.has(extractedOrderNum));
        const markAsPendingPix = hasPixPendingSignal && !alreadyConfirmedInPdv && !isResolvedInPixTable;

        ordersMap.set(key, {
          key,
          orderNumber: extractedOrderNum || existing?.orderNumber || 'Recente (via WhatsApp)',
          senhaNumber: existing?.senhaNumber || '',
          timeHHMM: existing?.timeHHMM || formatSaoPauloTimeHHMM(m.timestamp),
          timestamp: existing?.timestamp || m.timestamp,
          prepStartedAt: markAsPendingPix ? null : (existing?.prepStartedAt || m.timestamp),
          readyAt: existing?.readyAt || null,
          dispatchedAt: existing?.dispatchedAt || null,
          completedAt: existing?.completedAt || null,
          courierName: existing?.courierName || null,
          etaMinutes: existing?.etaMinutes ?? null,
          reviewUrl: existing?.reviewUrl || null,
          fulfillment: existing?.fulfillment || 'delivery',
          fulfillmentText: existing?.fulfillmentText || 'Confirmado via atendimento WhatsApp',
          items: existing?.items || [],
          itemsSummary: existing?.itemsSummary || (markAsPendingPix
            ? 'Pedido gerado via WhatsApp aguardando pagamento Pix (Status=1)'
            : 'Pedido confirmado pela IA hoje nesta conversa'),
          subtotalFormatted: existing?.subtotalFormatted || '',
          deliveryFeeFormatted: existing?.deliveryFeeFormatted || '',
          totalFormatted: extractedTotal || existing?.totalFormatted || '',
          payment: markAsPendingPix
            ? 'Pix Online (PENDENTE — Status=1)'
            : (existing?.payment || (isResolvedInPixTable ? 'Confirmado' : '')),
          stage: alreadyConfirmedInPdv
            ? existing.stage
            : (markAsPendingPix ? 'PIX_PENDENTE' : (existing?.stage === 'PIX_PENDENTE' && !isResolvedInPixTable ? 'PIX_PENDENTE' : (existing?.stage || 'EM_PREPARO'))),
          statusLabel: alreadyConfirmedInPdv
            ? existing.statusLabel
            : (markAsPendingPix
                ? 'PIX PENDENTE (STATUS=1 — AGUARDANDO PAGAMENTO)'
                : (existing?.stage === 'PIX_PENDENTE' && !isResolvedInPixTable
                    ? existing.statusLabel
                    : (existing?.statusLabel && existing.stage !== 'PIX_PENDENTE' ? existing.statusLabel : 'CONFIRMADO / EM PREPARO'))),
          hasPdvConfirmation: alreadyConfirmedInPdv,
          isPendingPix: alreadyConfirmedInPdv ? false : (markAsPendingPix || Boolean(existing?.isPendingPix && !isResolvedInPixTable)),
          pixShortCode: extractedShortCode || existing?.pixShortCode || ''
        });
        lastOrderKey = key;
        continue;
      }
    }

    // Se uma mensagem posterior da loja/IA confirmar explicitamente conversão ou validação do Pix, promove pedido pendente se não há link PENDING no banco
    if (sender === 'bot' && PIX_PAYMENT_RESOLVED_IN_CHAT_REGEX.test(txt) && lastOrderKey && ordersMap.has(lastOrderKey)) {
      const target = ordersMap.get(lastOrderKey);
      const stillPendingInExplicitList = safePendingLinks.some((pl) => {
        const plStatus = String(pl?.status || 'PENDING').toUpperCase();
        if (plStatus !== 'PENDING') return false;
        const plNum = String(pl?.order_number || pl?.orderNumber || '').replace(/^#/, '').trim();
        const plCode = String(pl?.short_code || pl?.shortCode || '').trim();
        return (plNum && plNum === String(target.orderNumber)) || (plCode && plCode === target.pixShortCode);
      });
      if (target.isPendingPix && !stillPendingInExplicitList) {
        target.isPendingPix = false;
        target.stage = 'EM_PREPARO';
        target.statusLabel = 'CONFIRMADO / EM PREPARO';
        target.prepStartedAt = target.prepStartedAt || m.timestamp;
      }
    }

    // 3. Atualizações operacionais do mesmo dia (Saiu para entrega / Pronto / Concluído / Cancelado)
    // Suporta `*Pedido N°:* 14453` (dois-pontos dentro dos asteriscos!) e vincula número ao pedido S/N do Desktop PDV
    const statusNumMatch = txt.match(/\*?Pedido\s*N[°ºo]?\s*\*?\s*:\s*\*?\s*(\d+)/i);
    const statusNum = statusNumMatch?.[1] || classified.orderNumber || null;
    let targetKey = (statusNum && ordersMap.has(`order:${statusNum}`))
      ? `order:${statusNum}`
      : lastOrderKey;

    // Se ainda não havia cupom anterior (ex: cliente só recebeu SEU PEDIDO ESTÁ A CAMINHO ou Pronto), cria entrada do pedido do dia
    if (!targetKey && classified.isCustomerOrderEvent && (statusNum || classified.kind === 'PDV_OUT_FOR_DELIVERY' || classified.kind === 'KDS_CUSTOMER_READY_PICKUP')) {
      const syntheticKey = statusNum ? `order:${statusNum}` : `auto:${m.id || m.timestamp}`;
      ordersMap.set(syntheticKey, {
        key: syntheticKey,
        orderNumber: statusNum || (classified.senhaNumber ? `Senha ${classified.senhaNumber}` : 'S/N'),
        senhaNumber: classified.senhaNumber || '',
        timeHHMM: formatSaoPauloTimeHHMM(m.timestamp),
        timestamp: m.timestamp,
        prepStartedAt: null,
        readyAt: null,
        dispatchedAt: null,
        completedAt: null,
        courierName: null,
        etaMinutes: null,
        reviewUrl: null,
        fulfillment: classified.modality || 'delivery',
        fulfillmentText: classified.addressSummary ? `Entrega (${classified.addressSummary})` : 'Entrega',
        items: [],
        itemsSummary: 'Pedido em andamento hoje',
        subtotalFormatted: '',
        deliveryFeeFormatted: '',
        totalFormatted: '',
        payment: '',
        stage: 'EM_PREPARO',
        statusLabel: 'EM PREPARO'
      });
      targetKey = syntheticKey;
      lastOrderKey = syntheticKey;
    }

    if (targetKey && ordersMap.has(targetKey)) {
      const target = ordersMap.get(targetKey);
      if (statusNum && (target.orderNumber === 'S/N' || target.orderNumber === 'Recente (via WhatsApp)')) {
        target.orderNumber = statusNum;
      }
      if (classified.kind === 'PDV_OUT_FOR_DELIVERY' || /SEU\s+PEDIDO\s+EST[ÁA]\s+A\s+CAMINHO|saiu\s+para\s+(?:a\s+)?entrega/i.test(txt)) {
        target.stage = 'SAIU_PARA_ENTREGA';
        target.statusLabel = 'SAIU PARA ENTREGA';
        target.hasPdvConfirmation = true;
        target.isPendingPix = false;
        target.dispatchedAt = m.timestamp;
        target.dispatchedHHMM = formatSaoPauloTimeHHMM(m.timestamp);
        if (classified.courierName) target.courierName = classified.courierName;
        if (classified.etaMinutes != null) target.etaMinutes = classified.etaMinutes;
        if (classified.addressSummary && (!target.fulfillmentText || target.fulfillmentText === 'Entrega')) {
          target.fulfillmentText = `Entrega (${classified.addressSummary})`;
        }
      } else if (
        classified.kind === 'KDS_CUSTOMER_READY_PICKUP' ||
        /SEU\s+PEDIDO\s+EST[ÁA]\s+PRONTO|O\s+seu\s+pedido\s+est[áa]\s+pronto|pronto\s+e\s+aguardando\s+retirada|pronto\s+para\s+retirada/i.test(txt)
      ) {
        target.stage = 'PRONTO_RETIRADA';
        target.statusLabel = 'PRONTO PARA RETIRADA';
        target.hasPdvConfirmation = true;
        target.isPendingPix = false;
        target.readyAt = m.timestamp;
        target.readyHHMM = formatSaoPauloTimeHHMM(m.timestamp);
        if (classified.reviewUrl) target.reviewUrl = classified.reviewUrl;
      } else if (classified.kind === 'PDV_ORDER_COMPLETED' || /SEU\s+PEDIDO\s+FOI\s+CONCLU[ÍI]DO|pedido\s+entregue/i.test(txt)) {
        target.stage = 'CONCLUIDO';
        target.statusLabel = 'CONCLUÍDO / ENTREGUE';
        target.hasPdvConfirmation = true;
        target.isPendingPix = false;
        target.completedAt = m.timestamp;
        target.completedHHMM = formatSaoPauloTimeHHMM(m.timestamp);
        if (classified.reviewUrl) target.reviewUrl = classified.reviewUrl;
      } else if (classified.kind === 'PDV_ORDER_CANCELLED' || /SEU\s+PEDIDO\s+FOI\s+CANCELADO|pedido\s+cancelado/i.test(txt)) {
        target.stage = 'CANCELADO';
        target.statusLabel = 'CANCELADO';
        target.isPendingPix = false;
      }
    }
  }

  // 4. Mescla links ativos de `pix_payment_links` (`status = 'PENDING'`) do mesmo dia quando ainda NÃO houve cupom PDV posterior
  for (const link of safePendingLinks) {
    if (!link || typeof link !== 'object') continue;
    const rawStatus = String(link.status || 'PENDING').trim().toUpperCase();
    if (rawStatus !== 'PENDING') continue;

    const linkCreatedTs = link.created_at || link.createdAt || null;
    if (linkCreatedTs && getSaoPauloDateKey(linkCreatedTs) && getSaoPauloDateKey(linkCreatedTs) !== todayKey) {
      continue;
    }

    const linkCreatedMs = linkCreatedTs ? new Date(linkCreatedTs).getTime() : 0;
    const cleanOrderNum = String(link.order_number || link.orderNumber || '').replace(/^#/, '').trim();
    const shortCode = String(link.short_code || link.shortCode || '').trim();
    const amountFmt = link.amountFormatted || formatSimpleBrl(link.amount);

    const hasSubsequentPdvCouponInMsgs = chronological.some((m) => {
      const mMs = m.timestamp ? new Date(m.timestamp).getTime() : 0;
      if (linkCreatedMs > 0 && mMs > 0 && mMs < linkCreatedMs) return false;
      const sender = String(m.sender_type || '').toLowerCase();
      const isStore = sender === 'automation' || sender === 'bot' || sender === 'human' || sender === 'agent' || m.direction === 'outbound';
      if (!isStore) return false;
      const txt = String(m.text_content || '');
      if (!PDV_CONFIRMATION_COUPON_REGEX.test(txt)) return false;
      if (!cleanOrderNum) return true;
      const parsed = parseOrderCouponDetails(txt);
      return !parsed.orderNumber || parsed.orderNumber === cleanOrderNum;
    });

    if (hasSubsequentPdvCouponInMsgs) continue;

    const key = cleanOrderNum ? `order:${cleanOrderNum}` : `pix:${shortCode || 'pending'}`;
    const existing = ordersMap.get(key);
    if (existing?.hasPdvConfirmation) continue;

    ordersMap.set(key, {
      key,
      orderNumber: cleanOrderNum || existing?.orderNumber || 'Pendente',
      senhaNumber: existing?.senhaNumber || '',
      timeHHMM: existing?.timeHHMM || (linkCreatedTs ? formatSaoPauloTimeHHMM(linkCreatedTs) : ''),
      timestamp: existing?.timestamp || linkCreatedTs || new Date(now).toISOString(),
      prepStartedAt: null,
      readyAt: null,
      dispatchedAt: null,
      completedAt: null,
      courierName: null,
      etaMinutes: null,
      reviewUrl: null,
      fulfillment: existing?.fulfillment || 'delivery',
      fulfillmentText: existing?.fulfillmentText || 'Aguardando confirmação Pix para envio à cozinha',
      items: existing?.items || [],
      itemsSummary: existing?.itemsSummary || 'Pedido gerado aguardando confirmação de pagamento Pix (Status=1)',
      subtotalFormatted: existing?.subtotalFormatted || '',
      deliveryFeeFormatted: existing?.deliveryFeeFormatted || '',
      totalFormatted: amountFmt || existing?.totalFormatted || '',
      payment: 'Pix Online (PENDENTE — Status=1)',
      stage: 'PIX_PENDENTE',
      statusLabel: 'PIX PENDENTE (STATUS=1 — AGUARDANDO PAGAMENTO)',
      hasPdvConfirmation: false,
      isPendingPix: true,
      pixShortCode: shortCode || existing?.pixShortCode || ''
    });
  }

  return [...ordersMap.values()];
}

function buildPendingPixCriticalPromptAlerts(orders = []) {
  const pendingOrders = (Array.isArray(orders) ? orders : []).filter(
    (o) => o && (o.isPendingPix === true || o.stage === 'PIX_PENDENTE') && !o.hasPdvConfirmation
  );
  if (pendingOrders.length === 0) return '';

  return pendingOrders
    .map((o) => {
      const num = String(o.orderNumber || 'S/N').replace(/^#/, '').trim() || 'S/N';
      return (
        `🚨 [ALERTA CRÍTICO — PEDIDO #${num} COM PIX PENDENTE (STATUS=1 NO GASTROFOOD)]: ` +
        `Este pedido AINDA NÃO FOI PAGO NEM INTEGRADO AO PDV/COZINHA! ` +
        `É TERMINANTEMENTE PROIBIDO dizer que o pedido está na cozinha, sendo preparado ou saindo para entrega! ` +
        `Informe com transparência que o pedido aguarda confirmação/comprovante do Pix para entrar em preparo na cozinha, ` +
        `ou ofereça converter agora mesmo para Cartão (Crédito/Débito) ou Dinheiro na entrega usando a ferramenta Alterar_pagamento_pedido_pendente.`
      );
    })
    .join('\n');
}

/**
 * Constrói a seção de prompt injetada no System Prompt da IA sempre que o cliente já possui
 * pedido(s) realizado(s) no dia atual.
 */
export function buildSameDayOrderContextPromptSection(
  messages = [],
  { now = new Date(), pendingPixLinks = [], resolvedPixLinks = [] } = {}
) {
  const orders = extractSameDayOrdersFromMessages(messages, {
    now,
    pendingPixLinks,
    resolvedPixLinks
  });
  if (orders.length === 0) return '';

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();

  const orderLines = orders.map((o) => {
    const valParts = [];
    if (o.subtotalFormatted) valParts.push(`Subtotal: ${o.subtotalFormatted}`);
    if (o.deliveryFeeFormatted) valParts.push(`Taxa: ${o.deliveryFeeFormatted}`);
    if (o.totalFormatted) valParts.push(`Total: ${o.totalFormatted}`);
    if (o.payment) valParts.push(`Pagamento: ${o.payment}`);

    const stageDetails = [];
    if (o.stage === 'PIX_PENDENTE' || o.isPendingPix) {
      stageDetails.push('AGUARDANDO PAGAMENTO PIX (Status=1 — AINDA NÃO ENVIADO AO PDV/COZINHA)');
    } else if (o.stage === 'EM_PREPARO' && o.prepStartedAt) {
      const elapsedMin = Math.max(0, Math.round((nowMs - new Date(o.prepStartedAt).getTime()) / 60000));
      if (Number.isFinite(elapsedMin)) {
        stageDetails.push(`Tempo em preparo: ~${elapsedMin} min`);
      }
    } else if (o.stage === 'PRONTO_RETIRADA') {
      const labelRef = o.senhaNumber ? `Senha #${o.senhaNumber}` : `Pedido #${o.orderNumber}`;
      stageDetails.push(`Pronto para retirada no balcão (${labelRef})${o.readyHHMM ? ` desde ${o.readyHHMM}` : ''}`);
    } else if (o.stage === 'SAIU_PARA_ENTREGA') {
      if (o.courierName) stageDetails.push(`Entregador em rota: ${o.courierName}`);
      if (o.dispatchedHHMM) stageDetails.push(`Saída da loja: ${o.dispatchedHHMM}`);
      if (o.etaMinutes != null) stageDetails.push(`Previsão estimada no despacho: ~${o.etaMinutes} min`);
      if (o.dispatchedAt) {
        const transitMin = Math.max(0, Math.round((nowMs - new Date(o.dispatchedAt).getTime()) / 60000));
        if (Number.isFinite(transitMin)) stageDetails.push(`Tempo desde a saída: ~${transitMin} min`);
      }
    } else if (o.stage === 'CONCLUIDO') {
      if (o.completedHHMM) stageDetails.push(`Concluído às ${o.completedHHMM}`);
      if (o.reviewUrl) stageDetails.push(`Link de avaliação: ${o.reviewUrl}`);
    }

    return (
      `- **Pedido Nº ${o.orderNumber}** (registrado hoje${o.timeHHMM ? ` às ${o.timeHHMM}` : ''} — Etapa em tempo real: **${o.stage || 'EM_PREPARO'} (${o.statusLabel})**):\n` +
      `  * Itens já pedidos: ${o.itemsSummary}\n` +
      `  * Modalidade: ${o.fulfillmentText}` +
      (valParts.length > 0 ? `\n  * Valores/Pagamento: ${valParts.join(' | ')}` : '') +
      (stageDetails.length > 0 ? `\n  * Logística em tempo real: ${stageDetails.join(' | ')}` : '')
    );
  }).join('\n');

  const latestOrder = orders[orders.length - 1];
  const itemChangeRule =
    latestOrder.stage === 'SAIU_PARA_ENTREGA'
      ? `4. **PEDIDO JÁ SAIU PARA ENTREGA (${latestOrder.courierName ? `Entregador: ${latestOrder.courierName}` : 'motoboy já em rota'})**: Se o cliente perguntar *"Meu pedido já saiu?"* ou *"Quem é o entregador?"*, informe com precisão o horário de saída${latestOrder.dispatchedHHMM ? ` (${latestOrder.dispatchedHHMM})` : ''}${latestOrder.courierName ? `, o nome do entregador (*${latestOrder.courierName}*)` : ''}${latestOrder.etaMinutes != null ? ` e a previsão estimada (${latestOrder.etaMinutes} min)` : ''}. Se o cliente pedir para **alterar ou acrescentar um item** neste pedido, explique com muita educação e transparência que o entregador${latestOrder.courierName ? ` *${latestOrder.courierName}*` : ''} já saiu da loja com o Pedido Nº ${latestOrder.orderNumber}, oferecendo lançar um pedido complementar separado ou acionar a equipe da loja se necessário.\n`
      : latestOrder.stage === 'PRONTO_RETIRADA'
      ? `4. **PEDIDO JÁ ESTÁ PRONTO NO BALCÃO (${latestOrder.senhaNumber ? `Senha #${latestOrder.senhaNumber}` : `Pedido Nº ${latestOrder.orderNumber}`})**: Informe com alegria que o pedido já está prontinho aguardando retirada no balcão! Se o cliente pedir alteração de preparo agora, explique gentilmente que o prato já foi finalizado e embalado, oferecendo um complemento à parte se desejar.\n`
      : latestOrder.stage === 'CONCLUIDO'
      ? `4. **PEDIDO CONCLUÍDO / PÓS-ENTREGA**: Se o cliente agradecer ou elogiar, retribua com carinho${latestOrder.reviewUrl ? ` e convide-o gentilmente a avaliar no link ${latestOrder.reviewUrl}` : ''}. Se relatar qualquer problema pós-entrega (item faltando, errado ou frio), acolha com máxima empatia, peça desculpas sinceras, registre anotação interna CRM e NUNCA ofereça cardápio de vendas.\n`
      : (latestOrder.stage === 'PIX_PENDENTE' || latestOrder.isPendingPix)
      ? `4. **PIX PENDENTE (STATUS=1 — AINDA FORA DA COZINHA)**: O Pedido Nº ${latestOrder.orderNumber} AINDA NÃO ENTROU EM PREPARO NA COZINHA porque aguarda confirmação do Pix! JAMAIS diga que está sendo preparado ou saindo para entrega; explique com empatia que aguarda a confirmação/comprovante do Pix para liberar o preparo na cozinha ou ofereça converter para Cartão de Crédito, Cartão de Débito ou Dinheiro na entrega usando \`Alterar_pagamento_pedido_pendente\`.\n`
      : `4. **ACOMPANHAMENTO EM PREPARO**: Se o cliente perguntar o status do pedido, tranquilize-o informando que o Pedido Nº ${latestOrder.orderNumber} está em preparo na nossa cozinha e que ele receberá aviso automático assim que ficar pronto/sair para entrega.\n`;

  const pendingPixAlertBlock = buildPendingPixCriticalPromptAlerts(orders);

  return (
    (pendingPixAlertBlock ? `\n\n${pendingPixAlertBlock}` : '') +
    `\n\n### 🚨 PEDIDO(S) DO CLIENTE JÁ REALIZADO(S) HOJE (CONTEXTO OBRIGATÓRIO DO DIA) ###\n` +
    `ATENÇÃO CRÍTICA: Este cliente **JÁ REALIZOU PEDIDO HOJE** (via Cardápio Digital, PDV, Totem ou WhatsApp), conforme comprovado pelas mensagens de hoje desta conversa — mesmo que o ticket tenha sido marcado como Resolvido logo antes da nova mensagem do cliente:\n` +
    `${orderLines}\n\n` +
    `**REGRAS INVIOLÁVEIS DE INTERPRETAÇÃO COM PEDIDO EM ANDAMENTO HOJE:**\n` +
    `1. **NUNCA aja como se o cliente ainda não tivesse feito pedido** e **NUNCA tente adicionar/vender novamente o mesmo prato/item que já consta no pedido de hoje** (exemplo real: se o cliente já pediu \`1x Feijoada Media\` no Pedido acima e perguntar *"A média serve bem duas pessoas?"*, responda tirando a dúvida e tranquilizando-o sobre o pedido que **já está registrado/em preparo** — **JAMAIS** pergunte *"Gostaria que eu adicione a Feijoada Média para você?"* nem diga *"Já deixei separada para você, quer adicionar bebida?"* como se estivesse montando um carrinho do zero!).\n` +
    `2. Se após tirar uma dúvida sobre o pedido atual o cliente responder *"Perfeito"*, *"Ótimo"*, *"Beleza"*, *"Só isso"*, *"Só a feijoada"* ou *"Obrigado"*, entenda que ele está **satisfeito mantendo apenas o pedido que já fez hoje** — confirme com simpatia que o pedido dele segue em andamento normalmente e **NÃO ofereça bebidas/acompanhamentos nem inicie novo pedido**.\n` +
    `3. **SOMENTE** inicie adição de itens ou novo pedido se o cliente **pedir explicitamente** para acrescentar algo a mais (ex: *"Consegue incluir uma Coca 2L no meu pedido?"* ou *"Quero fazer outro pedido"*). Nesse caso, deixe 100% explícito se ele deseja complementar o Pedido Nº ${latestOrder.orderNumber} já em andamento ou lançar um pedido separado.\n` +
    itemChangeRule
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
  supabaseClient = null,
  tenantId,
  conversationId,
  now = new Date(),
  currentText = '',
  resolveText = undefined,
  pendingPixLinks = undefined
} = {}) {
  const db = supabase || supabaseClient;
  if (!db || !tenantId || !conversationId) {
    return { orders: [], promptSection: '', continuitySection: '', todayMessages: [], pendingPixLinks: [] };
  }
  try {
    const startIso = getStartOfTodaySaoPauloIso(now);
    const { data, error } = await db
      .from('messages')
      .select('id, sender_type, direction, timestamp, text_content, transcription, message_type')
      .eq('tenant_id', tenantId)
      .eq('conversation_id', conversationId)
      .gte('timestamp', startIso)
      .order('timestamp', { ascending: true })
      .limit(80);

    let effectivePendingPixLinks = Array.isArray(pendingPixLinks) ? pendingPixLinks : [];
    let resolvedPixLinks = [];

    if (!Array.isArray(pendingPixLinks)) {
      try {
        const { data: pixRows, error: pixErr } = await db
          .from('pix_payment_links')
          .select('short_code, tenant_id, conversation_id, order_id, order_number, amount, status, created_at, expires_at')
          .eq('conversation_id', conversationId)
          .gte('created_at', startIso)
          .order('created_at', { ascending: true });

        if (!pixErr && Array.isArray(pixRows)) {
          effectivePendingPixLinks = pixRows.filter(
            (r) => String(r?.status || '').trim().toUpperCase() === 'PENDING'
          );
          resolvedPixLinks = pixRows.filter((r) => {
            const st = String(r?.status || '').trim().toUpperCase();
            return st && st !== 'PENDING';
          });
        }
      } catch {
        // Tolerates pre-migration or mock Supabase without pix_payment_links
      }
    }

    const todayMsgs = (!error && Array.isArray(data)) ? data : [];
    if (todayMsgs.length === 0 && effectivePendingPixLinks.length === 0) {
      return { orders: [], promptSection: '', continuitySection: '', todayMessages: [], pendingPixLinks: [] };
    }

    const orders = extractSameDayOrdersFromMessages(todayMsgs, {
      now,
      pendingPixLinks: effectivePendingPixLinks,
      resolvedPixLinks
    });
    const promptSection = orders.length > 0
      ? buildSameDayOrderContextPromptSection(todayMsgs, {
          now,
          pendingPixLinks: effectivePendingPixLinks,
          resolvedPixLinks
        })
      : '';
    const continuitySection = todayMsgs.length > 0
      ? buildSameDayResolvedContinuityPromptSection(todayMsgs, {
          now,
          currentText,
          ...(typeof resolveText === 'function' ? { resolveText } : {})
        })
      : '';
    return {
      orders,
      promptSection,
      continuitySection,
      todayMessages: todayMsgs,
      pendingPixLinks: effectivePendingPixLinks
    };
  } catch (err) {
    console.warn('[SameDayOrderContext] Aviso ao consultar pedidos do dia na conversa:', err?.message || err);
    return { orders: [], promptSection: '', continuitySection: '', todayMessages: [], pendingPixLinks: [] };
  }
}
