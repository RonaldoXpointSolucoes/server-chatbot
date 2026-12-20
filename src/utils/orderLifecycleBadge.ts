export type OrderModality = 'delivery' | 'pickup' | 'totem';

export type OrderLifecycleStage =
  | 'EM_PREPARO'
  | 'PRONTO_RETIRADA'
  | 'SAIU_PARA_ENTREGA'
  | 'CONCLUIDO'
  | 'CANCELADO';

export type OrderLifecycleBadgeState =
  | 'courier'
  | 'bridge_alert'
  | 'preparing'
  | 'ready_pickup'
  | 'out_for_delivery'
  | 'completed';

export type OrderLifecycleBadgeTone =
  | 'orange'
  | 'rose'
  | 'cyan'
  | 'amber'
  | 'sla_warning'
  | 'teal'
  | 'indigo'
  | 'emerald';

export type PdvKdsTemplateKind =
  | 'ORDER_COUPON'
  | 'TOTEM_ORDER_COUPON'
  | 'PDV_PREPARING_CONFIRMATION'
  | 'OUT_FOR_DELIVERY'
  | 'ORDER_COMPLETED'
  | 'KDS_COURIER_PICKUP_ALERT'
  | 'ORDER_READY_PICKUP';

export interface ActiveOrderProfile {
  order_key?: string | null;
  order_number?: string | null;
  senha_number?: string | null;
  modality?: OrderModality | null;
  stage?: OrderLifecycleStage | null;
  date_key?: string | null;
  prep_started_at?: string | null;
  ready_at?: string | null;
  dispatched_at?: string | null;
  completed_at?: string | null;
  courier_name?: string | null;
  courier_short_name?: string | null;
  courier_contact_id?: string | null;
  courier_phone?: string | null;
  eta_minutes?: number | null;
  eta_deadline_at?: string | null;
  address_summary?: string | null;
  complement?: string | null;
  reference?: string | null;
  total_formatted?: string | null;
  payment?: string | null;
  items_summary?: string | null;
  review_url?: string | null;
  has_post_delivery_issue?: boolean;
  updated_at?: string | null;
}

export interface CourierProfile {
  is_courier?: boolean;
  active_shift_date?: string | null;
  last_kds_ping_at?: string | null;
  last_kds_seq?: number | null;
  datadivas_aliases?: string[];
  active_deliveries_count?: number;
}

export interface ActiveDeliveryBridgeProfile {
  bridge_id?: string | null;
  status?: 'AWAITING_CUSTOMER' | 'RELAYED' | 'RESOLVED' | 'EXPIRED' | string | null;
  role?: 'customer' | 'courier' | string | null;
  order_number?: string | null;
  courier_name?: string | null;
  customer_name?: string | null;
  reason?: string | null;
  created_at?: string | null;
  expires_at?: string | null;
  relayed_at?: string | null;
}

export interface ParsedPdvKdsMessage {
  kind: PdvKdsTemplateKind;
  isCourierBroadcast: boolean;
  stage: OrderLifecycleStage | null;
  modality: OrderModality | null;
  orderNumber: string | null;
  senhaNumber: string | null;
  kdsSeq: number | null;
  customerName: string | null;
  courierName: string | null;
  courierShortName: string | null;
  etaMinutes: number | null;
  addressSummary: string | null;
  complement: string | null;
  reference: string | null;
  totalFormatted: string | null;
  payment: string | null;
  itemsSummary: string | null;
  reviewUrl: string | null;
}

export interface ResolvedOrderLifecycleDetails {
  stageLabel: string;
  orderRef: string | null;
  orderNumber: string | null;
  senhaNumber: string | null;
  modality: OrderModality | null;
  modalityLabel: string | null;
  elapsedMinutes: number | null;
  courierName: string | null;
  courierShortName: string | null;
  courierPhone: string | null;
  dispatchedTimeFormatted: string | null;
  etaMinutes: number | null;
  etaDeadlineFormatted: string | null;
  prepStartedTimeFormatted: string | null;
  readyTimeFormatted: string | null;
  completedTimeFormatted: string | null;
  addressSummary: string | null;
  complement: string | null;
  reference: string | null;
  itemsSummary: string | null;
  totalFormatted: string | null;
  payment: string | null;
  activeDeliveriesCount: number | null;
  lastKdsSeq: number | null;
  lastKdsPingTimeFormatted: string | null;
  bridgeStatus: 'AWAITING_CUSTOMER' | 'RELAYED' | null;
  bridgeStatusLabel: string | null;
  bridgeReason: string | null;
  bridgeCounterpartName: string | null;
}

export interface ResolvedOrderLifecycleBadge {
  state: OrderLifecycleBadgeState;
  tone: OrderLifecycleBadgeTone;
  compactLabel: string;
  expandedLabel: string;
  tooltipText: string;
  detailLines: string[];
  isPulsing: boolean;
  isSlaWarning: boolean;
  isPostDeliveryIssue: boolean;
  details: ResolvedOrderLifecycleDetails;
}

export interface ResolvedWhatsAppLocation {
  hasCoordinates: boolean;
  latitude: number | null;
  longitude: number | null;
  formattedCoords: string | null;
  name: string | null;
  address: string | null;
  caption: string | null;
  subtitle: string | null;
  isLiveLocation: boolean;
  hasNativeLocationPayload: boolean;
  mapsUrl: string | null;
  copyText: string | null;
}

const SAO_PAULO_TZ = 'America/Sao_Paulo';
const PREP_SLA_WARNING_MINUTES = 45;
const COMPLETED_BADGE_RETENTION_MINUTES = 90;
const BRIDGE_RELAYED_RETENTION_MINUTES = 15;
const BRIDGE_DEFAULT_EXPIRATION_MINUTES = 35;

const spDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: SAO_PAULO_TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});

const spTimeFormatter = new Intl.DateTimeFormat('pt-BR', {
  timeZone: SAO_PAULO_TZ,
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

function parseTimestampMs(input?: Date | number | string | null): number | null {
  if (input === null || input === undefined || input === '') return null;
  if (input instanceof Date) {
    const t = input.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input <= 0) return null;
    // Handle Unix seconds vs milliseconds gracefully
    return input < 1e11 ? input * 1000 : input;
  }
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return null;
    const t = Date.parse(trimmed);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

export function getSaoPauloDateKey(input?: Date | number | string | null): string | null {
  const ms = input === undefined ? Date.now() : parseTimestampMs(input);
  if (ms === null) return null;
  try {
    const parts = spDateFormatter.formatToParts(new Date(ms));
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  } catch {
    // Fallback UTC-3 offset if Intl timeZone ever unavailable
    const spMs = ms - 3 * 3600 * 1000;
    return new Date(spMs).toISOString().slice(0, 10);
  }
  return null;
}

export function formatSaoPauloTimeHHMM(input?: Date | number | string | null): string | null {
  const ms = parseTimestampMs(input);
  if (ms === null) return null;
  try {
    return spTimeFormatter.format(new Date(ms));
  } catch {
    return null;
  }
}

function cleanCapturedField(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/^[\s*_~]+/, '')
    .replace(/[\s*_~]+$/, '')
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

function normalizeCurrencyField(raw?: string | null): string | null {
  const cleaned = cleanCapturedField(raw);
  if (!cleaned) return null;
  if (/^R\$\s*/i.test(cleaned)) {
    return cleaned.replace(/^R\$\s*/i, 'R$ ');
  }
  if (/^\d+(?:[.,]\d{2})?$/.test(cleaned)) {
    return `R$ ${cleaned}`;
  }
  return cleaned;
}

const COURIER_STOP_TOKENS = new Set([
  'de',
  'da',
  'do',
  'das',
  'dos',
  'boy',
  'motoboy',
  'motoca',
  'moto',
  'entregador',
  'burguer',
  'burger',
  'burguerplus',
  'delivery'
]);

export function formatCourierShortName(fullName?: string | null): string | null {
  const cleaned = cleanCapturedField(fullName);
  if (!cleaned) return null;
  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.replace(/^[*_~]+|[*_~]+$/g, '').trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;

  const first = tokens[0];
  if (first.length <= 2 && tokens.length > 1) {
    const second = tokens.slice(1).find((t) => !COURIER_STOP_TOKENS.has(t.toLowerCase()));
    if (second) return `${first} ${second}`;
  }
  return first;
}

function extractAddressSummary(text: string): {
  addressSummary: string | null;
  complement: string | null;
  reference: string | null;
} {
  const streetMatch = text.match(/\*?End(?:ere[çc]o)?\s*\*?\s*:[\s*]*([^\r\n]+)/i);
  const neighborhoodMatch = text.match(/\*?Bairro\s*\*?\s*:[\s*]*([^\r\n]+)/i);
  const complementMatch = text.match(/\*?Complemento\s*\*?\s*:[\s*]*([^\r\n]+)/i);
  const referenceMatch = text.match(/\*?(?:Ponto\s+de\s+)?refer[êe]ncia\s*\*?\s*:[\s*]*([^\r\n]+)/i);

  const street = cleanCapturedField(streetMatch?.[1]);
  const neighborhood = cleanCapturedField(neighborhoodMatch?.[1]);
  const complement = cleanCapturedField(complementMatch?.[1]);
  const reference = cleanCapturedField(referenceMatch?.[1]);

  let addressSummary: string | null = null;
  if (street && neighborhood) {
    addressSummary = `${street} - ${neighborhood}`;
  } else if (street) {
    addressSummary = street;
  } else if (neighborhood) {
    addressSummary = neighborhood;
  }

  return { addressSummary, complement, reference };
}

function extractCouponItemsSummary(text: string): string | null {
  const items: string[] = [];
  // Format A (DataDivas / GastroFood coupon): "2 Plus Mega R$ 78,00"
  const couponLineRegex = /^\s*(\d+)\s+([^-\r\n*>][^\r\n]*?)\s+R\$\s*\d+(?:[.,]\d{2})?\s*$/gim;
  let m: RegExpExecArray | null;
  while ((m = couponLineRegex.exec(text)) !== null) {
    const qty = m[1].trim();
    const itemName = cleanCapturedField(m[2]);
    if (itemName && !/^(?:subtotal|taxa|total|recebido|troco)/i.test(itemName)) {
      items.push(`${qty}x ${itemName}`);
    }
  }

  if (items.length === 0) {
    // Format B (Desktop PDV confirmation): "- *2x Plus Mega - R$ 78,00*"
    const desktopLineRegex = /^\s*-\s*\*?(\d+)\s*x?\s+([^\r\n*]+?)(?:\s+-\s+R\$\s*\d+(?:[.,]\d{2})?)?\*?\s*$/gim;
    while ((m = desktopLineRegex.exec(text)) !== null) {
      const qty = m[1].trim();
      const itemName = cleanCapturedField(m[2]);
      if (itemName) {
        items.push(`${qty}x ${itemName}`);
      }
    }
  }

  if (items.length === 0) return null;
  return items.slice(0, 4).join(', ') + (items.length > 4 ? ` (+${items.length - 4})` : '');
}

/**
 * Recognizes ALL 7 real-world DataDivas / GastroFood / KDS automation templates:
 * 1. ⭐ Segue seu pedido ⭐ (Delivery / Online Pickup with Pedido N°)
 * 2. ⭐ Segue seu pedido ⭐ (Totem / Counter with Senha N°)
 * 3. ✨ SEU PEDIDO ESTÁ SENDO PREPARADO! ✨ (Desktop PDV preparation confirmation, often without Pedido N°)
 * 4. 🛵 SEU PEDIDO ESTÁ A CAMINHO! 🛵 (handling colon-inside-asterisks *Pedido N°:* & *Nome:*)
 * 5. 🎉 SEU PEDIDO FOI CONCLUÍDO 🎉
 * 6. Pedido \d+ aguardando retirada! (KDS multi-courier kitchen broadcast)
 * 7. Atenção, 🥳... Seu pedido está pronto e aguardando retirada! / O seu pedido está pronto
 */
export function parsePdvKdsTemplateMessage(text?: string | null): ParsedPdvKdsMessage | null {
  if (!text || typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  // Template 6: KDS Kitchen-Ready Broadcast to Couriers ("Pedido 20 aguardando retirada!")
  const kdsCourierMatch = trimmed.match(/^\*?Pedido\s+(\d+)\s+aguardando\s+retirada!?\*?$/i);
  if (kdsCourierMatch) {
    return {
      kind: 'KDS_COURIER_PICKUP_ALERT',
      isCourierBroadcast: true,
      stage: null,
      modality: null,
      orderNumber: null,
      senhaNumber: null,
      kdsSeq: Number(kdsCourierMatch[1]),
      customerName: null,
      courierName: null,
      courierShortName: null,
      etaMinutes: null,
      addressSummary: null,
      complement: null,
      reference: null,
      totalFormatted: null,
      payment: null,
      itemsSummary: null,
      reviewUrl: null
    };
  }

  // Common order / senha extractors (fixing colon-inside-asterisks `*Pedido N°:* 14453` & `*Senha N°:* 5`)
  const orderMatch = trimmed.match(/\*?Pedido\s*N[°ºo]?\s*\*?\s*:[\s*]*(\d+)/i);
  const senhaMatch = trimmed.match(/\*?Senha\s*N[°ºo]?\s*\*?\s*:[\s*]*(\d+)/i);
  const orderNumber = orderMatch ? orderMatch[1] : null;
  const senhaNumber = senhaMatch ? senhaMatch[1] : null;

  const isPickupFlag = /\*?RETIRADA\s+NO\s+BALC[ÃA]O\*?|RETIRAR\s+NA\s+LOJA/i.test(trimmed);
  const totalMatch = trimmed.match(/(?:^|[\r\n])\s*(?:🌟\s*)?\*?\bTotal\b\s*\*?\s*:[\s*]*([^\r\n]+)/i);
  const paymentMatch = trimmed.match(/(?:^|[\r\n])\s*\*?\bPagamento\b\s*\*?\s*:[\s*]*([^\r\n]+)/i);
  const reviewUrlMatch = trimmed.match(/(https?:\/\/(?:g\.page|search\.google\.com|maps\.app\.goo\.gl)\/[^\s*]+)/i);
  const { addressSummary, complement, reference } = extractAddressSummary(trimmed);
  const itemsSummary = extractCouponItemsSummary(trimmed);
  const totalFormatted = normalizeCurrencyField(totalMatch?.[1]);
  const payment = cleanCapturedField(paymentMatch?.[1]);
  const reviewUrl = reviewUrlMatch ? reviewUrlMatch[1].trim() : null;

  // Template 1 & 2: ⭐ Segue seu pedido ⭐ (Delivery / Pickup OR Totem Senha N°)
  if (/⭐\s*\*?Segue\s+seu\s+pedido\*?(?:\s*⭐|$)/i.test(trimmed)) {
    const customerNameMatch = trimmed.match(/\*?Nome\s*\*?\s*:[\s*]*([^\r\n*]+)/i);
    const customerName = cleanCapturedField(customerNameMatch?.[1]);
    const isTotem = Boolean(senhaNumber && !orderNumber);
    const modality: OrderModality = isTotem ? 'totem' : isPickupFlag ? 'pickup' : 'delivery';

    return {
      kind: isTotem ? 'TOTEM_ORDER_COUPON' : 'ORDER_COUPON',
      isCourierBroadcast: false,
      stage: 'EM_PREPARO',
      modality,
      orderNumber,
      senhaNumber,
      kdsSeq: null,
      customerName,
      courierName: null,
      courierShortName: null,
      etaMinutes: null,
      addressSummary,
      complement,
      reference,
      totalFormatted,
      payment,
      itemsSummary,
      reviewUrl
    };
  }

  // Template 3: ✨ SEU PEDIDO ESTÁ SENDO PREPARADO! ✨
  if (/✨\s*\*?SEU\s+PEDIDO\s+EST[ÁA]\s+SENDO\s+PREPARADO!?\*?(?:\s*✨|$)/i.test(trimmed) ||
      /\bSEU\s+PEDIDO\s+EST[ÁA]\s+SENDO\s+PREPARADO!/i.test(trimmed)) {
    const customerNameMatch = trimmed.match(/\*?Nome\s*\*?\s*:[\s*]*([^\r\n*]+)/i);
    const customerName = cleanCapturedField(customerNameMatch?.[1]);
    const modality: OrderModality = senhaNumber && !orderNumber ? 'totem' : isPickupFlag ? 'pickup' : 'delivery';

    return {
      kind: 'PDV_PREPARING_CONFIRMATION',
      isCourierBroadcast: false,
      stage: 'EM_PREPARO',
      modality,
      orderNumber,
      senhaNumber,
      kdsSeq: null,
      customerName,
      courierName: null,
      courierShortName: null,
      etaMinutes: null,
      addressSummary,
      complement,
      reference,
      totalFormatted,
      payment,
      itemsSummary,
      reviewUrl
    };
  }

  // Template 4: 🛵 SEU PEDIDO ESTÁ A CAMINHO! 🛵
  if (/🛵\s*\*?SEU\s+PEDIDO\s+EST[ÁA]\s+A\s+CAMINHO!?\*?(?:\s*🛵|$)/i.test(trimmed) ||
      /\bSEU\s+PEDIDO\s+EST[ÁA]\s+A\s+CAMINHO!/i.test(trimmed)) {
    const courierSectionMatch =
      trimmed.match(/Informa[çc][õo]es\s+do\s+Entregador[\s\S]*?\*?Nome\s*\*?\s*:[\s*]*([^\r\n*]+)/i) ||
      trimmed.match(/\*?(?:Entregador|Motoboy)\s*\*?\s*:[\s*]*([^\r\n*]+)/i) ||
      trimmed.match(/\*?Nome\s*\*?\s*:[\s*]*([^\r\n*]+)/i);
    const courierName = cleanCapturedField(courierSectionMatch?.[1]);
    const courierShortName = formatCourierShortName(courierName);

    const etaMatch =
      trimmed.match(/\*?Seu\s+pedido\s+chegar[áa]\s+em\*?\s*:?[\s*]*(\d+)\s*minutos?/i) ||
      trimmed.match(/previs[ãa]o(?:\s+de\s+entrega)?[\s*:]*(\d+)\s*min/i);
    const etaMinutes = etaMatch ? Number(etaMatch[1]) : null;

    return {
      kind: 'OUT_FOR_DELIVERY',
      isCourierBroadcast: false,
      stage: 'SAIU_PARA_ENTREGA',
      modality: 'delivery',
      orderNumber,
      senhaNumber,
      kdsSeq: null,
      customerName: null,
      courierName,
      courierShortName,
      etaMinutes: etaMinutes && Number.isFinite(etaMinutes) ? etaMinutes : null,
      addressSummary,
      complement,
      reference,
      totalFormatted,
      payment,
      itemsSummary,
      reviewUrl
    };
  }

  // Template 5: 🎉 SEU PEDIDO FOI CONCLUÍDO 🎉
  if (/🎉\s*\*?SEU\s+PEDIDO\s+FOI\s+CONCLU[ÍI]DO!?\*?(?:\s*🎉|$)/i.test(trimmed) ||
      /\bSEU\s+PEDIDO\s+FOI\s+CONCLU[ÍI]DO\b/i.test(trimmed)) {
    return {
      kind: 'ORDER_COMPLETED',
      isCourierBroadcast: false,
      stage: 'CONCLUIDO',
      modality: null,
      orderNumber,
      senhaNumber,
      kdsSeq: null,
      customerName: null,
      courierName: null,
      courierShortName: null,
      etaMinutes: null,
      addressSummary: null,
      complement: null,
      reference: null,
      totalFormatted: null,
      payment: null,
      itemsSummary: null,
      reviewUrl
    };
  }

  // Template 7: Atenção, 🥳... Seu pedido está pronto e aguardando retirada! / O seu pedido está pronto
  if (/Aten[çc][ãa]o,\s*🥳[\s\S]*?Seu\s+pedido\s+est[áa]\s+pronto/i.test(trimmed) ||
      /Seu\s+pedido\s+est[áa]\s+pronto\s+e\s+aguardando\s+retirada!?/i.test(trimmed) ||
      /^\*?O\s+seu\s+pedido\s+est[áa]\s+pronto\b/i.test(trimmed)) {
    return {
      kind: 'ORDER_READY_PICKUP',
      isCourierBroadcast: false,
      stage: 'PRONTO_RETIRADA',
      modality: senhaNumber ? 'totem' : 'pickup',
      orderNumber,
      senhaNumber,
      kdsSeq: null,
      customerName: null,
      courierName: null,
      courierShortName: null,
      etaMinutes: null,
      addressSummary: null,
      complement: null,
      reference: null,
      totalFormatted: null,
      payment: null,
      itemsSummary: null,
      reviewUrl
    };
  }

  return null;
}

const STAGE_RANK: Record<OrderLifecycleStage, number> = {
  EM_PREPARO: 1,
  PRONTO_RETIRADA: 2,
  SAIU_PARA_ENTREGA: 2,
  CONCLUIDO: 3,
  CANCELADO: 4
};

function applyParsedEventToActiveOrder(
  prev: ActiveOrderProfile | null,
  parsed: ParsedPdvKdsMessage,
  eventMs: number,
  dateKey: string
): ActiveOrderProfile | null {
  if (parsed.isCourierBroadcast || !parsed.stage) return prev;
  const isoTs = new Date(eventMs).toISOString();

  // Determine whether this message starts a brand-new order vs advancing the current same-day order
  const prevSameDay = prev && prev.date_key === dateKey ? prev : null;
  const isNewCoupon =
    parsed.kind === 'ORDER_COUPON' ||
    parsed.kind === 'TOTEM_ORDER_COUPON';

  const hasDifferentOrderId =
    Boolean(
      prevSameDay &&
      ((parsed.orderNumber && prevSameDay.order_number && parsed.orderNumber !== prevSameDay.order_number) ||
       (parsed.senhaNumber && prevSameDay.senha_number && parsed.senhaNumber !== prevSameDay.senha_number))
    );

  const shouldResetOrder =
    !prevSameDay ||
    hasDifferentOrderId ||
    (isNewCoupon && prevSameDay.stage && prevSameDay.stage !== 'EM_PREPARO') ||
    (parsed.kind === 'PDV_PREPARING_CONFIRMATION' &&
      (prevSameDay.stage === 'CONCLUIDO' || prevSameDay.stage === 'CANCELADO'));

  const base: ActiveOrderProfile = shouldResetOrder
    ? {
        date_key: dateKey,
        stage: parsed.stage
      }
    : { ...prevSameDay };

  const orderNumber = parsed.orderNumber || base.order_number || null;
  const senhaNumber = parsed.senhaNumber || base.senha_number || null;
  const modality: OrderModality | null =
    base.modality === 'totem' && !parsed.orderNumber
      ? 'totem'
      : parsed.modality || base.modality || (senhaNumber && !orderNumber ? 'totem' : 'delivery');

  const next: ActiveOrderProfile = {
    ...base,
    date_key: dateKey,
    order_number: orderNumber,
    senha_number: senhaNumber,
    order_key:
      orderNumber
        ? `${dateKey}:order:${orderNumber}`
        : senhaNumber
        ? `${dateKey}:senha:${senhaNumber}`
        : base.order_key || `${dateKey}:order:active`,
    modality,
    stage: parsed.stage,
    address_summary: parsed.addressSummary || base.address_summary || null,
    complement: parsed.complement || base.complement || null,
    reference: parsed.reference || base.reference || null,
    total_formatted: parsed.totalFormatted || base.total_formatted || null,
    payment: parsed.payment || base.payment || null,
    items_summary: parsed.itemsSummary || base.items_summary || null,
    review_url: parsed.reviewUrl || base.review_url || null,
    updated_at: isoTs
  };

  if (parsed.stage === 'EM_PREPARO') {
    next.prep_started_at = base.prep_started_at || isoTs;
  } else if (parsed.stage === 'PRONTO_RETIRADA') {
    next.prep_started_at = base.prep_started_at || null;
    next.ready_at = base.ready_at || isoTs;
  } else if (parsed.stage === 'SAIU_PARA_ENTREGA') {
    next.prep_started_at = base.prep_started_at || null;
    next.dispatched_at = base.dispatched_at || isoTs;
    next.courier_name = parsed.courierName || base.courier_name || null;
    next.courier_short_name =
      parsed.courierShortName ||
      base.courier_short_name ||
      formatCourierShortName(next.courier_name) ||
      null;
    if (parsed.etaMinutes !== null) {
      next.eta_minutes = parsed.etaMinutes;
      next.eta_deadline_at = new Date(eventMs + parsed.etaMinutes * 60_000).toISOString();
    }
  } else if (parsed.stage === 'CONCLUIDO') {
    next.completed_at = base.completed_at || isoTs;
  }

  return next;
}

/**
 * Pure realtime state reducer for Zustand (`chatStore.ts`):
 * Given an incoming message (`message.new`, `message.new_outbound`, or Supabase `messages` INSERT),
 * returns an updated `customer_profile` if the message is one of the 7 PDV/KDS templates, or `null` otherwise.
 */
export function applyPdvKdsMessageToCustomerProfile(
  existingProfile: Record<string, any> | null | undefined,
  text?: string | null,
  messageTimestamp?: Date | number | string | null,
  nowInput?: Date | number | string
): Record<string, any> | null {
  const parsed = parsePdvKdsTemplateMessage(text);
  if (!parsed) return null;

  const nowMs = parseTimestampMs(nowInput) ?? Date.now();
  const eventMs = parseTimestampMs(messageTimestamp) ?? nowMs;
  const eventDateKey = getSaoPauloDateKey(eventMs);
  if (!eventDateKey) return null;

  const baseProfile: Record<string, any> =
    existingProfile && typeof existingProfile === 'object' ? { ...existingProfile } : {};

  if (parsed.isCourierBroadcast) {
    const prevCourier: CourierProfile =
      baseProfile.courier_profile && typeof baseProfile.courier_profile === 'object'
        ? baseProfile.courier_profile
        : {};
    const prevPingMs = parseTimestampMs(prevCourier.last_kds_ping_at) ?? 0;
    if (eventMs < prevPingMs) {
      return baseProfile;
    }
    return {
      ...baseProfile,
      courier_profile: {
        ...prevCourier,
        is_courier: true,
        active_shift_date: eventDateKey,
        last_kds_ping_at: new Date(eventMs).toISOString(),
        last_kds_seq: parsed.kdsSeq ?? prevCourier.last_kds_seq ?? null
      }
    };
  }

  const prevOrder: ActiveOrderProfile | null =
    baseProfile.active_order && typeof baseProfile.active_order === 'object'
      ? baseProfile.active_order
      : null;

  if (prevOrder && prevOrder.date_key && prevOrder.date_key > eventDateKey) {
    // Never overwrite a newer day's active order with an older historical message
    return baseProfile;
  }

  if (prevOrder && prevOrder.date_key === eventDateKey) {
    const prevUpdatedMs = parseTimestampMs(prevOrder.updated_at) ?? 0;
    const isSameOrder =
      (!parsed.orderNumber || !prevOrder.order_number || parsed.orderNumber === prevOrder.order_number) &&
      (!parsed.senhaNumber || !prevOrder.senha_number || parsed.senhaNumber === prevOrder.senha_number);
    if (
      isSameOrder &&
      eventMs < prevUpdatedMs &&
      parsed.stage &&
      prevOrder.stage &&
      STAGE_RANK[parsed.stage] <= STAGE_RANK[prevOrder.stage]
    ) {
      // Historical message older than current stage of same order: enrich missing fields only
      return {
        ...baseProfile,
        active_order: {
          ...prevOrder,
          order_number: prevOrder.order_number || parsed.orderNumber || null,
          senha_number: prevOrder.senha_number || parsed.senhaNumber || null,
          prep_started_at:
            prevOrder.prep_started_at ||
            (parsed.stage === 'EM_PREPARO' ? new Date(eventMs).toISOString() : null),
          address_summary: prevOrder.address_summary || parsed.addressSummary || null,
          complement: prevOrder.complement || parsed.complement || null,
          reference: prevOrder.reference || parsed.reference || null,
          total_formatted: prevOrder.total_formatted || parsed.totalFormatted || null,
          payment: prevOrder.payment || parsed.payment || null,
          items_summary: prevOrder.items_summary || parsed.itemsSummary || null
        }
      };
    }
  }

  const nextOrder = applyParsedEventToActiveOrder(prevOrder, parsed, eventMs, eventDateKey);
  if (!nextOrder) return null;

  return {
    ...baseProfile,
    active_order: nextOrder
  };
}

/**
 * Safely merges an incoming `customer_profile` (from `contact.updated` or Supabase `contacts` UPDATE)
 * with any locally derived realtime `customer_profile` snapshot so newer timestamps are never lost.
 */
export function mergeIncomingCustomerProfile(
  existingProfile: Record<string, any> | null | undefined,
  incomingProfile: Record<string, any> | null | undefined
): Record<string, any> | undefined {
  if (!incomingProfile || typeof incomingProfile !== 'object') {
    return existingProfile && typeof existingProfile === 'object' ? existingProfile : undefined;
  }
  if (!existingProfile || typeof existingProfile !== 'object') {
    return incomingProfile;
  }

  const merged: Record<string, any> = {
    ...existingProfile,
    ...incomingProfile
  };

  if (existingProfile.active_order && incomingProfile.active_order) {
    const ex = existingProfile.active_order as ActiveOrderProfile;
    const inc = incomingProfile.active_order as ActiveOrderProfile;
    const exMs = parseTimestampMs(ex.updated_at) ?? 0;
    const incMs = parseTimestampMs(inc.updated_at) ?? 0;
    if (exMs > incMs + 1500 && ex.date_key && (!inc.date_key || ex.date_key >= inc.date_key)) {
      merged.active_order = {
        ...inc,
        ...ex,
        has_post_delivery_issue: Boolean(inc.has_post_delivery_issue || ex.has_post_delivery_issue),
        courier_contact_id: inc.courier_contact_id || ex.courier_contact_id || null,
        courier_phone: inc.courier_phone || ex.courier_phone || null
      };
    } else {
      merged.active_order = {
        ...ex,
        ...inc
      };
    }
  }

  if (existingProfile.courier_profile && incomingProfile.courier_profile) {
    merged.courier_profile = {
      ...existingProfile.courier_profile,
      ...incomingProfile.courier_profile
    };
  }

  return merged;
}

function scanSameDayMessagesForSnapshot(
  contact: any,
  todayDateKey: string,
  nowMs: number
): {
  derivedOrder: ActiveOrderProfile | null;
  derivedOrderLatestMs: number;
  derivedCourierPing: { lastKdsSeq: number | null; lastKdsPingMs: number } | null;
} {
  const candidates: Array<{ text: string; tsMs: number }> = [];

  if (Array.isArray(contact?.messages)) {
    for (const m of contact.messages) {
      if (!m || m.sender === 'internal_note' || m.sender === 'system') continue;
      const text = typeof m.text === 'string' ? m.text : typeof m.text_content === 'string' ? m.text_content : '';
      if (!text) continue;
      const tsMs = parseTimestampMs(m.timestamp);
      if (tsMs === null) continue;
      if (getSaoPauloDateKey(tsMs) !== todayDateKey) continue;
      candidates.push({ text, tsMs });
    }
  }

  const previewText =
    (typeof contact?.lastMessage === 'string' && contact.lastMessage) ||
    (typeof contact?.last_message_preview === 'string' && contact.last_message_preview) ||
    '';
  if (previewText) {
    const previewTsMs =
      parseTimestampMs(contact?.last_message_at) ??
      parseTimestampMs(contact?.lastMsgTimestamp) ??
      parseTimestampMs(contact?.timestamp);
    if (previewTsMs !== null && getSaoPauloDateKey(previewTsMs) === todayDateKey) {
      const alreadyIncluded = candidates.some(
        (c) => Math.abs(c.tsMs - previewTsMs) < 2000 && c.text.slice(0, 40) === previewText.slice(0, 40)
      );
      if (!alreadyIncluded) {
        candidates.push({ text: previewText, tsMs: previewTsMs });
      }
    }
  }

  if (candidates.length === 0) {
    return { derivedOrder: null, derivedOrderLatestMs: 0, derivedCourierPing: null };
  }

  candidates.sort((a, b) => a.tsMs - b.tsMs);

  let derivedOrder: ActiveOrderProfile | null = null;
  let derivedOrderLatestMs = 0;
  let derivedCourierPing: { lastKdsSeq: number | null; lastKdsPingMs: number } | null = null;

  for (const item of candidates) {
    // Guard against future clock skew > 10 min
    const safeTsMs = item.tsMs > nowMs + 10 * 60_000 ? nowMs : item.tsMs;
    const parsed = parsePdvKdsTemplateMessage(item.text);
    if (!parsed) continue;

    if (parsed.isCourierBroadcast) {
      derivedCourierPing = {
        lastKdsSeq: parsed.kdsSeq,
        lastKdsPingMs: safeTsMs
      };
      continue;
    }

    derivedOrder = applyParsedEventToActiveOrder(derivedOrder, parsed, safeTsMs, todayDateKey);
    derivedOrderLatestMs = Math.max(derivedOrderLatestMs, safeTsMs);
  }

  return { derivedOrder, derivedOrderLatestMs, derivedCourierPing };
}

function resolveActiveBridge(
  rawBridge: ActiveDeliveryBridgeProfile | null | undefined,
  todayDateKey: string,
  nowMs: number
): {
  status: 'AWAITING_CUSTOMER' | 'RELAYED';
  role: 'customer' | 'courier';
  orderNumber: string | null;
  courierName: string | null;
  customerName: string | null;
  reason: string | null;
} | null {
  if (!rawBridge || typeof rawBridge !== 'object') return null;
  const statusUpper = String(rawBridge.status || '').trim().toUpperCase();
  if (statusUpper !== 'AWAITING_CUSTOMER' && statusUpper !== 'RELAYED') {
    return null;
  }

  const createdMs = parseTimestampMs(rawBridge.created_at);
  const expiresMs = parseTimestampMs(rawBridge.expires_at);
  const relayedMs = parseTimestampMs(rawBridge.relayed_at);

  if (expiresMs !== null && nowMs > expiresMs) {
    return null;
  }

  if (createdMs !== null) {
    const createdDateKey = getSaoPauloDateKey(createdMs);
    if (createdDateKey && createdDateKey !== todayDateKey && nowMs - createdMs > 45 * 60_000) {
      return null;
    }
    if (expiresMs === null && statusUpper === 'AWAITING_CUSTOMER' && nowMs - createdMs > BRIDGE_DEFAULT_EXPIRATION_MINUTES * 60_000) {
      return null;
    }
  }

  if (statusUpper === 'RELAYED') {
    const anchorMs = relayedMs ?? createdMs;
    if (anchorMs === null || nowMs - anchorMs > BRIDGE_RELAYED_RETENTION_MINUTES * 60_000) {
      return null;
    }
  }

  const role: 'customer' | 'courier' =
    String(rawBridge.role || '').toLowerCase() === 'courier' ? 'courier' : 'customer';

  return {
    status: statusUpper as 'AWAITING_CUSTOMER' | 'RELAYED',
    role,
    orderNumber: cleanCapturedField(rawBridge.order_number),
    courierName: cleanCapturedField(rawBridge.courier_name),
    customerName: cleanCapturedField(rawBridge.customer_name),
    reason: cleanCapturedField(rawBridge.reason)
  };
}

function formatModalityLabel(modality: OrderModality | null): string | null {
  if (modality === 'totem') return 'Totem / Autoatendimento';
  if (modality === 'pickup') return 'Retirada no Balcão';
  if (modality === 'delivery') return 'Delivery';
  return null;
}

function formatOrderRef(orderNumber?: string | null, senhaNumber?: string | null): string | null {
  if (senhaNumber && !orderNumber) return `Senha #${senhaNumber}`;
  if (orderNumber) return `#${orderNumber}`;
  if (senhaNumber) return `Senha #${senhaNumber}`;
  return null;
}

/**
 * Resolves a conversation/contact's live same-day operational badge from:
 * 1) `contact.customer_profile` (`active_order`, `courier_profile`, `active_delivery_bridge`)
 * 2) Client-side fallback scan of loaded `contact.messages` and `contact.lastMessage` / `last_message_preview`
 *
 * Returns `null` for previous-day orders, inactive couriers, or orders completed > 90 min ago without post-delivery issues.
 */
export function resolveOrderLifecycleBadge(
  contact: any,
  options?: { now?: Date | number | string }
): ResolvedOrderLifecycleBadge | null {
  if (!contact || typeof contact !== 'object') return null;
  if (typeof contact.whatsapp_jid === 'string' && contact.whatsapp_jid.endsWith('@g.us')) {
    return null;
  }

  const nowMs = parseTimestampMs(options?.now) ?? Date.now();
  const todayDateKey = getSaoPauloDateKey(nowMs);
  if (!todayDateKey) return null;

  const customerProfile =
    contact.customer_profile && typeof contact.customer_profile === 'object'
      ? contact.customer_profile
      : null;

  const rawCourierProfile: CourierProfile | null =
    customerProfile?.courier_profile && typeof customerProfile.courier_profile === 'object'
      ? customerProfile.courier_profile
      : null;

  const rawActiveOrder: ActiveOrderProfile | null =
    customerProfile?.active_order && typeof customerProfile.active_order === 'object'
      ? customerProfile.active_order
      : null;

  const rawBridge: ActiveDeliveryBridgeProfile | null =
    customerProfile?.active_delivery_bridge && typeof customerProfile.active_delivery_bridge === 'object'
      ? customerProfile.active_delivery_bridge
      : null;

  const activeBridge = resolveActiveBridge(rawBridge, todayDateKey, nowMs);
  const { derivedOrder, derivedOrderLatestMs, derivedCourierPing } = scanSameDayMessagesForSnapshot(
    contact,
    todayDateKey,
    nowMs
  );

  // 1. Check Courier on Shift (`courier`)
  const profileShiftIsToday =
    Boolean(rawCourierProfile?.is_courier) &&
    (rawCourierProfile?.active_shift_date === todayDateKey ||
      (rawCourierProfile?.last_kds_ping_at &&
        getSaoPauloDateKey(rawCourierProfile.last_kds_ping_at) === todayDateKey) ||
      (activeBridge?.role === 'courier'));

  const isCourierOnShift = Boolean(profileShiftIsToday || derivedCourierPing);

  if (isCourierOnShift) {
    const activeDeliveriesCount =
      profileShiftIsToday && typeof rawCourierProfile?.active_deliveries_count === 'number'
        ? Math.max(0, rawCourierProfile.active_deliveries_count)
        : 0;

    const lastKdsSeq =
      derivedCourierPing?.lastKdsSeq ??
      (profileShiftIsToday ? (rawCourierProfile?.last_kds_seq ?? null) : null);

    const lastKdsPingIsoOrMs =
      derivedCourierPing?.lastKdsPingMs ??
      (profileShiftIsToday ? rawCourierProfile?.last_kds_ping_at ?? null : null);
    const lastKdsPingTimeFormatted = formatSaoPauloTimeHHMM(lastKdsPingIsoOrMs);

    const hasCourierBridge = Boolean(activeBridge);
    const bridgeStatusLabel = activeBridge
      ? activeBridge.status === 'AWAITING_CUSTOMER'
        ? '🚨 Aguardando retorno do cliente'
        : '📍 Retorno do cliente enviado ao motoboy'
      : null;

    let compactLabel = '🛵 Entregador';
    let expandedLabel = '🛵 Entregador em Turno';
    if (hasCourierBridge) {
      compactLabel = '🛵 Entregador • 🚨 Ponte Ativa';
      expandedLabel = '🛵 Entregador • 🚨 Ponte Ativa c/ Cliente';
    } else if (activeDeliveriesCount > 0) {
      compactLabel = `🛵 Entregador • ${activeDeliveriesCount} em rota`;
      expandedLabel = `🛵 Entregador em Turno • ${activeDeliveriesCount} em rota`;
    }

    const detailLines: string[] = ['Etapa: Entregador em Turno Ativo'];
    if (activeDeliveriesCount > 0) {
      detailLines.push(
        `Entregas em rota: ${activeDeliveriesCount} ${activeDeliveriesCount === 1 ? 'pedido' : 'pedidos'}`
      );
    }
    if (lastKdsSeq !== null) {
      detailLines.push(
        `Último alerta KDS: Pedido #${lastKdsSeq} aguardando retirada${
          lastKdsPingTimeFormatted ? ` (${lastKdsPingTimeFormatted})` : ''
        }`
      );
    }
    if (activeBridge && bridgeStatusLabel) {
      detailLines.push(
        `Ponte Motoboy ↔ Cliente: ${bridgeStatusLabel}${
          activeBridge.orderNumber ? ` • Pedido #${activeBridge.orderNumber}` : ''
        }${activeBridge.customerName ? ` (${activeBridge.customerName})` : ''}`
      );
      if (activeBridge.reason) {
        detailLines.push(`Motivo: ${activeBridge.reason}`);
      }
    }

    return {
      state: 'courier',
      tone: hasCourierBridge && activeBridge?.status === 'AWAITING_CUSTOMER' ? 'rose' : 'orange',
      compactLabel,
      expandedLabel,
      tooltipText: detailLines.join('\n'),
      detailLines,
      isPulsing: Boolean(hasCourierBridge && activeBridge?.status === 'AWAITING_CUSTOMER'),
      isSlaWarning: false,
      isPostDeliveryIssue: false,
      details: {
        stageLabel: 'Entregador em Turno',
        orderRef: activeBridge?.orderNumber ? `#${activeBridge.orderNumber}` : null,
        orderNumber: activeBridge?.orderNumber || null,
        senhaNumber: null,
        modality: 'delivery',
        modalityLabel: 'Logística / Entregador',
        elapsedMinutes: null,
        courierName: contact.custom_name || contact.name || null,
        courierShortName: formatCourierShortName(contact.custom_name || contact.name),
        courierPhone: contact.phone || null,
        dispatchedTimeFormatted: null,
        etaMinutes: null,
        etaDeadlineFormatted: null,
        prepStartedTimeFormatted: null,
        readyTimeFormatted: null,
        completedTimeFormatted: null,
        addressSummary: null,
        complement: null,
        reference: null,
        itemsSummary: null,
        totalFormatted: null,
        payment: null,
        activeDeliveriesCount,
        lastKdsSeq,
        lastKdsPingTimeFormatted,
        bridgeStatus: activeBridge?.status || null,
        bridgeStatusLabel,
        bridgeReason: activeBridge?.reason || null,
        bridgeCounterpartName: activeBridge?.customerName || null
      }
    };
  }

  // 2. Reconcile same-day customer Active Order from customer_profile + loaded messages
  const profileOrderSameDay =
    rawActiveOrder &&
    (rawActiveOrder.date_key === todayDateKey ||
      (!rawActiveOrder.date_key &&
        getSaoPauloDateKey(
          rawActiveOrder.updated_at ||
            rawActiveOrder.completed_at ||
            rawActiveOrder.dispatched_at ||
            rawActiveOrder.ready_at ||
            rawActiveOrder.prep_started_at
        ) === todayDateKey))
      ? rawActiveOrder
      : null;

  let mergedOrder: ActiveOrderProfile | null = null;
  if (profileOrderSameDay && derivedOrder) {
    const profileMs =
      parseTimestampMs(
        profileOrderSameDay.updated_at ||
          profileOrderSameDay.completed_at ||
          profileOrderSameDay.dispatched_at ||
          profileOrderSameDay.ready_at ||
          profileOrderSameDay.prep_started_at
      ) ?? 0;

    const isDifferentNewerOrder =
      derivedOrderLatestMs > profileMs + 1000 &&
      ((derivedOrder.order_number &&
        profileOrderSameDay.order_number &&
        derivedOrder.order_number !== profileOrderSameDay.order_number) ||
        (derivedOrder.senha_number &&
          profileOrderSameDay.senha_number &&
          derivedOrder.senha_number !== profileOrderSameDay.senha_number));

    if (isDifferentNewerOrder) {
      mergedOrder = derivedOrder;
    } else {
      const profileRank = profileOrderSameDay.stage ? STAGE_RANK[profileOrderSameDay.stage] : 0;
      const derivedRank = derivedOrder.stage ? STAGE_RANK[derivedOrder.stage] : 0;
      const derivedWinsStage =
        derivedOrderLatestMs > profileMs + 1500 ||
        (Math.abs(derivedOrderLatestMs - profileMs) <= 2000 && derivedRank > profileRank);

      mergedOrder = derivedWinsStage
        ? {
            ...profileOrderSameDay,
            ...derivedOrder,
            order_number: derivedOrder.order_number || profileOrderSameDay.order_number || null,
            senha_number: derivedOrder.senha_number || profileOrderSameDay.senha_number || null,
            prep_started_at: profileOrderSameDay.prep_started_at || derivedOrder.prep_started_at || null,
            address_summary: derivedOrder.address_summary || profileOrderSameDay.address_summary || null,
            complement: derivedOrder.complement || profileOrderSameDay.complement || null,
            reference: derivedOrder.reference || profileOrderSameDay.reference || null,
            total_formatted: derivedOrder.total_formatted || profileOrderSameDay.total_formatted || null,
            payment: derivedOrder.payment || profileOrderSameDay.payment || null,
            items_summary: derivedOrder.items_summary || profileOrderSameDay.items_summary || null,
            courier_name: derivedOrder.courier_name || profileOrderSameDay.courier_name || null,
            courier_short_name:
              derivedOrder.courier_short_name || profileOrderSameDay.courier_short_name || null,
            courier_phone: profileOrderSameDay.courier_phone || null,
            has_post_delivery_issue: Boolean(profileOrderSameDay.has_post_delivery_issue)
          }
        : {
            ...derivedOrder,
            ...profileOrderSameDay,
            order_number: profileOrderSameDay.order_number || derivedOrder.order_number || null,
            senha_number: profileOrderSameDay.senha_number || derivedOrder.senha_number || null,
            prep_started_at: profileOrderSameDay.prep_started_at || derivedOrder.prep_started_at || null,
            address_summary: profileOrderSameDay.address_summary || derivedOrder.address_summary || null,
            complement: profileOrderSameDay.complement || derivedOrder.complement || null,
            reference: profileOrderSameDay.reference || derivedOrder.reference || null,
            total_formatted: profileOrderSameDay.total_formatted || derivedOrder.total_formatted || null,
            payment: profileOrderSameDay.payment || derivedOrder.payment || null,
            items_summary: profileOrderSameDay.items_summary || derivedOrder.items_summary || null
          };
    }
  } else {
    mergedOrder = profileOrderSameDay || derivedOrder || null;
  }

  // Build shared rich details object when an order or bridge exists
  const orderNumber = cleanCapturedField(mergedOrder?.order_number) || activeBridge?.orderNumber || null;
  const senhaNumber = cleanCapturedField(mergedOrder?.senha_number) || null;
  const modality: OrderModality | null =
    mergedOrder?.modality ||
    (senhaNumber && !orderNumber ? 'totem' : activeBridge ? 'delivery' : null);
  const modalityLabel = formatModalityLabel(modality);
  const orderRef = formatOrderRef(orderNumber, senhaNumber);

  const courierName = cleanCapturedField(mergedOrder?.courier_name) || activeBridge?.courierName || null;
  const courierShortName =
    cleanCapturedField(mergedOrder?.courier_short_name) || formatCourierShortName(courierName);
  const courierPhone = cleanCapturedField(mergedOrder?.courier_phone);

  const prepStartedMs = parseTimestampMs(mergedOrder?.prep_started_at || mergedOrder?.updated_at);
  const prepStartedTimeFormatted = formatSaoPauloTimeHHMM(mergedOrder?.prep_started_at);
  const readyTimeFormatted = formatSaoPauloTimeHHMM(mergedOrder?.ready_at);
  const dispatchedTimeFormatted = formatSaoPauloTimeHHMM(mergedOrder?.dispatched_at);
  const completedTimeFormatted = formatSaoPauloTimeHHMM(mergedOrder?.completed_at);
  const etaMinutes =
    typeof mergedOrder?.eta_minutes === 'number' && mergedOrder.eta_minutes > 0
      ? mergedOrder.eta_minutes
      : null;
  const etaDeadlineFormatted = formatSaoPauloTimeHHMM(mergedOrder?.eta_deadline_at);

  const addressSummary = cleanCapturedField(mergedOrder?.address_summary);
  const complement = cleanCapturedField(mergedOrder?.complement);
  const reference = cleanCapturedField(mergedOrder?.reference);
  const itemsSummary = cleanCapturedField(mergedOrder?.items_summary);
  const totalFormatted = normalizeCurrencyField(mergedOrder?.total_formatted);
  const payment = cleanCapturedField(mergedOrder?.payment);

  // 3. Customer Delivery Bridge Alert (`bridge_alert`) takes top visual priority on customer chats
  if (activeBridge) {
    const isAwaiting = activeBridge.status === 'AWAITING_CUSTOMER';
    const bridgeStatusLabel = isAwaiting
      ? '🚨 Motoboy aguardando retorno do cliente'
      : '📍 Retorno do cliente enviado ao motoboy';

    const compactLabel = isAwaiting
      ? '🚨 Motoboy aguardando retorno'
      : '📍 Retorno enviado ao motoboy';
    const expandedLabel = isAwaiting
      ? `🚨 Motoboy aguardando retorno${orderRef ? ` • ${orderRef}` : ''}`
      : `📍 Retorno enviado ao motoboy${orderRef ? ` • ${orderRef}` : ''}`;

    const detailLines: string[] = [`Ponte Ativa: ${bridgeStatusLabel}`];
    if (orderRef) detailLines.push(`Pedido: ${orderRef}${modalityLabel ? ` (${modalityLabel})` : ''}`);
    if (courierName) {
      detailLines.push(
        `Entregador: ${courierName}${dispatchedTimeFormatted ? ` • Saída ${dispatchedTimeFormatted}` : ''}`
      );
    }
    if (activeBridge.reason) detailLines.push(`Ocorrência: ${activeBridge.reason}`);
    if (addressSummary) {
      detailLines.push(
        `Endereço: ${addressSummary}${complement ? ` (${complement})` : ''}${
          reference ? ` • Ref: ${reference}` : ''
        }`
      );
    }

    return {
      state: 'bridge_alert',
      tone: isAwaiting ? 'rose' : 'cyan',
      compactLabel,
      expandedLabel,
      tooltipText: detailLines.join('\n'),
      detailLines,
      isPulsing: isAwaiting,
      isSlaWarning: isAwaiting,
      isPostDeliveryIssue: false,
      details: {
        stageLabel: isAwaiting ? 'Motoboy Aguardando Retorno' : 'Retorno Enviado ao Motoboy',
        orderRef,
        orderNumber,
        senhaNumber,
        modality,
        modalityLabel,
        elapsedMinutes: null,
        courierName,
        courierShortName,
        courierPhone,
        dispatchedTimeFormatted,
        etaMinutes,
        etaDeadlineFormatted,
        prepStartedTimeFormatted,
        readyTimeFormatted,
        completedTimeFormatted,
        addressSummary,
        complement,
        reference,
        itemsSummary,
        totalFormatted,
        payment,
        activeDeliveriesCount: null,
        lastKdsSeq: null,
        lastKdsPingTimeFormatted: null,
        bridgeStatus: activeBridge.status,
        bridgeStatusLabel,
        bridgeReason: activeBridge.reason,
        bridgeCounterpartName: courierName
      }
    };
  }

  // 4. Stale / Previous-Day Guard
  if (!mergedOrder || !mergedOrder.stage || mergedOrder.stage === 'CANCELADO') {
    return null;
  }

  const stage = mergedOrder.stage;
  const elapsedMinutes =
    prepStartedMs !== null ? Math.max(0, Math.floor((nowMs - prepStartedMs) / 60_000)) : null;

  const buildCommonDetails = (
    stageLabel: string,
    overrideElapsed: number | null = null
  ): ResolvedOrderLifecycleDetails => ({
    stageLabel,
    orderRef,
    orderNumber,
    senhaNumber,
    modality,
    modalityLabel,
    elapsedMinutes: overrideElapsed,
    courierName,
    courierShortName,
    courierPhone,
    dispatchedTimeFormatted,
    etaMinutes,
    etaDeadlineFormatted,
    prepStartedTimeFormatted,
    readyTimeFormatted,
    completedTimeFormatted,
    addressSummary,
    complement,
    reference,
    itemsSummary,
    totalFormatted,
    payment,
    activeDeliveriesCount: null,
    lastKdsSeq: null,
    lastKdsPingTimeFormatted: null,
    bridgeStatus: null,
    bridgeStatusLabel: null,
    bridgeReason: null,
    bridgeCounterpartName: null
  });

  const appendOrderDetailLines = (lines: string[]) => {
    if (orderRef) lines.push(`Pedido/Senha: ${orderRef}`);
    if (modalityLabel) lines.push(`Modalidade: ${modalityLabel}`);
    if (courierName) {
      const dispatchParts = [courierName];
      if (dispatchedTimeFormatted) dispatchParts.push(`Saída às ${dispatchedTimeFormatted}`);
      if (etaMinutes) {
        dispatchParts.push(
          `Previsão ~${etaMinutes} min${etaDeadlineFormatted ? ` (até ${etaDeadlineFormatted})` : ''}`
        );
      }
      lines.push(`Entregador: ${dispatchParts.join(' • ')}`);
    }
    if (addressSummary) {
      lines.push(
        `Endereço: ${addressSummary}${complement ? ` (${complement})` : ''}${
          reference ? ` • Ref: ${reference}` : ''
        }`
      );
    }
    if (itemsSummary) lines.push(`Itens: ${itemsSummary}`);
    if (totalFormatted || payment) {
      lines.push(`Total: ${[totalFormatted, payment].filter(Boolean).join(' • ')}`);
    }
  };

  // Stage A: EM_PREPARO -> `preparing`
  if (stage === 'EM_PREPARO') {
    const isSlaWarning = elapsedMinutes !== null && elapsedMinutes > PREP_SLA_WARNING_MINUTES;
    const elapsedSuffix = elapsedMinutes !== null && elapsedMinutes > 0 ? ` • ${elapsedMinutes}m` : '';
    const compactLabel = `🍳 Preparo${orderRef ? ` ${orderRef}` : ''}${elapsedSuffix}${
      isSlaWarning ? ' ⚠️' : ''
    }`;
    const expandedLabel = `🍳 Em Preparo${orderRef ? ` ${orderRef}` : ''}${
      elapsedMinutes !== null ? ` • ${elapsedMinutes} min` : ''
    }${isSlaWarning ? ' • SLA +45m' : ''}`;

    const stageLabel = isSlaWarning
      ? `Em Preparo (${elapsedMinutes} min — Atenção SLA > 45m)`
      : elapsedMinutes !== null
      ? `Em Preparo (${elapsedMinutes} min)`
      : 'Em Preparo na Cozinha';

    const detailLines = [`Etapa: ${stageLabel}`];
    if (prepStartedTimeFormatted) detailLines.push(`Início do preparo: ${prepStartedTimeFormatted}`);
    appendOrderDetailLines(detailLines);

    return {
      state: 'preparing',
      tone: isSlaWarning ? 'sla_warning' : 'amber',
      compactLabel,
      expandedLabel,
      tooltipText: detailLines.join('\n'),
      detailLines,
      isPulsing: isSlaWarning,
      isSlaWarning,
      isPostDeliveryIssue: false,
      details: buildCommonDetails(stageLabel, elapsedMinutes)
    };
  }

  // Stage B: PRONTO_RETIRADA -> `ready_pickup`
  if (stage === 'PRONTO_RETIRADA') {
    const targetRef = senhaNumber ? `Senha #${senhaNumber}` : orderNumber ? `#${orderNumber}` : '';
    const compactLabel = targetRef ? `📦 Pronto ${targetRef}` : '📦 Pronto Retirada';
    const expandedLabel = targetRef
      ? `📦 Pronto p/ Retirada • ${targetRef}`
      : '📦 Pronto p/ Retirada no Balcão';

    const stageLabel = 'Pronto e Aguardando Retirada';
    const detailLines = [`Etapa: ${stageLabel}`];
    if (readyTimeFormatted) detailLines.push(`Liberado às: ${readyTimeFormatted}`);
    appendOrderDetailLines(detailLines);

    return {
      state: 'ready_pickup',
      tone: 'teal',
      compactLabel,
      expandedLabel,
      tooltipText: detailLines.join('\n'),
      detailLines,
      isPulsing: false,
      isSlaWarning: false,
      isPostDeliveryIssue: false,
      details: buildCommonDetails(stageLabel, null)
    };
  }

  // Stage C: SAIU_PARA_ENTREGA -> `out_for_delivery`
  if (stage === 'SAIU_PARA_ENTREGA') {
    const courierPart = courierShortName ? ` • ${courierShortName}` : '';
    const etaCompact = etaMinutes ? ` (${etaMinutes}m)` : '';
    const etaExpanded = etaMinutes ? ` • ~${etaMinutes} min` : '';

    const compactLabel = `🛵 Em Rota${orderRef ? ` ${orderRef}` : ''}${courierPart}${etaCompact}`;
    const expandedLabel = `🛵 Em Rota${orderRef ? ` ${orderRef}` : ''}${courierPart}${etaExpanded}`;

    const stageLabel = 'Saiu para Entrega';
    const detailLines = [`Etapa: ${stageLabel}`];
    appendOrderDetailLines(detailLines);

    return {
      state: 'out_for_delivery',
      tone: 'indigo',
      compactLabel,
      expandedLabel,
      tooltipText: detailLines.join('\n'),
      detailLines,
      isPulsing: false,
      isSlaWarning: false,
      isPostDeliveryIssue: false,
      details: buildCommonDetails(stageLabel, null)
    };
  }

  // Stage D: CONCLUIDO -> `completed` (90 min window unless has_post_delivery_issue is true)
  if (stage === 'CONCLUIDO') {
    const hasIssue = Boolean(mergedOrder.has_post_delivery_issue);
    const completedMs = parseTimestampMs(mergedOrder.completed_at || mergedOrder.updated_at);
    if (!hasIssue && completedMs !== null) {
      const ageMinutes = (nowMs - completedMs) / 60_000;
      if (ageMinutes > COMPLETED_BADGE_RETENTION_MINUTES) {
        return null;
      }
    }

    if (hasIssue) {
      const compactLabel = `⚠️ Pós-Entrega${orderRef ? ` ${orderRef}` : ''}`;
      const expandedLabel = `⚠️ Ocorrência Pós-Entrega${orderRef ? ` • ${orderRef}` : ''}`;
      const stageLabel = 'Concluído • Ocorrência Pós-Entrega Ativa';
      const detailLines = [`Etapa: ${stageLabel}`];
      if (completedTimeFormatted) detailLines.push(`Concluído às: ${completedTimeFormatted}`);
      appendOrderDetailLines(detailLines);

      return {
        state: 'completed',
        tone: 'rose',
        compactLabel,
        expandedLabel,
        tooltipText: detailLines.join('\n'),
        detailLines,
        isPulsing: true,
        isSlaWarning: false,
        isPostDeliveryIssue: true,
        details: buildCommonDetails(stageLabel, null)
      };
    }

    const compactLabel = `✅ Entregue${orderRef ? ` ${orderRef}` : ''}`;
    const expandedLabel = `✅ Pedido Entregue${orderRef ? ` • ${orderRef}` : ''}`;
    const stageLabel = 'Pedido Concluído';
    const detailLines = [`Etapa: ${stageLabel}`];
    if (completedTimeFormatted) detailLines.push(`Concluído às: ${completedTimeFormatted}`);
    appendOrderDetailLines(detailLines);

    return {
      state: 'completed',
      tone: 'emerald',
      compactLabel,
      expandedLabel,
      tooltipText: detailLines.join('\n'),
      detailLines,
      isPulsing: false,
      isSlaWarning: false,
      isPostDeliveryIssue: false,
      details: buildCommonDetails(stageLabel, null)
    };
  }

  return null;
}

function parseFiniteCoord(val: unknown, min: number, max: number): number | null {
  if (val === null || val === undefined || val === '') return null;
  const num = typeof val === 'number' ? val : Number(String(val).trim());
  if (!Number.isFinite(num) || num < min || num > max) return null;
  return num;
}

function unwrapBaileysLocationObject(root: any): {
  loc: any;
  isLiveLocation: boolean;
} | null {
  if (!root || typeof root !== 'object') return null;

  // Direct location fields at root
  if (root.locationMessage && typeof root.locationMessage === 'object') {
    return { loc: root.locationMessage, isLiveLocation: false };
  }
  if (root.liveLocationMessage && typeof root.liveLocationMessage === 'object') {
    return { loc: root.liveLocationMessage, isLiveLocation: true };
  }
  if (root.location && typeof root.location === 'object' && root.location.degreesLatitude !== undefined) {
    return { loc: root.location, isLiveLocation: false };
  }

  let curr = root.message && typeof root.message === 'object' ? root.message : root;
  for (let depth = 0; depth < 7 && curr && typeof curr === 'object'; depth++) {
    if (curr.locationMessage && typeof curr.locationMessage === 'object') {
      return { loc: curr.locationMessage, isLiveLocation: false };
    }
    if (curr.liveLocationMessage && typeof curr.liveLocationMessage === 'object') {
      return { loc: curr.liveLocationMessage, isLiveLocation: true };
    }

    const next =
      curr.ephemeralMessage?.message ||
      curr.viewOnceMessageV2?.message ||
      curr.viewOnceMessage?.message ||
      curr.viewOnceMessageV2Extension?.message ||
      curr.documentWithCaptionMessage?.message ||
      curr.deviceSentMessage?.message ||
      curr.editedMessage?.message?.protocolMessage?.editedMessage ||
      curr.editedMessage?.message ||
      null;
    if (!next) break;
    curr = next;
  }

  return null;
}

function extractCoordinatesFromText(rawText: string): {
  lat: number;
  lng: number;
} | null {
  if (!rawText) return null;

  // 1. Explicit Google Maps / Waze / geo URLs
  const urlPatterns = [
    /[?&](?:q|query|ll)=([+-]?\d{1,2}\.\d{3,12})\s*(?:,|%2C)\s*([+-]?\d{1,3}\.\d{3,12})/i,
    /\/maps\/(?:@|place\/|search\/)([+-]?\d{1,2}\.\d{3,12})\s*(?:,|%2C)\s*([+-]?\d{1,3}\.\d{3,12})/i,
    /\bgeo:([+-]?\d{1,2}\.\d{3,12})\s*,\s*([+-]?\d{1,3}\.\d{3,12})/i
  ];

  for (const regex of urlPatterns) {
    const m = rawText.match(regex);
    if (m) {
      const lat = parseFiniteCoord(m[1], -90, 90);
      const lng = parseFiniteCoord(m[2], -180, 180);
      if (lat !== null && lng !== null) return { lat, lng };
    }
  }

  // 2. Decimal coordinate pair (requires >= 3 decimal digits on both lat and lng so house numbers/CEPs never false-match)
  const coordPairMatch = rawText.match(
    /(?:^|[^\d.-])([+-]?\d{1,2}\.\d{3,12})\s*,\s*([+-]?\d{1,3}\.\d{3,12})(?=$|[^\d.])/
  );
  if (coordPairMatch) {
    const lat = parseFiniteCoord(coordPairMatch[1], -90, 90);
    const lng = parseFiniteCoord(coordPairMatch[2], -180, 180);
    if (lat !== null && lng !== null) return { lat, lng };
  }

  return null;
}

/**
 * Extracts WhatsApp GPS coordinates + optional name/address/caption from:
 * 1) `msg.raw_payload` / `msg.payload` (`locationMessage` or `liveLocationMessage`, including ephemeral/viewOnce wrappers)
 * 2) Coordinate pairs `(lat, lng)` or Google Maps URLs inside `msg.text` / `msg.text_content`
 */
export function extractWhatsAppLocationData(msg: any): ResolvedWhatsAppLocation | null {
  if (!msg || typeof msg !== 'object') return null;

  const unwrapped =
    unwrapBaileysLocationObject(msg.raw_payload) ||
    unwrapBaileysLocationObject(msg.payload) ||
    unwrapBaileysLocationObject(msg.mediaMetadata) ||
    unwrapBaileysLocationObject(msg.metadata);

  const hasNativeLocationPayload = Boolean(unwrapped);
  const isLiveLocation = Boolean(unwrapped?.isLiveLocation);
  const locObj = unwrapped?.loc || null;

  let lat =
    parseFiniteCoord(
      locObj?.degreesLatitude ?? locObj?.latitude ?? locObj?.lat ?? msg.latitude,
      -90,
      90
    ) ?? null;
  let lng =
    parseFiniteCoord(
      locObj?.degreesLongitude ?? locObj?.longitude ?? locObj?.lng ?? msg.longitude,
      -180,
      180
    ) ?? null;

  // Treat exact (0, 0) with no raw degreesLatitude/degreesLongitude text as missing only if unset
  const rawText = String(msg.text ?? msg.text_content ?? '').trim();

  if (lat === null || lng === null) {
    const textCoords = extractCoordinatesFromText(rawText);
    if (textCoords) {
      lat = textCoords.lat;
      lng = textCoords.lng;
    }
  }

  const name = cleanCapturedField(locObj?.name);
  const address = cleanCapturedField(locObj?.address);
  const caption = cleanCapturedField(locObj?.caption ?? locObj?.comment);

  const hasCoordinates = lat !== null && lng !== null;
  const formattedCoords = hasCoordinates
    ? `${Number(lat!.toFixed(6))}, ${Number(lng!.toFixed(6))}`
    : null;

  // Build clean human-readable subtitle (excluding generic placeholders like "📍 Localização" or "📎 Mensagem não suportada")
  let cleanedTextLabel: string | null = null;
  if (rawText) {
    const stripped = rawText
      .replace(/^📍\s*Localiza[çc][ãa]o(?:\s+em\s+tempo\s+real)?/i, '')
      .replace(/^📎\s*Mensagem\s+n[ãa]o\s+suportada/i, '')
      .replace(/\(\s*[+-]?\d{1,2}\.\d{3,12}\s*,\s*[+-]?\d{1,3}\.\d{3,12}\s*\)/g, '')
      .replace(/^[+-]?\d{1,2}\.\d{3,12}\s*,\s*[+-]?\d{1,3}\.\d{3,12}$/g, '')
      .replace(/https?:\/\/(?:www\.)?(?:google\.com\/maps|maps\.google\.com|maps\.app\.goo\.gl)[^\s]*/gi, '')
      .replace(/^[\s\-—:•]+|[\s\-—:•]+$/g, '')
      .trim();
    if (stripped.length > 1) {
      cleanedTextLabel = stripped;
    }
  }

  const subtitle = address || caption || cleanedTextLabel || null;
  const mapsUrl = hasCoordinates
    ? `https://www.google.com/maps?q=${lat},${lng}`
    : name || address
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
        [name, address].filter(Boolean).join(', ')
      )}`
    : null;

  const copyText = mapsUrl || formattedCoords || null;

  if (!hasNativeLocationPayload && msg.mediaType !== 'location' && msg.message_type !== 'location' && !hasCoordinates) {
    return null;
  }

  return {
    hasCoordinates,
    latitude: lat,
    longitude: lng,
    formattedCoords,
    name,
    address,
    caption,
    subtitle,
    isLiveLocation,
    hasNativeLocationPayload,
    mapsUrl,
    copyText
  };
}
