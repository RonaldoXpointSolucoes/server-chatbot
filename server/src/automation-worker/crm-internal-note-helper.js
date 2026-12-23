/**
 * Internal CRM Diagnostic Note Helper (`contact_notes` table).
 *
 * CRITICAL SAFETY INVARIANT:
 * Writes EXCLUSIVELY to `public.contact_notes` (the internal amber "Anotação CRM" timeline),
 * NEVER to `public.messages` or `public.outbound_queue`. Content recorded here is 100%
 * private to human operators in the CRM dashboard and can NEVER be sent to the customer's WhatsApp.
 */

const recentCrmNotesTracker = new Map();
const DEFAULT_DEDUP_WINDOW_MS = 5 * 60 * 1000; // 5 minutes (exact signature)
export const CATEGORY_CONV_DEDUP_WINDOW_MS = 90_000; // 90s per (conversationId, category)
export const CROSS_HANDOFF_ANOMALY_DEDUP_WINDOW_MS = 45_000; // 45s across human_handoff <-> ai_reported_anomaly

const CROSS_HANDOFF_ANOMALY_CATEGORIES = new Set([
  'human_handoff',
  'ai_reported_anomaly'
]);

function resolveEffectivePrinterAlertStatus(printerAlertStatus = null, printerAlertDispatched = null) {
  const norm = typeof printerAlertStatus === 'string'
    ? printerAlertStatus.trim().toLowerCase()
    : '';
  if (
    norm === 'dispatched' ||
    norm === 'throttled_already_sent' ||
    norm === 'unavailable'
  ) {
    return norm;
  }
  if (printerAlertDispatched === true) return 'dispatched';
  if (printerAlertDispatched === false) return 'unavailable';
  return null;
}

export function resetCrmNoteDedupCacheForTests() {
  recentCrmNotesTracker.clear();
}

function pruneDedupCache(now = Date.now()) {
  if (recentCrmNotesTracker.size < 200) return;
  for (const [k, ts] of recentCrmNotesTracker.entries()) {
    if (now - ts > DEFAULT_DEDUP_WINDOW_MS) {
      recentCrmNotesTracker.delete(k);
    }
  }
}

function formatBrl(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return 'R$ 0,00';
  return `R$ ${num.toFixed(2).replace('.', ',')}`;
}

export function summarizeOrderPayloadForCrmNote(orderPayload) {
  const jsOrder = (orderPayload?.jsOrder && typeof orderPayload.jsOrder === 'object')
    ? orderPayload.jsOrder
    : (orderPayload && typeof orderPayload === 'object' ? orderPayload : null);
  if (!jsOrder) return '';

  const lines = [];
  const items = Array.isArray(jsOrder.items) ? jsOrder.items : [];
  if (items.length > 0) {
    lines.push('🛒 Itens do pedido:');
    for (const it of items.slice(0, 12)) {
      const amt = Number(it?.amount || 1);
      const name = String(it?.name || 'Item').trim();
      const price = Number(it?.price || 0);
      const customs = Array.isArray(it?.itemsCuston)
        ? it.itemsCuston
            .map(c => {
              const cName = String(c?.name || '').trim();
              if (!cName) return '';
              const cPrice = Number(c?.price || 0);
              return cPrice > 0 ? `${cName} (+${formatBrl(cPrice)})` : cName;
            })
            .filter(Boolean)
        : [];
      const customSuffix = customs.length > 0 ? ` [${customs.join(', ')}]` : '';
      const obsSuffix = it?.complement ? ` (Obs: ${String(it.complement).trim()})` : '';
      lines.push(`• ${amt}x ${name} — ${formatBrl(price)}${customSuffix}${obsSuffix}`);
    }
  }

  const subTotal = Number(jsOrder.subTotal || 0);
  const txDelivery = Number(jsOrder.txDelivery || 0);
  const discount = Number(jsOrder.discount || 0);
  const netTotal = Number(jsOrder.received || Math.max(0, subTotal + txDelivery - discount));
  const pagto = String(jsOrder.pagto || '').trim();
  const modality = Number(jsOrder.module) === 2 ? 'Retirada no balcão' : 'Entrega (Delivery)';

  if (subTotal > 0 || netTotal > 0 || pagto) {
    const finParts = [
      `Modalidade: ${modality}`,
      subTotal > 0 ? `Subtotal: ${formatBrl(subTotal)}` : '',
      Number(jsOrder.module) !== 2 ? `Taxa: ${formatBrl(txDelivery)}` : '',
      discount > 0 ? `Desconto: -${formatBrl(discount)}` : '',
      netTotal > 0 ? `Total: ${formatBrl(netTotal)}` : '',
      pagto ? `Pagamento: ${pagto}` : ''
    ].filter(Boolean);
    lines.push(`💰 ${finParts.join(' | ')}`);
  }

  const addr = jsOrder.address;
  if (addr && typeof addr === 'object' && Number(jsOrder.module) !== 2) {
    const addrParts = [
      [addr.Logradouro, addr.Numero].filter(Boolean).join(', '),
      addr.Complemento ? `(${addr.Complemento})` : '',
      addr.Bairro || '',
      [addr.Cidade, addr.Uf].filter(Boolean).join('/')
    ].filter(Boolean);
    if (addrParts.length > 0) {
      lines.push(`📍 Endereço: ${addrParts.join(' - ')}`);
    }
  }

  return lines.join('\n');
}

/**
 * Formats a clean, operator-friendly internal CRM diagnostic note in Portuguese.
 */
export function formatAiCrmDiagnosticNote({
  headerTag = '',
  title = 'Anomalia Registrada pela IA',
  difficulty = '',
  technicalReason = '',
  escalationReason = '',
  actionTaken = '',
  printerAlertDispatched = null,
  printerAlertStatus = null,
  orderNumber = '',
  orderId = '',
  clientLastMessage = '',
  orderPayload = null
} = {}) {
  const sections = [];
  sections.push(headerTag ? String(headerTag).trim() : `🤖 [DIAGNÓSTICO INTERNO IA — ANOTAÇÃO CRM]`);
  sections.push(`⚠️ ${String(title || 'Anomalia Registrada pela IA').trim()}`);

  if (orderNumber || orderId) {
    const ref = [
      orderNumber ? `#${String(orderNumber).replace(/^#/, '')}` : '',
      orderId ? `(ID: ${orderId})` : ''
    ].filter(Boolean).join(' ');
    sections.push(`🧾 Pedido vinculado: ${ref}`);
  }

  if (difficulty) {
    sections.push(`📌 O que ocorreu: ${String(difficulty).trim()}`);
  }

  if (technicalReason) {
    sections.push(`🔧 Motivo técnico: ${String(technicalReason).trim().slice(0, 420)}`);
  }

  if (clientLastMessage) {
    sections.push(`💬 Última mensagem do cliente: "${String(clientLastMessage).replace(/\s+/g, ' ').trim().slice(0, 220)}"`);
  }

  const orderSummary = summarizeOrderPayloadForCrmNote(orderPayload);
  if (orderSummary) {
    sections.push(orderSummary);
  }

  const actions = [];
  const resolvedPrinterStatus = resolveEffectivePrinterAlertStatus(
    printerAlertStatus,
    printerAlertDispatched
  );
  if (resolvedPrinterStatus === 'dispatched') {
    actions.push('🖨️ Aviso impresso no caixa/cozinha automaticamente.');
  } else if (resolvedPrinterStatus === 'throttled_already_sent') {
    actions.push('🖨️ Aviso já impresso anteriormente no caixa/cozinha nesta conversa (proteção anti-duplicidade 30m).');
  } else if (resolvedPrinterStatus === 'unavailable') {
    actions.push('🖨️ Aviso na impressora não disparado (não configurado ou indisponível).');
  }
  if (actionTaken) {
    actions.push(String(actionTaken).trim());
  }
  if (actions.length > 0) {
    sections.push(`⚙️ Ação executada: ${actions.join(' ')}`);
  }

  if (escalationReason) {
    sections.push(`👤 Motivo do acionamento / orientação ao operador: ${String(escalationReason).trim()}`);
  }

  return sections.join('\n');
}

/**
 * Inserts an internal diagnostic note into `public.contact_notes` with automatic deduplication.
 * Never throws so it can never disrupt the main conversation flow.
 */
export async function recordAiCrmInternalNote({
  supabase,
  supabaseClient = undefined,
  tenantId,
  contactId,
  conversationId = null,
  category = 'ai_anomaly',
  headerTag = '',
  title = 'Anomalia Registrada pela IA',
  difficulty = '',
  technicalReason = '',
  escalationReason = '',
  actionTaken = '',
  printerAlertDispatched = null,
  printerAlertStatus = null,
  orderNumber = '',
  orderId = '',
  clientLastMessage = '',
  orderPayload = null,
  createdByName = '🤖 Luna IA (Diagnóstico CRM)',
  dedupWindowMs = DEFAULT_DEDUP_WINDOW_MS,
  nowMs = undefined
} = {}) {
  try {
    let db = supabase !== undefined ? supabase : supabaseClient;
    if (db === undefined) {
      try {
        const mod = await import('../supabase.js');
        db = mod.supabase || null;
      } catch {
        db = null;
      }
    }

    if (!db || typeof db.from !== 'function' || !tenantId || !contactId) {
      return { recorded: false, reason: 'missing_context' };
    }

    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    pruneDedupCache(now);

    const cleanTenantId = String(tenantId).trim();
    const cleanContactId = String(contactId).trim();
    const cleanConvId = conversationId ? String(conversationId).trim() : '';
    const normCategory = String(category || 'ai_anomaly').trim().toLowerCase();

    const dedupSignature = [
      cleanTenantId,
      cleanContactId,
      normCategory,
      String(title || '').trim().slice(0, 80),
      String(technicalReason || difficulty || escalationReason || '').trim().slice(0, 120)
    ].join('|');

    const convCategoryKey = cleanConvId
      ? `conv_cat|${cleanTenantId}|${cleanConvId}|${normCategory}`
      : null;
    const isHandoffOrAnomaly = CROSS_HANDOFF_ANOMALY_CATEGORIES.has(normCategory);
    const crossHandoffAnomalyKey = (cleanConvId && isHandoffOrAnomaly)
      ? `conv_cross_ha|${cleanTenantId}|${cleanConvId}`
      : null;

    if (dedupWindowMs > 0) {
      // 1) Cross-category suppression (`human_handoff` <-> `ai_reported_anomaly`) within 45s on same conversationId
      if (crossHandoffAnomalyKey) {
        const prevCrossTs = recentCrmNotesTracker.get(crossHandoffAnomalyKey);
        if (prevCrossTs !== undefined && (now - prevCrossTs) < CROSS_HANDOFF_ANOMALY_DEDUP_WINDOW_MS) {
          return {
            recorded: false,
            deduplicated: true,
            reason: 'cross_handoff_anomaly_45s_window'
          };
        }
      }

      // 2) Per-(conversationId, category) deduplication within 90s regardless of rephrased LLM title
      if (convCategoryKey) {
        const prevConvCatTs = recentCrmNotesTracker.get(convCategoryKey);
        if (prevConvCatTs !== undefined && (now - prevConvCatTs) < CATEGORY_CONV_DEDUP_WINDOW_MS) {
          return {
            recorded: false,
            deduplicated: true,
            reason: 'conversation_category_90s_window'
          };
        }
      }

      // 3) Exact signature deduplication within dedupWindowMs (default 5m)
      const prevTs = recentCrmNotesTracker.get(dedupSignature);
      if (prevTs !== undefined && (now - prevTs) < dedupWindowMs) {
        return { recorded: false, deduplicated: true, reason: 'exact_signature_window' };
      }
    }

    const keysToRollback = [];
    const rememberKey = (key) => {
      if (!key) return;
      const hadPrev = recentCrmNotesTracker.has(key);
      const prevVal = recentCrmNotesTracker.get(key);
      recentCrmNotesTracker.set(key, now);
      keysToRollback.push({ key, hadPrev, prevVal });
    };

    rememberKey(dedupSignature);
    rememberKey(convCategoryKey);
    rememberKey(crossHandoffAnomalyKey);

    const resolvedPrinterStatus = resolveEffectivePrinterAlertStatus(
      printerAlertStatus,
      printerAlertDispatched
    );

    const content = formatAiCrmDiagnosticNote({
      headerTag,
      title,
      difficulty,
      technicalReason,
      escalationReason,
      actionTaken,
      printerAlertDispatched,
      printerAlertStatus: resolvedPrinterStatus,
      orderNumber,
      orderId,
      clientLastMessage,
      orderPayload
    });

    const row = {
      tenant_id: tenantId,
      contact_id: contactId,
      content,
      created_by_name: createdByName,
      media_url: null,
      media_type: null,
      media_metadata: {
        source: 'ai_diagnostic_crm_note',
        category,
        ...(conversationId ? { conversation_id: conversationId } : {}),
        ...(orderNumber ? { order_number: String(orderNumber) } : {}),
        ...(orderId ? { order_id: String(orderId) } : {}),
        ...(resolvedPrinterStatus
          ? {
              printer_alert_status: resolvedPrinterStatus,
              printer_alert_dispatched: resolvedPrinterStatus === 'dispatched'
            }
          : (printerAlertDispatched !== null
              ? { printer_alert_dispatched: Boolean(printerAlertDispatched) }
              : {}))
      },
      is_task: false,
      assigned_to: null,
      checklist_items: [],
      task_completed: false
    };

    const insertQuery = db.from('contact_notes').insert(row);
    let data = null;
    let error = null;

    if (insertQuery && typeof insertQuery.select === 'function') {
      const res = await insertQuery.select().single();
      data = res?.data || null;
      error = res?.error || null;
    } else {
      const res = await insertQuery;
      data = res?.data || null;
      error = res?.error || null;
    }

    if (error) {
      for (const item of keysToRollback) {
        if (item.hadPrev) {
          recentCrmNotesTracker.set(item.key, item.prevVal);
        } else {
          recentCrmNotesTracker.delete(item.key);
        }
      }
      console.warn(`[CrmInternalNote] Falha ao gravar Anotação CRM interna para contato ${contactId}:`, error.message || error);
      return { recorded: false, error: error.message || String(error) };
    }

    console.log(`[CrmInternalNote] ✏️ Anotação CRM interna registrada com sucesso para contato ${contactId} (${category}).`);
    return { recorded: true, note: data || row, content };
  } catch (err) {
    console.warn(`[CrmInternalNote] Exceção ao registrar Anotação CRM interna:`, err?.message || err);
    return { recorded: false, error: err?.message || String(err) };
  }
}

export const createInternalCrmNote = recordAiCrmInternalNote;
