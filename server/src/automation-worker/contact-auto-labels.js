/**
 * Motor Automático de Etiquetas Inteligentes de Contatos & Conversas (`contact-auto-labels.js`)
 *
 * Gera, evolui e sincroniza automaticamente etiquetas em `public.tenant_labels`,
 * `public.contacts.tags` e `public.conversation_labels`:
 * - Fidelidade: `Super Cliente` (> 2 pedidos), `Cliente VIP` (>= 10 pedidos), `Cliente Recorrente` (2 pedidos)
 * - Volume exato: `1 Pedido`, `2 Pedidos`, `3 Pedidos`, ..., `N Pedidos` (substituindo contagens anteriores)
 * - Valor acumulado: `Alto Ticket` (total gasto >= R$ 500,00)
 * - Hábito logístico (>= 2 pedidos): `Delivery` ou `Retirada`
 *
 * Invariante de segurança: NUNCA remove etiquetas manuais aplicadas pelos operadores
 * (ex: "Falhamos!!!", "Atenção Problema", "Descartado", grupos corporativos).
 */

const HIGH_TICKET_THRESHOLD_BRL = 500;
const VIP_ORDERS_THRESHOLD = 10;

function stripEmojiAndNormalizeLabelKey(rawName = '') {
  return String(rawName || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\sºª]/gu, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const STATIC_MANAGED_KEYS = new Set([
  'super cliente',
  'cliente vip',
  'cliente recorrente',
  'cliente conhecido',
  'novo cliente',
  'alto ticket',
  'delivery',
  'retirada',
  'salao totem',
  'entregador'
]);

/**
 * Identifica se o nome de uma etiqueta pertence ao conjunto gerenciado automaticamente pelo motor
 * (permitindo atualizar de "2 Pedidos" para "3 Pedidos" sem acumular contadores antigos,
 * mas preservando 100% de todas as etiquetas manuais da empresa).
 */
export function isManagedAutoLabelName(labelName = '') {
  const norm = stripEmojiAndNormalizeLabelKey(labelName);
  if (!norm) return false;
  if (STATIC_MANAGED_KEYS.has(norm)) return true;
  if (/^\d+\s*(?:º|o)?\s*pedidos?$/.test(norm)) return true;
  return false;
}

/**
 * Calcula a lista ordenada de etiquetas automáticas desejadas a partir do `customer_profile`.
 */
export function computeDesiredContactAutoLabels(customerProfile = {}) {
  if (!customerProfile || typeof customerProfile !== 'object') return [];

  // Escudo estrito de Entregadores: contatos com courier_profile.is_courier === true
  // recebem exclusivamente "🛵 Entregador" (bg-orange-500) e ficam blindados contra tags comerciais de cliente.
  if (customerProfile.courier_profile?.is_courier === true) {
    return [{ name: '🛵 Entregador', color: 'bg-orange-500' }];
  }

  const recentLen = Array.isArray(customerProfile.recent_orders)
    ? customerProfile.recent_orders.length
    : 0;
  const rawCount = Number(customerProfile.total_orders_count ?? 0);
  const gastroCount = Number(customerProfile.gastrofood_orders_count ?? 0);
  const pdvCount = Number(customerProfile.pdv_orders_count ?? 0);
  const totemCount = Number(customerProfile.totem_orders_count ?? 0);
  const activeOrderFloor = customerProfile.active_order ? 1 : 0;
  const ordersCount = Math.max(
    Number.isFinite(rawCount) ? Math.floor(rawCount) : 0,
    Number.isFinite(gastroCount) ? Math.floor(gastroCount) : 0,
    Number.isFinite(pdvCount) ? Math.floor(pdvCount) : 0,
    Number.isFinite(totemCount) ? Math.floor(totemCount) : 0,
    recentLen,
    activeOrderFloor
  );
  const totalSpent = Number(customerProfile.total_spent || 0) || 0;
  const tier = String(customerProfile.customer_tier || '').trim().toLowerCase();
  const preferredFulfillment = String(customerProfile.preferred_fulfillment || '').trim().toLowerCase();
  const isTotemCustomer =
    preferredFulfillment === 'totem' ||
    (totemCount > 0 && preferredFulfillment !== 'delivery') ||
    customerProfile.active_order?.modality === 'totem';

  if (ordersCount <= 0 && tier !== 'super_cliente' && !isTotemCustomer) {
    return [];
  }

  const desired = [];

  // 1. Etiqueta de Fidelidade
  if (ordersCount > 2 || tier === 'super_cliente') {
    desired.push({ name: 'Super Cliente', color: 'bg-amber-500' });
    if (ordersCount >= VIP_ORDERS_THRESHOLD) {
      desired.push({ name: 'Cliente VIP', color: 'bg-violet-500' });
    }
  } else if (ordersCount === 2) {
    desired.push({ name: 'Cliente Recorrente', color: 'bg-emerald-500' });
  }

  // 2. Etiqueta de Quantidade Exata de Pedidos
  if (ordersCount === 1) {
    desired.push({ name: '1 Pedido', color: 'bg-sky-500' });
  } else if (ordersCount >= 2) {
    desired.push({ name: `${ordersCount} Pedidos`, color: 'bg-teal-500' });
  }

  // 3. Etiqueta de Alto Ticket
  if (totalSpent >= HIGH_TICKET_THRESHOLD_BRL) {
    desired.push({ name: 'Alto Ticket', color: 'bg-fuchsia-500' });
  }

  // 4. Etiqueta de Modalidade Habitual / Salão & Totem
  if (isTotemCustomer) {
    desired.push({ name: 'Salão / Totem', color: 'bg-cyan-500' });
  } else if (ordersCount >= 2) {
    if (preferredFulfillment === 'delivery') {
      desired.push({ name: 'Delivery', color: 'bg-indigo-500' });
    } else if (preferredFulfillment === 'pickup') {
      desired.push({ name: 'Retirada', color: 'bg-cyan-500' });
    }
  }

  return desired;
}

/**
 * Mescla IDs atuais de `contacts.tags` removendo apenas etiquetas auto-gerenciadas obsoletas
 * e preservando integralmente qualquer etiqueta manual ou ID de grupo empresarial.
 */
export function mergeContactTagsPreservingManual({
  existingTagIds = [],
  desiredLabelIds = [],
  tenantLabels = []
} = {}) {
  const labelById = new Map();
  for (const lbl of (Array.isArray(tenantLabels) ? tenantLabels : [])) {
    if (lbl?.id) labelById.set(String(lbl.id), lbl);
  }

  const preservedManual = [];
  const seen = new Set();

  for (const rawId of (Array.isArray(existingTagIds) ? existingTagIds : [])) {
    const id = String(rawId || '').trim();
    if (!id || seen.has(id)) continue;
    const knownLabel = labelById.get(id);
    if (knownLabel && isManagedAutoLabelName(knownLabel.name)) {
      continue;
    }
    seen.add(id);
    preservedManual.push(id);
  }

  for (const rawDesiredId of (Array.isArray(desiredLabelIds) ? desiredLabelIds : [])) {
    const id = String(rawDesiredId || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    preservedManual.push(id);
  }

  return preservedManual;
}

function areArraysEqual(a = [], b = []) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Garante que todas as etiquetas desejadas existam em `tenant_labels` para o `tenantId`
 * (reutilizando etiquetas já cadastradas como "Super Cliente") e retorna o mapa atualizado.
 */
export async function ensureTenantAutoLabels({
  supabase,
  tenantId,
  desiredSpecs = [],
  cachedTenantLabels = null
} = {}) {
  const { data: existingRows, error } = cachedTenantLabels
    ? { data: cachedTenantLabels, error: null }
    : await supabase.from('tenant_labels').select('*').eq('tenant_id', tenantId);

  if (error) throw error;

  const tenantLabels = Array.isArray(existingRows) ? [...existingRows] : [];
  const byNormKey = new Map();
  for (const row of tenantLabels) {
    const key = stripEmojiAndNormalizeLabelKey(row?.name);
    if (key && !byNormKey.has(key)) {
      byNormKey.set(key, row);
    }
  }

  const missingToInsert = [];
  for (const spec of desiredSpecs) {
    const key = stripEmojiAndNormalizeLabelKey(spec?.name);
    if (!key || byNormKey.has(key)) continue;
    if (!missingToInsert.some(m => stripEmojiAndNormalizeLabelKey(m.name) === key)) {
      missingToInsert.push({
        tenant_id: tenantId,
        name: spec.name,
        color: spec.color || 'bg-amber-500'
      });
    }
  }

  if (missingToInsert.length > 0) {
    const { data: inserted, error: insErr } = await supabase
      .from('tenant_labels')
      .insert(missingToInsert)
      .select('*');
    if (!insErr && Array.isArray(inserted)) {
      for (const row of inserted) {
        tenantLabels.push(row);
        const key = stripEmojiAndNormalizeLabelKey(row?.name);
        if (key && !byNormKey.has(key)) byNormKey.set(key, row);
      }
    }
  }

  const resolvedIds = [];
  for (const spec of desiredSpecs) {
    const key = stripEmojiAndNormalizeLabelKey(spec?.name);
    const matched = key ? byNormKey.get(key) : null;
    if (matched?.id) resolvedIds.push(matched.id);
  }

  return {
    tenantLabels,
    resolvedIds
  };
}

/**
 * Sincroniza as etiquetas automáticas de um contato individual em `contacts.tags`
 * e propaga para `conversation_labels` de todas as conversas daquele contato no tenant.
 */
export async function syncCustomerAutoLabels({
  supabase,
  tenantId,
  contactId,
  customerProfile = {},
  existingTags = undefined,
  cachedTenantLabels = null
} = {}) {
  if (!supabase || !tenantId || !contactId) {
    return { updated: false, tags: [] };
  }

  try {
    const desiredSpecs = computeDesiredContactAutoLabels(customerProfile);
    if (desiredSpecs.length === 0) {
      return { updated: false, tags: Array.isArray(existingTags) ? existingTags : [] };
    }

    let currentTags = Array.isArray(existingTags) ? existingTags : null;
    if (!currentTags) {
      const { data: cRow } = await supabase
        .from('contacts')
        .select('id, tags')
        .eq('id', contactId)
        .maybeSingle();
      currentTags = Array.isArray(cRow?.tags) ? cRow.tags : [];
    }

    const { tenantLabels, resolvedIds } = await ensureTenantAutoLabels({
      supabase,
      tenantId,
      desiredSpecs,
      cachedTenantLabels
    });

    const nextTags = mergeContactTagsPreservingManual({
      existingTagIds: currentTags,
      desiredLabelIds: resolvedIds,
      tenantLabels
    });

    const tagsChanged = !areArraysEqual(currentTags, nextTags);
    if (tagsChanged) {
      await supabase
        .from('contacts')
        .update({ tags: nextTags })
        .eq('id', contactId);
    }

    // Sincroniza também conversation_labels para aparecer nos cards de conversas imediatamente
    const { data: convRows } = await supabase
      .from('conversations')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('contact_id', contactId);

    const convIds = Array.isArray(convRows) ? convRows.map(c => c.id).filter(Boolean) : [];
    if (convIds.length > 0 && (tagsChanged || nextTags.length > 0)) {
      await supabase
        .from('conversation_labels')
        .delete()
        .in('conversation_id', convIds);

      if (nextTags.length > 0) {
        const validLabelIds = new Set(tenantLabels.map(l => String(l.id)));
        const convLabelIds = nextTags.filter(id => validLabelIds.has(String(id)));
        if (convLabelIds.length > 0) {
          const insertRows = convIds.flatMap(convId =>
            convLabelIds.map(labelId => ({
              conversation_id: convId,
              label_id: labelId
            }))
          );
          await supabase.from('conversation_labels').insert(insertRows);
        }
      }
    }

    return {
      updated: tagsChanged,
      tags: nextTags,
      appliedAutoLabels: desiredSpecs.map(d => d.name),
      tenantLabels
    };
  } catch (err) {
    console.warn('[ContactAutoLabels] Aviso ao sincronizar etiquetas automáticas:', err?.message || err);
    return { updated: false, tags: Array.isArray(existingTags) ? existingTags : [] };
  }
}

/**
 * Extrai estatísticas reais de pedidos (quantidade deduplicada, valor total gasto e hábito Delivery/Retirada)
 * a partir dos cupons automáticos `"⭐ *Segue seu pedido* ⭐"` gravados em `public.messages`.
 */
export function extractPdvOrderStatsFromMessages(messages = []) {
  const seenOrderKeys = new Set();
  let totalSpent = 0;
  let deliveryCount = 0;
  let pickupCount = 0;
  let totemCount = 0;
  let lastOrderAt = null;

  for (const m of (Array.isArray(messages) ? messages : [])) {
    const txt = String(m?.text_content || '').trim();
    const isSegueCoupon = /Segue\s+seu\s+pedido/i.test(txt);
    const isPrepConfirmation =
      /SEU\s+PEDIDO\s+EST[ÁA]\s+SENDO\s+PREPARADO/i.test(txt) &&
      /DataDivas|Informa[çc][õo]es\s+do\s+Cliente|Itens\s+do\s+Pedido|Resumo\s+Financeiro/i.test(txt);
    if (!txt || (!isSegueCoupon && !isPrepConfirmation)) continue;

    const ts = String(m?.timestamp || m?.created_at || '');
    const pedMatch = txt.match(/\*?Pedido\s*N[°ºo]?\s*\*?\s*:\s*\*?\s*(\d+)/i);
    const senhaMatch = txt.match(/\*?Senha\s*N[°ºo]?\s*\*?\s*:\s*\*?\s*(\d+)/i);

    let dedupKey;
    if (pedMatch && pedMatch[1] && pedMatch[1] !== '0') {
      dedupKey = `ped:${pedMatch[1]}:${ts.slice(0, 7) || 'na'}`;
    } else if (senhaMatch && senhaMatch[1]) {
      dedupKey = `senha:${senhaMatch[1]}:${ts.slice(0, 13) || 'na'}`;
    } else if (isPrepConfirmation) {
      dedupKey = `prep:${ts.slice(0, 13) || m?.id || Math.random()}`;
    } else {
      dedupKey = `msg:${m?.id || ts.slice(0, 16) || Math.random()}`;
    }

    if (seenOrderKeys.has(dedupKey)) continue;
    seenOrderKeys.add(dedupKey);

    if (ts && (!lastOrderAt || ts > lastOrderAt)) {
      lastOrderAt = ts;
    }

    const totalMatch = txt.match(/(?:^|\r?\n)\s*(?:[🌟💰⭐\s]*)\*?Total\s*\*?\s*:\s*\*?\s*(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*,\d{2}|\d+(?:[.,]\d{2})?)/i);
    if (totalMatch && totalMatch[1]) {
      const normalizedNum = Number(
        totalMatch[1].replace(/\.(?=\d{3}(?:,|$))/g, '').replace(',', '.')
      );
      if (Number.isFinite(normalizedNum) && normalizedNum > 0) {
        totalSpent += normalizedNum;
      }
    }

    const hasSenhaOnly = Boolean(senhaMatch?.[1] && !pedMatch?.[1]);
    if (hasSenhaOnly) {
      totemCount++;
    }

    if (/RETIRADA\s+NO\s+BALC[ÃA]O|RETIRAR\s+NA\s+LOJA/i.test(txt)) {
      pickupCount++;
    } else if (/\*?End(?:ere[çc]o)?\s*\*?\s*:|\*?Taxa\s+de\s+entrega\s*\*?\s*:/i.test(txt)) {
      deliveryCount++;
    } else if (hasSenhaOnly) {
      pickupCount++;
    }
  }

  const ordersCount = seenOrderKeys.size;
  let preferredFulfillment = '';
  if (deliveryCount > 0 && deliveryCount >= pickupCount) {
    preferredFulfillment = 'delivery';
  } else if (totemCount > 0 && totemCount >= deliveryCount && totemCount === ordersCount) {
    preferredFulfillment = 'totem';
  } else if (pickupCount > deliveryCount) {
    preferredFulfillment = 'pickup';
  }

  return {
    ordersCount,
    totalSpent: Number(totalSpent.toFixed(2)),
    deliveryCount,
    pickupCount,
    totemCount,
    preferredFulfillment,
    lastOrderAt
  };
}

function mergeProfileWithPdvStats(existingProfile = {}, pdvStats = null) {
  const base = existingProfile && typeof existingProfile === 'object' ? { ...existingProfile } : {};
  if (base.courier_profile?.is_courier === true) return base;
  if (!pdvStats || pdvStats.ordersCount <= 0) return base;

  const prevCount = Math.max(
    Number(base.total_orders_count || 0) || 0,
    Number(base.gastrofood_orders_count || 0) || 0
  );
  const mergedCount = Math.max(prevCount, pdvStats.ordersCount);
  const prevSpent = Number(base.total_spent || 0) || 0;
  const mergedSpent = Number(Math.max(prevSpent, pdvStats.totalSpent).toFixed(2));
  const mergedTier = mergedCount > 2 ? 'super_cliente' : (mergedCount >= 1 ? 'conhecido' : (base.customer_tier || 'novo'));
  const mergedFulfillment =
    base.preferred_fulfillment && base.preferred_fulfillment !== 'ask'
      ? base.preferred_fulfillment
      : (pdvStats.preferredFulfillment || 'ask');

  return {
    ...base,
    total_orders_count: mergedCount,
    pdv_orders_count: pdvStats.ordersCount,
    ...(pdvStats.totemCount > 0 ? { totem_orders_count: Math.max(Number(base.totem_orders_count || 0) || 0, pdvStats.totemCount) } : {}),
    total_spent: mergedSpent,
    customer_tier: mergedTier,
    customer_tier_label: mergedTier === 'super_cliente' ? 'Super Cliente' : (mergedTier === 'conhecido' ? 'Cliente Conhecido' : 'Novo Cliente'),
    preferred_fulfillment: mergedFulfillment,
    last_order_at: base.last_order_at || pdvStats.lastOrderAt || null
  };
}

const tenantBackfillCooldownMap = new Map();
const TENANT_BACKFILL_COOLDOWN_MS = 10 * 60 * 1000;

/**
 * Atualiza imediatamente as etiquetas automáticas de uma conversa/contato quando um novo cupom
 * `"⭐ *Segue seu pedido* ⭐"` é disparado pelo PDV/automação.
 */
export async function syncContactAutoLabelsFromConversationPdv({
  supabase,
  tenantId,
  conversationId
} = {}) {
  if (!supabase || !tenantId || !conversationId) return { updated: false };
  try {
    const { data: conv } = await supabase
      .from('conversations')
      .select('id, contact_id')
      .eq('id', conversationId)
      .maybeSingle();
    if (!conv?.contact_id) return { updated: false };

    const [{ data: contact }, { data: convsForContact }] = await Promise.all([
      supabase.from('contacts').select('id, tags, customer_profile').eq('id', conv.contact_id).maybeSingle(),
      supabase.from('conversations').select('id').eq('tenant_id', tenantId).eq('contact_id', conv.contact_id)
    ]);
    if (!contact?.id) return { updated: false };

    if (contact.customer_profile?.courier_profile?.is_courier === true) {
      return await syncCustomerAutoLabels({
        supabase,
        tenantId,
        contactId: contact.id,
        customerProfile: contact.customer_profile,
        existingTags: Array.isArray(contact.tags) ? contact.tags : []
      });
    }

    const convIds = (convsForContact || []).map(c => c.id).filter(Boolean);
    let pdvQuery = supabase
      .from('messages')
      .select('id, timestamp, text_content')
      .eq('tenant_id', tenantId)
      .in('conversation_id', convIds.length > 0 ? convIds : [conversationId]);
    if (typeof pdvQuery.or === 'function') {
      pdvQuery = pdvQuery.or('text_content.ilike.%Segue seu pedido%,text_content.ilike.%SEU PEDIDO EST%SENDO PREPARADO%');
    } else if (typeof pdvQuery.ilike === 'function') {
      pdvQuery = pdvQuery.ilike('text_content', '%Segue seu pedido%');
    }
    const { data: pdvMsgs } = await pdvQuery
      .order('timestamp', { ascending: false })
      .limit(200);

    const pdvStats = extractPdvOrderStatsFromMessages(pdvMsgs || []);
    const mergedProfile = mergeProfileWithPdvStats(contact.customer_profile, pdvStats);

    if (pdvStats.ordersCount > 0) {
      await supabase
        .from('contacts')
        .update({ customer_profile: mergedProfile })
        .eq('id', contact.id);
    }

    return await syncCustomerAutoLabels({
      supabase,
      tenantId,
      contactId: contact.id,
      customerProfile: mergedProfile,
      existingTags: Array.isArray(contact.tags) ? contact.tags : []
    });
  } catch (err) {
    console.warn('[ContactAutoLabels] Aviso em syncContactAutoLabelsFromConversationPdv:', err?.message || err);
    return { updated: false };
  }
}

/**
 * Executa sincronização retroativa em lote para todos os contatos do tenant que já possuem
 * `customer_profile` preenchido OU histórico de cupons `"⭐ *Segue seu pedido* ⭐"` em `messages`.
 */
export async function backfillTenantContactAutoLabels({
  supabase,
  tenantId,
  limit = 1000,
  pdvMessageLimit = 4000,
  force = false
} = {}) {
  if (!supabase || !tenantId) {
    return { processed: 0, updated: 0 };
  }

  const now = Date.now();
  const lastRun = tenantBackfillCooldownMap.get(tenantId) || 0;
  if (!force && now - lastRun < TENANT_BACKFILL_COOLDOWN_MS) {
    return { processed: 0, updated: 0, skippedCooldown: true };
  }
  tenantBackfillCooldownMap.set(tenantId, now);

  // 1. Contatos com customer_profile já populado (ignorando JSON vazio '{}')
  let profileQuery = supabase
    .from('contacts')
    .select('id, tags, customer_profile')
    .eq('tenant_id', tenantId)
    .not('customer_profile', 'is', null);
  if (typeof profileQuery.neq === 'function') {
    profileQuery = profileQuery.neq('customer_profile', '{}');
  }
  const { data: profileContacts, error } = await profileQuery.limit(limit);

  if (error) {
    return { processed: 0, updated: 0, error: error?.message || null };
  }

  const contactsById = new Map();
  for (const c of (Array.isArray(profileContacts) ? profileContacts : [])) {
    if (c?.id) contactsById.set(c.id, c);
  }

  // 2. Histórico de cupons de pedidos do PDV ("Segue seu pedido") em public.messages
  const pdvStatsByContactId = new Map();
  const convIdsByContactId = new Map();
  try {
    if (typeof supabase.from === 'function') {
      const msgTable = supabase.from('messages');
      if (msgTable && typeof msgTable.select === 'function') {
        let mQuery = msgTable
          .select('id, conversation_id, timestamp, text_content')
          .eq('tenant_id', tenantId);
        if (typeof mQuery.ilike === 'function') {
          mQuery = mQuery.ilike('text_content', '%Segue seu pedido%');
          if (typeof mQuery.order === 'function') {
            mQuery = mQuery.order('timestamp', { ascending: false });
          }
          const { data: pdvMsgs } = await mQuery.limit(pdvMessageLimit);
          if (Array.isArray(pdvMsgs) && pdvMsgs.length > 0) {
            const msgsByConv = new Map();
            for (const m of pdvMsgs) {
              if (!m?.conversation_id) continue;
              if (!msgsByConv.has(m.conversation_id)) msgsByConv.set(m.conversation_id, []);
              msgsByConv.get(m.conversation_id).push(m);
            }

            const allConvIds = [...msgsByConv.keys()];
            const convToContact = new Map();
            for (let i = 0; i < allConvIds.length; i += 200) {
              const chunk = allConvIds.slice(i, i + 200);
              const { data: convChunk } = await supabase
                .from('conversations')
                .select('id, contact_id')
                .eq('tenant_id', tenantId)
                .in('id', chunk);
              for (const row of (convChunk || [])) {
                if (row?.id && row?.contact_id) {
                  convToContact.set(row.id, row.contact_id);
                  if (!convIdsByContactId.has(row.contact_id)) convIdsByContactId.set(row.contact_id, new Set());
                  convIdsByContactId.get(row.contact_id).add(row.id);
                }
              }
            }

            const msgsByContact = new Map();
            for (const [convId, list] of msgsByConv.entries()) {
              const cId = convToContact.get(convId);
              if (!cId) continue;
              if (!msgsByContact.has(cId)) msgsByContact.set(cId, []);
              msgsByContact.get(cId).push(...list);
            }

            const missingContactIds = [];
            for (const [cId, list] of msgsByContact.entries()) {
              const stats = extractPdvOrderStatsFromMessages(list);
              if (stats.ordersCount > 0) {
                pdvStatsByContactId.set(cId, stats);
                if (!contactsById.has(cId)) missingContactIds.push(cId);
              }
            }

            for (let i = 0; i < missingContactIds.length && contactsById.size < limit; i += 200) {
              const chunk = missingContactIds.slice(i, i + 200);
              const { data: cChunk } = await supabase
                .from('contacts')
                .select('id, tags, customer_profile')
                .eq('tenant_id', tenantId)
                .in('id', chunk);
              for (const c of (cChunk || [])) {
                if (c?.id && contactsById.size < limit) contactsById.set(c.id, c);
              }
            }
          }
        }
      }
    }
  } catch (pdvErr) {
    console.warn('[ContactAutoLabels] Aviso ao agregar histórico PDV para backfill:', pdvErr?.message || pdvErr);
  }

  let { data: cachedLabels } = await supabase
    .from('tenant_labels')
    .select('*')
    .eq('tenant_id', tenantId);
  cachedLabels = Array.isArray(cachedLabels) ? cachedLabels : [];

  // Pré-cria todas as etiquetas necessárias no tenant em uma única query
  const allDesiredSpecsMap = new Map();
  const preparedEntries = [];
  for (const c of contactsById.values()) {
    const pdvStats = pdvStatsByContactId.get(c.id) || null;
    const mergedProfile = mergeProfileWithPdvStats(c?.customer_profile, pdvStats);
    const desired = computeDesiredContactAutoLabels(mergedProfile);
    if (desired.length === 0) continue;
    for (const d of desired) {
      const k = stripEmojiAndNormalizeLabelKey(d.name);
      if (k && !allDesiredSpecsMap.has(k)) allDesiredSpecsMap.set(k, d);
    }
    preparedEntries.push({ contact: c, mergedProfile, desired, pdvStats });
  }

  if (allDesiredSpecsMap.size > 0) {
    const ensured = await ensureTenantAutoLabels({
      supabase,
      tenantId,
      desiredSpecs: [...allDesiredSpecsMap.values()],
      cachedTenantLabels: cachedLabels
    });
    cachedLabels = ensured.tenantLabels;
  }

  let processed = 0;
  let updated = 0;
  const BATCH_CONCURRENCY = 15;

  for (let i = 0; i < preparedEntries.length; i += BATCH_CONCURRENCY) {
    const slice = preparedEntries.slice(i, i + BATCH_CONCURRENCY);
    const results = await Promise.all(
      slice.map(async ({ contact, mergedProfile, pdvStats }) => {
        const prevOrders = Number(contact?.customer_profile?.total_orders_count || 0) || 0;
        if (pdvStats && pdvStats.ordersCount > prevOrders) {
          await supabase
            .from('contacts')
            .update({ customer_profile: mergedProfile })
            .eq('id', contact.id);
        }
        return syncCustomerAutoLabels({
          supabase,
          tenantId,
          contactId: contact.id,
          customerProfile: mergedProfile,
          existingTags: Array.isArray(contact.tags) ? contact.tags : [],
          cachedTenantLabels: cachedLabels
        });
      })
    );
    for (const res of results) {
      processed++;
      if (res?.updated) updated++;
    }
  }

  return { processed, updated };
}
