/**
 * Active Shift Courier Roster, 4-Tier DataDivas Name Correlation & Operational Routing Guard
 * (`courier-roster-service.js`)
 *
 * Responsibilities:
 * 1. Auto-enroll contacts receiving KDS broadcast `"Pedido \d+ aguardando retirada!"` into
 *    `contacts.customer_profile.courier_profile` and sync the `"🛵 Entregador"` (`bg-orange-500`) label.
 * 2. Deterministic 4-Tier Courier Correlation linking `"🛵 SEU PEDIDO ESTÁ A CAMINHO! Nome: <DataDivas Name>"`
 *    to the courier's `contactId` / `conversationId` / `jid`:
 *    - Tier 1: Learned / explicit alias in `courier_profile.datadivas_aliases[]`
 *    - Tier 2: Normalized token, twin-consonant collapse (`marcella -> marcela`), and diminutive/prefix match (`leo <-> leonardo`)
 *    - Tier 3: Unmatched shift-courier elimination (handles emoji-only pushNames like `"🏴🏴"`)
 *    - Tier 4: Automatic persistence of learned DataDivas alias into `datadivas_aliases[]`
 * 3. Courier Operational Routing Guard: bypasses legacy contact-level `bot_status === 'paused'`
 *    (previously used by operators solely to block hamburger sales menus) while strictly honoring
 *    active human operator conversation takeover (20-min human message window or manual conversation pause during current shift).
 */

import { syncCustomerAutoLabels } from './contact-auto-labels.js';
import { evaluateRecentHumanConversationGuard } from './human-pause.js';
import { getBrPhoneVariations, getCanonicalBrPhone } from '../event-processor/helpers.js';
import { BoundedMap } from '../utils/boundedCache.js';

const SAO_PAULO_TZ = 'America/Sao_Paulo';

export const COURIER_LABEL_SPEC = { name: '🛵 Entregador', color: 'bg-orange-500' };
export const COURIER_ACTIVE_PING_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
export const COURIER_HUMAN_TAKEOVER_WINDOW_MS = 20 * 60 * 1000; // 20 minutes

// In-memory per-tenant cache of known courier contacts: tenantId -> Map<contactId, contactRow>
const tenantCourierRosterCache = new BoundedMap(500);

export function resetCourierRosterCacheForTests() {
  tenantCourierRosterCache.clear();
}

export function getCourierSaoPauloDateKey(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: SAO_PAULO_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d);
}

const COURIER_STOP_TOKENS = new Set([
  'de', 'da', 'do', 'das', 'dos', 'e', 'o', 'a', 'em', 'no', 'na',
  'boy', 'motoboy', 'motoca', 'moto', 'motoqueiro', 'entregador', 'entregadora',
  'entrega', 'entregas', 'delivery', 'express', 'expresso', 'log', 'logistica',
  'burguer', 'burger', 'burguerplus', 'burgerplus', 'plus', 'lanche', 'lanches',
  'hamburgueria', 'pizza', 'pizzaria', 'restaurante', 'loja', 'grill', 'food',
  'fixo', 'turno', 'noite', 'dia', 'reserva'
]);

const DIMINUTIVE_EQUIVALENTS = new Map([
  ['leo', ['leonardo', 'leandro', 'leonel']],
  ['ze', ['jose']],
  ['chico', ['francisco']],
  ['beto', ['roberto', 'alberto', 'gilberto', 'humberto', 'norberto']],
  ['dudu', ['eduardo']],
  ['edu', ['eduardo']],
  ['rafa', ['rafael', 'rafaela']],
  ['gabi', ['gabriel', 'gabriela']],
  ['biel', ['gabriel']],
  ['gui', ['guilherme']],
  ['fe', ['felipe', 'fernando', 'fernanda']],
  ['feh', ['felipe', 'fernando', 'fernanda']],
  ['nando', ['fernando']],
  ['lu', ['lucas', 'luciano', 'luiz', 'luis', 'luana', 'lucia']],
  ['alex', ['alexandre', 'alexander', 'alexsandro']],
  ['xande', ['alexandre']],
  ['dani', ['daniel', 'daniela', 'danilo']],
  ['dan', ['daniel', 'danilo']],
  ['thi', ['thiago', 'tiago']],
  ['ti', ['tiago', 'thiago']],
  ['ju', ['julio', 'julia', 'juliano', 'juliana']],
  ['fabinho', ['fabio']],
  ['marcelinho', ['marcelo']],
  ['juninho', ['junior']],
  ['toninho', ['antonio']],
  ['tony', ['antonio']],
  ['vini', ['vinicius']],
  ['mat', ['mateus', 'matheus']],
  ['rick', ['henrique', 'ricardo']],
  ['cadu', ['carlos']]
]);

export function normalizeCourierNameText(raw = '') {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function collapseTwinConsonants(raw = '') {
  const norm = normalizeCourierNameText(raw);
  if (!norm) return '';
  return norm
    .replace(/([a-z])\1+/g, '$1')
    .replace(/ph/g, 'f')
    .replace(/th/g, 't')
    .replace(/y/g, 'i');
}

export function extractCourierTokens(rawName = '', extraStopWords = []) {
  const norm = normalizeCourierNameText(rawName);
  if (!norm) return [];
  const extraSet = new Set(
    (Array.isArray(extraStopWords) ? extraStopWords : [])
      .map((w) => normalizeCourierNameText(w))
      .filter(Boolean)
  );
  return norm
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !/^\d+$/.test(t) && !COURIER_STOP_TOKENS.has(t) && !extraSet.has(t));
}

export function extractCourierShortName(fullName = '') {
  const clean = String(fullName || '').replace(/\*+/g, '').trim();
  if (!clean) return '';
  const tokens = clean.split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    const norm = normalizeCourierNameText(tok);
    if (norm && norm.length >= 2 && !COURIER_STOP_TOKENS.has(norm) && !/^\d+$/.test(norm)) {
      return tok.replace(/[^\p{L}\p{N}-]/gu, '') || tok;
    }
  }
  return tokens[0] || clean;
}

function areFirstNamesDiminutiveOrPrefixMatch(tokenA = '', tokenB = '') {
  if (!tokenA || !tokenB) return false;
  const colA = collapseTwinConsonants(tokenA);
  const colB = collapseTwinConsonants(tokenB);
  if (!colA || !colB) return false;
  if (colA === colB) return true;

  const checkDim = (shortTok, fullTok) => {
    const mapped = DIMINUTIVE_EQUIVALENTS.get(shortTok);
    if (mapped && mapped.some((m) => collapseTwinConsonants(m) === fullTok)) {
      return true;
    }
    if (shortTok.length >= 3 && fullTok.length >= shortTok.length + 2 && fullTok.startsWith(shortTok)) {
      return true;
    }
    return false;
  };

  return checkDim(colA, colB) || checkDim(colB, colA);
}

/**
 * Checks if a contact is an active shift courier (enrolled with KDS ping within `maxAgeMs`, default 14 days,
 * and not explicitly disabled via `courier_bot_disabled === true`).
 */
export function isActiveShiftCourier(contact, { now = new Date(), maxAgeMs = COURIER_ACTIVE_PING_MAX_AGE_MS } = {}) {
  const cp = contact?.customer_profile?.courier_profile;
  if (!cp || cp.is_courier !== true) return false;
  if (cp.courier_bot_disabled === true) return false;

  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (cp.last_kds_ping_at) {
    const pingMs = new Date(cp.last_kds_ping_at).getTime();
    if (Number.isFinite(pingMs)) {
      return (nowMs - pingMs) <= maxAgeMs;
    }
  }
  if (cp.active_shift_date) {
    const shiftMs = new Date(`${cp.active_shift_date}T23:59:59.000-03:00`).getTime();
    if (Number.isFinite(shiftMs)) {
      return (nowMs - shiftMs) <= maxAgeMs;
    }
  }
  return true;
}

/**
 * Evaluates whether Luna IA should respond in Operational Courier Assistant Mode on an inbound message.
 * Bypasses legacy `contact.bot_status === 'paused'` (set in the past solely to block hamburger menus),
 * WHILE strictly honoring active human operator conversation takeover:
 * - Human operator message sent in the last 20 minutes
 * - In-memory immediate human pause (`isMemHumanPaused`)
 * - Manual conversation pause applied during the current shift AFTER courier enrollment
 */
export function evaluateCourierOperationalRouting({
  contact,
  conversation = null,
  recentMessages = [],
  isMemHumanPaused = false,
  nowMs = Date.now()
} = {}) {
  if (!isActiveShiftCourier(contact, { now: new Date(nowMs) })) {
    return { isCourierMode: false, allowed: false, reason: 'not_active_courier' };
  }

  if (isMemHumanPaused) {
    return { isCourierMode: true, allowed: false, reason: 'recent_human_memory_pause' };
  }

  const humanGuard = evaluateRecentHumanConversationGuard(recentMessages, {
    nowMs,
    windowMs: COURIER_HUMAN_TAKEOVER_WINDOW_MS
  });
  if (humanGuard.blocked) {
    return {
      isCourierMode: true,
      allowed: false,
      reason: 'recent_human_operator_20m',
      lastHumanAt: humanGuard.lastHumanAt
    };
  }

  const cp = contact?.customer_profile?.courier_profile || {};
  const todayKey = getCourierSaoPauloDateKey(nowMs);
  const shiftAnchorIso = cp.shift_started_at || cp.courier_enrolled_at || cp.last_kds_ping_at || null;
  const shiftAnchorMs = shiftAnchorIso ? new Date(shiftAnchorIso).getTime() : 0;

  // Check explicit temporary operator pause (`bot_paused_until`) set after courier enrollment
  if (contact?.bot_paused_until) {
    const expiryMs = new Date(contact.bot_paused_until).getTime();
    if (Number.isFinite(expiryMs) && expiryMs > nowMs) {
      const approxSetAtMs = expiryMs - 30 * 60 * 1000;
      if (!shiftAnchorMs || approxSetAtMs >= shiftAnchorMs - 5000) {
        return { isCourierMode: true, allowed: false, reason: 'temporary_operator_pause_during_shift' };
      }
    }
  }

  // Check explicit system pause marker in recent messages during current shift
  if (Array.isArray(recentMessages) && recentMessages.length > 0) {
    const sortedDesc = [...recentMessages].sort(
      (a, b) => new Date(b?.timestamp || b?.created_at || 0).getTime() - new Date(a?.timestamp || a?.created_at || 0).getTime()
    );
    for (const m of sortedDesc) {
      if (!m) continue;
      const tsMs = new Date(m.timestamp || m.created_at || 0).getTime();
      const txt = String(m.text_content || '');
      if (m.sender_type === 'system' && (txt.includes('IA Luna Retomada') || m.raw_payload?.ai_resumed === true)) {
        break;
      }
      if (
        m.sender_type === 'system' &&
        (/IA\s+Luna\s+Pausada|Atendimento\s+autom[áa]tico\s+pausado/i.test(txt) || m.raw_payload?.ai_paused === true)
      ) {
        if (Number.isFinite(tsMs) && getCourierSaoPauloDateKey(tsMs) === todayKey && (!shiftAnchorMs || tsMs >= shiftAnchorMs)) {
          return { isCourierMode: true, allowed: false, reason: 'manual_system_pause_during_shift' };
        }
        break;
      }
    }
  }

  if (conversation) {
    const nowIso = new Date(nowMs).toISOString();
    const isSnoozed =
      conversation.status === 'snoozed' ||
      Boolean(conversation.snoozed_until && String(conversation.snoozed_until) > nowIso);
    if (isSnoozed) {
      return { isCourierMode: true, allowed: false, reason: 'conversation_snoozed' };
    }

    if (conversation.ai_paused === true && conversation.ai_paused_manually === true) {
      const isLegacyContactBotPaused = String(contact?.bot_status || '').trim().toLowerCase() === 'paused';

      // (a) Explicit manual_paused_at timestamp set during the current shift after enrollment
      if (conversation.manual_paused_at) {
        const manualPauseMs = new Date(conversation.manual_paused_at).getTime();
        if (
          Number.isFinite(manualPauseMs) &&
          getCourierSaoPauloDateKey(manualPauseMs) === todayKey &&
          (!shiftAnchorMs || manualPauseMs > shiftAnchorMs + 1000)
        ) {
          return { isCourierMode: true, allowed: false, reason: 'manual_conversation_pause_during_shift' };
        }
      } else if (!isLegacyContactBotPaused) {
        // (e) Contact does NOT have legacy `bot_status === 'paused'`, so `ai_paused_manually` came from
        // direct conversation pause (guarding against `updated_at` bumps caused by KDS pings)
        const updMs = conversation.updated_at ? new Date(conversation.updated_at).getTime() : NaN;
        const lastKdsMs = cp.last_kds_ping_at ? new Date(cp.last_kds_ping_at).getTime() : NaN;
        const bumpedByLastKdsPing =
          Number.isFinite(updMs) && Number.isFinite(lastKdsMs) && Math.abs(updMs - lastKdsMs) <= 5000;

        if (!Number.isFinite(updMs)) {
          return { isCourierMode: true, allowed: false, reason: 'manual_conversation_pause_explicit' };
        }
        if (
          !bumpedByLastKdsPing &&
          getCourierSaoPauloDateKey(updMs) === todayKey &&
          (!shiftAnchorMs || updMs > shiftAnchorMs + 1000)
        ) {
          return { isCourierMode: true, allowed: false, reason: 'manual_conversation_pause_during_shift' };
        }
      }
      // Note: When `contact.bot_status === 'paused'` (like `Leo Boy Burguer`), `conversations.updated_at`
      // is bumped on every KDS `"Pedido X aguardando retirada!"` broadcast while preserving `ai_paused: true`.
      // Never treat `conversation.updated_at` as a manual pause timestamp in that state; real UI pauses
      // during the shift are caught via `manual_paused_at`, `"IA Luna Pausada"` system messages, `bot_paused_until`, or 20m human takeover.
    }
  }

  return { isCourierMode: true, allowed: true, reason: 'courier_operational_mode_active' };
}

function gatherCandidateNameStrings(courier = {}) {
  const candidates = [
    courier.custom_name,
    courier.name,
    courier.fantasy_name,
    courier.push_name,
    courier.metadata?.push_name
  ]
    .map((v) => String(v || '').trim())
    .filter(Boolean);
  return [...new Set(candidates)];
}

/**
 * Pure deterministic 4-Tier Courier Matcher against a tenant's Courier Roster.
 * Returns `{ courier, tier: 1|2|3, learnAlias: boolean, matchedBy: string }` or `null`.
 */
export function matchCourierFromRoster(
  datadivasCourierName,
  courierContacts = [],
  { todayDateKey = '', extraStopWords = [] } = {}
) {
  const rawTarget = String(datadivasCourierName || '').replace(/\*+/g, '').trim();
  if (!rawTarget) return null;

  const targetNorm = normalizeCourierNameText(rawTarget);
  const targetCollapsed = collapseTwinConsonants(rawTarget);
  if (!targetNorm) return null;

  const roster = (Array.isArray(courierContacts) ? courierContacts : []).filter(
    (c) => c && (c.customer_profile?.courier_profile?.is_courier === true || c.is_courier === true)
  );
  if (roster.length === 0) return null;

  // --- TIER 1: Exact Learned / Explicit Alias Match (`datadivas_aliases`) ---
  const tier1Matches = [];
  for (const courier of roster) {
    const aliases = courier?.customer_profile?.courier_profile?.datadivas_aliases;
    if (!Array.isArray(aliases) || aliases.length === 0) continue;
    const hit = aliases.some((al) => {
      const alNorm = normalizeCourierNameText(al);
      return alNorm === targetNorm || (alNorm && collapseTwinConsonants(al) === targetCollapsed);
    });
    if (hit) tier1Matches.push(courier);
  }
  if (tier1Matches.length === 1) {
    return { courier: tier1Matches[0], tier: 1, learnAlias: false, matchedBy: 'datadivas_alias' };
  }
  if (tier1Matches.length > 1 && todayDateKey) {
    const onShift = tier1Matches.filter(
      (c) => c?.customer_profile?.courier_profile?.active_shift_date === todayDateKey
    );
    if (onShift.length === 1) {
      return { courier: onShift[0], tier: 1, learnAlias: false, matchedBy: 'datadivas_alias_active_shift' };
    }
  }

  // --- TIER 2: Normalized Token, Twin-Consonant Collapse & Diminutive/Prefix Match ---
  const ddTokens = extractCourierTokens(rawTarget, extraStopWords);
  const ddFirst = ddTokens[0] || '';
  const ddFirstCollapsed = collapseTwinConsonants(ddFirst);
  const ddRestCollapsed = new Set(ddTokens.slice(1).map((t) => collapseTwinConsonants(t)).filter(Boolean));

  if (ddFirstCollapsed) {
    const scored = [];
    for (const courier of roster) {
      const nameStrings = gatherCandidateNameStrings(courier);
      let bestScore = 0;
      let bestReason = '';

      for (const ns of nameStrings) {
        const cTokens = extractCourierTokens(ns, extraStopWords);
        if (cTokens.length === 0) continue;
        const cFirst = cTokens[0];
        const cFirstCollapsed = collapseTwinConsonants(cFirst);
        const cAllCollapsed = cTokens.map((t) => collapseTwinConsonants(t));

        // Exact collapsed first-name match (e.g. Marcela <-> Marcella, Jessica <-> Jessica, Miguel <-> Miguel)
        if (cFirstCollapsed === ddFirstCollapsed) {
          let score = 100;
          const surnameHits = cAllCollapsed.slice(1).filter((t) => ddRestCollapsed.has(t)).length;
          score += surnameHits * 25;
          if (score > bestScore) {
            bestScore = score;
            bestReason = surnameHits > 0 ? 'first_and_surname_match' : 'primary_first_name_collapsed_match';
          }
          continue;
        }

        // Diminutive / Prefix match on primary first name (e.g. Leo <-> Leonardo, Alex <-> Alexander)
        if (areFirstNamesDiminutiveOrPrefixMatch(cFirst, ddFirst)) {
          let score = 80;
          const surnameHits = cAllCollapsed.slice(1).filter((t) => ddRestCollapsed.has(t)).length;
          score += surnameHits * 25;
          if (score > bestScore) {
            bestScore = score;
            bestReason = 'diminutive_or_prefix_first_name_match';
          }
          continue;
        }

        // Secondary token match (e.g. store saved courier by surname or middle name)
        if (cTokens.some((tok) => collapseTwinConsonants(tok) === ddFirstCollapsed)) {
          if (70 > bestScore) {
            bestScore = 70;
            bestReason = 'secondary_token_exact_match';
          }
        }
      }

      if (bestScore > 0) {
        const isTodayShift = Boolean(
          todayDateKey && courier?.customer_profile?.courier_profile?.active_shift_date === todayDateKey
        );
        scored.push({ courier, score: bestScore, isTodayShift, reason: bestReason });
      }
    }

    if (scored.length === 1) {
      return {
        courier: scored[0].courier,
        tier: 2,
        learnAlias: true,
        matchedBy: scored[0].reason
      };
    }

    if (scored.length > 1) {
      scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (a.isTodayShift !== b.isTodayShift) return a.isTodayShift ? -1 : 1;
        return 0;
      });
      const top = scored[0];
      const runnerUp = scored[1];
      if (top.score > runnerUp.score || (top.isTodayShift && !runnerUp.isTodayShift)) {
        return {
          courier: top.courier,
          tier: 2,
          learnAlias: true,
          matchedBy: top.reason
        };
      }
    }
  }

  // --- TIER 3: Unmatched Shift-Courier Elimination (e.g. Emoji-only pushName "🏴🏴") ---
  const shiftCouriers = todayDateKey
    ? roster.filter((c) => {
        const cp = c?.customer_profile?.courier_profile || {};
        return (
          cp.active_shift_date === todayDateKey ||
          (cp.last_kds_ping_at && getCourierSaoPauloDateKey(cp.last_kds_ping_at) === todayDateKey)
        );
      })
    : roster;

  if (shiftCouriers.length >= 1) {
    const unmatchedOpaque = [];
    let eliminatedCount = 0;

    for (const courier of shiftCouriers) {
      const aliases = courier?.customer_profile?.courier_profile?.datadivas_aliases || [];
      const hasNonMatchingAlias = Array.isArray(aliases) && aliases.length > 0;
      const allTokens = gatherCandidateNameStrings(courier).flatMap((ns) => extractCourierTokens(ns, extraStopWords));

      if (hasNonMatchingAlias || allTokens.length > 0) {
        // Courier already has a known DataDivas identity or distinct Latin name that did not match target
        eliminatedCount++;
      } else {
        // Opaque / emoji-only / phone-only shift courier with no learned alias yet
        unmatchedOpaque.push(courier);
      }
    }

    if (unmatchedOpaque.length === 1 && (shiftCouriers.length === 1 || eliminatedCount === shiftCouriers.length - 1)) {
      return {
        courier: unmatchedOpaque[0],
        tier: 3,
        learnAlias: true,
        matchedBy: 'shift_courier_elimination'
      };
    }
  }

  return null;
}

function cacheCourierInMemory(tenantId, contact) {
  if (!tenantId || !contact?.id) return;
  let tMap = tenantCourierRosterCache.get(tenantId);
  if (!tMap) {
    tMap = new Map();
    tenantCourierRosterCache.set(tenantId, tMap);
  }
  tMap.set(contact.id, contact);
}

export async function getTenantCourierRoster({ supabase, tenantId } = {}) {
  if (!tenantId) return [];
  const tMap = tenantCourierRosterCache.get(tenantId);
  const byId = new Map();
  if (tMap) {
    for (const [id, c] of tMap.entries()) {
      byId.set(id, c);
    }
  }

  if (supabase && typeof supabase.from === 'function') {
    try {
      let query = supabase
        .from('contacts')
        .select('id, tenant_id, instance_id, name, custom_name, fantasy_name, phone, whatsapp_jid, bot_status, bot_paused_until, tags, customer_profile, metadata')
        .eq('tenant_id', tenantId);
      if (typeof query.not === 'function') {
        query = query.not('customer_profile', 'is', null);
      }
      const { data } = await query.limit(500);
      if (Array.isArray(data)) {
        for (const row of data) {
          if (row?.id && row?.customer_profile?.courier_profile?.is_courier === true) {
            byId.set(row.id, row);
            cacheCourierInMemory(tenantId, row);
          }
        }
      }
    } catch (err) {
      console.warn('[CourierRoster] Aviso ao consultar entregadores do tenant:', err?.message || err);
    }
  }

  return [...byId.values()];
}

/**
 * Auto-enrolls or updates a courier contact upon receiving `"Pedido \d+ aguardando retirada!"`.
 */
export async function enrollOrUpdateCourierFromKdsPing({
  supabase,
  realtime = null,
  tenantId,
  instanceId = null,
  conversationId = null,
  contactId = null,
  phone = null,
  jid = null,
  kdsSeq = null,
  timestamp = new Date()
} = {}) {
  if (!tenantId) return { enrolled: false };

  const tsDate = timestamp instanceof Date ? timestamp : new Date(timestamp);
  const isoTs = Number.isNaN(tsDate.getTime()) ? new Date().toISOString() : tsDate.toISOString();
  const todayKey = getCourierSaoPauloDateKey(tsDate);

  let contact = null;
  if (supabase && typeof supabase.from === 'function') {
    try {
      if (contactId) {
        const { data } = await supabase
          .from('contacts')
          .select('id, tenant_id, instance_id, name, custom_name, phone, whatsapp_jid, bot_status, tags, customer_profile')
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
            .select('id, tenant_id, instance_id, name, custom_name, phone, whatsapp_jid, bot_status, tags, customer_profile')
            .eq('tenant_id', tenantId)
            .in('phone', phoneVars)
            .limit(1);
          contact = Array.isArray(data) ? data[0] : null;
        }
      }
    } catch (err) {
      console.warn('[CourierRoster] Aviso ao localizar contato do entregador:', err?.message || err);
    }
  }

  const resolvedContactId = contact?.id || contactId;
  if (!resolvedContactId) return { enrolled: false };

  const existingProfile =
    contact?.customer_profile && typeof contact.customer_profile === 'object'
      ? { ...contact.customer_profile }
      : {};
  const prevCourier =
    existingProfile.courier_profile && typeof existingProfile.courier_profile === 'object'
      ? existingProfile.courier_profile
      : {};

  const isNewShift = prevCourier.active_shift_date !== todayKey;
  const isFirstEnrollment = prevCourier.is_courier !== true;

  const nextCourierProfile = {
    ...prevCourier,
    is_courier: true,
    active_shift_date: todayKey,
    last_kds_ping_at: isoTs,
    last_kds_seq: kdsSeq != null ? String(kdsSeq) : (prevCourier.last_kds_seq || null),
    datadivas_aliases: Array.isArray(prevCourier.datadivas_aliases) ? [...prevCourier.datadivas_aliases] : [],
    active_deliveries_count: isNewShift ? 0 : Number(prevCourier.active_deliveries_count || 0),
    courier_enrolled_at: prevCourier.courier_enrolled_at || isoTs,
    shift_started_at: (isFirstEnrollment || isNewShift) ? isoTs : (prevCourier.shift_started_at || isoTs)
  };

  const nextCustomerProfile = {
    ...existingProfile,
    courier_profile: nextCourierProfile
  };

  if (supabase && typeof supabase.from === 'function') {
    try {
      await supabase
        .from('contacts')
        .update({ customer_profile: nextCustomerProfile })
        .eq('id', resolvedContactId);
    } catch (err) {
      console.warn('[CourierRoster] Aviso ao persistir courier_profile:', err?.message || err);
    }

    // Ensure "🛵 Entregador" (`bg-orange-500`) label and purge fake customer sales labels
    await syncCustomerAutoLabels({
      supabase,
      tenantId,
      contactId: resolvedContactId,
      customerProfile: nextCustomerProfile,
      existingTags: Array.isArray(contact?.tags) ? contact.tags : undefined
    }).catch(() => {});
  }

  const updatedContact = {
    ...(contact || {}),
    id: resolvedContactId,
    tenant_id: tenantId,
    instance_id: contact?.instance_id || instanceId || null,
    phone: contact?.phone || (phone ? getCanonicalBrPhone(phone) || phone : null),
    whatsapp_jid: contact?.whatsapp_jid || jid || null,
    customer_profile: nextCustomerProfile
  };
  cacheCourierInMemory(tenantId, updatedContact);

  if (realtime && typeof realtime.publishInboxEvent === 'function') {
    realtime.publishInboxEvent(tenantId, 'contact.updated', {
      id: resolvedContactId,
      contact_id: resolvedContactId,
      conversation_id: conversationId || null,
      customer_profile: nextCustomerProfile
    }).catch(() => {});
  }

  return {
    enrolled: true,
    contactId: resolvedContactId,
    courierProfile: nextCourierProfile,
    customerProfile: nextCustomerProfile
  };
}

/**
 * Tier 1-4 live resolver when `"🛵 SEU PEDIDO ESTÁ A CAMINHO! Nome: <courierName>"` is dispatched.
 * Persists learned alias on Tier 2/3 match into `courier_profile.datadivas_aliases`.
 */
export async function correlateCourierForDispatch({
  supabase,
  realtime = null,
  tenantId,
  courierName,
  timestamp = new Date(),
  extraStopWords = []
} = {}) {
  const cleanName = String(courierName || '').replace(/\*+/g, '').trim();
  if (!tenantId || !cleanName) return null;

  const roster = await getTenantCourierRoster({ supabase, tenantId });
  if (roster.length === 0) return null;

  const todayDateKey = getCourierSaoPauloDateKey(timestamp);
  const match = matchCourierFromRoster(cleanName, roster, { todayDateKey, extraStopWords });
  if (!match?.courier) return null;

  const courier = match.courier;
  const existingProfile =
    courier.customer_profile && typeof courier.customer_profile === 'object'
      ? { ...courier.customer_profile }
      : {};
  const existingCp =
    existingProfile.courier_profile && typeof existingProfile.courier_profile === 'object'
      ? { ...existingProfile.courier_profile }
      : { is_courier: true };

  const aliases = Array.isArray(existingCp.datadivas_aliases) ? [...existingCp.datadivas_aliases] : [];
  const normClean = normalizeCourierNameText(cleanName);
  const alreadyHasAlias = aliases.some((a) => normalizeCourierNameText(a) === normClean);

  if (match.learnAlias && !alreadyHasAlias) {
    aliases.push(cleanName);
  }

  const nextCp = {
    ...existingCp,
    is_courier: true,
    datadivas_aliases: aliases
  };
  const nextProfile = {
    ...existingProfile,
    courier_profile: nextCp
  };

  if (match.learnAlias && !alreadyHasAlias && supabase && typeof supabase.from === 'function') {
    try {
      await supabase
        .from('contacts')
        .update({ customer_profile: nextProfile })
        .eq('id', courier.id);
    } catch (err) {
      console.warn('[CourierRoster] Aviso ao salvar alias aprendido do entregador:', err?.message || err);
    }
  }

  const updatedCourier = { ...courier, customer_profile: nextProfile };
  cacheCourierInMemory(tenantId, updatedCourier);

  if (match.learnAlias && !alreadyHasAlias && realtime && typeof realtime.publishInboxEvent === 'function') {
    realtime.publishInboxEvent(tenantId, 'contact.updated', {
      id: courier.id,
      contact_id: courier.id,
      customer_profile: nextProfile
    }).catch(() => {});
  }

  return {
    id: courier.id,
    contact: updatedCourier,
    phone: courier.phone || null,
    jid: courier.whatsapp_jid || (courier.phone ? `${courier.phone}@s.whatsapp.net` : null),
    displayName: courier.custom_name || courier.name || cleanName,
    shortName: extractCourierShortName(courier.custom_name || courier.name || cleanName) || extractCourierShortName(cleanName),
    tier: match.tier,
    matchedBy: match.matchedBy,
    learnedAlias: Boolean(match.learnAlias && !alreadyHasAlias)
  };
}

/**
 * Updates `courier_profile.active_deliveries_count` on a courier contact and broadcasts `contact.updated`.
 */
export async function updateCourierActiveDeliveriesCount({
  supabase,
  realtime = null,
  tenantId,
  courierContactId,
  count = null,
  delta = null
} = {}) {
  if (!tenantId || !courierContactId) return null;

  let courier = tenantCourierRosterCache.get(tenantId)?.get(courierContactId) || null;
  if (!courier && supabase && typeof supabase.from === 'function') {
    try {
      const { data } = await supabase
        .from('contacts')
        .select('id, tenant_id, name, custom_name, phone, whatsapp_jid, customer_profile')
        .eq('id', courierContactId)
        .maybeSingle();
      courier = data || null;
    } catch (_) {}
  }
  if (!courier) return null;

  const existingProfile =
    courier.customer_profile && typeof courier.customer_profile === 'object'
      ? { ...courier.customer_profile }
      : {};
  const existingCp =
    existingProfile.courier_profile && typeof existingProfile.courier_profile === 'object'
      ? { ...existingProfile.courier_profile }
      : { is_courier: true };

  const prevCount = Math.max(0, Number(existingCp.active_deliveries_count || 0) || 0);
  const nextCount =
    typeof count === 'number'
      ? Math.max(0, Math.floor(count))
      : Math.max(0, prevCount + Number(delta || 0));

  const nextProfile = {
    ...existingProfile,
    courier_profile: {
      ...existingCp,
      active_deliveries_count: nextCount
    }
  };

  if (supabase && typeof supabase.from === 'function') {
    try {
      await supabase
        .from('contacts')
        .update({ customer_profile: nextProfile })
        .eq('id', courierContactId);
    } catch (_) {}
  }

  const updatedCourier = { ...courier, customer_profile: nextProfile };
  cacheCourierInMemory(tenantId, updatedCourier);

  if (realtime && typeof realtime.publishInboxEvent === 'function') {
    realtime.publishInboxEvent(tenantId, 'contact.updated', {
      id: courierContactId,
      contact_id: courierContactId,
      customer_profile: nextProfile
    }).catch(() => {});
  }

  return nextCount;
}
