/**
 * Multi-Tenant Automated Conversation State & Ticket Auto-Resolution Engine
 * (`ticket-auto-resolve-manager.js`)
 *
 * Implements:
 * 1. Domain-aware config resolution (`companies.settings.ticket_auto_resolve` + `inbox_overrides[instanceId]`):
 *    - Food / Delivery default: `15 min` inactivity + semantic topic completion + PDV order completed
 *    - B2B / Commercial default: `60 min` inactivity + semantic topic completion
 * 2. Rule A — Zero-Extra-LLM-Call Topic Completion:
 *    - Signal A1: Structured invisible Gemini tag `[[TICKET_CONCLUIDO]]` (100% stripped before WhatsApp/DB)
 *    - Signal A2: Deterministic turn-completion detector (`closed_store_ack` & `farewell_and_thanks`, including stickers/emojis)
 *    - Signal A3: PDV Order Completed (`🎉 *SEU PEDIDO FOI CONCLUÍDO* 🎉`)
 * 3. Rule B — Periodic Inactivity Sweep (`45s`, multi-node lease safe & `IS_LOCAL_DEV` safe) + UI `sweep-now` (`dryRun` & live)
 * 4. 8-Gate Safety Firewall (`evaluateAutoResolveEligibility`) — NEVER resolves if customer is last speaker,
 *    human handoff/pause is active, PIX is pending within grace window, Motoboy GPS bridge is active,
 *    or post-delivery complaint/open question exists.
 * 5. Atomic CAS Executor (`resolveConversationAutomatically`):
 *    - Strictly updates ONLY valid `conversations` columns (NO `resolved_at` or `metadata`!)
 *    - Inserts `"✅ Resolvido por ..."` system audit message only when CAS wins 1 row
 *    - Closes open `chat_tickets`, clears `closingSoonNudgeManager`, and emits `<100ms` `'conversation.resolved'` broadcast.
 */

import {
  supabase as defaultSupabase,
  isTransientSupabaseError,
  nodeSupabaseCircuitBreaker
} from '../supabase.js';
import defaultRealtime from '../realtime-publisher/index.js';
import { BoundedMap } from '../utils/boundedCache.js';
import { resolveBotDomainCapabilities } from './domain-capabilities.js';
import { evaluateRecentHumanConversationGuard } from './human-pause.js';
import {
  cleanGastrofoodUuid,
  getPendingGastrofoodPixOrder,
  clearPendingGastrofoodPixOrder,
  hasRecentSubmittedOrInFlightGastrofoodOrder
} from './gastrofood-order-firewall.js';
import { createInternalCrmNote } from './crm-internal-note-helper.js';
import { markPixPaymentLinksStatus } from '../pix/pix-link-service.js';
import { hasActiveCustomerDeliveryBridge } from './courier-customer-bridge.js';
import { isActiveShiftCourier } from './courier-roster-service.js';
import {
  getTenantActiveOrdersInMemory,
  classifyPdvKdsAutomationMessage
} from './pdv-kds-lifecycle.js';
import { closingSoonNudgeManager } from './store-closing-guard.js';
import { orderConfirmationFollowUpManager } from './order-confirmation-followup-manager.js';

const SAO_PAULO_TZ = 'America/Sao_Paulo';

export const AUTO_RESOLVE_SWEEP_INTERVAL_MS = 45 * 1000; // 45s
export const POST_REPLY_RESOLVE_DELAY_MS = 1500; // 1.5s
export const TENANT_CONFIG_CACHE_TTL_MS = 60 * 1000; // 60s
export const DEFAULT_SWEEP_LOOKBACK_HOURS = 72; // 72h
export const POST_DELIVERY_ISSUE_GUARD_WINDOW_MS = 6 * 60 * 60 * 1000; // 6h
export const PENDING_PIX_LINK_LOOKBACK_MS = 3 * 60 * 60 * 1000; // 3h
export const MIN_PIX_POST_FOLLOWUP_GRACE_MS = 30 * 60 * 1000; // 30m after 15m follow-up
export const MIN_PIX_TOTAL_GRACE_MINUTES = 45; // 15m follow-up + 30m post-follow-up minimum
export const ORDER_CONFIRMATION_REMINDER_GRACE_MS = 10 * 60 * 1000; // 10m grace around 3m+3m order confirmation reminder

export const RESOLVABLE_CONVERSATION_STATUSES = Object.freeze([
  'bot',
  'open',
  'pending',
  'unassigned'
]);

/**
 * Exact 18 columns of `public.conversations` in Supabase.
 * CRITICAL: `conversations` does NOT have `resolved_at` or `metadata` (sending them causes PGRST204).
 */
export const ALLOWED_CONVERSATION_COLUMNS = Object.freeze(
  new Set([
    'id',
    'tenant_id',
    'contact_id',
    'status',
    'assigned_to',
    'unread_count',
    'last_message_preview',
    'updated_at',
    'instance_id',
    'last_message_at',
    'is_pinned',
    'is_favorite',
    'snoozed_until',
    'priority',
    'snoozed_at',
    'snoozed_by',
    'ai_paused',
    'ai_paused_manually'
  ])
);

const AI_TOPIC_COMPLETED_TAG_TEST_REGEX = /\[\[TICKET_CONCLU[IÍ]DO\]\]/i;
const AI_TOPIC_COMPLETED_LINE_OR_TRAIL_REGEX =
  /(?:[ \t]*\r?\n)?[ \t]*\[\[TICKET_CONCLU[IÍ]DO\]\][ \t]*(?=\r?\n|$)/gi;
const AI_TOPIC_COMPLETED_INLINE_REGEX = /[ \t]*\[\[TICKET_CONCLU[IÍ]DO\]\][ \t]*/gi;

const CLOSED_STORE_BOT_NOTICE_REGEX =
  /\b(?:fora\s+do\s+(?:nosso\s+)?hor[áa]rio|n[ãa]o\s+abrimos|n[ãa]o\s+estamos\s+(?:atendendo|abertos)|loja\s+(?:est[áa]\s+|encontra-se\s+)?fechada|estamos\s+fechados|pr[óo]xima\s+abertura|encerramos\s+(?:o|nosso)\s+(?:atendimento|expediente)|nosso\s+hor[áa]rio\s+de\s+(?:atendimento|funcionamento)\s+[ée])\b/i;

const BOT_CLOSING_COURTESY_REGEX =
  /\b(?:por\s+nada|de\s+nada|disponha|imagina\b|n[óo]s\s+que\s+agradecemos|agradecemos\s+(?:o\s+(?:seu\s+)?contato|a\s+prefer[êe]ncia)|tenha\s+um[a]?\s+(?:excelente|[óo]tim[oa]|bom|boa|maravilhos[oa]|aben[çc]oad[oa])|(?:excelente|[óo]tim[oa]|bom)\s+(?:domingo|fim\s+de\s+semana|final\s+de\s+semana|feriado|descanso|apetite)|boa\s+semana|qualquer\s+(?:coisa|d[úu]vida)[,\s]+(?:[ée]\s+)?s[óo]\s+chamar|precisando[,\s]+(?:[ée]\s+s[óo]\s+chamar|conte\s+com\s+a\s+gente|estamos\s+por\s+aqui)|conte\s+(?:sempre\s+)?com\s+a\s+gente|estamos\s+[àa]\s+disposi[çc][ãa]o|at[ée]\s+(?:mais|logo|breve|a\s+pr[óo]xima|segunda|amanh[ãa]))\b/i;

const BOT_OPEN_INPUT_OR_HANDOFF_REGEX =
  /\b(?:vou\s+chamar\s+um\s+atendente|transferir\s+para\s+(?:um\s+)?(?:atendente|humano|especialista|consultor)|encaminhei\s+(?:seu\s+atendimento\s+)?para\s+(?:nossa\s+equipe|um\s+atendente|um\s+especialista)|um\s+(?:atendente|consultor|especialista)\s+(?:j[áa]\s+)?vai\s+te\s+atender|(?:informe|digite|envie|mande|confirme|me\s+passa|me\s+passe|me\s+informe|preciso\s+(?:do|da|que\s+informe))\s+(?:o\s+seu\s+|a\s+sua\s+|seu\s+|sua\s+|o\s+|a\s+)?(?:cep|endere[çc]o|n[úu]mero\s+da\s+(?:casa|resid[êe]ncia)|forma\s+de\s+pagamento|troco|comprovante|ponto\s+da\s+carne|sabor|bebida|op[çc][ãa]o|cnpj|cpf)|escolh(?:a|er)\s+(?:uma\s+op[çc][ãa]o|os?\s+ite(?:m|ns)|o\s+tamanho)|aguardando\s+(?:o\s+)?(?:seu\s+)?(?:pagamento|comprovante))\b/i;

const HUMAN_HANDOFF_MARKER_REGEX =
  /\b(?:TRANSBORDO\s+HUMANO|SOLICITA[ÇC][ÃA]O\s+DE\s+ATENDENTE|vou\s+chamar\s+um\s+atendente|transferir\s+para\s+(?:um\s+)?(?:atendente|humano|especialista|consultor)|encaminhei\s+(?:seu\s+atendimento\s+)?para\s+(?:nossa\s+equipe|um\s+atendente|um\s+especialista)|um\s+(?:atendente|consultor|especialista)\s+(?:j[áa]\s+)?vai\s+te\s+atender)\b/i;

const PIX_REQUEST_MARKER_REGEX =
  /(?:\/api\/v1\/pix\/public\/|\/pix\/[A-Za-z0-9_-]{4,}|000201[0-9A-Za-z]{15,}|br\.gov\.bcb\.pix|\baguardando\s+(?:o\s+)?(?:seu\s+)?(?:pagamento|comprovante(?:\s+do\s+pix)?)\b|\bassim\s+que\s+(?:realizar|fizer|efetuar)\s+o\s+(?:pagamento|pix)\b|\bpix\s+copia\s+e\s+cola\b)/i;

const PIX_OR_ORDER_CONFIRMED_MARKER_REGEX =
  /(?:\bpagamento\s+(?:via\s+pix\s+|pix\s+)?(?:confirmado|aprovado|recebido|identificado)\b|Segue\s+seu\s+pedido|SEU\s+PEDIDO\s+EST[ÁA]\s+SENDO\s+PREPARADO|SEU\s+PEDIDO\s+EST[ÁA]\s+A\s+CAMINHO|SEU\s+PEDIDO\s+FOI\s+CONCLU[ÍI]DO)/i;

const PIX_FOLLOWUP_SENT_MARKER_REGEX =
  /aguarda(?:ndo)?.*confirma[cç][aã]o.*(?:pagamento|pix).*(?:liberar|liberado|preparo).*cozinha/i;

const POST_DELIVERY_ISSUE_NOTE_REGEX = /OCORR[ÊE]NCIA\s+P[ÓO]S-ENTREGA/i;

const INBOUND_ACTIVE_INQUIRY_BLOCKLIST_REGEX =
  /\b(?:quero|gostaria|pedir|pedido|card[áa]pio|menu|pre[çc]o|valor|quanto|custa|tem\s+|qual|quais|onde|como|quando|entrega|taxa|frete|pix|cart[ãa]o|troco|endere[çc]o|cep|rua|avenida|faltou|errad[oa]|frio|atrasad[oa]|demorando|reclama|problema|ajuda|atendente|humano|or[çc]amento|totem|sistema|demonstr)\b/i;

const SYSTEM_AUDIT_TEXT_REGEX =
  /^(?:✅\s*Resolvido|⏰\s*Esta conversa foi reaberta|▶️\s*IA Luna Retomada|⏸️\s*IA Luna Pausada|🔄\s*Ticket transferido)/i;

function clampInt(value, fallback, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.round(num);
  if (rounded < min) return min;
  if (rounded > max) return max;
  return rounded;
}

function normalizePlainText(raw = '') {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeConversationUpdatePayload(patch = {}) {
  const safe = {};
  if (!patch || typeof patch !== 'object') return safe;
  for (const [k, v] of Object.entries(patch)) {
    if (ALLOWED_CONVERSATION_COLUMNS.has(k) && k !== 'id' && k !== 'tenant_id') {
      safe[k] = v;
    }
  }
  return safe;
}

export function formatSaoPauloAuditDateTime(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const validDate = Number.isNaN(d.getTime()) ? new Date() : d;
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone: SAO_PAULO_TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(validDate);

  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const dd = map.day || '01';
  const mm = map.month || '01';
  const yyyy = map.year || '2026';
  const hh = map.hour === '24' ? '00' : (map.hour || '00');
  const mi = map.minute || '00';
  const ss = map.second || '00';
  return `${dd}/${mm}/${yyyy}, ${hh}:${mi}:${ss}`;
}

export function buildAutoResolveSystemMessageText({
  rule = 'inactivity',
  subRule = null,
  reasonLabel = '',
  idleMinutes = null,
  now = new Date()
} = {}) {
  const formattedDate = formatSaoPauloAuditDateTime(now);
  if (rule === 'topic_completion') {
    const detail =
      subRule === 'closed_store_ack'
        ? (reasonLabel || 'Aviso de loja fechada confirmado')
        : (reasonLabel || 'Assunto finalizado');
    return `✅ Resolvido por Luna IA (${detail}) dia ${formattedDate}`;
  }
  if (rule === 'pdv_order_completed') {
    return `✅ Resolvido por Automação PDV (${reasonLabel || 'Pedido concluído'}) dia ${formattedDate}`;
  }
  const mins = Math.max(1, Math.round(Number(idleMinutes) || 15));
  return `✅ Resolvido por Automação (${mins}m sem retorno) dia ${formattedDate}`;
}

const B2B_COMPANY_NAME_SIGNAL_REGEX =
  /\b(?:x-?point|solu[çc][õo]es|tecnologia|sistemas?|software|erp|consultoria|ag[êe]ncia|contabilidade|advocacia|cl[íi]nica|imobili[áa]ria|engenharia|b2b|corporativ[oa]|atacado|ind[úu]stria|automa[çc][ãa]o)\b/i;

/**
 * Resolves effective tenant + per-inbox `ticket_auto_resolve` configuration with domain-aware defaults:
 * - Food / Delivery tenants: `inactivity_minutes = 15`, `preset = 'fast_food'`, `resolve_on_pdv_order_completed = true`
 * - B2B / Non-Food tenants (e.g. X-Point Soluções): `inactivity_minutes = 60`, `preset = 'b2b_commercial'`, `resolve_on_pdv_order_completed = false`
 */
export function resolveEffectiveTicketAutoResolveConfig(
  companySettings = {},
  instanceId = null,
  domainCaps = null,
  companyName = ''
) {
  const cs = companySettings && typeof companySettings === 'object' ? companySettings : {};
  const caps = domainCaps || resolveBotDomainCapabilities({ companySettings: cs });

  const siteSignal = String(cs.siteUrl || cs.documentationLink || cs.totem_site_url || '');
  const nameSignal = [
    companyName,
    caps?.companyName,
    cs.corporateName,
    cs.fantasyName,
    cs.companyName,
    cs.name
  ]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ');
  const hasFoodSignals = Boolean(caps?.hasFoodTenantSignals || cs.gfood_store_id);

  const isB2bDomain = Boolean(
    caps?.allowTotemProTools ||
      caps?.isExplicitNonFoodCategory ||
      /xpointsolucoes|totem\.xpoint/i.test(siteSignal) ||
      (!hasFoodSignals && nameSignal && B2B_COMPANY_NAME_SIGNAL_REGEX.test(nameSignal))
  );

  const defaultPreset = isB2bDomain ? 'b2b_commercial' : 'fast_food';
  const defaultInactivityMinutes = isB2bDomain ? 60 : 15;

  const raw =
    cs.ticket_auto_resolve && typeof cs.ticket_auto_resolve === 'object'
      ? cs.ticket_auto_resolve
      : {};

  const validPresets = new Set(['fast_food', 'b2b_commercial', 'topic_only', 'custom']);
  const preset = validPresets.has(raw.preset) ? raw.preset : defaultPreset;

  const presetDefaultInactivityMinutes =
    preset === 'b2b_commercial'
      ? 60
      : preset === 'fast_food'
      ? 15
      : defaultInactivityMinutes;

  const presetDefaultInactivityEnabled = preset === 'topic_only' ? false : true;
  const presetDefaultResolveOnPdvCompleted = preset === 'b2b_commercial' ? false : true;

  const inboxOverrides =
    raw.inbox_overrides && typeof raw.inbox_overrides === 'object' && !Array.isArray(raw.inbox_overrides)
      ? raw.inbox_overrides
      : {};

  const baseConfig = {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    preset,
    topic_completion_enabled:
      typeof raw.topic_completion_enabled === 'boolean' ? raw.topic_completion_enabled : true,
    resolve_closed_store_ack:
      typeof raw.resolve_closed_store_ack === 'boolean' ? raw.resolve_closed_store_ack : true,
    resolve_farewell_and_thanks:
      typeof raw.resolve_farewell_and_thanks === 'boolean' ? raw.resolve_farewell_and_thanks : true,
    resolve_on_pdv_order_completed:
      typeof raw.resolve_on_pdv_order_completed === 'boolean'
        ? raw.resolve_on_pdv_order_completed
        : presetDefaultResolveOnPdvCompleted,
    inactivity_enabled:
      typeof raw.inactivity_enabled === 'boolean'
        ? raw.inactivity_enabled
        : presetDefaultInactivityEnabled,
    inactivity_minutes: clampInt(raw.inactivity_minutes, presetDefaultInactivityMinutes, 1, 1440),
    apply_inactivity_to_human_replies:
      typeof raw.apply_inactivity_to_human_replies === 'boolean'
        ? raw.apply_inactivity_to_human_replies
        : false,
    human_inactivity_minutes: clampInt(raw.human_inactivity_minutes, 45, 1, 1440),
    pix_grace_minutes: clampInt(raw.pix_grace_minutes, 60, 1, 1440),
    protect_human_handoff:
      typeof raw.protect_human_handoff === 'boolean' ? raw.protect_human_handoff : true,
    protect_delivery_bridge:
      typeof raw.protect_delivery_bridge === 'boolean' ? raw.protect_delivery_bridge : true,
    protect_post_delivery_issues:
      typeof raw.protect_post_delivery_issues === 'boolean'
        ? raw.protect_post_delivery_issues
        : true,
    unpause_ai_on_resolve:
      typeof raw.unpause_ai_on_resolve === 'boolean' ? raw.unpause_ai_on_resolve : true,
    log_system_message:
      typeof raw.log_system_message === 'boolean' ? raw.log_system_message : true,
    inbox_overrides: inboxOverrides,
    override_mode: 'inherit',
    is_b2b_domain: isB2bDomain
  };

  if (!instanceId || !inboxOverrides[instanceId] || typeof inboxOverrides[instanceId] !== 'object') {
    return baseConfig;
  }

  const ov = inboxOverrides[instanceId];
  const mode = ov.mode === 'disabled' || ov.mode === 'custom' ? ov.mode : 'inherit';

  if (mode === 'disabled') {
    return {
      ...baseConfig,
      enabled: false,
      override_mode: 'disabled'
    };
  }

  if (mode === 'custom') {
    return {
      ...baseConfig,
      override_mode: 'custom',
      inactivity_enabled:
        typeof ov.inactivity_enabled === 'boolean'
          ? ov.inactivity_enabled
          : baseConfig.inactivity_enabled,
      inactivity_minutes:
        ov.inactivity_minutes !== undefined && ov.inactivity_minutes !== null
          ? clampInt(ov.inactivity_minutes, baseConfig.inactivity_minutes, 1, 1440)
          : baseConfig.inactivity_minutes,
      topic_completion_enabled:
        typeof ov.topic_completion_enabled === 'boolean'
          ? ov.topic_completion_enabled
          : baseConfig.topic_completion_enabled,
      apply_inactivity_to_human_replies:
        typeof ov.apply_inactivity_to_human_replies === 'boolean'
          ? ov.apply_inactivity_to_human_replies
          : baseConfig.apply_inactivity_to_human_replies,
      human_inactivity_minutes:
        ov.human_inactivity_minutes !== undefined && ov.human_inactivity_minutes !== null
          ? clampInt(ov.human_inactivity_minutes, baseConfig.human_inactivity_minutes, 1, 1440)
          : baseConfig.human_inactivity_minutes
    };
  }

  return baseConfig;
}

/**
 * Strips `[[TICKET_CONCLUIDO]]` cleanly before WhatsApp send & DB save,
 * preserving paragraph formatting and preventing glued words if placed inline.
 */
export function stripAiTopicCompletedTag(text) {
  if (typeof text !== 'string') {
    return { cleanText: text == null ? '' : String(text), hasTopicCompletedTag: false };
  }
  const hasTopicCompletedTag = AI_TOPIC_COMPLETED_TAG_TEST_REGEX.test(text);
  if (!hasTopicCompletedTag) {
    return { cleanText: text, hasTopicCompletedTag: false };
  }

  const cleaned = text
    .replace(AI_TOPIC_COMPLETED_LINE_OR_TRAIL_REGEX, '')
    .replace(AI_TOPIC_COMPLETED_INLINE_REGEX, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();

  return {
    cleanText: cleaned,
    hasTopicCompletedTag: true
  };
}

function extractMessageText(msg) {
  if (!msg || typeof msg !== 'object') return '';
  if (typeof msg.text_content === 'string') return msg.text_content;
  if (typeof msg.text === 'string') return msg.text;
  if (Array.isArray(msg.parts)) {
    return msg.parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n');
  }
  return '';
}

function isConversationalMessage(msg) {
  if (!msg || typeof msg !== 'object') return false;
  const sender = String(msg.sender_type || msg.sender || '').trim().toLowerCase();
  if (sender === 'system' || sender === 'internal_note') return false;
  if (msg.raw_payload?.is_internal_note === true) return false;
  const txt = extractMessageText(msg).trim();
  if (txt && SYSTEM_AUDIT_TEXT_REGEX.test(txt)) return false;
  return true;
}

function classifyMessageSpeaker(msg) {
  const sender = String(msg?.sender_type || msg?.sender || '').trim().toLowerCase();
  const dir = String(msg?.direction || '').trim().toLowerCase();
  const role = String(msg?.role || '').trim().toLowerCase();

  if (sender === 'human' || sender === 'agent') return 'human';
  if (sender === 'bot') return 'bot';
  if (sender === 'automation') return 'automation';
  if (sender === 'client') return 'client';

  if (role === 'model' || role === 'assistant') return 'bot';
  if (role === 'user') return 'client';

  if (dir === 'inbound' || dir === 'incoming') return 'client';
  if (dir === 'outbound' || dir === 'outgoing') return 'bot';
  return 'client';
}

function getMessageTimestampMs(msg, fallbackMs = 0) {
  const raw = msg?.timestamp || msg?.created_at || null;
  if (!raw) return fallbackMs;
  const ms = raw instanceof Date ? raw.getTime() : new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : fallbackMs;
}

export function isInboundClosingAckOrSticker({
  inboundText = '',
  inboundMessageType = 'text',
  allowDeferralPhrases = false
} = {}) {
  const raw = String(inboundText || '').trim();
  const msgType = String(inboundMessageType || 'text').trim().toLowerCase();

  // Strip optional Vision/Sticker metadata suffix when messageType is sticker
  const strippedStickerText = raw
    .replace(/\[An[áa]lise Visual[^\]]*\][\s\S]*$/i, '')
    .trim();

  if (
    msgType === 'sticker' ||
    /^(?:🎫\s*)?\[?figurinha\]?$/i.test(strippedStickerText)
  ) {
    // Ensure sticker caption/OCR doesn't carry an explicit question or complaint
    if (strippedStickerText.includes('?')) return { isClosing: false, kind: null };
    return { isClosing: true, kind: 'sticker' };
  }

  if (!raw || raw.length > 95 || raw.includes('?')) {
    return { isClosing: false, kind: null };
  }

  // Pure emoji reaction / thumbs-up / prayer / smile / heart
  if (
    /^[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D\s!.,]+$/u.test(raw) &&
    /[\p{Emoji_Presentation}\p{Extended_Pictographic}]/u.test(raw)
  ) {
    return { isClosing: true, kind: 'emoji' };
  }

  const norm = normalizePlainText(
    raw.replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\u200D]/gu, ' ')
  )
    .replace(/[!.,;:~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!norm) {
    return { isClosing: false, kind: null };
  }

  if (INBOUND_ACTIVE_INQUIRY_BLOCKLIST_REGEX.test(norm)) {
    // Exception: closed-store deferral like "segunda eu peco" / "amanha eu peco"
    const isClosedDeferral =
      allowDeferralPhrases &&
      /^(?:ok\s+|ta\s+bom\s+|beleza\s+)?(?:amanha|segunda(?:\s+feira)?|depois|outro\s+dia)\s+(?:eu\s+)?(?:peco|chamo|falo|volto)(?:\s+obrigad[oa])?$/.test(
        norm
      );
    if (!isClosedDeferral) {
      return { isClosing: false, kind: null };
    }
    return { isClosing: true, kind: 'closed_deferral' };
  }

  // Never treat standalone opening greetings ("oi", "ola", "bom dia", "boa tarde", "boa noite") as closing!
  if (/^(?:oi+|ola+|opa+|epa+|e\s+ai|al[oô]|bom\s+dia|boa\s+tarde|boa\s+noite)$/.test(norm)) {
    return { isClosing: false, kind: null };
  }

  const ackOrThanksPattern =
    /^(?:(?:ok+|okay|ta|ta\s+bom|ta\s+certo|ta\s+otimo|ta\s+joia|tudo\s+bem|tudo\s+certo|entendi|entendido|combinado|fechado|certo|certinho|beleza|blz|show|perfeito|maravilha|top|otimo|excelente)(?:\s+e)?\s*)?(?:(?:muito|mt|super)\s+)?(?:obrigad[oa]+|obg|obgd|vlw+|valeu+|agradecid[oa]|grat[oa]|deus\s+(?:te\s+)?abencoe|amem)?(?:\s*(?:bom\s+dia|boa\s+tarde|boa\s+noite|bom\s+domingo|otimo\s+domingo|excelente\s+domingo|bom\s+(?:fim|final)\s+de\s+semana|bom\s+fds|boa\s+semana|bom\s+descanso|bom\s+trabalho|ate\s+(?:mais|logo|breve|amanha|segunda|a\s+proxima)|tchau+|fui|abracos?|um\s+abraco|fica\s+com\s+deus|pra\s+voce\s+tambem|pra\s+vcs?\s+tbm|igualmente))?$/;

  if (ackOrThanksPattern.test(norm)) {
    return { isClosing: true, kind: 'ack_or_gratitude' };
  }

  if (
    allowDeferralPhrases &&
    /^(?:ok\s+|ta\s+|ta\s+bom\s+|entendi\s+)?(?:fica\s+pra\s+proxima|deixa\s+pra\s+proxima|amanha\s+(?:eu\s+)?(?:chamo|volto|falo)|segunda\s+(?:eu\s+)?(?:chamo|volto|falo)|bom\s+descanso|bom\s+domingo)(?:\s+obrigad[oa])?$/.test(
      norm
    )
  ) {
    return { isClosing: true, kind: 'closed_deferral' };
  }

  return { isClosing: false, kind: null };
}

/**
 * Deterministic Rule A2 detector:
 * - Sub-rule `closed_store_ack`: store is closed (or recent bot message announced closed store) +
 *   customer sends ack/thanks/farewell/emoji/sticker + bot reply has no `?` or input request.
 * - Sub-rule `farewell_and_thanks`: customer sends gratitude/farewell/closing ack or sticker
 *   after an already-answered turn + bot reply is a closing courtesy with no `?` or input request.
 */
export function detectDeterministicTopicCompletion({
  inboundText = '',
  inboundMessageType = 'text',
  outboundText = '',
  isClosed = false,
  recentMessages = [],
  config = null
} = {}) {
  const cleanOut = stripAiTopicCompletedTag(String(outboundText || '')).cleanText.trim();
  if (!cleanOut) {
    return { matched: false, subRule: null, reasonLabel: null, reason: 'empty_outbound' };
  }
  if (cleanOut.includes('?')) {
    return { matched: false, subRule: null, reasonLabel: null, reason: 'outbound_has_question' };
  }
  if (BOT_OPEN_INPUT_OR_HANDOFF_REGEX.test(cleanOut)) {
    return {
      matched: false,
      subRule: null,
      reasonLabel: null,
      reason: 'outbound_requests_input_or_handoff'
    };
  }

  const msgs = Array.isArray(recentMessages) ? recentMessages.filter(isConversationalMessage) : [];
  const recentBotMessages = msgs.filter((m) => {
    const sp = classifyMessageSpeaker(m);
    return sp === 'bot' || sp === 'automation';
  });

  const hasPriorClosedNotice =
    Boolean(isClosed) ||
    CLOSED_STORE_BOT_NOTICE_REGEX.test(cleanOut) ||
    recentBotMessages
      .slice(-4)
      .some((m) => CLOSED_STORE_BOT_NOTICE_REGEX.test(extractMessageText(m)));

  const inboundSignal = isInboundClosingAckOrSticker({
    inboundText,
    inboundMessageType,
    allowDeferralPhrases: hasPriorClosedNotice
  });

  if (!inboundSignal.isClosing) {
    return {
      matched: false,
      subRule: null,
      reasonLabel: null,
      reason: 'inbound_not_closing_signal'
    };
  }

  // Sub-rule 1: Closed-store acknowledged
  if (hasPriorClosedNotice) {
    if (config && config.resolve_closed_store_ack === false) {
      return {
        matched: false,
        subRule: 'closed_store_ack',
        reasonLabel: null,
        reason: 'closed_store_ack_disabled_in_config'
      };
    }
    return {
      matched: true,
      subRule: 'closed_store_ack',
      reasonLabel: 'Aviso de loja fechada confirmado',
      inboundKind: inboundSignal.kind
    };
  }

  // Sub-rule 2: Mutual farewell / gratitude closure
  // For pure sticker/emoji or bare "ok", require at least 1 prior bot turn in recentMessages
  const isAmbiguousShortSignal =
    inboundSignal.kind === 'sticker' ||
    inboundSignal.kind === 'emoji' ||
    /^(?:ok+|ta|certo|beleza|blz)$/i.test(normalizePlainText(inboundText));

  if (isAmbiguousShortSignal && recentBotMessages.length === 0) {
    return {
      matched: false,
      subRule: null,
      reasonLabel: null,
      reason: 'sticker_or_bare_ack_without_prior_bot_turn'
    };
  }

  if (!BOT_CLOSING_COURTESY_REGEX.test(cleanOut)) {
    return {
      matched: false,
      subRule: null,
      reasonLabel: null,
      reason: 'outbound_not_closing_courtesy'
    };
  }

  if (config && config.resolve_farewell_and_thanks === false) {
    return {
      matched: false,
      subRule: 'farewell_and_thanks',
      reasonLabel: null,
      reason: 'farewell_and_thanks_disabled_in_config'
    };
  }

  return {
    matched: true,
    subRule: 'farewell_and_thanks',
    reasonLabel: 'Assunto finalizado',
    inboundKind: inboundSignal.kind
  };
}

function hasInFlightJobForConversation(AutomationWorkerRef, conversation, contact) {
  if (!AutomationWorkerRef) return false;
  const convId = conversation?.id;
  if (!convId) return false;

  if (AutomationWorkerRef.pendingHandoffConvs?.has?.(convId)) {
    return true;
  }

  const pendingJobs = AutomationWorkerRef.pendingJobs;
  if (!pendingJobs || typeof pendingJobs.entries !== 'function') {
    return false;
  }

  if (pendingJobs.has?.(convId)) {
    const directJob = pendingJobs.get(convId);
    if (directJob && !directJob.cancelled) return true;
  }

  for (const [, job] of pendingJobs.entries()) {
    if (!job || job.cancelled) continue;
    if (job.params?.conversationId && job.params.conversationId === convId) {
      return true;
    }
    if (
      contact?.id &&
      job.params?.contactId === contact.id &&
      (!conversation.instance_id ||
        !job.params?.instanceId ||
        job.params.instanceId === conversation.instance_id)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Shared 8-Gate Safety Firewall (`evaluateAutoResolveEligibility`).
 * Every automatic or manual sweep resolution MUST pass all 8 gates.
 */
function parseAnyTimestampMs(raw, fallbackMs = 0) {
  if (!raw) return fallbackMs;
  const ms = raw instanceof Date ? raw.getTime() : new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : fallbackMs;
}

async function fetchActivePendingPixLinksByConversations(db, conversationIds = [], nowMs = Date.now()) {
  const map = new Map();
  if (!db || typeof db.from !== 'function') return map;
  const ids = [...new Set((Array.isArray(conversationIds) ? conversationIds : []).filter(Boolean))];
  if (ids.length === 0) return map;

  try {
    const cutoffIso = new Date(nowMs - PENDING_PIX_LINK_LOOKBACK_MS).toISOString();
    let query = db
      .from('pix_payment_links')
      .select('*')
      .eq('status', 'PENDING')
      .gte('created_at', cutoffIso);

    query = ids.length === 1
      ? query.eq('conversation_id', ids[0])
      : query.in('conversation_id', ids);

    const { data, error } = await query;
    if (error || !Array.isArray(data)) return map;

    for (const row of data) {
      if (!row?.conversation_id) continue;
      if (String(row.status || 'PENDING').trim().toUpperCase() !== 'PENDING') continue;
      const list = map.get(row.conversation_id) || [];
      list.push(row);
      map.set(row.conversation_id, list);
    }
  } catch {
    // Gracefully tolerate pre-migration DBs or lightweight unit test mocks
  }

  return map;
}

export function evaluateAutoResolveEligibility({
  rule = 'inactivity',
  subRule = null,
  config = null,
  companySettings = {},
  companyName = '',
  domainCaps = null,
  conversation = null,
  contact = null,
  recentMessages = [],
  pendingPixLinks = [],
  outgoingBotReply = '',
  AutomationWorkerRef = null,
  tenantId = null,
  now = new Date(),
  pendingPixChecker = null,
  inFlightOrderChecker = null,
  activeBridgeChecker = null,
  orderConfirmationCandidateChecker = null
} = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = Number.isNaN(nowDate.getTime()) ? Date.now() : nowDate.getTime();
  const effectiveTenantId = tenantId || conversation?.tenant_id || contact?.tenant_id || null;

  const cfg =
    config ||
    resolveEffectiveTicketAutoResolveConfig(
      companySettings,
      conversation?.instance_id || contact?.instance_id || null,
      domainCaps,
      companyName
    );

  // GATE 1: Effective config `enabled` & specific rule toggle
  if (!cfg || cfg.enabled !== true) {
    return { eligible: false, gate: 1, reason: 'auto_resolve_disabled', effectiveConfig: cfg };
  }

  if (rule === 'topic_completion') {
    if (!cfg.topic_completion_enabled) {
      return { eligible: false, gate: 1, reason: 'topic_completion_disabled', effectiveConfig: cfg };
    }
    if (subRule === 'closed_store_ack' && cfg.resolve_closed_store_ack === false) {
      return { eligible: false, gate: 1, reason: 'closed_store_ack_disabled', effectiveConfig: cfg };
    }
    if (subRule !== 'closed_store_ack' && cfg.resolve_farewell_and_thanks === false) {
      return {
        eligible: false,
        gate: 1,
        reason: 'farewell_and_thanks_disabled',
        effectiveConfig: cfg
      };
    }
  } else if (rule === 'pdv_order_completed') {
    if (!cfg.topic_completion_enabled || cfg.resolve_on_pdv_order_completed === false) {
      return {
        eligible: false,
        gate: 1,
        reason: 'pdv_order_completed_disabled',
        effectiveConfig: cfg
      };
    }
  } else if (rule === 'inactivity') {
    if (!cfg.inactivity_enabled) {
      return { eligible: false, gate: 1, reason: 'inactivity_disabled', effectiveConfig: cfg };
    }
  } else {
    return { eligible: false, gate: 1, reason: `unknown_rule_${rule}`, effectiveConfig: cfg };
  }

  // GATE 2: Active status, no future snooze, contact not blocked
  if (!conversation || !conversation.id) {
    return { eligible: false, gate: 2, reason: 'missing_conversation', effectiveConfig: cfg };
  }

  const normStatus = String(conversation.status || '').trim().toLowerCase();
  if (!RESOLVABLE_CONVERSATION_STATUSES.includes(normStatus)) {
    return {
      eligible: false,
      gate: 2,
      reason: `status_not_resolvable_${normStatus || 'empty'}`,
      effectiveConfig: cfg
    };
  }

  if (conversation.snoozed_until) {
    const snoozeMs = new Date(conversation.snoozed_until).getTime();
    if (Number.isFinite(snoozeMs) && snoozeMs > nowMs) {
      return { eligible: false, gate: 2, reason: 'conversation_snoozed', effectiveConfig: cfg };
    }
  }

  if (contact?.is_blocked === true) {
    return { eligible: false, gate: 2, reason: 'contact_blocked', effectiveConfig: cfg };
  }

  const allSortedDesc = [...(Array.isArray(recentMessages) ? recentMessages : [])].sort(
    (a, b) => getMessageTimestampMs(b, 0) - getMessageTimestampMs(a, 0)
  );
  const conversationalDesc = allSortedDesc.filter(isConversationalMessage);
  const lastConvMsg = conversationalDesc[0] || null;
  const lastSpeaker = lastConvMsg ? classifyMessageSpeaker(lastConvMsg) : null;

  if (Number(conversation.unread_count || 0) > 0 && lastSpeaker === 'client') {
    return {
      eligible: false,
      gate: 2,
      reason: 'unread_client_messages_pending',
      effectiveConfig: cfg
    };
  }

  // GATE 3: Not currently in `AutomationWorker.pendingJobs` or `AutomationWorker.pendingHandoffConvs`
  if (hasInFlightJobForConversation(AutomationWorkerRef, conversation, contact)) {
    return {
      eligible: false,
      gate: 3,
      reason: 'ai_turn_or_handoff_in_flight',
      effectiveConfig: cfg
    };
  }

  // GATE 4 (HARD INVARIANT): Last conversational message MUST be outbound (`bot`/`automation`, or `human` on explicit inactivity opt-in)
  if (!lastConvMsg) {
    return {
      eligible: false,
      gate: 4,
      reason: 'no_conversational_messages',
      effectiveConfig: cfg
    };
  }

  if (lastSpeaker === 'client') {
    return {
      eligible: false,
      gate: 4,
      reason: 'client_is_last_speaker',
      effectiveConfig: cfg
    };
  }

  const fallbackConvMs = conversation.last_message_at
    ? new Date(conversation.last_message_at).getTime()
    : 0;
  const lastMsgTsMs = getMessageTimestampMs(
    lastConvMsg,
    Number.isFinite(fallbackConvMs) ? fallbackConvMs : 0
  );
  const idleMs = lastMsgTsMs > 0 ? Math.max(0, nowMs - lastMsgTsMs) : 0;
  const idleMinutes = Math.floor(idleMs / 60000);

  if (lastSpeaker === 'human') {
    if (rule !== 'inactivity') {
      return {
        eligible: false,
        gate: 4,
        reason: 'last_speaker_is_human_operator',
        effectiveConfig: cfg
      };
    }
    if (cfg.apply_inactivity_to_human_replies !== true) {
      return {
        eligible: false,
        gate: 4,
        reason: 'human_inactivity_auto_resolve_disabled',
        effectiveConfig: cfg
      };
    }
    const requiredHumanIdleMs = cfg.human_inactivity_minutes * 60 * 1000;
    if (!lastMsgTsMs || idleMs < requiredHumanIdleMs) {
      return {
        eligible: false,
        gate: 4,
        reason: 'human_inactivity_threshold_not_reached',
        idleMinutes,
        effectiveConfig: cfg
      };
    }
  } else if (rule === 'inactivity') {
    const requiredBotIdleMs = cfg.inactivity_minutes * 60 * 1000;
    if (!lastMsgTsMs || idleMs < requiredBotIdleMs) {
      return {
        eligible: false,
        gate: 4,
        reason: 'bot_inactivity_threshold_not_reached',
        idleMinutes,
        effectiveConfig: cfg
      };
    }
  }

  // GATE 5 (`protect_human_handoff`): Human pause, handoff notes/announcements & recent human guard
  if (cfg.protect_human_handoff !== false) {
    let latestHandoffTsMs = 0;
    let latestHumanReplyTsMs = 0;
    const activeWindowCutoffMs = nowMs - 12 * 60 * 60 * 1000;

    for (const m of allSortedDesc) {
      const mTs = getMessageTimestampMs(m, 0);
      if (mTs > 0 && mTs < activeWindowCutoffMs) continue;

      const sender = String(m?.sender_type || m?.sender || '').toLowerCase();
      const txt = String(m?.text_content ?? m?.text ?? '');
      const cat = String(
        m?.raw_payload?.category || m?.raw_payload?.note_category || ''
      ).toLowerCase();

      if (sender === 'human' || sender === 'agent') {
        if (mTs > latestHumanReplyTsMs) latestHumanReplyTsMs = mTs;
      }

      if (
        cat === 'human_handoff' ||
        (sender !== 'client' && HUMAN_HANDOFF_MARKER_REGEX.test(txt))
      ) {
        if (mTs > latestHandoffTsMs) latestHandoffTsMs = mTs;
      }
    }

    const hasUnansweredHandoff =
      latestHandoffTsMs > 0 && !(latestHumanReplyTsMs > latestHandoffTsMs);

    const allowHumanInactivityOverride =
      rule === 'inactivity' &&
      cfg.apply_inactivity_to_human_replies === true &&
      lastSpeaker === 'human' &&
      !hasUnansweredHandoff;

    if (hasUnansweredHandoff) {
      return {
        eligible: false,
        gate: 5,
        reason: 'pending_human_handoff',
        effectiveConfig: cfg
      };
    }

    if (!allowHumanInactivityOverride) {
      if (conversation.ai_paused === true) {
        return {
          eligible: false,
          gate: 5,
          reason: 'conversation_ai_paused',
          effectiveConfig: cfg
        };
      }

      if (String(contact?.bot_status || '').trim().toLowerCase() === 'paused') {
        return {
          eligible: false,
          gate: 5,
          reason: 'contact_bot_status_paused',
          effectiveConfig: cfg
        };
      }

      if (contact?.bot_paused_until) {
        const pausedUntilMs = new Date(contact.bot_paused_until).getTime();
        if (Number.isFinite(pausedUntilMs) && pausedUntilMs > nowMs) {
          return {
            eligible: false,
            gate: 5,
            reason: 'contact_bot_paused_until_active',
            effectiveConfig: cfg
          };
        }
      }

      if (typeof AutomationWorkerRef?.isRecentlyHumanPaused === 'function') {
        const memPause = AutomationWorkerRef.isRecentlyHumanPaused({
          conversationId: conversation.id,
          instanceId: conversation.instance_id,
          contactId: contact?.id,
          jid: contact?.whatsapp_jid
        });
        if (memPause) {
          return {
            eligible: false,
            gate: 5,
            reason: 'recent_human_memory_pause',
            effectiveConfig: cfg
          };
        }
      }

      const humanGuard = evaluateRecentHumanConversationGuard(allSortedDesc, { nowMs });
      if (humanGuard.blocked) {
        return {
          eligible: false,
          gate: 5,
          reason: 'recent_human_conversation_guard',
          effectiveConfig: cfg
        };
      }
    }
  }

  // GATE 6 (`pix_grace_minutes` & `pix_payment_links` follow-up + post-follow-up protection): Block while awaiting PIX payment / receipt
  const configuredPixGraceMinutes = Math.max(1, Number(cfg.pix_grace_minutes) || 60);
  const pixGraceMs = configuredPixGraceMinutes * 60 * 1000;
  const minPendingLinkGraceMs =
    Math.max(Number(cfg.pix_grace_minutes) || 60, MIN_PIX_TOTAL_GRACE_MINUTES) * 60 * 1000;
  const cleanStoreId = cleanGastrofoodUuid(companySettings?.gfood_store_id || '');
  const contactPhone = contact?.phone || contact?.whatsapp_jid || '';

  // Inspect recent messages for PDV confirmation, Pix prompts, and 15m PixFollowUpManager nudges
  let latestPixPromptTsMs = 0;
  let latestPixConfirmationTsMs = 0;
  let latestFollowUpMsgTsMs = 0;
  let latestClientReplyTsMs = 0;

  for (const m of allSortedDesc) {
    const mTs = getMessageTimestampMs(m, 0);
    if (!mTs) continue;
    const txt = String(m?.text_content ?? m?.text ?? '');
    const sp = classifyMessageSpeaker(m);

    if (sp === 'client') {
      if (mTs > latestClientReplyTsMs) latestClientReplyTsMs = mTs;
      continue;
    }

    const isFollowUpNudge =
      m?.metadata?.pix_followup_15m === true ||
      m?.raw_payload?.pix_followup_15m === true ||
      m?.raw_payload?.metadata?.pix_followup_15m === true ||
      (txt && PIX_FOLLOWUP_SENT_MARKER_REGEX.test(txt));

    if (isFollowUpNudge && mTs > latestFollowUpMsgTsMs) {
      latestFollowUpMsgTsMs = mTs;
    }

    if (!txt) continue;

    if (PIX_OR_ORDER_CONFIRMED_MARKER_REGEX.test(txt)) {
      if (mTs > latestPixConfirmationTsMs) latestPixConfirmationTsMs = mTs;
    }

    // Note: Do not let the 15m follow-up nudge itself reset `latestPixPromptTsMs` infinitely when a `pix_payment_links` row governs grace
    if (!isFollowUpNudge && nowMs - mTs <= pixGraceMs && PIX_REQUEST_MARKER_REGEX.test(txt)) {
      if (!PIX_OR_ORDER_CONFIRMED_MARKER_REGEX.test(txt) && mTs > latestPixPromptTsMs) {
        latestPixPromptTsMs = mTs;
      }
    }
  }

  // Evaluate active `pix_payment_links` (`status = 'PENDING'`, within last 3h)
  const abandonedPendingPixLinks = [];
  const activePendingPixRows = (Array.isArray(pendingPixLinks) ? pendingPixLinks : []).filter((row) => {
    if (!row || typeof row !== 'object') return false;
    if (String(row.status || 'PENDING').trim().toUpperCase() !== 'PENDING') return false;
    const createdMs = parseAnyTimestampMs(row.created_at || row.createdAt, 0);
    if (createdMs > 0 && nowMs - createdMs > PENDING_PIX_LINK_LOOKBACK_MS) return false;
    // Skip if PDV confirmation arrived in chat AFTER this Pix link was created
    if (createdMs > 0 && latestPixConfirmationTsMs > createdMs) return false;
    return true;
  });

  if (rule !== 'pdv_order_completed' && activePendingPixRows.length > 0) {
    if (rule !== 'inactivity') {
      return {
        eligible: false,
        gate: 6,
        reason: 'pending_pix_link_blocks_topic_completion',
        effectiveConfig: cfg
      };
    }

    for (const row of activePendingPixRows) {
      const createdMs = parseAnyTimestampMs(row.created_at || row.createdAt, 0);
      const rowFollowUpMs = parseAnyTimestampMs(row.followup_sent_at || row.followupSentAt, 0);
      const effectiveFollowUpMs = Math.max(
        rowFollowUpMs,
        latestFollowUpMsgTsMs >= createdMs ? latestFollowUpMsgTsMs : 0
      );

      // 1) Never auto-resolve before the 15-minute PixFollowUpManager follow-up has been sent
      if (!effectiveFollowUpMs) {
        return {
          eligible: false,
          gate: 6,
          reason: 'pending_pix_awaiting_15m_followup',
          effectiveConfig: cfg
        };
      }

      // 2) Never auto-resolve before at least 30 min have elapsed AFTER the 15m follow-up was sent
      if (nowMs - effectiveFollowUpMs < MIN_PIX_POST_FOLLOWUP_GRACE_MS) {
        return {
          eligible: false,
          gate: 6,
          reason: 'pending_pix_post_followup_grace_window',
          effectiveConfig: cfg
        };
      }

      // 3) Enforce minimum total grace `Math.max(Number(cfg.pix_grace_minutes) || 60, 45)` minutes from `created_at`
      if (!createdMs || nowMs - createdMs < minPendingLinkGraceMs) {
        return {
          eligible: false,
          gate: 6,
          reason: 'pending_pix_link_within_grace_window',
          effectiveConfig: cfg
        };
      }

      // 4) If customer replied after the follow-up, ensure full inactivity window since last interaction
      if (latestClientReplyTsMs > effectiveFollowUpMs && idleMs < minPendingLinkGraceMs) {
        return {
          eligible: false,
          gate: 6,
          reason: 'pending_pix_recent_customer_interaction',
          effectiveConfig: cfg
        };
      }

      abandonedPendingPixLinks.push(row);
    }
  }

  const checkPendingPix = pendingPixChecker || getPendingGastrofoodPixOrder;
  const pendingPix = checkPendingPix({
    tenantId: effectiveTenantId,
    conversationId: conversation.id,
    storeId: cleanStoreId,
    phone: contactPhone
  });
  let pendingPixExpiredBeyondGrace = false;
  if (pendingPix) {
    const pixAgeMs = pendingPix.timestamp ? nowMs - Number(pendingPix.timestamp) : 0;
    if (!pendingPix.timestamp || pixAgeMs <= pixGraceMs) {
      return {
        eligible: false,
        gate: 6,
        reason: 'pending_gastrofood_pix_order',
        effectiveConfig: cfg
      };
    }
    pendingPixExpiredBeyondGrace = true;
  }

  if (rule !== 'pdv_order_completed' && !pendingPixExpiredBeyondGrace) {
    const checkInFlight = inFlightOrderChecker || hasRecentSubmittedOrInFlightGastrofoodOrder;
    if (
      checkInFlight({
        tenantId: effectiveTenantId,
        conversationId: conversation.id,
        storeId: cleanStoreId,
        phone: contactPhone
      })
    ) {
      return {
        eligible: false,
        gate: 6,
        reason: 'recent_submitted_or_inflight_gastrofood_order',
        effectiveConfig: cfg
      };
    }
  }

  if (
    rule !== 'pdv_order_completed' &&
    abandonedPendingPixLinks.length === 0 &&
    latestPixPromptTsMs > 0 &&
    !(latestPixConfirmationTsMs > latestPixPromptTsMs)
  ) {
    return {
      eligible: false,
      gate: 6,
      reason: 'pending_pix_within_grace_window',
      effectiveConfig: cfg
    };
  }

  // Gate 6b: Block auto-resolve while `3m + 3m` order confirmation watcher has an active candidate or within 10m of `reminder_3m`
  const checkOrderConfirmationCandidate =
    orderConfirmationCandidateChecker ||
    (({ tenantId: tId, conversationId: cId, nowMs: nMs }) =>
      orderConfirmationFollowUpManager.hasActiveCandidate({
        tenantId: tId,
        conversationId: cId,
        nowMs: nMs
      }));

  if (
    checkOrderConfirmationCandidate({
      tenantId: effectiveTenantId,
      conversationId: conversation.id,
      nowMs
    })
  ) {
    return {
      eligible: false,
      gate: 6,
      reason: 'pending_order_confirmation_followup',
      effectiveConfig: cfg
    };
  }

  if (rule !== 'pdv_order_completed') {
    let latestReminder3mTsMs = 0;
    let latestStage2OutcomeTsMs = 0;
    for (const m of allSortedDesc) {
      const mTs = getMessageTimestampMs(m, 0);
      if (!mTs) continue;
      const stageTag =
        m?.raw_payload?.order_confirmation_followup_stage ||
        m?.metadata?.order_confirmation_followup_stage ||
        m?.raw_payload?.metadata?.order_confirmation_followup_stage ||
        '';
      if (stageTag === 'reminder_3m' && mTs > latestReminder3mTsMs) {
        latestReminder3mTsMs = mTs;
      } else if (
        (stageTag === 'auto_launched_6m' || stageTag === 'auto_launch_blocked_item') &&
        mTs > latestStage2OutcomeTsMs
      ) {
        latestStage2OutcomeTsMs = mTs;
      }
    }

    if (
      latestReminder3mTsMs > 0 &&
      nowMs - latestReminder3mTsMs <= ORDER_CONFIRMATION_REMINDER_GRACE_MS &&
      !(latestStage2OutcomeTsMs > latestReminder3mTsMs) &&
      !(latestPixConfirmationTsMs > latestReminder3mTsMs)
    ) {
      return {
        eligible: false,
        gate: 6,
        reason: 'recent_order_confirmation_3m_reminder_grace',
        effectiveConfig: cfg
      };
    }
  }

  // GATE 7 (`protect_delivery_bridge`): Active Motoboy-Customer GPS bridge or active shift courier with deliveries > 0
  if (cfg.protect_delivery_bridge !== false && contact) {
    const checkBridge = activeBridgeChecker || hasActiveCustomerDeliveryBridge;
    if (
      checkBridge(contact, {
        tenantId: effectiveTenantId,
        contactId: contact.id,
        now: nowDate
      })
    ) {
      return {
        eligible: false,
        gate: 7,
        reason: 'active_customer_delivery_bridge',
        effectiveConfig: cfg
      };
    }

    const dbBridge = contact?.customer_profile?.active_delivery_bridge;
    const aoStage = String(contact?.customer_profile?.active_order?.stage || '').toUpperCase();
    if (
      dbBridge &&
      (dbBridge.status === 'AWAITING_CUSTOMER' || dbBridge.status === 'RELAYED') &&
      aoStage !== 'CONCLUIDO' &&
      aoStage !== 'CANCELADO'
    ) {
      const expMs = dbBridge.expires_at ? new Date(dbBridge.expires_at).getTime() : nowMs + 1;
      if (!Number.isFinite(expMs) || expMs > nowMs) {
        return {
          eligible: false,
          gate: 7,
          reason: 'active_delivery_bridge_profile',
          effectiveConfig: cfg
        };
      }
    }

    if (isActiveShiftCourier(contact, { now: nowDate })) {
      const profileBagCount = Number(
        contact?.customer_profile?.courier_profile?.active_deliveries_count || 0
      );
      const memCourierOrders = effectiveTenantId
        ? getTenantActiveOrdersInMemory(effectiveTenantId, {
            stage: 'SAIU_PARA_ENTREGA',
            maxAgeMs: 90 * 60 * 1000,
            nowMs
          }).filter((e) => e.active_order?.courier_contact_id === contact.id).length
        : 0;

      if (profileBagCount > 0 || memCourierOrders > 0) {
        return {
          eligible: false,
          gate: 7,
          reason: 'active_shift_courier_with_deliveries',
          effectiveConfig: cfg
        };
      }
    }
  }

  // GATE 8 (`protect_post_delivery_issues` & open question guard)
  if (cfg.protect_post_delivery_issues !== false) {
    const activeOrder = contact?.customer_profile?.active_order;
    if (activeOrder?.has_post_delivery_issue === true) {
      const issueAnchor =
        activeOrder.updated_at ||
        activeOrder.completed_at ||
        activeOrder.dispatched_at ||
        activeOrder.prep_started_at ||
        null;
      const issueMs = issueAnchor ? new Date(issueAnchor).getTime() : nowMs;
      if (!Number.isFinite(issueMs) || nowMs - issueMs <= POST_DELIVERY_ISSUE_GUARD_WINDOW_MS) {
        return {
          eligible: false,
          gate: 8,
          reason: 'active_post_delivery_issue',
          effectiveConfig: cfg
        };
      }
    }

    const recentComplaintCutoffMs = nowMs - POST_DELIVERY_ISSUE_GUARD_WINDOW_MS;
    const hasComplaintNote = allSortedDesc.some((m) => {
      const mTs = getMessageTimestampMs(m, 0);
      if (mTs > 0 && mTs < recentComplaintCutoffMs) return false;
      const txt = String(m?.text_content ?? m?.text ?? '');
      const cat = String(
        m?.raw_payload?.category || m?.raw_payload?.note_category || ''
      ).toLowerCase();
      return (
        cat === 'post_delivery_complaint' ||
        POST_DELIVERY_ISSUE_NOTE_REGEX.test(txt)
      );
    });

    if (hasComplaintNote) {
      return {
        eligible: false,
        gate: 8,
        reason: 'recent_post_delivery_complaint_note',
        effectiveConfig: cfg
      };
    }
  }

  if (rule === 'topic_completion') {
    const candidateReply = stripAiTopicCompletedTag(
      String(outgoingBotReply || lastConvMsg?.text_content || lastConvMsg?.text || '')
    ).cleanText.trim();

    if (candidateReply.includes('?')) {
      return {
        eligible: false,
        gate: 8,
        reason: 'bot_reply_has_open_question',
        effectiveConfig: cfg
      };
    }

    if (BOT_OPEN_INPUT_OR_HANDOFF_REGEX.test(candidateReply)) {
      return {
        eligible: false,
        gate: 8,
        reason: 'bot_reply_requests_customer_input',
        effectiveConfig: cfg
      };
    }
  }

  return {
    eligible: true,
    gate: null,
    reason: null,
    idleMinutes,
    lastSpeaker,
    effectiveConfig: cfg,
    abandonedPendingPixLinks
  };
}

/**
 * Atomic CAS Executor (`resolveConversationAutomatically`):
 * 1) CAS update `conversations` (`.eq('id', conv.id).in('status', ['bot','open','pending','unassigned'])`)
 *    setting ONLY valid columns (NEVER `resolved_at` or `metadata`).
 * 2) Insert `"✅ Resolvido por ..."` in `messages` ONLY if CAS updated 1 row & `cfg.log_system_message !== false`.
 * 3) Close open `chat_tickets` rows (`status = 'open'`) for `tenant_id` + `contact_id`.
 * 4) Clear `closingSoonNudgeManager` candidate if present.
 * 5) Publish fast-path `'conversation.resolved'` via `realtime.publishInboxEvent`.
 */
export async function resolveConversationAutomatically({
  supabase = defaultSupabase,
  realtime = defaultRealtime,
  conversation,
  contact = null,
  config = null,
  rule = 'inactivity',
  subRule = null,
  reasonLabel = '',
  idleMinutes = null,
  abandonedPendingPixLinks = null,
  now = new Date()
} = {}) {
  const db = supabase || defaultSupabase;
  const rt = realtime || defaultRealtime;
  if (!db || !conversation?.id) {
    return { resolved: false, reason: 'missing_db_or_conversation' };
  }

  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = (Number.isNaN(nowDate.getTime()) ? new Date() : nowDate).toISOString();
  const tenantId = conversation.tenant_id || contact?.tenant_id || null;
  const contactId = conversation.contact_id || contact?.id || null;
  const instanceId = conversation.instance_id || contact?.instance_id || null;

  const cfg = config || resolveEffectiveTicketAutoResolveConfig({}, instanceId);
  const effectiveReasonLabel =
    reasonLabel ||
    (rule === 'pdv_order_completed'
      ? 'Pedido concluído'
      : rule === 'topic_completion'
      ? (subRule === 'closed_store_ack' ? 'Aviso de loja fechada confirmado' : 'Assunto finalizado')
      : `${Math.max(1, Math.round(Number(idleMinutes) || cfg.inactivity_minutes || 15))}m sem retorno`);

  const systemMsgText = buildAutoResolveSystemMessageText({
    rule,
    subRule,
    reasonLabel: effectiveReasonLabel,
    idleMinutes: idleMinutes ?? cfg.inactivity_minutes,
    now: nowDate
  });

  const shouldUnpauseAi = Boolean(cfg.unpause_ai_on_resolve !== false && conversation.ai_paused);
  const nextAiPaused = shouldUnpauseAi ? false : Boolean(conversation.ai_paused);

  const rawConvPatch = {
    status: 'resolved',
    unread_count: 0,
    assigned_to: null,
    updated_at: nowIso
  };
  if (shouldUnpauseAi) {
    rawConvPatch.ai_paused = false;
    rawConvPatch.ai_paused_manually = false;
  }
  if (cfg.log_system_message !== false) {
    rawConvPatch.last_message_preview = systemMsgText;
  }
  if (conversation.snoozed_until || conversation.snoozed_at || conversation.snoozed_by) {
    rawConvPatch.snoozed_until = null;
    rawConvPatch.snoozed_at = null;
    rawConvPatch.snoozed_by = null;
  }

  const safeConvPatch = sanitizeConversationUpdatePayload(rawConvPatch);

  // 1) Atomic CAS update on `conversations`
  const { data: updatedRows, error: convErr } = await db
    .from('conversations')
    .update(safeConvPatch)
    .eq('id', conversation.id)
    .in('status', RESOLVABLE_CONVERSATION_STATUSES)
    .select('id, tenant_id, contact_id, instance_id, status, ai_paused');

  if (convErr) {
    return {
      resolved: false,
      reason: 'conversations_update_error',
      error: convErr.message || String(convErr)
    };
  }

  const wonCas = Array.isArray(updatedRows)
    ? updatedRows.length === 1
    : Boolean(updatedRows && updatedRows.id);

  if (!wonCas) {
    return {
      resolved: false,
      reason: 'cas_conflict_already_transitioned'
    };
  }

  // 2) Insert system audit row in `messages` starting strictly with `"✅ Resolvido por "`
  let insertedSystemMsg = null;
  if (cfg.log_system_message !== false && tenantId) {
    const safeInstanceId =
      instanceId && instanceId !== 'default' && instanceId !== 'all' ? instanceId : null;

    const msgRow = {
      conversation_id: conversation.id,
      tenant_id: tenantId,
      text_content: systemMsgText,
      sender_type: 'system',
      direction: 'outgoing',
      status: 'sent',
      timestamp: nowIso,
      instance_id: safeInstanceId,
      raw_payload: {
        auto_resolved: true,
        auto_resolve_rule: rule,
        auto_resolve_sub_rule: subRule || null,
        auto_resolve_reason: effectiveReasonLabel
      }
    };

    try {
      const { data: msgInserted, error: msgErr } = await db
        .from('messages')
        .insert([msgRow])
        .select('*');

      if (!msgErr && msgInserted) {
        const rawInserted = Array.isArray(msgInserted) ? msgInserted[0] : msgInserted;
        if (rawInserted) {
          insertedSystemMsg = {
            ...rawInserted,
            text: rawInserted.text_content || systemMsgText,
            sender: 'system'
          };
        }
      }
    } catch (msgEx) {
      console.warn(
        `[TicketAutoResolve] Aviso ao registrar mensagem de auditoria na conversa ${conversation.id}:`,
        msgEx?.message || msgEx
      );
    }
  }

  // 3) Close any open `chat_tickets` row (`status = 'open'`) for `tenant_id` + `contact_id`
  let closedTicketsCount = 0;
  if (tenantId && contactId) {
    try {
      const { data: closedTickets } = await db
        .from('chat_tickets')
        .update({
          status: 'resolved',
          closed_at: nowIso,
          resolution_summary: `Auto-resolvido (${effectiveReasonLabel})`,
          updated_at: nowIso
        })
        .eq('tenant_id', tenantId)
        .eq('contact_id', contactId)
        .eq('status', 'open')
        .select('id');

      if (Array.isArray(closedTickets)) {
        closedTicketsCount = closedTickets.length;
      } else if (closedTickets?.id) {
        closedTicketsCount = 1;
      }
    } catch (ticketErr) {
      console.warn(
        `[TicketAutoResolve] Aviso ao encerrar chat_tickets do contato ${contactId}:`,
        ticketErr?.message || ticketErr
      );
    }
  }

  // 4) Clear `closingSoonNudgeManager` & `orderConfirmationFollowUpManager` candidates if present
  try {
    closingSoonNudgeManager.clearCandidate({
      tenantId,
      conversationId: conversation.id
    });
  } catch (_) {}
  try {
    orderConfirmationFollowUpManager.clearCandidate({
      tenantId,
      conversationId: conversation.id,
      reason: 'ticket_auto_resolved'
    });
  } catch (_) {}

  // 4b) If resolved for inactivity abandonment while unpaid PENDING Pix link(s) existed, expire links + record internal CRM note
  const expiredPixShortCodes = [];
  if (rule === 'inactivity') {
    try {
      const nowMs = Number.isNaN(nowDate.getTime()) ? Date.now() : nowDate.getTime();
      let pixRowsToExpire = Array.isArray(abandonedPendingPixLinks)
        ? abandonedPendingPixLinks
        : null;

      if (!pixRowsToExpire) {
        const fetchedMap = await fetchActivePendingPixLinksByConversations(
          db,
          [conversation.id],
          nowMs
        );
        pixRowsToExpire = fetchedMap.get(conversation.id) || [];
      }

      if (pixRowsToExpire.length > 0) {
        const notedOrders = new Set();
        for (const pixRow of pixRowsToExpire) {
          const shortCode = String(pixRow?.short_code || pixRow?.shortCode || '').trim();
          const orderNum = String(pixRow?.order_number || pixRow?.orderNumber || '')
            .replace(/^#/, '')
            .trim();
          const orderId = String(pixRow?.order_id || pixRow?.orderId || '').trim();

          if (shortCode) {
            try {
              await markPixPaymentLinksStatus({
                shortCode,
                conversationId: conversation.id,
                orderId: orderId || null,
                orderNumber: orderNum || null,
                status: 'EXPIRED',
                supabaseClient: db
              });
              expiredPixShortCodes.push(shortCode);
            } catch (_) {}
          }

          if (tenantId && contactId) {
            const noteDedupKey = orderNum || shortCode || 'pending';
            if (!notedOrders.has(noteDedupKey)) {
              notedOrders.add(noteDedupKey);
              const displayNum = orderNum || shortCode || 'S/N';
              await createInternalCrmNote({
                supabase: db,
                tenantId,
                contactId,
                conversationId: conversation.id,
                category: 'ai_reported_anomaly',
                title: `Pedido #${displayNum} encerrado por inatividade com Pix não pago (Status=1)`,
                difficulty: `O Pedido #${displayNum} permaneceu com Pix pendente (Status=1) sem pagamento nem retorno do cliente após o lembrete automático de 15 minutos e o encerramento completo da janela de tolerância.`,
                actionTaken: `Ticket auto-resolvido por inatividade (${effectiveReasonLabel}) e link Pix${shortCode ? ` (${shortCode})` : ''} marcado como EXPIRED.`,
                orderNumber: orderNum,
                orderId,
                nowMs
              });
            }
          }
        }

        try {
          clearPendingGastrofoodPixOrder({
            tenantId,
            conversationId: conversation.id,
            phone: contact?.phone || contact?.whatsapp_jid || ''
          });
        } catch (_) {}
      }
    } catch (pixAbandonErr) {
      console.warn(
        `[TicketAutoResolve] Aviso ao expirar link Pix abandonado na conversa ${conversation.id}:`,
        pixAbandonErr?.message || pixAbandonErr
      );
    }
  }

  // 5) Publish fast-path `'conversation.resolved'` via `realtime.publishInboxEvent`
  const broadcastPayload = {
    tenantId,
    conversationId: conversation.id,
    contactId,
    instanceId,
    status: 'resolved',
    aiPaused: nextAiPaused,
    rule,
    reasonLabel: effectiveReasonLabel,
    resolvedAt: nowIso,
    systemMessage: insertedSystemMsg
  };

  if (rt && typeof rt.publishInboxEvent === 'function' && tenantId) {
    try {
      await rt.publishInboxEvent(tenantId, 'conversation.resolved', broadcastPayload);
    } catch (_) {}
  }

  return {
    resolved: true,
    conversationId: conversation.id,
    contactId,
    instanceId,
    tenantId,
    rule,
    subRule,
    reasonLabel: effectiveReasonLabel,
    aiPaused: nextAiPaused,
    resolvedAt: nowIso,
    systemMessage: insertedSystemMsg,
    closedTicketsCount,
    expiredPixShortCodes,
    broadcastPayload
  };
}

export class TicketAutoResolveManager {
  constructor(deps = {}) {
    this.supabase = deps.supabase || defaultSupabase;
    this.realtime = deps.realtime || defaultRealtime;
    this.nodeId = deps.nodeId || null;
    this.isInstanceAllowedForNodeFn = deps.isInstanceAllowedForNodeFn || null;
    this.hasActiveSessionLeaseFn = deps.hasActiveSessionLeaseFn || null;
    this.automationWorker = deps.automationWorker || null;
    this.sweepIntervalMs = deps.sweepIntervalMs || AUTO_RESOLVE_SWEEP_INTERVAL_MS;

    this.intervalId = null;
    this.sweepInFlight = false;
    this.tenantContextCache = new BoundedMap(500); // tenantId -> { companySettings, domainCaps, fetchedAt }
    this.pendingPostReplyTimers = new Map(); // conversationId -> { timer, cancel }
  }

  configure(deps = {}) {
    if (deps.supabase) this.supabase = deps.supabase;
    if (deps.realtime) this.realtime = deps.realtime;
    if (deps.nodeId !== undefined) this.nodeId = deps.nodeId;
    if (deps.isInstanceAllowedForNodeFn !== undefined) {
      this.isInstanceAllowedForNodeFn = deps.isInstanceAllowedForNodeFn;
    }
    if (deps.hasActiveSessionLeaseFn !== undefined) {
      this.hasActiveSessionLeaseFn = deps.hasActiveSessionLeaseFn;
    }
    if (deps.automationWorker !== undefined) {
      this.automationWorker = deps.automationWorker;
    }
    if (deps.sweepIntervalMs) {
      this.sweepIntervalMs = deps.sweepIntervalMs;
    }
    return this;
  }

  setAutomationWorker(worker) {
    this.automationWorker = worker;
    return this;
  }

  isSuspendedByLocalDevEnv() {
    const appEnv = String(process.env.APP_ENV || '').trim().toLowerCase();
    return (
      appEnv === 'alpha' ||
      process.env.IS_LOCAL_DEV === 'true' ||
      process.env.DISABLE_AUTO_START_SESSIONS === 'true'
    );
  }

  start() {
    if (this.isSuspendedByLocalDevEnv()) {
      console.log(
        '[TicketAutoResolve] Background sweep suspenso (APP_ENV=alpha / IS_LOCAL_DEV / DISABLE_AUTO_START_SESSIONS).'
      );
      return false;
    }
    if (this.intervalId) return true;

    console.log(
      `[TicketAutoResolve] Inicializando motor de auto-resolução inteligente (sweep=${Math.round(
        this.sweepIntervalMs / 1000
      )}s)...`
    );
    this.intervalId = setInterval(() => {
      this.runSweep().catch((err) => {
        if (!isTransientSupabaseError(err)) {
          console.warn('[TicketAutoResolve] Aviso no sweep periódico:', err?.message || err);
        }
      });
    }, this.sweepIntervalMs);
    this.intervalId.unref?.();
    return true;
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    for (const [, entry] of this.pendingPostReplyTimers.entries()) {
      if (entry?.timer) clearTimeout(entry.timer);
    }
    this.pendingPostReplyTimers.clear();
  }

  resetForTests() {
    this.stop();
    this.tenantContextCache.clear();
    this.sweepInFlight = false;
  }

  invalidateTenantCache(tenantId) {
    if (tenantId) {
      this.tenantContextCache.delete(String(tenantId).trim());
    } else {
      this.tenantContextCache.clear();
    }
  }

  cancelPendingPostReplyResolve(conversationId) {
    if (!conversationId) return false;
    const entry = this.pendingPostReplyTimers.get(conversationId);
    if (!entry) return false;
    if (entry.timer) clearTimeout(entry.timer);
    this.pendingPostReplyTimers.delete(conversationId);
    return true;
  }

  async _getTenantContext(tenantId, { supabaseClient = null, forceRefresh = false } = {}) {
    if (!tenantId) {
      return {
        companyName: '',
        companySettings: {},
        domainCaps: resolveBotDomainCapabilities({ companySettings: {} })
      };
    }

    const db = supabaseClient || this.supabase || defaultSupabase;
    const useSharedCache = !supabaseClient || supabaseClient === this.supabase;

    if (useSharedCache && !forceRefresh) {
      const cached = this.tenantContextCache.get(tenantId);
      if (cached && Date.now() - cached.fetchedAt < TENANT_CONFIG_CACHE_TTL_MS) {
        return cached;
      }
    }

    let companyName = '';
    let companySettings = {};
    try {
      const { data: comp } = await db
        .from('companies')
        .select('id, name, settings')
        .eq('id', tenantId)
        .maybeSingle();

      if (typeof comp?.name === 'string') {
        companyName = comp.name.trim();
      }
      if (comp?.settings && typeof comp.settings === 'object') {
        companySettings = comp.settings;
      }
    } catch (_) {}

    const domainCaps = resolveBotDomainCapabilities({ companySettings });
    const ctx = {
      companyName,
      companySettings,
      domainCaps,
      fetchedAt: Date.now()
    };

    if (useSharedCache) {
      this.tenantContextCache.set(tenantId, ctx);
    }
    return ctx;
  }

  /**
   * Schedules post-reply Rule A auto-resolution (`1500ms` default delay) after `sendFinalResponse` succeeds.
   * Automatically aborts if `turnCoordinator.getInboundSeq(key)` advances or if a new client message
   * or human takeover occurs before the timer fires.
   */
  schedulePostReplyResolve({
    tenantId,
    instanceId = null,
    conversationId,
    contactId = null,
    key = null,
    expectedInboundSeq = null,
    outgoingBotReply = '',
    subRule = 'farewell_and_thanks',
    reasonLabel = 'Assunto finalizado',
    companyName = '',
    companySettings = null,
    domainCaps = null,
    turnCoordinator = null,
    AutomationWorkerRef = null,
    supabaseClient = null,
    realtimeClient = null,
    delayMs = POST_REPLY_RESOLVE_DELAY_MS
  } = {}) {
    if (!tenantId || !conversationId) {
      return Promise.resolve({ resolved: false, reason: 'missing_tenant_or_conversation' });
    }

    this.cancelPendingPostReplyResolve(conversationId);

    const safeDelayMs = Math.max(0, Number.isFinite(Number(delayMs)) ? Number(delayMs) : POST_REPLY_RESOLVE_DELAY_MS);
    const workerRef = AutomationWorkerRef || this.automationWorker;
    const db = supabaseClient || this.supabase || defaultSupabase;
    const rt = realtimeClient || this.realtime || defaultRealtime;

    let resolvePromiseFn;
    const completionPromise = new Promise((resolve) => {
      resolvePromiseFn = resolve;
    });

    const timer = setTimeout(async () => {
      this.pendingPostReplyTimers.delete(conversationId);
      try {
        if (
          turnCoordinator &&
          key &&
          expectedInboundSeq !== null &&
          expectedInboundSeq !== undefined &&
          typeof turnCoordinator.getInboundSeq === 'function' &&
          turnCoordinator.getInboundSeq(key) !== expectedInboundSeq
        ) {
          resolvePromiseFn({ resolved: false, reason: 'aborted_new_inbound_seq' });
          return;
        }

        const tenantCtx = companySettings
          ? {
              companyName: String(companyName || '').trim(),
              companySettings,
              domainCaps: domainCaps || resolveBotDomainCapabilities({ companySettings })
            }
          : await this._getTenantContext(tenantId, { supabaseClient: db });

        const [convRes, msgsRes] = await Promise.all([
          db
            .from('conversations')
            .select(
              'id, tenant_id, contact_id, instance_id, status, assigned_to, unread_count, last_message_at, last_message_preview, snoozed_until, snoozed_at, snoozed_by, ai_paused, ai_paused_manually'
            )
            .eq('id', conversationId)
            .maybeSingle(),
          db
            .from('messages')
            .select('id, sender_type, direction, message_type, text_content, timestamp, raw_payload')
            .eq('conversation_id', conversationId)
            .order('timestamp', { ascending: false })
            .limit(20)
        ]);

        const conv = convRes?.data || null;
        if (!conv) {
          resolvePromiseFn({ resolved: false, reason: 'conversation_not_found' });
          return;
        }

        const resolvedContactId = contactId || conv.contact_id || null;
        let contact = null;
        if (resolvedContactId) {
          const { data: cRow } = await db
            .from('contacts')
            .select(
              'id, tenant_id, instance_id, name, custom_name, phone, whatsapp_jid, is_blocked, bot_status, bot_paused_until, customer_profile'
            )
            .eq('id', resolvedContactId)
            .maybeSingle();
          contact = cRow || null;
        }

        // Re-check inbound sequence after DB round-trip
        if (
          turnCoordinator &&
          key &&
          expectedInboundSeq !== null &&
          expectedInboundSeq !== undefined &&
          typeof turnCoordinator.getInboundSeq === 'function' &&
          turnCoordinator.getInboundSeq(key) !== expectedInboundSeq
        ) {
          resolvePromiseFn({ resolved: false, reason: 'aborted_new_inbound_seq_post_fetch' });
          return;
        }

        const effConfig = resolveEffectiveTicketAutoResolveConfig(
          tenantCtx.companySettings,
          conv.instance_id || instanceId,
          tenantCtx.domainCaps,
          tenantCtx.companyName
        );

        const nowEval = new Date();
        const pendingPixMap = await fetchActivePendingPixLinksByConversations(
          db,
          [conversationId],
          nowEval.getTime()
        );

        const eligibility = evaluateAutoResolveEligibility({
          rule: 'topic_completion',
          subRule,
          config: effConfig,
          companySettings: tenantCtx.companySettings,
          domainCaps: tenantCtx.domainCaps,
          conversation: conv,
          contact,
          recentMessages: Array.isArray(msgsRes?.data) ? msgsRes.data : [],
          pendingPixLinks: pendingPixMap.get(conversationId) || [],
          outgoingBotReply,
          AutomationWorkerRef: workerRef,
          tenantId,
          now: nowEval
        });

        if (!eligibility.eligible) {
          resolvePromiseFn({
            resolved: false,
            reason: eligibility.reason,
            gate: eligibility.gate
          });
          return;
        }

        const execRes = await resolveConversationAutomatically({
          supabase: db,
          realtime: rt,
          conversation: conv,
          contact,
          config: effConfig,
          rule: 'topic_completion',
          subRule,
          reasonLabel,
          idleMinutes: eligibility.idleMinutes,
          now: new Date()
        });

        resolvePromiseFn(execRes);
      } catch (err) {
        console.warn(
          `[TicketAutoResolve] Aviso no post-reply resolve (${conversationId}):`,
          err?.message || err
        );
        resolvePromiseFn({ resolved: false, reason: 'exception', error: err?.message || String(err) });
      }
    }, safeDelayMs);

    timer.unref?.();
    this.pendingPostReplyTimers.set(conversationId, { timer, promise: completionPromise });
    return completionPromise;
  }

  /**
   * Triggered by `pdv-kds-lifecycle.js` when `classified.kind === 'PDV_ORDER_COMPLETED'` (`🎉 SEU PEDIDO FOI CONCLUÍDO 🎉`).
   */
  async tryResolveOnPdvOrderCompleted({
    supabase: supabaseClient = null,
    realtime: realtimeClient = null,
    tenantId,
    instanceId = null,
    conversationId = null,
    contactId = null,
    contact = null,
    text = '',
    timestamp = new Date()
  } = {}) {
    const db = supabaseClient || this.supabase || defaultSupabase;
    const rt = realtimeClient || this.realtime || defaultRealtime;
    if (!db || !tenantId) {
      return { resolved: false, reason: 'missing_db_or_tenant' };
    }

    try {
      let conv = null;
      if (conversationId) {
        const { data } = await db
          .from('conversations')
          .select(
            'id, tenant_id, contact_id, instance_id, status, assigned_to, unread_count, last_message_at, last_message_preview, snoozed_until, snoozed_at, snoozed_by, ai_paused, ai_paused_manually'
          )
          .eq('id', conversationId)
          .maybeSingle();
        conv = data || null;
      } else if (contactId) {
        let q = db
          .from('conversations')
          .select(
            'id, tenant_id, contact_id, instance_id, status, assigned_to, unread_count, last_message_at, last_message_preview, snoozed_until, snoozed_at, snoozed_by, ai_paused, ai_paused_manually'
          )
          .eq('tenant_id', tenantId)
          .eq('contact_id', contactId)
          .in('status', RESOLVABLE_CONVERSATION_STATUSES)
          .order('last_message_at', { ascending: false })
          .limit(1);
        if (instanceId) q = q.eq('instance_id', instanceId);
        const { data } = await q.maybeSingle();
        conv = data || null;
      }

      if (!conv) {
        return { resolved: false, reason: 'conversation_not_found' };
      }

      const resolvedContactId = contact?.id || contactId || conv.contact_id || null;
      let fullContact = contact;
      if (!fullContact && resolvedContactId) {
        const { data: cRow } = await db
          .from('contacts')
          .select(
            'id, tenant_id, instance_id, name, custom_name, phone, whatsapp_jid, is_blocked, bot_status, bot_paused_until, customer_profile'
          )
          .eq('id', resolvedContactId)
          .maybeSingle();
        fullContact = cRow || null;
      }

      const tenantCtx = await this._getTenantContext(tenantId, { supabaseClient: db });
      const effConfig = resolveEffectiveTicketAutoResolveConfig(
        tenantCtx.companySettings,
        conv.instance_id || instanceId,
        tenantCtx.domainCaps,
        tenantCtx.companyName
      );

      const { data: dbMsgs } = await db
        .from('messages')
        .select('id, sender_type, direction, message_type, text_content, timestamp, raw_payload')
        .eq('conversation_id', conv.id)
        .order('timestamp', { ascending: false })
        .limit(20);

      const recentMessages = Array.isArray(dbMsgs) ? [...dbMsgs] : [];
      const eventTsIso = (timestamp instanceof Date ? timestamp : new Date(timestamp)).toISOString();

      // Ensure the PDV completion message itself is represented in recentMessages even when invoked directly
      if (
        text &&
        !recentMessages.some((m) =>
          String(m?.text_content || '').includes('SEU PEDIDO FOI CONCLU')
        )
      ) {
        recentMessages.unshift({
          id: 'synthetic-pdv-completed',
          sender_type: 'automation',
          direction: 'outbound',
          message_type: 'text',
          text_content: text,
          timestamp: eventTsIso
        });
      }

      const nowEval = new Date(
        Math.max(Date.now(), new Date(eventTsIso).getTime() || Date.now())
      );

      const eligibility = evaluateAutoResolveEligibility({
        rule: 'pdv_order_completed',
        config: effConfig,
        companySettings: tenantCtx.companySettings,
        domainCaps: tenantCtx.domainCaps,
        conversation: conv,
        contact: fullContact,
        recentMessages,
        AutomationWorkerRef: this.automationWorker,
        tenantId,
        now: nowEval
      });

      if (!eligibility.eligible) {
        return {
          resolved: false,
          reason: eligibility.reason,
          gate: eligibility.gate
        };
      }

      return await resolveConversationAutomatically({
        supabase: db,
        realtime: rt,
        conversation: conv,
        contact: fullContact,
        config: effConfig,
        rule: 'pdv_order_completed',
        reasonLabel: 'Pedido concluído',
        idleMinutes: eligibility.idleMinutes,
        now: nowEval
      });
    } catch (err) {
      console.warn(
        '[TicketAutoResolve] Aviso em tryResolveOnPdvOrderCompleted:',
        err?.message || err
      );
      return { resolved: false, reason: 'exception', error: err?.message || String(err) };
    }
  }

  async _hasNodeLeaseForConversation(conv, leaseMemo) {
    const instId = conv?.instance_id || null;
    const tId = conv?.tenant_id || null;

    if (typeof this.isInstanceAllowedForNodeFn === 'function' && instId) {
      if (!this.isInstanceAllowedForNodeFn(instId, tId)) {
        return false;
      }
    }

    if (typeof this.hasActiveSessionLeaseFn !== 'function') {
      return true;
    }

    if (!instId) {
      return true;
    }

    if (leaseMemo.has(instId)) {
      return leaseMemo.get(instId);
    }

    let leased = false;
    try {
      leased = Boolean(
        await this.hasActiveSessionLeaseFn({ instanceId: instId, tenantId: tId })
      );
    } catch {
      leased = false;
    }
    leaseMemo.set(instId, leased);
    return leased;
  }

  /**
   * Periodic Rule B background sweep (`45s`).
   * Strictly enforces `IS_LOCAL_DEV` suspension AND multi-node session lease ownership.
   */
  async runSweep({ now = new Date() } = {}) {
    if (this.isSuspendedByLocalDevEnv()) {
      return { swept: 0, resolved: 0, items: [], suspended: true };
    }
    if (
      nodeSupabaseCircuitBreaker &&
      typeof nodeSupabaseCircuitBreaker.isCircuitOpen === 'function' &&
      nodeSupabaseCircuitBreaker.isCircuitOpen()
    ) {
      return { swept: 0, resolved: 0, items: [], circuitOpen: true };
    }
    if (this.sweepInFlight) {
      return { swept: 0, resolved: 0, items: [], skippedInFlight: true };
    }

    this.sweepInFlight = true;
    try {
      const db = this.supabase || defaultSupabase;
      const rt = this.realtime || defaultRealtime;
      const nowDate = now instanceof Date ? now : new Date(now);
      const nowMs = nowDate.getTime();

      const minIdlePreCutoffIso = new Date(nowMs - 60 * 1000).toISOString(); // >= 1m idle
      const lookbackCutoffIso = new Date(
        nowMs - DEFAULT_SWEEP_LOOKBACK_HOURS * 60 * 60 * 1000
      ).toISOString();

      const { data: candidates, error } = await db
        .from('conversations')
        .select(
          'id, tenant_id, contact_id, instance_id, status, assigned_to, unread_count, last_message_at, last_message_preview, snoozed_until, snoozed_at, snoozed_by, ai_paused, ai_paused_manually'
        )
        .in('status', RESOLVABLE_CONVERSATION_STATUSES)
        .gte('last_message_at', lookbackCutoffIso)
        .lte('last_message_at', minIdlePreCutoffIso)
        .order('last_message_at', { ascending: true })
        .limit(100);

      if (error || !Array.isArray(candidates) || candidates.length === 0) {
        return { swept: 0, resolved: 0, items: [] };
      }

      const leaseMemo = new Map();
      const qualifiedConvs = [];

      for (const conv of candidates) {
        if (!conv?.id || !conv?.tenant_id) continue;
        const ownsLease = await this._hasNodeLeaseForConversation(conv, leaseMemo);
        if (!ownsLease) continue;

        const tenantCtx = await this._getTenantContext(conv.tenant_id, { supabaseClient: db });
        const cfg = resolveEffectiveTicketAutoResolveConfig(
          tenantCtx.companySettings,
          conv.instance_id,
          tenantCtx.domainCaps,
          tenantCtx.companyName
        );

        if (!cfg.enabled || !cfg.inactivity_enabled) continue;

        const minMinutesNeeded = cfg.apply_inactivity_to_human_replies
          ? Math.min(cfg.inactivity_minutes, cfg.human_inactivity_minutes)
          : cfg.inactivity_minutes;

        const lastAtMs = conv.last_message_at ? new Date(conv.last_message_at).getTime() : 0;
        if (Number.isFinite(lastAtMs) && lastAtMs > 0 && nowMs - lastAtMs < minMinutesNeeded * 60000) {
          continue;
        }

        qualifiedConvs.push({ conv, tenantCtx, cfg });
      }

      if (qualifiedConvs.length === 0) {
        return { swept: candidates.length, resolved: 0, items: [] };
      }

      const contactIds = [
        ...new Set(qualifiedConvs.map((q) => q.conv.contact_id).filter(Boolean))
      ];
      const contactsMap = new Map();
      if (contactIds.length > 0) {
        const { data: cRows } = await db
          .from('contacts')
          .select(
            'id, tenant_id, instance_id, name, custom_name, phone, whatsapp_jid, is_blocked, bot_status, bot_paused_until, customer_profile'
          )
          .in('id', contactIds);
        for (const c of cRows || []) {
          contactsMap.set(c.id, c);
        }
      }

      const pendingPixMap = await fetchActivePendingPixLinksByConversations(
        db,
        qualifiedConvs.map((q) => q.conv.id),
        nowMs
      );

      const resolvedItems = [];
      for (const { conv, tenantCtx, cfg } of qualifiedConvs) {
        const contact = conv.contact_id ? contactsMap.get(conv.contact_id) || null : null;
        const { data: recentMsgs } = await db
          .from('messages')
          .select('id, sender_type, direction, message_type, text_content, timestamp, raw_payload')
          .eq('conversation_id', conv.id)
          .order('timestamp', { ascending: false })
          .limit(20);

        const eligibility = evaluateAutoResolveEligibility({
          rule: 'inactivity',
          config: cfg,
          companySettings: tenantCtx.companySettings,
          domainCaps: tenantCtx.domainCaps,
          conversation: conv,
          contact,
          recentMessages: Array.isArray(recentMsgs) ? recentMsgs : [],
          pendingPixLinks: pendingPixMap.get(conv.id) || [],
          AutomationWorkerRef: this.automationWorker,
          tenantId: conv.tenant_id,
          now: nowDate
        });

        if (!eligibility.eligible) continue;

        const reasonLabel = `${Math.max(1, eligibility.idleMinutes)}m sem retorno`;
        const res = await resolveConversationAutomatically({
          supabase: db,
          realtime: rt,
          conversation: conv,
          contact,
          config: cfg,
          rule: 'inactivity',
          reasonLabel,
          idleMinutes: eligibility.idleMinutes,
          abandonedPendingPixLinks: eligibility.abandonedPendingPixLinks,
          now: nowDate
        });

        if (res.resolved) {
          resolvedItems.push({
            conversationId: conv.id,
            contactId: conv.contact_id || null,
            contactName: contact?.custom_name || contact?.name || contact?.phone || 'Cliente',
            instanceId: conv.instance_id || null,
            rule: 'inactivity',
            reasonLabel,
            idleMinutes: eligibility.idleMinutes
          });
        }
      }

      return {
        swept: candidates.length,
        resolved: resolvedItems.length,
        items: resolvedItems
      };
    } finally {
      this.sweepInFlight = false;
    }
  }

  /**
   * User-triggered UI sweep (`POST /api/v1/tickets/auto-resolve/sweep-now`):
   * Supports `dryRun: true` preview and `dryRun: false` immediate guarded execution
   * without requiring node session lease ownership (atomic CAS guarantees safety).
   */
  async runManualTenantSweep({
    tenantId,
    instanceId = null,
    dryRun = false,
    lookbackHours = DEFAULT_SWEEP_LOOKBACK_HOURS,
    supabaseClient = null,
    realtimeClient = null,
    now = new Date()
  } = {}) {
    if (!tenantId) {
      throw new Error('tenantId é obrigatório para varredura de tickets.');
    }

    const db = supabaseClient || this.supabase || defaultSupabase;
    const rt = realtimeClient || this.realtime || defaultRealtime;
    const nowDate = now instanceof Date ? now : new Date(now);
    const nowMs = nowDate.getTime();
    const isDryRun = Boolean(dryRun);

    const tenantCtx = await this._getTenantContext(tenantId, {
      supabaseClient: db,
      forceRefresh: true
    });

    let query = db
      .from('conversations')
      .select(
        'id, tenant_id, contact_id, instance_id, status, assigned_to, unread_count, last_message_at, last_message_preview, snoozed_until, snoozed_at, snoozed_by, ai_paused, ai_paused_manually'
      )
      .eq('tenant_id', tenantId)
      .in('status', RESOLVABLE_CONVERSATION_STATUSES)
      .order('last_message_at', { ascending: true })
      .limit(200);

    if (instanceId && instanceId !== 'all' && instanceId !== 'default') {
      query = query.eq('instance_id', instanceId);
    }

    const isUnlimitedLookback =
      lookbackHours === 'all' ||
      lookbackHours === null ||
      Number(lookbackHours) === 0;

    if (!isUnlimitedLookback) {
      const hours = clampInt(lookbackHours, DEFAULT_SWEEP_LOOKBACK_HOURS, 1, 8760);
      const cutoffIso = new Date(nowMs - hours * 60 * 60 * 1000).toISOString();
      query = query.gte('last_message_at', cutoffIso);
    }

    const { data: openConvs, error } = await query;
    if (error) {
      throw new Error(error.message || 'Falha ao consultar conversas ativas do tenant.');
    }

    const list = Array.isArray(openConvs) ? openConvs : [];
    if (list.length === 0) {
      return {
        ok: true,
        dryRun: isDryRun,
        scannedCount: 0,
        eligibleCount: 0,
        resolvedCount: 0,
        items: []
      };
    }

    const contactIds = [...new Set(list.map((c) => c.contact_id).filter(Boolean))];
    const contactsMap = new Map();
    if (contactIds.length > 0) {
      const { data: cRows } = await db
        .from('contacts')
        .select(
          'id, tenant_id, instance_id, name, custom_name, phone, whatsapp_jid, is_blocked, bot_status, bot_paused_until, customer_profile'
        )
        .in('id', contactIds);
      for (const c of cRows || []) {
        contactsMap.set(c.id, c);
      }
    }

    const pendingPixMap = await fetchActivePendingPixLinksByConversations(
      db,
      list.map((c) => c.id),
      nowMs
    );

    const items = [];
    let eligibleCount = 0;
    let resolvedCount = 0;

    for (const conv of list) {
      const contact = conv.contact_id ? contactsMap.get(conv.contact_id) || null : null;
      const convPendingPixLinks = pendingPixMap.get(conv.id) || [];
      const cfg = resolveEffectiveTicketAutoResolveConfig(
        tenantCtx.companySettings,
        conv.instance_id,
        tenantCtx.domainCaps,
        tenantCtx.companyName
      );

      if (!cfg.enabled) continue;

      const { data: recentMsgsRaw } = await db
        .from('messages')
        .select('id, sender_type, direction, message_type, text_content, timestamp, raw_payload')
        .eq('conversation_id', conv.id)
        .order('timestamp', { ascending: false })
        .limit(20);

      const recentMessages = Array.isArray(recentMsgsRaw) ? recentMsgsRaw : [];

      // 1) Try Rule B (`inactivity`)
      let matchedDecision = null;
      const inactElig = evaluateAutoResolveEligibility({
        rule: 'inactivity',
        config: cfg,
        companySettings: tenantCtx.companySettings,
        domainCaps: tenantCtx.domainCaps,
        conversation: conv,
        contact,
        recentMessages,
        pendingPixLinks: convPendingPixLinks,
        AutomationWorkerRef: this.automationWorker,
        tenantId,
        now: nowDate
      });

      if (inactElig.eligible) {
        matchedDecision = {
          rule: 'inactivity',
          subRule: null,
          reasonLabel: `${Math.max(1, inactElig.idleMinutes)}m sem retorno`,
          idleMinutes: inactElig.idleMinutes,
          abandonedPendingPixLinks: inactElig.abandonedPendingPixLinks
        };
      } else {
        // 2) Fallback to Rule A (`pdv_order_completed` or `topic_completion`) when conversation already concluded semantically
        const convMsgsDesc = [...recentMessages]
          .sort((a, b) => getMessageTimestampMs(b, 0) - getMessageTimestampMs(a, 0))
          .filter(isConversationalMessage);

        const lastMsg = convMsgsDesc[0] || null;
        const prevMsg = convMsgsDesc[1] || null;

        if (lastMsg && classifyMessageSpeaker(lastMsg) !== 'client') {
          const lastTxt = String(lastMsg.text_content || '');
          const pdvClass = classifyPdvKdsAutomationMessage(lastTxt);

          if (pdvClass?.isAutomation && pdvClass.kind === 'PDV_ORDER_COMPLETED') {
            const pdvElig = evaluateAutoResolveEligibility({
              rule: 'pdv_order_completed',
              config: cfg,
              companySettings: tenantCtx.companySettings,
              domainCaps: tenantCtx.domainCaps,
              conversation: conv,
              contact,
              recentMessages,
              AutomationWorkerRef: this.automationWorker,
              tenantId,
              now: nowDate
            });
            if (pdvElig.eligible) {
              matchedDecision = {
                rule: 'pdv_order_completed',
                subRule: null,
                reasonLabel: 'Pedido concluído',
                idleMinutes: pdvElig.idleMinutes
              };
            }
          } else if (prevMsg && classifyMessageSpeaker(prevMsg) === 'client') {
            const det = detectDeterministicTopicCompletion({
              inboundText: prevMsg.text_content || '',
              inboundMessageType: prevMsg.message_type || 'text',
              outboundText: lastTxt,
              isClosed: false,
              recentMessages: convMsgsDesc.slice(1),
              config: cfg
            });
            const hasAiTag = Boolean(lastMsg.raw_payload?.topic_completed_tag);

            if (det.matched || hasAiTag) {
              const subRule = det.matched ? det.subRule : 'farewell_and_thanks';
              const topicElig = evaluateAutoResolveEligibility({
                rule: 'topic_completion',
                subRule,
                config: cfg,
                companySettings: tenantCtx.companySettings,
                domainCaps: tenantCtx.domainCaps,
                conversation: conv,
                contact,
                recentMessages,
                pendingPixLinks: convPendingPixLinks,
                outgoingBotReply: lastTxt,
                AutomationWorkerRef: this.automationWorker,
                tenantId,
                now: nowDate
              });
              if (topicElig.eligible) {
                matchedDecision = {
                  rule: 'topic_completion',
                  subRule,
                  reasonLabel: det.matched ? det.reasonLabel : 'Assunto finalizado',
                  idleMinutes: topicElig.idleMinutes
                };
              }
            }
          }
        }
      }

      if (!matchedDecision) continue;

      eligibleCount += 1;
      const contactName =
        contact?.custom_name || contact?.name || contact?.phone || 'Cliente';

      if (isDryRun) {
        items.push({
          conversationId: conv.id,
          contactId: conv.contact_id || null,
          contactName,
          instanceId: conv.instance_id || null,
          rule: matchedDecision.rule,
          reasonLabel: matchedDecision.reasonLabel,
          idleMinutes: matchedDecision.idleMinutes
        });
      } else {
        const res = await resolveConversationAutomatically({
          supabase: db,
          realtime: rt,
          conversation: conv,
          contact,
          config: cfg,
          rule: matchedDecision.rule,
          subRule: matchedDecision.subRule,
          reasonLabel: matchedDecision.reasonLabel,
          idleMinutes: matchedDecision.idleMinutes,
          abandonedPendingPixLinks: matchedDecision.abandonedPendingPixLinks,
          now: nowDate
        });

        if (res.resolved) {
          resolvedCount += 1;
          items.push({
            conversationId: conv.id,
            contactId: conv.contact_id || null,
            contactName,
            instanceId: conv.instance_id || null,
            rule: matchedDecision.rule,
            reasonLabel: matchedDecision.reasonLabel,
            idleMinutes: matchedDecision.idleMinutes
          });
        }
      }
    }

    return {
      ok: true,
      dryRun: isDryRun,
      scannedCount: list.length,
      eligibleCount,
      resolvedCount,
      items
    };
  }
}

export const ticketAutoResolveManager = new TicketAutoResolveManager();
export default ticketAutoResolveManager;
