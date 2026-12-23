/**
 * Monitor Proativo de Acompanhamento de Pedidos Pix Pendentes (Status=1 no GastroFood)
 * (`pix-followup-manager.js`)
 *
 * Impede que clientes com pedido gerado em `Pix Online` (`BnPedido.Status = 1`, ainda fora do PDV/cozinha)
 * fiquem aguardando em silêncio achando que o pedido já está sendo preparado (caso forense Vanessa #14486).
 *
 * Regras de Segurança e Arquitetura (espelhando `closingSoonNudgeManager`):
 * 1. Varredura a cada 60s, estritamente suspensa em `APP_ENV === 'alpha'`, `IS_LOCAL_DEV === 'true'`
 *    ou `DISABLE_AUTO_START_SESSIONS === 'true'` (`forceRun: true` permitido em testes unitários).
 * 2. Janela estrita: `pix_payment_links.status = 'PENDING'` com idade entre `15 min` e `90 min`
 *    (NUNCA toca em pedidos históricos com mais de 90 minutos!).
 * 3. Verifica lease ativo do node (`isInstanceAllowedForNodeFn` + `hasActiveSessionLeaseFn`), conversa
 *    ativa não pausada (`status !== 'resolved'`, `!ai_paused`, `!ai_paused_manually`), ausência de
 *    comprovante/troca recente em voo nos últimos 3 min e loja aberta (`checkGastrofoodStoreOpen`).
 * 4. Verifica `BnPedido` ao vivo no GastroFood (via import dinâmico de `./gastrofood-payment-switch.js`
 *    com fallback HTTP direto `GET <baseUrl>/BnPedido(<order_id>)`):
 *    - `Status >= 2 && Status !== 9` ou cupom DataDivas PDV no chat -> auto-cura `status = 'PAID'` e NÃO envia lembrete!
 *    - `Status === 9` -> atualiza `status = 'CANCELLED'` e NÃO envia lembrete!
 *    - `Status === 1` e loja aberta -> envia 1 único lembrete consultivo e empático oferecendo 3 caminhos
 *      sem atrito (enviar comprovante, pedir Pix Copia e Cola ou converter para Cartão/Dinheiro na entrega).
 */

import {
  cleanGastrofoodUuid,
  checkGastrofoodStoreOpen
} from './gastrofood-order-firewall.js';
import {
  formatBrlCurrency,
  resolvePixPublicBaseUrl,
  markPixPaymentLinksPaid,
  markPixPaymentLinksStatus,
  markCachedPixPaymentLinksStatus
} from '../pix/pix-link-service.js';

const DEFAULT_GASTROFOOD_TOKEN =
  'Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJpYXQiOjE1OTgyNzA4NTksImV4cCI6MTg5MzQxMzI1OX0.mhHkRKeJgvfHmKDe4cZFKLAJKUBVplIlB5GJVBMkjQw';
const DEFAULT_NUVEM_BASE_URL = 'https://service.xpointsolucoes.com.br:8443/v6/server/nuvem';

export const PIX_FOLLOWUP_SWEEP_INTERVAL_MS = 60_000; // 60s
export const DEFAULT_FOLLOWUP_DELAY_MS = 15 * 60 * 1000; // 15 min
export const MAX_LOOKBACK_MS = 90 * 60 * 1000; // 90 min
export const TURN_IN_FLIGHT_WINDOW_MS = 3 * 60 * 1000; // 3 min
const SENT_TRACKER_RETENTION_MS = 6 * 60 * 60 * 1000; // 6h

const FOLLOWUP_TEXT_IDEMPOTENCY_REGEX =
  /aguardando.*confirma[cç][aã]o.*pix.*liberar.*cozinha/i;
const PDV_COUPON_OR_PAID_MSG_REGEX =
  /(?:⭐\s*\*?Segue\s+seu\s+pedido\*?\s*⭐|Segue\s+seu\s+pedido|SEU\s+PEDIDO\s+EST[ÁA]\s+SENDO\s+PREPARADO|SEU\s+PEDIDO\s+EST[ÁA]\s+A\s+CAMINHO|SEU\s+PEDIDO\s+FOI\s+CONCLU[ÍI]DO|\bpagamento\s+(?:via\s+pix\s+|pix\s+)?(?:confirmado|aprovado|recebido|identificado)\b)/i;
const RECEIPT_TEXT_REGEX = /\b(?:comprovante|paguei|j[aá]\s+fiz\s+o\s+pix|pix\s+feito|pix\s+enviado)\b/i;
const PAYMENT_SWITCH_TEXT_REGEX = /\b(?:cart[aã]o|cr[eé]dito|d[eé]bito|dinheiro|maquininha)\b/i;

function buildAuthHeader(token) {
  const t = String(token || DEFAULT_GASTROFOOD_TOKEN).trim();
  return t.toLowerCase().startsWith('bearer ') ? t : `Bearer ${t}`;
}

function deriveGastrofoodNuvemBaseUrl(companySettings = {}) {
  const candidates = [
    companySettings?.status_pedido_json_url,
    companySettings?.pedido_json_url,
    companySettings?.cliente_json_url,
    companySettings?.cardapio_json_url,
    companySettings?.horario_json_url
  ].filter(Boolean);

  for (const raw of candidates) {
    try {
      const parsed = new URL(String(raw));
      if (parsed.origin && parsed.origin !== 'null') {
        return `${parsed.origin}/v6/server/nuvem`;
      }
    } catch {}
  }
  return DEFAULT_NUVEM_BASE_URL;
}

function extractCustomerFirstName(rawName = '') {
  const cleaned = String(rawName || '').trim();
  if (!cleaned) return '';
  if (/^(?:cliente|cliente\s+simulador|visitante|usuario|usuário|\+?\d[\d\s()-]+)$/i.test(cleaned)) {
    return '';
  }
  const firstToken = cleaned.split(/\s+/)[0]?.replace(/^[^A-Za-zÀ-ÿ]+|[^A-Za-zÀ-ÿ]+$/g, '') || '';
  if (firstToken.length < 2 || /^\d+$/.test(firstToken)) return '';
  return firstToken;
}

function isMissingColumnDbError(err) {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || err || '').toLowerCase();
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    msg.includes('could not find') ||
    msg.includes('column') && msg.includes('does not exist')
  );
}

/**
 * Constrói a mensagem consultiva, transparente e empática de acompanhamento de 15 minutos
 * para pedidos `Pix Online` ainda com `Status = 1` (não liberados para o PDV/cozinha).
 */
export function buildPendingPixFollowUpMessage({
  customerFirstName = '',
  orderNumber = '',
  amountFormatted = '',
  shortUrl = ''
} = {}) {
  const firstName = extractCustomerFirstName(customerFirstName);
  const greeting = firstName ? `Oi, ${firstName}! Tudo bem? 😊` : 'Oi! Tudo bem? 😊';

  const cleanOrderNum = String(orderNumber || '').replace(/^#/, '').trim();
  const orderLabel = cleanOrderNum ? `Pedido *#${cleanOrderNum}*` : 'seu pedido';
  const cleanAmount = String(amountFormatted || '').trim();
  const amountClause = cleanAmount ? ` (${cleanAmount})` : '';
  const cleanUrl = String(shortUrl || '').trim();
  const linkNote = cleanUrl ? `\n🔗 Link rápido do Pix: ${cleanUrl}` : '';

  return (
    `${greeting}\n\n` +
    `Passando com carinho para te avisar que o ${orderLabel}${amountClause} já está montado e reservado aqui para você, ` +
    `porém no sistema Pix Online ele ainda consta *aguardando a confirmação do pagamento Pix (ou o envio do comprovante) para liberar o preparo na cozinha*.\n\n` +
    `Como fica melhor para você agora?\n` +
    `1️⃣ *Já realizou o Pix?* Pode enviar o comprovante por aqui mesmo que já conferimos na hora;\n` +
    `2️⃣ *Teve dificuldade com o link?* É só me pedir o código *Pix Copia e Cola* direto aqui na conversa;${linkNote}\n` +
    `3️⃣ *Prefere pagar na entrega?* Responda *"Cartão de Crédito"*, *"Cartão de Débito"* ou *"Dinheiro"* que já alteramos agora mesmo para liberar seu pedido imediatamente para a cozinha! 🍔`
  );
}

export class PixFollowUpManager {
  constructor(deps = {}) {
    this.supabase = null;
    this.nodeId = null;
    this.env = null;
    this.isInstanceAllowedForNodeFn = null;
    this.hasActiveSessionLeaseFn = null;
    this.sendWhatsAppTextFn = null;
    this.fetchImpl = globalThis.fetch;
    this.checkGastrofoodStoreOpenFn = null;
    this.inspectLiveOrderStatusFn = null;
    this.sweepIntervalMs = PIX_FOLLOWUP_SWEEP_INTERVAL_MS;

    this.sentFollowUps = new Map(); // shortCode -> timestampMs
    this.intervalId = null;
    this.sweepInFlight = false;

    this.configure(deps);
  }

  configure(deps = {}) {
    if (deps.supabase !== undefined) this.supabase = deps.supabase;
    if (deps.nodeId !== undefined) this.nodeId = deps.nodeId;
    if (deps.env !== undefined) this.env = deps.env;
    if (deps.isInstanceAllowedForNodeFn !== undefined) {
      this.isInstanceAllowedForNodeFn = deps.isInstanceAllowedForNodeFn;
    }
    if (deps.hasActiveSessionLeaseFn !== undefined) {
      this.hasActiveSessionLeaseFn = deps.hasActiveSessionLeaseFn;
    }
    if (deps.sendWhatsAppTextFn !== undefined) {
      this.sendWhatsAppTextFn = deps.sendWhatsAppTextFn;
    }
    if (deps.fetchImpl !== undefined) {
      this.fetchImpl = deps.fetchImpl || globalThis.fetch;
    }
    if (deps.checkGastrofoodStoreOpenFn !== undefined) {
      this.checkGastrofoodStoreOpenFn = deps.checkGastrofoodStoreOpenFn;
    }
    if (deps.inspectLiveOrderStatusFn !== undefined) {
      this.inspectLiveOrderStatusFn = deps.inspectLiveOrderStatusFn;
    }
    if (deps.sweepIntervalMs !== undefined && Number(deps.sweepIntervalMs) > 0) {
      this.sweepIntervalMs = Number(deps.sweepIntervalMs);
    }
    return this;
  }

  isSuspendedByEnv() {
    const envObj = this.env || process.env || {};
    const appEnv = String(envObj.APP_ENV || '').trim().toLowerCase();
    return (
      appEnv === 'alpha' ||
      String(envObj.IS_LOCAL_DEV || '').trim().toLowerCase() === 'true' ||
      String(envObj.DISABLE_AUTO_START_SESSIONS || '').trim().toLowerCase() === 'true'
    );
  }

  start() {
    if (this.isSuspendedByEnv()) {
      console.log(
        '[PixFollowUpManager] Suspenso automaticamente (APP_ENV=alpha / IS_LOCAL_DEV / DISABLE_AUTO_START_SESSIONS).'
      );
      return false;
    }
    if (this.intervalId) return true;

    const intervalMs = Number(this.sweepIntervalMs) > 0
      ? Number(this.sweepIntervalMs)
      : PIX_FOLLOWUP_SWEEP_INTERVAL_MS;

    console.log(
      `[PixFollowUpManager] Inicializando monitor proativo de Pix pendente (15m..90m, sweep=${Math.round(
        intervalMs / 1000
      )}s)...`
    );
    this.intervalId = setInterval(() => {
      this.runSweepOnce().catch((err) => {
        console.warn('[PixFollowUpManager] Aviso no sweep periódico de Pix pendente:', err?.message || err);
      });
    }, intervalMs);
    this.intervalId.unref?.();
    return true;
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  resetForTests() {
    this.stop();
    this.sentFollowUps.clear();
    this.sweepInFlight = false;
  }

  _pruneSentFollowUps(nowMs = Date.now()) {
    if (this.sentFollowUps.size < 250) return;
    for (const [code, ts] of this.sentFollowUps.entries()) {
      if (nowMs - Number(ts || 0) > SENT_TRACKER_RETENTION_MS) {
        this.sentFollowUps.delete(code);
      }
    }
  }

  async _persistFollowupSentAt(db, shortCode, nowIso) {
    if (!shortCode) return false;
    try {
      markCachedPixPaymentLinksStatus({
        shortCode,
        status: 'PENDING',
        followupSentAt: nowIso
      });
    } catch {}
    if (!db) return false;
    try {
      const { error } = await db
        .from('pix_payment_links')
        .update({ followup_sent_at: nowIso, updated_at: nowIso })
        .eq('short_code', shortCode);

      if (!error) return true;

      if (isMissingColumnDbError(error)) {
        const retry = await db
          .from('pix_payment_links')
          .update({ followup_sent_at: nowIso })
          .eq('short_code', shortCode);
        return !retry?.error;
      }
    } catch {}
    return false;
  }

  async _updatePixLinkStatus(db, shortCode, nextStatus, nowIso = new Date().toISOString()) {
    if (!db || !shortCode || !nextStatus) return false;
    try {
      if (nextStatus === 'PAID') {
        await markPixPaymentLinksPaid({ shortCode, supabaseClient: db }).catch(() => {});
      } else {
        await markPixPaymentLinksStatus({
          shortCode,
          status: nextStatus,
          supabaseClient: db
        }).catch(() => {});
      }
      const { error } = await db
        .from('pix_payment_links')
        .update({ status: nextStatus, updated_at: nowIso })
        .eq('short_code', shortCode);

      if (error && isMissingColumnDbError(error)) {
        const retry = await db
          .from('pix_payment_links')
          .update({ status: nextStatus })
          .eq('short_code', shortCode);
        return !retry?.error;
      }
      return !error;
    } catch {
      return false;
    }
  }

  async _inspectLiveBnPedidoFallback({
    companySettings = {},
    orderId = null,
    orderNumber = null,
    clientGuid = null,
    fetchFn
  } = {}) {
    if (typeof fetchFn !== 'function') {
      return { ok: false, found: false, reason: 'missing_fetch_impl' };
    }

    const nuvemBaseUrl = deriveGastrofoodNuvemBaseUrl(companySettings);
    const token =
      companySettings?.status_pedido_json_token ||
      companySettings?.pedido_json_token ||
      companySettings?.cliente_json_token ||
      DEFAULT_GASTROFOOD_TOKEN;
    const headers = {
      Authorization: buildAuthHeader(token),
      Accept: 'application/json'
    };

    const cleanOrderId = cleanGastrofoodUuid(orderId || '');
    const cleanStoreId = cleanGastrofoodUuid(companySettings?.gfood_store_id || '');
    const cleanClientGuid = cleanGastrofoodUuid(clientGuid || '');
    const cleanOrderNumber = String(orderNumber || '').replace(/\D/g, '');

    try {
      let bnRow = null;

      if (cleanOrderId) {
        const res = await fetchFn(`${nuvemBaseUrl}/BnPedido(${cleanOrderId})`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(7000)
        });
        if (res?.status === 404) {
          return { ok: true, found: false, status: null };
        }
        if (res?.ok) {
          const json = await res.json().catch(() => null);
          if (Array.isArray(json?.value)) {
            bnRow = json.value[0] || null;
          } else if (json && typeof json === 'object') {
            bnRow = json;
          }
        } else if (res && !res.ok) {
          return { ok: false, found: false, httpStatus: res.status };
        }
      }

      if (!bnRow && cleanOrderNumber && (cleanStoreId || cleanClientGuid)) {
        const filterParts = [];
        if (cleanStoreId) filterParts.push(`FkUsuarioEstab eq ${cleanStoreId}`);
        if (cleanClientGuid) filterParts.push(`FkUsuarioCliente eq ${cleanClientGuid}`);
        filterParts.push(`CdPedido eq ${Number(cleanOrderNumber)}`);
        const url =
          `${nuvemBaseUrl}/BnPedido?$filter=${encodeURIComponent(filterParts.join(' and '))}` +
          `&$orderby=${encodeURIComponent('DataHora desc')}&$top=1`;

        const res = await fetchFn(url, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(7000)
        });
        if (res?.ok) {
          const json = await res.json().catch(() => null);
          const rows = Array.isArray(json?.value) ? json.value : (Array.isArray(json) ? json : []);
          bnRow = rows[0] || null;
        } else if (res && !res.ok) {
          return { ok: false, found: false, httpStatus: res.status };
        }
      }

      if (!bnRow) {
        return { ok: true, found: false, status: null };
      }

      const rawStatus = bnRow.Status ?? bnRow.status;
      const numericStatus = Number(rawStatus);
      if (!Number.isFinite(numericStatus)) {
        return { ok: false, found: false, status: null };
      }

      return {
        ok: true,
        found: true,
        orderId: cleanOrderId || cleanGastrofoodUuid(bnRow.IdPedido || bnRow.idPedido || ''),
        orderNumber: String(bnRow.CdPedido ?? bnRow.cdPedido ?? orderNumber ?? ''),
        status: numericStatus,
        isUnpaidPixWaitingGateway: numericStatus === 1,
        isIntegratedInPdv: numericStatus >= 2 && numericStatus !== 9,
        isCancelled: numericStatus === 9
      };
    } catch (err) {
      return { ok: false, found: false, error: err?.message || String(err) };
    }
  }

  async _inspectLiveGastrofoodStatus({ companySettings, orderId, orderNumber, clientGuid }) {
    const fetchFn = this.fetchImpl || globalThis.fetch;

    if (typeof this.inspectLiveOrderStatusFn === 'function') {
      return this.inspectLiveOrderStatusFn({
        companySettings,
        orderId,
        orderNumber,
        clientGuid,
        fetchImpl: fetchFn
      });
    }

    try {
      const mod = await import('./gastrofood-payment-switch.js');
      if (typeof mod?.inspectLiveGastrofoodOrderStatus === 'function') {
        const res = await mod.inspectLiveGastrofoodOrderStatus({
          companySettings,
          orderId,
          orderNumber,
          clientGuid,
          fetchImpl: fetchFn
        });
        if (res && typeof res === 'object') {
          return res;
        }
      }
    } catch {
      // Module not merged yet or standalone unit test — fall back to built-in direct BnPedido fetch
    }

    return this._inspectLiveBnPedidoFallback({
      companySettings,
      orderId,
      orderNumber,
      clientGuid,
      fetchFn
    });
  }

  async _persistOutboundFollowUpMessage({
    db,
    tenantId,
    instanceId,
    conversationId,
    contact,
    messageText,
    whatsappMessageId,
    metadata,
    nowIso
  }) {
    const rawPayload = {
      ...metadata,
      bot_name: 'Luna IA',
      metadata
    };

    const fullRow = {
      tenant_id: tenantId,
      instance_id: instanceId || null,
      conversation_id: conversationId,
      direction: 'outbound',
      message_type: 'text',
      status: 'sent',
      text_content: messageText,
      whatsapp_message_id: whatsappMessageId,
      sender_type: 'bot',
      timestamp: nowIso,
      metadata,
      raw_payload: rawPayload
    };

    let savedMsg = null;
    try {
      const q1 = db.from('messages').insert([fullRow]);
      const res1 = typeof q1?.select === 'function' ? await q1.select('*') : await q1;
      if (res1?.error && isMissingColumnDbError(res1.error)) {
        const { metadata: _omittedMeta, ...fallbackRow } = fullRow;
        const q2 = db.from('messages').insert([fallbackRow]);
        const res2 = typeof q2?.select === 'function' ? await q2.select('*') : await q2;
        savedMsg = Array.isArray(res2?.data) ? res2.data[0] : res2?.data || null;
      } else {
        savedMsg = Array.isArray(res1?.data) ? res1.data[0] : res1?.data || null;
      }
    } catch {}

    try {
      await db
        .from('conversations')
        .update({
          updated_at: nowIso,
          last_message_at: nowIso,
          last_message_preview: messageText.slice(0, 100)
        })
        .eq('id', conversationId);
    } catch {}

    return savedMsg;
  }

  async _dispatchOutboundWhatsAppFollowUp({
    db,
    row,
    conv,
    contact,
    messageText,
    metadata,
    nowIso
  }) {
    const tenantId = conv.tenant_id || row.tenant_id;
    const instanceId = conv.instance_id || null;
    const rawPhoneDigits = String(contact?.phone || '').replace(/\D/g, '');
    const jid =
      contact?.whatsapp_jid ||
      (rawPhoneDigits ? `${rawPhoneDigits}@s.whatsapp.net` : '');

    if (!jid) {
      return { sent: false, reason: 'missing_contact_jid' };
    }

    // 1. Custom injected sender (unit tests or explicit override)
    if (typeof this.sendWhatsAppTextFn === 'function') {
      const customRes = await this.sendWhatsAppTextFn({
        tenantId,
        instanceId,
        conversationId: conv.id,
        contactId: conv.contact_id,
        jid,
        phone: contact?.phone || rawPhoneDigits,
        text: messageText,
        messageText,
        metadata,
        row,
        conv,
        contact
      });

      if (customRes && customRes.sent === false) {
        return { sent: false, reason: customRes.reason || 'custom_sender_rejected' };
      }

      const msgId =
        customRes?.messageId ||
        customRes?.key?.id ||
        `PIX_FUP_${row.short_code}_${Date.now()}`;

      if (!customRes?.persistedInDb) {
        await this._persistOutboundFollowUpMessage({
          db,
          tenantId,
          instanceId,
          conversationId: conv.id,
          contact,
          messageText,
          whatsappMessageId: msgId,
          metadata,
          nowIso
        });
      }

      return { sent: true, messageId: msgId };
    }

    // 2. Production dispatch mirroring `closingSoonNudgeManager` (`sessionManager` + `AutomationWorker.sendFinalResponse`)
    let liveSock = null;
    try {
      const { default: sManager } = await import('../session-manager/index.js');
      if (sManager && instanceId) {
        liveSock = await sManager.getSocketOrWake(tenantId, instanceId, false).catch(() => null);
        if (!liveSock && sManager.sessions?.has(instanceId)) {
          liveSock = sManager.sessions.get(instanceId)?.sock || null;
        }
      }
    } catch {}

    try {
      const { default: defaultAutomationWorker } = await import('./agent.js');
      if (defaultAutomationWorker && typeof defaultAutomationWorker.sendFinalResponse === 'function') {
        const workerRes = await defaultAutomationWorker.sendFinalResponse(
          {
            tenantId,
            instanceId,
            conversationId: conv.id,
            contactId: conv.contact_id,
            jid,
            botSettings: { name: 'Luna IA' },
            sock: liveSock || { ws: { isClosed: true } },
            botDelay: 1,
            supabaseClient: db
          },
          messageText,
          {
            allowShortDelay: true,
            extraRawPayload: {
              ...metadata,
              metadata
            }
          }
        );
        return {
          sent: Boolean(workerRes?.sent),
          reason: workerRes?.reason || null
        };
      }
    } catch {}

    // 3. Direct socket fallback if `agent.js` is not loaded
    if (liveSock && typeof liveSock.sendMessage === 'function') {
      const msgRes = await liveSock.sendMessage(jid, { text: messageText });
      const msgId = msgRes?.key?.id || `PIX_FUP_${row.short_code}_${Date.now()}`;
      await this._persistOutboundFollowUpMessage({
        db,
        tenantId,
        instanceId,
        conversationId: conv.id,
        contact,
        messageText,
        whatsappMessageId: msgId,
        metadata,
        nowIso
      });
      return { sent: true, messageId: msgId };
    }

    return { sent: false, reason: 'no_whatsapp_dispatcher_available' };
  }

  async _processPendingPixRow(row, { db, nowMs, nowIso }) {
    const shortCode = String(row?.short_code || '').trim();
    if (!shortCode || !row?.conversation_id) {
      return { shortCode, sent: false, reason: 'invalid_row' };
    }

    // Step 2: Skip if already sent (DB column or in-memory Map)
    if (row.followup_sent_at || this.sentFollowUps.has(shortCode)) {
      return { shortCode, sent: false, reason: 'already_sent' };
    }

    // Step 3: Load conversation & contact, check status, AI pause, and node session lease
    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select(
        'id, tenant_id, contact_id, instance_id, status, ai_paused, ai_paused_manually, last_message_at, last_message_preview'
      )
      .eq('id', row.conversation_id)
      .maybeSingle();

    if (convErr || !conv) {
      return { shortCode, sent: false, reason: 'conversation_not_found' };
    }

    const convStatus = String(conv.status || '').trim().toLowerCase();
    if (
      convStatus === 'resolved' ||
      conv.ai_paused_manually === true ||
      conv.ai_paused === true
    ) {
      return { shortCode, sent: false, reason: 'conversation_resolved_or_paused' };
    }

    const effectiveTenantId = conv.tenant_id || row.tenant_id || null;

    if (typeof this.isInstanceAllowedForNodeFn === 'function' && conv.instance_id) {
      if (!this.isInstanceAllowedForNodeFn(conv.instance_id, effectiveTenantId)) {
        return { shortCode, sent: false, reason: 'node_disallowed' };
      }
    }

    if (typeof this.hasActiveSessionLeaseFn === 'function' && conv.instance_id) {
      const hasLease = await this.hasActiveSessionLeaseFn({
        instanceId: conv.instance_id,
        tenantId: effectiveTenantId,
        supabase: db,
        nodeId: this.nodeId
      });
      if (!hasLease) {
        return { shortCode, sent: false, reason: 'no_session_lease' };
      }
    }

    let contact = null;
    if (conv.contact_id) {
      const { data: cRow } = await db
        .from('contacts')
        .select(
          'id, tenant_id, name, custom_name, phone, whatsapp_jid, is_blocked, bot_status, bot_paused_until, id_gastro_food, customer_profile'
        )
        .eq('id', conv.contact_id)
        .maybeSingle();
      contact = cRow || null;
    }

    if (!contact || contact.is_blocked === true) {
      return { shortCode, sent: false, reason: 'contact_missing_or_blocked' };
    }
    if (String(contact.bot_status || '').trim().toLowerCase() === 'paused') {
      return { shortCode, sent: false, reason: 'contact_bot_paused' };
    }
    if (contact.bot_paused_until) {
      const pausedUntilMs = new Date(contact.bot_paused_until).getTime();
      if (Number.isFinite(pausedUntilMs) && pausedUntilMs > nowMs) {
        return { shortCode, sent: false, reason: 'contact_bot_paused_until_active' };
      }
    }

    // Step 4: Inspect messages in `conv.id` created after `row.created_at`
    const createdIso = row.created_at || new Date(nowMs - DEFAULT_FOLLOWUP_DELAY_MS).toISOString();
    const { data: postPixMsgsRaw } = await db
      .from('messages')
      .select('*')
      .eq('conversation_id', conv.id)
      .gte('timestamp', createdIso)
      .order('timestamp', { ascending: true })
      .limit(50);

    const postPixMsgs = Array.isArray(postPixMsgsRaw) ? postPixMsgsRaw : [];

    for (const m of postPixMsgs) {
      if (!m) continue;
      const sender = String(m.sender_type || '').trim().toLowerCase();
      const isOutbound =
        sender === 'bot' ||
        sender === 'automation' ||
        sender === 'human' ||
        sender === 'agent' ||
        m.direction === 'outbound' ||
        m.direction === 'outgoing';
      const txt = String(m.text_content || m.transcription || '').trim();
      const msgType = String(m.message_type || 'text').trim().toLowerCase();
      const msgMs = m.timestamp ? new Date(m.timestamp).getTime() : 0;

      // 4a. Outbound follow-up already sent previously -> record & skip!
      if (
        isOutbound &&
        (m.metadata?.pix_followup_15m === true ||
          m.raw_payload?.pix_followup_15m === true ||
          m.raw_payload?.metadata?.pix_followup_15m === true ||
          (txt && FOLLOWUP_TEXT_IDEMPOTENCY_REGEX.test(txt)))
      ) {
        this.sentFollowUps.set(shortCode, nowMs);
        await this._persistFollowupSentAt(db, shortCode, m.timestamp || nowIso);
        return { shortCode, sent: false, reason: 'followup_already_in_messages' };
      }

      // 4b. DataDivas PDV coupon or explicit Pix confirmation already arrived in chat -> mark PAID & skip!
      if (isOutbound && txt && PDV_COUPON_OR_PAID_MSG_REGEX.test(txt)) {
        await this._updatePixLinkStatus(db, shortCode, 'PAID', nowIso);
        this.sentFollowUps.set(shortCode, nowMs);
        return { shortCode, sent: false, reason: 'already_paid_pdv_coupon_in_chat' };
      }

      // 4c. Inbound customer receipt or recent payment-switch turn in flight (last 3 min) -> skip for now
      if (!isOutbound && sender !== 'system') {
        const isMediaReceipt = msgType === 'image' || msgType === 'document';
        const isTextReceipt = Boolean(txt && RECEIPT_TEXT_REGEX.test(txt));
        if (isMediaReceipt || isTextReceipt) {
          return { shortCode, sent: false, reason: 'customer_already_sent_receipt' };
        }

        const isRecentTurnInFlight = msgMs > 0 && nowMs - msgMs <= TURN_IN_FLIGHT_WINDOW_MS;
        if (isRecentTurnInFlight && txt && PAYMENT_SWITCH_TEXT_REGEX.test(txt)) {
          return { shortCode, sent: false, reason: 'payment_switch_turn_in_flight' };
        }
        if (msgMs > 0 && nowMs - msgMs <= 45_000) {
          return { shortCode, sent: false, reason: 'customer_turn_in_flight' };
        }
      }
    }

    // Step 5: Load company settings, check live GastroFood `BnPedido` status AND check store open status
    let companySettings = {};
    if (effectiveTenantId) {
      try {
        const { data: comp } = await db
          .from('companies')
          .select('id, name, settings')
          .eq('id', effectiveTenantId)
          .maybeSingle();
        if (comp?.settings && typeof comp.settings === 'object') {
          companySettings = comp.settings;
        }
      } catch {}
    }

    const liveOrder = await this._inspectLiveGastrofoodStatus({
      companySettings,
      orderId: row.order_id,
      orderNumber: row.order_number,
      clientGuid: contact.id_gastro_food || null
    });

    if (!liveOrder?.ok || !liveOrder?.found) {
      return {
        shortCode,
        sent: false,
        reason: liveOrder?.ok ? 'order_not_found_in_erp' : 'erp_status_unavailable'
      };
    }

    const liveStatus = Number(liveOrder.status);
    if (liveStatus >= 2 && liveStatus !== 9) {
      await this._updatePixLinkStatus(db, shortCode, 'PAID', nowIso);
      this.sentFollowUps.set(shortCode, nowMs);
      return { shortCode, sent: false, reason: 'already_paid_in_erp', liveStatus };
    }

    if (liveStatus === 9) {
      await this._updatePixLinkStatus(db, shortCode, 'CANCELLED', nowIso);
      this.sentFollowUps.set(shortCode, nowMs);
      return { shortCode, sent: false, reason: 'cancelled_in_erp', liveStatus };
    }

    if (liveStatus !== 1) {
      return { shortCode, sent: false, reason: `unexpected_erp_status_${liveStatus}`, liveStatus };
    }

    // Check store open status via `checkGastrofoodStoreOpen` (never promise immediate kitchen prep if store closed!)
    const checkStoreOpen = this.checkGastrofoodStoreOpenFn || checkGastrofoodStoreOpen;
    const storeOpenRes = await checkStoreOpen({
      storeId: companySettings?.gfood_store_id || '',
      companySettings,
      forceRefresh: true,
      fetchImpl: this.fetchImpl || globalThis.fetch
    }).catch(() => ({ ok: false, open: null }));

    if (storeOpenRes?.open === false) {
      return { shortCode, sent: false, reason: 'store_closed' };
    }

    // Step 6: Live `BnPedido.Status === 1` and store open -> build & dispatch consultative follow-up!
    const amountNum = Number(row.amount);
    const amountFormatted = Number.isFinite(amountNum) && amountNum > 0
      ? formatBrlCurrency(amountNum)
      : '';
    const publicBaseUrl = resolvePixPublicBaseUrl(this.env || process.env);
    const shortUrl = `${publicBaseUrl}/pix/${shortCode}`;
    const rawDisplayName =
      contact.custom_name ||
      contact.name ||
      contact.customer_profile?.full_name ||
      '';

    const messageText = buildPendingPixFollowUpMessage({
      customerFirstName: rawDisplayName,
      orderNumber: row.order_number || liveOrder.orderNumber || '',
      amountFormatted,
      shortUrl
    });

    const followupMeta = {
      pix_followup_15m: true,
      short_code: shortCode,
      order_number: row.order_number ? String(row.order_number) : (liveOrder.orderNumber || null),
      automated_nudge: true
    };

    const dispatchRes = await this._dispatchOutboundWhatsAppFollowUp({
      db,
      row,
      conv,
      contact,
      messageText,
      metadata: followupMeta,
      nowIso
    });

    if (!dispatchRes?.sent) {
      return {
        shortCode,
        sent: false,
        reason: dispatchRes?.reason || 'dispatch_failed'
      };
    }

    this.sentFollowUps.set(shortCode, nowMs);
    await this._persistFollowupSentAt(db, shortCode, nowIso);

    return {
      shortCode,
      conversationId: conv.id,
      orderNumber: followupMeta.order_number,
      sent: true,
      reason: null,
      messageText
    };
  }

  async runSweepOnce({ nowMs = Date.now(), forceRun = false } = {}) {
    if (!forceRun && this.isSuspendedByEnv()) {
      return { swept: 0, sent: 0, results: [], suspended: true };
    }
    if (this.sweepInFlight) {
      return { swept: 0, sent: 0, results: [], skippedInFlight: true };
    }
    if (!this.supabase || typeof this.supabase.from !== 'function') {
      return { swept: 0, sent: 0, results: [], reason: 'missing_supabase' };
    }

    this.sweepInFlight = true;
    try {
      const safeNowMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
      const nowIso = new Date(safeNowMs).toISOString();
      this._pruneSentFollowUps(safeNowMs);

      const minAgeCutoffIso = new Date(safeNowMs - DEFAULT_FOLLOWUP_DELAY_MS).toISOString();
      const maxLookbackCutoffIso = new Date(safeNowMs - MAX_LOOKBACK_MS).toISOString();

      // Step 1: Strictly query `PENDING` Pix links aged 15m..90m (NEVER touch orders older than 90 minutes!)
      const { data: rows, error } = await this.supabase
        .from('pix_payment_links')
        .select('*')
        .eq('status', 'PENDING')
        .lte('created_at', minAgeCutoffIso)
        .gte('created_at', maxLookbackCutoffIso)
        .order('created_at', { ascending: true })
        .limit(50);

      if (error || !Array.isArray(rows) || rows.length === 0) {
        return { swept: 0, sent: 0, results: [] };
      }

      const results = [];
      let sentCount = 0;

      for (const row of rows) {
        try {
          const outcome = await this._processPendingPixRow(row, {
            db: this.supabase,
            nowMs: safeNowMs,
            nowIso
          });
          results.push(outcome);
          if (outcome.sent) sentCount += 1;
        } catch (rowErr) {
          results.push({
            shortCode: row?.short_code || null,
            sent: false,
            reason: 'row_exception',
            error: rowErr?.message || String(rowErr)
          });
        }
      }

      return {
        swept: rows.length,
        sent: sentCount,
        results
      };
    } finally {
      this.sweepInFlight = false;
    }
  }

  async runSweep(opts = {}) {
    return this.runSweepOnce(opts);
  }
}

export const pixFollowUpManager = new PixFollowUpManager();
export default pixFollowUpManager;
