/**
 * Automated Two-Way Motoboy ↔ Luna IA ↔ Customer Bridge & Courier Operational Mode
 * (`courier-customer-bridge.js`)
 *
 * Implements:
 * 1. Internal Store Chat vs Delivery Obstacle Classifier:
 *    - Internal store messages (`caixa`, `acerto`, `pix`, `tô na loja`, `liga pra <operador>`)
 *      NEVER message a customer; Luna acknowledges to the courier and logs
 *      `🛵 [RECADO DO ENTREGADOR P/ LOJA — ANOTAÇÃO CRM]`.
 * 2. Active Bag Resolution & "Dobradinha" (2+ Simultaneous Orders) Disambiguator:
 *    - 1 active order in courier's bag (`SAIU_PARA_ENTREGA` in last 90m): auto-selects (unless another store order is named).
 *    - 2+ active orders: entity-matches order `#`, customer name, street, or house number; if ambiguous,
 *      asks the courier with a numbered list (`1️⃣ #14446 Adriano — Rua X` / `2️⃣ #14447 Bruna — Av. Y`)
 *      and binds automatically when he replies `"1"` or `"Adriano"`.
 * 3. Leg A (`Motoboy -> Luna -> Customer` + tool `Acionar_cliente_entrega_motoboy`):
 *    - Messages customer politely (`isBot: true`, keeping customer `ai_paused: false`),
 *      persists `active_delivery_bridge` (`expires_at: +30min`) in memory + `contacts.customer_profile`,
 *      replies to motoboy confirming customer address + `Ponto de referencia`, and records
 *      `🛵 [PONTE MOTOBOY ↔ CLIENTE — ANOTAÇÃO CRM]` notes on BOTH conversations.
 * 4. Leg B (`Customer -> Automatic Instant Relay -> Motoboy`):
 *    - Relays Text, Audio Transcript, or GPS Pin (`locationMessage` / `liveLocationMessage`)
 *      immediately to `courier_jid` (sending summary + Google Maps URL + native Baileys `{ location }` pin!),
 *      logs CRM notes on both chats, marks bridge `RELAYED` (15m follow-up window), and reassures the customer.
 */

import crypto from 'crypto';
import { extractLocationCoordsFromRawPayload } from '../event-processor/helpers.js';
import {
  extractCourierShortName,
  normalizeCourierNameText,
  collapseTwinConsonants,
  matchCourierFromRoster
} from './courier-roster-service.js';
import {
  getTenantActiveOrdersInMemory,
  upsertTenantActiveOrderInMemory,
  getSaoPauloDateKey,
  formatSaoPauloTimeHHMM
} from './pdv-kds-lifecycle.js';
import { recordAiCrmInternalNote } from './crm-internal-note-helper.js';
import { BoundedMap } from '../utils/boundedCache.js';

export const BRIDGE_EXPIRY_MS = 30 * 60 * 1000; // 30 minutes
export const BRIDGE_FOLLOWUP_WINDOW_MS = 15 * 60 * 1000; // 15 minutes after RELAYED
export const DISAMBIGUATION_EXPIRY_MS = 15 * 60 * 1000; // 15 minutes
export const ACTIVE_DELIVERY_BAG_MAX_AGE_MS = 90 * 60 * 1000; // 90 minutes

const activeBridgesByCustomerKey = new BoundedMap(1000);
const activeBridgesByCourierKey = new BoundedMap(1000);
const pendingDisambiguationByCourierKey = new BoundedMap(500);

export function resetCourierCustomerBridgeCacheForTests() {
  activeBridgesByCustomerKey.clear();
  activeBridgesByCourierKey.clear();
  pendingDisambiguationByCourierKey.clear();
}

export const ACIONAR_CLIENTE_ENTREGA_TOOL_DECLARATION = {
  name: 'Acionar_cliente_entrega_motoboy',
  description:
    'Exclusivo do Modo Logística / Apoio ao Entregador: aciona imediatamente o cliente no WhatsApp quando o entregador/motoboy relata dificuldade na entrega (interfone/campainha não atende, portão fechado, falta número/bloco/apto, precisa de localização GPS) e abre a ponte automática de retorno para o motoboy.',
  parameters: {
    type: 'OBJECT',
    properties: {
      numero_pedido: {
        type: 'STRING',
        description: 'Número do pedido em rota (ex: "14453"). Opcional se o entregador tiver apenas 1 entrega ativa.'
      },
      nome_cliente: {
        type: 'STRING',
        description: 'Nome do cliente citado pelo entregador (opcional, usado para desambiguar dobradinha).'
      },
      motivo_dificuldade: {
        type: 'STRING',
        description: 'Resumo objetivo da dificuldade relatada pelo motoboy (ex: "interfone não atende", "precisa confirmar número/localização").'
      }
    },
    required: ['motivo_dificuldade']
  }
};

function extractFirstName(fullName = '', fallback = 'Cliente') {
  const clean = String(fullName || '').replace(/\*+/g, '').trim();
  if (!clean || /^\d+$/.test(clean.replace(/\D/g, '')) && !/[A-Za-zÀ-ÿ]/.test(clean)) {
    return fallback;
  }
  const first = clean.split(/\s+/)[0] || clean;
  return first.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') || first || fallback;
}

function cleanAudioTranscriptWrapper(text = '') {
  const raw = String(text || '').trim();
  const match = raw.match(/\[Áudio(?:\s+transcrito[^\]]*)?\]\s*:\s*"?([\s\S]+?)"?\s*$/i);
  if (match?.[1]) return match[1].trim();
  return raw;
}

export function extractCoordsFromAnyTurnInput({ rawPayload = null, mediaItems = [], textMessage = '' } = {}) {
  if (rawPayload) {
    const direct = extractLocationCoordsFromRawPayload(rawPayload);
    if (direct) return direct;
  }
  if (Array.isArray(mediaItems)) {
    for (const it of mediaItems) {
      if (it?.rawPayload) {
        const fromItem = extractLocationCoordsFromRawPayload(it.rawPayload);
        if (fromItem) return fromItem;
      }
    }
  }
  const txt = String(textMessage || '');
  if (txt) {
    const pairMatch =
      txt.match(/Localiza[çc][ãa]o[^\r\n]*?\(\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*\)/i) ||
      txt.match(/(?:maps\?q=|maps\/place\/|@|ll=)(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/i);
    if (pairMatch) {
      const lat = Number(pairMatch[1]);
      const lng = Number(pairMatch[2]);
      if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        return {
          latitude: Number(lat.toFixed(6)),
          longitude: Number(lng.toFixed(6)),
          name: null,
          address: null,
          caption: null,
          url: null,
          isLive: false,
          mapsUrl: `https://www.google.com/maps?q=${Number(lat.toFixed(6))},${Number(lng.toFixed(6))}`
        };
      }
    }
  }
  return null;
}

const DELIVERY_OBSTACLE_REGEX =
  /\b(?:interfone|campainha|port[ãa]o|portaria|endere[çc]o|n[úu]mero|n[ãa]o\s+atende|ningu[ée]m\s+atende|n[ãa]o\s+responde|n[ãa]o\s+aparece|n[ãa]o\s+sai|chamando|chamei|buzinando|buzinei|localiza[çc][ãa]o|gps|refer[êe]ncia|bloco|apto|apartamento|condom[íi]nio|cliente|aqui\s+na\s+frente|frente\s+da\s+casa|n[ãa]o\s+consigo\s+falar|n[ãa]o\s+acho|n[ãa]o\s+encontro|telefone\s+n[ãa]o|whatsapp\s+d[eo]l[ea]|manda\s+mensagem\s+pr[ao]|avisa\s+[oa]\s+cliente|chama\s+[oa]\s+cliente)\b/i;

const INTERNAL_STORE_CHAT_REGEX =
  /\b(?:aqui\s+no\s+caixa|aguardando\s+(?:aqui\s+)?no\s+caixa|no\s+caixa|acerto|acertar|fechamento|minhas?\s+taxas?|meu\s+pix|faz\s+o\s+pix|t[oô]\s+na\s+loja|to\s+na\s+loja|estou\s+na\s+loja|cheguei\s+na\s+loja|aqui\s+na\s+loja|indo\s+pra\s+loja|voltando\s+pra\s+loja|liga\s+pr[ao]\s+[a-zà-ÿ]{3,}|fala\s+com\s+[ao]\s+[a-zà-ÿ]{3,}|chama\s+[ao]\s+[a-zà-ÿ]{3,}|avisa\s+[ao]\s+caixa|comanda|vale|gasolina|janta)\b/i;

const BAG_QUERY_REGEX =
  /\b(?:quais\s+(?:entregas|pedidos)|quantas\s+entregas|minhas\s+entregas|meus\s+pedidos|qual\s+(?:o\s+)?endere[çc]o|tem\s+refer[êe]ncia|ponto\s+de\s+refer[êe]ncia)\b/i;

const GENERIC_STREET_STOPWORDS = new Set([
  'rua', 'r', 'avenida', 'av', 'travessa', 'tv', 'alameda', 'al', 'estrada', 'est',
  'praca', 'pca', 'rodovia', 'rod', 'jardim', 'jd', 'parque', 'pq', 'vila', 'vl',
  'de', 'da', 'do', 'das', 'dos', 'sao', 'santa', 'santo', 'sp', 'rj', 'mg', 'casa', 'ap', 'apto', 'bloco'
]);

export function scoreDeliveryCandidateForCourierMessage(text = '', candidate = {}) {
  const raw = String(text || '');
  const normMsg = normalizeCourierNameText(raw);
  if (!normMsg) return 0;
  const msgWords = new Set(normMsg.split(' ').filter(Boolean));
  const msgCollapsedWords = new Set([...msgWords].map((w) => collapseTwinConsonants(w)));

  let score = 0;

  // 1. Order number exact match (`#14446` or `14446` or `pedido 15`)
  const orderNum = String(candidate.order_number || candidate.active_order?.order_number || '').trim();
  if (orderNum) {
    const escaped = orderNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:#|pedido\\s*(?:n[°ºo]?\\s*)?|^|\\s)${escaped}(?:\\b|\\s|$)`, 'i').test(raw)) {
      score += 120;
    }
  }

  // 2. Customer name tokens match (`Adriano`, `Bruna`, `Maria`)
  const custName = String(candidate.customer_name || '').trim();
  if (custName) {
    const custTokens = normalizeCourierNameText(custName)
      .split(' ')
      .filter((t) => t.length >= 3 && !GENERIC_STREET_STOPWORDS.has(t));
    for (let i = 0; i < custTokens.length; i++) {
      const tok = custTokens[i];
      const col = collapseTwinConsonants(tok);
      if (msgWords.has(tok) || msgCollapsedWords.has(col)) {
        score += i === 0 ? 60 : 35;
      }
    }
  }

  // 3. Address street & house number match (`Rua X, 120`, `Magnólias`, `193`)
  const addr = String(candidate.address_summary || candidate.active_order?.address_summary || '').trim();
  if (addr) {
    const addrNorm = normalizeCourierNameText(addr);
    const addrTokens = addrNorm.split(' ').filter(Boolean);
    for (const tok of addrTokens) {
      if (/^\d{1,5}$/.test(tok)) {
        if (tok !== orderNum && msgWords.has(tok)) {
          score += 40;
        }
      } else if (tok.length >= 4 && !GENERIC_STREET_STOPWORDS.has(tok)) {
        if (msgWords.has(tok) || msgCollapsedWords.has(collapseTwinConsonants(tok))) {
          score += 30;
        }
      }
    }
  }

  return score;
}

function resolvePendingDisambiguationSelection(text = '', pendingChoice = null, nowMs = Date.now()) {
  if (!pendingChoice || !Array.isArray(pendingChoice.options) || pendingChoice.options.length === 0) {
    return null;
  }
  const expMs = pendingChoice.expires_at ? new Date(pendingChoice.expires_at).getTime() : 0;
  if (expMs && nowMs > expMs) return null;

  const trimmed = String(text || '').trim();
  if (!trimmed) return null;

  // 1. Direct index choice: "1", "2", "opção 1", "o primeiro", "1️⃣"
  const numChoiceMatch =
    trimmed.match(/^\s*(?:op[çc][ãa]o\s*|o\s*|a\s*|n[úu]mero\s*)?([1-9])(?:[º°ª.)\s-]|️⃣)*$/i) ||
    (/\bprimeir[oa]\b/i.test(trimmed) ? [null, '1'] : null) ||
    (/\bsegund[oa]\b/i.test(trimmed) ? [null, '2'] : null) ||
    (/\bterceir[oa]\b/i.test(trimmed) ? [null, '3'] : null);

  if (numChoiceMatch?.[1]) {
    const idx = Number(numChoiceMatch[1]);
    const found = pendingChoice.options.find((o) => o.index === idx);
    if (found) return found;
  }

  // 2. Entity match against the pending options ("Adriano", "#14446", "Rua X")
  const scored = pendingChoice.options
    .map((opt) => ({ opt, score: scoreDeliveryCandidateForCourierMessage(trimmed, opt) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 1 || (scored.length > 1 && scored[0].score > scored[1].score)) {
    return scored[0].opt;
  }

  return null;
}

/**
 * Classifies an inbound message from an active shift courier:
 * - `DISAMBIGUATION_SELECTION`: replies `"1"`, `"2"`, or `"Adriano"` to a pending dobradinha prompt
 * - `INTERNAL_STORE_CHAT`: talking to cashier/operator (`caixa`, `acerto`, `tô na loja`, `liga pra Edilza`)
 * - `DELIVERY_OBSTACLE`: customer unreachable / address / gate / intercom / GPS needed
 * - `BAG_STATUS_QUERY`: asking about active deliveries / reference
 * - `GENERAL_COURIER_CHAT`: other operational chat
 */
export function classifyCourierInboundIntent(text = '', pendingChoice = null, nowMs = Date.now()) {
  const clean = cleanAudioTranscriptWrapper(text);
  if (!clean) return { intent: 'EMPTY', cleanText: '' };

  const selectedOption = resolvePendingDisambiguationSelection(clean, pendingChoice, nowMs);
  if (selectedOption) {
    return {
      intent: 'DISAMBIGUATION_SELECTION',
      cleanText: clean,
      selectedOption,
      reason: pendingChoice.original_reason || clean
    };
  }

  const hasObstacleSignal = DELIVERY_OBSTACLE_REGEX.test(clean);
  const hasInternalStoreSignal = INTERNAL_STORE_CHAT_REGEX.test(clean);

  // Internal store filter: if courier talks about cashier/store/operator and NOT a customer delivery obstacle
  if (hasInternalStoreSignal && !/\b(?:interfone|campainha|port[ãa]o|portaria|n[ãa]o\s+atende|ningu[ée]m\s+atende|bloco|apto|apartamento|localiza[çc][ãa]o\s+d[oa]\s+cliente|chama\s+[oa]\s+cliente)\b/i.test(clean)) {
    return {
      intent: 'INTERNAL_STORE_CHAT',
      cleanText: clean
    };
  }

  if (BAG_QUERY_REGEX.test(clean) && !/\b(?:n[ãa]o\s+atende|interfone|campainha|port[ãa]o|chama\s+[oa]\s+cliente|manda\s+mensagem)\b/i.test(clean)) {
    return {
      intent: 'BAG_STATUS_QUERY',
      cleanText: clean
    };
  }

  if (hasObstacleSignal) {
    return {
      intent: 'DELIVERY_OBSTACLE',
      cleanText: clean
    };
  }

  return {
    intent: 'GENERAL_COURIER_CHAT',
    cleanText: clean
  };
}

async function markOutboundMessageCache(instanceId, msgResult, mode = 'bot', botName = 'Luna IA') {
  if (!instanceId || !msgResult?.key?.id) return;
  try {
    const mod = await import('../event-processor/index.js');
    const EP = mod?.EventProcessor || mod?.default?.constructor;
    const cacheKey = `${instanceId}_${msgResult.key.id}`;
    if (mode === 'bot' && EP?.botMessagesCache) {
      EP.botMessagesCache.set(cacheKey, { bot_name: botName });
      setTimeout(() => EP.botMessagesCache?.delete(cacheKey), 300000).unref?.();
    } else if (EP?.automationMessagesCache) {
      EP.automationMessagesCache.set(cacheKey, true);
      setTimeout(() => EP.automationMessagesCache?.delete(cacheKey), 300000).unref?.();
    }
  } catch (_) {}
}

async function sendBridgeWhatsAppMessage({
  sock = null,
  sessionManager = null,
  tenantId,
  instanceId,
  targetJid,
  payload,
  mode = 'bot',
  botName = 'Luna IA'
} = {}) {
  if (!targetJid || !payload) return { sent: false, reason: 'missing_target_or_payload' };

  const sendOptions =
    mode === 'bot'
      ? { isBot: true, botName }
      : { isAutomation: true };

  let activeSock = sock;
  if (!activeSock && sessionManager && typeof sessionManager.getSocketOrWake === 'function') {
    try {
      activeSock = await sessionManager.getSocketOrWake(tenantId, instanceId, false);
    } catch (_) {}
  }
  if (!activeSock && instanceId) {
    try {
      const { default: sManager } = await import('../session-manager/index.js');
      if (sManager && typeof sManager.getSocketOrWake === 'function') {
        activeSock = await sManager.getSocketOrWake(tenantId, instanceId, false);
      }
    } catch (_) {}
  }

  if (activeSock && typeof activeSock.sendMessage === 'function') {
    const msgResult = await activeSock.sendMessage(targetJid, payload, sendOptions);
    await markOutboundMessageCache(instanceId, msgResult, mode, botName);
    return { sent: true, msgResult };
  }

  return { sent: false, reason: 'socket_unavailable' };
}

/**
 * Loads all active `SAIU_PARA_ENTREGA` deliveries in the last 90 minutes for the tenant,
 * partitioned into `{ courierDeliveries, storeDeliveries }`.
 */
export async function getActiveDeliveriesForCourier({
  supabase,
  tenantId,
  courierContact,
  now = new Date()
} = {}) {
  if (!tenantId) return { courierDeliveries: [], storeDeliveries: [] };
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const todayKey = getSaoPauloDateKey(nowMs);

  const byContactId = new Map();

  // 1. Seed from in-memory lifecycle index
  const memEntries = getTenantActiveOrdersInMemory(tenantId, {
    stage: 'SAIU_PARA_ENTREGA',
    maxAgeMs: ACTIVE_DELIVERY_BAG_MAX_AGE_MS,
    nowMs
  });
  for (const e of memEntries) {
    if (e?.contact_id && e.active_order) {
      byContactId.set(e.contact_id, {
        customer_contact_id: e.contact_id,
        customer_conv_id: e.conversation_id || null,
        customer_name: e.customer_name || 'Cliente',
        customer_phone: e.phone || null,
        customer_jid: e.jid || (e.phone ? `${e.phone}@s.whatsapp.net` : null),
        order_number: e.active_order.order_number || null,
        address_summary: e.active_order.address_summary || null,
        complement: e.active_order.complement || null,
        reference: e.active_order.reference || null,
        dispatched_at: e.active_order.dispatched_at || null,
        eta_minutes: e.active_order.eta_minutes ?? null,
        courier_name: e.active_order.courier_name || null,
        courier_contact_id: e.active_order.courier_contact_id || null,
        active_order: e.active_order
      });
    }
  }

  // 2. Hydrate from Supabase `contacts` (restart-safe)
  if (supabase && typeof supabase.from === 'function') {
    try {
      let query = supabase
        .from('contacts')
        .select('id, name, custom_name, phone, whatsapp_jid, address_street, address_number, address_neighborhood, ap, reference, customer_profile')
        .eq('tenant_id', tenantId);
      if (typeof query.not === 'function') {
        query = query.not('customer_profile', 'is', null);
      }
      const { data: rows } = await query.limit(500);
      if (Array.isArray(rows)) {
        for (const c of rows) {
          const ao = c?.customer_profile?.active_order;
          if (!ao || ao.stage !== 'SAIU_PARA_ENTREGA') continue;
          if (ao.date_key && ao.date_key !== todayKey) continue;
          const anchorIso = ao.dispatched_at || ao.updated_at;
          if (anchorIso) {
            const ageMs = nowMs - new Date(anchorIso).getTime();
            if (Number.isFinite(ageMs) && ageMs > ACTIVE_DELIVERY_BAG_MAX_AGE_MS) continue;
          }
          const existing = byContactId.get(c.id);
          const fallbackAddr = [
            [c.address_street, c.address_number].filter(Boolean).join(', '),
            c.address_neighborhood
          ]
            .filter(Boolean)
            .join(' - ');

          byContactId.set(c.id, {
            customer_contact_id: c.id,
            customer_conv_id: existing?.customer_conv_id || null,
            customer_name: c.custom_name || c.name || existing?.customer_name || 'Cliente',
            customer_phone: c.phone || existing?.customer_phone || null,
            customer_jid:
              c.whatsapp_jid ||
              existing?.customer_jid ||
              (c.phone ? `${c.phone}@s.whatsapp.net` : null),
            order_number: ao.order_number || existing?.order_number || null,
            address_summary: ao.address_summary || existing?.address_summary || fallbackAddr || null,
            complement: ao.complement || c.ap || existing?.complement || null,
            reference: ao.reference || c.reference || existing?.reference || null,
            dispatched_at: ao.dispatched_at || existing?.dispatched_at || null,
            eta_minutes: ao.eta_minutes ?? existing?.eta_minutes ?? null,
            courier_name: ao.courier_name || existing?.courier_name || null,
            courier_contact_id: ao.courier_contact_id || existing?.courier_contact_id || null,
            active_order: ao
          });
        }
      }
    } catch (err) {
      console.warn('[CourierCustomerBridge] Aviso ao consultar entregas ativas no banco:', err?.message || err);
    }
  }

  const storeDeliveries = [...byContactId.values()].sort((a, b) =>
    String(a.dispatched_at || '').localeCompare(String(b.dispatched_at || ''))
  );

  const courierDeliveries = storeDeliveries.filter((d) => {
    if (!courierContact?.id) return false;
    if (d.courier_contact_id && d.courier_contact_id === courierContact.id) return true;
    if (d.courier_name) {
      const m = matchCourierFromRoster(d.courier_name, [courierContact], { todayDateKey: todayKey });
      if (m?.courier?.id === courierContact.id) return true;
    }
    return false;
  });

  return { courierDeliveries, storeDeliveries };
}

function formatObstacleForCustomerPrompt(rawReason = '') {
  const txt = String(rawReason || '').trim();
  if (/interfone|campainha/i.test(txt)) {
    return 'está chamando no interfone/campainha e não está conseguindo contato';
  }
  if (/port[ãa]o|portaria/i.test(txt)) {
    return 'está aguardando no portão/portaria e não está conseguindo contato';
  }
  if (/localiza[çc][ãa]o|gps|n[ãa]o\s+acho|n[ãa]o\s+encontro/i.test(txt)) {
    return 'está com dificuldade para localizar o ponto exato do seu endereço';
  }
  if (/n[úu]mero|bloco|apto|apartamento/i.test(txt)) {
    return 'precisa confirmar o número/complemento exato do seu imóvel para concluir a entrega';
  }
  return 'está no local tentando concluir a entrega e precisa falar com você rapidinho';
}

async function resolveConversationIdForContact(supabase, tenantId, instanceId, contactId) {
  if (!supabase || typeof supabase.from !== 'function' || !tenantId || !contactId) return null;
  try {
    let q = supabase
      .from('conversations')
      .select('id, instance_id')
      .eq('tenant_id', tenantId)
      .eq('contact_id', contactId)
      .order('last_message_at', { ascending: false })
      .limit(2);
    const { data } = await q;
    if (Array.isArray(data) && data.length > 0) {
      const sameInst = instanceId ? data.find((r) => r.instance_id === instanceId) : null;
      return (sameInst || data[0])?.id || null;
    }
  } catch (_) {}
  return null;
}

async function persistBridgeOnContact({
  supabase,
  realtime = null,
  tenantId,
  contactId,
  conversationId = null,
  bridgePayload,
  clearPendingChoice = false
} = {}) {
  if (!supabase || typeof supabase.from !== 'function' || !contactId) return null;
  try {
    const { data: cRow } = await supabase
      .from('contacts')
      .select('id, customer_profile')
      .eq('id', contactId)
      .maybeSingle();
    const baseProfile =
      cRow?.customer_profile && typeof cRow.customer_profile === 'object'
        ? { ...cRow.customer_profile }
        : {};
    if (clearPendingChoice && baseProfile.courier_profile) {
      baseProfile.courier_profile = {
        ...baseProfile.courier_profile,
        pending_bridge_choice: null
      };
    }
    const nextProfile = {
      ...baseProfile,
      active_delivery_bridge: bridgePayload
    };
    await supabase
      .from('contacts')
      .update({ customer_profile: nextProfile })
      .eq('id', contactId);

    if (realtime && typeof realtime.publishInboxEvent === 'function' && tenantId) {
      realtime.publishInboxEvent(tenantId, 'contact.updated', {
        id: contactId,
        contact_id: contactId,
        conversation_id: conversationId,
        customer_profile: nextProfile
      }).catch(() => {});
    }
    return nextProfile;
  } catch (err) {
    console.warn('[CourierCustomerBridge] Aviso ao persistir active_delivery_bridge:', err?.message || err);
    return null;
  }
}

/**
 * Leg A (`Motoboy -> Luna -> Customer`):
 * Contacts the customer on WhatsApp (`isBot: true`, keeping `ai_paused: false`),
 * persists `active_delivery_bridge` on BOTH contacts, logs CRM internal notes on BOTH conversations,
 * and returns the confirmation text for the motoboy.
 */
export async function executeCourierToCustomerBridgeLegA({
  supabase,
  realtime = null,
  sock = null,
  sessionManager = null,
  tenantId,
  instanceId = null,
  courierContact,
  courierConvId = null,
  courierJid = null,
  targetDelivery,
  reason = '',
  botName = 'Luna IA',
  now = new Date()
} = {}) {
  if (!tenantId || !targetDelivery?.customer_contact_id) {
    return {
      ok: false,
      reason: 'missing_target_delivery',
      courierReplyText: 'Não consegui localizar os dados de contato do cliente desta entrega no momento. Já deixei um alerta prioritário para o caixa te apoiar agora mesmo! 🛵'
    };
  }

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + BRIDGE_EXPIRY_MS).toISOString();
  const bridgeId = `bridge_${crypto.randomUUID()}`;

  const customerContactId = targetDelivery.customer_contact_id;
  const customerConvId =
    targetDelivery.customer_conv_id ||
    (await resolveConversationIdForContact(supabase, tenantId, instanceId, customerContactId));
  const customerJid =
    targetDelivery.customer_jid ||
    (targetDelivery.customer_phone ? `${String(targetDelivery.customer_phone).replace(/\D/g, '')}@s.whatsapp.net` : null);

  const courierContactId = courierContact?.id || null;
  const resolvedCourierConvId =
    courierConvId ||
    (courierContactId ? await resolveConversationIdForContact(supabase, tenantId, instanceId, courierContactId) : null);
  const resolvedCourierJid =
    courierJid ||
    courierContact?.whatsapp_jid ||
    (courierContact?.phone ? `${String(courierContact.phone).replace(/\D/g, '')}@s.whatsapp.net` : null);

  const courierFullName =
    targetDelivery.courier_name ||
    courierContact?.custom_name ||
    courierContact?.name ||
    'Entregador';
  const courierShort = extractCourierShortName(courierFullName) || 'nosso entregador';
  const courierGreetName = extractCourierShortName(courierContact?.custom_name || courierContact?.name || courierFullName) || courierShort;

  const customerFullName = targetDelivery.customer_name || 'Cliente';
  const customerFirstName = extractFirstName(customerFullName, 'Cliente');
  const orderNumber = targetDelivery.order_number || targetDelivery.active_order?.order_number || 'S/N';

  const addrParts = [
    targetDelivery.address_summary,
    targetDelivery.complement ? `(${targetDelivery.complement})` : null
  ].filter(Boolean);
  const addressDisplay = addrParts.join(' ') || 'endereço cadastrado';
  const referenceDisplay = targetDelivery.reference || 'Sem ponto de referência cadastrado';
  const obstaclePhrase = formatObstacleForCustomerPrompt(reason);

  const customerMessageText =
    `🚨 Olá, *${customerFirstName}*! Tudo bem?\n\n` +
    `Nosso entregador *${courierShort}* acabou de chegar aí no endereço (*${addressDisplay}*) com o seu *Pedido #${orderNumber}*, mas ${obstaclePhrase}.\n\n` +
    `Você pode atendê-lo ou me responder por aqui agora (pode mandar texto, áudio ou a sua localização 📍) que eu repasso para ele no mesmo segundo? 🛵`;

  // Send polite urgent message to customer (`isBot: true`, keeping customer `ai_paused: false`)
  const sendRes = await sendBridgeWhatsAppMessage({
    sock,
    sessionManager,
    tenantId,
    instanceId,
    targetJid: customerJid,
    payload: { text: customerMessageText },
    mode: 'bot',
    botName
  });

  // Ensure customer conversation keeps `ai_paused: false` so Leg B receives their reply immediately
  if (customerConvId && supabase && typeof supabase.from === 'function') {
    try {
      await supabase
        .from('conversations')
        .update({ ai_paused: false })
        .eq('id', customerConvId);
    } catch (_) {}
  }

  const sharedBaseBridge = {
    bridge_id: bridgeId,
    status: 'AWAITING_CUSTOMER',
    order_number: String(orderNumber),
    courier_name: courierFullName,
    courier_contact_id: courierContactId,
    courier_conv_id: resolvedCourierConvId,
    courier_jid: resolvedCourierJid,
    customer_name: customerFullName,
    customer_contact_id: customerContactId,
    customer_conv_id: customerConvId,
    customer_jid: customerJid,
    reason: String(reason || '').trim() || 'Dificuldade de contato na entrega',
    created_at: createdAt,
    expires_at: expiresAt,
    relayed_at: null
  };

  const customerBridgeObj = { ...sharedBaseBridge, role: 'customer' };
  const courierBridgeObj = { ...sharedBaseBridge, role: 'courier' };

  activeBridgesByCustomerKey.set(`${tenantId}:${customerContactId}`, customerBridgeObj);
  if (courierContactId) {
    activeBridgesByCourierKey.set(`${tenantId}:${courierContactId}`, courierBridgeObj);
    pendingDisambiguationByCourierKey.delete(`${tenantId}:${courierContactId}`);
  }

  await Promise.all([
    persistBridgeOnContact({
      supabase,
      realtime,
      tenantId,
      contactId: customerContactId,
      conversationId: customerConvId,
      bridgePayload: customerBridgeObj
    }),
    courierContactId
      ? persistBridgeOnContact({
          supabase,
          realtime,
          tenantId,
          contactId: courierContactId,
          conversationId: resolvedCourierConvId,
          bridgePayload: courierBridgeObj,
          clearPendingChoice: true
        })
      : Promise.resolve()
  ]);

  // Record internal CRM notes on BOTH conversations (`🛵 [PONTE MOTOBOY ↔ CLIENTE — ANOTAÇÃO CRM]`)
  const noteTextReason = String(reason || '').trim();
  await Promise.all([
    recordAiCrmInternalNote({
      supabase,
      tenantId,
      contactId: customerContactId,
      conversationId: customerConvId,
      category: 'delivery_bridge_leg_a_customer',
      headerTag: '🛵 [PONTE MOTOBOY ↔ CLIENTE — ANOTAÇÃO CRM]',
      title: `Ponte Motoboy ↔ Cliente Ativada — Pedido #${orderNumber}`,
      difficulty: `Entregador ${courierFullName} relatou dificuldade no local: "${noteTextReason}". Endereço: ${addressDisplay} | Ref: ${referenceDisplay}.`,
      actionTaken: `Luna IA enviou alerta imediato no WhatsApp do cliente ${customerFullName} e aguarda retorno (texto, áudio ou GPS) para repasse automático ao motoboy.`,
      orderNumber: String(orderNumber),
      createdByName: '🛵 Luna IA (Ponte Logística)'
    }),
    courierContactId
      ? recordAiCrmInternalNote({
          supabase,
          tenantId,
          contactId: courierContactId,
          conversationId: resolvedCourierConvId,
          category: 'delivery_bridge_leg_a_courier',
          headerTag: '🛵 [PONTE MOTOBOY ↔ CLIENTE — ANOTAÇÃO CRM]',
          title: `Cliente Acionado para Entrega — Pedido #${orderNumber} (${customerFullName})`,
          difficulty: `Motoboy ${courierFullName} solicitou apoio na entrega do Pedido #${orderNumber}: "${noteTextReason}".`,
          actionTaken: `Cliente ${customerFullName} (${addressDisplay} | Ref: ${referenceDisplay}) notificado via WhatsApp. Ponte ativa por 30 min.`,
          orderNumber: String(orderNumber),
          clientLastMessage: noteTextReason,
          createdByName: '🛵 Luna IA (Ponte Logística)'
        })
      : Promise.resolve()
  ]);

  const courierReplyText =
    `${courierGreetName}, acabei de mandar mensagem agora mesmo no WhatsApp de *${customerFullName}* (*Pedido #${orderNumber}*):\n\n` +
    `📍 *Endereço:* ${addressDisplay}\n` +
    `🧭 *Ponto de referência:* ${referenceDisplay}\n\n` +
    `Assim que responderem com texto, áudio ou localização GPS, eu te encaminho aqui no mesmo segundo! 🛵`;

  return {
    ok: true,
    bridgeId,
    customerSent: sendRes.sent,
    customerMessageText,
    courierReplyText,
    bridge: customerBridgeObj
  };
}

/**
 * Deterministic operational handler for inbound messages from an active shift courier.
 * Handles:
 * - Disambiguation replies (`"1"`, `"2"`, `"Adriano"`)
 * - Internal Store Chat (`caixa`, `acerto`, `pix`, `tô na loja`, `liga pra Edilza`) -> logs CRM note, never messages customer
 * - Delivery Obstacle -> 1 order auto-bridge OR 2+ orders entity-match / numbered disambiguation prompt
 * - Bag Status Query -> lists active orders with addresses & references
 */
export async function handleCourierInboundOperationalTurn({
  supabase,
  realtime = null,
  sock = null,
  sessionManager = null,
  tenantId,
  instanceId = null,
  courierContact,
  courierConvId = null,
  courierJid = null,
  textMessage = '',
  botName = 'Luna IA',
  now = new Date()
} = {}) {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const courierId = courierContact?.id || null;
  const courierKey = `${tenantId}:${courierId}`;

  const memPending = courierId ? pendingDisambiguationByCourierKey.get(courierKey) : null;
  const dbPending = courierContact?.customer_profile?.courier_profile?.pending_bridge_choice || null;
  const pendingChoice = memPending || dbPending;

  const classified = classifyCourierInboundIntent(textMessage, pendingChoice, nowMs);
  const courierGreetName =
    extractCourierShortName(courierContact?.custom_name || courierContact?.name || '') || 'Parceiro';

  // 1. Disambiguation selection ("1" or "Adriano")
  if (classified.intent === 'DISAMBIGUATION_SELECTION' && classified.selectedOption) {
    const legA = await executeCourierToCustomerBridgeLegA({
      supabase,
      realtime,
      sock,
      sessionManager,
      tenantId,
      instanceId,
      courierContact,
      courierConvId,
      courierJid,
      targetDelivery: classified.selectedOption,
      reason: classified.reason,
      botName,
      now
    });
    return {
      handled: true,
      intent: 'DISAMBIGUATION_SELECTION',
      replyText: legA.courierReplyText,
      legA
    };
  }

  // 2. Internal Store Chat (`caixa`, `acerto`, `pix`, `tô na loja`, `liga pra <operador>`)
  if (classified.intent === 'INTERNAL_STORE_CHAT') {
    if (courierId) {
      await recordAiCrmInternalNote({
        supabase,
        tenantId,
        contactId: courierId,
        conversationId: courierConvId,
        category: 'courier_internal_store_message',
        headerTag: '🛵 [RECADO DO ENTREGADOR P/ LOJA — ANOTAÇÃO CRM]',
        title: `Recado Operacional do Entregador (${courierContact?.custom_name || courierContact?.name || 'Motoboy'}) para a Loja/Caixa`,
        difficulty: `Entregador enviou mensagem interna para a equipe da loja: "${classified.cleanText.slice(0, 260)}"`,
        actionTaken: 'Luna IA acolheu o entregador sem acionar nenhum cliente externo e registrou este alerta prioritário para o caixa.',
        escalationReason: 'Verificar recado do entregador no caixa/expedição.',
        clientLastMessage: classified.cleanText,
        createdByName: '🛵 Luna IA (Apoio Logístico)'
      });
    }

    return {
      handled: true,
      intent: 'INTERNAL_STORE_CHAT',
      replyText: `Pode deixar, ${courierGreetName}! Já registrei e avisei o pessoal aqui da loja/caixa agora mesmo sobre o seu recado. 🛵👍`
    };
  }

  const { courierDeliveries, storeDeliveries } = await getActiveDeliveriesForCourier({
    supabase,
    tenantId,
    courierContact,
    now
  });

  // 3. Bag Status / Reference Query
  if (classified.intent === 'BAG_STATUS_QUERY') {
    if (courierDeliveries.length === 0) {
      return {
        handled: true,
        intent: 'BAG_STATUS_QUERY',
        replyText: `${courierGreetName}, no momento não consta nenhuma entrega ativa em rota vinculada ao seu nome nos últimos 90 minutos. Se precisar acionar algum pedido específico da expedição, me manda o *número do pedido* ou o *nome do cliente*! 🛵`
      };
    }
    const lines = courierDeliveries.map((d, idx) => {
      const addr = [d.address_summary, d.complement ? `(${d.complement})` : null].filter(Boolean).join(' ') || 'Endereço no cupom';
      const ref = d.reference ? ` | Ref: ${d.reference}` : '';
      return `${idx + 1}. *Pedido #${d.order_number || 'S/N'}* — *${d.customer_name}*\n   📍 ${addr}${ref}`;
    });
    return {
      handled: true,
      intent: 'BAG_STATUS_QUERY',
      replyText: `${courierGreetName}, você está com *${courierDeliveries.length} ${courierDeliveries.length === 1 ? 'entrega ativa' : 'entregas ativas'}* em rota agora:\n\n${lines.join('\n\n')}\n\nSe precisar que eu chame algum cliente no WhatsApp, é só me avisar! 🛵`
    };
  }

  // 4. Delivery Obstacle (`interfone`, `portão`, `não atende`, `endereço`, `localização`, etc.)
  if (classified.intent === 'DELIVERY_OBSTACLE') {
    const candidatePool = courierDeliveries.length > 0 ? courierDeliveries : storeDeliveries;

    if (candidatePool.length === 0) {
      if (courierId) {
        await recordAiCrmInternalNote({
          supabase,
          tenantId,
          contactId: courierId,
          conversationId: courierConvId,
          category: 'courier_obstacle_no_active_order',
          headerTag: '🛵 [RECADO DO ENTREGADOR P/ LOJA — ANOTAÇÃO CRM]',
          title: 'Entregador relatou dificuldade em entrega (sem pedido em rota identificado)',
          difficulty: `Motoboy relatou: "${classified.cleanText}". Nenhum pedido em SAIU_PARA_ENTREGA localizado automaticamente.`,
          escalationReason: 'Apoiar o entregador com o contato do cliente.',
          clientLastMessage: classified.cleanText,
          createdByName: '🛵 Luna IA (Apoio Logístico)'
        });
      }
      return {
        handled: true,
        intent: 'DELIVERY_OBSTACLE_NO_ORDER',
        replyText: `${courierGreetName}, ainda não apareceu aqui qual pedido saiu na sua rota agora. Me passa o *número do pedido* ou o *nome do cliente* (e já deixei o caixa avisado também para te apoiar)! 🛵`
      };
    }

    // Check if courier explicitly named a different order in `storeDeliveries` even when he has 1 order in `courierDeliveries`
    const scoredStore = storeDeliveries
      .map((d) => ({ d, score: scoreDeliveryCandidateForCourierMessage(classified.cleanText, d) }))
      .filter((s) => s.score >= 50)
      .sort((a, b) => b.score - a.score);

    if (courierDeliveries.length === 1 && candidatePool === courierDeliveries) {
      const onlyOrder = courierDeliveries[0];
      const namedDifferentStoreOrder =
        scoredStore.length > 0 &&
        scoredStore[0].d.customer_contact_id !== onlyOrder.customer_contact_id &&
        (scoredStore.length === 1 || scoredStore[0].score > scoredStore[1].score);

      const chosen = namedDifferentStoreOrder ? scoredStore[0].d : onlyOrder;
      const legA = await executeCourierToCustomerBridgeLegA({
        supabase,
        realtime,
        sock,
        sessionManager,
        tenantId,
        instanceId,
        courierContact,
        courierConvId,
        courierJid,
        targetDelivery: chosen,
        reason: classified.cleanText,
        botName,
        now
      });
      return {
        handled: true,
        intent: 'DELIVERY_OBSTACLE_SINGLE_AUTO',
        replyText: legA.courierReplyText,
        legA
      };
    }

    // 2+ active orders ("Dobradinha"): Entity-match first!
    const scoredBag = candidatePool
      .map((d) => ({ d, score: scoreDeliveryCandidateForCourierMessage(classified.cleanText, d) }))
      .sort((a, b) => b.score - a.score);

    if (scoredBag[0].score > 0 && (scoredBag.length === 1 || scoredBag[0].score > scoredBag[1].score)) {
      const legA = await executeCourierToCustomerBridgeLegA({
        supabase,
        realtime,
        sock,
        sessionManager,
        tenantId,
        instanceId,
        courierContact,
        courierConvId,
        courierJid,
        targetDelivery: scoredBag[0].d,
        reason: classified.cleanText,
        botName,
        now
      });
      return {
        handled: true,
        intent: 'DELIVERY_OBSTACLE_ENTITY_MATCHED',
        replyText: legA.courierReplyText,
        legA
      };
    }

    // Still ambiguous -> prompt courier with 1-tap numbered list!
    const numberEmojis = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'];
    const options = candidatePool.slice(0, 5).map((d, idx) => ({
      index: idx + 1,
      ...d
    }));
    const choicePayload = {
      options,
      original_reason: classified.cleanText,
      created_at: new Date(nowMs).toISOString(),
      expires_at: new Date(nowMs + DISAMBIGUATION_EXPIRY_MS).toISOString()
    };

    if (courierId) {
      pendingDisambiguationByCourierKey.set(courierKey, choicePayload);
      if (supabase && typeof supabase.from === 'function') {
        try {
          const baseProf =
            courierContact?.customer_profile && typeof courierContact.customer_profile === 'object'
              ? { ...courierContact.customer_profile }
              : {};
          const nextProf = {
            ...baseProf,
            courier_profile: {
              ...(baseProf.courier_profile || { is_courier: true }),
              pending_bridge_choice: choicePayload
            }
          };
          await supabase.from('contacts').update({ customer_profile: nextProf }).eq('id', courierId);
        } catch (_) {}
      }
    }

    const optionLines = options.map((opt, idx) => {
      const emoji = numberEmojis[idx] || `${opt.index}.`;
      const shortAddr = opt.address_summary ? ` — ${opt.address_summary.split(' - ')[0]}` : '';
      return `${emoji} *#${opt.order_number || 'S/N'} ${opt.customer_name}*${shortAddr}`;
    });

    const disambiguationReply =
      `${courierGreetName}, você está com *${options.length} entregas ativas* agora. Qual delas está com essa dificuldade?\n\n` +
      `${optionLines.join('\n')}\n\n` +
      `Me responde só com o *número (1, 2...)* ou o *nome do cliente* que eu já chamo ele no WhatsApp na hora! 🛵`;

    return {
      handled: true,
      intent: 'DELIVERY_OBSTACLE_DISAMBIGUATION_ASKED',
      replyText: disambiguationReply,
      pendingChoice: choicePayload
    };
  }

  return {
    handled: false,
    intent: classified.intent,
    courierDeliveries,
    storeDeliveries
  };
}

/**
 * Resolves and clears any active delivery bridge in RAM + DB on BOTH customer and courier
 * when an order transitions to `CONCLUIDO` or `CANCELADO`, preventing stale Leg B hijacking
 * of post-delivery complaints and clearing the courier's active bridge badge.
 */
export async function resolveDeliveryBridgeOnOrderClosed({
  supabase,
  realtime = null,
  tenantId,
  customerContactId,
  customerConvId = null,
  customerProfile = null,
  fallbackCourierContactId = null,
  orderNumber = null,
  timestamp = new Date()
} = {}) {
  if (!tenantId || !customerContactId) return { resolved: false };

  const tsDate = timestamp instanceof Date ? timestamp : new Date(timestamp);
  const isoTs = Number.isNaN(tsDate.getTime()) ? new Date().toISOString() : tsDate.toISOString();

  const custKey = `${tenantId}:${customerContactId}`;
  const memCustBridge = activeBridgesByCustomerKey.get(custKey) || null;
  const dbCustBridge = customerProfile?.active_delivery_bridge || null;
  const activeBridgeRef = memCustBridge || dbCustBridge || null;

  // Always evict customer bridge from RAM
  activeBridgesByCustomerKey.delete(custKey);

  const courierContactId =
    activeBridgeRef?.courier_contact_id ||
    fallbackCourierContactId ||
    null;
  const targetBridgeId = activeBridgeRef?.bridge_id || null;

  let resolvedCustomerBridge = null;
  if (
    activeBridgeRef &&
    (activeBridgeRef.status === 'AWAITING_CUSTOMER' || activeBridgeRef.status === 'RELAYED')
  ) {
    resolvedCustomerBridge = {
      ...activeBridgeRef,
      role: 'customer',
      status: 'RESOLVED',
      updated_at: isoTs
    };
  }

  if (courierContactId) {
    const courierKey = `${tenantId}:${courierContactId}`;
    const memCourierBridge = activeBridgesByCourierKey.get(courierKey) || null;
    const matchesCourierMem =
      memCourierBridge &&
      ((targetBridgeId && memCourierBridge.bridge_id === targetBridgeId) ||
        memCourierBridge.customer_contact_id === customerContactId ||
        (orderNumber && String(memCourierBridge.order_number || '') === String(orderNumber)));
    if (matchesCourierMem || !memCourierBridge?.customer_contact_id) {
      activeBridgesByCourierKey.delete(courierKey);
    }

    if (supabase && typeof supabase.from === 'function') {
      try {
        const { data: courierRow } = await supabase
          .from('contacts')
          .select('id, customer_profile')
          .eq('id', courierContactId)
          .maybeSingle();
        const cProf =
          courierRow?.customer_profile && typeof courierRow.customer_profile === 'object'
            ? { ...courierRow.customer_profile }
            : null;
        const dbCourierBridge = cProf?.active_delivery_bridge || null;
        const shouldResolveCourierDb =
          dbCourierBridge &&
          (dbCourierBridge.status === 'AWAITING_CUSTOMER' || dbCourierBridge.status === 'RELAYED') &&
          ((targetBridgeId && dbCourierBridge.bridge_id === targetBridgeId) ||
            dbCourierBridge.customer_contact_id === customerContactId ||
            (orderNumber && String(dbCourierBridge.order_number || '') === String(orderNumber)));

        if (shouldResolveCourierDb) {
          const resolvedCourierBridge = {
            ...dbCourierBridge,
            role: 'courier',
            status: 'RESOLVED',
            updated_at: isoTs
          };
          const nextCourierProf = {
            ...cProf,
            active_delivery_bridge: resolvedCourierBridge
          };
          await supabase
            .from('contacts')
            .update({ customer_profile: nextCourierProf })
            .eq('id', courierContactId);

          if (realtime && typeof realtime.publishInboxEvent === 'function') {
            realtime.publishInboxEvent(tenantId, 'contact.updated', {
              id: courierContactId,
              contact_id: courierContactId,
              conversation_id: dbCourierBridge.courier_conv_id || null,
              customer_profile: nextCourierProf
            }).catch(() => {});
          }
        }
      } catch (err) {
        console.warn('[CourierCustomerBridge] Aviso ao resolver ponte no contato do entregador:', err?.message || err);
      }
    }
  }

  return {
    resolved: Boolean(resolvedCustomerBridge || courierContactId),
    resolvedCustomerBridge,
    customerConvId
  };
}

/**
 * Resolves an active delivery bridge (or proactive GPS pin on `SAIU_PARA_ENTREGA`) for a customer contact.
 */
export function resolveActiveBridgeForCustomer(
  customerContact,
  { tenantId = null, contactId = null, rawPayload = null, mediaItems = [], messageType = 'text', textMessage = '', now = new Date() } = {}
) {
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const todayKey = getSaoPauloDateKey(nowMs);
  const cid = customerContact?.id || contactId || null;
  const custKey = (tenantId && cid) ? `${tenantId}:${cid}` : null;

  // Guard 1: If customer's same-day active_order is already CONCLUIDO or CANCELADO, evict stale RAM bridge and return null
  // so post-delivery messages (e.g. complaints) are never hijacked by Leg B!
  const memActiveOrder = (tenantId && cid)
    ? getTenantActiveOrdersInMemory(tenantId, { maxAgeMs: 6 * 60 * 60 * 1000, nowMs }).find((e) => e.contact_id === cid)?.active_order
    : null;
  const currentActiveOrder = customerContact?.customer_profile?.active_order || memActiveOrder || null;
  if (
    currentActiveOrder &&
    (!currentActiveOrder.date_key || currentActiveOrder.date_key === todayKey) &&
    (currentActiveOrder.stage === 'CONCLUIDO' || currentActiveOrder.stage === 'CANCELADO')
  ) {
    if (custKey) activeBridgesByCustomerKey.delete(custKey);
    return null;
  }

  let memBridge = custKey ? activeBridgesByCustomerKey.get(custKey) : null;
  const dbBridge = customerContact?.customer_profile?.active_delivery_bridge || null;

  // Guard 2: If DB explicitly marked the bridge RESOLVED or EXPIRED, evict stale in-memory copy
  if (dbBridge && (dbBridge.status === 'RESOLVED' || dbBridge.status === 'EXPIRED')) {
    if (!memBridge || !memBridge.bridge_id || memBridge.bridge_id === dbBridge.bridge_id) {
      if (custKey) activeBridgesByCustomerKey.delete(custKey);
      memBridge = null;
    }
  }

  const bridge = memBridge || dbBridge;

  if (bridge && (bridge.role === 'customer' || !bridge.role)) {
    if (bridge.status === 'AWAITING_CUSTOMER') {
      const expMs = bridge.expires_at ? new Date(bridge.expires_at).getTime() : (nowMs + 1);
      if (!Number.isFinite(expMs) || nowMs <= expMs) {
        return { bridge, mode: 'active_awaiting_bridge' };
      }
    } else if (bridge.status === 'RELAYED') {
      const relMs = bridge.relayed_at ? new Date(bridge.relayed_at).getTime() : 0;
      const expMs = bridge.expires_at ? new Date(bridge.expires_at).getTime() : 0;
      const withinFollowup =
        (Number.isFinite(relMs) && relMs > 0 && nowMs - relMs <= BRIDGE_FOLLOWUP_WINDOW_MS) ||
        (Number.isFinite(expMs) && expMs > 0 && nowMs <= expMs);
      if (withinFollowup) {
        return { bridge, mode: 'active_followup_bridge' };
      }
    }
  }

  // Proactive GPS Pin while order is `SAIU_PARA_ENTREGA` (even without prior Leg A bridge!)
  const coords =
    messageType === 'location'
      ? (extractCoordsFromAnyTurnInput({ rawPayload, mediaItems, textMessage }) || { hasLocationType: true })
      : extractCoordsFromAnyTurnInput({ rawPayload, mediaItems, textMessage });

  if (coords && coords.latitude !== undefined) {
    const todayKey = getSaoPauloDateKey(nowMs);
    const ao = customerContact?.customer_profile?.active_order ||
      ((tenantId && cid)
        ? getTenantActiveOrdersInMemory(tenantId, { stage: 'SAIU_PARA_ENTREGA', nowMs }).find((e) => e.contact_id === cid)?.active_order
        : null);

    if (ao && ao.stage === 'SAIU_PARA_ENTREGA' && (!ao.date_key || ao.date_key === todayKey)) {
      const courierJid = ao.courier_phone ? `${String(ao.courier_phone).replace(/\D/g, '')}@s.whatsapp.net` : null;
      if (courierJid || ao.courier_contact_id) {
        return {
          mode: 'proactive_gps_on_active_delivery',
          bridge: {
            bridge_id: `bridge_gps_${crypto.randomUUID()}`,
            status: 'AWAITING_CUSTOMER',
            role: 'customer',
            order_number: ao.order_number || 'S/N',
            courier_name: ao.courier_name || 'Entregador',
            courier_contact_id: ao.courier_contact_id || null,
            courier_conv_id: null,
            courier_jid: courierJid,
            customer_name: customerContact?.custom_name || customerContact?.name || 'Cliente',
            customer_contact_id: cid,
            customer_conv_id: null,
            customer_jid: customerContact?.whatsapp_jid || null,
            reason: 'Cliente enviou localização GPS durante entrega em rota',
            created_at: new Date(nowMs).toISOString(),
            expires_at: new Date(nowMs + BRIDGE_FOLLOWUP_WINDOW_MS).toISOString(),
            relayed_at: null
          }
        };
      }
    }
  }

  return null;
}

export function hasActiveCustomerDeliveryBridge(customerContact, opts = {}) {
  return Boolean(resolveActiveBridgeForCustomer(customerContact, opts));
}

/**
 * Leg B (`Customer -> Automatic Instant Relay -> Motoboy`):
 * Immediately relays customer Text, Audio Transcript, or GPS Pin (`locationMessage` / `liveLocationMessage`)
 * to `courier_jid` (text summary + Google Maps URL + native Baileys `{ location }` message when coords exist),
 * writes CRM internal notes on BOTH conversations, marks bridge `RELAYED` (keeping 15m follow-up window),
 * and returns warm reassurance text for the customer.
 */
export async function handleCustomerToCourierBridgeLegB({
  supabase,
  realtime = null,
  sock = null,
  sessionManager = null,
  tenantId,
  instanceId = null,
  customerContact,
  customerConvId = null,
  customerJid = null,
  textMessage = '',
  transcription = null,
  messageType = 'text',
  rawPayload = null,
  mediaItems = [],
  now = new Date()
} = {}) {
  const resolved = resolveActiveBridgeForCustomer(customerContact, {
    tenantId,
    contactId: customerContact?.id,
    rawPayload,
    mediaItems,
    messageType,
    textMessage,
    now
  });
  if (!resolved?.bridge) {
    return { handled: false };
  }

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const nowIso = new Date(nowMs).toISOString();
  const followupExpiresIso = new Date(nowMs + BRIDGE_FOLLOWUP_WINDOW_MS).toISOString();
  const bridge = resolved.bridge;

  let courierJid = bridge.courier_jid || null;
  let courierConvId = bridge.courier_conv_id || null;
  if (!courierJid && bridge.courier_contact_id && supabase && typeof supabase.from === 'function') {
    try {
      const { data: cRow } = await supabase
        .from('contacts')
        .select('id, phone, whatsapp_jid')
        .eq('id', bridge.courier_contact_id)
        .maybeSingle();
      if (cRow) {
        courierJid = cRow.whatsapp_jid || (cRow.phone ? `${String(cRow.phone).replace(/\D/g, '')}@s.whatsapp.net` : null);
      }
    } catch (_) {}
  }
  if (!courierConvId && bridge.courier_contact_id) {
    courierConvId = await resolveConversationIdForContact(supabase, tenantId, instanceId, bridge.courier_contact_id);
  }
  if (!courierJid) {
    return { handled: false, reason: 'missing_courier_jid' };
  }

  const customerFullName =
    bridge.customer_name ||
    customerContact?.custom_name ||
    customerContact?.name ||
    'Cliente';
  const customerFirstName = extractFirstName(customerFullName, 'Cliente');
  const courierFullName = bridge.courier_name || 'nosso entregador';
  const courierShortName = extractCourierShortName(courierFullName) || courierFullName;
  const orderLabel = bridge.order_number || customerContact?.customer_profile?.active_order?.order_number || 'S/N';

  const coords = extractCoordsFromAnyTurnInput({ rawPayload, mediaItems, textMessage });
  const cleanTranscript = transcription
    ? String(transcription).trim()
    : (messageType === 'audio' || /\[Áudio/i.test(textMessage) ? cleanAudioTranscriptWrapper(textMessage) : '');
  const cleanText = cleanAudioTranscriptWrapper(textMessage);

  let summaryToCourier = '';
  let relayType = 'text';

  if (coords) {
    relayType = coords.isLive ? 'live_location' : 'location';
    const extraLocMeta = [coords.name, coords.address, coords.caption]
      .filter((v, i, arr) => v && arr.indexOf(v) === i)
      .join(' — ');
    summaryToCourier =
      `🛵 *Retorno do Cliente — Pedido #${orderLabel} (${customerFullName}):*\n` +
      `📍 *Localização GPS recebida${coords.isLive ? ' (Tempo Real)' : ''}:* (${coords.latitude}, ${coords.longitude})\n` +
      (extraLocMeta ? `🏠 ${extraLocMeta}\n` : '') +
      `🗺️ *Abrir no Google Maps:* ${coords.mapsUrl}`;
  } else if (cleanTranscript && (messageType === 'audio' || Boolean(transcription) || /\[Áudio/i.test(textMessage))) {
    relayType = 'audio';
    summaryToCourier =
      `🛵 *Retorno do Cliente — Pedido #${orderLabel} (${customerFullName}):*\n` +
      `🎙️ *Áudio transcrito:* "${cleanTranscript}"`;
  } else {
    relayType = 'text';
    summaryToCourier =
      `🛵 *Retorno do Cliente — Pedido #${orderLabel} (${customerFullName}):*\n` +
      `💬 "${cleanText || textMessage}"`;
  }

  // 1. Send formatted summary text (+ Google Maps URL if coords) to courier
  const textRelayRes = await sendBridgeWhatsAppMessage({
    sock,
    sessionManager,
    tenantId,
    instanceId,
    targetJid: courierJid,
    payload: { text: summaryToCourier },
    mode: 'automation'
  });

  // 2. Send native Baileys `{ location }` pin to courier when coordinates exist!
  let locationPinRelayRes = null;
  if (coords) {
    locationPinRelayRes = await sendBridgeWhatsAppMessage({
      sock,
      sessionManager,
      tenantId,
      instanceId,
      targetJid: courierJid,
      payload: {
        location: {
          degreesLatitude: coords.latitude,
          degreesLongitude: coords.longitude,
          name: coords.name || `Pedido #${orderLabel} - ${customerFullName}`,
          address: coords.address || customerContact?.customer_profile?.active_order?.address_summary || ''
        }
      },
      mode: 'automation'
    });
  }

  // 3. Update bridge state to `RELAYED` (keeping 15m open for follow-up messages)
  const updatedSharedBridge = {
    ...bridge,
    courier_jid: courierJid,
    courier_conv_id: courierConvId,
    customer_conv_id: customerConvId || bridge.customer_conv_id || null,
    customer_jid: customerJid || bridge.customer_jid || null,
    status: 'RELAYED',
    relayed_at: nowIso,
    expires_at: followupExpiresIso
  };
  const updatedCustomerBridge = { ...updatedSharedBridge, role: 'customer' };
  const updatedCourierBridge = { ...updatedSharedBridge, role: 'courier' };

  const custContactId = customerContact?.id || bridge.customer_contact_id || null;
  if (tenantId && custContactId) {
    activeBridgesByCustomerKey.set(`${tenantId}:${custContactId}`, updatedCustomerBridge);
  }
  if (tenantId && bridge.courier_contact_id) {
    activeBridgesByCourierKey.set(`${tenantId}:${bridge.courier_contact_id}`, updatedCourierBridge);
  }

  await Promise.all([
    custContactId
      ? persistBridgeOnContact({
          supabase,
          realtime,
          tenantId,
          contactId: custContactId,
          conversationId: customerConvId || bridge.customer_conv_id,
          bridgePayload: updatedCustomerBridge
        })
      : Promise.resolve(),
    bridge.courier_contact_id
      ? persistBridgeOnContact({
          supabase,
          realtime,
          tenantId,
          contactId: bridge.courier_contact_id,
          conversationId: courierConvId,
          bridgePayload: updatedCourierBridge
        })
      : Promise.resolve()
  ]);

  // 4. Record internal CRM notes on BOTH conversations
  const relayDetail = coords
    ? `Localização GPS (${coords.latitude}, ${coords.longitude}) — ${coords.mapsUrl}`
    : (cleanTranscript || cleanText);

  await Promise.all([
    custContactId
      ? recordAiCrmInternalNote({
          supabase,
          tenantId,
          contactId: custContactId,
          conversationId: customerConvId || bridge.customer_conv_id,
          category: `delivery_bridge_leg_b_customer_${relayType}`,
          headerTag: '🛵 [PONTE MOTOBOY ↔ CLIENTE — ANOTAÇÃO CRM]',
          title: `Retorno do Cliente Repassado ao Entregador — Pedido #${orderLabel}`,
          difficulty: `Cliente ${customerFullName} respondeu ao acionamento de entrega (${relayType}): "${String(relayDetail).slice(0, 220)}".`,
          actionTaken: `Encaminhado instantaneamente para o WhatsApp do entregador ${courierFullName}${coords ? ' (texto + link Maps + pino GPS nativo)' : ''}.`,
          orderNumber: String(orderLabel),
          clientLastMessage: String(relayDetail).slice(0, 220),
          createdByName: '🛵 Luna IA (Ponte Logística)'
        })
      : Promise.resolve(),
    bridge.courier_contact_id
      ? recordAiCrmInternalNote({
          supabase,
          tenantId,
          contactId: bridge.courier_contact_id,
          conversationId: courierConvId,
          category: `delivery_bridge_leg_b_courier_${relayType}`,
          headerTag: '🛵 [PONTE MOTOBOY ↔ CLIENTE — ANOTAÇÃO CRM]',
          title: `Retorno do Cliente Recebido (${customerFullName}) — Pedido #${orderLabel}`,
          difficulty: `Retorno do cliente repassado automaticamente ao motoboy (${relayType}): "${String(relayDetail).slice(0, 220)}".`,
          actionTaken: `Entregue no WhatsApp do motoboy ${courierFullName}. Ponte permanece aberta por 15 min para complementos.`,
          orderNumber: String(orderLabel),
          createdByName: '🛵 Luna IA (Ponte Logística)'
        })
      : Promise.resolve()
  ]);

  const customerReassuranceText =
    `Prontinho, ${customerFirstName}! Já repassei agora mesmo para o nosso entregador ${courierShortName}! 🛵`;

  return {
    handled: true,
    relayType,
    coords: coords || null,
    courierJid,
    summaryToCourier,
    textRelayed: textRelayRes.sent,
    locationPinRelayed: Boolean(locationPinRelayRes?.sent),
    customerReassuranceText,
    bridge: updatedCustomerBridge
  };
}

/**
 * Builds the strict anti-menu system prompt for Gemini when an active shift courier sends
 * a general operational question not short-circuited deterministically.
 */
export function buildCourierOperationalSystemPrompt({
  courierContact,
  courierDeliveries = [],
  storeDeliveries = [],
  companyName = ''
} = {}) {
  const courierName = courierContact?.custom_name || courierContact?.name || 'Entregador';
  const shortName = extractCourierShortName(courierName) || 'Parceiro';

  const bagLines =
    courierDeliveries.length > 0
      ? courierDeliveries
          .map((d) => {
            const dispTime = d.dispatched_at ? formatSaoPauloTimeHHMM(d.dispatched_at) : '';
            const addr = [d.address_summary, d.complement ? `(${d.complement})` : null].filter(Boolean).join(' ') || 'S/E';
            return `  - Pedido #${d.order_number || 'S/N'} (${d.customer_name}) — Saída: ${dispTime || 'agora'} | End: ${addr} | Ref: ${d.reference || 'Sem ref.'}`;
          })
          .join('\n')
      : '  - Nenhuma entrega ativa em rota vinculada diretamente ao seu nome nos últimos 90 minutos.';

  const storeLines =
    storeDeliveries.length > 0
      ? storeDeliveries
          .map((d) => `  - Pedido #${d.order_number || 'S/N'} (${d.customer_name}) — Entregador no cupom: ${d.courier_name || 'N/I'} | End: ${d.address_summary || 'S/E'}`)
          .join('\n')
      : '  - Nenhuma entrega ativa em rota na loja neste momento.';

  return (
    `### 🛵 MODO LOGÍSTICA / APOIO AO ENTREGADOR (${companyName || 'Restaurante'}) ###\n` +
    `Você é a Luna, assistente operacional de logística da equipe ${companyName || 'da loja'}.\n` +
    `ATENÇÃO CRÍTICA: Você está falando com o **ENTREGADOR / MOTOBOY DA EQUIPE** (*${courierName}*, chame-o de *${shortName}*), **NÃO COM UM CLIENTE COMPRADOR**!\n\n` +
    `**REGRAS INVIOLÁVEIS (ESCUDO ANTI-CARDÁPIO):**\n` +
    `1. **PROIBIÇÃO ABSOLUTA DE CARDÁPIO E VENDAS**: JAMAIS envie link de cardápio, JAMAIS pergunte o que ele gostaria de pedir/comer, JAMAIS ofereça promoções, bebidas ou hambúrgueres!\n` +
    `2. Seja rápida, parceira, objetiva e prestativa (linguagem ágil para quem está na rua de moto).\n` +
    `3. Se o entregador relatar qualquer dificuldade para entregar ao cliente (interfone mudo, ninguém atende, falta número/apto, precisa de localização), chame a ferramenta \`Acionar_cliente_entrega_motoboy\`.\n` +
    `4. Se o entregador mandar recado interno para o caixa/financeiro/loja, registre com \`Registrar_anotacao_crm_interna\` e confirme que avisou o caixa (nunca acione cliente para assunto interno da loja).\n\n` +
    `**BAG ATUAL DO ENTREGADOR (${shortName} — SAIU_PARA_ENTREGA nos últimos 90 min):**\n${bagLines}\n\n` +
    `**TODAS AS ENTREGAS EM ROTA NA LOJA AGORA:**\n${storeLines}\n`
  );
}
