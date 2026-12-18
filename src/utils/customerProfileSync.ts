import { supabase } from '../services/supabase';

export interface CustomerRecentOrder {
  order_number: string;
  order_id?: string;
  date: string;
  items_summary: string;
  notes?: string;
  total: number;
  fulfillment: 'delivery' | 'pickup';
  payment_method?: string;
  address_summary?: string;
}

export interface CustomerProfile360 {
  version?: number;
  customer_tier?: 'novo' | 'conhecido' | 'super_cliente';
  customer_tier_label?: string;
  total_orders_count?: number;
  gastrofood_orders_count?: number;
  trusted_pix_receipt?: boolean;
  trusted_pix_override?: 'auto' | 'force_trusted' | 'force_manual_validation';
  total_spent?: number;
  average_ticket?: number;
  last_order_at?: string | null;
  preferred_fulfillment?: 'delivery' | 'pickup' | 'ask';
  preferred_fulfillment_source?: 'auto' | 'manual';
  cutlery_preference?: 'no_cutlery' | 'wants_cutlery' | 'ask';
  cutlery_preference_source?: 'auto' | 'manual';
  preferred_payment?: string;
  preferred_payment_source?: 'auto' | 'manual';
  delivery_instructions?: string;
  delivery_instructions_source?: 'auto' | 'manual';
  favorite_items?: string[];
  preparation_preferences?: string[];
  recent_orders?: CustomerRecentOrder[];
  last_synced_at?: string;
}

export function extractRealContactUuid(rawId: string): string {
  const clean = String(rawId || '').trim();
  const uuidMatch = clean.match(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/);
  return uuidMatch ? uuidMatch[0] : clean.split('_')[0];
}

export function computeClientLoyaltySummary(profile?: CustomerProfile360 | null) {
  const count = Math.max(0, Number(profile?.total_orders_count || 0) || 0);
  const override = profile?.trusted_pix_override || 'auto';
  const tier = count > 2 ? 'super_cliente' : count >= 1 ? 'conhecido' : 'novo';
  const label =
    tier === 'super_cliente'
      ? 'Super Cliente'
      : tier === 'conhecido'
      ? 'Cliente Conhecido'
      : 'Novo Cliente';
  const trustedPix =
    override === 'force_manual_validation'
      ? false
      : override === 'force_trusted'
      ? true
      : count > 2;

  return {
    count,
    tier,
    label,
    trustedPix
  };
}

function buildFallbackProfileFromMessages(
  existingProfile: CustomerProfile360 = {},
  messages: Array<{ sender_type?: string; text_content?: string; timestamp?: string }> = []
): CustomerProfile360 {
  const orderNums = new Set<string>();
  let noCutlery = 0;
  let wantsCutlery = 0;
  let deliverySignals = 0;
  let pickupSignals = 0;
  let pixSignals = 0;
  let deliveryNote = existingProfile.delivery_instructions || '';
  const favs = new Set<string>(existingProfile.favorite_items || []);
  const recentOrders: CustomerRecentOrder[] = [...(existingProfile.recent_orders || [])];

  for (const m of messages) {
    const txt = String(m.text_content || '').trim();
    if (!txt) continue;
    const norm = txt
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

    const numMatch = txt.match(/\*?Pedido\s*N[°ºo]?\*?\s*:\s*(\d+)/i);
    if (numMatch?.[1] && numMatch[1] !== '0') {
      orderNums.add(numMatch[1]);
      if (/Segue seu pedido/i.test(txt) && !recentOrders.some((r) => r.order_number === numMatch[1])) {
        const items: string[] = [];
        let total = 0;
        for (const ln of txt.split(/\r?\n/)) {
          const im = ln.trim().match(/^(\d+)\s+(.+?)\s+R\$\s*(\d+(?:[.,]\d{2})?)/i);
          if (im && !/^(taxa|total|subtotal|desconto|troco)/i.test(im[2].trim())) {
            const title = im[2].trim();
            items.push(`${im[1]}x ${title}`);
            favs.add(title);
            total += Number(im[3].replace(',', '.')) || 0;
          }
        }
        recentOrders.push({
          order_number: numMatch[1],
          date: m.timestamp || new Date().toISOString(),
          items_summary: items.join(' + ') || 'Pedido Registrado',
          total: Number(total.toFixed(2)),
          fulfillment: 'delivery',
          payment_method: 'Pix'
        });
      }
    }

    if (m.sender_type === 'client') {
      if (/\b(sem talher|nao precisa talher|nao precisa de talher|sem descartave)/.test(norm)) noCutlery++;
      if (/\b(com talher|manda talher|quero talher)/.test(norm)) wantsCutlery++;
      if (/\b(entrega|portaria)/.test(norm)) deliverySignals++;
      if (/\b(retirada|retirar na loja)/.test(norm)) pickupSignals++;
      if (/\bpix\b/.test(norm)) pixSignals++;
      if (!deliveryNote) {
        const pm = txt.match(/([^\n.?!]*\b(?:deixar na portaria|entregar na portaria|portaria)[^\n.?!]*)/i);
        if (pm?.[1]) deliveryNote = pm[1].trim();
      }
    }
  }

  const totalCount = Math.max(Number(existingProfile.total_orders_count || 0), orderNums.size, recentOrders.length);
  const summary = computeClientLoyaltySummary({
    ...existingProfile,
    total_orders_count: totalCount
  });

  return {
    ...existingProfile,
    version: 1,
    customer_tier: summary.tier,
    customer_tier_label: summary.label,
    total_orders_count: totalCount,
    trusted_pix_receipt: summary.trustedPix,
    trusted_pix_override: existingProfile.trusted_pix_override || 'auto',
    preferred_fulfillment:
      existingProfile.preferred_fulfillment_source === 'manual'
        ? existingProfile.preferred_fulfillment
        : deliverySignals >= 1 && pickupSignals === 0
        ? 'delivery'
        : pickupSignals >= 1 && deliverySignals === 0
        ? 'pickup'
        : existingProfile.preferred_fulfillment || 'ask',
    cutlery_preference:
      existingProfile.cutlery_preference_source === 'manual'
        ? existingProfile.cutlery_preference
        : noCutlery >= 1 && wantsCutlery === 0
        ? 'no_cutlery'
        : wantsCutlery >= 1 && noCutlery === 0
        ? 'wants_cutlery'
        : existingProfile.cutlery_preference || 'ask',
    preferred_payment:
      existingProfile.preferred_payment_source === 'manual'
        ? existingProfile.preferred_payment
        : existingProfile.preferred_payment || (pixSignals > 0 ? 'Pix' : ''),
    delivery_instructions: deliveryNote,
    favorite_items: Array.from(favs).slice(0, 6),
    recent_orders: recentOrders
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
      .slice(0, 10),
    last_order_at: recentOrders[0]?.date || existingProfile.last_order_at || null,
    last_synced_at: new Date().toISOString()
  };
}

/**
 * Sincroniza o perfil 360º do contato (GastroFood + histórico de conversas)
 * via Backend Engine com fallback direto Client-Side via Supabase.
 */
export async function syncContactProfile360(rawContactId: string, tenantId: string) {
  const realId = extractRealContactUuid(rawContactId);
  if (!realId || !tenantId) return null;

  const engineBase = String(import.meta.env.VITE_WHATSAPP_ENGINE_URL || '').replace(/\/$/, '');
  const apiKey = String(import.meta.env.VITE_EVOLUTION_GLOBAL_API_KEY || '').trim();

  if (engineBase) {
    try {
      const res = await fetch(`${engineBase}/api/v1/contacts/${realId}/sync-profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId,
          ...(apiKey ? { apikey: apiKey } : {})
        },
        body: JSON.stringify({ tenantId }),
        signal: AbortSignal.timeout(12000)
      });
      if (res.ok) {
        const json = await res.json();
        if (json?.success && json?.contact) {
          return json.contact;
        }
      }
    } catch {
      // Continua para fallback direto no Supabase
    }
  }

  // Fallback Client-Side First direto no Supabase
  const { data: contact } = await supabase
    .from('contacts')
    .select('*')
    .eq('id', realId)
    .maybeSingle();
  if (!contact) return null;

  const { data: convs } = await supabase
    .from('conversations')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('contact_id', realId)
    .order('updated_at', { ascending: false })
    .limit(4);

  const convIds = (convs || []).map((c) => c.id);
  let msgs: any[] = [];
  if (convIds.length > 0) {
    const { data } = await supabase
      .from('messages')
      .select('sender_type, text_content, timestamp')
      .in('conversation_id', convIds)
      .order('timestamp', { ascending: false })
      .limit(80);
    msgs = data || [];
  }

  const nextProfile = buildFallbackProfileFromMessages(contact.customer_profile || {}, msgs);
  await supabase.from('contacts').update({ customer_profile: nextProfile }).eq('id', realId);
  return {
    ...contact,
    customer_profile: nextProfile
  };
}
