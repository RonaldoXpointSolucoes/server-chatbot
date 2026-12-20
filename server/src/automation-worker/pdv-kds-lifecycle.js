/**
 * Unified DataDivas / GastroFood / KDS Lifecycle Parser, State Machine & Post-Delivery Care
 * (`pdv-kds-lifecycle.js`)
 *
 * Recognizes all 7 real production templates + GastroFood OTP + Cancelado:
 * 1. `⭐*Segue seu pedido*⭐` (Delivery / Online Pickup Coupon with `Pedido N°`)
 * 2. `⭐ *Segue seu pedido* ⭐` with `Senha N°` (Totem / Counter Self-Service Coupon)
 * 3. `✨ *SEU PEDIDO ESTÁ SENDO PREPARADO!* ✨` (Desktop PDV Preparation Confirmation without `Pedido N°`)
 * 4. `🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵` (Expedition Out-for-Delivery — fixes `*Pedido N°:*` & `*Nome:*` colon-inside-asterisks!)
 * 5. `🎉 *SEU PEDIDO FOI CONCLUÍDO* 🎉` (Order Completed + Google Review URL)
 * 6. `Pedido 20 aguardando retirada!` (KDS Kitchen-Ready Broadcast to Couriers)
 * 7. `Atenção, 🥳... Seu pedido está pronto e aguardando retirada!` / `O seu pedido está pronto` (Totem/Counter Ready)
 * + GastroFood App OTP (`codigo de confirmação para o app GastroFood`) as non-order system automation.
 */

import {
  enrollOrUpdateCourierFromKdsPing,
  correlateCourierForDispatch,
  extractCourierShortName,
  updateCourierActiveDeliveriesCount
} from './courier-roster-service.js';
import { syncContactAutoLabelsFromConversationPdv } from './contact-auto-labels.js';
import { recordAiCrmInternalNote } from './crm-internal-note-helper.js';
import { resolveDeliveryBridgeOnOrderClosed } from './courier-customer-bridge.js';
import { ticketAutoResolveManager } from './ticket-auto-resolve-manager.js';
import { getBrPhoneVariations } from '../event-processor/helpers.js';
import { BoundedMap } from '../utils/boundedCache.js';

const SAO_PAULO_TZ = 'America/Sao_Paulo';

// In-memory index of active same-day customer orders per tenant:
// tenantId -> Map<contactId, ActiveOrderEntry>
const tenantActiveOrdersIndex = new BoundedMap(500);

export function resetPdvKdsLifecycleCacheForTests() {
  tenantActiveOrdersIndex.clear();
}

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

function cleanFieldVal(raw = '') {
  return String(raw || '')
    .replace(/^\*+|\*+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractParsedCouponFields(txt = '') {
  const raw = String(txt || '');
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Supports both `*Pedido N°*: 14436` AND `*Pedido N°:* 14453` (colon inside asterisks)
  const pedMatch = raw.match(/\*?Pedido\s*N[°ºo]?\s*\*?\s*:\s*\*?\s*(\d+)/i);
  const senhaMatch = raw.match(/\*?Senha\s*N[°ºo]?\s*\*?\s*:\s*\*?\s*(\d+)/i);

  const orderNumber = pedMatch?.[1] ? pedMatch[1].trim() : null;
  const senhaNumber = senhaMatch?.[1] ? senhaMatch[1].trim() : null;

  const isPickup = /\*?RETIRADA\s+NO\s+BALC[ÃA]O\*?|RETIRAR\s+NA\s+LOJA/i.test(raw);

  // Separate courier section before extracting customer `*Nome:*`
  const courierSectionSplit = raw.split(/Informa[çc][õo]es\s+do\s+Entregador/i);
  const beforeCourierSection = courierSectionSplit[0] || raw;

  const custNameMatch = beforeCourierSection.match(/(?:^|\r?\n)\s*(?:[^\w\r\n]*)\*?Nome\s*\*?\s*:\s*\*?\s*([^\r\n*]+)/i);
  const customerName = custNameMatch?.[1] ? cleanFieldVal(custNameMatch[1]) : null;

  const courierNameMatch = raw.match(/Informa[çc][õo]es\s+do\s+Entregador[\s\S]*?\*?Nome\s*\*?\s*:\s*\*?\s*([^\r\n*]+)/i)
    || raw.match(/(?:^|\r?\n)\s*\*?Entregador\s*\*?\s*:\s*\*?\s*([^\r\n*]+)/i);
  const courierName = courierNameMatch?.[1] ? cleanFieldVal(courierNameMatch[1]) : null;
  const courierShortName = courierName ? extractCourierShortName(courierName) : null;

  const etaMatch = raw.match(/\*?(?:Seu\s+pedido\s+chegar[áa]\s+em|Previs[ãa]o(?:\s+de\s+entrega)?)\s*\*?\s*:?\s*\*?\s*(\d+)\s*(?:min(?:utos?)?)/i);
  const etaMinutes = etaMatch?.[1] ? Number(etaMatch[1]) : null;

  const endMatch = beforeCourierSection.match(/(?:^|\r?\n)\s*(?:[^\w\r\n]*)\*?End(?:ere[çc]o)?\s*\*?\s*:\s*\*?\s*([^\r\n]+)/i);
  const bairroMatch = beforeCourierSection.match(/(?:^|\r?\n)\s*(?:[^\w\r\n]*)\*?Bairro\s*\*?\s*:\s*\*?\s*([^\r\n]+)/i);
  const cidadeMatch = beforeCourierSection.match(/(?:^|\r?\n)\s*(?:[^\w\r\n]*)\*?Cidade\s*\*?\s*:\s*\*?\s*([^\r\n]+)/i);
  const compMatch = beforeCourierSection.match(/(?:^|\r?\n)\s*(?:[^\w\r\n]*)\*?Complemento\s*\*?\s*:\s*\*?\s*([^\r\n]+)/i);
  const refMatch = beforeCourierSection.match(/(?:^|\r?\n)\s*(?:[^\w\r\n]*)\*?Ponto\s+de\s+refer[êe]ncia\s*\*?\s*:\s*\*?\s*([^\r\n]+)/i);

  const street = endMatch?.[1] ? cleanFieldVal(endMatch[1]) : '';
  const bairro = bairroMatch?.[1] ? cleanFieldVal(bairroMatch[1]) : '';
  const cidade = cidadeMatch?.[1] ? cleanFieldVal(cidadeMatch[1]) : '';
  const complement = compMatch?.[1] ? cleanFieldVal(compMatch[1]) : null;
  const reference = refMatch?.[1] ? cleanFieldVal(refMatch[1]) : null;

  const addressParts = [street, bairro, cidade].filter(Boolean);
  const addressSummary = addressParts.length > 0 ? addressParts.join(' - ') : null;

  // Extract items: supports both table rows (`1  Feijoada Media  R$ 78,00` + `--> obs`)
  // and Desktop PDV bullet rows (`- *2x Plus Mega - R$ 78,00*` + `🟢 Ao Ponto Rosado`)
  const items = [];
  let inBulletItemBlock = false;
  for (const ln of lines) {
    if (/Itens\s+do\s+Pedido/i.test(ln)) {
      inBulletItemBlock = true;
      continue;
    }
    if (/Resumo\s+Financeiro|Pedido\s+gerado\s+pelo\s+sistema|Estamos\s+preparando/i.test(ln)) {
      inBulletItemBlock = false;
    }

    // Format A: `1    Feijoada Media             R$ 78,00`
    const tableItemMatch = ln.match(/^(\d+)\s+([A-Za-zÀ-ÿ0-9][^\r\n]*?)\s+(R\$\s*\d+(?:[.,]\d{2})?)\s*$/i);
    if (tableItemMatch) {
      const qty = tableItemMatch[1].trim();
      const rawName = tableItemMatch[2].replace(/\s{2,}/g, ' ').trim();
      const price = tableItemMatch[3].replace(/\s+/g, ' ').trim();
      if (!/^(subtotal|taxa|total|desconto|troco|pagamento|recebido)/i.test(rawName)) {
        items.push(`${qty}x ${rawName} (${price})`);
      }
      continue;
    }

    if (items.length > 0 && /^-->\s*/.test(ln)) {
      const sub = ln.replace(/^-->\s*/, '').trim();
      if (sub) {
        items[items.length - 1] += ` [${sub}]`;
      }
      continue;
    }

    // Format B: `- *2x Plus Mega - R$ 78,00*`
    const bulletItemMatch = ln.match(/^[-•*]\s*\*?(\d+)x?\s+(.+?)\s*[-–—]\s*(R\$\s*\d+(?:[.,]\d{2})?)\*?\s*$/i);
    if (bulletItemMatch) {
      const qty = bulletItemMatch[1].trim();
      const rawName = cleanFieldVal(bulletItemMatch[2]);
      const price = bulletItemMatch[3].replace(/\s+/g, ' ').trim();
      if (!/^(subtotal|taxa|total|desconto|troco|pagamento|recebido)/i.test(rawName)) {
        items.push(`${qty}x ${rawName} (${price})`);
        inBulletItemBlock = true;
      }
      continue;
    }

    if (
      inBulletItemBlock &&
      items.length > 0 &&
      /^(?:[🟢🟡🔴⚪➕]|obs\s*:)/iu.test(ln) &&
      !/Subtotal|Taxa|Total|Pagamento|Resumo/i.test(ln)
    ) {
      const sub = cleanFieldVal(ln.replace(/^[🟢🟡🔴⚪➕]+\s*/u, ''));
      if (sub) {
        items[items.length - 1] += ` [${sub}]`;
      }
    }
  }

  const subtotalMatch = raw.match(/(?:^|\r?\n)\s*(?:[^\w\r\n]*)\*?Subtotal\s*\*?\s*:\s*\*?\s*(R\$\s*\d{1,3}(?:\.\d{3})*(?:,\d{2})?|\d{1,3}(?:\.\d{3})*,\d{2}|\d+(?:[.,]\d{2}))/i);
  const taxaMatch = raw.match(/(?:^|\r?\n)\s*(?:[^\w\r\n]*)\*?Taxa\s+de\s+entrega\s*\*?\s*:\s*\*?\s*(R\$\s*\d{1,3}(?:\.\d{3})*(?:,\d{2})?|\d{1,3}(?:\.\d{3})*,\d{2}|\d+(?:[.,]\d{2}))/i);
  const totalMatch = raw.match(/(?:^|\r?\n)\s*(?:[🌟💰⭐*\s]*)\*?Total\s*\*?\s*:\s*\*?\s*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+(?:[.,]\d{2})?)/i);
  const pagtoMatch = raw.match(/(?:^|\r?\n)\s*(?:[^\w\r\n]*)\*?Pagamento\s*\*?\s*:\s*\*?\s*([^\r\n]+)/i);

  const totalRaw = totalMatch?.[1] ? totalMatch[1].trim() : '';
  const totalFormatted = totalRaw
    ? (totalRaw.toUpperCase().startsWith('R$') ? totalRaw : `R$ ${totalRaw}`)
    : null;

  const reviewMatch =
    raw.match(/Nos\s+avalie[^:\r\n]*:\s*(https?:\/\/[^\s)]+)/i) ||
    raw.match(/(https?:\/\/(?:g\.page|goo\.gl|maps\.app\.goo\.gl)[^\s)]+)/i);
  const reviewUrl = reviewMatch?.[1] ? reviewMatch[1].trim() : null;

  return {
    orderNumber,
    senhaNumber,
    isPickup,
    customerName,
    courierName,
    courierShortName,
    etaMinutes: Number.isFinite(etaMinutes) ? etaMinutes : null,
    street: street || null,
    bairro: bairro || null,
    cidade: cidade || null,
    addressSummary,
    complement,
    reference,
    items,
    itemsSummary: items.length > 0 ? items.join('; ') : null,
    subtotalFormatted: subtotalMatch?.[1] ? cleanFieldVal(subtotalMatch[1]) : null,
    deliveryFeeFormatted: taxaMatch?.[1] ? cleanFieldVal(taxaMatch[1]) : null,
    totalFormatted,
    payment: pagtoMatch?.[1] ? cleanFieldVal(pagtoMatch[1]) : null,
    reviewUrl
  };
}

/**
 * Classifies any WhatsApp message text against all 7 DataDivas / GastroFood / KDS templates
 * plus GastroFood OTP and Order Cancellation.
 */
export function classifyPdvKdsAutomationMessage(text = '') {
  const raw = String(text || '').trim();
  if (!raw) {
    return { isAutomation: false, kind: null };
  }

  // Template 6: KDS Kitchen-Ready Broadcast to Couriers (`Pedido 20 aguardando retirada!`)
  const kdsCourierMatch = raw.match(/^\s*\*?Pedido\s+(\d+)\s+aguardando\s+retirada!?\*?\s*$/i);
  if (kdsCourierMatch) {
    return {
      isAutomation: true,
      kind: 'KDS_COURIER_PICKUP_ALERT',
      isCourierBroadcast: true,
      isCustomerOrderEvent: false,
      kdsSeq: kdsCourierMatch[1],
      orderNumber: null,
      senhaNumber: null,
      modality: null,
      stage: null
    };
  }

  // System Automation: GastroFood App OTP
  if (/c[óo]digo\s+de\s+confirma[çc][ãa]o\s+para\s+o\s+app\s+GastroFood/i.test(raw)) {
    return {
      isAutomation: true,
      kind: 'GASTROFOOD_OTP',
      isCourierBroadcast: false,
      isCustomerOrderEvent: false,
      kdsSeq: null,
      orderNumber: null,
      senhaNumber: null,
      modality: null,
      stage: null
    };
  }

  const fields = extractParsedCouponFields(raw);

  // Template 1 & 2: `⭐*Segue seu pedido*⭐` (Delivery / Online Pickup OR Totem `Senha N°`)
  const isSegueHeader =
    /⭐\s*\*?Segue\s+seu\s+pedido\*?\s*⭐/i.test(raw) ||
    (/Segue\s+seu\s+pedido/i.test(raw) &&
      (/-DataDivas|Estamos\s+preparando\s+seu\s+pedido/i.test(raw) || Boolean(fields.orderNumber || fields.senhaNumber)));

  if (isSegueHeader) {
    const isTotem = Boolean(fields.senhaNumber && !fields.orderNumber);
    const modality = isTotem ? 'totem' : (fields.isPickup ? 'pickup' : 'delivery');
    return {
      isAutomation: true,
      kind: isTotem ? 'PDV_TOTEM_ORDER_COUPON' : 'PDV_ORDER_COUPON',
      isCourierBroadcast: false,
      isCustomerOrderEvent: true,
      kdsSeq: null,
      modality,
      stage: 'EM_PREPARO',
      ...fields
    };
  }

  // Template 3: Local Desktop PDV Preparation Confirmation (`✨ *SEU PEDIDO ESTÁ SENDO PREPARADO!* ✨`)
  const isPrepConfirmation =
    /✨\s*\*?SEU\s+PEDIDO\s+EST[ÁA]\s+SENDO\s+PREPARADO!?\*?\s*✨/i.test(raw) ||
    (/\*?SEU\s+PEDIDO\s+EST[ÁA]\s+SENDO\s+PREPARADO!?\*?/i.test(raw) &&
      /DataDivas|Informa[çc][õo]es\s+do\s+Cliente|Itens\s+do\s+Pedido|Resumo\s+Financeiro/i.test(raw));

  if (isPrepConfirmation) {
    return {
      isAutomation: true,
      kind: 'PDV_PREP_CONFIRMATION',
      isCourierBroadcast: false,
      isCustomerOrderEvent: true,
      kdsSeq: null,
      modality: fields.isPickup ? 'pickup' : 'delivery',
      stage: 'EM_PREPARO',
      ...fields
    };
  }

  // Template 4: Expedition Out-for-Delivery (`🛵 *SEU PEDIDO ESTÁ A CAMINHO!* 🛵`)
  const isOutForDelivery =
    /🛵\s*\*?SEU\s+PEDIDO\s+EST[ÁA]\s+A\s+CAMINHO!?\*?\s*🛵/i.test(raw) ||
    (/\*?SEU\s+PEDIDO\s+EST[ÁA]\s+A\s+CAMINHO!?\*?/i.test(raw) &&
      (Boolean(fields.orderNumber || fields.courierName || fields.addressSummary) ||
        /Informa[çc][õo]es\s+d[aeo]\s+(?:Entrega|Entregador)|chegar[áa]\s+em/i.test(raw)));

  if (isOutForDelivery) {
    return {
      isAutomation: true,
      kind: 'PDV_OUT_FOR_DELIVERY',
      isCourierBroadcast: false,
      isCustomerOrderEvent: true,
      kdsSeq: null,
      modality: 'delivery',
      stage: 'SAIU_PARA_ENTREGA',
      ...fields
    };
  }

  // Template 5: Order Completed + Google Review (`🎉 *SEU PEDIDO FOI CONCLUÍDO* 🎉`)
  const isOrderCompleted =
    /🎉\s*\*?SEU\s+PEDIDO\s+FOI\s+CONCLU[ÍI]DO!?\*?\s*🎉/i.test(raw) ||
    (/\*?SEU\s+PEDIDO\s+FOI\s+CONCLU[ÍI]DO!?\*?/i.test(raw) &&
      /Avalie\s+sua\s+experi[êe]ncia|Obrigado\s+pela\s+prefer[êe]ncia|Nos\s+avalie/i.test(raw));

  if (isOrderCompleted) {
    return {
      isAutomation: true,
      kind: 'PDV_ORDER_COMPLETED',
      isCourierBroadcast: false,
      isCustomerOrderEvent: true,
      kdsSeq: null,
      modality: null,
      stage: 'CONCLUIDO',
      ...fields
    };
  }

  // Template 7: Totem / Counter Order Ready for Customer Pickup (`Atenção, 🥳... Seu pedido está pronto e aguardando retirada!` / `O seu pedido está pronto`)
  const isReadyForPickup =
    /Aten[çc][ãa]o,\s*🥳[\s\S]*?Seu\s+pedido\s+est[áa]\s+pronto\s+e\s+aguardando\s+retirada!?/i.test(raw) ||
    /\*?Seu\s+pedido\s+est[áa]\s+pronto\s+e\s+aguardando\s+retirada!?\*?/i.test(raw) ||
    /^\s*\*?O\s+seu\s+pedido\s+est[áa]\s+pronto(?:[!.\s]*$|\s+e\s+aguardando|\s+para\s+retirada)/i.test(raw);

  if (isReadyForPickup) {
    return {
      isAutomation: true,
      kind: 'KDS_CUSTOMER_READY_PICKUP',
      isCourierBroadcast: false,
      isCustomerOrderEvent: true,
      kdsSeq: null,
      modality: fields.senhaNumber ? 'totem' : 'pickup',
      stage: 'PRONTO_RETIRADA',
      ...fields
    };
  }

  // Order Cancelled (`❌ *SEU PEDIDO FOI CANCELADO* ❌`)
  const isCancelled =
    /❌\s*\*?SEU\s+PEDIDO\s+FOI\s+CANCELADO!?\*?\s*❌/i.test(raw) ||
    (/\*?SEU\s+PEDIDO\s+FOI\s+CANCELADO!?\*?/i.test(raw) && /DataDivas|Pedido\s*N[°ºo]?/i.test(raw));

  if (isCancelled) {
    return {
      isAutomation: true,
      kind: 'PDV_ORDER_CANCELLED',
      isCourierBroadcast: false,
      isCustomerOrderEvent: true,
      kdsSeq: null,
      modality: null,
      stage: 'CANCELADO',
      ...fields
    };
  }

  return { isAutomation: false, kind: null };
}

export function upsertTenantActiveOrderInMemory(tenantId, entry) {
  if (!tenantId || !entry?.contact_id) return;
  let tMap = tenantActiveOrdersIndex.get(tenantId);
  if (!tMap) {
    tMap = new Map();
    tenantActiveOrdersIndex.set(tenantId, tMap);
  }
  tMap.set(entry.contact_id, entry);
}

export function getTenantActiveOrdersInMemory(
  tenantId,
  { stage = null, maxAgeMs = 90 * 60 * 1000, nowMs = Date.now() } = {}
) {
  if (!tenantId) return [];
  const tMap = tenantActiveOrdersIndex.get(tenantId);
  if (!tMap) return [];

  const todayKey = getSaoPauloDateKey(nowMs);
  const results = [];
  for (const entry of tMap.values()) {
    const ao = entry?.active_order;
    if (!ao) continue;
    if (ao.date_key && ao.date_key !== todayKey) continue;
    if (stage && ao.stage !== stage) continue;
    const anchorIso = ao.dispatched_at || ao.ready_at || ao.prep_started_at || ao.updated_at;
    if (anchorIso && maxAgeMs > 0) {
      const age = nowMs - new Date(anchorIso).getTime();
      if (Number.isFinite(age) && age > maxAgeMs) continue;
    }
    results.push(entry);
  }
  return results;
}

function countCourierActiveDeliveriesInMemory(tenantId, courierContactId, nowMs = Date.now()) {
  if (!tenantId || !courierContactId) return 0;
  const activeOut = getTenantActiveOrdersInMemory(tenantId, {
    stage: 'SAIU_PARA_ENTREGA',
    maxAgeMs: 90 * 60 * 1000,
    nowMs
  });
  return activeOut.filter((e) => e.active_order?.courier_contact_id === courierContactId).length;
}

/**
 * Processes an outbound automation message in real time:
 * - Updates `courier_profile` on KDS courier broadcast (`Pedido X aguardando retirada!`)
 * - Updates `contacts.customer_profile.active_order` across all lifecycle stages
 * - Runs 4-tier courier correlation on `SEU PEDIDO ESTÁ A CAMINHO!`
 * - Broadcasts `contact.updated` via `realtime` and syncs auto-labels
 */
export async function processPdvKdsLifecycleEvent({
  supabase,
  realtime = null,
  tenantId,
  instanceId = null,
  conversationId = null,
  contactId = null,
  phone = null,
  jid = null,
  text = '',
  timestamp = new Date()
} = {}) {
  const classified = classifyPdvKdsAutomationMessage(text);
  if (!classified.isAutomation || !tenantId) {
    return { handled: false, classified };
  }

  if (classified.kind === 'GASTROFOOD_OTP') {
    return { handled: true, kind: 'GASTROFOOD_OTP', classified };
  }

  if (classified.kind === 'KDS_COURIER_PICKUP_ALERT') {
    const enrollRes = await enrollOrUpdateCourierFromKdsPing({
      supabase,
      realtime,
      tenantId,
      instanceId,
      conversationId,
      contactId,
      phone,
      jid,
      kdsSeq: classified.kdsSeq,
      timestamp
    });
    return { handled: true, kind: classified.kind, classified, ...enrollRes };
  }

  const tsDate = timestamp instanceof Date ? timestamp : new Date(timestamp);
  const tsMs = Number.isNaN(tsDate.getTime()) ? Date.now() : tsDate.getTime();
  const isoTs = new Date(tsMs).toISOString();
  const dateKey = getSaoPauloDateKey(tsMs);

  let contact = null;
  if (supabase && typeof supabase.from === 'function') {
    try {
      if (contactId) {
        const { data } = await supabase
          .from('contacts')
          .select('id, tenant_id, instance_id, name, custom_name, phone, whatsapp_jid, tags, customer_profile')
          .eq('id', contactId)
          .maybeSingle();
        contact = data || null;
      }
      if (!contact && (phone || jid)) {
        const rawDigits = String(phone || jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
        const phoneVars = rawDigits ? getBrPhoneVariations(rawDigits) : [];
        if (phoneVars.length > 0) {
          const { data } = await supabase
            .from('contacts')
            .select('id, tenant_id, instance_id, name, custom_name, phone, whatsapp_jid, tags, customer_profile')
            .eq('tenant_id', tenantId)
            .in('phone', phoneVars)
            .limit(1);
          contact = Array.isArray(data) ? data[0] : null;
        }
      }
    } catch (err) {
      console.warn('[PdvKdsLifecycle] Aviso ao carregar contato do cliente:', err?.message || err);
    }
  }

  const resolvedContactId = contact?.id || contactId;
  if (!resolvedContactId) {
    return { handled: false, reason: 'missing_contact_id', classified };
  }

  const existingProfile =
    contact?.customer_profile && typeof contact.customer_profile === 'object'
      ? { ...contact.customer_profile }
      : {};
  const prevActive =
    existingProfile.active_order &&
    typeof existingProfile.active_order === 'object' &&
    existingProfile.active_order.date_key === dateKey
      ? existingProfile.active_order
      : null;

  // Determine whether incoming event starts a brand new order vs updates the active same-day order
  const incomingOrderNum = classified.orderNumber || null;
  const incomingSenhaNum = classified.senhaNumber || null;
  const isNewDistinctOrder =
    (classified.kind === 'PDV_ORDER_COUPON' ||
      classified.kind === 'PDV_TOTEM_ORDER_COUPON' ||
      classified.kind === 'PDV_PREP_CONFIRMATION') &&
    prevActive &&
    ((incomingOrderNum && prevActive.order_number && incomingOrderNum !== prevActive.order_number) ||
      (incomingSenhaNum && prevActive.senha_number && incomingSenhaNum !== prevActive.senha_number) ||
      prevActive.stage === 'CONCLUIDO' ||
      prevActive.stage === 'CANCELADO');

  const baseOrder = isNewDistinctOrder ? null : prevActive;

  const mergedOrderNumber = incomingOrderNum || baseOrder?.order_number || null;
  const mergedSenhaNumber = incomingSenhaNum || baseOrder?.senha_number || null;
  const mergedModality =
    classified.kind === 'PDV_OUT_FOR_DELIVERY'
      ? 'delivery'
      : classified.kind === 'PDV_TOTEM_ORDER_COUPON'
      ? 'totem'
      : classified.kind === 'KDS_CUSTOMER_READY_PICKUP'
      ? (baseOrder?.modality === 'totem' || mergedSenhaNumber ? 'totem' : 'pickup')
      : (classified.modality || baseOrder?.modality || (mergedSenhaNumber ? 'totem' : 'delivery'));

  const orderKey = mergedOrderNumber
    ? `order:${mergedOrderNumber}:${dateKey}`
    : mergedSenhaNumber
    ? `senha:${mergedSenhaNumber}:${dateKey}`
    : baseOrder?.order_key || `prep:${resolvedContactId}:${dateKey}`;

  let matchedCourier = null;
  if (classified.kind === 'PDV_OUT_FOR_DELIVERY' && classified.courierName) {
    matchedCourier = await correlateCourierForDispatch({
      supabase,
      realtime,
      tenantId,
      courierName: classified.courierName,
      timestamp: tsDate
    });
  }

  const stage = classified.stage || baseOrder?.stage || 'EM_PREPARO';
  const prepStartedAt =
    stage === 'EM_PREPARO'
      ? (baseOrder?.prep_started_at || isoTs)
      : (baseOrder?.prep_started_at || null);
  const readyAt =
    stage === 'PRONTO_RETIRADA'
      ? (baseOrder?.ready_at || isoTs)
      : (baseOrder?.ready_at || null);
  const dispatchedAt =
    stage === 'SAIU_PARA_ENTREGA'
      ? isoTs
      : (baseOrder?.dispatched_at || null);
  const completedAt =
    stage === 'CONCLUIDO' || stage === 'CANCELADO'
      ? isoTs
      : (baseOrder?.completed_at || null);

  const etaMinutes = classified.etaMinutes ?? baseOrder?.eta_minutes ?? null;
  const etaDeadlineAt =
    stage === 'SAIU_PARA_ENTREGA' && etaMinutes != null
      ? new Date(tsMs + etaMinutes * 60000).toISOString()
      : (baseOrder?.eta_deadline_at || null);

  const prevCourierContactId = baseOrder?.courier_contact_id || null;
  const nextCourierContactId = matchedCourier?.id || baseOrder?.courier_contact_id || null;

  const nextActiveOrder = {
    order_key: orderKey,
    order_number: mergedOrderNumber,
    senha_number: mergedSenhaNumber,
    modality: mergedModality,
    stage,
    date_key: dateKey,
    prep_started_at: prepStartedAt,
    ready_at: readyAt,
    dispatched_at: dispatchedAt,
    completed_at: completedAt,
    courier_name: classified.courierName || baseOrder?.courier_name || null,
    courier_short_name:
      matchedCourier?.shortName ||
      classified.courierShortName ||
      baseOrder?.courier_short_name ||
      null,
    courier_contact_id: nextCourierContactId,
    courier_phone: matchedCourier?.phone || baseOrder?.courier_phone || null,
    eta_minutes: etaMinutes,
    eta_deadline_at: etaDeadlineAt,
    address_summary: classified.addressSummary || baseOrder?.address_summary || null,
    complement: classified.complement || baseOrder?.complement || null,
    reference: classified.reference || baseOrder?.reference || null,
    total_formatted: classified.totalFormatted || baseOrder?.total_formatted || null,
    payment: classified.payment || baseOrder?.payment || null,
    items_summary: classified.itemsSummary || baseOrder?.items_summary || null,
    review_url: classified.reviewUrl || baseOrder?.review_url || null,
    has_post_delivery_issue: isNewDistinctOrder ? false : Boolean(baseOrder?.has_post_delivery_issue),
    updated_at: isoTs
  };

  const nextProfile = {
    ...existingProfile,
    active_order: nextActiveOrder
  };

  // Auto-resolve any open delivery bridge (in RAM + DB on BOTH customer and courier) when order completes or cancels
  if (stage === 'CONCLUIDO' || stage === 'CANCELADO') {
    const bridgeCloseRes = await resolveDeliveryBridgeOnOrderClosed({
      supabase,
      realtime,
      tenantId,
      customerContactId: resolvedContactId,
      customerConvId: conversationId,
      customerProfile: nextProfile,
      fallbackCourierContactId: prevCourierContactId || nextCourierContactId,
      orderNumber: mergedOrderNumber,
      timestamp: tsDate
    });
    if (bridgeCloseRes?.resolvedCustomerBridge) {
      nextProfile.active_delivery_bridge = bridgeCloseRes.resolvedCustomerBridge;
    } else if (
      nextProfile.active_delivery_bridge &&
      (nextProfile.active_delivery_bridge.status === 'AWAITING_CUSTOMER' ||
        nextProfile.active_delivery_bridge.status === 'RELAYED')
    ) {
      nextProfile.active_delivery_bridge = {
        ...nextProfile.active_delivery_bridge,
        status: 'RESOLVED',
        updated_at: isoTs
      };
    }
  }

  // Persist customer_profile
  if (supabase && typeof supabase.from === 'function') {
    try {
      await supabase
        .from('contacts')
        .update({ customer_profile: nextProfile })
        .eq('id', resolvedContactId);
    } catch (err) {
      console.warn('[PdvKdsLifecycle] Aviso ao persistir active_order em contacts:', err?.message || err);
    }
  }

  upsertTenantActiveOrderInMemory(tenantId, {
    contact_id: resolvedContactId,
    conversation_id: conversationId || null,
    customer_name:
      classified.customerName ||
      contact?.custom_name ||
      contact?.name ||
      phone ||
      'Cliente',
    phone: contact?.phone || phone || null,
    jid: contact?.whatsapp_jid || jid || (contact?.phone ? `${contact.phone}@s.whatsapp.net` : null),
    active_order: nextActiveOrder
  });

  // Update matched courier's active_deliveries_count when dispatched or completed
  if (stage === 'SAIU_PARA_ENTREGA' && nextCourierContactId) {
    const memCount = countCourierActiveDeliveriesInMemory(tenantId, nextCourierContactId, tsMs);
    await updateCourierActiveDeliveriesCount({
      supabase,
      realtime,
      tenantId,
      courierContactId: nextCourierContactId,
      count: Math.max(1, memCount)
    });
  } else if ((stage === 'CONCLUIDO' || stage === 'CANCELADO') && prevCourierContactId) {
    const memCount = countCourierActiveDeliveriesInMemory(tenantId, prevCourierContactId, tsMs);
    await updateCourierActiveDeliveriesCount({
      supabase,
      realtime,
      tenantId,
      courierContactId: prevCourierContactId,
      count: memCount
    });
  }

  if (realtime && typeof realtime.publishInboxEvent === 'function') {
    realtime.publishInboxEvent(tenantId, 'contact.updated', {
      id: resolvedContactId,
      contact_id: resolvedContactId,
      conversation_id: conversationId || null,
      customer_profile: nextProfile
    }).catch(() => {});
  }

  // Trigger auto-labels sync for customer order coupons & prep confirmations
  if (
    conversationId &&
    (classified.kind === 'PDV_ORDER_COUPON' ||
      classified.kind === 'PDV_TOTEM_ORDER_COUPON' ||
      classified.kind === 'PDV_PREP_CONFIRMATION')
  ) {
    await syncContactAutoLabelsFromConversationPdv({
      supabase,
      tenantId,
      conversationId
    }).catch(() => {});
  }

  // Trigger guarded auto-resolution on PDV_ORDER_COMPLETED (`🎉 *SEU PEDIDO FOI CONCLUÍDO* 🎉`)
  let autoResolveResult = null;
  if (classified.kind === 'PDV_ORDER_COMPLETED') {
    autoResolveResult = await ticketAutoResolveManager
      .tryResolveOnPdvOrderCompleted({
        supabase,
        realtime,
        tenantId,
        instanceId,
        conversationId,
        contactId: resolvedContactId,
        contact: {
          ...(contact || {}),
          id: resolvedContactId,
          customer_profile: nextProfile
        },
        text,
        timestamp: tsDate
      })
      .catch(() => null);
  }

  return {
    handled: true,
    kind: classified.kind,
    classified,
    contactId: resolvedContactId,
    activeOrder: nextActiveOrder,
    matchedCourier,
    autoResolveResult
  };
}

const POSITIVE_FEEDBACK_GUARD_REGEX =
  /^\s*(?:muito\s+)?(?:obrigad[oa]|valeu|top|show|perfeito|maravilhoso|del[íi]cia|chegou\s+certinho|tudo\s+certo|amei|parab[ée]ns)[!.\s😊🙏❤️👏]*$/i;

const COMPLAINT_PATTERNS = [
  {
    category: 'missing_item',
    label: 'Item faltando no pedido',
    regex: /\b(?:faltou|faltando|n[ãa]o\s+veio|esqueceram|esqueceu|veio\s+sem|cad[êe]\s+(?:o|a|meu|minha)\s+(?:refrigerante|coca|bebida|batata|lanche|molho|maionese|sobremesa|suco|item))\b/i
  },
  {
    category: 'wrong_item_or_doneness',
    label: 'Item trocado/errado ou ponto divergente',
    regex: /\b(?:veio\s+errad[oa]|pedido\s+errado|lanche\s+errado|veio\s+trocad[oa]|n[ãa]o\s+foi\s+isso\s+que\s+(?:eu\s+)?pedi|veio\s+cru[a]?|totalmente\s+cru|queimad[oa]|ponto\s+errado|pedi\s+(?:bem|mal|ao\s+ponto)[^.?!]{0,30}veio)\b/i
  },
  {
    category: 'cold_or_spilled_or_quality',
    label: 'Problema de qualidade, temperatura ou embalagem violada/derramada',
    regex: /\b(?:veio\s+(?:super\s+|muito\s+|todo\s+)?fri[oa]|chegou\s+(?:todo\s+|muito\s+)?fri[oa]|lanche\s+frio|comida\s+fria|vazou|derramou|derramado|revirad[oa]|esmagad[oa]|amassad[oa]|estragad[oa]|azed[oa]|murch[oa])\b/i
  },
  {
    category: 'severe_delay',
    label: 'Atraso severo reclamado pelo cliente',
    regex: /\b(?:atrasad[oa]|muito\s+atraso|demorando\s+demais|mais\s+de\s+uma\s+hora|at[ée]\s+agora\s+nada|at[ée]\s+agora\s+n[ãa]o\s+chegou|n[ãa]o\s+chegou\s+ainda|cad[êe]\s+meu\s+pedido)\b/i
  }
];

/**
 * Detects post-delivery (or late in-flight) customer complaints (missing/wrong/cold/spilled items or severe delay).
 */
export function detectPostDeliveryComplaint(
  inboundText = '',
  activeOrRecentOrder = null,
  { now = new Date() } = {}
) {
  const txt = String(inboundText || '').trim();
  if (!txt || txt.length < 4 || !activeOrRecentOrder) {
    return { isComplaint: false, categories: [] };
  }
  if (POSITIVE_FEEDBACK_GUARD_REGEX.test(txt)) {
    return { isComplaint: false, categories: [] };
  }

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const todayKey = getSaoPauloDateKey(nowMs);
  if (activeOrRecentOrder.date_key && activeOrRecentOrder.date_key !== todayKey) {
    return { isComplaint: false, categories: [] };
  }

  const stage = String(activeOrRecentOrder.stage || '').toUpperCase();
  const matchedCategories = [];
  const matchedLabels = [];

  for (const rule of COMPLAINT_PATTERNS) {
    if (rule.category === 'severe_delay') {
      // Trigger severe_delay escalation when order is delayed past ETA + 15m, or prep > 45m, or customer explicitly cites >1h / severe delay on active delivery
      const etaDeadlineMs = activeOrRecentOrder.eta_deadline_at
        ? new Date(activeOrRecentOrder.eta_deadline_at).getTime()
        : NaN;
      const prepStartMs = activeOrRecentOrder.prep_started_at
        ? new Date(activeOrRecentOrder.prep_started_at).getTime()
        : NaN;
      const dispMs = activeOrRecentOrder.dispatched_at
        ? new Date(activeOrRecentOrder.dispatched_at).getTime()
        : NaN;

      const isPastEta = Number.isFinite(etaDeadlineMs) && nowMs > etaDeadlineMs + 15 * 60 * 1000;
      const isLongPrep = Number.isFinite(prepStartMs) && nowMs - prepStartMs >= 45 * 60 * 1000;
      const isLongTransit = Number.isFinite(dispMs) && nowMs - dispMs >= 35 * 60 * 1000;
      const isExplicitSevere = /\b(?:mais\s+de\s+uma\s+hora|atrasad[oa]|demorando\s+demais|at[ée]\s+agora\s+nada)\b/i.test(txt);

      if (rule.regex.test(txt) && (isPastEta || isLongPrep || isLongTransit || isExplicitSevere)) {
        matchedCategories.push(rule.category);
        matchedLabels.push(rule.label);
      }
      continue;
    }

    // Quality/missing/wrong item triggers on SAIU_PARA_ENTREGA, PRONTO_RETIRADA, CONCLUIDO (within 3h)
    if (['SAIU_PARA_ENTREGA', 'PRONTO_RETIRADA', 'CONCLUIDO'].includes(stage) || !stage) {
      const refIso =
        activeOrRecentOrder.completed_at ||
        activeOrRecentOrder.dispatched_at ||
        activeOrRecentOrder.ready_at ||
        activeOrRecentOrder.updated_at;
      const refMs = refIso ? new Date(refIso).getTime() : nowMs;
      if (!Number.isFinite(refMs) || nowMs - refMs <= 3 * 60 * 60 * 1000) {
        if (rule.regex.test(txt)) {
          matchedCategories.push(rule.category);
          matchedLabels.push(rule.label);
        }
      }
    }
  }

  if (matchedCategories.length === 0) {
    return { isComplaint: false, categories: [] };
  }

  const orderRef = activeOrRecentOrder.order_number
    ? `#${activeOrRecentOrder.order_number}`
    : activeOrRecentOrder.senha_number
    ? `Senha #${activeOrRecentOrder.senha_number}`
    : 'de hoje';

  const summary = matchedLabels.join('; ');
  const promptDirective =
    `\n\n### 🚨 PROTOCOLO SOBERANO DE ACOLHIMENTO & RECUPERAÇÃO PÓS-ENTREGA (PRIORIDADE MÁXIMA) ###\n` +
    `- O cliente acabou de relatar uma **OCORRÊNCIA PÓS-ENTREGA / ATRASO** referente ao **Pedido ${orderRef}** (${summary}): "${txt.slice(0, 240)}"\n` +
    `- UMA ANOTAÇÃO INTERNA DE ALTA PRIORIDADE (\`🚨 [OCORRÊNCIA PÓS-ENTREGA — ANOTAÇÃO CRM]\`) JÁ FOI GRAVADA AUTOMATICAMENTE PARA A GERÊNCIA/CAIXA!\n` +
    `- **REGRAS INVIOLÁVEIS NESTE TURNO:**\n` +
    `  1. **EMPATIA GENUÍNA E ACOLHIMENTO IMEDIATO**: Peça desculpas sinceras e calorosas chamando o cliente pelo primeiro nome, valide exatamente o que ele relatou sobre o Pedido ${orderRef} (sem dar desculpas frias ou robóticas) e tranquilize-o informando que você já acionou a equipe/gerência da loja com prioridade máxima para resolver agora mesmo (reposição/estorno/verificação).\n` +
    `  2. **PROIBIÇÃO ABSOLUTA DE CARDÁPIO / VENDAS**: É TERMINANTEMENTE PROIBIDO enviar link de cardápio, oferecer promoções, sugerir comprar outro item ou agir como se fosse um novo atendimento de vendas!\n` +
    `  3. Se o cliente ainda não especificou qual item exato faltou/veio errado ou se quiser enviar uma foto para agilizar a conferência pela gerência, convide-o com muita gentileza em uma única frase curta.\n`;

  return {
    isComplaint: true,
    categories: matchedCategories,
    summary,
    orderRef,
    promptDirective
  };
}

/**
 * Marks `active_order.has_post_delivery_issue = true`, broadcasts `contact.updated`,
 * and records `🚨 [OCORRÊNCIA PÓS-ENTREGA — ANOTAÇÃO CRM]` via `recordAiCrmInternalNote`.
 */
export async function handlePostDeliveryComplaintEscalation({
  supabase,
  realtime = null,
  tenantId,
  contactId,
  conversationId = null,
  contactInfo = null,
  inboundText = '',
  activeOrder = null,
  now = new Date()
} = {}) {
  const order = activeOrder || contactInfo?.customer_profile?.active_order || null;
  const detection = detectPostDeliveryComplaint(inboundText, order, { now });
  if (!detection.isComplaint) {
    return { escalated: false, detection };
  }

  const resolvedContactId = contactId || contactInfo?.id || null;
  const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();

  if (resolvedContactId && order) {
    const baseProfile =
      contactInfo?.customer_profile && typeof contactInfo.customer_profile === 'object'
        ? { ...contactInfo.customer_profile }
        : {};
    const updatedOrder = {
      ...order,
      has_post_delivery_issue: true,
      updated_at: nowIso
    };
    const nextProfile = {
      ...baseProfile,
      active_order: updatedOrder
    };

    if (contactInfo && typeof contactInfo === 'object') {
      contactInfo.customer_profile = nextProfile;
    }

    if (supabase && typeof supabase.from === 'function') {
      try {
        await supabase
          .from('contacts')
          .update({ customer_profile: nextProfile })
          .eq('id', resolvedContactId);
      } catch (_) {}
    }

    if (tenantId) {
      upsertTenantActiveOrderInMemory(tenantId, {
        contact_id: resolvedContactId,
        conversation_id: conversationId || null,
        customer_name: contactInfo?.custom_name || contactInfo?.name || 'Cliente',
        phone: contactInfo?.phone || null,
        jid: contactInfo?.whatsapp_jid || null,
        active_order: updatedOrder
      });
    }

    if (realtime && typeof realtime.publishInboxEvent === 'function' && tenantId) {
      realtime.publishInboxEvent(tenantId, 'contact.updated', {
        id: resolvedContactId,
        contact_id: resolvedContactId,
        conversation_id: conversationId || null,
        customer_profile: nextProfile
      }).catch(() => {});
    }
  }

  let noteResult = { recorded: false };
  if (supabase && tenantId && resolvedContactId) {
    noteResult = await recordAiCrmInternalNote({
      supabase,
      tenantId,
      contactId: resolvedContactId,
      conversationId,
      category: 'post_delivery_complaint',
      headerTag: '🚨 [OCORRÊNCIA PÓS-ENTREGA — ANOTAÇÃO CRM]',
      title: `Ocorrência Pós-Entrega no Pedido ${detection.orderRef}: ${detection.summary}`,
      difficulty: `Cliente relatou problema pós-entrega (${detection.summary}) referente ao Pedido ${detection.orderRef}${order?.items_summary ? ` (${order.items_summary})` : ''}${order?.courier_name ? ` | Entregador: ${order.courier_name}` : ''}.`,
      actionTaken: 'Luna IA acolheu o cliente com empatia, bloqueou ofertas de cardápio e sinalizou alerta prioritário na conversa.',
      escalationReason: 'Verificar imediatamente reposição, envio do item faltante ou estorno junto ao cliente.',
      orderNumber: order?.order_number || order?.senha_number || '',
      clientLastMessage: inboundText,
      createdByName: '🚨 Luna IA (Alerta Pós-Entrega)'
    });
  }

  return {
    escalated: true,
    detection,
    noteRecorded: Boolean(noteResult?.recorded || noteResult?.deduplicated)
  };
}
