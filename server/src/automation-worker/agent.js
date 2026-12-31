import { GoogleGenerativeAI } from '@google/generative-ai';
import { supabase, NODE_ID, retryWithBackoff, isTransientSupabaseError } from '../supabase.js';
import { pipeline } from '../embeddings/pipeline.js';
import { AsyncLocalStorage } from 'async_hooks';
import { getBrPhoneVariations, getCanonicalBrPhone } from '../event-processor/helpers.js';
import { gastrofoodCache } from './gastrofood-cache.js';
import { normalizeUrlsInText, maskPixEmvSpans } from '../flow-runtime/url-helper.js';
import { decryptGeminiKey } from '../utils/geminiVault.js';
import { BoundedMap, BoundedSet } from '../utils/boundedCache.js';
import {
  semanticChunkDocument,
  computeNormalizedHash,
  hybridRetrieveKnowledge,
  isValidUuid
} from '../api-gateway/knowledge-curator.js';
import {
  getInboxBehaviorProfile,
  formatInboxBehaviorPromptSection
} from './inbox-behavior-cache.js';
import {
  fetchSameDayOrderContextForConversation,
  preserveLeadingStoreContextInHistory,
  selectActiveSessionMessages
} from './same-day-order-context.js';
import {
  DEFAULT_HUMAN_CONVERSATION_WINDOW_MS,
  fetchRecentHumanConversationGuard,
  shouldAutoExpireTemporaryPause,
  resolveExpiredTemporaryPauseTargetStatus
} from './human-pause.js';
import {
  normalizeSearchText,
  parseGastrofoodStepsResponse,
  shouldKeepCatalogGroup,
  shouldKeepCatalogProduct,
  filterGastrofoodCatalog,
  computeProductMinDisplayPrice,
  searchCatalogAndSubitems,
  formatStepsForAITool,
  collectStepProductUuidsForDisponibility,
  applyLiveDisponibilityToProductSteps,
  applyLiveDisponibilityToPassosMap,
  isCustomerAvailabilityChallenge,
  extractOperatorProhibitedItemsFromContinuity,
  isItemProhibitedByOperator,
  buildLiveCatalogUnavailablePromptBlock,
  matchPausedCatalogItemsByQuery,
  findActiveStepOptionMatchesByQuery,
  collectActiveAccompanimentSampleNames,
  inspectResponseForPausedCatalogLeak,
  buildDeterministicPausedItemRewrite,
  buildOfficialGastrofoodFinalizePayload,
  sanitizeOfficialGastrofoodFinalizePayload,
  compactGastrofoodPayloadForVarcharRetry,
  resolveAndNormalizeGastrofoodOrder,
  toSafeGastrofoodNumber,
  buildGastrofoodPriceText,
  formatGastrofoodRagPriceLine,
  extractGastrofoodProductUuidFromUrlOrText,
  extractAllGastrofoodProductUuidsFromText
} from './gastrofood-menu-helper.js';
import {
  fetchGastrofoodActivePromotions,
  applyGastrofoodPromotionOverlayToCache,
  seedGastrofoodBasePrices,
  detectGastrofoodPriceContestation,
  verifyGastrofoodLivePrice,
  buildGastrofoodLivePromoVerificationNote,
  persistGastrofoodPromotionSnapshot,
  resolveGastrofoodStoreId,
  arePromoColumnsAvailable,
  markPromoColumnsUnavailable,
  isMissingColumnError
} from './gastrofood-promotions.js';
import {
  buildOrderReviewPrinterMessage,
  buildOrderFailurePrinterMessage,
  extractGastrofoodOrderMeta,
  normalizeThermalPrinterText,
  dispatchAvisoImpressao
} from './aviso-impressao-helper.js';
import * as crmInternalNoteHelper from './crm-internal-note-helper.js';
const recordAiCrmInternalNote =
  crmInternalNoteHelper.createInternalCrmNote ||
  crmInternalNoteHelper.recordAiCrmInternalNote;
import {
  normalizeGastrofoodPhone,
  checkGastrofoodStoreOpen,
  calculateGastrofoodDeliveryQuote,
  findVerifiedDeliveryQuote,
  fetchGastrofoodCustomerWithAddresses,
  recordVerifiedGastrofoodCustomer,
  getVerifiedGastrofoodCustomer,
  recordSubmittedGastrofoodOrder,
  clearGastrofoodCartProcessing,
  recordPendingGastrofoodPixOrder,
  getPendingGastrofoodPixOrder,
  clearPendingGastrofoodPixOrder,
  checkRecentGastrofoodOrderAfterTimeout,
  resolveGastrofoodOrderNumberFromUuid,
  hasRecentSubmittedOrInFlightGastrofoodOrder,
  invalidateGastrofoodDisponibilityCache,
  filterAvailableGastrofoodProductIds,
  filterAvailableGastrofoodGroupIds,
  evaluateStoreWideLiveCatalogAvailability,
  cleanGastrofoodUuid,
  enforceGastrofoodPreOrderFirewall,
  withGastrofoodOrderLock
} from './gastrofood-order-firewall.js';
import {
  resolveTenantShiftClosingStatus,
  buildClosingSoonPromptDirective,
  closingSoonNudgeManager
} from './store-closing-guard.js';
import {
  evaluateAiPeriodNotice,
  hasPeriodNoticeAlreadyBeenAnnouncedInSession,
  buildAiPeriodNoticeSovereignPrompt,
  autoExpireCompanyPeriodNoticeInDb,
  isClosedCheckoutOrSiteErrorDuringPeriodNotice
} from './ai-period-notice.js';
import {
  ticketAutoResolveManager,
  resolveEffectiveTicketAutoResolveConfig,
  stripAiTopicCompletedTag,
  detectDeterministicTopicCompletion
} from './ticket-auto-resolve-manager.js';
import {
  buildGastrofoodPixPayload,
  classifyGastrofoodPixError,
  sanitizePixEmvPayload,
  parsePixEmvMetadata,
  GLOBAL_ZERO_CPF_GUARDRAIL
} from './pix-payment-helper.js';
import * as pixLinkService from '../pix/pix-link-service.js';
const {
  createPixPaymentLink,
  markPixPaymentLinksPaid
} = pixLinkService;

let _gastrofoodPaymentSwitchModulePromise = null;
async function loadGastrofoodPaymentSwitchModule() {
  if (!_gastrofoodPaymentSwitchModulePromise) {
    _gastrofoodPaymentSwitchModulePromise = import('./gastrofood-payment-switch.js').catch((err) => {
      _gastrofoodPaymentSwitchModulePromise = null;
      throw err;
    });
  }
  return _gastrofoodPaymentSwitchModulePromise;
}

const ORIGINAL_NATIVE_FETCH = globalThis.fetch;
const productStepUnpauseJitCooldown = new BoundedMap(1000);

let _conversationContinuityModule = null;
let _conversationContinuityPromise = import('./conversation-continuity-engine.js')
  .then((mod) => {
    _conversationContinuityModule = mod;
    return mod;
  })
  .catch(() => {
    _conversationContinuityPromise = null;
    return null;
  });

async function loadConversationContinuityModule() {
  if (_conversationContinuityModule) return _conversationContinuityModule;
  if (!_conversationContinuityPromise) {
    _conversationContinuityPromise = import('./conversation-continuity-engine.js')
      .then((mod) => {
        _conversationContinuityModule = mod;
        return mod;
      })
      .catch(() => {
        _conversationContinuityPromise = null;
        return null;
      });
  }
  return _conversationContinuityPromise;
}

async function fetchConversationContinuitySafe({
  supabaseClient = null,
  tenantId = null,
  conversationId = null,
  contactId = null,
  contactRow = null,
  now = new Date()
} = {}) {
  if (!tenantId || !conversationId) return null;
  try {
    if (typeof AutomationWorker._testContinuityOverrides?.fetchAndBuildConversationContinuityContext === 'function') {
      return await AutomationWorker._testContinuityOverrides.fetchAndBuildConversationContinuityContext({
        supabaseClient: supabaseClient || supabase,
        tenantId,
        conversationId,
        contactId,
        contactRow,
        now
      });
    }
    const mod = await loadConversationContinuityModule();
    if (typeof mod?.fetchAndBuildConversationContinuityContext === 'function') {
      return await mod.fetchAndBuildConversationContinuityContext({
        supabaseClient: supabaseClient || supabase,
        tenantId,
        conversationId,
        contactId,
        contactRow,
        now
      });
    }
  } catch (err) {
    console.warn('[AutomationWorker - ContinuityEngine] Aviso não-bloqueante ao carregar continuidade D-1+D0:', err?.message || err);
  }
  return null;
}

function classifyPostContinuityInboundIntentSafe(inboundText = '', continuityContext = null) {
  try {
    if (typeof AutomationWorker._testContinuityOverrides?.classifyPostContinuityInboundIntent === 'function') {
      return AutomationWorker._testContinuityOverrides.classifyPostContinuityInboundIntent(inboundText, continuityContext);
    }
    if (typeof _conversationContinuityModule?.classifyPostContinuityInboundIntent === 'function') {
      return _conversationContinuityModule.classifyPostContinuityInboundIntent(inboundText, continuityContext);
    }
  } catch (_) {}
  const txt = String(inboundText || '').trim();
  const isComplaint = /\b(decepcionant|chatead|esperando|fome|falta\s+de\s+respeito|reclama|gerente|respons[aá]vel|absurdo|horr[ií]vel|n[aã]o\s+chegou|esqueceram)\b/i.test(txt);
  const isFreshOrder = /\b(quero\s+pedir|gostaria\s+de\s+pedir|card[aá]pio|menu|manda\s+um|vou\s+querer|quanto\s+custa)\b/i.test(txt);
  const isCourtesy = !isComplaint && !isFreshOrder && txt.length <= 90 && /\b(ok|imagina|obrigad|tudo\s+bem|bom\s+dia|boa\s+tarde|boa\s+noite|sem\s+problemas|tranquilo|entendi)\b/i.test(txt);
  return {
    kind: isComplaint
      ? 'lingering_complaint_or_frustration'
      : isFreshOrder
      ? 'fresh_order_or_menu_query'
      : isCourtesy
      ? 'courtesy_acknowledgment'
      : 'general_followup',
    isShortCourtesy: isCourtesy,
    isComplaintFollowup: isComplaint
  };
}

let _orderConfirmationFollowUpModule = null;
let _orderConfirmationFollowUpPromise = import('./order-confirmation-followup-manager.js')
  .then((mod) => {
    _orderConfirmationFollowUpModule = mod;
    return mod;
  })
  .catch(() => {
    _orderConfirmationFollowUpPromise = null;
    return null;
  });

async function loadOrderConfirmationFollowUpModule() {
  if (_orderConfirmationFollowUpModule) return _orderConfirmationFollowUpModule;
  if (!_orderConfirmationFollowUpPromise) {
    _orderConfirmationFollowUpPromise = import('./order-confirmation-followup-manager.js')
      .then((mod) => {
        _orderConfirmationFollowUpModule = mod;
        return mod;
      })
      .catch(() => {
        _orderConfirmationFollowUpPromise = null;
        return null;
      });
  }
  return _orderConfirmationFollowUpPromise;
}

function clearOrderConfirmationCandidateSyncSafe({ tenantId = null, conversationId = null, reason = '' } = {}) {
  if (!conversationId) return;
  try {
    const overrideMgr = AutomationWorker._testOrderConfirmationOverrides?.orderConfirmationFollowUpManager;
    if (overrideMgr && typeof overrideMgr.clearCandidate === 'function') {
      overrideMgr.clearCandidate({ tenantId, conversationId, reason });
      return;
    }
    if (_orderConfirmationFollowUpModule?.orderConfirmationFollowUpManager?.clearCandidate) {
      _orderConfirmationFollowUpModule.orderConfirmationFollowUpManager.clearCandidate({
        tenantId,
        conversationId,
        reason
      });
      return;
    }
    loadOrderConfirmationFollowUpModule()
      .then((mod) => {
        mod?.orderConfirmationFollowUpManager?.clearCandidate?.({ tenantId, conversationId, reason });
      })
      .catch(() => {});
  } catch (_) {}
}

async function clearOrderConfirmationCandidateAsyncSafe({ tenantId = null, conversationId = null, reason = '' } = {}) {
  if (!conversationId) return;
  try {
    const overrideMgr = AutomationWorker._testOrderConfirmationOverrides?.orderConfirmationFollowUpManager;
    if (overrideMgr && typeof overrideMgr.clearCandidate === 'function') {
      overrideMgr.clearCandidate({ tenantId, conversationId, reason });
      return;
    }
    const mod = await loadOrderConfirmationFollowUpModule();
    mod?.orderConfirmationFollowUpManager?.clearCandidate?.({ tenantId, conversationId, reason });
  } catch (_) {}
}

const ITEM_SUBSTITUTION_PROMPT_IN_CHAT_RE =
  /(?:acabou(?:\s+de)?|esgotou|indispon[ií]vel|pausad[oa]s?|em\s+falta)[\s\S]{0,180}(?:substituir|trocar|outra\s+op[cç][aã]o|qual\s+(?:op[cç][aã]o|acompanhamento|item)|no\s+lugar)|\bpor\s+qual\s+(?:op[cç][aã]o|item|acompanhamento)\s+(?:voc[eê]\s+)?(?:prefere|deseja|quer|gostaria\s+de)\s+(?:substituir|trocar)/i;

const STATUS_OR_DELAY_INQUIRY_RE =
  /\b(vai\s+demorar|demora|demorando|cad[eê]|meu\s+pedido|j[aá]\s+saiu|pronto|previs[aã]o|esqueceram|mais\s+de\s+uma\s+hora|atraso|atrasado|andamento|status)\b/i;
const BARE_QUESTION_MARKS_RE = /^\s*\?+\s*$/;
const UNPAID_PIX_KITCHEN_HALLUCINATION_RE =
  /sendo\s+preparado|na\s+cozinha|finalizando\s+o\s+preparo|a\s+todo\s+vapor|agilizando\s+tudo|saindo\s+para\s+entrega/i;

function detectExplicitOfflinePaymentChoiceFromText(rawText = '') {
  const norm = normalizeSearchText(String(rawText || ''));
  if (!norm) return { type: 'none', method: null, friendlyLabel: '', changeForAmount: null };

  const hasCredit = /\bcredito\b/.test(norm);
  const hasDebit = /\bdebito\b/.test(norm);
  const hasCash = /\b(dinheiro|especie)\b/.test(norm) || /\btroco\s+(?:para|pra|de)\s*(?:r\$\s*)?\d+/i.test(String(rawText || ''));
  const hasGenericCard = /\b(cartao|maquininha)\b/.test(norm);

  if (hasCredit && !hasDebit) {
    return {
      type: 'explicit',
      method: 'Cartao Credito',
      friendlyLabel: 'Cartão de Crédito',
      deliveryEquipment: 'a maquininha para Cartão de Crédito',
      changeForAmount: null
    };
  }
  if (hasDebit && !hasCredit) {
    return {
      type: 'explicit',
      method: 'Debito com Maquininha',
      friendlyLabel: 'Cartão de Débito',
      deliveryEquipment: 'a maquininha para Cartão de Débito',
      changeForAmount: null
    };
  }
  if (hasCash && !hasCredit && !hasDebit && !hasGenericCard) {
    const trocoMatch = String(rawText || '').match(/troco\s+(?:para|pra|de|p\/?)\s*(?:r\$\s*)?(\d+(?:[.,]\d{1,2})?)/i);
    const parsedChange = trocoMatch ? Number(trocoMatch[1].replace(',', '.')) : null;
    return {
      type: 'explicit',
      method: 'Dinheiro',
      friendlyLabel: 'Dinheiro',
      deliveryEquipment: parsedChange > 0 ? `o troco para R$ ${parsedChange.toFixed(2).replace('.', ',')}` : 'o pagamento em Dinheiro',
      changeForAmount: Number.isFinite(parsedChange) && parsedChange > 0 ? parsedChange : null
    };
  }
  if (hasGenericCard && !hasCredit && !hasDebit) {
    return { type: 'ambiguous_card', method: null, friendlyLabel: 'Cartão', changeForAmount: null };
  }
  return { type: 'none', method: null, friendlyLabel: '', changeForAmount: null };
}

async function resolvePendingPixLinksSafe({
  tenantId = null,
  conversationId = null,
  orderId = null,
  orderNumber = null,
  supabaseClient = undefined
} = {}) {
  if (typeof pixLinkService.findPendingPixLinksForConversation === 'function') {
    try {
      const links = await pixLinkService.findPendingPixLinksForConversation({
        tenantId,
        conversationId,
        orderId,
        orderNumber,
        supabaseClient
      });
      return Array.isArray(links) ? links : [];
    } catch {
      return [];
    }
  }
  if (!conversationId || !supabaseClient || typeof supabaseClient.from !== 'function') {
    return [];
  }
  try {
    let q = supabaseClient.from('pix_payment_links').select('*');
    if (typeof q?.eq !== 'function') return [];
    q = q.eq('conversation_id', conversationId).eq('status', 'PENDING');
    if (tenantId) q = q.eq('tenant_id', tenantId);
    if (typeof q?.order === 'function') q = q.order('created_at', { ascending: false });
    const res = typeof q?.limit === 'function' ? await q.limit(5) : await q;
    if (res?.error || !Array.isArray(res?.data)) return [];
    const nowMs = Date.now();
    return res.data
      .filter((row) => {
        if (!row) return false;
        if (row.pix_mode === 'dynamic' && row.expires_at) {
          const expMs = Date.parse(row.expires_at);
          if (Number.isFinite(expMs) && expMs < nowMs - 2 * 60 * 60 * 1000) return false;
        }
        return true;
      })
      .map((row) => ({
        shortCode: row.short_code || null,
        tenantId: row.tenant_id || tenantId || null,
        conversationId: row.conversation_id || conversationId || null,
        orderId: row.order_id || null,
        orderNumber: row.order_number ? String(row.order_number).replace(/^#/, '').trim() : null,
        amount: Number(row.amount || 0),
        status: row.status || 'PENDING',
        orderPayload: row.order_payload || null,
        expiresAt: row.expires_at || null,
        createdAt: row.created_at || null
      }));
  } catch {
    return [];
  }
}

async function markPixPaymentLinksStatusSafe({
  shortCode = null,
  conversationId = null,
  orderId = null,
  orderNumber = null,
  status = 'PAID',
  convertedOrderId = null,
  convertedOrderNumber = null,
  supabaseClient = undefined
} = {}) {
  if (typeof pixLinkService.markPixPaymentLinksStatus === 'function') {
    return await pixLinkService.markPixPaymentLinksStatus({
      shortCode,
      conversationId,
      orderId,
      orderNumber,
      status,
      convertedOrderId,
      convertedOrderNumber,
      supabaseClient
    });
  }
  if (String(status || '').toUpperCase() === 'PAID') {
    return await markPixPaymentLinksPaid({
      shortCode,
      conversationId,
      orderId,
      orderNumber,
      supabaseClient
    });
  }
  if (supabaseClient && typeof supabaseClient.from === 'function') {
    try {
      let q = supabaseClient.from('pix_payment_links').update({ status });
      if (shortCode && typeof q?.eq === 'function') {
        await q.eq('short_code', shortCode);
      } else if (conversationId && orderId && typeof q?.eq === 'function') {
        await q.eq('conversation_id', conversationId).eq('order_id', orderId);
      } else if (conversationId && typeof q?.eq === 'function') {
        await q.eq('conversation_id', conversationId).eq('status', 'PENDING');
      }
    } catch {
      // Ignore offline/pre-migration DB errors
    }
  }
  return { ok: true };
}
import {
  isActiveShiftCourier,
  evaluateCourierOperationalRouting,
  extractCourierShortName,
  COURIER_HUMAN_TAKEOVER_WINDOW_MS
} from './courier-roster-service.js';
import {
  handlePostDeliveryComplaintEscalation
} from './pdv-kds-lifecycle.js';
import {
  ACIONAR_CLIENTE_ENTREGA_TOOL_DECLARATION,
  getActiveDeliveriesForCourier,
  executeCourierToCustomerBridgeLegA,
  handleCourierInboundOperationalTurn,
  hasActiveCustomerDeliveryBridge,
  handleCustomerToCourierBridgeLegB,
  buildCourierOperationalSystemPrompt,
  scoreDeliveryCandidateForCourierMessage
} from './courier-customer-bridge.js';
import {
  resolveAndHydrateContactAddress,
  evaluateContactAddressStatus,
  buildContactAddressPromptDirective,
  mergeContactAddressKnowledge
} from './contact-address-memory.js';
import {
  syncAndPersistContactProfile,
  buildCustomerProfilePromptSection,
  applyCustomerProfileDefaultsToOrderPayload,
  confirmTrustedCustomerPixOrderAndNotifyPrinter,
  recordOrderInCustomerProfile,
  computeCustomerLoyaltyTier
} from './contact-profile-memory.js';
import {
  resolveAndHydrateContactName
} from './contact-name-memory.js';
import {
  fetchTenantGastrofoodGroupAvailability,
  buildGastrofoodCategorySchedulePromptSection
} from './gastrofood-group-schedule.js';
import {
  isExplicitNonFoodCategory,
  resolveBotDomainCapabilities,
  buildBotRoutingPrompt,
  resolveEffectiveInboxAiEnabled,
  classifyTechCommercialIntent,
  buildMultiSolutionSdrDirective,
  isInternalSystemNotificationMessage,
  resolveRagExcludedSources,
  build24x7SelfServiceStatusPrompt,
  isPureTechnicalSupportClosingAckText,
  isCandidateTechnicalSupportClosingAckOrWishEcho,
  classifyTechnicalSupportClosureStage,
  shouldSuppressTechnicalSupportClosingAck,
  extractRecentOutboundContextForSilentAck,
  interceptSilentClosureToken
} from './domain-capabilities.js';
import {
  SUPORTE_XPOINT_INSTANCE_ID,
  SUPORTE_XPOINT_OFFICIAL_SCHEDULE_SUMMARY,
  evaluateSuporteXPointSchedulePolicy,
  buildSuporteXPointSchedulePromptBlock,
  buildSuporteXPointPostRagOverrideBlock,
  enforceSuporteXPointTransferGuardrail
} from './support-schedule-policy.js';
import {
  resolveTotemSiteBaseUrl,
  resolveTotemApiKey,
  getCatalogSummary,
  quoteShipping,
  quoteTotemAndShare,
  createTotemOrder,
  lookupTotemOrderStatus,
  upsertTotemCustomer,
  createSharedCartTotem
} from './totem-pro-integration.js';
import {
  generateTotemQuotePdfBuffer,
  dispatchTotemQuotePdfOnWhatsapp
} from './totem-quote-pdf.js';
import {
  createTotemVerificationLedger,
  validateTotemResponseAgainstLedger,
  buildFailClosedTotemFallback,
  sanitizeTotemRagChunksForPrompt,
  extractMonetaryAmountsFromText
} from './totem-price-firewall.js';
import {
  formatAudioTranscriptForAi,
  resolveMessageTextForAi,
  transcribeAndPersistAudioMessage,
  resolveSpeakerRoleFromMessageRow
} from './audio-transcriber.js';
import {
  analyzeAndPersistImageMessage,
  checkConversationAiActiveForAutoVision,
  buildImageUnderstandingPrompt,
  loadImageBase64
} from './image-analyzer.js';
import {
  analyzeAndPersistDocumentMessage,
  buildDocumentUnderstandingPrompt
} from './document-analyzer.js';
import {
  buildAssistantIdentityPrompt,
  buildAudioUnderstandingPrompt,
  detectDuplicateBotReply,
  hasSessionGreetingAlreadySent,
  hasRecentConversationGreeting,
  shouldSuppressRedundantWelcomeTurn,
  stripRedundantSessionGreeting,
  evaluateResponseAttribution,
  ConversationTurnCoordinator
} from './turn-coordinator.js';
import {
  auditRagGroundingAndHallucination
} from '../api-gateway/rag-provenance.js';
import { generateSafeMessageId } from '../session-manager/outbound-dispatch-registry.js';
import {
  selectEligibleReusableRagAudioCandidates,
  buildReusableRagAudioPromptDirective,
  resolveReusableRagAudioDirective,
  dispatchReusableRagAudioToCustomer
} from './reusable-rag-media.js';

const tenantStorage = new AsyncLocalStorage();

// Helper if EmbeddingsPipeline is not exported easily:
class LocalEmbeddingsPipeline {
  static task = 'feature-extraction';
  static model = 'Xenova/all-MiniLM-L6-v2';
  static instance = null;

  static async getInstance() {
    if (this.instance === null) {
      this.instance = await pipeline(this.task, this.model, { quantized: true });
    }
    return this.instance;
  }
}

// ==========================================
// CIRCUIT BREAKER & RESILIÊNCIA GEMINI API
// ==========================================
class GeminiCircuitBreakerManager {
  constructor() {
    this.failureCount = 0;
    this.lastFailureTime = 0;
    this.state = 'CLOSED'; // 'CLOSED', 'OPEN', 'HALF_OPEN'
    this.failureThreshold = 3; // 3 falhas consecutivas críticas acionam abertura
    this.cooldownPeriod = 25000; // 25s de cooldown em estado OPEN
    this.windowTime = 60000; // janela de 60s
    this.halfOpenProbeInFlight = false;
  }

  isOpen() {
    const now = Date.now();
    if (this.state === 'OPEN') {
      if (now - this.lastFailureTime >= this.cooldownPeriod) {
        this.state = 'HALF_OPEN';
        this.halfOpenProbeInFlight = true;
        console.log('[GeminiCircuitBreaker] Estado transicionado de OPEN para HALF_OPEN. Testando requisição piloto...');
        return false;
      }
      return true;
    }
    if (this.state === 'HALF_OPEN') {
      if (this.halfOpenProbeInFlight) {
        return true;
      }
      this.halfOpenProbeInFlight = true;
      return false;
    }
    return false;
  }

  recordSuccess() {
    if (this.state === 'HALF_OPEN') {
      console.log('[GeminiCircuitBreaker] Requisição piloto bem-sucedida. Estado restaurado para CLOSED.');
    }
    this.failureCount = 0;
    this.halfOpenProbeInFlight = false;
    this.state = 'CLOSED';
  }

  recordFailure(errMsg) {
    const now = Date.now();
    if (now - this.lastFailureTime > this.windowTime) {
      this.failureCount = 0;
    }
    this.failureCount++;
    this.lastFailureTime = now;
    this.halfOpenProbeInFlight = false;

    if (this.failureCount >= this.failureThreshold || this.state === 'HALF_OPEN') {
      this.state = 'OPEN';
      console.warn(`[GeminiCircuitBreaker] ⚠️ Limiar de falhas críticas atingido (${this.failureCount} falhas). Circuito ABERTO por ${this.cooldownPeriod / 1000}s para proteger o worker. Motivo: ${errMsg?.slice(0, 120)}`);
    }
  }
}

const geminiCircuitBreaker = new GeminiCircuitBreakerManager();

// Blacklist temporária em memória com TTL curto para chaves que retornaram 401/403 (evita trava perpétua em RAM por oscilação isolada)
export const GEMINI_KEY_BLACKLIST_TTL_MS = 5 * 60 * 1000;
export const DAILY_QUOTA_MODEL_COOLDOWN_MS = 15 * 60 * 1000;
const invalidGeminiKeysBlacklist = new BoundedMap(500);
const dailyQuotaExhaustedModels = new BoundedMap(50);
const geminiAuthWarnTracker = new BoundedMap(1000);
const botRouterWarnTracker = new BoundedMap(1000);
// Backoff de reagendamento quando a validação de estado da conversa falha por instabilidade transitória do Supabase.
export const TRANSIENT_GUARD_RETRY_DELAYS_MS = [4000, 10000, 25000];

export function isGeminiKeyBlacklisted(key, { nowMs = Date.now() } = {}) {
  if (!key || typeof key !== 'string') return false;
  const clean = key.replace(/^['"]|['"]$/g, '').trim();
  if (!clean) return false;
  const entry = invalidGeminiKeysBlacklist.get(clean);
  if (!entry) return false;
  if (typeof entry.expiresAt === 'number' && entry.expiresAt <= nowMs) {
    invalidGeminiKeysBlacklist.delete(clean);
    return false;
  }
  return true;
}

export function clearGeminiKeyBlacklist() {
  invalidGeminiKeysBlacklist.clear();
  dailyQuotaExhaustedModels.clear();
}

export function blacklistGeminiKey(
  key,
  reason = 'Falha 401/403 ou credenciais inválidas',
  { nowMs = Date.now(), ttlMs = GEMINI_KEY_BLACKLIST_TTL_MS } = {}
) {
  if (!key || typeof key !== 'string') return;
  const clean = key.replace(/^['"]|['"]$/g, '').trim();
  if (!clean || clean.startsWith('ENCv1:')) return;
  const reasonStr = String(reason || '');
  // Jamais suspender chave por indisponibilidade/sobrecarga transitória ou cota de modelo (500/503/429/overloaded)
  if (/(500|502|503|504|429|UNAVAILABLE|overloaded|RESOURCE_EXHAUSTED|Quota exceeded|GenerateRequestsPerDay|ETIMEDOUT|ECONNRESET|Internal error)/i.test(reasonStr)) {
    return;
  }
  // Somente suspender chave quando houver erro real de credencial/autenticação
  if (!/(401|403|Unauthorized|UNAUTHENTICATED|ACCESS_TOKEN_TYPE_UNSUPPORTED|API_KEY_INVALID|API key not valid|API key expired|API_KEY_SERVICE_BLOCKED|PERMISSION_DENIED|leaked|credenciais?\s+inv[aá]lidas?)/i.test(reasonStr)) {
    return;
  }
  if (!isGeminiKeyBlacklisted(clean, { nowMs })) {
    invalidGeminiKeysBlacklist.set(clean, {
      expiresAt: nowMs + Math.max(1000, Number(ttlMs) || GEMINI_KEY_BLACKLIST_TTL_MS),
      reason: reasonStr
    });
    const lastWarn = geminiAuthWarnTracker.get(`bl_${clean.slice(0, 8)}`) || 0;
    if (nowMs - lastWarn > 60 * 60 * 1000) {
      geminiAuthWarnTracker.set(`bl_${clean.slice(0, 8)}`, nowMs);
      console.info(`[AutomationWorker] Chave de API Gemini (${clean.slice(0, 8)}...) suspensa temporariamente por ${Math.round((Number(ttlMs) || GEMINI_KEY_BLACKLIST_TTL_MS) / 1000)}s: ${reasonStr}. Ativando contingência e fallback global.`);
    }
  }
}

export async function executeGenerateContentWithModelFallback({
  genAI,
  primaryModel: explicitPrimaryModel = null,
  modelConfig,
  contents,
  operationPrefix = 'model.generateContent',
  primaryMaxRetries = 2,
  fallbackMaxRetries = 3,
  fallbackModelName = 'gemini-2.5-flash',
  nowMs = Date.now()
}) {
  const primaryName = modelConfig?.model || 'gemini-3.8-flash';
  const invokeGenerate = (mdl) =>
    typeof contents === 'string' ? mdl.generateContent(contents) : mdl.generateContent({ contents });

  const quotaCooldownEntry = dailyQuotaExhaustedModels.get(primaryName);
  const isPrimaryDailyQuotaCooledDown =
    Boolean(fallbackModelName) &&
    Boolean(genAI && typeof genAI.getGenerativeModel === 'function') &&
    primaryName !== fallbackModelName &&
    quotaCooldownEntry &&
    quotaCooldownEntry.expiresAt > nowMs;

  if (isPrimaryDailyQuotaCooledDown) {
    const fallbackModel = genAI.getGenerativeModel({
      ...modelConfig,
      model: fallbackModelName
    });
    const result = await callWithGeminiRetry(
      () => invokeGenerate(fallbackModel),
      `${operationPrefix} [quota-cooldown-fallback:${fallbackModelName}]`,
      fallbackMaxRetries
    );
    return { result, usedModel: fallbackModelName, usedFallbackModel: true };
  }

  const primaryModel = explicitPrimaryModel || genAI.getGenerativeModel(modelConfig);
  try {
    const result = await callWithGeminiRetry(
      () => invokeGenerate(primaryModel),
      `${operationPrefix} [${primaryName}]`,
      primaryMaxRetries
    );
    return { result, usedModel: primaryName, usedFallbackModel: false };
  } catch (primaryErr) {
    const errMsg = primaryErr?.message || String(primaryErr);
    if (/(GenerateRequestsPerDay|Generate content requests per day|PerDayPerProject)/i.test(errMsg)) {
      dailyQuotaExhaustedModels.set(primaryName, {
        expiresAt: nowMs + DAILY_QUOTA_MODEL_COOLDOWN_MS
      });
    }
    const canFallbackModel =
      Boolean(fallbackModelName) &&
      Boolean(genAI && typeof genAI.getGenerativeModel === 'function') &&
      primaryName !== fallbackModelName &&
      /(500|502|503|504|429|404|UNAVAILABLE|overloaded|RESOURCE_EXHAUSTED|Quota exceeded|NOT_FOUND|is not found|Internal error|CircuitBreaker:OPEN|ETIMEDOUT|ECONNRESET|fetch failed)/i.test(errMsg);
    if (!canFallbackModel) {
      throw primaryErr;
    }
    console.warn(`[AutomationWorker] Modelo primário "${primaryName}" indisponível (${errMsg.slice(0, 120)}). Acionando fallback imediato para "${fallbackModelName}" no mesmo turno.`);
    const fallbackModel = genAI.getGenerativeModel({
      ...modelConfig,
      model: fallbackModelName
    });
    const result = await callWithGeminiRetry(
      () => invokeGenerate(fallbackModel),
      `${operationPrefix} [fallback:${fallbackModelName}]`,
      fallbackMaxRetries
    );
    return { result, usedModel: fallbackModelName, usedFallbackModel: true };
  }
}

async function callWithGeminiRetry(fn, operationName = 'Gemini Operation', maxRetries = 4) {
  if (geminiCircuitBreaker.isOpen()) {
    throw new Error(`[CircuitBreaker:OPEN] A API Gemini está em cooldown de proteção após falhas consecutivas de servidor 500.`);
  }

  let lastError = null;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const res = await fn();
      geminiCircuitBreaker.recordSuccess();
      return res;
    } catch (err) {
      lastError = err;
      const errMsg = err?.message || String(err);

      // 1. Identificar falhas não-transitórias (credenciais, autenticação, conteúdo proibido)
      const isAuthOrFatal = errMsg.includes('401') || 
                            errMsg.includes('400') ||
                            errMsg.includes('Unauthorized') || 
                            errMsg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') || 
                            errMsg.includes('UNAUTHENTICATED') ||
                            errMsg.includes('API_KEY_INVALID') || 
                            errMsg.includes('API_KEY_SERVICE_BLOCKED') ||
                            errMsg.includes('API key not valid') || 
                            errMsg.includes('API key expired') ||
                            errMsg.includes('API_KEY') ||
                            errMsg.includes('API key') ||
                            errMsg.includes('403') || 
                            errMsg.includes('PERMISSION_DENIED') ||
                            errMsg.includes('PROHIBITED_CONTENT') ||
                            errMsg.includes('INVALID_ARGUMENT') ||
                            errMsg.includes('NOT_FOUND') ||
                            errMsg.includes('is not found');

      if (isAuthOrFatal) {
        // Falha fatal de credencial/segurança: abortar imediatamente sem retry inútil e sem derrubar o circuit breaker
        const now = Date.now();
        const lastWarn = geminiAuthWarnTracker.get(operationName) || 0;
        if (now - lastWarn > 60 * 60 * 1000) {
          geminiAuthWarnTracker.set(operationName, now);
          console.info(`[AutomationWorker] Contingência de autenticação/modelo na API Gemini em "${operationName}": ${errMsg.slice(0, 160)}`);
        }
        throw err;
      }

      // 1b. Cota diária esgotada do modelo (ex: Free Tier 20 req/dia no gemini-3.8-flash): falha imediata sem sleep para acionar fallback instantâneo ao gemini-2.5-flash
      if (/(GenerateRequestsPerDay|Generate content requests per day|PerDayPerProject)/i.test(errMsg)) {
        throw err;
      }

      // 2. Erros genuinamente transitórios de servidor ou rede
      const isTransient = !isAuthOrFatal && (errMsg.includes('500') || 
                          errMsg.includes('502') || 
                          errMsg.includes('503') || 
                          errMsg.includes('504') || 
                          errMsg.includes('429') || 
                          errMsg.includes('overloaded') || 
                          errMsg.includes('RESOURCE_EXHAUSTED') ||
                          errMsg.includes('ECONNRESET') || 
                          errMsg.includes('ETIMEDOUT') || 
                          errMsg.includes('Internal error') || 
                          errMsg.includes('internal error') || 
                          errMsg.includes('An internal error has occurred') ||
                          (errMsg.includes('fetch failed') && !errMsg.includes('401') && !errMsg.includes('403') && !errMsg.includes('400')));

      if (isTransient && attempt < maxRetries) {
        // Backoff exponencial com jitter randômico para evitar thundering herd
        const jitter = Math.floor(Math.random() * 500);
        const backoffDelay = Math.min(1000 * Math.pow(1.8, attempt - 1) + jitter, 7000);
        if (attempt <= 2) {
          console.info(`[AutomationWorker] Oscilação transitória na API Gemini em "${operationName}" (tentativa ${attempt}/${maxRetries}). Retentando em ${backoffDelay}ms...`);
        } else {
          console.warn(`[AutomationWorker] Oscilação persistente na API Gemini em "${operationName}" (${errMsg.slice(0, 100)}). Tentativa ${attempt}/${maxRetries}. Aguardando ${backoffDelay}ms...`);
        }
        await new Promise(r => setTimeout(r, backoffDelay));
        continue;
      }
      
      geminiCircuitBreaker.recordFailure(errMsg);
      throw err;
    }
  }
  geminiCircuitBreaker.recordFailure(lastError?.message || String(lastError));
  throw lastError;
}

// ==========================================
// CACHE EM MEMÓRIA & AUTO-HEALING DO CARDÁPIO
// ==========================================
const cardapioInMemoryCache = new Map();
const GASTROFOOD_CACHE_TTL_SECONDS = parseInt(process.env.GASTROFOOD_CACHE_TTL_SECONDS || '300', 10);
const CACHE_TTL = (Number.isFinite(GASTROFOOD_CACHE_TTL_SECONDS) && GASTROFOOD_CACHE_TTL_SECONDS > 0 ? GASTROFOOD_CACHE_TTL_SECONDS : 300) * 1000;

const GASTROFOOD_BASE_URL = 'https://service.xpointsolucoes.com.br:8443';
const CARDAPIO_DEFAULT_URL = `${GASTROFOOD_BASE_URL}/v6/server/nuvem/ProdutoPdvService/GetCardapioCompleto`;
const CEP_DEFAULT_URL = `${GASTROFOOD_BASE_URL}/v6/usuario_2.0/ConsultaCepService/Execute`;
const CLIENTE_DEFAULT_URL = `${GASTROFOOD_BASE_URL}/v6/usuario_2.0/LoginService/ValidaTelefone`;
const PEDIDO_DEFAULT_URL = `${GASTROFOOD_BASE_URL}/v6/server/nuvem/PedidoCardapioService/FinalizeOrder`;

const STATUS_PEDIDO_DEFAULT_URL = `${GASTROFOOD_BASE_URL}/v6/server/nuvem/BnPedido(50DA243C-4F4F-4293-95C8-34FFC00391D1)`;
const PAGAMENTO_PIX_DEFAULT_URL = `${GASTROFOOD_BASE_URL}/v1/pagamentos/PixCardapioService/IniciarTransacao`;
const CADASTRO_CLIENTE_DEFAULT_URL = `${GASTROFOOD_BASE_URL}/v6/usuario_2.0/UsuarioService/CreateUserWithAuthentication`;

const GASTROFOOD_DEFAULT_TOKEN = 'Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJpYXQiOjE1OTgyNzA4NTksImV4cCI6MTg5MzQxMzI1OX0.mhHkRKeJgvfHmKDe4cZFKLAJKUBVplIlB5GJVBMkjQw';

const DEFAULT_CARDAPIO_PAYLOAD = {};
const DEFAULT_CEP_PAYLOAD = { ACep: '06764365' };
const DEFAULT_CLIENTE_PAYLOAD = { ATelefone: '973933247' };

const DEFAULT_PAGAMENTO_PIX_PAYLOAD = {
    APaymentData: {},
    AIdPedido: "B7D7ADDD-AC17-4F63-994B-072BE6CE48D4"
};

const DEFAULT_CADASTRO_CLIENTE_PAYLOAD = {
    JSONUser: {
        name: "Valmir Teixeira",
        phone: "11973933247",
        verified: true
    }
};

function formatAiMessageForWhatsApp(text) {
    if (!text || typeof text !== 'string') return text;

    let formatted = text.trim();

    // 1. Remove aspas externas caso o modelo tenha envolvido toda a mensagem em aspas
    if ((formatted.startsWith('"') && formatted.endsWith('"')) || (formatted.startsWith('“') && formatted.endsWith('”'))) {
        formatted = formatted.slice(1, -1).trim();
    }

    // Protege códigos Pix EMV (000201...6304XXXX) contra injeção acidental de quebras de linha ou https://
    const emvMask = maskPixEmvSpans(formatted);
    formatted = emvMask.maskedText;

    // 2. Garante quebra de linha dupla entre emojis no fim de frases e início do próximo parágrafo (ex: "😊Agradecemos" -> "😊\n\nAgradecemos")
    formatted = formatted.replace(/([\u{1F300}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}])([A-ZÀ-Ú])/gu, '$1\n\n$2');

    // 3. Garante quebra de linha dupla antes e depois de links destacados com emojis (ex: "opções:🍔 link" -> "opções:\n\n🍔 link\n\n")
    formatted = formatted.replace(/([^\n])\s*(🍔|🍕|👉|🛵|🌐|🔗|📍)\s*(https?:\/\/[^\s]+|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\/[^\s]*)/g, '$1\n\n$2 $3');
    formatted = formatted.replace(/(🍔|🍕|👉|🛵|🌐|🔗|📍)\s*(https?:\/\/[^\s]+|[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\/[^\s]*)\s*([^\n])/g, '$1 $2\n\n$3');

    // 4. Quebra de linha após ponto final seguido de nova frase iniciada com maiúscula sem espaçamento (ex: "ajudar.Esperamos seu pedido!" -> "ajudar.\n\nEsperamos seu pedido!")
    formatted = formatted.replace(/([.!?])\s*([A-ZÀ-Ú][a-zà-ú]{2,})/g, '$1\n\n$2');

    // 5. Normaliza quebras de linha excessivas (mais de 2 \n seguidos viram exatamente 2 \n)
    formatted = formatted.replace(/\n{3,}/g, '\n\n');

    // 6. Restaura códigos Pix EMV intactos e normaliza URLs reais protegendo chaves GUID (%2D)
    formatted = normalizeUrlsInText(emvMask.restore(formatted));

    return formatted.trim();
}

function injectStoreId(payloadObj, storeId) {
    if (!payloadObj || typeof payloadObj !== 'object') return payloadObj;
    const effectiveStoreId = storeId || payloadObj.AGuidEstab || payloadObj.AIdEstab || payloadObj.AIdStore || payloadObj.GuidEstab || payloadObj.jsOrder?.fkStore || process.env.GASTROFOOD_GUID || process.env.GASTROFOOD_STORE_ID || "6D0187D9-E905-4479-AB15-B908F0222607";
    const clone = Array.isArray(payloadObj) ? [...payloadObj] : { ...payloadObj };
    
    if (!Array.isArray(clone)) {
        const isGuid = typeof effectiveStoreId === 'string' && /^[0-9a-fA-F-]{32,38}$/.test(effectiveStoreId);
        if (isGuid) {
            clone.AGuidEstab = effectiveStoreId;
            clone.GuidEstab = clone.GuidEstab || effectiveStoreId;
            clone.AIdEstab = clone.AIdEstab || effectiveStoreId;
            if (!clone.AIdStore) clone.AIdStore = effectiveStoreId;
        } else {
            clone.AIdStore = effectiveStoreId;
            clone.AIdEstab = clone.AIdEstab || effectiveStoreId;
            clone.AGuidEstab = clone.AGuidEstab || effectiveStoreId;
            clone.GuidEstab = clone.GuidEstab || effectiveStoreId;
        }
        
        if (clone.jsOrder && typeof clone.jsOrder === 'object') {
            clone.jsOrder = { 
                ...clone.jsOrder,
                fkStore: effectiveStoreId || clone.jsOrder.fkStore || ''
            };
        }
    }
    return clone;
}

function normalizeGastrofoodPayload(payload, defaultStoreId, catalog = null, options = {}) {
    return normalizeGastrofoodPayloadWithValidation(payload, defaultStoreId, catalog, options).payload;
}

function normalizeGastrofoodPayloadWithValidation(payload, defaultStoreId, catalog = null, options = {}) {
    if (!payload || typeof payload !== 'object') {
        return {
            payload,
            missingMandatoryWarnings: [],
            exceededMaxWarnings: [],
            unavailableCatalogItems: [],
            availabilityTargets: {
                groupUuids: [],
                productUuids: [],
                bracedGroupUuids: [],
                bracedProductUuids: [],
                labelsByUuid: {}
            }
        };
    }

    const effectiveDefaultStoreId = defaultStoreId || "6A728D2A-8612-4DC1-8676-0B10E4D38AD5";
    return buildOfficialGastrofoodFinalizePayload(payload, {
        ...options,
        defaultStoreId: effectiveDefaultStoreId,
        catalog
    });
}

function logGastrofoodCall({ direction, action, method, url, payload, status, response, error, tenantId }) {
    const finalTenantId = tenantId || tenantStorage.getStore();
    try {
        const parsedResponse = typeof response === 'object' ? response : (response ? JSON.parse(response) : null);
        
        // Verifica se é uma resposta de sucesso HTTP (200), mas que contém erro lógico/negócio
        const hasLogicalError = direction === 'response' && parsedResponse && (
            parsedResponse.result === false || 
            parsedResponse.success === false || 
            parsedResponse.sucesso === false || 
            parsedResponse.error
        );

        let responseForLog = parsedResponse;
        if (action === 'Consultar Cardápio' && parsedResponse && (parsedResponse.grupos || parsedResponse.produtos)) {
            responseForLog = {
                summary: `Cardápio consultado com sucesso: ${parsedResponse.grupos?.length || 0} grupos, ${parsedResponse.produtos?.length || 0} produtos.`,
                gruposCount: parsedResponse.grupos?.length || 0,
                produtosCount: parsedResponse.produtos?.length || 0
            };
        }

        const entry = {
            type: 'gastrofood_api',
            direction: hasLogicalError ? 'error' : direction,
            action,
            method,
            url,
            tenant_id: finalTenantId,
            payload: typeof payload === 'object' ? payload : (payload ? JSON.parse(payload) : null),
            status: hasLogicalError ? `${status} FAILED` : status,
            response: responseForLog,
            error: error || (hasLogicalError ? parsedResponse : null)
        };
        console.log(`[Gastrofood API] ${JSON.stringify(entry)}`);
    } catch (e) {
        let hasLogicalErrorInRaw = false;
        try {
            const rawResponseStr = String(response);
            if (direction === 'response' && (
                rawResponseStr.includes('"result":false') || 
                rawResponseStr.includes('"success":false') || 
                rawResponseStr.includes('"sucesso":false') || 
                rawResponseStr.includes('"error":')
            )) {
                hasLogicalErrorInRaw = true;
            }
        } catch (rawErr) {}

        console.log(`[Gastrofood API] ${JSON.stringify({
            type: 'gastrofood_api',
            direction: hasLogicalErrorInRaw ? 'error' : direction,
            action,
            method,
            url,
            tenant_id: finalTenantId,
            payload: String(payload),
            status: hasLogicalErrorInRaw ? `${status} FAILED` : status,
            response: String(response),
            error: error || (hasLogicalErrorInRaw ? response : null) || e.message
        })}`);
    }
}

/**
 * Extração polimórfica e resiliente de grupos e produtos da API Gastrofood
 * Suporta formatos PascalCase, camelCase, arrays diretos e produtos aninhados em grupos
 */
function extractGastrofoodProductsAndGroups(parsed) {
    if (!parsed) return { produtos: [], grupos: [] };

    let produtos = [];
    let grupos = [];

    // 1. Se parsed for um array direto de produtos
    if (Array.isArray(parsed)) {
        produtos = parsed;
    } else if (Array.isArray(parsed.data)) {
        produtos = parsed.data;
    } else {
        // 2. Grupos em múltiplas variações de nomenclatura
        grupos = parsed.grupos || 
                 parsed.Grupos || 
                 parsed.groups || 
                 parsed.Groups || 
                 parsed.data?.grupos || 
                 parsed.data?.Grupos || 
                 parsed.data?.groups || 
                 parsed.result?.grupos || 
                 parsed.result?.Grupos || 
                 [];

        // 3. Produtos em múltiplas variações de nomenclatura
        produtos = parsed.produtos || 
                   parsed.Produtos || 
                   parsed.itens || 
                   parsed.Itens || 
                   parsed.items || 
                   parsed.Items || 
                   parsed.data?.produtos || 
                   parsed.data?.Produtos || 
                   parsed.data?.itens || 
                   parsed.data?.Itens || 
                   parsed.data?.items || 
                   parsed.data?.Items || 
                   parsed.result?.produtos || 
                   parsed.result?.Produtos || 
                   parsed.cardapio?.produtos || 
                   [];

        // 4. Se produtos for vazio mas os grupos contiverem produtos aninhados
        if ((!produtos || produtos.length === 0) && Array.isArray(grupos) && grupos.length > 0) {
            const nested = [];
            for (const g of grupos) {
                const gProds = g.produtos || g.Produtos || g.itens || g.Itens || g.items || g.Items || [];
                if (Array.isArray(gProds) && gProds.length > 0) {
                    for (const p of gProds) {
                        nested.push({
                            ...p,
                            groupId: p.groupId || p.grupo_id || p.GrupoId || g.id || g.code || g.Id || g.Code
                        });
                    }
                }
            }
            if (nested.length > 0) {
                produtos = nested;
            }
        }
    }

    if (!Array.isArray(produtos)) produtos = [];
    if (!Array.isArray(grupos)) grupos = [];

    return { produtos, grupos };
}

function resolveGastrofoodStepsUrl(companySettings) {
    const rawUrl = String(companySettings?.cardapio_json_url || CARDAPIO_DEFAULT_URL || '').trim();
    if (!rawUrl) return `${GASTROFOOD_BASE_URL}/v6/server/nuvem/ProdutoCardapioService/ProdutoComPassos`;
    if (rawUrl.includes('/ProdutoPdvService/GetCardapioCompleto')) {
        return rawUrl.replace('/ProdutoPdvService/GetCardapioCompleto', '/ProdutoCardapioService/ProdutoComPassos');
    }
    try {
        const urlObj = new URL(rawUrl);
        urlObj.pathname = '/v6/server/nuvem/ProdutoCardapioService/ProdutoComPassos';
        return urlObj.toString();
    } catch (e) {
        return rawUrl.replace(/\/v6\/server\/nuvem\/.*$/, '/v6/server/nuvem/ProdutoCardapioService/ProdutoComPassos');
    }
}

async function fetchAllTenantRows(table, selectCols, tenantId, { onlyActive = false, db = supabase } = {}) {
    const PAGE_SIZE = 1000;
    const allRows = [];
    const client = db || supabase;
    for (let from = 0; from < 20000; from += PAGE_SIZE) {
        let query = client
            .from(table)
            .select(selectCols)
            .eq('tenant_id', tenantId);
        if (onlyActive && typeof query.or === 'function') {
            query = query.or('ativo.eq.true,ativo.is.null');
        }
        const hasRange = typeof query.range === 'function';
        const { data, error } = hasRange ? await query.range(from, from + PAGE_SIZE - 1) : await query;
        if (error) throw error;
        if (!data || data.length === 0) break;
        const filtered = (!hasRange && onlyActive)
            ? data.filter((r) => r?.ativo !== false)
            : data;
        allRows.push(...filtered);
        if (!hasRange || data.length < PAGE_SIZE) break;
    }
    return allRows;
}

async function loadTenantPassosMap(tenantId, { db = supabase } = {}) {
    const passosMap = new Map();
    try {
        const [dbPassos, dbOpcoes] = await Promise.all([
            fetchAllTenantRows('cardapio_passos', '*', tenantId, { onlyActive: true, db }),
            fetchAllTenantRows('cardapio_opcoes', '*', tenantId, { onlyActive: false, db })
        ]);

        const opcoesByPasso = new Map();
        const inactiveOpcoesByPasso = new Map();
        for (const opt of dbOpcoes) {
            if (opt.ativo === false) {
                if (!inactiveOpcoesByPasso.has(opt.passo_id)) inactiveOpcoesByPasso.set(opt.passo_id, []);
                inactiveOpcoesByPasso.get(opt.passo_id).push(opt);
                continue;
            }
            if (!opcoesByPasso.has(opt.passo_id)) opcoesByPasso.set(opt.passo_id, []);
            opcoesByPasso.get(opt.passo_id).push(opt);
        }

        for (const list of opcoesByPasso.values()) {
            list.sort((a, b) => (Number(a.ordem ?? 0) - Number(b.ordem ?? 0)) || String(a.descricao || '').localeCompare(String(b.descricao || '')));
        }

        for (const ps of dbPassos) {
            if (ps.ativo === false || !ps.produto_id) continue;
            if (!passosMap.has(ps.produto_id)) passosMap.set(ps.produto_id, []);
            passosMap.get(ps.produto_id).push({
                ...ps,
                opcoes: opcoesByPasso.get(ps.id) || [],
                _inactiveOpcoes: inactiveOpcoesByPasso.get(ps.id) || []
            });
        }

        for (const list of passosMap.values()) {
            list.sort((a, b) => (Number(a.numero_passo ?? a.ordem ?? 0) - Number(b.numero_passo ?? b.ordem ?? 0)));
        }
    } catch (err) {
        console.warn(`[CardapioPassos] Aviso ao carregar mapa de passos/opções do tenant ${tenantId}:`, err.message);
    }
    return passosMap;
}

async function fetchAndPersistProductStepsJIT(tenantId, companySettings, product, cache = null, { logCalls = true, db = supabase } = {}) {
    const targetDb = db || supabase;
    if (!product || !product.id || !companySettings?.cardapio_json_url) return [];
    const stepsUrl = resolveGastrofoodStepsUrl(companySettings);
    const cardapioToken = companySettings.cardapio_json_token || GASTROFOOD_DEFAULT_TOKEN;
    const normId = gastrofoodCache.normalizeId(product.id);

    let stepsPayload = { AIdProduto: product.id };
    if (companySettings?.gfood_store_id) {
        stepsPayload = injectStoreId(stepsPayload, companySettings.gfood_store_id);
    }

    if (logCalls) {
        logGastrofoodCall({
            direction: 'request',
            action: 'Consultar Adicionais (JIT)',
            method: 'POST',
            url: stepsUrl,
            payload: stepsPayload,
            tenantId
        });
    }

    const headers = { 'Content-Type': 'application/json' };
    if (cardapioToken) {
        headers['Authorization'] = cardapioToken.startsWith('Bearer ') ? cardapioToken : `Bearer ${cardapioToken}`;
    }

    const resSteps = await fetch(stepsUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(stepsPayload),
        signal: AbortSignal.timeout(20000)
    });

    if (!resSteps.ok) {
        const errText = await resSteps.text().catch(() => '');
        if (logCalls) {
            logGastrofoodCall({
                direction: 'error',
                action: 'Consultar Adicionais (JIT)',
                method: 'POST',
                url: stepsUrl,
                status: resSteps.status,
                error: errText,
                tenantId
            });
        }
        if ((resSteps.status === 404 || resSteps.status === 400) && normId) {
            gastrofoodCache.markProductStepsSynced(tenantId, normId, false, 0);
        }
        return [];
    }

    const stepsData = await resSteps.json();
    if (logCalls) {
        logGastrofoodCall({
            direction: 'response',
            action: 'Consultar Adicionais (JIT)',
            method: 'POST',
            url: stepsUrl,
            status: resSteps.status,
            response: stepsData,
            tenantId
        });
    }

    const { productMeta, passos } = parseGastrofoodStepsResponse(stepsData, product.id);
    const hasSteps = passos.length > 0;
    const productForEval = {
        ...product,
        ...(productMeta ? {
            Status: productMeta.status,
            MostrarDelivery: productMeta.mostrar_delivery,
            ativo: product.ativo !== false && productMeta.ativo !== false
        } : {})
    };
    const shouldKeep = shouldKeepCatalogProduct(productForEval, passos);

    const productUpsertRow = {
        id: product.id,
        tenant_id: tenantId,
        grupo_id: product.grupo_id || productMeta?.grupo_id || null,
        codigo: (productMeta?.codigo || product.codigo || '').trim() || null,
        codigo_pdv: (productMeta?.codigo_pdv || product.codigo_pdv || '').trim() || null,
        name: product.name || productMeta?.name || 'Produto',
        description: product.description ?? null,
        // `cardapio_produtos.price` = SEMPRE o preço BASE (preco_original); a promoção vive no overlay em memória.
        price: Number(product.preco_original ?? productMeta?.preco_original ?? product.price ?? productMeta?.price ?? 0),
        image: product.image ?? null,
        ativo: shouldKeep,
        tem_passos: hasSteps
    };

    const { error: prodMetaErr } = await targetDb
        .from('cardapio_produtos')
        .upsert([productUpsertRow], { onConflict: 'tenant_id,id' });
    if (prodMetaErr) {
        console.warn(`[Gastrofood/Sync] Aviso ao atualizar metadados do produto ${product.id}:`, prodMetaErr.message);
    }

    if (productMeta?.codigo && !product.codigo) product.codigo = productMeta.codigo;
    if (productMeta?.codigo_pdv && !product.codigo_pdv) product.codigo_pdv = productMeta.codigo_pdv;
    if (productMeta?.status !== undefined) product.Status = productMeta.status;
    if (productMeta?.mostrar_delivery !== undefined) product.MostrarDelivery = productMeta.mostrar_delivery;
    product.ativo = shouldKeep;
    product.tem_passos = hasSteps;

    // ProdutoComPassos devolve `PrecoPromocao` ao vivo: atualiza o overlay de promoções do tenant imediatamente
    // (ativação OU encerramento) sem esperar o TTL nem o GetCardapioCompleto.
    if (productMeta && tenantId) {
        try {
            const promoRecord = gastrofoodCache.upsertPromotionEntry(
                tenantId,
                product.id,
                productMeta.em_promocao
                    ? { productId: String(product.id).toUpperCase(), name: product.name || productMeta.name, basePrice: productMeta.preco_original, promoPrice: productMeta.preco_promocional }
                    : null
            );
            if (promoRecord && cache) {
                applyGastrofoodPromotionOverlayToCache(cache, { promoMap: promoRecord.map, version: promoRecord.version, source: 'live_product_steps' });
            } else if (promoRecord) {
                reapplyKnownPromotionsToTenantCaches(tenantId, { promoMap: promoRecord.map, version: promoRecord.version, source: 'live_product_steps' });
            }
        } catch (_) {}
    }

    if (hasSteps) {
        if (normId) {
            try {
                await targetDb
                    .from('cardapio_passos')
                    .delete()
                    .eq('tenant_id', tenantId)
                    .eq('id', `no_steps_${normId}`);
            } catch {}
        }

        const passosToUpsert = passos.map((ps, idx) => ({
            id: ps.id,
            tenant_id: tenantId,
            produto_id: product.id,
            pergunta: ps.pergunta,
            sub_titulo: ps.sub_titulo,
            qtd_min: ps.qtd_min,
            qtd_max: ps.qtd_max,
            qtd_free: ps.qtd_free,
            numero_passo: ps.numero_passo,
            tipo_calc_custom: ps.tipo_calc_custom,
            obrigatorio: ps.obrigatorio,
            passo_adicionais: ps.passo_adicionais,
            ordem: ps.ordem ?? idx,
            ativo: true
        }));

        const { error: stepErr } = await targetDb
            .from('cardapio_passos')
            .upsert(passosToUpsert, { onConflict: 'tenant_id,id' });
        if (stepErr) {
            console.error(`[Gastrofood/Sync] Erro ao gravar passos do produto ${product.id}:`, stepErr.message);
        } else {
            const opcoesToUpsert = [];
            for (const ps of passos) {
                for (const opt of ps.opcoes) {
                    opcoesToUpsert.push({
                        id: opt.id,
                        tenant_id: tenantId,
                        passo_id: ps.id,
                        produto_opcao_id: opt.produto_opcao_id || null,
                        codigo: opt.codigo || null,
                        codigo_pdv: opt.codigo_pdv || null,
                        descricao: opt.descricao,
                        preco: opt.preco_original ?? opt.preco,
                        imagem: opt.imagem || null,
                        ordem: opt.ordem ?? 0,
                        ativo: true
                    });
                }
            }
            if (opcoesToUpsert.length > 0) {
                const { error: optErr } = await targetDb
                    .from('cardapio_opcoes')
                    .upsert(opcoesToUpsert, { onConflict: 'tenant_id,id' });
                if (optErr) {
                    console.error(`[Gastrofood/Sync] Erro ao gravar opções do produto ${product.id}:`, optErr.message);
                }
            }
            // Self-heal sibling rows in cardapio_opcoes that were omitted from live ProdutoComPassos (paused/removed options)
            try {
                const stepIdsForCleanup = passos.map((ps) => ps.id).filter(Boolean);
                if (stepIdsForCleanup.length > 0) {
                    const { data: existingStepOpts } = await targetDb
                        .from('cardapio_opcoes')
                        .select('id, ativo')
                        .eq('tenant_id', tenantId)
                        .in('passo_id', stepIdsForCleanup);
                    const returnedOptIds = new Set(opcoesToUpsert.map((o) => String(o.id)));
                    const omittedActiveIds = (existingStepOpts || [])
                        .filter((row) => row && row.id && row.ativo !== false && !returnedOptIds.has(String(row.id)))
                        .map((row) => row.id);
                    if (omittedActiveIds.length > 0) {
                        await targetDb
                            .from('cardapio_opcoes')
                            .update({ ativo: false })
                            .eq('tenant_id', tenantId)
                            .in('id', omittedActiveIds);
                    }
                }
            } catch (cleanupErr) {
                console.warn(`[Gastrofood/Sync] Aviso ao desativar opções omitidas do produto ${product.id}:`, cleanupErr?.message || cleanupErr);
            }
            if (normId) gastrofoodCache.markProductStepsSynced(tenantId, normId, true, passos.length);
            if (cache && cache.adicionais instanceof Map) {
                cache.adicionais.set(product.id, passos);
            }
        }
    } else {
        if (normId) {
            const { error: dummyErr } = await targetDb
                .from('cardapio_passos')
                .upsert({
                    id: `no_steps_${normId}`,
                    tenant_id: tenantId,
                    produto_id: product.id,
                    pergunta: 'Nenhum Adicional',
                    ativo: false
                }, { onConflict: 'tenant_id,id' });
            if (dummyErr) {
                console.warn(`[Gastrofood/Sync] Aviso ao gravar dummyPasso do produto ${product.id}:`, dummyErr.message);
            }
            gastrofoodCache.markProductStepsSynced(tenantId, normId, false, 0);
        }
        if (cache && cache.adicionais instanceof Map) {
            cache.adicionais.set(product.id, []);
        }
    }

    return passos;
}

/**
 * Aplica (ou reaplica) o overlay de promoções ao vivo do GastroFood (BnProduto.PrecoPromocao) sobre o cache de
 * cardápio em memória. TTL curto próprio (GASTROFOOD_PROMO_TTL_SECONDS, padrão 90s), independente da trava de 60 min
 * do GetCardapioCompleto. Nunca lança erro: em falha de rede mantém o último mapa conhecido (ou preço base).
 * `cardapio_produtos.price` no Supabase permanece SEMPRE o preço base (preco_original).
 */
async function ensureGastrofoodPromoOverlay(tenantId, companySettings, cache, { bypassCache = false } = {}) {
    if (!cache || !Array.isArray(cache.produtos) || cache.produtos.length === 0) return cache;
    if (!resolveGastrofoodStoreId(companySettings)) return cache;
    try {
        const promoResult = await fetchGastrofoodActivePromotions(companySettings, {
            tenantId,
            bypassCache,
            logFn: logGastrofoodCall,
            defaultToken: GASTROFOOD_DEFAULT_TOKEN
        });
        applyGastrofoodPromotionOverlayToCache(cache, promoResult);
        if (promoResult.ok && promoResult.source === 'live_batch' && promoResult.changed) {
            persistGastrofoodPromotionSnapshot({
                supabase,
                tenantId,
                promoMap: promoResult.promoMap,
                catalogProducts: cache.produtos
            }).catch(() => {});
        }
    } catch (err) {
        console.warn(`[GastrofoodPromotions] Overlay de promoções ignorado para ${tenantId}:`, err?.message);
    }
    return cache;
}

/**
 * Reaplica o mapa de promoções já conhecido do tenant em TODOS os caches de cardápio em memória (todas as chaves de bot).
 */
function reapplyKnownPromotionsToTenantCaches(tenantId, promoResult) {
    if (!tenantId || !promoResult) return;
    for (const [key, cachedValue] of cardapioInMemoryCache.entries()) {
        if (String(key).startsWith(`${tenantId}_`)) {
            applyGastrofoodPromotionOverlayToCache(cachedValue, promoResult);
        }
    }
}

function applyLiveAvailabilitySnapshotAndSelfHeal({
    tenantId = null,
    cache = null,
    liveAvail = null,
    operatorProhibitedItems = [],
    dbClient = supabase
} = {}) {
    const fallbackMap = cache?.adicionais instanceof Map ? cache.adicionais : new Map();
    if (!cache || !liveAvail) {
        if (Array.isArray(operatorProhibitedItems) && operatorProhibitedItems.length > 0 && fallbackMap.size > 0) {
            return {
                effectivePassosMap: applyLiveDisponibilityToPassosMap(fallbackMap, null, {
                    mutate: false,
                    operatorProhibitedItems
                }).passosMap
            };
        }
        return { effectivePassosMap: fallbackMap };
    }

    const syncProductsListInPlace = (prodList) => {
        if (liveAvail.productDegraded || !Array.isArray(prodList)) return;
        for (const p of prodList) {
            if (!p || typeof p !== 'object') continue;
            const pUuid = cleanGastrofoodUuid(String(p.id || '').split('_')[0]);
            if (!pUuid || !liveAvail.checkedProductSet?.has(pUuid)) continue;
            if (!liveAvail.availableProductSet.has(pUuid)) {
                if (p.ativo !== false) {
                    p.ativo = false;
                    p._pausedByLiveDisponibility = true;
                }
            } else if (p._pausedByLiveDisponibility === true && liveAvail.fromLiveApi) {
                p.ativo = true;
                delete p._pausedByLiveDisponibility;
            }
        }
    };

    syncProductsListInPlace(cache.produtos);

    const rawPassosMap = cache.adicionais instanceof Map ? cache.adicionais : new Map();
    const mapRes = applyLiveDisponibilityToPassosMap(
        rawPassosMap,
        !liveAvail.productDegraded ? liveAvail.availableProductSet : null,
        {
            mutate: true,
            restoreReactivated: Boolean(liveAvail.fromLiveApi && !liveAvail.productDegraded),
            operatorProhibitedItems
        }
    );

    if (tenantId && !liveAvail.productDegraded) {
        for (const [key, otherCache] of cardapioInMemoryCache.entries()) {
            if (!otherCache || otherCache === cache || !String(key).startsWith(`${tenantId}_`)) continue;
            syncProductsListInPlace(otherCache.produtos);
            if (otherCache.adicionais instanceof Map) {
                applyLiveDisponibilityToPassosMap(otherCache.adicionais, liveAvail.availableProductSet, {
                    mutate: true,
                    restoreReactivated: Boolean(liveAvail.fromLiveApi)
                });
            }
        }
    }

    if (tenantId && dbClient && !liveAvail.productDegraded) {
        if (Array.isArray(liveAvail.unavailableDbProductIds) && liveAvail.unavailableDbProductIds.length > 0) {
            try {
                const qProd = dbClient
                    .from('cardapio_produtos')
                    .update({ ativo: false })
                    .eq('tenant_id', tenantId);
                if (typeof qProd?.in === 'function') {
                    Promise.resolve(qProd.in('id', liveAvail.unavailableDbProductIds)).catch((err) => {
                        console.warn('[AutomationWorker - LiveCatalogRadar] Aviso no self-heal de cardapio_produtos:', err?.message || err);
                    });
                }
            } catch (_) {}
        }
        if (Array.isArray(liveAvail.unavailableDbOptionIds) && liveAvail.unavailableDbOptionIds.length > 0) {
            try {
                const qOpt = dbClient
                    .from('cardapio_opcoes')
                    .update({ ativo: false })
                    .eq('tenant_id', tenantId);
                if (typeof qOpt?.in === 'function') {
                    Promise.resolve(qOpt.in('produto_opcao_id', liveAvail.unavailableDbOptionIds)).catch((err) => {
                        console.warn('[AutomationWorker - LiveCatalogRadar] Aviso no self-heal de cardapio_opcoes:', err?.message || err);
                    });
                }
            } catch (_) {}
        }
        if (liveAvail.fromLiveApi && Array.isArray(liveAvail.reactivatedDbOptionIds) && liveAvail.reactivatedDbOptionIds.length > 0) {
            try {
                const qReact = dbClient
                    .from('cardapio_opcoes')
                    .update({ ativo: true })
                    .eq('tenant_id', tenantId);
                if (typeof qReact?.in === 'function') {
                    Promise.resolve(qReact.in('produto_opcao_id', liveAvail.reactivatedDbOptionIds)).catch(() => {});
                }
            } catch (_) {}
        }
    }

    return { effectivePassosMap: mapRes.passosMap };
}

async function getOrUpdateCardapioCache(tenantId, companySettings, botSettings, { bypassPromoCache = false, db = supabase } = {}) {
    const cache = await getOrUpdateCardapioCacheBase(tenantId, companySettings, botSettings, { db });
    return ensureGastrofoodPromoOverlay(tenantId, companySettings, cache, { bypassCache: bypassPromoCache });
}

/**
 * Força a atualização AO VIVO das promoções do tenant (lote com bypass de cache + verificação por UUID de produto),
 * reaplicando o overlay imediatamente em todos os caches de cardápio em memória do tenant. Nunca lança erro.
 */
async function refreshGastrofoodPromotionsLive(tenantId, companySettings, { productIds = [] } = {}) {
    const verifiedAt = new Date().toISOString();
    if (!resolveGastrofoodStoreId(companySettings)) {
        return { batch: null, productChecks: [], verifiedAt, skipped: true };
    }
    const batch = await fetchGastrofoodActivePromotions(companySettings, {
        tenantId,
        bypassCache: true,
        logFn: logGastrofoodCall,
        defaultToken: GASTROFOOD_DEFAULT_TOKEN
    });
    const productChecks = [];
    for (const pid of [...new Set((productIds || []).filter(Boolean))].slice(0, 3)) {
        const check = await fetchGastrofoodActivePromotions(companySettings, {
            tenantId,
            productId: pid,
            logFn: logGastrofoodCall,
            defaultToken: GASTROFOOD_DEFAULT_TOKEN
        });
        productChecks.push({ ...check, productId: check.productId || extractGastrofoodProductUuidFromUrlOrText(pid) || pid });
    }
    const latestRecord = gastrofoodCache.getPromotions(tenantId);
    const promoResult = latestRecord
        ? { promoMap: latestRecord.map, version: latestRecord.version, source: batch?.source || 'live' }
        : batch;
    reapplyKnownPromotionsToTenantCaches(tenantId, promoResult);
    return { batch, productChecks, verifiedAt, skipped: false };
}

async function getOrUpdateCardapioCacheBase(tenantId, companySettings, botSettings, { db = supabase } = {}) {
    return tenantStorage.run(tenantId, async () => {
        const now = Date.now();
        const configuredMenuLink = String(companySettings?.link_cardapio || '').trim();
        if (!configuredMenuLink) {
            return {
                produtos: [],
                grupos: [],
                adicionais: new Map(),
                timestamp: now,
                origem: 'sem_link_cardapio'
            };
        }

        const cacheKey = tenantId + '_' + (botSettings?.id || 'default');
        let cache = cardapioInMemoryCache.get(cacheKey);
        const previousValidCache = (cache && cache.produtos && cache.produtos.length > 0) ? cache : null;
        
        const NEGATIVE_CACHE_TTL = 15 * 60 * 1000; // 15 minutos para cache de cardápio vazio (evita sobrecarga repetitiva da Gastrofood)
        if (cache) {
            const isNegative = cache.origem === 'vazio';
            const effectiveTtl = isNegative ? NEGATIVE_CACHE_TTL : CACHE_TTL;
            if (now - cache.timestamp < effectiveTtl) {
                console.log(`[CardapioCache] Cache HIT para a chave ${cacheKey} (origem: ${cache.origem})`);
                return cache;
            }
        }
    
    const cardapioOrigem = (botSettings && botSettings.cardapio_origem) || 'supabase';
    const cardapioUrl = (botSettings && botSettings.cardapio_json_url) || companySettings.cardapio_json_url || CARDAPIO_DEFAULT_URL;
    const cardapioToken = (botSettings && botSettings.cardapio_json_token) || companySettings.cardapio_json_token || GASTROFOOD_DEFAULT_TOKEN;
    const cardapioPayload = (botSettings && botSettings.cardapio_json_payload) || companySettings.cardapio_json_payload || DEFAULT_CARDAPIO_PAYLOAD;

    // Regra dos 60 minutos (1 Hora) com Cache Persistente: se a última consulta foi realizada há menos de 60 minutos,
    // forçamos a origem efetiva para 'supabase' para proteger e não sobrecarregar a infraestrutura da Gastrofood.
    let effectiveCardapioOrigem = cardapioOrigem;
    const isRecent = gastrofoodCache.isCardapioRecent(tenantId, 60 * 60 * 1000);
    const lastSyncTimeStr = companySettings.last_cardapio_sync_time;
    const isSettingsRecent = lastSyncTimeStr && (now - new Date(lastSyncTimeStr).getTime() < 60 * 60 * 1000);

    if (cardapioOrigem === 'api' && (isRecent || isSettingsRecent)) {
        const remainingMinutes = gastrofoodCache.getMinutesUntilNextAllowedSync(tenantId, 60 * 60 * 1000);
        console.log(`[CardapioCache] ⏳ Pulando consulta externa da API para o tenant ${tenantId}. Cardápio consultado há menos de 60m (próxima liberação em ~${remainingMinutes}m). Carregando dados locais para poupar Gastrofood.`);
        effectiveCardapioOrigem = 'supabase';
    }

    console.log(`[CardapioCache] Cache MISS para a chave ${cacheKey}. Origem configurada: ${cardapioOrigem}. Origem efetiva: ${effectiveCardapioOrigem}`);

    let apiAttempted = false;

    // Se origem for 'supabase', tenta primeiro carregar do Supabase (incluindo passos e subitens pré-carregados)
    if (effectiveCardapioOrigem === 'supabase') {
        try {
            console.log(`[CardapioCache] Buscando do Supabase para o tenant ${tenantId}...`);
            const dbProdutos = await fetchAllTenantRows('cardapio_produtos', '*', tenantId, { onlyActive: true, db });
                
            if (dbProdutos && dbProdutos.length > 0) {
                const [dbGrupos, passosMap] = await Promise.all([
                    fetchAllTenantRows('cardapio_grupos', '*', tenantId, { onlyActive: true, db }),
                    loadTenantPassosMap(tenantId, { db })
                ]);
                    
                cache = {
                    produtos: seedGastrofoodBasePrices(dbProdutos),
                    grupos: dbGrupos || [],
                    adicionais: passosMap,
                    timestamp: now,
                    origem: 'supabase'
                };
                cardapioInMemoryCache.set(cacheKey, cache);

                if (passosMap.size === 0 && companySettings?.cardapio_json_url) {
                    autoHealAndIndexCardapio(tenantId, companySettings, {
                        grupos: dbGrupos || [],
                        produtos: dbProdutos
                    }).catch(err => {
                        console.error(`[CardapioCache - AutoHealing] Falha ao popular passos em background para ${tenantId}:`, err.message);
                    });
                }

                return cache;
            }
        } catch (dbErr) {
            console.error(`[CardapioCache] Erro ao carregar cardápio do Supabase para o tenant ${tenantId}:`, dbErr);
        }
    }

    // Se a origem for 'api' OU se a busca do Supabase retornou vazia, tenta API externa
    if (effectiveCardapioOrigem === 'api' || !cache) {
        apiAttempted = true;
        if (cardapioUrl) {
            try {
                console.log(`[CardapioCache - API] Buscando cardápio da API externa. URL: ${cardapioUrl}`);
                let bodyObj = {};
                if (cardapioPayload) {
                    try {
                        bodyObj = typeof cardapioPayload === 'string' ? JSON.parse(cardapioPayload) : cardapioPayload;
                    } catch (e) {
                        bodyObj = { AGuidEstab: cardapioPayload };
                    }
                }
                bodyObj = injectStoreId(bodyObj, companySettings?.gfood_store_id || companySettings?.gfood_guid || companySettings?.gastrofood_store_id || companySettings?.id_gastro_food);
                
                const headers = { 'Content-Type': 'application/json' };
                if (cardapioToken) {
                    headers['Authorization'] = cardapioToken.startsWith('Bearer ') ? cardapioToken : `Bearer ${cardapioToken}`;
                }

                let apiResponse = null;
                const maxApiRetries = 2;

                for (let attempt = 1; attempt <= maxApiRetries; attempt++) {
                    try {
                        logGastrofoodCall({
                            direction: 'request',
                            action: 'Consultar Cardápio',
                            method: 'POST',
                            url: cardapioUrl,
                            payload: bodyObj
                        });

                        const res = await fetch(cardapioUrl, {
                            method: 'POST',
                            headers,
                            body: JSON.stringify(bodyObj),
                            signal: AbortSignal.timeout(20000)
                        });

                        if (res.ok) {
                            const parsed = await res.json();
                            const { produtos: produtosCheck } = extractGastrofoodProductsAndGroups(parsed);

                            if (produtosCheck.length > 0) {
                                apiResponse = parsed;
                                logGastrofoodCall({
                                    direction: 'response',
                                    action: 'Consultar Cardápio',
                                    method: 'POST',
                                    url: cardapioUrl,
                                    status: res.status,
                                    response: parsed
                                });
                                break;
                            }

                            apiResponse = parsed;
                            logGastrofoodCall({
                                direction: 'response',
                                action: 'Consultar Cardápio (0 produtos)',
                                method: 'POST',
                                url: cardapioUrl,
                                status: res.status,
                                response: parsed
                            });

                            const altId = companySettings?.gfood_guid || companySettings?.gfood_store_id;
                            if (attempt === 1 && altId && bodyObj.AGuidEstab !== altId && bodyObj.AIdStore !== altId) {
                                bodyObj = injectStoreId(bodyObj, altId);
                                console.log(`[CardapioCache - Gastrofood] Cardápio retornou 0 produtos. Re-tentando 1 vez em 2s com identificador alternativo (${altId})...`);
                                await new Promise(r => setTimeout(r, 2000));
                                continue;
                            }

                            console.log(`[CardapioCache - Gastrofood] Cardápio retornou 0 produtos no ERP nuvem para tenant ${tenantId} (estado esperado para estabelecimento sem itens ativos no Gastrofood). Fallback mantido.`);
                            break;
                        } else {
                            const errText = await res.text();
                            logGastrofoodCall({
                                direction: 'error',
                                action: 'Consultar Cardápio',
                                method: 'POST',
                                url: cardapioUrl,
                                status: res.status,
                                error: errText
                            });
                            if (attempt < maxApiRetries) {
                                await new Promise(r => setTimeout(r, 1200));
                            }
                        }
                    } catch (fetchErr) {
                        console.warn(`[Gastrofood API] Aviso de rede na tentativa ${attempt}/${maxApiRetries}:`, fetchErr.message);
                        if (attempt < maxApiRetries) {
                            await new Promise(r => setTimeout(r, 1200));
                        }
                    }
                }
                
                if (apiResponse) {
                    const { produtos: apiProdutos, grupos: apiGrupos } = extractGastrofoodProductsAndGroups(apiResponse);
                    
                    if (apiProdutos.length > 0) {
                        const mappedGrupos = apiGrupos.map((g, idx) => {
                            const groupKeep = shouldKeepCatalogGroup(g);
                            return {
                                id: String(g.id || g.code || g.Id || g.Code || g.IdGrupo || idx),
                                tenant_id: tenantId,
                                descricao: g.description || g.descricao || g.Description || g.Descricao || g.Nome || g.nome || '',
                                ordem: idx,
                                ativo: groupKeep,
                                ...(g.TipoGrupo !== undefined ? { TipoGrupo: g.TipoGrupo } : {}),
                                ...(g.Status !== undefined ? { Status: g.Status } : {}),
                                ...(g.MostrarDelivery !== undefined ? { MostrarDelivery: g.MostrarDelivery } : {}),
                                ...(g.TemProduto !== undefined ? { TemProduto: g.TemProduto } : {}),
                                ...(g.delivery !== undefined ? { delivery: g.delivery } : {})
                            };
                        });
                        const mappedGroupById = new Map(mappedGrupos.map(g => [String(g.id), g]));

                        const mappedProdutos = apiProdutos.map(p => {
                            const gid = String(p.groupId || p.grupo_id || p.GrupoId || p.grupoId || p.FkGrupo?.IdGrupo || '').trim() || null;
                            const parentGrp = gid ? mappedGroupById.get(gid) : (p.FkGrupo || null);
                            const rawStatus = p.Status ?? p.status;
                            const statusActive = rawStatus === undefined || rawStatus === null || rawStatus === '' || Number(rawStatus) === 1;
                            const deliveryActive = p.delivery !== false && p.Delivery !== false && p.MostrarDelivery !== false && p.mostrar_delivery !== false;
                            const groupActive = !parentGrp || shouldKeepCatalogGroup(parentGrp);
                            const isProdActive =
                                p.active !== false &&
                                p.ativo !== false &&
                                p.Active !== false &&
                                p.Ativo !== false &&
                                statusActive &&
                                deliveryActive &&
                                groupActive;
                            return {
                                id: String(p.id || p.code || p.Id || p.Code || p.IdProduto || p.codigo || ''),
                                tenant_id: tenantId,
                                grupo_id: gid,
                                codigo: String(p.code || p.codigo || p.Codigo || '').trim() || null,
                                codigo_pdv: String(p.externalCode || p.codigoPdv || p.CodigoPdv || '').trim() || null,
                                name: p.name || p.nome || p.Name || p.descricao || p.Descricao || p.description || '',
                                description: p.description || p.descricao || p.Description || null,
                                price: Number(p.price || p.preco || p.Price || p.Preco || p.valor || 0),
                                image: p.image || p.imagem || p.Image || p.Imagem || null,
                                ativo: isProdActive,
                                ...(rawStatus !== undefined ? { Status: Number(rawStatus) } : {}),
                                ...(p.MostrarDelivery !== undefined ? { MostrarDelivery: p.MostrarDelivery } : {}),
                                ...(p.delivery !== undefined ? { delivery: p.delivery } : {})
                            };
                        });

                        const passosMap = await loadTenantPassosMap(tenantId);
                        
                        cache = {
                            produtos: seedGastrofoodBasePrices(mappedProdutos),
                            grupos: mappedGrupos,
                            adicionais: passosMap,
                            timestamp: now,
                            origem: cardapioOrigem === 'api' ? 'api_direta' : 'api_fallback'
                        };
                        cardapioInMemoryCache.set(cacheKey, cache);
                        
                        const updatedSettings = {
                            ...companySettings,
                            last_cardapio_sync_time: new Date().toISOString()
                        };
                        supabase
                            .from('companies')
                            .update({ settings: updatedSettings })
                            .eq('id', tenantId)
                            .then(({ error: errUp }) => {
                                if (errUp) {
                                    console.error(`[CardapioCache - SyncTime] Erro ao atualizar settings da empresa ${tenantId}:`, errUp.message);
                                } else {
                                    console.log(`[CardapioCache - SyncTime] settings.last_cardapio_sync_time atualizada com sucesso para ${tenantId}.`);
                                    companySettings.last_cardapio_sync_time = updatedSettings.last_cardapio_sync_time;
                                }
                                gastrofoodCache.markCardapioSynced(tenantId);
                            });
                        
                        autoHealAndIndexCardapio(tenantId, companySettings, {
                            grupos: mappedGrupos,
                            produtos: mappedProdutos
                        }).catch(err => {
                            console.error(`[CardapioCache - AutoHealing] Falha no background sync para o tenant ${tenantId}:`, err);
                        });
                        
                        return cache;
                    }
                }
            } catch (apiErr) {
                console.error(`[CardapioCache - API] Erro ao consultar API externa para a chave ${cacheKey}:`, apiErr);
                logGastrofoodCall({
                    direction: 'error',
                    action: 'Consultar Cardápio',
                    method: 'POST',
                    url: cardapioUrl,
                    error: apiErr.message
                });
            }
        }
    }

    // Fallback de Resiliência: se a API foi consultada mas falhou ou retornou 0 produtos:
    if (apiAttempted && !cache) {
        if (previousValidCache) {
            previousValidCache.timestamp = now;
            previousValidCache.origem = 'stale_while_revalidate';
            cardapioInMemoryCache.set(cacheKey, previousValidCache);
            console.log(`[CardapioCache - Resiliência Stale] API Gastrofood retornou 0 produtos temporariamente. Preservando último cardápio válido em cache (${previousValidCache.produtos.length} produtos) para não interromper atendimento.`);
            return previousValidCache;
        }

        // 2. Fallback para o Supabase local
        try {
            console.log(`[CardapioCache - Fallback Resiliência] API não retornou produtos válidos. Tentando resgatar cardápio do Supabase local...`);
            const dbProdutos = await fetchAllTenantRows('cardapio_produtos', '*', tenantId, { onlyActive: true, db });
                
            if (dbProdutos && dbProdutos.length > 0) {
                const [dbGrupos, passosMap] = await Promise.all([
                    fetchAllTenantRows('cardapio_grupos', '*', tenantId, { onlyActive: true, db }),
                    loadTenantPassosMap(tenantId, { db })
                ]);
                    
                cache = {
                    produtos: seedGastrofoodBasePrices(dbProdutos),
                    grupos: dbGrupos || [],
                    adicionais: passosMap,
                    timestamp: now,
                    origem: 'supabase_fallback'
                };
                cardapioInMemoryCache.set(cacheKey, cache);
                gastrofoodCache.markCardapioSynced(tenantId);
                console.log(`[CardapioCache - Fallback Resiliência] Cardápio local do Supabase carregado com sucesso (${dbProdutos.length} produtos). Proteção de cache ativada para mitigar intermitência da API Gastrofood.`);
                return cache;
            }
        } catch (dbErr) {
            console.error(`[CardapioCache - Fallback Resiliência] Erro ao carregar cardápio do Supabase fallback:`, dbErr);
        }
    }
    
    const emptyCache = {
        produtos: [],
        grupos: [],
        adicionais: new Map(),
        timestamp: now,
        origem: 'vazio'
    };
    cardapioInMemoryCache.set(cacheKey, emptyCache);
    return emptyCache;
    });
}

const ZERO_VALUE_EXCEPTIONS = [
    'catchup', 'ketchup', 'guardanapo', 'molho', 'maionese', 
    'mostarda', 'barbecue', 'brinde', 'cortesia', 'adicional', 
    'sachê', 'sache', 'canudo', 'talher', 'limão', 'limao', 'gelo', 'copo'
];

function isLegitimateZeroValueItem(name, description) {
    const text = `${name || ''} ${description || ''}`.toLowerCase();
    return ZERO_VALUE_EXCEPTIONS.some(term => text.includes(term));
}

const activeAutoHealingTenants = new Set();

async function autoHealAndIndexCardapio(tenantId, companySettings, data) {
    return tenantStorage.run(tenantId, async () => {
    if (activeAutoHealingTenants.has(tenantId)) {
        console.log(`[AutoHealing] Sincronização já está em andamento para o tenant ${tenantId}. Ignorando chamada concorrente.`);
        return;
    }
    activeAutoHealingTenants.add(tenantId);

    try {
        console.log(`[AutoHealing - Background Sync] Iniciando sincronização do cardápio para o tenant ${tenantId}...`);
    
    const { grupos, produtos } = data;
    if (!produtos || produtos.length === 0) {
        console.warn(`[AutoHealing] Nenhum produto para sincronizar.`);
        return;
    }
    
    // 1. Salvar os grupos no Supabase (apenas colunas do schema cardapio_grupos)
    if (grupos && grupos.length > 0) {
        console.log(`[AutoHealing] Salvando ${grupos.length} grupos no Supabase...`);
        const gruposUpsertRows = grupos.map((g, idx) => ({
            id: String(g.id),
            tenant_id: tenantId,
            descricao: g.descricao || '',
            ordem: g.ordem ?? idx,
            ativo: shouldKeepCatalogGroup(g)
        }));
        const { error: errG } = await supabase
            .from('cardapio_grupos')
            .upsert(gruposUpsertRows, { onConflict: 'tenant_id,id' });
        if (errG) {
            console.error(`[AutoHealing] Erro ao salvar grupos no Supabase:`, errG);
        }
    }
    
    // 2. Salvar produtos ativos no Supabase ANTES dos passos (preservando itens preço=0 que têm passos para evitar erro de Foreign Key)
    const produtosUpsertRows = produtos.map(p => {
        // `price` persiste SEMPRE o preço BASE (preco_original), mesmo que o objeto em memória esteja com overlay de promoção.
        const basePrice = Number(p.preco_original ?? p.price ?? p.Preco ?? p.preco ?? 0) || 0;
        return {
            id: String(p.id),
            tenant_id: tenantId,
            grupo_id: p.grupo_id || null,
            codigo: p.codigo ? String(p.codigo).trim() : null,
            codigo_pdv: p.codigo_pdv ? String(p.codigo_pdv).trim() : null,
            name: p.name || 'Produto',
            description: p.description ?? null,
            price: basePrice,
            image: p.image ?? null,
            ativo: p.ativo !== false,
            ...(arePromoColumnsAvailable() ? { preco_original: basePrice } : {})
        };
    });

    console.log(`[AutoHealing] Salvando/atualizando ${produtosUpsertRows.length} produtos base no Supabase antes da sincronização de passos...`);
    let { error: errP } = await supabase
        .from('cardapio_produtos')
        .upsert(produtosUpsertRows, { onConflict: 'tenant_id,id' });
    if (errP && isMissingColumnError(errP)) {
        markPromoColumnsUnavailable();
        const legacyRows = produtosUpsertRows.map(({ preco_original, ...rest }) => rest);
        ({ error: errP } = await supabase
            .from('cardapio_produtos')
            .upsert(legacyRows, { onConflict: 'tenant_id,id' }));
    }
    if (errP) {
        console.error(`[AutoHealing] Erro ao salvar produtos no Supabase:`, errP.message);
    }
    
    // 3. Sincronizar os adicionais (passos e opções) em background de forma suave
    const cardapioUrl = companySettings?.cardapio_json_url;
    const cardapioToken = companySettings?.cardapio_json_token || GASTROFOOD_DEFAULT_TOKEN;
    
    if (cardapioUrl && cardapioToken) {
        console.log(`[AutoHealing] Sincronizando adicionais/passos para os produtos (Deduplicação BD + Cache)...`);

        await gastrofoodCache.initTenantFromDatabase(tenantId, supabase);
        const existingPassoRows = await fetchAllTenantRows('cardapio_passos', 'id, produto_id, ativo', tenantId);
        const produtosComRegistroPasso = new Set((existingPassoRows || []).map(r => r.produto_id).filter(Boolean));

        const productsToSync = [];
        for (const product of produtos) {
            const normId = gastrofoodCache.normalizeId(product.id);
            if (!normId) continue;
            const hasDbStepRecord = produtosComRegistroPasso.has(product.id);
            if (!hasDbStepRecord || !gastrofoodCache.isProductStepsSynced(tenantId, normId)) {
                productsToSync.push(product);
            }
        }

        // Prioriza produtos de preço R$ 0,00 para decidir imediatamente quais possuem opções reais vs dummies
        productsToSync.sort((a, b) => Number(a.price || 0) - Number(b.price || 0));

        if (productsToSync.length === 0) {
            console.log(`[AutoHealing] 🛡️ Deduplicação Gastrofood: Todos os ${produtos.length} produtos do tenant ${tenantId} já possuem passos verificados no BD/cache.`);
        } else {
            const MAX_NEW_PRODUCTS_PER_CYCLE = 60;
            const finalProductsToSync = productsToSync.slice(0, MAX_NEW_PRODUCTS_PER_CYCLE);
            console.log(`[AutoHealing] Produtos totais: ${produtos.length}. Pendentes de passos no BD: ${productsToSync.length}. Processando lote seguro de ${finalProductsToSync.length} neste ciclo...`);

            let syncedPassosCount = 0;
            for (let i = 0; i < finalProductsToSync.length; i++) {
                const product = finalProductsToSync[i];
                if (i > 0) await new Promise(resolve => setTimeout(resolve, 600));
                try {
                    const passos = await fetchAndPersistProductStepsJIT(tenantId, companySettings, product, null, { logCalls: false });
                    if (passos.length > 0) syncedPassosCount++;
                } catch (stepErr) {
                    console.warn(`[AutoHealing] Aviso ao sincronizar passos de ${product.name}:`, stepErr.message);
                }
            }

            if (syncedPassosCount > 0) {
                for (const key of cardapioInMemoryCache.keys()) {
                    if (key.startsWith(`${tenantId}_`)) {
                        cardapioInMemoryCache.delete(key);
                    }
                }
            }
        }
    }
    
    // 4. Sincronizar com RAG (Vetorização completa com passos, regras QtdFree e subitens)
    try {
        console.log(`[AutoHealing - RAG] Vetorizando o cardápio completo para RAG...`);
        const docName = 'cardapio_digital_auto_healed.txt';
        
        const headerLink = String(companySettings.link_cardapio || '').trim();
        let cardapioText = `${headerLink ? `LINK DO CARDÁPIO DIGITAL: ${headerLink}\n\n` : ''}=== MENU DE PRODUTOS COMPLETO ===\n\n`;
        
        const passosByProduto = await loadTenantPassosMap(tenantId);
        const latestProdutos = await fetchAllTenantRows('cardapio_produtos', '*', tenantId, { onlyActive: true });
        const sourceProdutos = latestProdutos.length > 0 ? latestProdutos : produtos;
        // Overlay de promoções conhecido do tenant (BnProduto.PrecoPromocao) para o texto RAG "De R$ X por R$ Y".
        const knownPromoRecord = gastrofoodCache.getPromotions(tenantId);
        if (knownPromoRecord?.map instanceof Map && latestProdutos.length > 0) {
            seedGastrofoodBasePrices(latestProdutos);
            applyGastrofoodPromotionOverlayToCache({ produtos: latestProdutos }, { promoMap: knownPromoRecord.map, version: knownPromoRecord.version });
        }
        const validProdutos = sourceProdutos.filter(p => shouldKeepCatalogProduct(p, passosByProduto.get(p.id) || []));

        const formatProductRAG = (p) => {
            const productSteps = passosByProduto.get(p.id) || [];
            const minDisplayPrice = computeProductMinDisplayPrice(p, productSteps);
            const basePrice = parseFloat(p.price || 0);

            let itemStr = `${p.name.toUpperCase()}\n`;
            if (p.description) {
                itemStr += `Descrição: ${p.description}\n`;
            }
            itemStr += formatGastrofoodRagPriceLine(p, minDisplayPrice);
            
            if (productSteps.length > 0) {
                itemStr += `Opções, Sabores e Adicionais:\n`;
                for (const st of productSteps) {
                    if (st.opcoes && st.opcoes.length > 0) {
                        const ruleTags = [];
                        if (st.obrigatorio || Number(st.qtd_min || 0) > 0) ruleTags.push('OBRIGATÓRIO');
                        if (Number(st.qtd_free || 0) > 0) ruleTags.push(`${st.qtd_free} grátis`);
                        const tagSuffix = ruleTags.length > 0 ? ` (${ruleTags.join(', ')})` : '';
                        for (const op of st.opcoes) {
                            const addPrice = Number(op.preco || 0);
                            const priceTag = addPrice > 0 ? ` (${basePrice === 0 ? 'R$' : '+R$'} ${addPrice.toFixed(2).replace('.', ',')})` : '';
                            itemStr += `  - [${st.pergunta || st.sub_titulo}${tagSuffix}] ${op.descricao}${priceTag}\n`;
                        }
                    }
                }
            }
            itemStr += `\n`;
            return itemStr;
        };

        const produtosAtivos = validProdutos.filter(p => p.ativo !== false);
        const gruposAtivos = grupos ? grupos.filter(g => g.ativo !== false) : [];
        
        if (gruposAtivos.length > 0) {
            for (const cat of gruposAtivos) {
                const catProducts = produtosAtivos.filter(p => p.grupo_id === cat.id);
                if (catProducts.length === 0) continue;
                
                let catHeader = `CATEGORIA: ${cat.descricao.toUpperCase()}`;
                const descLower = (cat.descricao || '').toLowerCase();
                if (descLower.includes('refei') || descLower.includes('prato') || descLower.includes('almo')) {
                    catHeader += ` (MARMITAS / MARMITEX / ALMOÇO / PRATOS EXECUTIVOS / PRATOS FEITOS NO DELIVERY)`;
                }
                cardapioText += `${catHeader}\n`;
                cardapioText += `------------------------------------------------\n`;
                for (const p of catProducts) {
                    cardapioText += formatProductRAG(p);
                }
                cardapioText += `\n`;
            }
        } else {
            cardapioText += `PRODUTOS:\n`;
            for (const p of produtosAtivos) {
                cardapioText += formatProductRAG(p);
            }
        }
        
        const contentHash = computeNormalizedHash(cardapioText);

        // Verifica se já existe documento RAG 2.0 pronto com o mesmo hash e chunks válidos para evitar pico de CPU (ONNX)
        const { data: oldDocs } = await supabase
            .from('knowledge_documents')
            .select('id, name, status, content_hash, metadata')
            .eq('tenant_id', tenantId)
            .in('name', [docName, 'cardapio_burguer_plus.txt', 'Cardapio Dixital Texto.txt']);

        const alreadyUpToDate = Array.isArray(oldDocs) && oldDocs.length === 1 &&
            oldDocs[0].name === docName &&
            oldDocs[0].status === 'ready' &&
            oldDocs[0].metadata?.rag_version === '2.0' &&
            Number(oldDocs[0].metadata?.chunks_total || 0) > 0 &&
            (oldDocs[0].content_hash === contentHash || Number(oldDocs[0].metadata?.size) === cardapioText.length);

        if (alreadyUpToDate) {
            console.log(`[AutoHealing - RAG] Cardápio inalterado (${cardapioText.length} bytes). Mantendo vetorização RAG 2.0 existente.`);
        } else {
            if (oldDocs && oldDocs.length > 0) {
                const docIds = oldDocs.map(d => d.id);
                await supabase.from('knowledge_chunks').delete().in('document_id', docIds);
                await supabase.from('knowledge_documents').delete().in('id', docIds);
            }

            const chunks = semanticChunkDocument(cardapioText, {
                documentName: docName,
                category: 'Cardápio & Produtos',
                maxWords: 120
            });
            
            // Insere novo documento
            const { data: docData, error: docError } = await supabase
                .from('knowledge_documents')
                .insert([{
                    tenant_id: tenantId,
                    name: docName,
                    type: 'text/plain',
                    status: 'processing',
                    content_hash: contentHash,
                    metadata: {
                        size: cardapioText.length,
                        category: 'Cardápio & Produtos',
                        content_hash: contentHash,
                        source: 'gastrofood_auto_heal',
                        rag_version: '2.0',
                        chunks_total: chunks.length,
                        chunks_processed: 0,
                        current_status: 'Vetorizando cardápio por produto...'
                    }
                }])
                .select('*')
                .single();
                
            if (docError) throw docError;
            const documentId = docData.id;
            
            const transformer = await LocalEmbeddingsPipeline.getInstance();
            const dbChunks = [];
            
            for (let i = 0; i < chunks.length; i++) {
                const ch = chunks[i];
                if (!ch.content || ch.content.trim().length < 5) continue;
                
                // Cede o Event Loop a cada chunk para não bloquear heartbeats do Baileys nem requisições HTTP na VPS de 2 vCPUs
                await new Promise(r => setTimeout(r, 25));
                const output = await transformer(ch.embeddingText || ch.content, { pooling: 'mean', normalize: true });
                const embeddingVector = Array.from(output.data);
                
                dbChunks.push({
                    document_id: documentId,
                    tenant_id: tenantId,
                    content: ch.content,
                    embedding: embeddingVector,
                    chunk_index: i,
                    metadata: {
                        document_name: docName,
                        section_title: ch.sectionTitle,
                        category: 'Cardápio & Produtos',
                        chunk_hash: ch.chunkHash,
                        word_count: ch.wordCount,
                        source: 'gastrofood_auto_heal',
                        rag_version: '2.0'
                    }
                });

                if (dbChunks.length >= 100) {
                    await supabase.from('knowledge_chunks').insert([...dbChunks]);
                    dbChunks.length = 0;
                }
            }
            
            if (dbChunks.length > 0) {
                await supabase.from('knowledge_chunks').insert(dbChunks);
            }
            
            await supabase
                .from('knowledge_documents')
                .update({
                    status: 'ready',
                    content_hash: contentHash,
                    metadata: {
                        size: cardapioText.length,
                        category: 'Cardápio & Produtos',
                        content_hash: contentHash,
                        source: 'gastrofood_auto_heal',
                        rag_version: '2.0',
                        chunks_total: chunks.length,
                        chunks_processed: chunks.length,
                        last_update: new Date().toISOString(),
                        current_status: 'Concluído com sucesso!'
                    }
                })
                .eq('id', documentId);
                
            console.log(`[AutoHealing - RAG] Sincronização e vetorização RAG 2.0 finalizadas (${chunks.length} chunks semânticos)!`);
        }
        
    } catch (ragErr) {
        console.error(`[AutoHealing - RAG] Erro ao vetorizar cardápio para RAG:`, ragErr);
    }
    } catch (outerErr) {
        console.error(`[AutoHealing] Erro crítico na sincronização do cardápio para o tenant ${tenantId}:`, outerErr);
    } finally {
        activeAutoHealingTenants.delete(tenantId);
    }
    });
}

async function getCoordsFromAddress(cep, street, number, city, state) {
    let latitude = '';
    let longitude = '';
    const cleanCep = String(cep || '').replace(/\D/g, '');
    
    if (cleanCep.length === 8) {
        // 1. Tentar AwesomeAPI
        try {
            const res = await fetch(`https://cep.awesomeapi.com.br/json/${cleanCep}`);
            if (res.ok) {
                const data = await res.json();
                if (data && !data.erro) {
                    latitude = String(data.lat || '');
                    longitude = String(data.lng || '');
                    console.log(`[Coords Lookup] Coordenadas obtidas da AwesomeAPI para o CEP ${cleanCep}: ${latitude}, ${longitude}`);
                }
            }
        } catch (e) {
            console.warn('[Coords Lookup] Erro ao buscar na AwesomeAPI:', e);
        }
        
        // 2. Se AwesomeAPI falhar, tentar Nominatim pelo CEP
        if (!latitude && !longitude) {
            try {
                const res = await fetch(`https://nominatim.openstreetmap.org/search?postalcode=${cleanCep}&country=Brazil&format=json`, {
                    headers: { 'User-Agent': 'ChatBoot/1.0' }
                });
                if (res.ok) {
                    const data = await res.json();
                    if (data && data.length > 0) {
                        latitude = String(data[0].lat || '');
                        longitude = String(data[0].lon || '');
                        console.log(`[Coords Lookup] Coordenadas obtidas do Nominatim via CEP ${cleanCep}: ${latitude}, ${longitude}`);
                    }
                }
            } catch (e) {
                console.warn('[Coords Lookup] Erro ao buscar CEP no Nominatim:', e);
            }
        }
    }
    
    // 3. Se ainda não tiver latitude/longitude e tivermos rua e cidade, tentar busca por endereço no Nominatim
    if (!latitude && !longitude && street && city) {
        try {
            const queryStr = `${street}, ${number || ''}, ${city}, ${state || ''}, Brazil`;
            const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(queryStr)}`, {
                headers: { 'User-Agent': 'ChatBoot/1.0' }
            });
            if (res.ok) {
                const data = await res.json();
                if (data && data.length > 0) {
                    latitude = String(data[0].lat || '');
                    longitude = String(data[0].lon || '');
                    console.log(`[Coords Lookup] Coordenadas obtidas do Nominatim via Endereço: ${latitude}, ${longitude}`);
                }
            }
        } catch (e) {
            console.warn('[Coords Lookup] Erro ao buscar endereço no Nominatim:', e);
        }
    }
    
    return { latitude, longitude };
}

class AutomationWorker {
    constructor() {
        this.genAI = null;
        this.genAICache = new Map();
        this.recentHumanPauseMap = new Map();
        this.pendingHandoffConvs = new Set();
        this.turnCoordinator = new ConversationTurnCoordinator();
        this.recentInboundMsgIds = new BoundedSet(2000);
        this.recentOrderByConversation = new BoundedMap(500);
    }

    _buildHumanPauseKeys({ conversationId = null, instanceId = null, contactId = null, jid = null, phone = null } = {}) {
        const keys = [];
        if (conversationId) keys.push(`conv:${String(conversationId).trim()}`);
        const instPrefix = instanceId ? `inst:${String(instanceId).trim()}:` : '';
        if (contactId) keys.push(`${instPrefix}contact:${String(contactId).trim()}`);
        const rawDigits = String(phone || jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
        if (jid) keys.push(`${instPrefix}jid:${String(jid).trim()}`);
        if (rawDigits) {
            for (const v of getBrPhoneVariations(rawDigits)) {
                keys.push(`${instPrefix}phone:${v}`);
            }
        }
        return keys;
    }

    markHumanPause({ conversationId = null, instanceId = null, contactId = null, jid = null, phone = null, reason = 'envio_operador', ttlMs = DEFAULT_HUMAN_CONVERSATION_WINDOW_MS } = {}) {
        if (conversationId) {
            closingSoonNudgeManager.clearCandidateByConversationId(conversationId);
        }
        if (!this.recentHumanPauseMap) this.recentHumanPauseMap = new Map();
        const now = Date.now();
        if (this.recentHumanPauseMap.size > 2000) {
            for (const [entryKey, entryVal] of this.recentHumanPauseMap.entries()) {
                if (!entryVal || entryVal.expiresAt <= now) {
                    this.recentHumanPauseMap.delete(entryKey);
                }
            }
        }
        const expiresAt = now + ttlMs;
        const normConvId = conversationId ? String(conversationId).trim() : null;
        const normInstId = instanceId ? String(instanceId).trim() : null;
        const normContactId = contactId ? String(contactId).trim() : null;

        for (const k of this._buildHumanPauseKeys({ conversationId, instanceId, contactId, jid, phone })) {
            this.recentHumanPauseMap.set(k, {
                expiresAt,
                reason,
                conversationId: normConvId,
                instanceId: normInstId,
                contactId: normContactId
            });
        }
    }

    clearHumanPauseOverride(conversationId = null, jidOrPhone = null, contactId = null, instanceId = null) {
        if (conversationId) {
            this.pendingHandoffConvs?.delete(conversationId);
        }
        if (!this.recentHumanPauseMap) return;
        const keys = [
            ...this._buildHumanPauseKeys({ conversationId, instanceId, contactId, jid: jidOrPhone, phone: jidOrPhone }),
            ...this._buildHumanPauseKeys({ conversationId, instanceId: null, contactId, jid: jidOrPhone, phone: jidOrPhone })
        ];
        for (const k of keys) {
            this.recentHumanPauseMap.delete(k);
        }
        if (conversationId) {
            this.clearHumanPauseOverrideBulk({
                targets: [{ conversationId, contactId, instanceId }]
            });
        }
    }

    /**
     * Limpa em lote travas recentes de intervenção humana na RAM sem afetar outras instâncias
     * de contatos compartilhados nem outros tenants.
     */
    clearHumanPauseOverrideBulk({ targets = [] } = {}) {
        if (!this.recentHumanPauseMap || !Array.isArray(targets) || targets.length === 0) {
            return { clearedKeys: 0 };
        }

        const now = Date.now();
        const convIdSet = new Set();
        const contactInstSet = new Set();
        const contactNoInstSet = new Set();
        const exactKeysToDelete = new Set();

        for (const target of targets) {
            if (!target) continue;
            const convId = target.conversationId ? String(target.conversationId).trim() : null;
            const instId = target.instanceId ? String(target.instanceId).trim() : null;
            const cId = target.contactId ? String(target.contactId).trim() : null;
            const jidOrPhone = target.jid || target.phone || null;

            if (convId) convIdSet.add(convId);
            if (cId && instId) {
                contactInstSet.add(`${cId}::${instId}`);
            } else if (cId && !instId) {
                contactNoInstSet.add(cId);
            }

            const builtKeys = this._buildHumanPauseKeys({
                conversationId: convId,
                instanceId: instId,
                contactId: cId,
                jid: target.jid || jidOrPhone,
                phone: target.phone || jidOrPhone
            });
            for (const k of builtKeys) {
                exactKeysToDelete.add(k);
            }
        }

        let clearedKeys = 0;
        for (const k of exactKeysToDelete) {
            if (this.recentHumanPauseMap.delete(k)) {
                clearedKeys++;
            }
        }

        // Remove também chaves derivadas (ex: phone/jid salvos no markHumanPause) cujo metadata pertença ao alvo
        for (const [entryKey, entryVal] of this.recentHumanPauseMap.entries()) {
            if (!entryVal || entryVal.expiresAt <= now) {
                this.recentHumanPauseMap.delete(entryKey);
                continue;
            }
            const matchConv = entryVal.conversationId && convIdSet.has(entryVal.conversationId);
            const matchContactInst =
                entryVal.contactId &&
                entryVal.instanceId &&
                contactInstSet.has(`${entryVal.contactId}::${entryVal.instanceId}`);
            const matchContactLegacy =
                entryVal.contactId &&
                !entryVal.instanceId &&
                contactNoInstSet.has(entryVal.contactId);

            if (matchConv || matchContactInst || matchContactLegacy) {
                this.recentHumanPauseMap.delete(entryKey);
                clearedKeys++;
            }
        }

        return { clearedKeys };
    }

    isRecentlyHumanPaused({ conversationId = null, instanceId = null, contactId = null, jid = null, phone = null } = {}) {
        if (!this.recentHumanPauseMap || this.recentHumanPauseMap.size === 0) return null;
        const now = Date.now();
        const keys = instanceId
            ? this._buildHumanPauseKeys({ conversationId, instanceId, contactId, jid, phone })
            : this._buildHumanPauseKeys({ conversationId, contactId, jid, phone });
        for (const k of keys) {
            const entry = this.recentHumanPauseMap.get(k);
            if (!entry) continue;
            if (entry.expiresAt > now) {
                return entry.reason || 'intervencao_humana_recente';
            }
            this.recentHumanPauseMap.delete(k);
        }
        return null;
    }

    getGenAI(customKey = null) {
        const isKeyValid = (k) => {
            if (!k || typeof k !== 'string') return false;
            const clean = k.replace(/^['"]|['"]$/g, '').trim();
            // Aceita formatos oficiais da Google: AIza (Google AI Studio) e AQ. (Google Cloud / Vertex AI)
            return clean.length >= 25 && (clean.startsWith('AIza') || clean.startsWith('AQ.')) && !clean.includes('SERVER_MANAGED') && !isGeminiKeyBlacklisted(clean);
        };

        let keyToUse = '';
        if (customKey && typeof customKey === 'string') {
            const clean = decryptGeminiKey(customKey);
            if (isKeyValid(clean)) {
                keyToUse = clean;
            } else if (clean.length > 0 && isGeminiKeyBlacklisted(clean)) {
                const now = Date.now();
                const lastWarn = geminiAuthWarnTracker.get(`custom_key_${clean.slice(0, 8)}`) || 0;
                if (now - lastWarn > 60 * 60 * 1000) {
                    geminiAuthWarnTracker.set(`custom_key_${clean.slice(0, 8)}`, now);
                    console.info(`[AutomationWorker] Chave de API Gemini personalizada suspensa temporariamente por falha 401/403. Operando com chave global ou contingência.`);
                }
            }
        }
        if (!keyToUse) {
            const rawKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;
            const clean = rawKey ? decryptGeminiKey(rawKey) : '';
            if (isKeyValid(clean)) {
                keyToUse = clean;
            }
        }

        if (!keyToUse) {
            return null;
        }

        if (!this.genAICache) {
            this.genAICache = new Map();
        }

        if (!this.genAICache.has(keyToUse)) {
            try {
                const inst = new GoogleGenerativeAI(keyToUse);
                inst._apiKey = keyToUse;
                this.genAICache.set(keyToUse, inst);
            } catch (err) {
                console.error('[AutomationWorker] Falha ao instanciar GoogleGenerativeAI com a chave fornecida:', err.message);
                return null;
            }
        }

        return this.genAICache.get(keyToUse);
    }

    init() {
        this.genAI = this.getGenAI();
    }

    clearCardapioCache(tenantId) {
        if (tenantId) {
            for (const key of cardapioInMemoryCache.keys()) {
                if (key === tenantId || key.startsWith(tenantId + '_')) {
                    cardapioInMemoryCache.delete(key);
                }
            }
            console.log(`[AutomationWorker - Cache] Cache do cardápio limpo para o tenant ${tenantId}`);
        } else {
            cardapioInMemoryCache.clear();
            console.log(`[AutomationWorker - Cache] Todos os caches de cardápio foram limpos`);
        }
    }

    // Tracker para garantir disparo ÚNICO de aviso de impressão por conversa (evita repetições e loops)
    static avisoImpressaoSentTracker = new Map();
    static avisoImpressaoOrderTracker = new Map();

    // Tracker anti-repetição para contingência inteligente quando a IA estiver offline
    static contingencyTracker = new Map();

    // Tracker anti-spam de aviso de chave Gemini ausente (rate-limit de 1h por tenant)
    static noGeminiWarnTracker = new Map();
    static routingFallbackWarnTracker = 0;

    async generateContingencyResponse({
        textMessage = '',
        botSettings = null,
        instanceId = null,
        instanceConfig = null,
        instanceName = '',
        companySettings = {},
        companyName = '',
        conversationId = null,
        contactInfo = null,
        contactId = null,
        jid = null,
        tenantId = null,
        isClosed = false,
        vars = null,
        hasActiveSession = null,
        hasGreetingInCurrentSession = null,
        messageType = 'text',
        isCourierOperationalMode = false,
        courierOperationalBag = null,
        postDeliveryComplaintRes = null,
        supabaseClient = null,
        realtimeClient = null
    }) {
        const db = supabaseClient || supabase;
        try {
            // Hidrata contactInfo caso chamado apenas com contactId/jid (ex: fallback em triggerGeneration)
            if (!contactInfo && (contactId || jid)) {
                try {
                    if (contactId) {
                        const { data: cRow } = await db.from('contacts').select('*').eq('id', contactId).maybeSingle();
                        if (cRow) contactInfo = cRow;
                    } else if (jid && tenantId) {
                        const cleanPhone = String(jid).split('@')[0].split(':')[0].replace(/\D/g, '');
                        if (cleanPhone) {
                            const { data: cRow } = await db.from('contacts').select('*').eq('tenant_id', tenantId).eq('phone', cleanPhone).limit(1).maybeSingle();
                            if (cRow) contactInfo = cRow;
                        }
                    }
                } catch (_) {}
            }

            // 🛵 ESCUDO 1 NA CONTINGÊNCIA: Entregador Ativo em Turno NUNCA recebe saudação comercial ou cardápio,
            // mesmo durante queda/timeout/429 da API Gemini ou ausência de chave!
            if (isCourierOperationalMode || isActiveShiftCourier(contactInfo)) {
                const cShort = extractCourierShortName(contactInfo?.custom_name || contactInfo?.name || '') || 'Parceiro';
                const bagCnt = Array.isArray(courierOperationalBag?.courierDeliveries)
                    ? courierOperationalBag.courierDeliveries.length
                    : Number(contactInfo?.customer_profile?.courier_profile?.active_deliveries_count || 0);
                return `Oi, ${cShort}! Tô online aqui no apoio de logística (${bagCnt} ${bagCnt === 1 ? 'entrega ativa' : 'entregas ativas'} na sua rota agora). Se precisar acionar algum cliente no WhatsApp ou mandar recado pro caixa, é só me falar! 🛵`;
            }

            // 🚨 ESCUDO 2 NA CONTINGÊNCIA: Reclamação Pós-Entrega NUNCA recebe saudação comercial ou cardápio,
            // mesmo quando a chamada ao Gemini falha ou retorna vazia!
            let activeComplaintEscalation = postDeliveryComplaintRes?.escalated ? postDeliveryComplaintRes : null;
            if (!activeComplaintEscalation && contactInfo?.customer_profile?.active_order) {
                let rt = realtimeClient;
                if (!rt) {
                    try {
                        rt = (await import('../realtime-publisher/index.js')).default;
                    } catch (_) {}
                }
                const esc = await handlePostDeliveryComplaintEscalation({
                    supabase: db,
                    realtime: rt,
                    tenantId,
                    contactId: contactInfo?.id || contactId,
                    conversationId,
                    contactInfo,
                    inboundText: textMessage,
                    activeOrder: contactInfo.customer_profile.active_order
                });
                if (esc?.escalated) {
                    activeComplaintEscalation = esc;
                }
            }
            if (activeComplaintEscalation?.escalated) {
                const firstName = String(contactInfo?.name || 'Cliente').trim().split(/\s+/)[0] || 'Cliente';
                const orderRef =
                    activeComplaintEscalation.detection?.orderRef ||
                    (contactInfo?.customer_profile?.active_order?.order_number
                        ? `#${contactInfo.customer_profile.active_order.order_number}`
                        : 'de hoje');
                return `Poxa, ${firstName}, sinto muito mesmo pelo ocorrido com o seu Pedido ${orderRef}! 🙏 Já acionei a nossa equipe e gerência agora mesmo com prioridade máxima para resolvermos isso para você imediatamente!`;
            }

            // Se companySettings ou companyName não foram passados, carrega do Supabase
            if (!companySettings || Object.keys(companySettings).length === 0) {
                if (tenantId) {
                    try {
                        const { data: comp } = await db
                            .from('companies')
                            .select('name, settings')
                            .eq('id', tenantId)
                            .maybeSingle();
                        if (comp) {
                            companyName = comp.name || companyName || '';
                            companySettings = comp.settings || {};
                        }
                    } catch (e) {}
                }
            }

            let effectiveHasActiveSession = typeof hasActiveSession === 'boolean' ? hasActiveSession : null;
            let effectiveHasGreeting = typeof hasGreetingInCurrentSession === 'boolean' ? hasGreetingInCurrentSession : null;
            let contingencySessionMsgs = [];
            if (conversationId && tenantId) {
                try {
                    contingencySessionMsgs = await this.getActiveSessionMessages(tenantId, conversationId, 12, db);
                    if (effectiveHasActiveSession === null || effectiveHasGreeting === null) {
                        const hasStoreReply = contingencySessionMsgs.some(m =>
                            m.sender_type === 'bot' ||
                            m.sender_type === 'human' ||
                            m.sender_type === 'agent' ||
                            m.direction === 'outbound' ||
                            m.direction === 'outgoing'
                        );
                        if (effectiveHasActiveSession === null) {
                            effectiveHasActiveSession = hasStoreReply || contingencySessionMsgs.length > 1;
                        }
                        if (effectiveHasGreeting === null) {
                            effectiveHasGreeting = hasSessionGreetingAlreadySent(contingencySessionMsgs);
                        }
                    }
                } catch (_) {}
            }
            const isOngoingSession = Boolean(effectiveHasActiveSession || effectiveHasGreeting);

            const contingencyPeriodNotice = evaluateAiPeriodNotice(companySettings?.ai_period_notice);
            if (contingencyPeriodNotice.isExpired && tenantId) {
                autoExpireCompanyPeriodNoticeInDb({
                    supabaseClient: db,
                    tenantId
                }).catch(() => {});
            }

            const businessName = companySettings?.nome_ia || companyName || 'nosso estabelecimento';
            const linkCardapio = (companySettings?.link_cardapio || vars?.linkCardapio || '').replace(/\/+$/, '').trim();
            let resolvedBotSettings = botSettings;
            let resolvedInstanceConfig = instanceConfig;
            let resolvedInstanceName = instanceName;
            if (!resolvedBotSettings && instanceId && tenantId) {
                try {
                    const { data: inboxBots } = await db
                        .from('bots')
                        .select('id, name, description, status, autoReply, channels, enabled_endpoints')
                        .eq('tenant_id', tenantId);
                    if (Array.isArray(inboxBots)) {
                        resolvedBotSettings = inboxBots.find(
                            (b) => b.status === 'active' && b.autoReply !== false && Array.isArray(b.channels) && b.channels.includes(instanceId)
                        ) || null;
                    }
                } catch (_) {}
            }
            if (!resolvedBotSettings && !resolvedInstanceConfig && !resolvedInstanceName && instanceId) {
                try {
                    const { data: instRow } = await db
                        .from('whatsapp_instances')
                        .select('display_name, settings')
                        .eq('id', instanceId)
                        .maybeSingle();
                    if (instRow) {
                        resolvedInstanceConfig = instRow;
                        resolvedInstanceName = instRow.display_name || '';
                    }
                } catch (_) {}
            }
            const contingencyCaps = resolveBotDomainCapabilities({
                botSettings: resolvedBotSettings,
                companySettings,
                instanceConfig: resolvedInstanceConfig,
                instanceName: resolvedInstanceName,
                instanceId
            });
            const rawMsg = (textMessage || '').trim();
            if (isInternalSystemNotificationMessage(rawMsg)) {
                return '';
            }
            const contingencyTurnNow =
                resolvedBotSettings?._testNow ||
                companySettings?._testNow ||
                AutomationWorker._testNowOverride ||
                new Date();
            const contingencySuportePolicy = evaluateSuporteXPointSchedulePolicy({
                instanceId,
                now: contingencyTurnNow,
                inboundText: rawMsg,
                recentMessages: contingencySessionMsgs,
                botSettings: resolvedBotSettings,
                companySettings
            });
            const normalized = rawMsg
                .toLowerCase()
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .trim();

            const finalizeContingencyReply = (reply) => stripRedundantSessionGreeting(reply, {
                hasGreetingInCurrentSession: isOngoingSession
            });

            // Mecanismo Anti-Looping / Anti-Repetição (janela de 3 minutos)
            const now = Date.now();
            let tracker = conversationId ? AutomationWorker.contingencyTracker.get(conversationId) : null;
            if (tracker && (now - tracker.lastTime < 180000)) {
                tracker.count += 1;
                tracker.lastTime = now;
            } else if (conversationId) {
                tracker = { count: 1, lastTime: now };
                AutomationWorker.contingencyTracker.set(conversationId, tracker);
            }

            // Se o cliente já recebeu 3 respostas de contingência consecutivas sem IA,
            // transfere suavemente para atendente humano e pausa a IA para evitar atrito
            if (tracker && tracker.count >= 3 && conversationId) {
                if (contingencySuportePolicy.enabled && !contingencySuportePolicy.allowHumanTransfer) {
                    const guardedContingency = enforceSuporteXPointTransferGuardrail({
                        responseText: '[TRANSFERIR_HUMANO]',
                        policyEvaluation: contingencySuportePolicy,
                        requestedHumanTransfer: true,
                        inboundText: rawMsg,
                        escalationMotivo: 'Limite de contingência fora da janela de transferência humana'
                    });
                    if (guardedContingency.shouldRecordScheduledCallbackNote && tenantId && contactInfo?.id) {
                        recordAiCrmInternalNote({
                            supabase: db,
                            tenantId,
                            contactId: contactInfo.id,
                            conversationId,
                            ...guardedContingency.scheduledCallbackNote,
                            clientLastMessage: rawMsg
                        }).catch(() => {});
                    }
                    return finalizeContingencyReply(guardedContingency.responseText);
                }
                console.log(`[AutomationWorker - Contingência] Limite de contingência atingido para conversa ${conversationId}. Pausando IA e transferindo para humano.`);
                db.from('conversations')
                    .update({ status: 'open', ai_paused: true })
                    .eq('id', conversationId)
                    .then(({ error }) => {
                        if (error) console.warn('[Contingency] Erro ao pausar IA após repetições:', error.message);
                    })
                    .catch(err => console.warn('[Contingency] Exceção ao pausar IA após repetições:', err?.message));

                if (tenantId && contactInfo?.id) {
                    recordAiCrmInternalNote({
                        supabase: db,
                        tenantId,
                        contactId: contactInfo.id,
                        conversationId,
                        category: 'contingency_escalation',
                        title: 'Transferência automática por modo de contingência (3 tentativas)',
                        difficulty: 'A IA entrou em modo de contingência por 3 mensagens seguidas sem conseguir concluir pelo motor generativo.',
                        escalationReason: 'Conversa pausada e direcionada para atendente humano assumir sem atrito com o cliente.',
                        clientLastMessage: rawMsg
                    }).catch(() => {});
                }

                return `Notei suas mensagens! Para te dar um atendimento ágil e personalizado, já transferi a conversa para nossa equipe e um atendente continuará por aqui em instantes. ⏳`;
            }

            // 1. INTENÇÃO DE ATENDIMENTO HUMANO / SUPORTE
            // Em canais de Suporte Técnico N1 24/7, cumprimentos como "Olá Suporte bom dia" ou "Preciso de ajuda" são a abertura normal do autoatendimento N1 (só escala se pedir humano/atendente/técnico explicitamente).
            const isHumanIntent = contingencyCaps.isTechnicalSupportBot
                ? /\b(atendente|humano|falar com (?:alguem|atendente|pessoa|humano|t[eé]cnico|analista|operador)|chamar (?:atendente|humano|t[eé]cnico)|suporte humano)\b/i.test(normalized)
                : /\b(atendimento|atendente|humano|falar com (alguem|atendente|pessoa|humano|suporte|operador)|chamar atendente|preciso de ajuda|suporte)\b/i.test(normalized);
            if (isHumanIntent) {
                if (contingencySuportePolicy.enabled && !contingencySuportePolicy.allowHumanTransfer) {
                    const guardedHumanIntent = enforceSuporteXPointTransferGuardrail({
                        responseText: '[TRANSFERIR_HUMANO]',
                        policyEvaluation: contingencySuportePolicy,
                        requestedHumanTransfer: true,
                        inboundText: rawMsg,
                        escalationMotivo: 'Solicitação de técnico humano fora da janela de transferência'
                    });
                    if (guardedHumanIntent.shouldRecordScheduledCallbackNote && tenantId && contactInfo?.id) {
                        await recordAiCrmInternalNote({
                            supabase: db,
                            tenantId,
                            contactId: contactInfo.id,
                            conversationId,
                            ...guardedHumanIntent.scheduledCallbackNote,
                            clientLastMessage: rawMsg
                        }).catch(() => {});
                    }
                    return finalizeContingencyReply(guardedHumanIntent.responseText);
                }
                if (conversationId) {
                    db.from('conversations')
                        .update({ status: 'open', ai_paused: true })
                        .eq('id', conversationId)
                        .then(({ error }) => {
                            if (error) console.warn('[Contingency] Erro ao pausar IA para atendimento humano:', error.message);
                        })
                        .catch(err => console.warn('[Contingency] Exceção ao pausar IA para atendimento humano:', err?.message));
                }
                if (tenantId && contactInfo?.id) {
                    recordAiCrmInternalNote({
                        supabase: db,
                        tenantId,
                        contactId: contactInfo.id,
                        conversationId,
                        category: 'customer_requested_human',
                        title: 'Cliente solicitou atendimento humano',
                        difficulty: 'O cliente pediu explicitamente para falar com um atendente/suporte humano.',
                        escalationReason: 'IA pausada automaticamente para atendimento humano.',
                        clientLastMessage: rawMsg
                    }).catch(() => {});
                }
                return `Com certeza! Já transferi seu atendimento para nossa equipe humana. Em instantes um de nossos atendentes irá continuar sua conversa por aqui! ⏳`;
            }

            // 1A. PAUSA / RECADO PROGRAMADO POR PERÍODO DA EMPRESA (`companies.settings.ai_period_notice`)
            if (contingencyPeriodNotice.isActive) {
                const alreadyAnnounced = hasPeriodNoticeAlreadyBeenAnnouncedInSession({
                    activeSessionMsgs: contingencySessionMsgs,
                    periodNotice: contingencyPeriodNotice
                });
                const isCheckoutClosedScreenshot = isClosedCheckoutOrSiteErrorDuringPeriodNotice({
                    textMessage: rawMsg
                });

                if (isCheckoutClosedScreenshot) {
                    const intro = !alreadyAnnounced ? `${contingencyPeriodNotice.message}\n\n` : '';
                    return finalizeContingencyReply(
                        `${intro}Vi que você tentou concluir o pedido pelo nosso site/cardápio digital! 😊 Não é um erro técnico: os pedidos online estão temporariamente bloqueados porque estamos em *${contingencyPeriodNotice.title}* e retornaremos nossas atividades normais em *${contingencyPeriodNotice.formattedEndBr}*.`
                    );
                }

                const isEnderecoLookup = /\b(endereco|onde fica|onde estao|localizacao|qual o endereco|ponto de referencia)\b/i.test(normalized);
                if (isEnderecoLookup) {
                    const enderecoStr = companySettings?.endereco || vars?.endereco;
                    const mapsStr = companySettings?.google_maps || vars?.googleMaps;
                    if (enderecoStr) {
                        const periodReminder = !alreadyAnnounced
                            ? `\n\n🏖️ ${contingencyPeriodNotice.message} (Retorno em *${contingencyPeriodNotice.formattedEndBr}*).`
                            : `\n\nLembrando que retornamos com o atendimento normal em *${contingencyPeriodNotice.formattedEndBr}*! 😊`;
                        return finalizeContingencyReply(
                            `Nosso endereço é:\n\n📍 ${enderecoStr}${mapsStr ? `\n🗺️ Veja no mapa: ${mapsStr}` : ''}${periodReminder}`
                        );
                    }
                }

                const isCardapioLookup = /\b(cardapio|cardap|menu|catalogo|precos?|preco|valores|valor|quanto custa|produtos?|lanches?|pizzas?|opcoes|sabores)\b/i.test(normalized);
                if (isCardapioLookup && linkCardapio && !contingencyCaps.isExplicitNonFoodCategory) {
                    const periodPrefix = !alreadyAnnounced
                        ? `${contingencyPeriodNotice.message}\n\n`
                        : '';
                    return finalizeContingencyReply(
                        `${periodPrefix}Você pode consultar nosso cardápio digital por aqui:\n👉 ${linkCardapio}\n\nNovos pedidos estarão liberados assim que retornarmos em *${contingencyPeriodNotice.formattedEndBr}*! 😊`
                    );
                }

                if (!alreadyAnnounced) {
                    const hasReturnDateInOwnerMsg =
                        contingencyPeriodNotice.shortEndBr &&
                        normalizeTextForPeriodMatchInline(contingencyPeriodNotice.message).includes(
                            normalizeTextForPeriodMatchInline(contingencyPeriodNotice.shortEndBr.split(' ')[0])
                        );
                    function normalizeTextForPeriodMatchInline(s) {
                        return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
                    }
                    const returnSuffix = hasReturnDateInOwnerMsg
                        ? ''
                        : `\n\n🗓️ Retornaremos nossas atividades normais em *${contingencyPeriodNotice.formattedEndBr}*.`;
                    return finalizeContingencyReply(`${contingencyPeriodNotice.message}${returnSuffix}`);
                }

                return finalizeContingencyReply(
                    `Agradecemos muito sua mensagem! 😊 Seguimos em *${contingencyPeriodNotice.title}* e os pedidos reabrem automaticamente em *${contingencyPeriodNotice.formattedEndBr}*.${linkCardapio && !contingencyCaps.isExplicitNonFoodCategory ? ` Se quiser conferir itens e valores enquanto isso, nosso cardápio está em: ${linkCardapio}` : ''}`
                );
            }

            // 1A-SUPORTE. ESCUDO EXCLUSIVO PARA ROBÔ DE SUPORTE TÉCNICO NA CONTINGÊNCIA:
            // Jamais enviar pitch comercial de Totem (*Parede*, *Balcão* ou *Piso*) nem catálogo de vendas!
            if (contingencyCaps.isTechnicalSupportBot) {
                const isSupportHorarioIntent = /\b(horario|horarios|que horas|abre|aberto|abrem|fechado|fecham|funcionamento|estao abertos|expediente)\b/i.test(normalized);
                if (isSupportHorarioIntent) {
                    const horarioStr = contingencySuportePolicy.enabled
                        ? SUPORTE_XPOINT_OFFICIAL_SCHEDULE_SUMMARY
                        : (companySettings?.horario_funcionamento || vars?.horarioFuncionamento);
                    return finalizeContingencyReply(
                        `Nosso autoatendimento técnico inteligente funciona 24h por aqui! 🛠️${horarioStr ? `\n\n👨‍💻 Equipe técnica humana (acessos remotos via RustDesk): ${horarioStr}` : ''}\n\nDe qual loja você fala e qual problema técnico precisa resolver agora?`
                    );
                }
                const hasPriorStoreReply =
                    hasActiveSession === true ||
                    hasGreetingInCurrentSession === true ||
                    contingencySessionMsgs.some((m) =>
                        m.sender_type === 'bot' ||
                        m.sender_type === 'human' ||
                        m.sender_type === 'agent' ||
                        m.direction === 'outbound' ||
                        m.direction === 'outgoing'
                    );
                if (hasPriorStoreReply) {
                    return `Recebi sua mensagem por aqui! Me envie os detalhes do erro (ou o ID do RustDesk da máquina afetada) para darmos sequência ao seu suporte. 🛠️`;
                }
                return `Olá! Aqui é o Suporte Técnico da ${businessName}. 🛠️\n\nDe qual loja você fala e qual problema técnico ou dúvida operacional precisa resolver agora?`;
            }

            // 1B. INTENÇÃO ALTA: PRINT DO CONFIGURADOR / CARRINHO MONTADO NO SITE TOTEM PRO
            const isVisionCartSummary =
                contingencyCaps.allowTotemProTools &&
                /(?:configurador\s+oficial|totem\.xpoint|kit\s+de\s+montagem|adicionar\s+ao\s+carrinho|total\s+atual)/i.test(rawMsg) &&
                /(?:r\$\s*[\d.,]+|no\s+pix|cart[ãa]o|an[áa]lise\s+visual)/i.test(rawMsg);
            if (isVisionCartSummary) {
                return `Vi o print da sua configuração montada no nosso site! 👏 Todas as peças do kit selecionado já seguem compatíveis com o recorte CNC do gabinete.\n\nPara fecharmos o seu pedido, me diga:\n1️⃣ Prefere fechar **à vista no PIX** (com desconto máximo e envio rápido) ou **no Cartão em até 10x**?\n2️⃣ Qual o seu **CEP** e se você tem **alguma urgência ou data prevista** para receber?`;
            }

            // 2. INTENÇÃO DE CARDÁPIO / PRODUTOS / PREÇOS
            const isCardapioIntent = /\b(cardapio|cardap|menu|catalogo|precos?|preco|valores|valor|quanto custa|produtos?|totem|gabinete|lanches?|pizzas?|opcoes|sabores|o que tem|o que voces tem|manda o cardapio|ver o cardapio)\b/i.test(normalized);
            if (isCardapioIntent) {
                if (contingencyCaps.allowTotemProTools) {
                    return finalizeContingencyReply(buildFailClosedTotemFallback({
                        userMessage: rawMsg,
                        hasActiveSession: isOngoingSession,
                        domainCaps: contingencyCaps,
                        botSettings: resolvedBotSettings,
                        instanceConfig: resolvedInstanceConfig,
                        instanceName: resolvedInstanceName,
                        companyName: businessName
                    }));
                }
                if (linkCardapio && !contingencyCaps.isExplicitNonFoodCategory) {
                    return finalizeContingencyReply(`${isOngoingSession ? '' : 'Olá! 👋 '}Segue o nosso cardápio digital completo para você conferir nossos produtos e promoções:\n\n👉 ${linkCardapio}\n\nFique à vontade para escolher seus favoritos! Se precisar de ajuda para fechar o pedido ou tiver alguma dúvida, é só me avisar por aqui. 😊`);
                }
                if (contingencyCaps.isExplicitNonFoodCategory) {
                    return finalizeContingencyReply(`${isOngoingSession ? '' : 'Olá! 👋 '}Estamos disponíveis 24h por aqui para te passar valores e configurar a melhor solução para a sua operação.\n\nComo posso te ajudar agora?`);
                }
                return finalizeContingencyReply(`${isOngoingSession ? '' : 'Olá! '}Nosso cardápio está disponível e ficaremos felizes em te atender. Em que posso te ajudar com o seu pedido agora?`);
            }

            // 3. INTENÇÃO DE FAZER PEDIDO / COMPRAR
            const isOrderIntent = /\b(fazer pedido|fazer um pedido|fazer meu pedido|quero pedir|como faco pedido|quero comprar|pedir agora|fechar pedido|finalizar pedido|realizar pedido)\b/i.test(normalized);
            if (isOrderIntent) {
                if (contingencyCaps.allowTotemProTools) {
                    return finalizeContingencyReply(`Perfeito! Para eu já montar o seu carrinho/pedido do Totem Pro ao vivo por aqui, me confirme modelo (*Parede*, *Balcão* ou *Piso*), cor, CEP e se prefere fechar via *PIX* ou *Cartão em até 10x*!`);
                }
                if (linkCardapio && !contingencyCaps.isExplicitNonFoodCategory) {
                    return finalizeContingencyReply(`Para fazer seu pedido de forma rápida e prática, basta acessar nosso link oficial:\n\n👉 ${linkCardapio}\n\nLá você escolhe os itens, informa o endereço e a forma de pagamento em poucos segundos! Se preferir, pode digitar seus itens por aqui também. 🍔🍕`);
                }
                return finalizeContingencyReply(`Perfeito! Me informe os itens ou a configuração desejada para darmos sequência ao seu pedido.`);
            }

            // 4. INTENÇÃO DE HORÁRIO DE FUNCIONAMENTO
            const isHorarioIntent = /\b(horario|horarios|que horas|abre|aberto|abrem|fechado|fecham|funcionamento|estao abertos|hora de abrir)\b/i.test(normalized);
            if (isHorarioIntent) {
                const horarioStr = companySettings?.horario_funcionamento || vars?.horarioFuncionamento;
                if (contingencyCaps.is24x7SelfServiceAi) {
                    return finalizeContingencyReply(`Nosso atendimento comercial digital com I.A. e pedidos online funciona 24 horas por dia, 7 dias por semana!${horarioStr ? `\n\n🏭 Equipe presencial e suporte técnico humano: ${horarioStr}` : ''}\n\nComo posso te ajudar agora?`);
                }
                if (horarioStr) {
                    return finalizeContingencyReply(`Nosso horário de funcionamento é:\n\n⏰ ${horarioStr}\n\nPosso te ajudar com um pedido ou alguma dúvida?`);
                }
                return finalizeContingencyReply(`Estamos à disposição para te atender! Em que posso te ajudar hoje?`);
            }

            // 5. INTENÇÃO DE ENDEREÇO / LOCALIZAÇÃO
            const isEnderecoIntent = /\b(endereco|onde fica|onde estao|localizacao|onde e|qual o endereco|qual endereco|ponto de referencia)\b/i.test(normalized);
            if (isEnderecoIntent) {
                const enderecoStr = companySettings?.endereco || vars?.endereco;
                const mapsStr = companySettings?.google_maps || vars?.googleMaps;
                if (enderecoStr) {
                    return finalizeContingencyReply(`Nosso endereço é:\n\n📍 ${enderecoStr}${mapsStr ? `\n🗺️ Veja no mapa: ${mapsStr}` : ''}\n\nFique à vontade para nos visitar ou pedir para entrega!`);
                }
            }

            // 5B. CONTINUAÇÃO CONTEXTUAL QUANDO JÁ EXISTE SESSÃO ATIVA (NUNCA MANDAR "SEJA BEM-VINDO" NO MEIO DA CONVERSA!)
            if (isOngoingSession) {
                if (messageType === 'document' || /documento anexo|arquivo pdf/i.test(rawMsg)) {
                    return `Recebi o arquivo que você enviou por aqui! 📄 Me confirme o que gostaria de considerar desse documento ou qual o próximo detalhe da sua configuração para darmos sequência.`;
                }
                if (contingencyCaps.allowTotemProTools) {
                    return buildFailClosedTotemFallback({
                        userMessage: rawMsg,
                        hasActiveSession: true,
                        domainCaps: contingencyCaps,
                        botSettings: resolvedBotSettings,
                        instanceConfig: resolvedInstanceConfig,
                        instanceName: resolvedInstanceName,
                        companyName: businessName
                    });
                }
                return `Recebi sua mensagem! Como posso dar sequência ao seu atendimento daqui por diante? 😊`;
            }

            // 6. SAUDAÇÃO OU DEFAULT COM OPÇÕES (exclusivo para primeira mensagem de sessão)
            if (contingencyCaps.allowTotemProTools) {
                return `Olá! Como posso te ajudar hoje com o seu Totem de Autoatendimento da ${businessName}? 😊\n\nMe conte qual formato prefere (*Parede*, *Balcão* ou *Piso*) ou seu projeto que já consulto valores e envio o orçamento certinho por aqui!`;
            }
            if (linkCardapio && !contingencyCaps.isExplicitNonFoodCategory) {
                return `Olá! Seja muito bem-vindo(a) à ${businessName}! 👋\n\nComo posso te ajudar hoje?\n1️⃣ Ver nosso cardápio: ${linkCardapio}\n2️⃣ Fazer um pedido\n3️⃣ Falar com um atendente humano\n\nÉ só me responder por aqui!`;
            }

            return `Olá! Seja muito bem-vindo(a) à ${businessName}! 👋\n\nComo posso te ajudar agora?${contingencyCaps.is24x7SelfServiceAi ? ' Estou disponível 24h para tirar dúvidas e agilizar seu atendimento.' : ' Você pode nos pedir informações, fazer um pedido ou solicitar atendimento com a nossa equipe.'}`;

        } catch (e) {
            console.error('[AutomationWorker] Erro ao gerar resposta de contingência:', e);
            return `Olá! Como posso te ajudar hoje? Digite sua dúvida ou peça para falar com um atendente!`;
        }
    }

    triggerAvisoImpressaoPedidoIA({ tenantId, conversationId, contactInfo, companySettings, resData, finalPayload }) {
        try {
            const meta = extractGastrofoodOrderMeta(resData, finalPayload, contactInfo);
            const fallbackSeed = `${conversationId || contactInfo?.phone || 'anon'}_${meta.total}_${Math.floor(Date.now() / 60000)}`;
            const orderKey = `order_${tenantId || 'default'}_${meta.orderId || meta.orderNumber || fallbackSeed}`;

            const now = Date.now();
            // Limpa entradas expiradas (> 1 hora) para evitar crescimento indefinido
            if (AutomationWorker.avisoImpressaoOrderTracker.size > 500) {
                for (const [k, ts] of AutomationWorker.avisoImpressaoOrderTracker.entries()) {
                    if (now - ts > 60 * 60 * 1000) AutomationWorker.avisoImpressaoOrderTracker.delete(k);
                }
            }

            const lastPrinted = AutomationWorker.avisoImpressaoOrderTracker.get(orderKey);
            if (lastPrinted && (now - lastPrinted < 30 * 60 * 1000)) {
                console.log(`[AvisoImpressaoPedido] Recado do pedido ${orderKey} já enviado há ${Math.round((now - lastPrinted) / 1000)}s. Ignorando duplicidade.`);
                return false;
            }

            const msgTexto = buildOrderReviewPrinterMessage({ resData, finalPayload, contactInfo });
            const estab = String(companySettings?.aviso_impressao_estabelecimento || '').trim();
            const impressora = String(companySettings?.aviso_impressao_impressora || '').trim();
            if (!estab || !impressora || !msgTexto) {
                return false;
            }

            AutomationWorker.avisoImpressaoOrderTracker.set(orderKey, now);

            // Disparo não-bloqueante para não atrasar resposta do pedido nem pausar a IA (PIX/acompanhamento seguem ativos)
            dispatchAvisoImpressao({
                companySettings,
                message: msgTexto,
                action: 'Aviso Impressao Pedido IA',
                tenantId,
                logFn: logGastrofoodCall
            }).then((res) => {
                if (res.dispatched) {
                    console.log(`[AvisoImpressaoPedido] Recado de revisão do pedido impresso em "${impressora}" (${estab}): "${msgTexto}"`);
                } else {
                    console.warn(`[AvisoImpressaoPedido] Não foi possível imprimir recado em "${impressora}" (${res.error || res.status || res.reason}).`);
                }
            }).catch((err) => {
                console.warn(`[AvisoImpressaoPedido] Falha assíncrona no recado de revisão:`, err?.message || err);
            });

            return true;
        } catch (err) {
            console.error(`[AvisoImpressaoPedido] Erro inesperado ao montar recado de impressão:`, err?.message || err);
            return false;
        }
    }

    async triggerAvisoImpressaoDetalhado({ tenantId, conversationId, contactInfo, jid, companySettings, motivo, textMessage }) {
        try {
            const estab = (companySettings?.aviso_impressao_estabelecimento || '').trim();
            const impressora = (companySettings?.aviso_impressao_impressora || '').trim();

            // 1. REGRA DE NEGÓCIO ESTRITA: Automação só é ativa se AMBOS os campos 1 e 2 estiverem preenchidos
            if (!estab || !impressora) {
                return { dispatched: false, printerAlertStatus: 'unavailable', reason: 'not_configured' };
            }

            // 2. REGRA ANTI-LOOP: Disparar uma ÚNICA vez por ciclo de atendimento (Janela de 30 minutos)
            const trackerKeys = [];
            if (conversationId) trackerKeys.push(`conv_${conversationId}`);
            if (jid) trackerKeys.push(`jid_${jid}`);
            const rawDigitsPhone = (contactInfo?.phone || jid || '').replace(/\D/g, '').slice(-11);
            if (rawDigitsPhone) trackerKeys.push(`phone_${rawDigitsPhone}`);

            const now = Date.now();
            for (const key of trackerKeys) {
                const lastSent = AutomationWorker.avisoImpressaoSentTracker.get(key);
                if (lastSent && (now - lastSent < 30 * 60 * 1000)) {
                    console.log(`[AvisoImpressao] Impressão já disparada recentemente para ${key} (há ${Math.round((now - lastSent)/1000)}s). Anti-loop ativo (disparo único).`);
                    return { dispatched: false, printerAlertStatus: 'throttled_already_sent', reason: 'throttled_30m' };
                }
            }

            // Registra todas as chaves no tracker para proteção anti-loop completa
            for (const key of trackerKeys) {
                AutomationWorker.avisoImpressaoSentTracker.set(key, now);
            }

            // 3. Montar mensagem simples e ultra encurtada (bobina térmica física de 40 colunas)
            const rawName = (contactInfo?.name && contactInfo.name !== 'Cliente' && contactInfo.name !== 'Cliente Simulador')
                ? contactInfo.name.trim().split(' ')[0]
                : '';

            let phoneFormatted = rawDigitsPhone;
            if (rawDigitsPhone.length === 11) {
                phoneFormatted = `(${rawDigitsPhone.substring(0, 2)}) ${rawDigitsPhone.substring(2, 7)}-${rawDigitsPhone.substring(7)}`;
            } else if (rawDigitsPhone.length === 10) {
                phoneFormatted = `(${rawDigitsPhone.substring(0, 2)}) ${rawDigitsPhone.substring(2, 6)}-${rawDigitsPhone.substring(6)}`;
            }

            // Resumo do motivo ou dúvida (encurtado ao máximo para caber em 40 colunas)
            let duvidaResumida = '';
            if (motivo && typeof motivo === 'string' && motivo.trim()) {
                duvidaResumida = motivo.trim();
            } else if (textMessage && typeof textMessage === 'string' && textMessage.trim()) {
                duvidaResumida = textMessage.trim();
            }

            // Limpa quebras de linha e normaliza espaços
            duvidaResumida = duvidaResumida.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();

            // Remove comandos ou saudações genéricas do início para deixar apenas a dúvida real
            duvidaResumida = duvidaResumida
                .replace(/^(ol[áa]|oi|bom dia|boa tarde|boa noite|por favor|quero falar com atendente|falar com atendente|atendente|humano|atendimento humano|suporte)\b[,\.\s]*/i, '')
                .trim();

            if (duvidaResumida.length > 25) {
                duvidaResumida = duvidaResumida.substring(0, 22) + '...';
            }

            let msgTexto = '';
            const clientePrefix = rawName ? `O cliente ${rawName}` : 'O cliente';
            if (duvidaResumida) {
                msgTexto = `${clientePrefix}, do WhatsApp ${phoneFormatted}, quer tirar duvida: ${duvidaResumida}`;
            } else {
                msgTexto = `${clientePrefix}, do WhatsApp ${phoneFormatted}, quer atendimento`;
            }

            // Limite de segurança para 40 colunas (no máximo 75 caracteres para 2 linhas na bobina)
            if (msgTexto.length > 75) {
                msgTexto = msgTexto.substring(0, 72) + '...';
            }

            dispatchAvisoImpressao({
                companySettings,
                message: msgTexto,
                action: 'Aviso Impressao (Humano)',
                tenantId,
                logFn: logGastrofoodCall
            }).then((res) => {
                if (res.dispatched) {
                    console.log(`[AvisoImpressao] Sucesso ao disparar para impressora "${impressora}" da loja "${estab}". Status HTTP: ${res.status}`);
                } else {
                    console.warn(`[AvisoImpressao] Falha ao disparar para impressora "${impressora}" (PDV offline?):`, res.error || res.status);
                }
            }).catch((err) => {
                console.warn(`[AvisoImpressao] Falha ao disparar para impressora "${impressora}":`, err?.message || err);
            });

            // Regra de Negócio: Pausar automaticamente a IA da conversa por 1 hora (60 minutos) após transferência humana
            if (conversationId && !this.pendingHandoffConvs?.has(conversationId)) {
                const pauseUntil = new Date(now + 60 * 60 * 1000).toISOString();
                console.log(`[AvisoImpressao] Pausando IA automaticamente por 60 minutos para a conversa ${conversationId} (até ${pauseUntil}) pós-disparo de impressão.`);
                supabase.from('conversations').update({
                    status: 'open',
                    ai_paused: true,
                    ai_paused_manually: false
                }).eq('id', conversationId).then(() => {
                    console.log(`[AvisoImpressao] Conversa ${conversationId} marcada como pausada no banco.`);
                }).catch(err => {
                    console.warn('[AvisoImpressao] Erro ao salvar pausa de 60 minutos na conversa:', err.message);
                });
                if (contactInfo?.id) {
                    supabase.from('contacts').update({
                        bot_paused_until: pauseUntil
                    }).eq('id', contactInfo.id).then(
                        ({ error }) => {
                            if (error) console.warn('[AvisoImpressao] Erro ao salvar bot_paused_until no contato:', error.message);
                        },
                        (err) => {
                            console.warn('[AvisoImpressao] Erro ao salvar bot_paused_until no contato:', err?.message || err);
                        }
                    );
                }
            }

            return { dispatched: true, printerAlertStatus: 'dispatched', reason: 'dispatched' };
        } catch (err) {
            console.error(`[AvisoImpressao] Erro inesperado ao disparar aviso de impressão:`, err.message);
            return { dispatched: false, printerAlertStatus: 'unavailable', reason: 'exception' };
        }
    }

    async triggerAvisoImpressaoSeAtivo(params) {
        const res = await this.triggerAvisoImpressaoDetalhado(params);
        return Boolean(res?.dispatched);
    }

    startCardapioBackgroundSync() {
        if (
            process.env.NODE_TEST_CONTEXT ||
            (Array.isArray(process.execArgv) && process.execArgv.includes('--test'))
        ) {
            return;
        }
        console.log("[CardapioSync] Inicializando Agendador de Sincronização do Cardápio (a cada 60m)...");
        
        const syncAllCardapios = async () => {
            try {
                console.log("[CardapioSync] Iniciando ciclo de sincronização de cardápios...");

                // Busca as instâncias do WhatsApp designadas para este NODE_ID específico com retry resiliente
                const { data: myInstances, error: errInst } = await retryWithBackoff(() =>
                    supabase
                        .from('whatsapp_instances')
                        .select('tenant_id')
                        .eq('assigned_node_id', NODE_ID)
                );
                
                if (errInst) {
                    const isTimeout = errInst.message?.includes('Timeout') || errInst.message?.includes('timeout') || errInst.message?.includes('fetch failed');
                    if (isTimeout) {
                        console.info("[CardapioSync] Oscilação transitória ao buscar instâncias designadas para este nó:", errInst.message);
                    } else {
                        console.error("[CardapioSync] Erro ao buscar instâncias designadas para este nó:", errInst.message);
                    }
                    return;
                }

                if (!myInstances || myInstances.length === 0) {
                    console.log(`[CardapioSync] Nenhuma instância ativa designada para o NODE_ID: ${NODE_ID}. Sincronização ignorada neste nó.`);
                    return;
                }

                const myTenantIds = Array.from(new Set(myInstances.map(inst => inst.tenant_id).filter(Boolean)));

                const { data: companies, error } = await retryWithBackoff(() =>
                    supabase
                        .from('companies')
                        .select('id, name, settings')
                        .in('id', myTenantIds)
                );
                    
                if (error) {
                    console.warn("[CardapioSync] Aviso ao buscar empresas para sincronização:", error.message);
                    return;
                }
                
                if (!companies || companies.length === 0) {
                    console.log("[CardapioSync] Nenhuma empresa ativa designada para este nó encontrada para sincronização.");
                    return;
                }
                
                for (const company of companies) {
                    const tenantId = company.id;
                    const companySettings = company.settings || {};
                    const linkCardapio = String(companySettings.link_cardapio || '').trim();
                    const cardapioUrl = companySettings.cardapio_json_url;
                    
                    // Regra Global: Sincronização de cardápio só deve ocorrer se for tenant de gastronomia/cardápio com link e URL configurados
                    if (isExplicitNonFoodCategory(companySettings) || !linkCardapio || !cardapioUrl) {
                        continue;
                    }

                    // Regra de 1 Hora: Se a empresa já foi sincronizada há menos de 60 minutos (em memória ou persistido no banco), pula para proteger a VPS e a API Gastrofood
                    const persistedSyncTime = companySettings.last_cardapio_sync_time
                        ? new Date(companySettings.last_cardapio_sync_time).getTime()
                        : 0;
                    const isPersistedRecent = persistedSyncTime > 0 && (Date.now() - persistedSyncTime < 60 * 60 * 1000);
                    if (isPersistedRecent || gastrofoodCache.isCardapioRecent(tenantId, 60 * 60 * 1000)) {
                        const remainingMins = isPersistedRecent
                            ? Math.max(1, Math.ceil((60 * 60 * 1000 - (Date.now() - persistedSyncTime)) / 60000))
                            : gastrofoodCache.getMinutesUntilNextAllowedSync(tenantId, 60 * 60 * 1000);
                        console.log(`[CardapioSync] ⏳ Empresa ${company.name} (${tenantId}) sincronizada há menos de 60m. Próxima consulta externa em ~${remainingMins}m. Preservando a infraestrutura Gastrofood.`);
                        continue;
                    }

                    if (!AutomationWorker.cardapioSyncInProgress) {
                        AutomationWorker.cardapioSyncInProgress = new Set();
                    }
                    if (AutomationWorker.cardapioSyncInProgress.has(tenantId)) {
                        console.log(`[CardapioSync] Sincronização já em andamento para o tenant ${tenantId}. Ignorando ciclo concorrente.`);
                        continue;
                    }
                    AutomationWorker.cardapioSyncInProgress.add(tenantId);
                    
                    try {
                        console.log(`[CardapioSync] Sincronizando cardápio para a empresa ${company.name} (${tenantId})...`);
                        
                        const mockBotSettings = {
                            cardapio_origem: 'api',
                            cardapio_json_url: cardapioUrl,
                            cardapio_json_token: companySettings.cardapio_json_token,
                            cardapio_json_payload: companySettings.cardapio_json_payload
                        };
                        
                        try {
                            const cache = await getOrUpdateCardapioCache(tenantId, companySettings, mockBotSettings);
                            if (cache && cache.produtos && cache.produtos.length > 0) {
                                console.log(`[CardapioSync] Salvando/Atualizando cardápio no Supabase para ${company.name}...`);
                                await autoHealAndIndexCardapio(tenantId, companySettings, {
                                    grupos: cache.grupos,
                                    produtos: cache.produtos
                                });
                            }
                            console.log(`[CardapioSync] Sincronização concluída para ${company.name}. Origem: ${cache.origem}. Produtos: ${cache.produtos?.length || 0}`);
                        } catch (syncErr) {
                            console.error(`[CardapioSync] Erro ao sincronizar cardápio de ${company.name}:`, syncErr.message);
                        }
                    } finally {
                        AutomationWorker.cardapioSyncInProgress.delete(tenantId);
                    }
                    
                    // Delay de 5 segundos entre empresas para preservar recursos
                    await new Promise(resolve => setTimeout(resolve, 5000));
                }
            } catch (e) {
                console.error("[CardapioSync] Erro no ciclo de sincronização de cardápios:", e.message);
            }
        };
        
        // Executa 90 segundos após o boot do servidor (após todas as sessões Baileys terminarem o handshake inicial)
        setTimeout(() => {
            syncAllCardapios().catch(err => console.error("[CardapioSync] Erro na execução inicial:", err));
        }, 90000).unref?.();
        
        // Executa a cada 60 minutos
        setInterval(syncAllCardapios, 60 * 60 * 1000).unref?.();
    }

    detectSpecialistRole(botSettings) {
        if (!botSettings) return 'unified';
        const sig = `${botSettings.name || ''} ${botSettings.role || ''} ${botSettings.category || ''} ${botSettings.description || ''}`.toLowerCase();
        if (sig.includes('recepção') || sig.includes('recepcao') || sig.includes('acolhimento')) return 'reception';
        if (sig.includes('luna menu') || sig.includes('especialista em cardápio') || sig.includes('especialista em cardapio') || /\bmenu\b/.test(String(botSettings.name || '').toLowerCase())) return 'menu';
        if (sig.includes('luna status') || sig.includes('luna entrega') || sig.includes('luna qualidade') || sig.includes('luna ponte')) return 'status';
        if (sig.includes('luna pedido') || /\bpedido\b/.test(String(botSettings.name || '').toLowerCase())) return 'order';
        return 'unified';
    }

    async getRawRecentConversationMessages(tenantId, conversationId, limit = 12, supabaseClient = null) {
        if (!conversationId) return [];
        const db = supabaseClient || supabase;
        try {
            let query = db
                .from('messages')
                .select('id, text_content, transcription, message_type, sender_type, direction, timestamp, raw_payload')
                .eq('conversation_id', conversationId);
            if (tenantId) {
                query = query.eq('tenant_id', tenantId);
            }
            const { data } = await query
                .order('timestamp', { ascending: false })
                .limit(limit);
            return Array.isArray(data) ? [...data].reverse() : [];
        } catch (_) {
            return [];
        }
    }

    async getActiveSessionMessages(tenantId, conversationId, limit = 60, supabaseClient = null) {
        if (!conversationId) return [];
        const db = supabaseClient || supabase;
        try {
            const { data } = await db.from('messages')
                .select('id, text_content, transcription, message_type, sender_type, direction, timestamp, raw_payload, media_metadata, media_url')
                .eq('tenant_id', tenantId)
                .eq('conversation_id', conversationId)
                .order('timestamp', { ascending: false })
                .limit(limit);

            if (!data || data.length === 0) return [];

            const chronological = [...data].reverse();
            // Sessão ativa D-1 + D0: preserva continuidade de intervenções humanas, pedidos de desculpas e incidentes recentes.
            return selectActiveSessionMessages(chronological);
        } catch (e) {
            console.error('[AutomationWorker] Erro ao obter sessão ativa da conversa:', e);
            return [];
        }
    }

    async getRecentMessagesForRouting(tenantId, conversationId, limit = 10, supabaseClient = null) {
        if (!conversationId) return '';
        const db = supabaseClient || supabase;
        try {
            const sessionMsgs = await this.getActiveSessionMessages(tenantId, conversationId, Math.max(limit * 3, 60), db);
            if (!sessionMsgs || sessionMsgs.length === 0) return '';

            const recentSlice = sessionMsgs.slice(-limit);
            const formatted = recentSlice.map(m => {
                const isStoreSide =
                    m.sender_type === 'bot' ||
                    m.sender_type === 'human' ||
                    m.sender_type === 'user' ||
                    m.sender_type === 'agent' ||
                    m.sender_type === 'automation' ||
                    m.direction === 'outbound';

                const msgTxt = resolveMessageTextForAi(m);
                if (!isStoreSide) {
                    return `Cliente: ${msgTxt}`;
                }
                if (m.sender_type === 'bot') {
                    const botName = m.raw_payload?.bot_name || 'Luna IA';
                    return `IA (${botName}): ${msgTxt}`;
                }
                if (m.sender_type === 'automation') {
                    return `Automação: ${msgTxt}`;
                }
                const inlinePrefix = String(msgTxt || '').match(/^\s*\*([^*\r\n]{2,50}?):\*\s*/);
                const opName = m.raw_payload?.operator_name || (inlinePrefix?.[1] ? inlinePrefix[1].trim() : 'Equipe Humana');
                return `Atendente Humano (${opName}): ${msgTxt}`;
            });

            const sameDayCtx = await fetchSameDayOrderContextForConversation({
                supabase: db,
                tenantId,
                conversationId
            });
            const sameDayPrefix = sameDayCtx.orders.length > 0
                ? `[Pedidos do cliente hoje: ${sameDayCtx.orders.map(o => `#${o.orderNumber} (${o.statusLabel}: ${o.itemsSummary})`).join(' | ')}]\n`
                : '';

            return sameDayPrefix + formatted.join('\n');
        } catch (e) {
            console.error('[AutomationWorker] Erro ao obter histórico para roteamento:', e);
            return '';
        }
    }

    async routeMessageToBot(eligibleBots, textMessage, tenantId, conversationId, orchestratorInstructions = '', options = {}) {
        if (!Array.isArray(eligibleBots) || eligibleBots.length === 0) return null;

        // Filtrar preventivamente qualquer robô que tenha papel de Orquestrador (apenas especialistas respondem)
        const candidates = eligibleBots.filter(b => {
            if (!b || typeof b !== 'object') return false;
            const name = String(b.name || '').toLowerCase();
            const role = String(b.role || '').toLowerCase();
            const cat = String(b.category || '').toLowerCase();
            return !name.includes('(orquestrador)') && !name.includes('orquestrador') && role !== 'orquestrador' && cat !== 'orquestrador';
        });

        if (candidates.length === 0) {
            console.warn('[BotRouter] Nenhum especialista disponível após filtrar orquestradores.');
            return null;
        }
        if (candidates.length === 1) return candidates[0];

        const db = options?.supabaseClient || supabase;
        const isCustomDb = db !== supabase;
        let tenantApiKey = options?.companySettings?.gemini_api_key || null;
        let companySettings = options?.companySettings || null;
        let activeGenAI = null;
        let prompt = '';
        let continuityContext = options?.continuityContext || null;

        const isReceptionOnlyGreetingBot = (bot) => {
            if (!bot || typeof bot !== 'object') return false;
            const sig = `${bot.name || ''} ${bot.role || ''} ${bot.category || ''}`;
            if (/recep[cç][aã]o|boas[- ]?vindas|acolhimento/i.test(sig)) return true;
            const nonFoodB2B = isExplicitNonFoodCategory(companySettings || {});
            if (nonFoodB2B || /qualificador|sdr|closer|recuperador|agendador|encantador/i.test(sig)) return false;
            const eps = Array.isArray(bot.endpoints)
                ? bot.endpoints
                : (Array.isArray(bot.enabled_endpoints) ? bot.enabled_endpoints : null);
            const hasEmptyEndpoints = Array.isArray(eps) && eps.length === 0;
            const hasSpecialistWithEndpoints = candidates.some((c) => {
                if (!c || c.id === bot.id) return false;
                if (/recep[cç][aã]o|boas[- ]?vindas|acolhimento/i.test(`${c.name || ''} ${c.role || ''}`)) return false;
                const cEps = Array.isArray(c.endpoints) ? c.endpoints : (Array.isArray(c.enabled_endpoints) ? c.enabled_endpoints : []);
                return cEps.length > 0 || this.detectSpecialistRole(c) === 'order' || /pedido|atendimento/i.test(String(c.name || ''));
            });
            return hasEmptyEndpoints && hasSpecialistWithEndpoints;
        };

        const resolveContextualAttendanceSpecialist = () => {
            const nonReception = candidates.filter((c) => !isReceptionOnlyGreetingBot(c));
            if (nonReception.length === 0) return null;
            const postIntent = classifyPostContinuityInboundIntentSafe(textMessage, continuityContext);
            if (
                postIntent?.kind === 'fresh_order_or_menu_query' &&
                /\b(card[aá]pio|menu)\b/i.test(String(textMessage || '')) &&
                !/\b(quero\s+pedir|vou\s+querer|manda\s+um)\b/i.test(String(textMessage || ''))
            ) {
                const menuBot = nonReception.find((c) => this.detectSpecialistRole(c) === 'menu');
                if (menuBot) return menuBot;
            }
            return (
                nonReception.find((c) => this.detectSpecialistRole(c) === 'order' || /pedido|atendimento/i.test(String(c.name || ''))) ||
                nonReception.find((c) => this.detectSpecialistRole(c) === 'unified' || this.detectSpecialistRole(c) === 'status') ||
                nonReception.find((c) => (Array.isArray(c.endpoints) && c.endpoints.length > 0) || (Array.isArray(c.enabled_endpoints) && c.enabled_endpoints.length > 0)) ||
                nonReception[0]
            );
        };

        const applyAntiReceptionContinuityOverride = (selectedBot) => {
            if (!selectedBot) return selectedBot;
            if (continuityContext?.suppressReceptionColdGreeting === true && isReceptionOnlyGreetingBot(selectedBot)) {
                const contextualSpecialist = resolveContextualAttendanceSpecialist();
                if (contextualSpecialist && contextualSpecialist.id !== selectedBot.id) {
                    console.log(`[BotRouter - ContinuityGuard] Override determinístico Anti-Recepção: redirecionando de "${selectedBot.name}" para "${contextualSpecialist.name}" (suppressReceptionColdGreeting=true).`);
                    return contextualSpecialist;
                }
            }
            return selectedBot;
        };

        try {
            if (tenantId && !companySettings) {
                try {
                    const { data: comp } = await db.from('companies').select('settings').eq('id', tenantId).maybeSingle();
                    companySettings = comp?.settings || null;
                    tenantApiKey = comp?.settings?.gemini_api_key;
                } catch (eComp) {}
            }

            if (!continuityContext && tenantId && conversationId) {
                continuityContext = await fetchConversationContinuitySafe({
                    supabaseClient: db,
                    tenantId,
                    conversationId,
                    contactId: options?.contactId || options?.contactInfo?.id || null,
                    contactRow: options?.contactInfo || null
                });
            }

            activeGenAI = options?.genAI !== undefined ? options.genAI : this.getGenAI(tenantApiKey);
            if (!activeGenAI) {
                const now = Date.now();
                const lastWarn = botRouterWarnTracker.get(`no_gemini_${tenantId || 'global'}`) || 0;
                if (now - lastWarn > 60 * 60 * 1000) {
                    botRouterWarnTracker.set(`no_gemini_${tenantId || 'global'}`, now);
                    console.info('[AutomationWorker] Gemini não configurado no roteamento de bots (modo contingência ativo). Usando fallback do primeiro especialista.');
                }
                return applyAntiReceptionContinuityOverride(candidates[0]);
            }

            const model = activeGenAI.getGenerativeModel({ model: 'gemini-3.8-flash' });

            let historyText = '';
            if (typeof options?.recentHistoryText === 'string' && options.recentHistoryText.trim()) {
                historyText = `\nHistórico da sessão atual de atendimento (mensagens mais antigas primeiro):\n${options.recentHistoryText.trim()}\n`;
            } else if (tenantId && conversationId) {
                const history = await this.getRecentMessagesForRouting(tenantId, conversationId, 10, db);
                if (history) {
                    historyText = `\nHistórico da sessão atual de atendimento (mensagens mais antigas primeiro):\n${history}\n`;
                }
            }
            if (continuityContext?.promptSection) {
                historyText = `${historyText}\n${continuityContext.promptSection}\n`;
            }

            prompt = buildBotRoutingPrompt({
                candidates,
                historyText,
                textMessage,
                orchestratorInstructions,
                companySettings,
                outputMode: 'id_only',
                continuityContext
            }, continuityContext);

            const { result } = await executeGenerateContentWithModelFallback({
                genAI: activeGenAI,
                primaryModel: model,
                modelConfig: { model: 'gemini-3.8-flash' },
                contents: prompt,
                operationPrefix: 'routeMessageToBot',
                primaryMaxRetries: 1,
                fallbackMaxRetries: 2,
                fallbackModelName: 'gemini-2.5-flash'
            });
            const responseText = result.response.text().trim();
            
            const chosenBot = candidates.find(b => responseText.includes(b.id) || b.id === responseText);
            if (chosenBot) {
                console.log(`[BotRouter] Roteamento inteligente escolheu o especialista: "${chosenBot.name}" (ID: ${chosenBot.id}) para a mensagem: "${textMessage}"`);
                return applyAntiReceptionContinuityOverride(chosenBot);
            } else {
                console.warn(`[BotRouter] Escolha da IA (${responseText}) não bate com os especialistas disponíveis. Usando fallback do primeiro especialista: "${candidates[0].name}".`);
                return applyAntiReceptionContinuityOverride(candidates[0]);
            }
        } catch (err) {
            const errMsg = err?.message || String(err);
            const isAuthError = errMsg.includes('401') || errMsg.includes('Unauthorized') || errMsg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') || errMsg.includes('UNAUTHENTICATED') || errMsg.includes('403') || errMsg.includes('PERMISSION_DENIED');
            
            if (isAuthError) {
                const usedKey = activeGenAI?._apiKey || tenantApiKey || process.env.VITE_GEMINI_API_KEY || process.env.GEMINI_API_KEY;
                if (usedKey) blacklistGeminiKey(usedKey, errMsg.slice(0, 100));
                if (tenantApiKey) blacklistGeminiKey(tenantApiKey, errMsg.slice(0, 100));
                this.genAI = this.getGenAI();

                // Tenta re-executar o roteamento com a chave global se disponível e diferente da que falhou
                const fallbackGenAI = this.getGenAI();
                if (fallbackGenAI && fallbackGenAI !== activeGenAI && prompt) {
                    try {
                        const fallbackModel = fallbackGenAI.getGenerativeModel({ model: 'gemini-2.5-flash' });
                        const fallbackResult = await callWithGeminiRetry(() => fallbackModel.generateContent(prompt), 'routeMessageToBot (fallback global)');
                        const fallbackText = fallbackResult.response.text().trim();
                        const fallbackBot = candidates.find(b => fallbackText.includes(b.id) || b.id === fallbackText);
                        if (fallbackBot) {
                            console.log(`[BotRouter] Roteamento inteligente recuperado via chave global para o especialista: "${fallbackBot.name}" (ID: ${fallbackBot.id})`);
                            return applyAntiReceptionContinuityOverride(fallbackBot);
                        }
                    } catch (eFallback) {
                        if (fallbackGenAI?._apiKey) blacklistGeminiKey(fallbackGenAI._apiKey, String(eFallback?.message || '').slice(0, 100));
                        this.genAI = this.getGenAI();
                    }
                }
            }

            if (errMsg.includes('PROHIBITED_CONTENT')) {
                console.info(`[BotRouter] Roteamento inteligente bloqueado pela API do Gemini devido a conteúdo proibido (PROHIBITED_CONTENT). Mensagem do cliente: "${textMessage}". Usando fallback do primeiro especialista.`);
            } else {
                const now = Date.now();
                const lastLog = botRouterWarnTracker.get(`err_${tenantId || 'global'}`) || 0;
                if (now - lastLog > 60 * 60 * 1000) {
                    botRouterWarnTracker.set(`err_${tenantId || 'global'}`, now);
                    console.info(`[BotRouter] Roteamento inteligente em contingência para o tenant ${tenantId || 'global'}: ${errMsg.slice(0, 140)}. Utilizando especialista padrão.`);
                }
            }
            return applyAntiReceptionContinuityOverride(candidates[0]);
        }
    }

    async getConversationHistory(tenantId, conversationId, limit = 24, supabaseClient = null) {
        if (!conversationId) return [];
        const sessionMsgs = await this.getActiveSessionMessages(tenantId, conversationId, Math.max(limit * 2, 60), supabaseClient);
        if (!sessionMsgs || sessionMsgs.length === 0) return [];

        const recentMsgs = sessionMsgs.slice(-limit);
        const rawHistory = recentMsgs
            .map(m => {
                if (m.sender_type === 'system') return null;
                const resolvedText = resolveMessageTextForAi(m);
                if (!resolvedText) return null;
                const isHumanOperator =
                    m.sender_type === 'human' ||
                    m.sender_type === 'user' ||
                    m.sender_type === 'agent';
                const isStoreSide =
                    isHumanOperator ||
                    m.sender_type === 'bot' ||
                    m.sender_type === 'automation' ||
                    m.direction === 'outbound';
                const formattedText = (isHumanOperator && !resolvedText.startsWith('[ATENDENTE HUMANO DA LOJA]:'))
                    ? `[ATENDENTE HUMANO DA LOJA]: ${resolvedText}`
                    : resolvedText;
                return {
                    role: isStoreSide ? 'model' : 'user',
                    parts: [{ text: formattedText }]
                };
            })
            .filter(Boolean);

        // Sanitize history for Gemini (Must start with 'user', roles must alternate) preserving leading store/automation context
        return preserveLeadingStoreContextInHistory(rawHistory);
    }

    _buildInboundJobItem(params = {}) {
        const {
            textMessage = '',
            messageType = 'text',
            mediaUrl = null,
            transcription = null,
            mediaMetadata = null,
            imageAnalysis = null,
            mimeType = '',
            base64Image = null,
            messageId = null,
            whatsappMessageId = null,
            rawPayload = null,
            mediaItems = []
        } = params;
        const matchedItem = Array.isArray(mediaItems)
            ? mediaItems.find((mi) => (messageId && mi?.messageId === messageId) || (whatsappMessageId && mi?.whatsappMessageId === whatsappMessageId))
            : null;
        const cleanTranscript = String(transcription || matchedItem?.transcription || '').trim();
        const cleanImgAnalysis = String(imageAnalysis || matchedItem?.imageAnalysis || mediaMetadata?.image_analysis || matchedItem?.mediaMetadata?.image_analysis || '').trim();
        const cleanDocAnalysis = String(matchedItem?.documentAnalysis || mediaMetadata?.document_analysis || matchedItem?.mediaMetadata?.document_analysis || '').trim();
        const normalizedText = cleanTranscript
            ? formatAudioTranscriptForAi(cleanTranscript)
            : (cleanImgAnalysis || cleanDocAnalysis)
                ? String(matchedItem?.textMessage || textMessage || '')
                : String(textMessage || '');
        return {
            rawText: String(textMessage || ''),
            resolvedText: normalizedText,
            messageType: messageType || matchedItem?.messageType || 'text',
            mediaUrl: mediaUrl || matchedItem?.mediaUrl || null,
            transcription: cleanTranscript || null,
            imageAnalysis: cleanImgAnalysis || null,
            documentAnalysis: cleanDocAnalysis || null,
            fileName: matchedItem?.fileName || mediaMetadata?.file_name || matchedItem?.mediaMetadata?.file_name || '',
            mediaMetadata: mediaMetadata || matchedItem?.mediaMetadata || null,
            mimeType: mimeType || matchedItem?.mimeType || mediaMetadata?.mime_type || '',
            base64Image: base64Image || matchedItem?.base64Image || null,
            rawPayload: rawPayload || matchedItem?.rawPayload || null,
            messageId: messageId || null,
            whatsappMessageId: whatsappMessageId || null
        };
    }

    async _resolvePendingAudioItems(job) {
        if (!job || !Array.isArray(job.inboundItems) || job.inboundItems.length === 0) {
            return;
        }
        const { tenantId, instanceId, conversationId, contactId, phone, jid } = job.params || {};
        let realtimeClient = null;
        const hasPendingImagesOrDocs = job.inboundItems.some(
            (it) => it && (
                (it.messageType === 'image' && !it.imageAnalysis && (it.mediaUrl || it.messageId || it.whatsappMessageId)) ||
                (it.messageType === 'document' && !it.documentAnalysis && (it.mediaUrl || it.messageId || it.whatsappMessageId))
            )
        );
        const visionAccess = hasPendingImagesOrDocs
            ? await checkConversationAiActiveForAutoVision({
                supabase,
                tenantId,
                instanceId,
                conversationId,
                contactId,
                phone,
                jid
            })
            : { active: false };
        const allowImageVision = visionAccess.active === true;

        for (let i = 0; i < job.inboundItems.length; i++) {
            const item = job.inboundItems[i];
            if (!item) continue;
            const looksLikeAudio = item.messageType === 'audio' || item.rawText === '🎵 Áudio' || item.rawText === '🎧 Áudio';
            const looksLikeImage = item.messageType === 'image';

            if (looksLikeAudio) {
                if (item.transcription) {
                    if (job.textMessages[i] !== item.resolvedText) {
                        job.textMessages[i] = item.resolvedText;
                    }
                    continue;
                }
                try {
                    if (!realtimeClient) {
                        realtimeClient = (await import('../realtime-publisher/index.js')).default;
                    }
                    const res = await transcribeAndPersistAudioMessage({
                        supabase,
                        realtime: realtimeClient,
                        tenantId,
                        instanceId,
                        conversationId,
                        messageId: item.messageId,
                        whatsappMessageId: item.whatsappMessageId,
                        mediaUrl: item.mediaUrl,
                        messageType: item.messageType,
                        textMessage: item.rawText
                    });
                    if (res?.transcription) {
                        item.transcription = res.transcription;
                        item.resolvedText = res.aiText;
                        job.textMessages[i] = res.aiText;
                    }
                } catch (err) {
                    console.warn(`[AutomationWorker] Aviso na transcrição fallback de áudio (${item.whatsappMessageId || item.messageId || 'sem_id'}):`, err?.message || err);
                }
            } else if (looksLikeImage && allowImageVision && !item.imageAnalysis && (item.mediaUrl || item.messageId || item.whatsappMessageId)) {
                try {
                    if (!realtimeClient) {
                        realtimeClient = (await import('../realtime-publisher/index.js')).default;
                    }
                    const imgRes = await analyzeAndPersistImageMessage({
                        supabase,
                        realtime: realtimeClient,
                        tenantId,
                        instanceId,
                        conversationId,
                        contactId,
                        phone,
                        jid,
                        messageId: item.messageId,
                        whatsappMessageId: item.whatsappMessageId,
                        mediaUrl: item.mediaUrl,
                        mimeType: item.mimeType || item.mediaMetadata?.mime_type || '',
                        messageType: item.messageType,
                        textMessage: item.rawText,
                        mediaMetadata: item.mediaMetadata,
                        caption: item.rawText,
                        speakerRole: 'client',
                        companyData: visionAccess.companyData || null,
                        instanceConfig: visionAccess.instanceConfig || null,
                        conversationData: visionAccess.conversationData || null,
                        contactData: visionAccess.contactData || null
                    });
                    if (imgRes?.analysis) {
                        item.imageAnalysis = imgRes.analysis;
                        item.resolvedText = imgRes.aiText;
                        item.mediaMetadata = imgRes.mediaMetadata || item.mediaMetadata;
                        if (imgRes.base64Image) item.base64Image = imgRes.base64Image;
                        if (imgRes.mimeType) item.mimeType = imgRes.mimeType;
                        job.textMessages[i] = imgRes.aiText;
                    }
                } catch (err) {
                    console.warn(`[AutomationWorker] Aviso na análise visual fallback de imagem (${item.whatsappMessageId || item.messageId || 'sem_id'}):`, err?.message || err);
                }
            } else if (item.messageType === 'document' && allowImageVision && !item.documentAnalysis && (item.mediaUrl || item.messageId || item.whatsappMessageId)) {
                try {
                    if (!realtimeClient) {
                        realtimeClient = (await import('../realtime-publisher/index.js')).default;
                    }
                    const docRes = await analyzeAndPersistDocumentMessage({
                        supabase,
                        realtime: realtimeClient,
                        tenantId,
                        instanceId,
                        conversationId,
                        contactId,
                        phone,
                        jid,
                        messageId: item.messageId,
                        whatsappMessageId: item.whatsappMessageId,
                        mediaUrl: item.mediaUrl,
                        mimeType: item.mimeType || item.mediaMetadata?.mime_type || '',
                        fileName: item.fileName || item.mediaMetadata?.file_name || '',
                        messageType: 'document',
                        textMessage: item.rawText,
                        mediaMetadata: item.mediaMetadata,
                        caption: item.rawText,
                        speakerRole: 'client',
                        companyData: visionAccess.companyData || null,
                        instanceConfig: visionAccess.instanceConfig || null,
                        conversationData: visionAccess.conversationData || null,
                        contactData: visionAccess.contactData || null
                    });
                    if (docRes?.analysis) {
                        item.documentAnalysis = docRes.analysis;
                        item.resolvedText = docRes.aiText;
                        item.mediaMetadata = docRes.mediaMetadata || item.mediaMetadata;
                        if (docRes.mimeType) item.mimeType = docRes.mimeType;
                        job.textMessages[i] = docRes.aiText;
                    }
                } catch (err) {
                    console.warn(`[AutomationWorker] Aviso na leitura fallback de documento (${item.whatsappMessageId || item.messageId || 'sem_id'}):`, err?.message || err);
                }
            }
        }
    }

    async processMessage(params) {
        const { instanceId, conversationId, contactId, jid, whatsappMessageId } = params;
        const canonicalPhoneKey = jid && !String(jid).endsWith('@g.us') && !String(jid).endsWith('@lid')
            ? (getCanonicalBrPhone(String(jid).split('@')[0]) || jid)
            : jid;
        const key = conversationId || canonicalPhoneKey || jid;

        const recentPauseReason = this.isRecentlyHumanPaused({ conversationId, instanceId, contactId, jid });
        if (conversationId) {
            clearOrderConfirmationCandidateSyncSafe({
                tenantId: params?.tenantId || null,
                conversationId,
                reason: 'customer_inbound_message'
            });
        }
        if (recentPauseReason) {
            console.log(`[AutomationWorker] Ignorando processMessage para ${key}: pausa humana imediata ativa (${recentPauseReason}).`);
            return;
        }

        if (!this.recentInboundMsgIds) {
            this.recentInboundMsgIds = new BoundedSet(2000);
        }
        if (whatsappMessageId) {
            const dedupIdKey = `${instanceId || 'inst'}_${whatsappMessageId}`;
            if (this.recentInboundMsgIds.has(dedupIdKey)) {
                console.log(`[AutomationWorker] Mensagem inbound duplicada ignorada em processMessage (${dedupIdKey}).`);
                return;
            }
            this.recentInboundMsgIds.add(dedupIdKey);
        }

        if (!this.turnCoordinator) {
            this.turnCoordinator = new ConversationTurnCoordinator();
        }
        if (!this.pendingJobs) {
            this.pendingJobs = new Map();
        }

        const item = this._buildInboundJobItem(params);
        const msgSeq = this.turnCoordinator.bumpInboundSeq(key);
        if (conversationId) {
            ticketAutoResolveManager.cancelPendingPostReplyResolve(conversationId);
            clearOrderConfirmationCandidateSyncSafe({
                tenantId: params?.tenantId || null,
                conversationId,
                reason: 'customer_inbound_message'
            });
        }
        let job = this.pendingJobs.get(key);

        if (job && !job.dispatched && !job.cancelled) {
            if (job.generationTimeout) {
                clearTimeout(job.generationTimeout);
                job.generationTimeout = null;
            }
            if (job.sendTimeout) {
                clearTimeout(job.sendTimeout);
                job.sendTimeout = null;
            }

            job.responseText = null;
            job.cancelled = false;
            job.seq = msgSeq;
            job.textMessages.push(item.resolvedText);
            job.inboundItems.push(item);
            job.params = params;

            if (job.composing || job.generating) {
                // Novo recado antes do envio: acorda digitação pré-envio e consolida todo o lote numa única resposta.
                job.obsolete = true;
                this.turnCoordinator.supersedePreDispatchWait(key, 'new_inbound_message');
                console.log(`[AutomationWorker] Nova mensagem recebida durante ${job.composing ? 'digitação pré-envio' : 'geração'} para ${key}. Consolidando e gerando resposta única.`);
            } else {
                job.generationTimeout = setTimeout(() => this.triggerGeneration(key, job), 1500);
                console.log(`[AutomationWorker] Nova mensagem adicionada ao job para ${key}. Reiniciando debounce de 1.5s.`);
            }
        } else {
            // Nenhum job ativo ou o turno anterior já iniciou disparo real: novo job aguarda o mutex serializado pós-DB commit.
            job = {
                key,
                seq: msgSeq,
                textMessages: [item.resolvedText],
                inboundItems: [item],
                params,
                generationTimeout: null,
                sendTimeout: null,
                typingTimeout: null,
                generating: false,
                composing: false,
                dispatched: false,
                obsolete: false,
                cancelled: false,
                responseText: null,
                lastGeneratedUserText: null
            };
            this.pendingJobs.set(key, job);
            job.generationTimeout = setTimeout(() => this.triggerGeneration(key, job), 1500);
            console.log(`[AutomationWorker] Iniciada nova fila de processamento pós-debounce para ${key}. Resposta será gerada após 1.5s.`);
        }
    }

    cancelPendingMessage(conversationIdOrJid, reason = 'atendente_humano', instanceId = null) {
        if (!conversationIdOrJid) return;
        const cleanCancelTarget = String(conversationIdOrJid).trim();
        ticketAutoResolveManager.cancelPendingPostReplyResolve(cleanCancelTarget);
        clearOrderConfirmationCandidateSyncSafe({
            conversationId: cleanCancelTarget,
            reason
        });
        const targetStr = String(conversationIdOrJid).trim();
        const targetVariations = getBrPhoneVariations(targetStr);

        if (!this.pendingJobs) return;

        const keysToDelete = [];

        for (const [k, job] of this.pendingJobs.entries()) {
            if (instanceId && job.params?.instanceId && String(job.params.instanceId) !== String(instanceId)) {
                continue;
            }
            const jobConvId = job.params?.conversationId ? String(job.params.conversationId).trim() : '';
            const jobJid = job.params?.jid ? String(job.params.jid).trim() : '';
            const jobContactId = job.params?.contactId ? String(job.params.contactId).trim() : '';
            const jobPhone = job.params?.phone ? String(job.params.phone).replace(/\D/g, '') : '';
            const jobJidPhone = jobJid ? jobJid.split('@')[0].replace(/\D/g, '') : '';

            const isDirectMatch = k === targetStr || jobConvId === targetStr || jobJid === targetStr || jobContactId === targetStr;
            const isPhoneMatch = targetVariations.some(v => v === jobPhone || v === jobJidPhone || jobJid.includes(v));

            if (isDirectMatch || isPhoneMatch) {
                console.log(`[AutomationWorker] Cancelando e abortando job de IA para ${k} (Motivo: ${reason}).`);
                job.cancelled = true;
                job.generating = false;
                job.composing = false;
                job.obsolete = false;
                this.turnCoordinator?.supersedePreDispatchWait(k, reason);
                if (job.params?.conversationId) {
                    this.pendingHandoffConvs?.delete(job.params.conversationId);
                    ticketAutoResolveManager.cancelPendingPostReplyResolve(job.params.conversationId);
                }
                if (job.generationTimeout) clearTimeout(job.generationTimeout);
                if (job.sendTimeout) clearTimeout(job.sendTimeout);
                if (job.typingTimeout) clearTimeout(job.typingTimeout);

                if (job.params?.sock && job.params?.jid) {
                    try {
                        job.params.sock.sendPresenceUpdate('paused', job.params.jid).catch(() => {});
                    } catch (e) {}
                }

                keysToDelete.push(k);
            }
        }

        for (const k of keysToDelete) {
            this.pendingJobs.delete(k);
        }
    }

    /**
     * Caso Mayara (19/12/2026 16:19): um timeout transitório do Supabase ao validar o estado da conversa
     * (`SUPABASE_FETCH_TIMEOUT_15000MS`) fazia o job ser cancelado e a mensagem do cliente descartada PARA SEMPRE.
     * Agora falhas transitórias de infraestrutura (não uma pausa confirmada) reagendam o mesmo job com backoff,
     * mantendo o fail-closed (nada é enviado sem validação bem-sucedida) sem silenciar o cliente.
     * Retorna `true` quando o job foi reagendado.
     */
    _rescheduleJobAfterTransientGuardFailure(key, job, checkResult, stage = 'pre_generation') {
        if (!checkResult?.transient || !job || job.cancelled || this.pendingJobs?.get(key) !== job) return false;
        const delays = Array.isArray(this.transientGuardRetryDelaysMs) && this.transientGuardRetryDelaysMs.length > 0
            ? this.transientGuardRetryDelaysMs
            : TRANSIENT_GUARD_RETRY_DELAYS_MS;
        const attempt = Number(job.transientGuardRetries || 0);
        if (attempt >= delays.length) {
            console.warn(`[AutomationWorker] ⚠️ Validação de estado da conversa ${key} falhou ${attempt + 1}x por instabilidade transitória (${checkResult.reason}). Desistindo do lote após esgotar as retentativas.`);
            return false;
        }
        const waitMs = delays[attempt];
        job.transientGuardRetries = attempt + 1;
        job.generating = false;
        job.composing = false;
        job.obsolete = false;
        if (job.generationTimeout) clearTimeout(job.generationTimeout);
        job.generationTimeout = setTimeout(() => this.triggerGeneration(key, job), waitMs);
        console.warn(`[AutomationWorker] ⏳ Falha transitória ao validar estado da conversa ${key} (${stage}): ${checkResult.reason}. Reagendando o MESMO lote em ${waitMs}ms (tentativa ${attempt + 1}/${delays.length}) em vez de descartar a mensagem do cliente.`);
        return true;
    }

    _buildBridgeTurnContext(jobOrParams = null) {
        if (!jobOrParams) return null;
        if (jobOrParams.params) {
            const items = Array.isArray(jobOrParams.inboundItems) ? jobOrParams.inboundItems : [];
            const hasLoc = items.some((it) => it?.messageType === 'location') || jobOrParams.params?.messageType === 'location';
            const latestRaw = [...items].reverse().find((it) => it?.rawPayload)?.rawPayload || jobOrParams.params?.rawPayload || null;
            const combinedTxt = Array.isArray(jobOrParams.textMessages)
                ? jobOrParams.textMessages.filter(Boolean).join('\n')
                : (jobOrParams.params?.textMessage || '');
            return {
                tenantId: jobOrParams.params?.tenantId || null,
                rawPayload: latestRaw,
                mediaItems: items.length > 0 ? items : (jobOrParams.params?.mediaItems || []),
                messageType: hasLoc ? 'location' : (jobOrParams.params?.messageType || 'text'),
                textMessage: combinedTxt
            };
        }
        return {
            tenantId: jobOrParams.tenantId || null,
            rawPayload: jobOrParams.rawPayload || null,
            mediaItems: Array.isArray(jobOrParams.mediaItems) ? jobOrParams.mediaItems : [],
            messageType: jobOrParams.messageType || 'text',
            textMessage: jobOrParams.textMessage || ''
        };
    }

    async triggerGeneration(key, expectedJob = null) {
        const job = expectedJob || this.pendingJobs?.get(key);
        if (!job || job.cancelled || this.pendingJobs?.get(key) !== job) return;

        if (!this.turnCoordinator) {
            this.turnCoordinator = new ConversationTurnCoordinator();
        }

        return await this.turnCoordinator.runSerialized(key, async () => {
            if (job.cancelled || this.pendingJobs?.get(key) !== job) return;

            if (job.params?.conversationId) {
                await clearOrderConfirmationCandidateAsyncSafe({
                    tenantId: job.params?.tenantId || null,
                    conversationId: job.params.conversationId,
                    reason: 'trigger_generation_start'
                });
            }

            const triggerDbClient = job.params?.supabaseClient || supabase;
            // Pre-generation check: abort immediately if a human operator replied during the debounce window
            const preCheck = await this.checkCanSendAiResponse(
                job.params.conversationId,
                job.params.contactId,
                job.params.jid,
                triggerDbClient,
                job.params.instanceId,
                this._buildBridgeTurnContext(job)
            );
            if (!preCheck.allowed) {
                if (this._rescheduleJobAfterTransientGuardFailure(key, job, preCheck, 'pre_generation')) return;
                console.log(`[AutomationWorker] Geração abortada antes de chamar IA para ${key}: ${preCheck.reason}`);
                job.cancelled = true;
                if (this.pendingJobs?.get(key) === job) this.pendingJobs.delete(key);
                return;
            }

            job.generating = true;
            job.composing = false;
            job.obsolete = false;
            job.generationTimeout = null;

            try {
                // Garante transcrição automática de qualquer áudio no lote antes de consultar histórico e gerar resposta
                await this._resolvePendingAudioItems(job);

                const genStartSeq = this.turnCoordinator.getInboundSeq(key);
                const consumedTextCount = Array.isArray(job.textMessages) ? job.textMessages.length : 0;
                const consumedInboundCount = Array.isArray(job.inboundItems) ? job.inboundItems.length : 0;
                const combinedText = job.textMessages.filter(t => String(t || '').trim() !== '').join('\n') || String(job.params?.textMessage || '');
                job.lastGeneratedUserText = combinedText;
                console.log(`[AutomationWorker] Iniciando geração da IA para ${key} (seq=${genStartSeq}) com lote:\n"${combinedText}"`);

                let dbHistory = [];
                try {
                    dbHistory = await this.getConversationHistory(job.params.tenantId, job.params.conversationId, 24);
                } catch (histErr) {
                    console.error('[AutomationWorker] Erro ao obter histórico do banco de dados no triggerGeneration:', histErr);
                }

                const dominantMessageType = (job.inboundItems || []).some((it) => it?.messageType === 'location')
                    ? 'location'
                    : (job.inboundItems || []).some((it) => it?.messageType === 'document')
                    ? 'document'
                    : (job.inboundItems || []).some((it) => it?.messageType === 'image')
                    ? 'image'
                    : (job.inboundItems || []).some((it) => it?.messageType === 'audio')
                    ? 'audio'
                    : (job.params?.messageType || 'text');

                const latestRawPayload =
                    [...(job.inboundItems || [])].reverse().find((it) => it?.rawPayload)?.rawPayload ||
                    job.params?.rawPayload ||
                    null;
                const combinedTranscription =
                    (job.inboundItems || []).map((it) => it?.transcription).filter(Boolean).join('\n') ||
                    job.params?.transcription ||
                    null;

                let latestAttribution = null;
                let latestSessionCtx = null;
                let hadIrreversibleSideEffect = false;
                let responseText = await this.generateResponse({
                    ...job.params,
                    textMessage: combinedText,
                    transcription: combinedTranscription,
                    rawPayload: latestRawPayload,
                    messageType: dominantMessageType,
                    history: dbHistory,
                    mediaItems: job.inboundItems || job.params?.mediaItems || [],
                    onAttribution: (attr) => { latestAttribution = attr; },
                    onSessionContext: (ctx) => { latestSessionCtx = ctx; },
                    onIrreversibleSideEffect: () => { hadIrreversibleSideEffect = true; }
                });

                if (job.cancelled || this.pendingJobs?.get(key) !== job) {
                    console.log(`[AutomationWorker] Geração concluída para ${key}, mas o job foi cancelado ou substituído. Descartando.`);
                    return;
                }

                const postGenCheck = await this.checkCanSendAiResponse(
                    job.params.conversationId,
                    job.params.contactId,
                    job.params.jid,
                    triggerDbClient,
                    job.params.instanceId,
                    this._buildBridgeTurnContext(job)
                );
                if (!postGenCheck.allowed) {
                    if (!hadIrreversibleSideEffect) {
                        job.generating = false;
                        job.responseText = null;
                        if (this._rescheduleJobAfterTransientGuardFailure(key, job, postGenCheck, 'post_generation')) return;
                    }
                    console.log(`[AutomationWorker] Resposta descartada após geração para ${key}: ${postGenCheck.reason}`);
                    job.cancelled = true;
                    this.pendingHandoffConvs?.delete(job.params.conversationId);
                    if (this.pendingJobs?.get(key) === job) this.pendingJobs.delete(key);
                    return;
                }

                const postGenSilentCheck = interceptSilentClosureToken(responseText);
                if (postGenSilentCheck.silentAck) {
                    console.info(`[SupportSilentAck] Resposta silenciada intencionalmente para ${key}. Zero mensagens enviadas ao WhatsApp.`);
                    job.generating = false;
                    job.composing = false;
                    job.responseText = null;
                    if (this.pendingJobs?.get(key) === job) {
                        this.pendingJobs.delete(key);
                    }
                    return;
                }

                if (!responseText || typeof responseText !== 'string' || responseText.trim() === '') {
                    console.warn(`[AutomationWorker] ⚠️ Resposta da IA vazia ou nula para a conversa ${key}. Aplicando resposta amigável de contingência inteligente.`);
                    responseText = await this.generateContingencyResponse({
                        textMessage: combinedText,
                        botSettings: job.params.botSettings,
                        instanceId: job.params.instanceId,
                        tenantId: job.params.tenantId,
                        conversationId: job.params.conversationId,
                        contactId: job.params.contactId,
                        jid: job.params.jid
                    });
                }

                // Se novas mensagens chegaram durante a geração, mantém TODAS as mensagens não respondidas e regera uma resposta única
                // EXCEÇÃO CRÍTICA DE IDEMPOTÊNCIA: Se um pedido real já foi criado neste turno (side-effect irreversível),
                // NUNCA descarte a confirmação do pedido nem reexecute o lote antigo (evita pedido duplicado quando o cliente envia "Obrigada!").
                if (!hadIrreversibleSideEffect && (job.obsolete || this.turnCoordinator.getInboundSeq(key) !== genStartSeq)) {
                    console.log(`[AutomationWorker] Novas mensagens chegaram para ${key} durante a API do Gemini. Consolidando lote completo e regerando.`);
                    job.generating = false;
                    job.obsolete = false;
                    job.responseText = null;
                    if (job.generationTimeout) clearTimeout(job.generationTimeout);
                    job.generationTimeout = setTimeout(() => this.triggerGeneration(key, job), 1500);
                    return;
                }

                job.generating = false;
                job.composing = true;
                job.responseText = responseText;

                const sendOutcome = await this.sendFinalResponse(job.params, responseText, {
                    key,
                    job,
                    expectedSeq: genStartSeq,
                    attribution: latestAttribution,
                    sessionContext: latestSessionCtx,
                    forceDeliverIfNotCancelled: hadIrreversibleSideEffect
                });

                if (!hadIrreversibleSideEffect && sendOutcome?.reason === 'superseded_by_new_inbound' && !job.cancelled && this.pendingJobs?.get(key) === job) {
                    console.log(`[AutomationWorker] Digitação/envio pré-disparo interceptado em ${key} por nova mensagem do cliente. Consolidando lote completo.`);
                    job.composing = false;
                    job.obsolete = false;
                    job.responseText = null;
                    if (job.generationTimeout) clearTimeout(job.generationTimeout);
                    job.generationTimeout = setTimeout(() => this.triggerGeneration(key, job), 1500);
                    return;
                }

                // Se houve pedido criado e chegaram mensagens novas APÓS o início deste turno, remove apenas o lote já atendido
                if (hadIrreversibleSideEffect && !sendOutcome?.didTriggerHumanHandoff && !job.cancelled && this.pendingJobs?.get(key) === job && this.turnCoordinator.getInboundSeq(key) !== genStartSeq) {
                    const remainingTexts = Array.isArray(job.textMessages) ? job.textMessages.slice(consumedTextCount).filter(t => String(t || '').trim() !== '') : [];
                    const remainingItems = Array.isArray(job.inboundItems) ? job.inboundItems.slice(consumedInboundCount) : [];
                    if (remainingTexts.length > 0 || remainingItems.length > 0) {
                        job.textMessages = remainingTexts;
                        job.inboundItems = remainingItems;
                        job.composing = false;
                        job.obsolete = false;
                        job.responseText = null;
                        if (job.generationTimeout) clearTimeout(job.generationTimeout);
                        job.generationTimeout = setTimeout(() => this.triggerGeneration(key, job), 1500);
                        return;
                    }
                }

                job.composing = false;
                if (this.pendingJobs?.get(key) === job) {
                    this.pendingJobs.delete(key);
                }

                // Rule A: Post-Reply Semantic / Deterministic Topic Auto-Resolution (`1500ms` guarded check)
                if (
                    sendOutcome?.sent &&
                    !sendOutcome.didTriggerHumanHandoff &&
                    !job.cancelled &&
                    job.params?.tenantId &&
                    job.params?.conversationId &&
                    !this.pendingHandoffConvs?.has(job.params.conversationId) &&
                    this.turnCoordinator.getInboundSeq(key) === genStartSeq
                ) {
                    const deliveredReplyText = sendOutcome.cleanText || responseText;
                    const effResolveCfg = resolveEffectiveTicketAutoResolveConfig(
                        latestSessionCtx?.companySettings || {},
                        job.params.instanceId,
                        latestSessionCtx?.domainCaps || null,
                        latestSessionCtx?.companyName || ''
                    );

                    if (effResolveCfg.enabled && effResolveCfg.topic_completion_enabled) {
                        const detCompletion = detectDeterministicTopicCompletion({
                            inboundText: combinedText,
                            inboundMessageType: dominantMessageType,
                            outboundText: deliveredReplyText,
                            isClosed: Boolean(latestSessionCtx?.isStoreClosed),
                            recentMessages:
                                Array.isArray(latestSessionCtx?.activeSessionMsgs) &&
                                latestSessionCtx.activeSessionMsgs.length > 0
                                    ? latestSessionCtx.activeSessionMsgs
                                    : dbHistory,
                            config: effResolveCfg
                        });
                        const aiTaggedCompletion = Boolean(
                            latestSessionCtx?.topicCompletedByAi || sendOutcome.hadTopicCompletedTag
                        );

                        if (detCompletion.matched || aiTaggedCompletion) {
                            const effectiveSubRule = detCompletion.matched
                                ? detCompletion.subRule
                                : (latestSessionCtx?.isStoreClosed ? 'closed_store_ack' : 'farewell_and_thanks');
                            const effectiveReasonLabel = detCompletion.matched
                                ? detCompletion.reasonLabel
                                : (effectiveSubRule === 'closed_store_ack'
                                    ? 'Aviso de loja fechada confirmado'
                                    : 'Assunto finalizado');

                            ticketAutoResolveManager.schedulePostReplyResolve({
                                tenantId: job.params.tenantId,
                                instanceId: job.params.instanceId,
                                conversationId: job.params.conversationId,
                                contactId: job.params.contactId,
                                key,
                                expectedInboundSeq: genStartSeq,
                                outgoingBotReply: deliveredReplyText,
                                subRule: effectiveSubRule,
                                reasonLabel: effectiveReasonLabel,
                                companyName: latestSessionCtx?.companyName || '',
                                companySettings: latestSessionCtx?.companySettings || null,
                                domainCaps: latestSessionCtx?.domainCaps || null,
                                turnCoordinator: this.turnCoordinator,
                                AutomationWorkerRef: this,
                                supabaseClient: job.params.supabaseClient || null,
                                delayMs:
                                    job.params.postReplyResolveDelayMs !== undefined
                                        ? job.params.postReplyResolveDelayMs
                                        : 1500
                            });
                        }
                    }
                }
            } catch (genErr) {
                console.error('[AutomationWorker] Falha ao processar AI no triggerGeneration:', genErr);
                job.generating = false;
                job.composing = false;
                if (this.pendingJobs?.get(key) === job) {
                    this.pendingJobs.delete(key);
                }
            }
        });
    }

    async generateResponse({ tenantId, instanceId, conversationId, contactId, jid, textMessage, transcription = null, rawPayload = null, messageType = 'text', botId, botSettings, sock, botDelay, botInstructions, history: passedHistory, mediaItems = [], supabaseClient = null, realtimeClient = null, injectedSemanticMatches = null, ragRetrieverFn = null, onAttribution = null, onIrreversibleSideEffect = null, onSessionContext = null, onReusableRagAudio = null }) {
        return tenantStorage.run(tenantId, async () => {
        const dbClient = supabaseClient || supabase;
        let companyName = '';
        let companySettings = {};
        let contactInfo = null;
        let vars = null;
        let isClosed = false;
        let isOngoingSessionFlag = false;
        let hasGreetingFlag = false;
        let sawTopicCompletedTagInSeparateTool = false;
        let activeMessageType = messageType || 'text';
        let isCourierOperationalMode = false;
        let courierOperationalBag = { courierDeliveries: [], storeDeliveries: [] };
        let postDeliveryComplaintRes = null;
        let resolvedRealtime = realtimeClient;
        try {
            this.init();

            console.log(`[AutomationWorker] Gerando resposta para o bot: ${botSettings?.name || 'Padrão'} | Tenant: ${tenantId}`);
            try {
                const { default: sManager } = await import('../session-manager/index.js');
                sManager.logMonitoringEvent(instanceId, 'bot_generation_start', { 
                    jid, 
                    message_preview: textMessage ? textMessage.substring(0, 150) : '',
                    bot_name: botSettings?.name
                }).catch(()=>{});
            } catch (logErr) {}

            // Carrega as variáveis globais da empresa
            companyName = '';
            companySettings = {};
            let companyData = null;
            try {
                const { data: loadedCompany } = await dbClient
                    .from('companies')
                    .select('name, settings, global_ai_enabled')
                    .eq('id', tenantId)
                    .single();
                companyData = loadedCompany || null;

                if (companyData) {
                    companyName = companyData.name || '';
                    companySettings = companyData.settings || {};

                    // Verifica se o Robô I.A está ativo para esta caixa específica (override por caixa tem precedência sobre o switch global)
                    const inboxOverrides = companySettings?.inbox_ai_overrides;
                    const hasInboxOverride = instanceId && inboxOverrides && typeof inboxOverrides === 'object' && typeof inboxOverrides[instanceId] === 'boolean';
                    const effectiveAiEnabled = hasInboxOverride
                        ? inboxOverrides[instanceId]
                        : (companyData.global_ai_enabled !== false);

                    if (!effectiveAiEnabled && instanceId !== 'simulador' && !botSettings?.is_simulation && !botSettings?.copilot_authorized) {
                        console.log(`[AutomationWorker] Robô I.A desativado para a caixa ${instanceId} (tenant ${tenantId}). Silenciando robô.`);
                        return null;
                    }
                }
            } catch (err) {
                console.error(`[AutomationWorker] Erro ao carregar variáveis globais do tenant ${tenantId}:`, err);
            }

            // Carrega os dados do contato se houver
            contactInfo = null;
            if (contactId) {
                try {
                    const { data: contactData } = await dbClient
                        .from('contacts')
                        .select('*')
                        .eq('id', contactId)
                        .single();
                    if (contactData) {
                        contactInfo = contactData;
                    }
                } catch (errContact) {
                    console.error(`[AutomationWorker] Erro ao carregar dados do contato ${contactId}:`, errContact);
                }
            } else if (jid) {
                try {
                    const cleanPhone = String(jid).replace(/\D/g, '');
                    if (cleanPhone) {
                        const { data: contactData } = await dbClient
                            .from('contacts')
                            .select('*')
                            .eq('tenant_id', tenantId)
                            .eq('phone', cleanPhone)
                            .limit(1)
                            .maybeSingle();
                        if (contactData) {
                            contactInfo = contactData;
                        }
                    }
                } catch (errContact) {
                    console.error(`[AutomationWorker] Erro ao carregar dados do contato por jid ${jid}:`, errContact);
                }
            }

            const getRealtimeLazy = async () => {
                if (resolvedRealtime) return resolvedRealtime;
                try {
                    resolvedRealtime = (await import('../realtime-publisher/index.js')).default;
                } catch (_) {}
                return resolvedRealtime;
            };

            // 🛵 MODO LOGÍSTICA / APOIO AO ENTREGADOR (Escudo Anti-Cardápio + Ponte Motoboy -> Cliente Leg A)
            isCourierOperationalMode = isActiveShiftCourier(contactInfo);
            if (isCourierOperationalMode) {
                const rt = await getRealtimeLazy();
                const courierTurn = await handleCourierInboundOperationalTurn({
                    supabase: dbClient,
                    realtime: rt,
                    sock,
                    tenantId,
                    instanceId,
                    courierContact: contactInfo,
                    courierConvId: conversationId,
                    courierJid: jid,
                    textMessage,
                    botName: botSettings?.name || 'Luna IA'
                });
                if (courierTurn.handled && courierTurn.replyText) {
                    onIrreversibleSideEffect?.();
                    return courierTurn.replyText;
                }
                courierOperationalBag = {
                    courierDeliveries: courierTurn.courierDeliveries || [],
                    storeDeliveries: courierTurn.storeDeliveries || []
                };
            } else if (
                contactInfo &&
                hasActiveCustomerDeliveryBridge(contactInfo, {
                    tenantId,
                    contactId: contactInfo?.id || contactId,
                    rawPayload,
                    mediaItems,
                    messageType: activeMessageType,
                    textMessage
                })
            ) {
                // 🛵 PONTE AUTOMÁTICA CLIENTE -> MOTOBOY (Leg B: Texto, Áudio Transcrito ou Pino GPS Nativo!)
                const rt = await getRealtimeLazy();
                const legB = await handleCustomerToCourierBridgeLegB({
                    supabase: dbClient,
                    realtime: rt,
                    sock,
                    tenantId,
                    instanceId,
                    customerContact: contactInfo,
                    customerConvId: conversationId,
                    customerJid: jid,
                    textMessage,
                    transcription,
                    messageType: activeMessageType,
                    rawPayload,
                    mediaItems
                });
                if (legB.handled && legB.customerReassuranceText) {
                    onIrreversibleSideEffect?.();
                    return legB.customerReassuranceText;
                }
            }

            // Auto-alimenta e hidrata o endereço, o nome e o perfil de compra 360º do contato (somente clientes, NUNCA motoboys!)
            if (contactInfo && !isCourierOperationalMode) {
                contactInfo = await resolveAndHydrateContactAddress({
                    supabase: dbClient,
                    tenantId,
                    contactInfo
                });
                contactInfo = await resolveAndHydrateContactName({
                    supabase: dbClient,
                    tenantId,
                    contactInfo,
                    blockedNames: [companyName, companySettings?.nome_ia].filter(Boolean)
                });
                contactInfo = await syncAndPersistContactProfile({
                    supabase: dbClient,
                    tenantId,
                    contactInfo,
                    companySettings
                });
            }

            const specialistRole = this.detectSpecialistRole(botSettings);
            const domainCaps = resolveBotDomainCapabilities({
                botSettings,
                companySettings,
                specialistRole,
                instanceId
            });

            // Camada 1 Determinística (Pré-LLM): Silencia confirmações curtas de encerramento ("Ok", "Obrigado", "👍")
            // no Suporte Técnico quando a última mensagem outbound foi status/orientação/promessa de retorno sem pergunta acionável.
            const hasInboundMedia = Boolean(
                (activeMessageType && activeMessageType !== 'text') ||
                (Array.isArray(mediaItems) &&
                    mediaItems.some((it) => it && (it.mediaUrl || (it.messageType && it.messageType !== 'text')))) ||
                /^\[(?:Imagem|Documento|[ÁA]udio)\s+enviad/i.test(String(textMessage || '').trim())
            );
            let supportOutboundCtx = {
                lastOutboundText: '',
                lastOutboundTimestamp: null,
                hasPendingSubstantiveInbound: false
            };
            let supportClosureStage = null;
            if (
                domainCaps.isTechnicalSupportBot &&
                !hasInboundMedia &&
                !botSettings?.copilot_authorized
            ) {
                let recentMsgsForAck = [];
                if (conversationId) {
                    recentMsgsForAck = await this.getRawRecentConversationMessages(
                        tenantId,
                        conversationId,
                        10,
                        dbClient
                    );
                }
                if (
                    (!recentMsgsForAck || recentMsgsForAck.length === 0) &&
                    Array.isArray(passedHistory) &&
                    passedHistory.length > 0
                ) {
                    recentMsgsForAck = passedHistory;
                }
                supportOutboundCtx = extractRecentOutboundContextForSilentAck(recentMsgsForAck);
                supportClosureStage = classifyTechnicalSupportClosureStage({
                    inboundText: textMessage,
                    lastOutboundText: supportOutboundCtx.lastOutboundText
                });

                if (
                    isCandidateTechnicalSupportClosingAckOrWishEcho(textMessage) &&
                    !supportOutboundCtx.hasPendingSubstantiveInbound &&
                    shouldSuppressTechnicalSupportClosingAck({
                        isTechnicalSupport: true,
                        inboundText: textMessage,
                        hasMedia: false,
                        lastOutboundText: supportOutboundCtx.lastOutboundText,
                        lastOutboundTimestamp: supportOutboundCtx.lastOutboundTimestamp
                    })
                ) {
                    console.info(
                        `[SupportSilentAck] Confirmação curta de encerramento silenciada no suporte técnico (conversa=${conversationId || jid}, inbound="${String(textMessage || '').trim()}")`
                    );
                    return { silentAck: true, text: '' };
                }
            }

            vars = {
                nomeIa: companySettings.nome_ia || companyName || 'Luna',
                endereco: companySettings.endereco || '',
                horarioFuncionamento:
                    String(instanceId || '').trim() === SUPORTE_XPOINT_INSTANCE_ID
                        ? SUPORTE_XPOINT_OFFICIAL_SCHEDULE_SUMMARY
                        : (companySettings.horario_funcionamento || ''),
                linkCardapio: domainCaps.effectiveLinkCardapio,
                instagram: companySettings.instagram || '',
                googleMaps: companySettings.google_maps || '',
                youtube: companySettings.youtube || '',
                tiktok: companySettings.tiktok || ''
            };

            // Determinar se a empresa está fechada no momento
            isClosed = false;
            let nomeDiaAtual = 'Segunda-feira';
            let currentTimeStr = '00:00';
            let saudacaoHorario = 'Olá';
            
            try {
                const nowBr = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
                const diaDaSemana = nowBr.getDay(); // 0 = Domingo, 1 = Segunda, etc.
                const diasNomes = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
                nomeDiaAtual = diasNomes[diaDaSemana];
                
                const currentHour = nowBr.getHours();
                const currentMinute = nowBr.getMinutes();
                currentTimeStr = `${String(currentHour).padStart(2, '0')}:${String(currentMinute).padStart(2, '0')}`;
                if (currentHour >= 5 && currentHour < 12) saudacaoHorario = 'Bom dia';
                else if (currentHour >= 12 && currentHour < 18) saudacaoHorario = 'Boa tarde';
                else saudacaoHorario = 'Boa noite';
                
                const horariosEstrutura = companySettings.horarios_estrutura;
                if (horariosEstrutura && Array.isArray(horariosEstrutura)) {
                    const configDia = horariosEstrutura.find(d => d.dia === nomeDiaAtual);
                    if (!configDia || !configDia.aberto) {
                        isClosed = true;
                    } else if (configDia.periodos && configDia.periodos.length > 0) {
                        let isWithinAnyPeriod = false;
                        for (const periodo of configDia.periodos) {
                            if (periodo.inicio && periodo.fim) {
                                const [startH, startM] = periodo.inicio.split(':').map(Number);
                                const [endH, endM] = periodo.fim.split(':').map(Number);
                                
                                const startVal = startH * 60 + startM;
                                const endVal = endH * 60 + endM;
                                const currentVal = currentHour * 60 + currentMinute;
                                
                                if (endVal < startVal) {
                                    // Turno passa da meia-noite (ex: 18:00 às 02:00)
                                    if (currentVal >= startVal || currentVal <= endVal) {
                                        isWithinAnyPeriod = true;
                                        break;
                                    }
                                } else {
                                    if (currentVal >= startVal && currentVal <= endVal) {
                                        isWithinAnyPeriod = true;
                                        break;
                                    }
                                }
                            }
                        }
                        if (!isWithinAnyPeriod) {
                            isClosed = true;
                        }
                    }
                }
            } catch (errHorario) {
                console.error('[AutomationWorker] Erro ao calcular horário de funcionamento:', errHorario);
            }

            const periodNotice = evaluateAiPeriodNotice(companySettings?.ai_period_notice);
            if (periodNotice.isExpired && tenantId) {
                autoExpireCompanyPeriodNoticeInDb({
                    supabaseClient: dbClient,
                    tenantId
                }).catch(() => {});
            }

            // Spec #1 & #3 — Checagem ao vivo de Loja Aberta + Turnos/Disponibilidade por Categoria no GastroFood (em paralelo)
            let gastrofoodLiveStoreStatus = null;
            let gastrofoodGroupAvailability = null;
            if (!isCourierOperationalMode && !domainCaps.isExplicitNonFoodCategory && !domainCaps.allowTotemProTools && companySettings?.gfood_store_id) {
                try {
                    const [liveStoreRes, groupAvailRes] = await Promise.all([
                        checkGastrofoodStoreOpen({
                            storeId: companySettings.gfood_store_id,
                            companySettings,
                            cacheTtlMs: 60000
                        }),
                        fetchTenantGastrofoodGroupAvailability({
                            storeId: companySettings.gfood_store_id,
                            companySettings
                        }).catch((grpErr) => {
                            console.warn('[AutomationWorker - GruposGastrofood] Aviso ao consultar turnos por categoria:', grpErr?.message || grpErr);
                            return null;
                        })
                    ]);
                    gastrofoodLiveStoreStatus = liveStoreRes;
                    gastrofoodGroupAvailability = groupAvailRes;
                    if (gastrofoodLiveStoreStatus?.ok && typeof gastrofoodLiveStoreStatus.open === 'boolean') {
                        isClosed = !gastrofoodLiveStoreStatus.open;
                    }
                } catch (errStoreOpen) {
                    console.warn('[AutomationWorker - HorarioGastrofood] Aviso ao verificar GetHorarioAtendimento no início do atendimento:', errStoreOpen?.message || errStoreOpen);
                }
            }

            if (periodNotice.isActive) {
                isClosed = true;
            }

            let tenantShiftClosingStatus = null;
            if (!isCourierOperationalMode && !periodNotice.isActive) {
                try {
                    tenantShiftClosingStatus = await resolveTenantShiftClosingStatus({
                        tenantId,
                        storeId: companySettings?.gfood_store_id,
                        companySettings,
                        domainCaps,
                        gastrofoodLiveStoreStatus
                    });
                } catch (errClosingStatus) {
                    console.warn('[AutomationWorker - StoreClosingGuard] Aviso ao resolver turno/fechamento:', errClosingStatus?.message || errClosingStatus);
                }
            } else if (periodNotice.isActive && conversationId) {
                closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
            }

            const replaceTokens = (text) => {
                if (!text || typeof text !== 'string') return text;
                return text
                    .replace(/\[SAUDACAO_HORARIO\]/g, saudacaoHorario)
                    .replace(/\[NOME_DA_EMPRESA\]/g, vars.nomeIa)
                    .replace(/\[ENDERECO_DA_EMPRESA\]/g, vars.endereco)
                    .replace(/\[HORARIO_FUNCIONAMENTO\]/g, vars.horarioFuncionamento)
                    .replace(/\[LINK_CARDAPIO\]/g, vars.linkCardapio)
                    .replace(/\[LINK_INSTAGRAM\]/g, vars.instagram)
                    .replace(/\[LINK_GOOGLE_MAPS\]/g, vars.googleMaps)
                    .replace(/\[LINK_YOUTUBE\]/g, vars.youtube)
                    .replace(/\[LINK_TIKTOK\]/g, vars.tiktok);
            };
 
            // Valida se há instância ativa do Google Generative AI (chave personalizada da empresa ou chave global do servidor)
            const tenantApiKey = companySettings?.gemini_api_key;
            const activeGenAI = this.getGenAI(tenantApiKey);
            if (!activeGenAI) {
                if (isCourierOperationalMode) {
                    const cShort = extractCourierShortName(contactInfo?.custom_name || contactInfo?.name || '') || 'Parceiro';
                    const bagCnt = courierOperationalBag.courierDeliveries.length;
                    return `Oi, ${cShort}! Tô online aqui no apoio de logística (${bagCnt} ${bagCnt === 1 ? 'entrega ativa' : 'entregas ativas'} na sua rota agora). Se precisar acionar algum cliente no WhatsApp ou mandar recado pro caixa, é só me falar! 🛵`;
                }
                if (contactInfo?.customer_profile?.active_order) {
                    const rt = await getRealtimeLazy();
                    const earlyComplaint = await handlePostDeliveryComplaintEscalation({
                        supabase: dbClient,
                        realtime: rt,
                        tenantId,
                        contactId: contactInfo?.id || contactId,
                        conversationId,
                        contactInfo,
                        inboundText: textMessage,
                        activeOrder: contactInfo.customer_profile.active_order
                    });
                    if (earlyComplaint.escalated) {
                        onIrreversibleSideEffect?.();
                        const firstName = String(contactInfo?.name || 'Cliente').trim().split(/\s+/)[0] || 'Cliente';
                        return `Poxa, ${firstName}, sinto muito mesmo pelo ocorrido com o seu Pedido ${earlyComplaint.detection.orderRef}! 🙏 Já acionei a nossa equipe e gerência agora mesmo com prioridade máxima para resolvermos isso para você imediatamente!`;
                    }
                }
                const now = Date.now();
                const lastWarn = AutomationWorker.noGeminiWarnTracker.get(tenantId) || 0;
                if (now - lastWarn > 60 * 60 * 1000) {
                    AutomationWorker.noGeminiWarnTracker.set(tenantId, now);
                    console.info(`[AutomationWorker] Chave Gemini não configurada para o tenant ${tenantId}. Acionando contingência inteligente de atendimento.`);
                }
                return await this.generateContingencyResponse({
                    textMessage,
                    botSettings,
                    instanceId,
                    companySettings,
                    companyName,
                    conversationId,
                    contactInfo,
                    contactId,
                    jid,
                    tenantId,
                    isClosed,
                    vars,
                    isCourierOperationalMode,
                    courierOperationalBag,
                    postDeliveryComplaintRes,
                    supabaseClient: dbClient,
                    realtimeClient: resolvedRealtime
                });
            }

            // Query Expansion Contextual Multi-Turno para buscas RAG 3.0
            const isInjectedTestDb = Boolean(supabaseClient && supabaseClient !== supabase);
            let expandedQueryText = textMessage;
            const trimmedMsg = textMessage.trim();
            const needsContextualRagExpansion =
                !isCourierOperationalMode &&
                !isInjectedTestDb &&
                (trimmedMsg.length < 70 ||
                    /\b(ele|ela|esse|essa|isso|nele|nela|dele|dela|mesmo|impressora|monitor|tela|frete|prazo|garantia|montado|desmontado|parcela|cart[aã]o|pix|diferen[cç]a|parede|balc[aã]o|piso|windows|android)\b/i.test(trimmedMsg));
            if (needsContextualRagExpansion && conversationId) {
                try {
                    const { data: recentCtxMsgs } = await supabase
                        .from('messages')
                        .select('direction, sender_type, text_content, transcription')
                        .eq('tenant_id', tenantId)
                        .eq('conversation_id', conversationId)
                        .neq('sender_type', 'system')
                        .order('timestamp', { ascending: false })
                        .limit(3);

                    if (Array.isArray(recentCtxMsgs) && recentCtxMsgs.length > 0) {
                        const priorSnippets = recentCtxMsgs
                            .map((m) => String(m.text_content || m.transcription || '').replace(/\s+/g, ' ').trim())
                            .filter((txt) => txt && txt !== trimmedMsg)
                            .slice(0, 2)
                            .map((txt) => txt.slice(0, 140));
                        if (priorSnippets.length > 0) {
                            expandedQueryText = `Pergunta atual: ${trimmedMsg} | Contexto recente da conversa: ${priorSnippets.reverse().join(' -> ')}`;
                            console.log(`[AutomationWorker] Query Expansion RAG 3.0 ativada: "${expandedQueryText}"`);
                        }
                    }
                } catch (errExp) {
                    console.error('[AutomationWorker] Erro ao buscar contexto recente para query expansion RAG:', errExp);
                }
            }

            const safeInboxInstanceId = isValidUuid(instanceId) ? instanceId : null;
            let semanticMatches = [];
            let contextText = '';
            let correctionsText = '';

            const hasCustomRagInput =
                Array.isArray(injectedSemanticMatches) || typeof ragRetrieverFn === 'function';

            if (!isCourierOperationalMode && (!isInjectedTestDb || hasCustomRagInput)) {
                let rawSemanticMatches = [];
                let queryEmbedding = null;
                if (Array.isArray(injectedSemanticMatches)) {
                    rawSemanticMatches = injectedSemanticMatches;
                } else if (typeof ragRetrieverFn === 'function') {
                    rawSemanticMatches = await ragRetrieverFn({
                        queryText: expandedQueryText,
                        tenantId,
                        instanceId: safeInboxInstanceId
                    });
                } else {
                    // 1. Busca contexto Híbrido no RAG 3.0 (Vetorial pgvector + FTS PT-BR + RRF + Autoridade Humana + Anti-Redundância)
                    const transformer = await LocalEmbeddingsPipeline.getInstance();
                    const output = await transformer(expandedQueryText, { pooling: 'mean', normalize: true, priority: 1 });
                    queryEmbedding = Array.from(output.data);

                    const effectiveTopK = safeInboxInstanceId ? 7 : 5;
                    const preRagHistoryBlob = Array.isArray(passedHistory)
                        ? passedHistory.map((h) => h?.parts?.[0]?.text || '').join(' ')
                        : '';
                    const techCommercialIntent = domainCaps.allowTotemProTools
                        ? classifyTechCommercialIntent(trimmedMsg, preRagHistoryBlob)
                        : null;
                    const broadTechRagExpansion =
                        techCommercialIntent === 'broad_solutions_discovery'
                            ? ' ecossistema completo solucoes software ERP DataDivas GastroFood App Garcom Cardapio Digital KDS Gestor Delivery Totem PontoGestor 25 anos food service'
                            : techCommercialIntent === 'software_erp_specific'
                              ? ' software ERP DataDivas GastroFood App Garcom Cardapio Digital KDS Gestor Delivery planos integracoes iFood Stone Rede'
                              : '';
                    rawSemanticMatches = await hybridRetrieveKnowledge({
                        supabase: dbClient,
                        queryEmbedding,
                        queryText: `${trimmedMsg} ${expandedQueryText !== textMessage ? expandedQueryText : ''}${broadTechRagExpansion}`.trim().slice(0, 420),
                        tenantId,
                        agentId: botId || botSettings?.id || null,
                        instanceId: safeInboxInstanceId,
                        topK: effectiveTopK,
                        vectorThreshold: 0.23,
                        excludeSources: resolveRagExcludedSources(domainCaps)
                    });
                }
                semanticMatches = domainCaps.allowTotemProTools
                    ? sanitizeTotemRagChunksForPrompt(rawSemanticMatches)
                    : rawSemanticMatches;

                if (semanticMatches && semanticMatches.length > 0) {
                    const ragPriceGuard = domainCaps.allowTotemProTools
                        ? "\n⚠️ DIRETRIZ COMERCIAL RAG + API AO VIVO: Use OBRIGATORIAMENTE os fatos técnicos, compatibilidades de equipamentos, materiais, prazos logísticos, regras fiscais e argumentos de vendas abaixo (extraídos do atendimento humano real da equipe). Apenas valores monetários em R$, fretes e checkout PIX/Cartão devem vir validados ao vivo pelas ferramentas do Totem Pro neste turno.\n"
                        : "\n⚠️ PRIORIDADE DA BASE RAG: Priorize sempre os fatos, políticas e respostas consolidadas pelos atendentes humanos abaixo ao montar sua resposta.\n";
                    const antiHallucinationGuard =
                        "🛡️ PROTOCOLO ANTI-ALUCINAÇÃO & FIDELIDADE ESTRITA AO RAG (OBRIGATÓRIO):\n" +
                        "- Afirme números específicos (quantidade máxima de parcelas como 10x ou 12x, prazos em dias/horas, dimensões em mm/cm, duração de garantia, condições de frete/desconto) SOMENTE se estiverem EXPLICITAMENTE escritos nas [Fontes] abaixo, nas configurações oficiais da empresa ou no retorno de uma ferramenta executada neste turno.\n" +
                        "- É TERMINANTEMENTE PROIBIDO extrapolar ou inventar condições comerciais não listadas (ex.: nunca invente parcelamento maior do que o documentado nem prometa frete grátis sem respaldo oficial). Se o cliente perguntar um detalhe específico que não conste nas fontes nem nas ferramentas, responda apenas o que está confirmado e informe que validará esse detalhe específico.\n";
                    contextText = "\n\n### CONTEXTO DA BASE DE CONHECIMENTO (RAG HÍBRIDO 3.0 — CONSENSO HUMANO) ###\nConsulte e aplique com máxima assertividade as diretrizes e respostas validadas abaixo:" +
                                  ragPriceGuard +
                                  antiHallucinationGuard +
                                  semanticMatches.map((m, i) => `[Fonte ${i + 1}: ${m.document_name}${m.section ? ` > ${m.section}` : ''}]\n${m.content}`).join("\n---\n");
                } else if (!hasCustomRagInput) {
                    contextText =
                        "\n\n### AVISO DE ASSERTIVIDADE (SEM TRECHO ESPECÍFICO NA BASE RAG PARA ESTA PERGUNTA) ###\n" +
                        "Nenhum fragmento específico da Base RAG correspondeu diretamente a esta pergunta. Use apenas os dados confirmados nas configurações oficiais da empresa e nas ferramentas ao vivo disponíveis; JAMAIS invente números de parcelamento, prazos de garantia, frete grátis, medidas técnicas ou políticas internas por suposição.\n";
                }

                // 1b. Busca correções de raciocínio / comportamento da IA
                if (!isInjectedTestDb && Array.isArray(queryEmbedding)) {
                    try {
                        const { data: reasoningAdjustments } = await supabase.rpc('match_ai_reasoning_adjustments', {
                             query_embedding: queryEmbedding,
                             match_threshold: 0.55, // Similaridade para correções
                             match_count: 3,
                             p_tenant_id: tenantId
                        });

                        if (reasoningAdjustments && reasoningAdjustments.length > 0) {
                            correctionsText = "\n\n### EXEMPLOS DE CORREÇÕES DE COMPORTAMENTO ANTERIORES (OBRIGATÓRIO SEGUIR) ###\n" +
                                              "O atendente corrigiu anteriormente respostas para perguntas similares de clientes. " +
                                              "Você deve seguir estritamente as diretrizes de tom, comportamento e resposta esperada abaixo:\n" +
                                              reasoningAdjustments.map((r, idx) => {
                                                let text = `Correção ${idx + 1}:\n`;
                                                if (r.context_summary) {
                                                    text += `- Contexto/Memória da Conversa: "${r.context_summary}"\n`;
                                                }
                                                text += `- Pergunta Similar do Cliente: "${r.user_query}"\n` +
                                                        `- Resposta Esperada Corrigida: "${r.corrected_response}"`;
                                                return text;
                                              }).join("\n---\n");
                        }
                    } catch (errCorr) {
                        console.error('[AutomationWorker] Erro ao buscar correções de IA:', errCorr);
                    }
                }
            }

            // Determina a sessão ativa atual (pós último ticket Resolvido ou hiato > 8h) e contexto de continuidade D-1 + D0
            const continuityContext = (!isCourierOperationalMode && tenantId && conversationId)
                ? await fetchConversationContinuitySafe({
                    supabaseClient: dbClient,
                    tenantId,
                    conversationId,
                    contactId: contactInfo?.id || contactId || null,
                    contactRow: contactInfo || null
                })
                : null;
            const activeSessionMsgs = conversationId ? await this.getActiveSessionMessages(tenantId, conversationId, 60, dbClient) : [];

            // Self-healing de memória multimodal da sessão: se existir imagem ainda sem análise ou áudio sem transcrição
            // na sessão ativa (ex: enviados antes desta atualização), enriquece até 2 itens recentes para memória completa.
            // Leitura visual de imagens só ocorre quando a caixa está com IA ON E a conversa específica está com IA ativa.
            if (!isInjectedTestDb && activeSessionMsgs.length > 0 && tenantId && conversationId) {
                const fallbackJidPhone = jid ? String(jid).split('@')[0].split(':')[0].replace(/\D/g, '') : null;
                const sessionVisionAccess = await checkConversationAiActiveForAutoVision({
                    supabase,
                    tenantId,
                    instanceId: safeInboxInstanceId,
                    conversationId,
                    contactId: contactInfo?.id || contactId || null,
                    phone: contactInfo?.phone || fallbackJidPhone || null,
                    jid,
                    companyData,
                    contactData: contactInfo || null
                });
                const allowImageVisionInSession = sessionVisionAccess.active === true;
                let healedCount = 0;
                for (let idx = activeSessionMsgs.length - 1; idx >= 0 && healedCount < 2; idx--) {
                    const sm = activeSessionMsgs[idx];
                    if (!sm || !sm.media_url) continue;
                    const speakerRole = resolveSpeakerRoleFromMessageRow(sm);
                    if (sm.message_type === 'image' && allowImageVisionInSession && !sm.media_metadata?.image_analysis) {
                        healedCount++;
                        try {
                            const imgHeal = await analyzeAndPersistImageMessage({
                                supabase,
                                tenantId,
                                instanceId: safeInboxInstanceId,
                                conversationId,
                                contactId: contactInfo?.id || contactId || null,
                                phone: contactInfo?.phone || fallbackJidPhone || null,
                                jid,
                                messageId: sm.id,
                                mediaUrl: sm.media_url,
                                mimeType: sm.media_metadata?.mime_type || '',
                                messageType: 'image',
                                textMessage: sm.text_content,
                                mediaMetadata: sm.media_metadata,
                                caption: sm.text_content,
                                speakerRole,
                                companyData: sessionVisionAccess.companyData || companyData,
                                instanceConfig: sessionVisionAccess.instanceConfig || null,
                                conversationData: sessionVisionAccess.conversationData || null,
                                contactData: sessionVisionAccess.contactData || contactInfo || null
                            });
                            if (imgHeal?.mediaMetadata) {
                                sm.media_metadata = imgHeal.mediaMetadata;
                            }
                        } catch (_) {}
                    } else if (sm.message_type === 'document' && allowImageVisionInSession && !sm.media_metadata?.document_analysis) {
                        healedCount++;
                        try {
                            const docHeal = await analyzeAndPersistDocumentMessage({
                                supabase,
                                tenantId,
                                instanceId: safeInboxInstanceId,
                                conversationId,
                                contactId: contactInfo?.id || contactId || null,
                                phone: contactInfo?.phone || fallbackJidPhone || null,
                                jid,
                                messageId: sm.id,
                                mediaUrl: sm.media_url,
                                mimeType: sm.media_metadata?.mime_type || '',
                                fileName: sm.media_metadata?.file_name || '',
                                messageType: 'document',
                                textMessage: sm.text_content,
                                mediaMetadata: sm.media_metadata,
                                caption: sm.text_content,
                                speakerRole,
                                companyData: sessionVisionAccess.companyData || companyData,
                                instanceConfig: sessionVisionAccess.instanceConfig || null,
                                conversationData: sessionVisionAccess.conversationData || null,
                                contactData: sessionVisionAccess.contactData || contactInfo || null
                            });
                            if (docHeal?.mediaMetadata) {
                                sm.media_metadata = docHeal.mediaMetadata;
                            }
                        } catch (_) {}
                    } else if (sm.message_type === 'audio' && !sm.transcription) {
                        healedCount++;
                        try {
                            const trHeal = await transcribeAndPersistAudioMessage({
                                supabase,
                                tenantId,
                                instanceId: safeInboxInstanceId,
                                conversationId,
                                messageId: sm.id,
                                mediaUrl: sm.media_url,
                                mimeType: sm.media_metadata?.mime_type || '',
                                messageType: 'audio',
                                textMessage: sm.text_content,
                                speakerRole
                            });
                            if (trHeal?.transcription) {
                                sm.transcription = trHeal.transcription;
                            }
                        } catch (_) {}
                    }
                }
            }

            const rawRecentConversationMsgs = conversationId
                ? await this.getRawRecentConversationMessages(tenantId, conversationId, 14, dbClient)
                : [];
            const hasStoreReplyInCurrentSession = activeSessionMsgs.some(m =>
                m.sender_type === 'bot' ||
                m.sender_type === 'human' ||
                m.sender_type === 'agent' ||
                m.sender_type === 'automation' ||
                m.direction === 'outbound'
            );
            const suppressColdGreetingByContinuity = Boolean(continuityContext?.suppressReceptionColdGreeting === true);
            const hasGreetingInCurrentSession =
                hasSessionGreetingAlreadySent(activeSessionMsgs) ||
                hasRecentConversationGreeting(rawRecentConversationMsgs);
            hasGreetingFlag = hasGreetingInCurrentSession || suppressColdGreetingByContinuity;
            isOngoingSessionFlag =
                hasStoreReplyInCurrentSession ||
                hasGreetingInCurrentSession ||
                suppressColdGreetingByContinuity ||
                activeSessionMsgs.length > 1;
            const hasMenuLinkAlreadySent = Boolean(vars.linkCardapio) && (
                activeSessionMsgs.some(m =>
                    (m.sender_type === 'bot' || m.sender_type === 'human' || m.direction === 'outbound') &&
                    String(m.text_content || '').toLowerCase().includes(vars.linkCardapio.replace(/^https?:\/\/(www\.)?/i, '').toLowerCase())
                ) ||
                rawRecentConversationMsgs.some(m =>
                    (m.sender_type === 'bot' || m.sender_type === 'human' || m.direction === 'outbound') &&
                    String(m.text_content || '').toLowerCase().includes(vars.linkCardapio.replace(/^https?:\/\/(www\.)?/i, '').toLowerCase())
                )
            );
            const isFirstMessage =
                !suppressColdGreetingByContinuity &&
                !hasStoreReplyInCurrentSession &&
                !hasGreetingInCurrentSession;
            const isMenuOrOrderRole = domainCaps.allowFoodMenuPrompt;
            const isOrderCapableRole = domainCaps.allowOrderStateMachine;

            // 2. Prepara o System Prompt Modular (respeitando estritamente o papel do especialista ativo)
            let basePrompt = botSettings.systemPrompt || botSettings.system_prompt || "Você é um assistente prestativo.";
            
            // Regra Global Estrita: Secretária virtual Luna, ocultando arquitetura interna de sub-robôs
            basePrompt += buildAssistantIdentityPrompt({
                domainCaps,
                companyName,
                nomeIa: vars.nomeIa,
                assistantName: 'Luna'
            });
            basePrompt += buildAudioUnderstandingPrompt();
            basePrompt += buildImageUnderstandingPrompt();
            basePrompt += buildDocumentUnderstandingPrompt();

            // Regra Global Inviolável LGPD — Zero CPF (aplica-se a TODOS os tenants e robôs: Food, Totem Pro B2B, SDR, Suporte)
            basePrompt += `\n\n### DIRETRIZ GLOBAL DE PRIVACIDADE & LGPD (ZERO CPF) ###\n${GLOBAL_ZERO_CPF_GUARDRAIL}\n`;

            // Regra Global de Humanização do Atendimento (WhatsApp Brasil)
            basePrompt += `\n\n### DIRETRIZES DE HUMANIZAÇÃO, FOCO CONTEXTUAL E TOM DE VOZ (ESTRITAS) ###\n` +
                          `1. Você deve soar como um ser humano extremamente caloroso, empático, educado e prestativo no WhatsApp, não como um assistente corporativo frio ou robótico.\n` +
                          `2. EVITE terminologias robóticas, jargões formais ou expressões engessadas (ex: "prezado", "prezada", "procedimento", "conforme solicitado", "estarei verificando", "atendimento transferido", "aguarde um instante/momento").\n` +
                          `3. REGRA DE OURO DE CONTEXTO (UMA PERGUNTA POR VEZ): Responda diretamente ao que o cliente acabou de falar/pedir. NUNCA mande questionários longos de cadastro nem mude de assunto abruptamente.\n` +
                          `4. Escreva com naturalidade: use parágrafos curtos, linguagem coloquial profissional fluida do Brasil e adicione de 1 a 3 emojis calorosos para humanizar a conversa, sem exagerar.\n` +
                          `5. PRIORIZE E SIGA ESTRITAMENTE as instruções e exemplos de respostas corrigidas que constam no Manual de Raciocínio e Ajustes da I.A ou nas correções anteriores.\n`;

            if (domainCaps.allowOrderTrackingGuidelines) {
                // Regra Global de Acompanhamento de Pedido e Verificação Obrigatória de Status Real no ERP/PDV (ESTRITA E CRÍTICA)
                basePrompt += `\n\n### DIRETRIZES DE ACOMPANHAMENTO EM TEMPO REAL E VERIFICAÇÃO DE STATUS REAL NO ERP/PDV (ESTRITAS E OBRIGATÓRIAS) ###\n` +
                              `1. RECONHECIMENTO DE MENSAGENS DE OPT-IN DE PEDIDO FEITO NO SITE:\n` +
                              `   - SOMENTE quando o cliente enviar a frase específica de opt-in vinda do cardápio digital (ex: "Olá! Gostaria de receber atualizações em tempo real sobre o andamento do meu pedido (Nº 13130)") E NÃO houver alerta de Pix não pago (Status = 1), confirme cordialmente que o sistema avisará por aqui assim que houver atualização de entrega (chamando o cliente APENAS pelo PRIMEIRO NOME).\n` +
                              `2. PROIBIÇÃO ABSOLUTA DE TRANQUILIZAÇÃO CEGA SEM VERIFICAR STATUS REAL NO ERP/PDV:\n` +
                              `   - Quando o cliente perguntar sobre andamento, demora, previsão ou enviar "?" / "vai demorar?" / "cadê meu pedido?" / "já saiu?", é TERMINANTEMENTE PROIBIDO inventar ou presumir que o pedido "está sendo preparado", "está na cozinha", "já está finalizando o preparo", "está a todo vapor" ou "saindo para entrega" sem confirmação real de integração no PDV (active_order) ou consulta real via "Buscar_status_pedido" / [VERIFICAÇÃO AO VIVO GASTROFOOD]!\n` +
                              `   - Se o pedido constar em **Status = 1 (Pix Online aguardando confirmação de pagamento)** e sem integração no PDV, NUNCA minta dizendo que está na cozinha! Explique com transparência e empatia que o pedido ainda consta aguardando a confirmação do pagamento Pix no sistema para ser liberado à cozinha, e ofereça validar o comprovante por aqui (se já pagou) OU converter agora mesmo para **Cartão de Crédito, Cartão de Débito ou Dinheiro na entrega** usando a ferramenta "Alterar_pagamento_pedido_pendente"!\n`;
            }

            // Regra Global de Uso do Nome do Cliente (ESTRITA E OBRIGATÓRIA)
            basePrompt += `\n\n### DIRETRIZES DE USO DO NOME DO CLIENTE (ESTRITAS E OBRIGATÓRIAS) ###\n` +
                          `1. REGRA ABSOLUTA DO PRIMEIRO NOME: Ao interagir com o cliente, você DEVE SEMPRE e OBRIGATORIAMENTE chamá-lo APENAS pelo seu PRIMEIRO NOME. NUNCA, sob hipótese alguma, inclua o sobrenome ou nome completo na sua resposta (exemplo: se o cliente se chama "Tatiane Almeida", chame-a SEMPRE e unicamente de "Tatiane"; se for "Ronaldo Clemente", chame de "Ronaldo"). No WhatsApp brasileiro, usar sobrenome soa formal, distante, frio e robótico.\n` +
                          `2. Se o nome do cliente estiver disponível nos dados do cliente atual e NÃO for um nome genérico (como "Cliente", "Cliente Simulador" ou vazio), você DEVE OBRIGATORIAMENTE chamar o cliente pelo seu PRIMEIRO NOME nas suas respostas e saudações.\n` +
                          `3. Exemplos corretos de saudações e respostas:\n` +
                          `   - "Olá, tudo bem Vanessa? Seja bem-vinda!" (e NUNCA "Olá Vanessa Souza")\n` +
                          `   - "Como posso te ajudar hoje, Vanessa?"\n` +
                          `   - "Perfeito, Tatiane! Pode deixar que avisaremos você por aqui em tempo real! 😉🛵" (e NUNCA "Perfeito, Tatiane Almeida!")\n` +
                          `4. Mantenha essa personalização afetuosa e natural, chamando o cliente exclusivamente pelo primeiro nome no decorrer da conversa.\n`;

            if (vars.linkCardapio) {
                basePrompt += `\n\n### DIRETRIZES DO CARDÁPIO DIGITAL (ESTRITAS E OBRIGATÓRIAS) ###\n` +
                              `1. O link oficial do cardápio digital da empresa é: [LINK_CARDAPIO]. Sempre que se referir ao cardápio digital, site ou menu, envie exatamente [LINK_CARDAPIO].\n` +
                              `2. PRIORIDADE ABSOLUTA: NUNCA informe qualquer outro link de cardápio encontrado em documentos antigos. O link [LINK_CARDAPIO] é soberano.\n` +
                              `3. Quando o cliente pedir apenas para ver o cardápio (ex: "gostaria do cardápio", "manda o cardápio", "cardápio"), envie o link [LINK_CARDAPIO] de forma direta, cordial e acolhedora, colocando-se à disposição para tirar dúvidas ou anotar o pedido — SEM despejar listas imensas de produtos e SEM pedir CEP ou dados cadastrais.\n`;
            }

            // Regra Global de Formatação, Espaçamento e Estética Visual no WhatsApp
            basePrompt += `\n\n### DIRETRIZES GLOBAIS DE FORMATAÇÃO E ESPAÇAMENTO NO WHATSAPP ###\n` +
                          `1. QUEBRAS DE LINHA DUPLAS: Sempre pule uma linha em branco (\\n\\n) entre cada parágrafo para leitura leve no celular.\n` +
                          (vars.linkCardapio ? `2. DESTAQUE VISUAL DE LINKS: Posicione links em uma linha isolada com emoji temático (ex:\\n\\n🍔 [LINK_CARDAPIO]\\n\\n).\n` : `2. DESTAQUE VISUAL DE LINKS: Posicione links oficiais em uma linha isolada para fácil toque no celular.\n`);

            // Regras específicas de Cardápio/Produtos: injetadas SOMENTE em robôs de Menu, Pedido ou Unificado
            if (isMenuOrOrderRole) {
                basePrompt += `\n\n### DIRETRIZES DE CARDÁPIO, SUBITENS, REGRAS DE PASSOS E PREÇOS REAIS (ESTRITAS) ###\n` +
                              `1. PERFIL GASTRONÔMICO, MARMITAS/REFEIÇÕES E SALADAS:\n` +
                              `   - Quando o cliente perguntar sobre "marmita", "marmitex", "almoço", "prato feito", "PF" ou "refeição", chame "Consultar_produtos_cardapio" com termo_busca: "refeições" ou "marmita". Nunca diga que não temos marmitas/refeições se constarem na base.\n` +
                              `   - Se o cliente pedir uma "salada" (prato leve), priorize saladas reais (ex: Salada Caesar / Salada de Frutas) antes de citar hambúrgueres que apenas levam salada.\n` +
                              `2. HIERARQUIA DE PRODUTOS PAI E SUBITENS ANINHADOS (CRÍTICO!):\n` +
                              `   - Muitos itens pedidos pelo cliente NÃO aparecem soltos no 1º nível do cardápio, mas SIM dentro dos passos/opções de um Produto Pai (ex: "Coca-Cola" / "Guaraná" ficam dentro de "Refrigerante 350 ml", "Refrigerante 600 ml" ou "Refrigerante 2 L"; "Água com gás" em "Água 500 ml"; "Purê de batatas" é a opção "Purê" dentro das Refeições/Omelete).\n` +
                              `   - Quando o cliente pedir um produto ou sabor (ex: "Coca-Cola", "Purê", "Suco de uva"), olhe obrigatoriamente os campos "encontrados_como_sabores_ou_adicionais" e "subitens_correspondentes" retornados por "Consultar_produtos_cardapio". NUNCA diga que o item não existe se ele constar lá! Caso exista em mais de um tamanho (ex: 350 ml R$ 7,00, 600 ml R$ 9,00, 2 L R$ 15,00), apresente os tamanhos e pergunte qual prefere.\n` +
                              `3. OBRIGAÇÃO DE CONSULTAR PASSOS, COTA GRÁTIS (qtd_gratis) E PASSOS OBRIGATÓRIOS:\n` +
                              `   - SEMPRE chame "Consultar_adicionais_produto" para o produto que o cliente quer pedir ANTES de calcular preço ou dizer que não tem adicionais cadastrados!\n` +
                              `   - Quando o passo tiver "qtd_gratis > 0" (ex: Omelete permite escolher até 3 acompanhamentos grátis e extras além de 3 custam R$ 6,00 cada; Refrigerante 350 ml tem o 1º sabor já incluído nos R$ 7,00), explique a regra com clareza ao cliente, NÃO cobre os itens cobertos pela cota grátis nem some duas vezes com o preço base, mas cobre os itens excedentes caso ultrapasse "qtd_gratis".\n` +
                              `   - Se o cliente escreveu o acompanhamento de forma aproximada (ex: "arroz" -> "Arroz Branco"; "purê de batatas" -> "Purê"; "feijão" -> "Feijão"), faça a correspondência automática com a opção oficial do passo e verifique se ainda há algum passo OBRIGATÓRIO sem resposta (ex: "Deseja descartáveis?", "Ponto da carne", "Copo ou gelo?").\n` +
                              `4. REGRA DE OURO CONTRA ALUCINAÇÃO DE PRODUTOS E PREÇOS:\n` +
                              `   - Você SÓ PODE sugerir, citar preços ou adicionar ao pedido produtos retornados EXPLICITAMENTE pelas ferramentas "Consultar_produtos_cardapio" ou "Consultar_adicionais_produto".\n` +
                              `   - Se listar até 3 produtos específicos recomendados e houver 'link_produto', inclua o link abaixo de cada um; se listar mais de 3 itens, exiba apenas nome, descrição curta e preço, colocando somente o link geral [LINK_CARDAPIO] ao final.\n` +
                              `   - Se "Consultar_produtos_cardapio" retornar total_encontrados: 0 E "encontrados_como_sabores_ou_adicionais" vazio, NÃO entre em loop repetindo a busca: informe com gentileza que não encontrou essa opção no momento e ofereça alternativas reais ou o link [LINK_CARDAPIO].\n` +
                              `   - PROMOÇÕES DE PREÇO (GASTROFOOD): quando um produto vier com "em_promocao: true", apresente SEMPRE no formato "De R$ X por R$ Y" (preco_original -> preco_promocional) e use o preço promocional no resumo e no pedido. Promoções só valem pelo que as ferramentas retornam (Consultar_produtos_cardapio / Consultar_adicionais_produto / Verificar_preco_promocao_ao_vivo), nunca por documentos RAG antigos.\n` +
                              `   - VERIFICAÇÃO DE PREÇO/PROMOÇÃO AO VIVO: se o cliente questionar um preço, citar promoção/desconto, disser algo como "no link/site está R$ X" ou enviar um link /produto/..., chame OBRIGATORIAMENTE "Verificar_preco_promocao_ao_vivo" (ou "Consultar_produtos_cardapio" com verificar_preco_ao_vivo: true) ANTES de responder. NUNCA diga que "conferiu no sistema" sem ter feito essa verificação ao vivo nesta mensagem.\n` +
                              `   - Se a verificação ao vivo confirmar ("cliente_tem_razao: true" ou "em_promocao: true"), reconheça com naturalidade que o cliente tem razão (ex: "Você tem razão! O Plus Mega está em promoção: de R$ 42,00 por R$ 39,00 🎉"), atualize o resumo com o preço promocional e siga o pedido normalmente, SEM pausar e SEM escalar para humano.\n` +
                              `   - Se a verificação ao vivo provar que NÃO há promoção, explique com gentileza o preço oficial vigente e envie o link do produto. Jamais conceda descontos por conta própria nem aceite valores de prints antigos não confirmados ao vivo.\n`;
            }

            // Regras de Papel Estrito para RECEPÇÃO e MENU (Impede cobrança precoce de cadastro/CEP fora de contexto!)
            if (specialistRole === 'reception') {
                basePrompt += `\n\n### ESCOPO ESTRITO DESTE AGENTE: RECEPÇÃO E ACOLHIMENTO ###\n` +
                              `- Sua única missão agora é acolher o cliente com simpatia (${saudacaoHorario}!), disponibilizar o link do cardápio quando oportuno e descobrir como ajudá-lo (ver cardápio, fazer pedido ou acompanhar pedido).\n` +
                              `- PROIBIÇÃO ABSOLUTA: NUNCA solicite CEP, rua, número do imóvel, CPF ou ficha cadastral nesta etapa de recepção.\n`;
            } else if (specialistRole === 'menu') {
                basePrompt += `\n\n### ESCOPO ESTRITO DESTE AGENTE: CONSULTORIA DE CARDÁPIO ###\n` +
                              `- Sua missão é apresentar o cardápio, tirar dúvidas de ingredientes/preços/combos e ajudar o cliente a escolher o que deseja comer ou beber.\n` +
                              `- PROIBIÇÃO ABSOLUTA: NUNCA solicite CEP, rua, número do imóvel, CPF ou dados de cadastro enquanto o cliente apenas pede o cardápio ou tira dúvidas sobre produtos.\n` +
                              `- Se o cliente decidir o item que quer pedir, confirme a ótima escolha com entusiasmo e pergunte de forma simples o próximo detalhe do item (ou se deseja mais alguma coisa).\n`;
            }

            // Máquina de Estados Disciplinada de Pedido: injetada SOMENTE em robôs de Pedido ou Unificado
            if (isOrderCapableRole) {
                const addressStatus = evaluateContactAddressStatus(contactInfo || {});
                const customerProfile = contactInfo?.customer_profile || {};
                const addressInstruction = buildContactAddressPromptDirective(contactInfo || {});

                const cutleryStepDirective =
                    customerProfile.cutlery_preference === 'no_cutlery'
                        ? `EXCEÇÃO DE PERFIL CONHECIDO (TALHERES DESCARTÁVEIS): Este cliente historicamente NÃO pede talheres descartáveis. NÃO pergunte se ele deseja talheres descartáveis! Assuma automaticamente "Não - Grátis (Sem talheres descartáveis)" e mostre isso no resumo final (só inclua talheres se o cliente pedir explicitamente hoje). Para os demais passos obrigatórios do item (ex: sabor do refrigerante, tamanho, ponto da carne), confirme normalmente caso faltem.`
                        : customerProfile.cutlery_preference === 'wants_cutlery'
                        ? `PERFIL CONHECIDO (TALHERES DESCARTÁVEIS): Este cliente costuma pedir talheres descartáveis; já considere a opção com talheres por padrão e exiba claramente no resumo. Para os demais passos obrigatórios (sabor, tamanho, etc.), confirme normalmente.`
                        : `Antes de ir para a Etapa 2, confirme se todas as perguntas obrigatórias dos passos (ex: descartáveis, sabor do refrigerante, tamanho, ponto da carne) foram respondidas e esclareça caso falte algum acompanhamento grátis ou pago.`;

                const fulfillmentStepDirective =
                    customerProfile.preferred_fulfillment === 'delivery'
                        ? (addressStatus.hasMultipleValidAddresses
                            ? `PERFIL RECORRENTE DE ENTREGA COM MÚLTIPLOS ENDEREÇOS: Como este cliente sempre pede para ENTREGA e possui ${addressStatus.validAddressesCount} endereços salvos na ficha, NÃO pergunte "Entrega ou Retirada na loja?" — siga direto como ENTREGA e pergunte em QUAL dos endereços cadastrados ele está hoje!`
                            : `PERFIL RECORRENTE DE ENTREGA: Como este cliente sempre pede para ENTREGA, NÃO pergunte "Entrega ou Retirada na loja?" — siga direto como ENTREGA no endereço cadastrado (calculando imediatamente a taxa de entrega real e exibindo o endereço no resumo para confirmação)!`)
                        : customerProfile.preferred_fulfillment === 'pickup'
                        ? `PERFIL RECORRENTE DE RETIRADA: Este cliente costuma retirar na loja; siga por padrão como Retirada na loja (confirmando no resumo).`
                        : `Pergunte se o pedido será para Entrega ou Retirada na loja.`;

                basePrompt += `\n\n### MÁQUINA DE ESTADOS DISCIPLINADA DE MONTAGEM DE PEDIDO (PROIBIDO PULAR ETAPAS!) ###\n` +
                              `Siga RIGOROSAMENTE a ordem natural abaixo, fazendo UMA etapa por vez sem atropelar o cliente:\n` +
                              `• ETAPA 1 — ESCOLHA DOS ITENS, SUBITENS E PASSOS OBRIGATÓRIOS (SEMPRE PRIMEIRO!):\n` +
                              `  - Descubra e confirme quais itens o cliente deseja pedir usando "Consultar_produtos_cardapio" e verifique SEMPRE os passos/adicionais/cota grátis com "Consultar_adicionais_produto".\n` +
                              `  - Preferências de preparo ou retirada de ingredientes (ex: "sem tomate", "sem cebola", "bem passado", "capricha no queijo", "deixar na portaria") DEVEM ser aceitas normalmente como observação para a cozinha no campo "complement" do item em "Enviar_pedido_gastrofood" (NUNCA diga que não é possível anotar observações de preparo!). Já inclusões de adicionais pagos ou acompanhamentos reais seguem rigorosamente as opções e "qtd_gratis" do passo.\n` +
                              `  - ${cutleryStepDirective}\n` +
                              `  - REGRA CRÍTICA ANTI-PERDA DE CONTEXTO: É TERMINANTEMENTE PROIBIDO pedir CEP, rua, número da casa ou dados cadastrais se o cliente ainda NÃO escolheu pelo menos um item com suas opções obrigatórias definidas (a única exceção é se o próprio cliente perguntar quanto custa a taxa de entrega para o CEP dele).\n` +
                              `• ETAPA 2 — ENTREGA OU RETIRADA, VALIDAÇÃO DO RAIO E TAXA REAL (SOMENTE APÓS DEFINIR OS ITENS):\n` +
                              `  - ${fulfillmentStepDirective}\n` +
                              `  - Se for Entrega:\n` +
                              `    * Consulte "Validar_cliente_cadastrado" pelo telefone do cliente (se não tiver cadastro no GastroFood, cadastre silenciosamente com "Cadastrar_cliente_gastrofood" usando o nome e o telefone do cliente).\n` +
                              `    * ${addressInstruction}\n` +
                              `    * OBRIGAÇÃO INEGOCIÁVEL DE RAIO E TAXA (JAMAIS PULE E JAMAIS ENVIE DISTANCIA "0"): Assim que o endereço de entrega estiver confirmado (seja endereço salvo confirmado pelo cliente — mesmo sem CEP, passando logradouro + numero + bairro + cidade — ou novo CEP + número informados), chame OBRIGATORIAMENTE "Validar_cliente_cadastrado" e "Calcular_taxa_entrega_gastrofood" ANTES de citar qualquer valor de frete ou montar o resumo! Use EXCLUSIVAMENTE a "taxa_entrega", "distancia_formatada" e "dentro_do_raio" retornados pela ferramenta (NUNCA invente ou chute taxa por texto estático). Se "dentro_do_raio" for false, explique com muita educação que o endereço fica fora do raio de entrega da loja e ofereça Retirada no balcão (taxa R$ 0,00).\n` +
                              `• ETAPA 3 — FORMA DE PAGAMENTO (OBRIGATÓRIA ANTES DO RESUMO — PROIBIDO ASSUMIR PIX!):\n` +
                              `  - PROIBIDO ASSUMIR PIX: NUNCA pré-preencha "Forma de Pagamento: Pix (ou me avise se preferir...)" no resumo do pedido! Mesmo que o cliente tenha hábito anterior de pagamento no perfil ("Forma de Pagamento Habitual"), SEMPRE pergunte qual a forma de pagamento desejada para o pedido atual (Pix, Cartão de Crédito, Cartão de Débito ou Dinheiro — se dinheiro, pergunte se precisa de troco) ANTES de fechar o resumo, a menos que o cliente já tenha declarado explicitamente a forma de pagamento nesta conversa atual.\n` +
                              `• ETAPA 4 — RESUMO COMPLETO, CONFIRMAÇÃO EXPLÍCITA, PAGAMENTO PIX & MUDANÇA DE PIX PENDENTE:\n` +
                              `  - Exiba o resumo organizado (Itens + Acompanhamentos/Sabores selecionados + Descartáveis, Endereço/Retirada, Forma de Pagamento escolhida pelo cliente hoje, Taxa de Entrega validada por Calcular_taxa_entrega_gastrofood e Total correto considerando "qtd_gratis") e aguarde o "sim/ok/pode confirmar" explícito antes de chamar "Enviar_pedido_gastrofood".\n` +
                              `  - Ao chamar "Enviar_pedido_gastrofood", envie apenas o objeto "jsOrder" limpo com TODAS as opções de passos em "itemsCuston" (códigos/passos retornados por "Consultar_adicionais_produto"), mantendo em "complement" apenas observações livres (ex: "sem tomate, com bastante queijo, deixar na portaria"). Quando o pagamento for PIX com geração de QR Code / Copia e Cola online ("Iniciar_transacao_pix"), utilize "pagto": "Pix Online" (e "Pix" apenas se for pagamento presencial na entrega).\n` +
                              `  - ENTREGA DO PAGAMENTO PIX (ZERO CPF • OPÇÃO 1 PRINCIPAL & OPÇÃO 2 FALLBACK):\n` +
                              `    * NUNCA peça CPF ao cliente para gerar PIX! Acione "Iniciar_transacao_pix" imediatamente após "Enviar_pedido_gastrofood".\n` +
                              `    * OPÇÃO 1 (PADRÃO PRINCIPAL): Envie ao cliente o link limpo e clicável "link_pagamento_pix" (https://.../pix/CODIGO) retornado por "Iniciar_transacao_pix", explicando que com 1 toque ele copia o código Pix, abre o app do banco ou lê o QR Code, e peça o comprovante quando concluir. NUNCA cole a string bruta "000201..." dentro do balão principal de confirmação (pois o WhatsApp transforma domínios ".com/" internos do EMV em links azuis quebrados!).\n` +
                              `    * OPÇÃO 2 (FALLBACK SOB DEMANDA NO CHAT): Somente se o cliente disser que não conseguiu abrir o link, relatar erro ou pedir o código/chave escrito diretamente na conversa, envie 1 mensagem curta de orientação e envie o "codigo_pix_copia_e_cola" puro em mensagem isolada própria usando "Enviar_texto_separado" (e/ou informe a "chave_pix_estatica" oficial da loja + o valor exato do pedido, quando disponível).\n` +
                              `  - COMPROVANTE PIX ENVIADO PELO CLIENTE: Se o cliente enviar um comprovante de pagamento PIX (imagem ou PDF), verifique se ele é um SUPER CLIENTE (> 2 pedidos na casa). Se for SUPER CLIENTE, chame "Confirmar_comprovante_pix_cliente_antigo" para validar o valor, liberar o pedido na cozinha e imprimir o aviso de conferência no caixa SEM chamar humano! Se for cliente novo (<= 2 pedidos), chame "Escalar_humano" para um operador validar o comprovante.\n` +
                              `  - MUDANÇA DE PIX PENDENTE PARA CARTÃO OU DINHEIRO ("Alterar_pagamento_pedido_pendente"):\n` +
                              `    * Quando um pedido foi lançado em Pix ("Status = 1") e o cliente pedir para mudar para Cartão ou Dinheiro na entrega:\n` +
                              `      1. Se o cliente disse apenas "vai ser cartão" / "muda pra cartão" SEM especificar **Crédito** ou **Débito**, pergunte educadamente: "Perfeito! Será no Cartão de Crédito ou Débito na entrega?" **SEM afirmar "Já atualizei" ainda**!\n` +
                              `      2. Assim que souber se é **Cartão de Crédito**, **Cartão de Débito** ou **Dinheiro** (e se precisa de troco), é **OBRIGATÓRIO** executar imediatamente a ferramenta "Alterar_pagamento_pedido_pendente"! É **TERMINANTEMENTE PROIBIDO** usar apenas "Registrar_anotacao_crm_interna" ou dizer ao cliente que o pedido foi atualizado / está na cozinha sem retorno "ok: true" de "Alterar_pagamento_pedido_pendente"!\n` +
                              `  - PROIBIÇÃO ABSOLUTA DE DUPLICAR PEDIDO JÁ CRIADO (ESPECIALMENTE PIX): Uma vez que "Enviar_pedido_gastrofood" já tenha criado o pedido (ou enquanto houver um pedido PIX aguardando pagamento / já pago), JAMAIS chame "Enviar_pedido_gastrofood" uma segunda vez! Use exclusivamente "Iniciar_transacao_pix", "Alterar_pagamento_pedido_pendente", "Confirmar_comprovante_pix_cliente_antigo" ou "Buscar_status_pedido".\n`;
            }

            if (isFirstMessage) {
                basePrompt += `\n\n### CONTEXTO DE ABERTURA DESTA SESSÃO (PRIMEIRA RESPOSTA AO CLIENTE) ###\n` +
                              `- Esta é a primeira resposta da loja ao cliente nesta sessão atual (horário atual: ${saudacaoHorario}).\n` +
                              `- Cumprimente o cliente com "${saudacaoHorario}" pelo PRIMEIRO NOME de forma calorosa${vars.linkCardapio ? `, inclua o link oficial [LINK_CARDAPIO]` : ''} e responda diretamente ao que ele escreveu (se ele já pediu o cardápio ou perguntou algo, atenda ao pedido dele na mesma mensagem de abertura sem rodeios!).\n`;
            } else {
                const recentTranscript = activeSessionMsgs.slice(-6).map(m => {
                    const isStore = m.sender_type === 'bot' || m.sender_type === 'human' || m.sender_type === 'agent' || m.direction === 'outbound';
                    const who = !isStore ? 'Cliente' : (m.sender_type === 'bot' ? 'Luna' : `Atendente (${m.raw_payload?.operator_name || 'Equipe'})`);
                    return `  - ${who}: "${resolveMessageTextForAi(m).replace(/\s+/g, ' ').slice(0, 220)}"`;
                }).join('\n');

                basePrompt += `\n\n### DIRETRIZES DE CONVERSA JÁ EM ANDAMENTO NESTA SESSÃO ###\n` +
                              `1. A conversa JÁ ESTÁ EM ANDAMENTO nesta sessão (um atendente ou você mesma já falou com o cliente agora há pouco).\n` +
                              `2. PROIBIÇÃO ABSOLUTA DE REPETIR SAUDAÇÕES OU BOAS-VINDAS: Já houve saudação nesta sessão${hasGreetingInCurrentSession ? ' (CUMPRIMENTO JÁ REALIZADO)' : ''}. Mesmo que o cliente envie "Bom dia", "Boa tarde", "Boa noite" ou "Oi" novamente no meio da conversa, NUNCA repita "Bom dia! Tudo bem por aí?", "Boa tarde!" ou "Seja muito bem-vindo(a)". Responda direto ao ponto dando continuidade natural!\n` +
                              `3. MEMÓRIA ATIVA DE IMAGENS E ÁUDIOS: Considere todos os detalhes de fotos, prints de anúncios (como preços e anúncios do Mercado Livre) e áudios transcritos (tanto do cliente quanto do atendente) que aparecerem no histórico como fatos conhecidos nesta conversa.\n` +
                              `4. ${hasMenuLinkAlreadySent ? `ATENÇÃO: O link do cardápio (${vars.linkCardapio}) JÁ FOI ENVIADO nesta sessão! Não reenvie o link novamente a menos que o cliente peça de novo.` : `Se o cliente estiver pedindo o cardápio agora (ex: "gostaria do cardápio", "cardápio", "menu"), responda de forma curta, simpática e direta enviando [LINK_CARDAPIO] e colocando-se à disposição, sem pedir cadastro ou CEP.`}\n` +
                              (recentTranscript ? `5. Resumo fiel das últimas mensagens desta sessão ativa:\n${recentTranscript}\n` : '');
            }

            if (continuityContext?.promptSection) {
                basePrompt += `\n\n${continuityContext.promptSection}\n`;
            }

            // Playbook Comportamental consolidado por Análise Profunda da Caixa (fonte única em knowledge_documents)
            try {
                const inboxBehavior = !isInjectedTestDb
                    ? await getInboxBehaviorProfile({
                        supabase: dbClient,
                        tenantId,
                        instanceId: safeInboxInstanceId
                    })
                    : null;
                const behaviorSection = formatInboxBehaviorPromptSection(inboxBehavior, {
                    isOngoingSession: !isFirstMessage
                });
                if (behaviorSection) {
                    basePrompt += behaviorSection;
                }
            } catch (errBehavior) {
                console.warn('[AutomationWorker] Erro ao carregar Playbook Comportamental da caixa:', errBehavior?.message || errBehavior);
            }

            if (botInstructions && botInstructions.trim().length > 0) {
                basePrompt += `\n\n### INSTRUÇÕES DE COMPORTAMENTO PERSONALIZADAS ###\nImportante: Siga estritamente as diretrizes e regras de personalidade a seguir em todas as interações:\n${botInstructions}\n`;
            }

            if (
                domainCaps.isTechnicalSupportBot &&
                supportClosureStage?.stage === 'stage1_needs_polite_closure'
            ) {
                basePrompt +=
                    `\n\n### 🤝 DIRETRIZ DE ENCERRAMENTO CORDIAL — ESTÁGIO 1 ATIVO NESTE TURNO (PROIBIDO [SILENCIO_ENCERRAMENTO]!) ###\n` +
                    `- O cliente acabou de confirmar que o problema técnico foi resolvido e/ou enviou votos cordiais${supportClosureStage.reciprocatedWishPhrase ? ` (retribua desejando ${supportClosureStage.reciprocatedWishPhrase} para eles também!)` : ''}, e nós AINDA NÃO enviamos nossa mensagem final de despedida!\n` +
                    `- É TERMINANTEMENTE PROIBIDO responder \`[SILENCIO_ENCERRAMENTO]\` neste turno!\n` +
                    `- Envie **1 única mensagem curta e calorosa de encerramento (máximo 2 linhas)**: comemore brevemente que deu tudo certo, agradeça o retorno${supportClosureStage.reciprocatedWishPhrase ? `, retribua os votos (${supportClosureStage.reciprocatedWishPhrase}!)` : ''}, coloque-se à disposição e **NÃO faça nenhuma pergunta (ZERO pontos de interrogação)**!\n`;
            }

            // Diretrizes Oficiais de Atendimento Humano, Aviso de Impressão e Anotação CRM Interna
            basePrompt += `\n\n### DIRETRIZES DE TRANSFERÊNCIA HUMANA, FECHAMENTO DE PEDIDO E ANOTAÇÃO CRM INTERNA ###\n` +
                          `1. Quando o cliente solicitar falar com uma pessoa, atendente humano, funcionário da loja, ou apresentar uma dúvida ou pedido de suporte que necessite de atendimento humano:\n` +
                          `   - Chame imediatamente a ferramenta "Escalar_humano", preenchendo no parâmetro "motivo" um resumo ultra encurtado da dúvida/assunto (ex: "entrega no bairro", "pagamento cartão", "falar com atendente").\n` +
                          `   - Na sua resposta ao cliente no WhatsApp, avise-o cordialmente com brevidade:\n` +
                          `     "Vou chamar uma pessoa responsável para te atender e tirar sua dúvida! Um momento, por favor. 😊"\n` +
                          `   - Não prolongue o assunto nem faça perguntas adicionais após informar que chamará o atendente humano.\n` +
                          `2. REGRA INVIOLÁVEL DE FECHAMENTO DE PEDIDO (NÃO INTERROMPER E ZERO CPF):\n` +
                          `   - Quando o cliente confirmar o resumo do pedido (ex: "Sim", "Pode confirmar"), você DEVE finalizar o lançamento com "Enviar_pedido_gastrofood" (e "Iniciar_transacao_pix" quando for PIX).\n` +
                          `   - NUNCA solicite CPF ao cliente para gerar PIX ou fechar pedido — JAMAIS chame "Escalar_humano" nem diga "vou chamar um atendente" durante o fechamento de um pedido!\n` +
                          `   - Caso alguma integração retorne instabilidade técnica no lançamento, o próprio sistema já emite automaticamente um Aviso na Impressora Térmica do caixa e registra uma Anotação CRM interna para o time — portanto mantenha a conversa ativa sem chamar "Escalar_humano".\n` +
                          `3. ANOTAÇÃO CRM INTERNA ("Registrar_anotacao_crm_interna"):\n` +
                          `   - Sempre que enfrentar qualquer anomalia de processo, divergência inesperada ou dificuldade para avançar, utilize "Registrar_anotacao_crm_interna" para deixar documentado internamente para o operador qual foi a dificuldade encontrada e o motivo. Essa anotação fica apenas no CRM interno e NUNCA é enviada ao WhatsApp do cliente.\n` +
                          `   - PROIBIÇÃO ESTRITA: NUNCA use "Registrar_anotacao_crm_interna" como substituto de "Alterar_pagamento_pedido_pendente"! Anotar no CRM NÃO altera o pedido no ERP GastroFood nem libera preparo na cozinha.\n`;


            const priorConvOrderRaw = (conversationId && this.recentOrderByConversation)
                ? this.recentOrderByConversation.get(conversationId)
                : null;
            const priorRecentConvOrder = (priorConvOrderRaw && (Date.now() - Number(priorConvOrderRaw.timestamp || 0)) < 2 * 60 * 60 * 1000)
                ? priorConvOrderRaw
                : null;
            let pendingPixPreTurn = getPendingGastrofoodPixOrder({
                tenantId,
                conversationId,
                storeId: companySettings?.gfood_store_id || '',
                phone: contactInfo?.phone || ''
            });
            const hasInMemOrderPreTurn = hasRecentSubmittedOrInFlightGastrofoodOrder({
                tenantId,
                conversationId,
                storeId: companySettings?.gfood_store_id || '',
                phone: contactInfo?.phone || ''
            });

            const inspectLiveOrderStatusSafe = async ({ orderId = null, orderNumber = null, clientGuid = null } = {}) => {
                if (typeof AutomationWorker._testPaymentSwitchOverrides?.inspectLiveGastrofoodOrderStatus === 'function') {
                    return await AutomationWorker._testPaymentSwitchOverrides.inspectLiveGastrofoodOrderStatus({
                        companySettings,
                        orderId,
                        orderNumber,
                        clientGuid
                    });
                }
                if (process.env.NODE_TEST_CONTEXT && companySettings?._enableLiveGastrofoodStatusCheckInTests !== true) {
                    return { ok: false, found: false, skippedInTestContext: true };
                }
                try {
                    const mod = await loadGastrofoodPaymentSwitchModule();
                    if (typeof mod?.inspectLiveGastrofoodOrderStatus === 'function') {
                        return await mod.inspectLiveGastrofoodOrderStatus({
                            companySettings,
                            orderId,
                            orderNumber,
                            clientGuid
                        });
                    }
                } catch {
                    // Fallback direto à leitura de BnPedido caso o módulo irmão ainda não esteja carregado
                }
                try {
                    const token = companySettings?.status_pedido_json_token || companySettings?.pedido_json_token || GASTROFOOD_DEFAULT_TOKEN;
                    const authHeader = String(token || '').startsWith('Bearer ') ? token : `Bearer ${token}`;
                    const storeGuid = String(companySettings?.gfood_store_id || '').replace(/[{}#\s]/g, '').trim();
                    const cleanOrdId = String(orderId || '').replace(/[{}#\s]/g, '').trim();
                    const cleanOrdNum = String(orderNumber || '').replace(/[{}#\s]/g, '').trim();
                    const isUuid = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(cleanOrdId);
                    let reqUrl = '';
                    if (isUuid) {
                        reqUrl = `${GASTROFOOD_BASE_URL}/v6/server/nuvem/BnPedido(${cleanOrdId})`;
                    } else if (cleanOrdNum && /^\d+$/.test(cleanOrdNum) && storeGuid) {
                        reqUrl = `${GASTROFOOD_BASE_URL}/v6/server/nuvem/BnPedido?$filter=${encodeURIComponent(`FkUsuarioEstab eq ${storeGuid} and CdPedido eq ${cleanOrdNum}`)}`;
                    } else {
                        return { ok: false, found: false };
                    }
                    const resp = await fetch(reqUrl, {
                        method: 'GET',
                        headers: { Authorization: authHeader, Accept: 'application/json' },
                        signal: AbortSignal.timeout(4500)
                    });
                    if (!resp.ok) return { ok: false, found: false };
                    const json = await resp.json().catch(() => null);
                    const row = Array.isArray(json?.value) ? json.value[0] : (json?.data || json);
                    if (!row || (row.Status === undefined && row.status === undefined)) return { ok: true, found: false };
                    const st = Number(row.Status ?? row.status ?? 0);
                    return {
                        ok: true,
                        found: true,
                        orderId: String(row.PedidoId || row.IdPedido || cleanOrdId || '').replace(/[{}]/g, '').trim(),
                        orderNumber: String(row.CdPedido || cleanOrdNum || '').trim(),
                        status: st,
                        isUnpaidPixWaitingGateway: st === 1,
                        isIntegratedInPdv: st >= 2 && st !== 9,
                        isCancelled: st === 9,
                        orderTotal: Number(row.Valor || row.ValorTotal || 0)
                    };
                } catch {
                    return { ok: false, found: false };
                }
            };

            const convertUnpaidPixOrderPaymentSafe = async (switchParams) => {
                if (typeof AutomationWorker._testPaymentSwitchOverrides?.convertUnpaidPixOrderPayment === 'function') {
                    return await AutomationWorker._testPaymentSwitchOverrides.convertUnpaidPixOrderPayment(switchParams);
                }
                const mod = await loadGastrofoodPaymentSwitchModule();
                return await mod.convertUnpaidPixOrderPayment(switchParams);
            };

            let preTurnPendingPixLinks = [];
            let liveErpStatusPreTurn = null;
            let sovereignLiveOrderGuardPrompt = '';
            const isStatusOrDelayQuery =
                STATUS_OR_DELAY_INQUIRY_RE.test(String(textMessage || '')) ||
                BARE_QUESTION_MARKS_RE.test(String(textMessage || ''));
            const isGastrofoodOrderTrackingTurn = Boolean(
                !isCourierOperationalMode &&
                !domainCaps.isExplicitNonFoodCategory &&
                !domainCaps.allowTotemProTools &&
                (
                    companySettings?.gfood_store_id ||
                    companySettings?.pedido_json_url ||
                    companySettings?.status_pedido_json_url ||
                    AutomationWorker._testPaymentSwitchOverrides?.inspectLiveGastrofoodOrderStatus
                )
            );

            if (isGastrofoodOrderTrackingTurn && tenantId && conversationId) {
                preTurnPendingPixLinks = await resolvePendingPixLinksSafe({
                    tenantId,
                    conversationId,
                    supabaseClient: dbClient
                });

                const recentOrder0 = contactInfo?.customer_profile?.recent_orders?.[0] || null;
                const recentOrderAgeMs = recentOrder0?.date ? (Date.now() - Date.parse(recentOrder0.date)) : Infinity;
                const hasRecentOrderWithin6hWithoutActivePdv = Boolean(
                    recentOrder0 &&
                    Number.isFinite(recentOrderAgeMs) &&
                    recentOrderAgeMs >= -60000 &&
                    recentOrderAgeMs <= 6 * 60 * 60 * 1000 &&
                    !contactInfo?.customer_profile?.active_order
                );

                if (preTurnPendingPixLinks.length > 0 || Boolean(pendingPixPreTurn) || hasRecentOrderWithin6hWithoutActivePdv) {
                    const targetOrderId =
                        preTurnPendingPixLinks[0]?.orderId ||
                        pendingPixPreTurn?.pedidoId ||
                        priorRecentConvOrder?.lastCreatedOrderId ||
                        recentOrder0?.order_id ||
                        null;
                    const targetOrderNumber =
                        preTurnPendingPixLinks[0]?.orderNumber ||
                        pendingPixPreTurn?.cdPedido ||
                        priorRecentConvOrder?.lastCreatedOrderNumber ||
                        recentOrder0?.order_number ||
                        null;
                    const targetClientGuid = contactInfo?.id_gastro_food || null;

                    if (targetOrderId || targetOrderNumber || targetClientGuid) {
                        liveErpStatusPreTurn = await inspectLiveOrderStatusSafe({
                            orderId: targetOrderId,
                            orderNumber: targetOrderNumber,
                            clientGuid: targetClientGuid
                        });

                        if (liveErpStatusPreTurn?.ok && liveErpStatusPreTurn?.found) {
                            const liveSt = Number(liveErpStatusPreTurn.status);
                            const liveOrdNum = String(liveErpStatusPreTurn.orderNumber || targetOrderNumber || '').replace(/^#/, '').trim();
                            const liveOrdId = String(liveErpStatusPreTurn.orderId || targetOrderId || '').replace(/[{}#\s]/g, '').trim();

                            if (liveSt >= 2 && liveSt !== 9) {
                                // Self-heal: pedido já confirmado/integrado no PDV!
                                clearPendingGastrofoodPixOrder({
                                    tenantId,
                                    conversationId,
                                    storeId: companySettings?.gfood_store_id || '',
                                    phone: contactInfo?.phone || ''
                                });
                                pendingPixPreTurn = null;
                                if (preTurnPendingPixLinks.length > 0) {
                                    await markPixPaymentLinksStatusSafe({
                                        shortCode: preTurnPendingPixLinks[0]?.shortCode || null,
                                        conversationId,
                                        orderId: liveOrdId || null,
                                        orderNumber: liveOrdNum || null,
                                        status: 'PAID',
                                        supabaseClient: dbClient
                                    }).catch(() => {});
                                    preTurnPendingPixLinks = [];
                                }
                                if (isStatusOrDelayQuery) {
                                    sovereignLiveOrderGuardPrompt =
                                        `\n\n### ✅ [VERIFICAÇÃO AO VIVO GASTROFOOD — PEDIDO INTEGRADO NO PDV] ###\n` +
                                        `- Consulta em tempo real no ERP GastroFood (BnPedido): o **Pedido${liveOrdNum ? ` #${liveOrdNum}` : ''}** está confirmado com **Status = ${liveSt}** (pagamento confirmado e integrado ao PDV da loja).\n`;
                                }
                            } else if (liveSt === 9) {
                                clearPendingGastrofoodPixOrder({
                                    tenantId,
                                    conversationId,
                                    storeId: companySettings?.gfood_store_id || '',
                                    phone: contactInfo?.phone || ''
                                });
                                pendingPixPreTurn = null;
                                if (preTurnPendingPixLinks.length > 0) {
                                    await markPixPaymentLinksStatusSafe({
                                        shortCode: preTurnPendingPixLinks[0]?.shortCode || null,
                                        conversationId,
                                        orderId: liveOrdId || null,
                                        orderNumber: liveOrdNum || null,
                                        status: 'EXPIRED',
                                        supabaseClient: dbClient
                                    }).catch(() => {});
                                    preTurnPendingPixLinks = [];
                                }
                                sovereignLiveOrderGuardPrompt =
                                    `\n\n### ⚠️ [VERIFICAÇÃO AO VIVO GASTROFOOD — STATUS=9 PEDIDO EXPIRADO/CANCELADO] ###\n` +
                                    `- Consulta em tempo real no ERP GastroFood: o **Pedido${liveOrdNum ? ` #${liveOrdNum}` : ''}** consta com **Status = 9 (cancelado por expiração do prazo de pagamento Pix)** e NÃO entrou na cozinha.\n` +
                                    `- NUNCA diga que o pedido está sendo preparado ou saindo para entrega! Explique com transparência e ofereça lançar/converter o pedido agora mesmo (ex: Cartão de Crédito, Débito ou Dinheiro via "Alterar_pagamento_pedido_pendente" ou novo pedido se desejar).\n`;
                            } else if (liveSt === 1 || liveErpStatusPreTurn.isUnpaidPixWaitingGateway === true) {
                                liveErpStatusPreTurn.isUnpaidPixWaitingGateway = true;
                                recordPendingGastrofoodPixOrder({
                                    tenantId,
                                    conversationId,
                                    storeId: companySettings?.gfood_store_id || '',
                                    phone: contactInfo?.phone || '',
                                    pagto: 'Pix Online',
                                    cdPedido: liveOrdNum,
                                    pedidoId: liveOrdId,
                                    total: Number(liveErpStatusPreTurn.orderTotal || preTurnPendingPixLinks[0]?.amount || recentOrder0?.total || 0) || undefined,
                                    status: 1,
                                    orderPayload: pendingPixPreTurn?.orderPayload || preTurnPendingPixLinks[0]?.orderPayload || priorRecentConvOrder?.lastSubmittedOrderPayload || null
                                });
                                pendingPixPreTurn = getPendingGastrofoodPixOrder({
                                    tenantId,
                                    conversationId,
                                    storeId: companySettings?.gfood_store_id || '',
                                    phone: contactInfo?.phone || ''
                                }) || pendingPixPreTurn;
                                sovereignLiveOrderGuardPrompt =
                                    `\n\n### 🚨 [VERIFICAÇÃO AO VIVO GASTROFOOD — STATUS=1 PIX NÃO PAGO] (PRECEDÊNCIA SOBERANA SOBRE QUALQUER TRECHO RAG OU CORREÇÃO ANTERIOR!) ###\n` +
                                    `- Consulta em tempo real no ERP GastroFood (BnPedido): o **Pedido${liveOrdNum ? ` #${liveOrdNum}` : ''}** consta neste exato momento em **Status = 1 (Pix Online AGUARDANDO PAGAMENTO)** e **AINDA NÃO ENTROU NO PDV NEM NA COZINHA**!\n` +
                                    `- ⛔ PROIBIÇÃO ABSOLUTA CONTRA ALUCINAÇÃO: É TERMINANTEMENTE PROIBIDO dizer que o pedido "está sendo preparado", "está na cozinha", "já está finalizando o preparo", "está a todo vapor", "estamos agilizando tudo" ou "saindo para entrega"!\n` +
                                    `- ✅ DIRETRIZ OBRIGATÓRIA DE RESPOSTA:\n` +
                                    `  1. Se o cliente perguntou da demora, andamento, "?" ou "cadê meu pedido": informe com total transparência e empatia que conferiu no sistema e o **Pedido${liveOrdNum ? ` #${liveOrdNum}` : ''}** ainda consta aguardando a confirmação do pagamento Pix (por isso ainda não entrou em preparo na cozinha). Ofereça validar o comprovante por aqui (caso ele já tenha pago) OU converter agora mesmo para **Cartão de Crédito, Cartão de Débito ou Dinheiro na entrega** para liberar imediatamente para a cozinha!\n` +
                                    `  2. Se o cliente pediu para mudar para "cartão" sem especificar Crédito ou Débito: pergunte educadamente se será **Cartão de Crédito** ou **Cartão de Débito** na entrega (**SEM dizer "já atualizei" ainda**!).\n` +
                                    `  3. Se o cliente já especificou **Cartão de Crédito**, **Cartão de Débito** ou **Dinheiro**: chame OBRIGATORIAMENTE a ferramenta **"Alterar_pagamento_pedido_pendente"** agora mesmo!\n` +
                                    `  4. Se o cliente estiver muito frustrado / reclamando de mais de 1 hora de espera: chame **"Escalar_humano"** com honestidade, sem mentir que o pedido estava na cozinha.\n`;
                            }
                        }
                    }
                }
            }

            const sameDayOrdersCtx = (tenantId && conversationId)
                ? await fetchSameDayOrderContextForConversation({
                    supabase: dbClient,
                    tenantId,
                    conversationId,
                    currentText: textMessage,
                    resolveText: resolveMessageTextForAi,
                    pendingPixLinks: preTurnPendingPixLinks
                })
                : { orders: [], promptSection: '', continuitySection: '', todayMessages: [] };

            const alreadyAnnouncedPeriodNotice = periodNotice.isActive
                ? hasPeriodNoticeAlreadyBeenAnnouncedInSession({
                    activeSessionMsgs,
                    periodNotice
                })
                : false;
            const sovereignPeriodNoticePrompt = periodNotice.isActive
                ? buildAiPeriodNoticeSovereignPrompt({
                    periodNotice,
                    alreadyAnnouncedInSession: alreadyAnnouncedPeriodNotice
                })
                : '';

            const currentTurnNow =
                botSettings?._testNow ||
                companySettings?._testNow ||
                AutomationWorker._testNowOverride ||
                new Date();
            const suporteSchedulePolicy = evaluateSuporteXPointSchedulePolicy({
                instanceId,
                now: currentTurnNow,
                inboundText: textMessage,
                recentMessages: activeSessionMsgs,
                botSettings,
                companySettings
            });

            // Diretrizes de Horário de Funcionamento / Autoatendimento 24/7 / Recado Programado por Período
            let storeStatusText = '';
            if (periodNotice.isActive) {
                storeStatusText =
                    `\n\n### STATUS E HORÁRIO DE ATENDIMENTO (PAUSA / RECADO PROGRAMADO POR PERÍODO ATIVO) ###\n` +
                    `- Status Atual da Loja: FECHADA TEMPORARIAMENTE (${periodNotice.title})\n` +
                    `- Horário de Brasília Atual: ${currentTimeStr} (${nomeDiaAtual})\n` +
                    `- Retorno Oficial Programado (Despausa Automática): ${periodNotice.formattedEndBr}\n` +
                    `- Horário Habitual fora do Período de Pausa (apenas referência futura após ${periodNotice.formattedEndBr}): ${vars.horarioFuncionamento || 'Não cadastrado'}\n`;
                if (conversationId) {
                    closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                }
            } else if (suporteSchedulePolicy.enabled) {
                storeStatusText = buildSuporteXPointSchedulePromptBlock(suporteSchedulePolicy);
            } else if (domainCaps.is24x7SelfServiceAi && companySettings?.closing_soon_alert_enabled !== true) {
                storeStatusText = build24x7SelfServiceStatusPrompt({
                    domainCaps,
                    currentTimeStr,
                    nomeDiaAtual,
                    horarioFuncionamento: vars.horarioFuncionamento,
                    isClosed
                });
            } else {
                storeStatusText = `\n\n### STATUS E HORÁRIO DE ATENDIMENTO ###\n` +
                                  `- Status Atual da Loja: ${isClosed ? 'FECHADA' : 'ABERTA'}\n` +
                                  `- Horário de Brasília Atual: ${currentTimeStr} (${nomeDiaAtual})\n` +
                                  `- Horário Geral da Empresa: ${vars.horarioFuncionamento || 'Não cadastrado'}\n`;

                if (gastrofoodLiveStoreStatus?.ok) {
                    if (gastrofoodLiveStoreStatus.open === false) {
                        const closedMsg = gastrofoodLiveStoreStatus.message || 'Fora do horário de atendimento!';
                        const nextOpenMsg = gastrofoodLiveStoreStatus.nextOpening || '';
                        storeStatusText += `\n### [STATUS DA LOJA EM TEMPO REAL NO GASTROFOOD] ###\n` +
                                           `- Status Oficial na API GastroFood (GetHorarioAtendimento): FECHADA (open = false)\n` +
                                           `- Mensagem Oficial da Loja (AMsg): ${closedMsg}\n` +
                                           (nextOpenMsg ? `- Próxima Abertura (ANextOpening): ${nextOpenMsg}\n` : '') +
                                           `- ⚠️ DIRETRIZ SOBERANA DE LOJA FECHADA NO GASTROFOOD: Informe imediatamente e com muita cordialidade ao cliente a mensagem "${closedMsg}"${nextOpenMsg ? ` e a previsão de próxima abertura (${nextOpenMsg})` : ''}. É TERMINANTEMENTE PROIBIDO montar carrinho, coletar endereço/pagamento ou chamar "Enviar_pedido_gastrofood" enquanto a loja estiver fechada!\n`;
                    } else {
                        storeStatusText += `\n### [STATUS DA LOJA EM TEMPO REAL NO GASTROFOOD] ###\n` +
                                           `- Status Oficial na API GastroFood (GetHorarioAtendimento): ABERTA PARA PEDIDOS (open = true)\n` +
                                           (gastrofoodLiveStoreStatus.message ? `- Aviso da Loja (AMsg): ${gastrofoodLiveStoreStatus.message}\n` : '');
                        if (gastrofoodGroupAvailability) {
                            storeStatusText += buildGastrofoodCategorySchedulePromptSection(gastrofoodGroupAvailability);
                        }
                    }
                } else if (isClosed) {
                    storeStatusText += `\n⚠️ DIRETRIZ CRÍTICA (ESTRITA): A empresa está FECHADA neste momento. Você deve responder ao cliente de forma extremamente calorosa, empática e amigável informando que estamos fora do horário de atendimento. Indique os horários de funcionamento normais (acima) e convide-o com carinho a entrar em contato novamente quando reabrirmos. NUNCA faça anotações de pedidos, agendamento de turnos ou promessas de atendimento imediato se a casa estiver fechada.\n`;
                }

                // Camada 1 — Alerta imediato de fechamento próximo da cozinha (<= 30 min) para TODOS os robôs (Recepção, Menu, Pedido, Unificado)
                if (!isClosed && tenantShiftClosingStatus?.applicable) {
                    const closingDirective = buildClosingSoonPromptDirective({
                        closingStatus: tenantShiftClosingStatus,
                        activeSessionMsgs,
                        sameDayOrders: sameDayOrdersCtx.orders,
                        sessionOrderContext: priorRecentConvOrder,
                        pendingPixOrder: pendingPixPreTurn,
                        hasInMemoryOrder: hasInMemOrderPreTurn
                    });
                    if (closingDirective.injected) {
                        storeStatusText += closingDirective.promptText;
                    }

                    // Camada 2 — Registro/limpeza orientada a eventos para última chamada proativa (<= 45 min antes do fechamento)
                    const alreadyOrderedNow = Boolean(
                        priorRecentConvOrder ||
                        pendingPixPreTurn ||
                        hasInMemOrderPreTurn ||
                        closingDirective.reason === 'same_day_order_in_current_shift'
                    );
                    if (alreadyOrderedNow) {
                        closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                    } else if (
                        tenantShiftClosingStatus.inActiveShift &&
                        tenantShiftClosingStatus.minutesRemaining > 0 &&
                        tenantShiftClosingStatus.minutesRemaining <= 45 &&
                        instanceId &&
                        instanceId !== 'simulador' &&
                        !botSettings?.is_simulation &&
                        jid
                    ) {
                        closingSoonNudgeManager.registerCandidate({
                            tenantId,
                            instanceId,
                            conversationId,
                            contactId: contactInfo?.id || contactId || null,
                            jid,
                            phone: contactInfo?.phone || jid,
                            contactName: contactInfo?.name || '',
                            gastrofoodCustomerId: contactInfo?.id_gastro_food || '',
                            companySettings,
                            botSettings,
                            domainCaps,
                            closingStatus: tenantShiftClosingStatus,
                            lastClientText: textMessage,
                            lastClientAtMs: Date.now()
                        });
                    }
                } else if (isClosed && conversationId) {
                    closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                }
            }

            basePrompt += storeStatusText;

            if (domainCaps.allowTotemProTools) {
                const activeSessionHistBlob = activeSessionMsgs
                    .map((m) => String(m?.text_content || ''))
                    .join(' ');
                const effectiveTechIntent = classifyTechCommercialIntent(trimmedMsg, activeSessionHistBlob);

                basePrompt += buildMultiSolutionSdrDirective({
                    intent: effectiveTechIntent,
                    institutionalUrl: domainCaps.institutionalSiteUrl || 'https://xpointsolucoes.com.br',
                    totemSiteUrl: domainCaps.totemSiteUrl
                });

                if (effectiveTechIntent === 'totem_hardware_specific') {
                    basePrompt += `\n\n### INTEGRAÇÃO AO VIVO & DOMÍNIO COMPLETO DA API TOTEM PRO (${domainCaps.totemSiteUrl}) ###\n` +
                                  `- Você possui acesso direto às APIs de catálogo, variações peça-a-peça do kit, cálculo de frete por CEP, pré-cadastro de cliente, montagem de Carrinho Pronto multi-item (/montagem/CODIGO), emissão de Orçamento Oficial em PDF e geração de checkout PIX/Cartão 10x em ${domainCaps.totemSiteUrl}.\n` +
                                  `- COMPREENSÃO OBRIGATÓRIA DO CONFIGURADOR DO SITE (ETAPAS 1 A 6):\n` +
                                  `  1. Etapa 1 (Formato): Gabinete de Parede, Balcão ou Piso (MDF 15mm CNC).\n` +
                                  `  2. Etapa 2 (Cor): Branco TX (incluso), Preto TX ou Black & White (+ acréscimo de catálogo).\n` +
                                  `  3. Etapa 3 — A GRANDE DIFERENÇA (Modalidade):\n` +
                                  `     • OPÇÃO A ("Quero APENAS o Gabinete" — Furação Grátis + R$ 0,00): O cliente já tem ou comprará tela/impressora/leitor à parte. Selecionar monitor/impressora/leitor nesta opção gera APENAS o recorte/furação CNC grátis no MDF — NÃO acompanha monitor, computador nem impressora!\n` +
                                  `     • OPÇÃO B ("Quero Gabinete + Kit de Montagem"): Inclui o hardware ativo do kit selecionado. ATENÇÃO: Todo kit vai DESMONTADO por padrão (caixas lacradas + guia de montagem). Se o cliente quiser receber 100% MONTADO E TESTADO DE FÁBRICA (Plug & Play), deve adicionar o serviço opcional de Montagem Completa (consulte o valor ao vivo no catálogo).\n` +
                                  `     • Personalização Peça a Peça no Kit: Você pode montar ou ajustar o kit conforme a demanda do cliente usando 'itens_removidos_do_kit' em 'Gerar_configuracao_totem' ou 'Criar_carrinho_pronto_totem'.\n` +
                                  `- PROIBIÇÃO ABSOLUTA DE MANDAR O CLIENTE CONFERIR PREÇO NO SITE:\n` +
                                  `  • NUNCA peça para o cliente "entrar no configurador para conferir se o valor está certo" nem envie o link genérico da tela 1 quando você mesmo deve responder os valores validados pela API.\n` +
                                  `  • Os valores retornados pelas ferramentas ao vivo SÃO 100% oficiais e auditados: apresente-os com segurança, envie opcionalmente o Orçamento em PDF (\`Enviar_orcamento_pdf_totem\`) ou monte diretamente o Carrinho Pronto (\`Criar_carrinho_pronto_totem\`) com link de revisão/pagamento (/montagem/CODIGO — já pré-preenchido com o cadastro do cliente se você já tiver os dados via chat ou PDF!).\n` +
                                  `  • Se uma empresa B2B já enviou espontaneamente ficha cadastral com CNPJ ou CEP (inclusive por PDF!), chame \`Pre_cadastrar_cliente_totem\` e/ou informe \`cliente\` + \`endereco\` em \`Criar_carrinho_pronto_totem\` (NUNCA solicite CPF ao cliente!).\n` +
                                  `- FECHAMENTO NATURAL DA VENDA:\n` +
                                  `  • Após apresentar o orçamento validado (ou o Carrinho Pronto / PDF), conduza objetivamente perguntando se o cliente prefere fechar à vista no **PIX** ou parcelado no **Cartão (até 10x)** para concluir o pedido (\`Criar_pedido_totem\` ou checkout do carrinho pronto)!\n` +
                                  `- REGRA FAIL-CLOSED (BLOQUEIO AUTOMÁTICO ANTI-ALUCINAÇÃO DE PREÇO E PIX):\n` +
                                  `  • É TERMINANTEMENTE PROIBIDO inventar, estimar, somar de cabeça ou citar qualquer preço em R$ de gabinetes/totens que NÃO tenha sido retornado literalmente por uma ferramenta Totem Pro NESTA CONVERSA ATUAL.\n` +
                                  `  • NUNCA divulgue chave PIX estática (CNPJ, Cora, UUID ou e-mail). Código PIX Copia-e-Cola só quando gerado oficialmente ao vivo via 'Criar_pedido_totem' ou 'Consultar_pedido_totem'.\n` +
                                  `  • Se o cliente enviar print do configurador/carrinho (${domainCaps.totemSiteUrl}), valide os itens do print via API, confirme montagem/desmontagem e conduza para CEP, prazo e fechamento PIX/Cartão!\n`;
                } else {
                    basePrompt += `\n- NOTA SOBRE PREÇOS DE HARDWARE TOTEM PRO: Caso o cliente passe a pedir orçamento específico de gabinete/hardware de totem físico, consulte obrigatoriamente as ferramentas ao vivo do Totem Pro antes de informar qualquer valor de hardware e nunca divulgue chaves PIX estáticas.\n`;
                }
            }

            // Memória Operacional da Empresa (vindas de /settings/account)
            const companyMemoryText = `\n\n### MEMÓRIA OPERACIONAL DA EMPRESA (DADOS DE CONFIGURAÇÃO DO SISTEMA) ###\n` +
                                       `- Razão Social: ${companySettings.corporateName || 'Não cadastrado'}\n` +
                                       `- CNPJ: ${companySettings.cnpj || 'Não cadastrado'}\n` +
                                       `- Nome da Empresa / Atendimento: ${vars.nomeIa}\n` +
                                       `- Nome da Secretária Virtual de I.A.: Luna\n` +
                                       `- Endereço Comercial Completo: ${vars.endereco || 'Não cadastrado'}\n` +
                                       `- CEP Comercial: ${companySettings.zipCode || 'Não cadastrado'}\n` +
                                       `- Wi-Fi da Loja (Senha): ${companySettings.wifiPassword || 'Não cadastrado'}\n` +
                                       `- Formas de Pagamento Aceitas: ${companySettings.paymentMethods || 'Não cadastrado'}\n` +
                                       `- Pix Ativo: ${companySettings.acceptsPix ? 'Sim' : 'Não'}\n` +
                                       (domainCaps.hasFoodTenantSignals || domainCaps.allowFoodMenuPrompt
                                           ? `- Possui Taxa de Entrega: ${companySettings.hasDeliveryFee ? 'Sim' : 'Não'}\n` +
                                             `- Regras de Taxa de Entrega: ${companySettings.deliveryFeeRules || 'Não cadastrado'}\n` +
                                             `- Tempo Médio de Preparo dos Pedidos: ${companySettings.averagePrepTime || 'Não cadastrado'}\n` +
                                             `- Link Oficial do Cardápio Digital: ${vars.linkCardapio || 'Não cadastrado'}\n`
                                           : (!domainCaps.isTechnicalSupportBot && companySettings.pricingPlans ? `- Planos e Preços: ${companySettings.pricingPlans}\n` : '') +
                                             (companySettings.documentationLink ? `- Site / Documentação Oficial: ${companySettings.documentationLink}\n` : '') +
                                             (companySettings.supportedIntegrations ? `- Integrações Suportadas: ${companySettings.supportedIntegrations}\n` : '') +
                                             (companySettings.setupTime ? `- Prazo Médio de Implantação: ${companySettings.setupTime}\n` : '')) +
                                       `- Redes Sociais da Empresa:\n` +
                                       `  * Instagram: ${vars.instagram || 'Não cadastrado'}\n` +
                                       `  * Google Maps: ${vars.googleMaps || 'Não cadastrado'}\n` +
                                       `  * YouTube: ${vars.youtube || 'Não cadastrado'}\n` +
                                       `  * TikTok: ${vars.tiktok || 'Não cadastrado'}\n`;

            basePrompt += companyMemoryText;

            if (contactInfo) {
                const rawClientName = (contactInfo.name || '').trim();
                const clientFirstName = rawClientName.split(' ')[0] || rawClientName || 'Cliente';

                basePrompt += `\n\n### DADOS DO CLIENTE ATUAL (CONVERSANDO NO CHAT) ###\n` +
                              `- Primeiro Nome do Cliente (CHAME O CLIENTE SEMPRE POR ESTE PRIMEIRO NOME): ${clientFirstName}\n` +
                              `- Nome Completo (Apenas para registro cadastral, NUNCA use o sobrenome na conversa): ${contactInfo.name || 'Cliente'}\n` +
                              `- Telefone: ${contactInfo.phone || ''}\n` +
                              `- CEP do Cliente: ${contactInfo.cep || 'Não informado'}\n` +
                              `- Rua / Logradouro: ${contactInfo.address_street || 'Não informado'}\n` +
                              `- Número da Residência: ${contactInfo.address_number || 'Não informado'}\n` +
                              `- Bairro: ${contactInfo.address_neighborhood || 'Não informado'}\n` +
                              `- Cidade: ${contactInfo.address_city || 'Não informado'}\n` +
                              `- Estado (UF): ${contactInfo.address_state || 'Não informado'}\n` +
                              `- Apartamento: ${contactInfo.ap || 'Não informado'}\n` +
                              `- Bloco/Torre: ${contactInfo.block || 'Não informado'}\n` +
                              `- Ponto de Referência: ${contactInfo.reference || 'Não informado'}\n` +
                              `- Latitude: ${contactInfo.latitude || 'Não informado'}\n` +
                              `- Longitude: ${contactInfo.longitude || 'Não informado'}\n` +
                              `- Anotações Internas sobre o Cliente: ${contactInfo.notes || 'Nenhuma anotação'}\n`;

                if (Array.isArray(contactInfo.addresses) && contactInfo.addresses.length > 0) {
                    basePrompt += `- Múltiplos Endereços Cadastrados:\n`;
                    contactInfo.addresses.forEach((addr, idx) => {
                        const streetName = addr.street || addr.address_street || 'Não informado';
                        const num = addr.number || addr.address_number || 'S/N';
                        const neighborhood = addr.neighborhood || addr.address_neighborhood || 'Não informado';
                        const city = addr.city || addr.address_city || 'Não informado';
                        const state = addr.state || addr.address_state || 'Não informado';
                        const apt = addr.apartment || addr.ap || 'Não informado';
                        const block = addr.block || 'Não informado';
                        const ref = addr.reference || 'Não informado';
                        const addrLabel = addr.label || (idx === 0 ? 'Principal' : `Endereço ${idx + 1}`);
                        
                        basePrompt += `  * Endereço ${idx + 1} (${addrLabel}):\n` +
                                      `    - CEP: ${addr.cep || 'Não informado'}\n` +
                                      `    - Rua: ${streetName}, Nº: ${num}\n` +
                                      `    - Bairro: ${neighborhood}\n` +
                                      `    - Cidade/UF: ${city}/${state}\n` +
                                      `    - Apto: ${apt} | Bloco: ${block}\n` +
                                      `    - Referência: ${ref}\n` +
                                      `    - Lat/Lng: ${addr.latitude || 'Não informado'}/${addr.longitude || 'Não informado'}\n`;
                    });
                }

                basePrompt += buildCustomerProfilePromptSection(contactInfo);
            }

            if (!isCourierOperationalMode && tenantId && conversationId) {
                if (sameDayOrdersCtx.promptSection) {
                    basePrompt += sameDayOrdersCtx.promptSection;
                }
                if (sameDayOrdersCtx.continuitySection) {
                    basePrompt += sameDayOrdersCtx.continuitySection;
                }
            }

            const recentBlockedEntryRaw = (conversationId && this.recentBlockedUnavailableByConversation)
                ? this.recentBlockedUnavailableByConversation.get(conversationId)
                : null;
            const recentBlockedEntry = (
                recentBlockedEntryRaw &&
                (Date.now() - Number(recentBlockedEntryRaw.blockedAtMs || 0)) < 2 * 60 * 60 * 1000
            )
                ? recentBlockedEntryRaw
                : null;
            const historyTextsForSubCheck = [
                ...(Array.isArray(activeSessionMsgs) ? activeSessionMsgs.slice(-10).map((m) => resolveMessageTextForAi(m)) : []),
                ...(Array.isArray(rawRecentConversationMsgs) ? rawRecentConversationMsgs.slice(-10).map((m) => resolveMessageTextForAi(m)) : []),
                ...(Array.isArray(passedHistory) ? passedHistory.slice(-10).filter((h) => h?.role === 'model').map((h) => h?.parts?.[0]?.text || '') : [])
            ].filter(Boolean);
            const hasRecentSubstitutionPromptInChat = historyTextsForSubCheck.some((txt) =>
                ITEM_SUBSTITUTION_PROMPT_IN_CHAT_RE.test(String(txt || ''))
            );
            const hasNoLaunchedOrderForCurrentCart = Boolean(
                !contactInfo?.customer_profile?.active_order &&
                !priorRecentConvOrder?.lastCreatedOrderId &&
                !priorRecentConvOrder?.lastCreatedOrderNumber &&
                !pendingPixPreTurn &&
                !hasInMemOrderPreTurn &&
                (!Array.isArray(sameDayOrdersCtx?.orders) || sameDayOrdersCtx.orders.length === 0)
            );
            if (!isCourierOperationalMode && !(periodNotice.isActive && periodNotice.blockOrders !== false) && isOrderCapableRole && hasNoLaunchedOrderForCurrentCart && (recentBlockedEntry || hasRecentSubstitutionPromptInChat)) {
                const blockedItemsHint = Array.isArray(recentBlockedEntry?.unavailableItems) && recentBlockedEntry.unavailableItems.length > 0
                    ? ` (itens bloqueados anteriormente: ${recentBlockedEntry.unavailableItems.join(', ')})`
                    : '';
                basePrompt +=
                    `\n\n### 🚨 [ALERTA CRÍTICO DE SUBSTITUIÇÃO EM PEDIDO AINDA NÃO LANÇADO — OBRIGAÇÃO DE CHAMAR Enviar_pedido_gastrofood] ###\n` +
                    `- ATENÇÃO MÁXIMA: Este carrinho **AINDA NÃO GEROU NENHUM PEDIDO REAL (\`ACdPedido\`)** no ERP GastroFood${blockedItemsHint} (\`active_order\` inexistente — o pedido NÃO está na cozinha!).\n` +
                    `- Se o cliente estiver respondendo agora qual item/acompanhamento deseja colocar no lugar do item indisponível ou pedindo para remover o item (ex.: "Sim, manda mais 1 vinagrete", "troca por vinagrete", "manda purê no lugar", "pode tirar"), você **DEVE EXECUTAR AGORA MESMO a ferramenta \`Enviar_pedido_gastrofood\`** com o carrinho atualizado contendo a substituição escolhida pelo cliente (e \`Iniciar_transacao_pix\` se a forma de pagamento acordada for Pix)!\n` +
                    `- ⛔ PROIBIÇÃO ABSOLUTA: JAMAIS use apenas \`Registrar_anotacao_crm_interna\` presumindo que um pedido não lançado já esteja na cozinha, e JAMAIS confirme lançamento sem retorno \`sucesso: true\` de \`Enviar_pedido_gastrofood\` neste turno!\n`;
            }

            // 🚨 ESCUDO DE ACOLHIMENTO PÓS-ENTREGA: detecta reclamação de item faltando/errado/frio/atraso severo,
            // grava Anotação CRM prioritária e bloqueia envio de cardápio comercial neste turno.
            if (!isCourierOperationalMode) {
                const latestSameDay = sameDayOrdersCtx.orders.length > 0
                    ? sameDayOrdersCtx.orders[sameDayOrdersCtx.orders.length - 1]
                    : null;
                const fallbackOrderFromMsgs = latestSameDay
                    ? {
                        order_number: latestSameDay.orderNumber !== 'S/N' ? latestSameDay.orderNumber : null,
                        senha_number: latestSameDay.senhaNumber || null,
                        stage: latestSameDay.stage || 'EM_PREPARO',
                        prep_started_at: latestSameDay.prepStartedAt || null,
                        ready_at: latestSameDay.readyAt || null,
                        dispatched_at: latestSameDay.dispatchedAt || null,
                        completed_at: latestSameDay.completedAt || null,
                        courier_name: latestSameDay.courierName || null,
                        eta_minutes: latestSameDay.etaMinutes ?? null,
                        items_summary: latestSameDay.itemsSummary || null
                    }
                    : null;
                const candidateActiveOrder = contactInfo?.customer_profile?.active_order || fallbackOrderFromMsgs;
                if (candidateActiveOrder) {
                    const rt = await getRealtimeLazy();
                    postDeliveryComplaintRes = await handlePostDeliveryComplaintEscalation({
                        supabase: dbClient,
                        realtime: rt,
                        tenantId,
                        contactId: contactInfo?.id || contactId,
                        conversationId,
                        contactInfo,
                        inboundText: textMessage,
                        activeOrder: candidateActiveOrder
                    });
                    if (postDeliveryComplaintRes.escalated) {
                        vars.linkCardapio = '';
                        basePrompt += postDeliveryComplaintRes.detection.promptDirective;
                    }
                }
            }

            // PROTEÇÃO DETERMINÍSTICA PRÉ-TURNO (GastroFood): se o cliente contestar/questionar preço, citar promoção
            // ou enviar link /produto/<UUID>, força a consulta AO VIVO das promoções (bypass de cache) ANTES do LLM rodar,
            // atualiza o overlay de preços em memória e injeta uma nota de verificação no contexto do turno.
            if (
                tenantId &&
                !domainCaps.isExplicitNonFoodCategory &&
                !domainCaps.allowTotemProTools &&
                Array.isArray(domainCaps.effectiveEnabledEndpoints) &&
                domainCaps.effectiveEnabledEndpoints.includes('cardapio') &&
                resolveGastrofoodStoreId(companySettings)
            ) {
                try {
                    const priceContest = detectGastrofoodPriceContestation(typeof textMessage === 'string' ? textMessage : '');
                    if (priceContest.isContest) {
                        let contestProductIds = priceContest.productUuids.slice(0, 3);
                        if (contestProductIds.length === 0 && Array.isArray(activeSessionMsgs)) {
                            const recentLinked = [];
                            const recentWindow = activeSessionMsgs.slice(-6).reverse();
                            for (const m of recentWindow) {
                                if (m?.sender_type === 'client' || !m?.text_content) continue;
                                for (const uuid of extractAllGastrofoodProductUuidsFromText(m.text_content)) {
                                    if (!recentLinked.includes(uuid)) recentLinked.push(uuid);
                                }
                                if (recentLinked.length >= 2) break;
                            }
                            contestProductIds = recentLinked.slice(0, 2);
                        }
                        const liveRefresh = await refreshGastrofoodPromotionsLive(tenantId, companySettings, { productIds: contestProductIds });
                        let tenantCatalogProducts = [];
                        for (const [cacheKeyLive, cachedLive] of cardapioInMemoryCache.entries()) {
                            if (String(cacheKeyLive).startsWith(`${tenantId}_`) && Array.isArray(cachedLive?.produtos) && cachedLive.produtos.length > 0) {
                                tenantCatalogProducts = cachedLive.produtos;
                                break;
                            }
                        }
                        basePrompt += buildGastrofoodLivePromoVerificationNote({
                            batchResult: liveRefresh.batch,
                            productChecks: liveRefresh.productChecks,
                            citedPrice: priceContest.citedPrice,
                            catalogProducts: tenantCatalogProducts,
                            verifiedAt: liveRefresh.verifiedAt
                        });
                        console.log(`[GastrofoodPromotions] Verificação automática pré-turno executada (conversa ${conversationId}, motivos: ${priceContest.reasons.join(',')}, produtos: ${contestProductIds.join(',') || 'lote'}).`);
                    }
                } catch (errPromoPreTurn) {
                    console.warn('[GastrofoodPromotions] Verificação automática pré-turno ignorada:', errPromoPreTurn?.message);
                }
            }

            const estabGuidForLiveRadar = cleanGastrofoodUuid(
                companySettings?.gfood_store_id || companySettings?.gfood_guid || ''
            );
            const operatorProhibitedItemsForTurn = extractOperatorProhibitedItemsFromContinuity(continuityContext);
            const inboundQuestionsAvailability = isCustomerAvailabilityChallenge(textMessage);
            const customLiveDisponibilityFetch =
                AutomationWorker._testStepDisponibilityFetchImpl ||
                companySettings?._stepDisponibilityFetchImpl ||
                null;
            const shouldRunLiveDisponibilityInTurn = Boolean(
                (estabGuidForLiveRadar || companySettings?.cardapio_json_url || companySettings?.pedido_json_url || customLiveDisponibilityFetch) &&
                !(
                    process.env.NODE_TEST_CONTEXT &&
                    !customLiveDisponibilityFetch &&
                    companySettings?._enableLiveDisponibilityInTests !== true &&
                    globalThis.fetch === ORIGINAL_NATIVE_FETCH
                )
            );

            let turnLiveCatalogAvailability = null;
            let turnCatalogCacheRef = null;
            let didForceRefreshLiveDisponibilityThisTurn = false;

            const evaluateTurnLiveCatalogAvailability = async ({
                forceRefresh = false,
                cache: explicitCache = null
            } = {}) => {
                const targetCache = explicitCache || await getOrUpdateCardapioCache(tenantId, companySettings, botSettings, { db: dbClient });
                if (
                    targetCache &&
                    Array.isArray(targetCache.produtos) &&
                    targetCache.produtos.length > 0 &&
                    (!(targetCache.adicionais instanceof Map) || targetCache.adicionais.size === 0)
                ) {
                    targetCache.adicionais = await loadTenantPassosMap(tenantId, { db: dbClient });
                }
                turnCatalogCacheRef = targetCache;

                const effectiveForce = Boolean(forceRefresh && !didForceRefreshLiveDisponibilityThisTurn);
                if (!shouldRunLiveDisponibilityInTurn) {
                    if (operatorProhibitedItemsForTurn.length > 0) {
                        const offlineBlock = buildLiveCatalogUnavailablePromptBlock({
                            operatorProhibitedItems: operatorProhibitedItemsForTurn
                        });
                        turnLiveCatalogAvailability = {
                            ok: false,
                            degraded: true,
                            productDegraded: true,
                            groupDegraded: true,
                            availableProductSet: new Set(),
                            availableGroupSet: new Set(),
                            checkedProductSet: new Set(),
                            checkedGroupSet: new Set(),
                            pausedMainProducts: [],
                            pausedStepOptions: [],
                            pausedGroups: [],
                            unavailableDbProductIds: [],
                            unavailableDbOptionIds: [],
                            reactivatedDbOptionIds: [],
                            promptBlock: offlineBlock
                        };
                    }
                    const healedOffline = applyLiveAvailabilitySnapshotAndSelfHeal({
                        tenantId,
                        cache: targetCache,
                        liveAvail: null,
                        operatorProhibitedItems: operatorProhibitedItemsForTurn,
                        dbClient
                    });
                    return {
                        cache: targetCache,
                        liveAvail: turnLiveCatalogAvailability,
                        effectivePassosMap: healedOffline.effectivePassosMap
                    };
                }

                if (turnLiveCatalogAvailability && !effectiveForce) {
                    const healedCached = applyLiveAvailabilitySnapshotAndSelfHeal({
                        tenantId,
                        cache: targetCache,
                        liveAvail: turnLiveCatalogAvailability,
                        operatorProhibitedItems: operatorProhibitedItemsForTurn,
                        dbClient
                    });
                    return {
                        cache: targetCache,
                        liveAvail: turnLiveCatalogAvailability,
                        effectivePassosMap: healedCached.effectivePassosMap
                    };
                }

                if (effectiveForce) {
                    didForceRefreshLiveDisponibilityThisTurn = true;
                }

                const liveEval = await evaluateStoreWideLiveCatalogAvailability({
                    storeId: estabGuidForLiveRadar || companySettings?.gfood_store_id || '',
                    companySettings,
                    groups: targetCache?.grupos || [],
                    products: targetCache?.produtos || [],
                    passosMap: targetCache?.adicionais instanceof Map ? targetCache.adicionais : new Map(),
                    operatorProhibitedItems: operatorProhibitedItemsForTurn,
                    forceRefresh: effectiveForce,
                    ttlMs: 60_000,
                    fetchImpl: customLiveDisponibilityFetch || globalThis.fetch
                });

                turnLiveCatalogAvailability = liveEval;
                const healed = applyLiveAvailabilitySnapshotAndSelfHeal({
                    tenantId,
                    cache: targetCache,
                    liveAvail: liveEval,
                    operatorProhibitedItems: operatorProhibitedItemsForTurn,
                    dbClient
                });

                return {
                    cache: targetCache,
                    liveAvail: liveEval,
                    effectivePassosMap: healed.effectivePassosMap
                };
            };

            // RADAR AO VIVO PRÉ-PROMPT (GastroFood 60s Cache + forceRefresh em perguntas "não tem? / acabou?" + Itens Proibidos pelo Operador):
            // Injeta no final prioritário do basePrompt (e reforça após RAG) para sobrepor chunks antigos (auto-rag-trainer / cardapio_digital_auto_healed.txt) e favoritos do perfil!
            let sovereignLiveCatalogRagOverridePrompt = '';
            const shouldRunPrePromptLiveRadar = Boolean(
                tenantId &&
                !isCourierOperationalMode &&
                !domainCaps.isExplicitNonFoodCategory &&
                !domainCaps.allowTotemProTools &&
                !postDeliveryComplaintRes?.escalated &&
                (
                    (estabGuidForLiveRadar && (domainCaps.allowOrderStateMachine || domainCaps.allowFoodMenuPrompt)) ||
                    operatorProhibitedItemsForTurn.length > 0
                )
            );
            if (shouldRunPrePromptLiveRadar) {
                try {
                    const preRadar = await evaluateTurnLiveCatalogAvailability({
                        forceRefresh: inboundQuestionsAvailability
                    });
                    if (preRadar.liveAvail?.promptBlock) {
                        basePrompt += `\n\n${preRadar.liveAvail.promptBlock}\n`;
                        if (contextText || correctionsText) {
                            sovereignLiveCatalogRagOverridePrompt =
                                `\n\n⚠️ [PRECEDÊNCIA SOBERANA DO RADAR AO VIVO GASTROFOOD SOBRE O RAG E EXEMPLOS ACIMA]:\n` +
                                `Qualquer prato, categoria ou acompanhamento listado em [🚫 RADAR AO VIVO GASTROFOOD — ITENS, CATEGORIAS E ACOMPANHAMENTOS INDISPONÍVEIS/PAUSADOS AGORA] está ESGOTADO/PAUSADO AGORA na cozinha e é TERMINANTEMENTE PROIBIDO dizer que temos, sugerir como substituto ou incluir em Resumo do Pedido — mesmo que apareça nas [Fontes] da Base RAG acima!\n`;
                        }
                    }
                } catch (errLiveRadar) {
                    console.warn('[AutomationWorker - LiveCatalogRadar] Aviso ao avaliar disponibilidade pré-prompt:', errLiveRadar?.message || errLiveRadar);
                }
            }

            if (periodNotice.isActive && sovereignPeriodNoticePrompt) {
                basePrompt += sovereignPeriodNoticePrompt;
            }

            const sovereignPeriodNoticeRagOverridePrompt =
                periodNotice.isActive && (contextText || correctionsText)
                    ? `\n\n⚠️ [PRECEDÊNCIA SOBERANA DO RECADO / PAUSA POR PERÍODO (${periodNotice.title}) SOBRE O RAG E CORREÇÕES ACIMA]:\n` +
                      `A empresa está em ${periodNotice.title} até **${periodNotice.formattedEndBr}**. IGNORE qualquer horário habitual ("abrimos hoje às...", "abrimos amanhã", "abrimos segunda-feira") citado nas [Fontes] da Base RAG ou em [Correções] acima — a ÚNICA data oficial de retorno é **${periodNotice.formattedEndBr}**!\n`
                    : '';

            const effAutoResolvePromptCfg = resolveEffectiveTicketAutoResolveConfig(
                companySettings,
                instanceId,
                domainCaps,
                companyName
            );
            const autoResolveTopicDirective =
                !isCourierOperationalMode &&
                !postDeliveryComplaintRes?.escalated &&
                effAutoResolvePromptCfg.enabled &&
                effAutoResolvePromptCfg.topic_completion_enabled
                    ? `\n\n### 🎫 MARCADOR INVISÍVEL DE FIM DE ATENDIMENTO (\`[[TICKET_CONCLUIDO]]\`) ###\n` +
                      `- Anexe a tag exata \`[[TICKET_CONCLUIDO]]\` no FINAL da sua resposta SOMENTE quando o assunto do cliente estiver 100% encerrado neste turno (ex: despedida final, agradecimento após dúvida já respondida, confirmação/agradecimento/figurinha após aviso de loja fechada, ou agradecimento pós-pedido já concluído).\n` +
                      `- PROIBIDO emitir \`[[TICKET_CONCLUIDO]]\` se: (1) sua resposta contiver QUALQUER pergunta (\`?\`) ou solicitar dados/escolhas ao cliente; (2) houver pedido em montagem, endereço/pagamento pendente ou PIX aguardando pagamento/comprovante; (3) houver transferência para atendente humano, ocorrência pós-entrega ou ponte com entregador.\n`
                    : '';

            const eligibleReusableRagAudios = !isCourierOperationalMode
                ? selectEligibleReusableRagAudioCandidates({
                    semanticMatches,
                    queryText: expandedQueryText || textMessage,
                    recentMessages: [...(rawRecentConversationMsgs || []), ...(activeSessionMsgs || [])]
                })
                : [];
            const reusableRagAudioPromptDirective =
                eligibleReusableRagAudios.length > 0
                    ? buildReusableRagAudioPromptDirective(eligibleReusableRagAudios)
                    : '';

            const sovereignSuporteScheduleOverridePrompt = suporteSchedulePolicy.enabled
                ? buildSuporteXPointPostRagOverrideBlock(suporteSchedulePolicy)
                : '';

            const systemPrompt = isCourierOperationalMode
                ? replaceTokens(
                    buildCourierOperationalSystemPrompt({
                        courierContact: contactInfo,
                        courierDeliveries: courierOperationalBag.courierDeliveries,
                        storeDeliveries: courierOperationalBag.storeDeliveries,
                        companyName: companyName || vars.nomeIa
                    }) +
                    `\n\n### REGRA SOBERANA DE PRIVACIDADE ###\n${GLOBAL_ZERO_CPF_GUARDRAIL}\n`
                )
                : replaceTokens(
                    basePrompt +
                    contextText +
                    reusableRagAudioPromptDirective +
                    correctionsText +
                    sovereignLiveCatalogRagOverridePrompt +
                    sovereignPeriodNoticeRagOverridePrompt +
                    sovereignSuporteScheduleOverridePrompt +
                    sovereignLiveOrderGuardPrompt +
                    autoResolveTopicDirective +
                    `\n\n### REGRA SOBERANA DE PRIVACIDADE (PRECEDÊNCIA SOBRE QUALQUER TRECHO RAG ANTIGO) ###\n${GLOBAL_ZERO_CPF_GUARDRAIL}\n`
                );
            
            // 3. Obtem histórico da conversa
            let history = passedHistory
                ? [...passedHistory]
                : (conversationId ? await this.getConversationHistory(tenantId, conversationId, 24, dbClient) : []);
            // remove last message as it will be sent as new prompt
            if (history.length > 0 && history[history.length - 1].role === 'user') {
                history.pop();
            }

            // Garantia de Integridade Estrita para Gemini API sem descartar cupons iniciais da automação
            history = preserveLeadingStoreContextInHistory(history);

            // Garantia extra: O histórico enviado para o .startChat() não pode terminar com 'user'
            // pois o sendMessage logo em seguida fará um push de um novo 'user', quebrando a regra de alternância
            if (history.length > 0 && history[history.length - 1].role === 'user') {
                history.pop();
            }

            let modelName = botSettings.model || 'gemini-3.8-flash';
            // Normalização de modelos legados ou descontinuados pela Google (1.x, 2.0 e 2.5 -> gemini-3.8-flash)
            if (
                !modelName ||
                modelName.includes('2.5') ||
                modelName.includes('2.0') ||
                modelName.includes('1.5') ||
                modelName.includes('1.0') ||
                modelName === 'gemini-pro' ||
                !modelName.toLowerCase().startsWith('gemini')
            ) {
                modelName = 'gemini-3.8-flash';
            }
            // Filtra declarações de funções com base nos endpoints habilitados no robô
            const endpointToolsMap = {
                Consultar_cep: 'cep',
                Atualizar_endereco_contato: 'cep',
                Calcular_taxa_entrega_gastrofood: 'pedido',
                Atualizar_nome_contato: 'cadastro',
                Consultar_produtos_cardapio: 'cardapio',
                Verificar_preco_promocao_ao_vivo: 'cardapio',
                Consultar_adicionais_produto: 'adicionais',
                Validar_cliente_cadastrado: 'cliente',
                Enviar_pedido_gastrofood: 'pedido',
                Confirmar_comprovante_pix_cliente_antigo: 'pedido',
                Alterar_pagamento_pedido_pendente: 'pedido',
                Buscar_status_pedido: 'status',
                Iniciar_transacao_pix: 'pix',
                Cadastrar_cliente_gastrofood: 'cadastro',
                Consultar_catalogo_totem: 'totem_pro',
                Calcular_frete_totem: 'totem_pro',
                Gerar_configuracao_totem: 'totem_pro',
                Criar_carrinho_pronto_totem: 'totem_pro',
                Pre_cadastrar_cliente_totem: 'totem_pro',
                Enviar_orcamento_pdf_totem: 'totem_pro',
                Criar_pedido_totem: 'totem_pro',
                Consultar_pedido_totem: 'totem_pro'
            };

            const enabledEndpoints = domainCaps.effectiveEnabledEndpoints;

            const functionDeclarations = [
                ACIONAR_CLIENTE_ENTREGA_TOOL_DECLARATION,
                {
                    name: "Buscar_janelas_disponiveis",
                    description: "Busca os horários de agendamento disponíveis para um determinado dia.",
                    parameters: { type: "OBJECT", properties: { data_referencia: { type: "STRING", description: "Data YYYY-MM-DD" } }, required: ["data_referencia"] }
                },
                {
                    name: "Criar_agendamento",
                    description: "Cria um novo agendamento no sistema para o cliente.",
                    parameters: { type: "OBJECT", properties: { data_hora: { type: "STRING", description: "Data/hora ISO 8601" }, nome_cliente: { type: "STRING" }, assunto: { type: "STRING" } }, required: ["data_hora", "nome_cliente"] }
                },
                {
                    name: "Buscar_agendamentos_do_contato",
                    description: "Busca se este cliente já possui algum agendamento ativo.",
                    parameters: { type: "OBJECT", properties: {} }
                },
                {
                    name: "Escalar_humano",
                    description: "Transfere o atendimento para um atendente humano (NÃO use para falhas de pedido/PIX já notificadas na impressora; use apenas quando o cliente pedir atendente ou exigir intervenção humana direta).",
                    parameters: { type: "OBJECT", properties: { motivo: { type: "STRING" }, dificuldade_detalhada: { type: "STRING", description: "Explicação interna detalhada para a Anotação CRM sobre qual dificuldade impediu a IA de avançar (opcional, não visível ao cliente)." } }, required: ["motivo"] }
                },
                {
                    name: "Registrar_anotacao_crm_interna",
                    description: "Cria uma Anotação CRM estritamente INTERNA na conversa (visível apenas para operadores no painel, NUNCA enviada ao WhatsApp do cliente). Use sempre que enfrentar uma anomalia, dificuldade de processo ou divergência que o operador precise saber.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            titulo: { type: "STRING", description: "Título curto da anotação interna (ex: 'Divergência em opcional do pedido')." },
                            dificuldade_encontrada: { type: "STRING", description: "Qual dificuldade ou anomalia ocorreu durante o atendimento." },
                            motivo_acionamento_ou_alerta: { type: "STRING", description: "Qual orientação ou ação é recomendada ao operador (opcional)." }
                        },
                        required: ["titulo", "dificuldade_encontrada"]
                    }
                },
                {
                    name: "Enviar_texto_separado",
                    description: "Envia uma mensagem parcial antes da resposta final.",
                    parameters: { type: "OBJECT", properties: { texto: { type: "STRING" } }, required: ["texto"] }
                },
                {
                    name: "Atualizar_nome_contato",
                    description: "Atualiza o nome do contato no sistema quando o cliente informar seu nome na conversa ou no resumo de pedidos.",
                    parameters: { type: "OBJECT", properties: { nome_cliente: { type: "STRING" } }, required: ["nome_cliente"] }
                },
                {
                    name: "Atualizar_endereco_contato",
                    description: "Salva ou atualiza os dados de endereço do cliente (CEP, rua, número, bairro, cidade, estado, apartamento, bloco, ponto de referência e coordenadas) na ficha de contatos do sistema.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            cep: { type: "STRING", description: "O CEP do cliente (opcional)." },
                            rua: { type: "STRING", description: "O nome da rua/logradouro (opcional)." },
                            numero: { type: "STRING", description: "O número da residência (opcional)." },
                            bairro: { type: "STRING", description: "O bairro (opcional)." },
                            cidade: { type: "STRING", description: "A cidade (opcional)." },
                            estado: { type: "STRING", description: "A sigla do estado/UF, ex: SP, RJ (opcional)." },
                            ap: { type: "STRING", description: "O número do apartamento se residir em condomínio (opcional)." },
                            bloco: { type: "STRING", description: "O bloco ou torre do apartamento se residir em condomínio (opcional)." },
                            referencia: { type: "STRING", description: "Ponto de referência para a entrega (opcional)." },
                            apelido_endereco: { type: "STRING", description: "Apelido amigável do endereço, ex: 'Casa', 'Trabalho', 'Portaria' (opcional)." },
                            adicionar_novo_endereco: { type: "BOOLEAN", description: "Se true (e o cliente já possuir outro endereço diferente salvo), adiciona como um segundo/novo endereço na ficha sem apagar o endereço anterior (opcional)." },
                            latitude: { type: "STRING", description: "A latitude do endereço (opcional)." },
                            longitude: { type: "STRING", description: "A longitude do endereço (opcional)." },
                            notes: { type: "STRING", description: "Anotações adicionais/observações internas sobre o cliente (opcional)." }
                        }
                    }
                },
                {
                    name: "Salvar_preferencias_cliente",
                    description: "Salva na ficha de cadastro do cliente preferências habituais de compra identificadas na conversa (ex: se usa ou não talheres descartáveis, preferência por entrega ou retirada, observação fixa de portaria/preparo, forma de pagamento habitual).",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            preferencia_talheres: { type: "STRING", description: "'no_cutlery' (não usa talheres), 'wants_cutlery' (pede talheres) ou 'ask' (perguntar)." },
                            modalidade_habitual: { type: "STRING", description: "'delivery' (entrega), 'pickup' (retirada) ou 'ask'." },
                            pagamento_habitual: { type: "STRING", description: "Ex: 'Pix', 'Cartão de Crédito', 'Cartão de Débito', 'Dinheiro'." },
                            instrucao_entrega: { type: "STRING", description: "Instrução recorrente de entrega (ex: 'Deixar na portaria')." },
                            preferencia_preparo: { type: "STRING", description: "Preferência recorrente de preparo (ex: 'Omelete: bem passada, sem tomate e bastante queijo')." }
                        }
                    }
                },
                {
                    name: "Confirmar_comprovante_pix_cliente_antigo",
                    description: "Exclusivo para clientes antigos/recorrentes (> 2 pedidos na casa): valida o comprovante de pagamento PIX enviado pelo cliente, libera o pedido PIX retido para preparo imediato na cozinha e imprime um aviso na impressora térmica do caixa pedindo para conferir o PIX no banco — sem pausar a IA e sem transferir para fila humana.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            id_pedido: { type: "STRING", description: "UUID ou número do pedido recém-criado (opcional se já houver pedido pendente na sessão)." },
                            valor_esperado: { type: "NUMBER", description: "Valor total em R$ esperado do pedido para conferência com o comprovante (ex: 28.00)." },
                            resumo_comprovante: { type: "STRING", description: "Texto/OCR extraído do comprovante PIX enviado pelo cliente (valor, pagador, recebedor, banco)." }
                        }
                    }
                },
                {
                    name: "Alterar_pagamento_pedido_pendente",
                    description: "Converte ao vivo no ERP GastroFood um pedido PIX ainda não pago (Status = 1) para pagamento presencial na entrega ('Cartao Credito', 'Debito com Maquininha' ou 'Dinheiro'), liberando o pedido imediatamente para o PDV e a cozinha (Status = 2). ATENÇÃO: Se o cliente disse apenas 'cartão' sem informar se é Crédito ou Débito, PERGUNTE primeiro se será Crédito ou Débito ANTES de chamar esta ferramenta!",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            nova_forma_pagamento: {
                                type: "STRING",
                                description: "Nova forma de pagamento escolhida pelo cliente: 'Cartao Credito', 'Debito com Maquininha' ou 'Dinheiro'. (Se o cliente disse apenas 'cartão' sem informar Crédito ou Débito, pergunte primeiro antes de chamar a ferramenta!)."
                            },
                            troco_para: {
                                type: "NUMBER",
                                description: "Opcional: valor em cédulas para cálculo de troco quando nova_forma_pagamento for 'Dinheiro' (ex: 100)."
                            },
                            numero_pedido: {
                                type: "STRING",
                                description: "Opcional: número do pedido Pix pendente (ex: '14486')."
                            }
                        },
                        required: ["nova_forma_pagamento"]
                    }
                },
                {
                    name: "Consultar_cep",
                    description: "Consulta informações de endereço completo (rua, bairro, cidade e estado) a partir de um número de CEP fornecido pelo cliente.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            cep: {
                                type: "STRING",
                                description: "O número de CEP fornecido pelo cliente (ex: 01001-000 ou 01001000)."
                            }
                        },
                        required: ["cep"]
                    }
                },
                {
                    name: "Verificar_horario_loja_gastrofood",
                    description: "Verifica em tempo real na API oficial do GastroFood (GetHorarioAtendimento / LojaAberta) se o restaurante está aberto para receber pedidos neste exato momento, retornando o status oficial (aberta: true/false), mensagem da loja (AMsg) e previsão de próxima abertura (ANextOpening).",
                    parameters: {
                        type: "OBJECT",
                        properties: {}
                    }
                },
                {
                    name: "Calcular_taxa_entrega_gastrofood",
                    description: "Calcula em tempo real na API oficial do GastroFood (GetTaxaEntrega) se o endereço do cliente está dentro do raio de atendimento da loja, qual é a distância exata (km), o tempo estimado e o valor exato da taxa de entrega. OBRIGATÓRIO chamar para TODO pedido Delivery (inclusive endereços salvos na ficha ou ListaEndereco!) antes de informar a taxa ou enviar o pedido.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            cep: { type: "STRING", description: "CEP do endereço de entrega com 8 dígitos (opcional quando logradouro + numero + bairro + cidade já estão disponíveis na ficha do contato ou na ListaEndereco do GastroFood)." },
                            numero: { type: "STRING", description: "Número da residência ou imóvel (ex: 439)." },
                            logradouro: { type: "STRING", description: "Rua/Avenida/Praça (obrigatório caso o CEP não esteja preenchido; opcional se o CEP de 8 dígitos for informado)." },
                            bairro: { type: "STRING", description: "Bairro (obrigatório caso o CEP não esteja preenchido; opcional se o CEP de 8 dígitos for informado)." },
                            cidade: { type: "STRING", description: "Cidade (obrigatória caso o CEP não esteja preenchido; opcional se o CEP de 8 dígitos for informado)." },
                            uf: { type: "STRING", description: "Sigla do Estado/UF, ex: SP (opcional, padrão SP)." },
                            complemento: { type: "STRING", description: "Complemento opcional (apartamento, bloco, referência)." },
                            id_endereco: { type: "STRING", description: "UUID IdEndereco salvo na ListaEndereco do cliente no GastroFood, se disponível (opcional)." }
                        },
                        required: ["numero"]
                    }
                },
                {
                    name: "Consultar_produtos_cardapio",
                    description: "Consulta produtos, preços e também subitens/sabores/acompanhamentos aninhados (ex: 'Coca-Cola' dentro de 'Refrigerante 350 ml', 'Purê' dentro de 'OMELETE') no cardápio digital completo da empresa.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            termo_busca: {
                                type: "STRING",
                                description: "Termo, palavra-chave, nome do produto OU sabor/subitem para pesquisar no cardápio (opcional)."
                            },
                            verificar_preco_ao_vivo: {
                                type: "BOOLEAN",
                                description: "true quando o cliente contestar/questionar preço, citar promoção/desconto, disser 'no link/site está R$ X' ou enviar link /produto/<UUID>: força a consulta ao vivo das promoções no GastroFood (ignora cache) antes da busca."
                            },
                            produto_id: {
                                type: "STRING",
                                description: "UUID do produto (opcional). Quando informado, verifica ao vivo o preço/promoção desse produto e o prioriza no resultado."
                            }
                        }
                    }
                },
                {
                    name: "Verificar_preco_promocao_ao_vivo",
                    description: "Verifica AO VIVO no GastroFood (BnProduto, sem cache) o preço oficial e a promoção ativa (PrecoPromocao) de um produto. OBRIGATÓRIO quando o cliente questionar um preço, citar promoção/desconto, disser 'no link/site está R$ X' ou enviar link /produto/<UUID>. Retorna preco_original, preco_promocional, preco_vigente, em_promocao e cliente_tem_razao.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            produto_id: { type: "STRING", description: "UUID do produto (de Consultar_produtos_cardapio ou do link), opcional." },
                            nome_produto: { type: "STRING", description: "Nome do produto citado pelo cliente (ex: Plus Mega), opcional." },
                            url_produto: { type: "STRING", description: "Link do produto enviado/citado (ex: https://loja.com/loja/x/produto/<UUID>), opcional." },
                            preco_citado_cliente: { type: "NUMBER", description: "Preço que o cliente afirma ter visto (ex: 39), opcional." }
                        }
                    }
                },
                {
                    name: "Consultar_adicionais_produto",
                    description: "Consulta todos os passos, acompanhamentos, sabores, regras de quantidade grátis (qtd_gratis) e passos obrigatórios de um produto no cardápio (com busca em tempo real no GastroFood se necessário).",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            nome_produto: {
                                type: "STRING",
                                description: "O nome do produto pai (ex: Omelete, Refrigerante 350 ml, Plus Salada)."
                            },
                            produto_id: {
                                type: "STRING",
                                description: "ID UUID do produto retornado em Consultar_produtos_cardapio (opcional, preferencial quando disponível)."
                            },
                            verificar_preco_ao_vivo: {
                                type: "BOOLEAN",
                                description: "true quando o cliente contestar o preço ou citar promoção/link deste produto: confirma ao vivo no GastroFood o preço vigente (promoção) antes de responder."
                            }
                        },
                        required: ["nome_produto"]
                    }
                },
                {
                    name: "Validar_cliente_cadastrado",
                    description: "Verifica se o cliente já possui cadastro prévio no sistema Gastrofood utilizando o número do seu telefone celular.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            telefone: {
                                type: "STRING",
                                description: "Número do telefone celular do cliente com DDD (ex: 11973933247 ou 973933247)."
                            }
                        },
                        required: ["telefone"]
                    }
                },
                {
                    name: "Enviar_pedido_gastrofood",
                    description: "Envia o pedido finalizado e confirmado do cliente para integração no sistema Gastrofood. Em cada item com adicionais/acompanhamentos/sabores/descartáveis, preencha 'itemsCuston' com as opções escolhidas (code, name, amount, price após cota qtd_gratis, fkPasso, numberPasso, typeCalc). Retorna o status da criação do pedido.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            payload_pedido: {
                                type: "OBJECT",
                                description: "O payload JSON completo do pedido contendo a estrutura jsOrder esperada pela API Gastrofood."
                            }
                        },
                        required: ["payload_pedido"]
                    }
                },
                {
                    name: "Buscar_status_pedido",
                    description: "Busca o status atual de um pedido no Gastrofood. Retorna o campo 'Status': se for 1, o pagamento via PIX ainda está aguardando pagamento; se for 9, o pedido foi cancelado por demora no pagamento; se for qualquer outro número, o pagamento foi concluído com sucesso.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            id_pedido: {
                                type: "STRING",
                                description: "O ID do pedido no formato UUID (ex: 50DA243C-4F4F-4293-95C8-34FFC00391D1)."
                            }
                        },
                        required: ["id_pedido"]
                    }
                },
                {
                    name: "Iniciar_transacao_pix",
                    description: "Gera a cobrança PIX oficial (link de pagamento em 1 clique /pix/CODIGO com QR Code e Copia e Cola) para o pagamento de um pedido no Gastrofood. NÃO requer nem solicita CPF do cliente.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            id_pedido: {
                                type: "STRING",
                                description: "O ID do pedido no formato UUID (ex: B7D7ADDD-AC17-4F63-994B-072BE6CE48D4)."
                            },
                            id_estab: {
                                type: "STRING",
                                description: "O ID do estabelecimento/loja no formato UUID (opcional, usa o padrão se omitido)."
                            },
                            nome_pagador: {
                                type: "STRING",
                                description: "Nome do cliente pagador (opcional)."
                            },
                            email_pagador: {
                                type: "STRING",
                                description: "E-mail do cliente pagador (opcional)."
                            }
                        },
                        required: ["id_pedido"]
                    }
                },
                {
                    name: "Cadastrar_cliente_gastrofood",
                    description: "Cadastra um novo cliente no sistema Gastrofood com nome e telefone celular para viabilizar pedidos futuros.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            nome: {
                                type: "STRING",
                                description: "Nome completo do cliente a ser cadastrado."
                            },
                            telefone: {
                                type: "STRING",
                                description: "Número do telefone celular do cliente com DDD (apenas dígitos, ex: 11973933247)."
                            }
                        },
                        required: ["nome", "telefone"]
                    }
                },
                {
                    name: "Consultar_catalogo_totem",
                    description: "Consulta em tempo real os modelos de gabinete de totem de autoatendimento (Parede, Balcão, Piso), cores, dimensões, preços no PIX e em 10x no cartão, e kits homologados diretamente do site Totem Pro.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            filtro_modelo: {
                                type: "STRING",
                                description: "Filtro opcional de modelo ou termo (ex: 'parede', 'balcao', 'piso'). Deixe vazio para listar todos."
                            }
                        }
                    }
                },
                {
                    name: "Calcular_frete_totem",
                    description: "Calcula opções reais de frete (Correios SEDEX/PAC e Transportadora) e prazos em dias úteis para um CEP de destino no Brasil.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            cep: { type: "STRING", description: "CEP de destino com 8 dígitos (ex: 06754160)." },
                            modelo: { type: "STRING", description: "Modelo desejado ('parede', 'balcao', 'piso' ou slug 'cabinet-wall', 'cabinet-countertop', 'cabinet-floor')." },
                            quantidade: { type: "NUMBER", description: "Quantidade de unidades (padrão 1)." }
                        },
                        required: ["cep"]
                    }
                },
                {
                    name: "Gerar_configuracao_totem",
                    description: "Calcula orçamento exato ao vivo (PIX, Cartão 1x/10x, apenas gabinete vs kit desmontado ou montado de fábrica +R$999, customização peça-a-peça removendo itens do kit, frete por CEP e cupom) e gera link compartilhável (/montagem/CODIGO) + link direto no configurador 3D.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            modelo: { type: "STRING", description: "Modelo: 'parede', 'balcao' ou 'piso'." },
                            cor: { type: "STRING", description: "Cor: 'branco', 'preto' ou 'preto com branco' (padrão 'branco')." },
                            modalidade: { type: "STRING", description: "Opcional: 'cabinet' (Apenas Gabinete c/ furação grátis) ou 'kit' (Gabinete + Kit de Montagem)." },
                            kit_ou_monitor: { type: "STRING", description: "Opcional: nome/ID do Kit de Montagem (para incluir hardware) ou monitor homologado (apenas recorte CNC R$ 0,00)." },
                            monitor_para_recorte: { type: "STRING", description: "Opcional: modelo do monitor do cliente apenas para recorte CNC grátis caso o kit não inclua tela." },
                            itens_removidos_do_kit: { type: "ARRAY", items: { type: "STRING" }, description: "Opcional: peças individuais a remover do Kit (ex: ['impressora'] ou ['KIT-IMP-001', 'KIT-COOL-002'])." },
                            impressora: { type: "STRING", description: "Opcional: modelo da impressora térmica 80mm para berço/rasgo CNC." },
                            leitor: { type: "STRING", description: "Opcional: modelo do leitor QR/2D." },
                            incluir_montagem: { type: "BOOLEAN", description: "Exclusivo para Kit: false (padrão) envia tudo DESMONTADO; true inclui serviço de montagem completa de fábrica (+ R$ 999,00)." },
                            quantidade: { type: "NUMBER", description: "Quantidade (padrão 1)." },
                            cep: { type: "STRING", description: "Opcional: CEP para já incluir cotação de frete no orçamento." },
                            cupom: { type: "STRING", description: "Opcional: código de cupom promocional." },
                            titulo: { type: "STRING", description: "Opcional: título da proposta (ex: 'Totem Clínica Saúde')." }
                        },
                        required: ["modelo"]
                    }
                },
                {
                    name: "Criar_pedido_totem",
                    description: "Lança um pedido oficial real na plataforma Totem Pro com cálculo soberano de frete e geração imediata de código PIX copia-e-cola ou Link de Cartão Mercado Pago + URL de acompanhamento. NUNCA peça CPF ao cliente.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            nome: { type: "STRING", description: "Nome completo do comprador ou empresa." },
                            email: { type: "STRING", description: "E-mail do comprador para envio do comprovante." },
                            whatsapp: { type: "STRING", description: "WhatsApp do comprador com DDD." },
                            cnpj: { type: "STRING", description: "Opcional: CNPJ (14 dígitos) exclusivamente para empresas B2B se já informado espontaneamente. NUNCA solicite CPF de pessoa física." },
                            cep: { type: "STRING", description: "CEP do endereço de entrega (8 dígitos)." },
                            rua: { type: "STRING", description: "Logradouro/Rua de entrega." },
                            numero: { type: "STRING", description: "Número do endereço." },
                            complemento: { type: "STRING", description: "Complemento opcional." },
                            bairro: { type: "STRING", description: "Bairro de entrega." },
                            cidade: { type: "STRING", description: "Cidade." },
                            estado: { type: "STRING", description: "UF com 2 letras (ex: SP)." },
                            modelo: { type: "STRING", description: "Modelo ('parede', 'balcao', 'piso')." },
                            cor: { type: "STRING", description: "Cor ('branco', 'preto', 'preto com branco')." },
                            kit_ou_monitor: { type: "STRING", description: "Opcional: kit de montagem ou monitor homologado para furação." },
                            monitor_para_recorte: { type: "STRING", description: "Opcional: monitor para furação caso o kit esteja sem tela." },
                            itens_removidos_do_kit: { type: "ARRAY", items: { type: "STRING" }, description: "Opcional: peças removidas do kit (ex: ['KIT-IMP-001'])." },
                            impressora: { type: "STRING", description: "Opcional: impressora térmica." },
                            leitor: { type: "STRING", description: "Opcional: leitor 2D." },
                            incluir_montagem: { type: "BOOLEAN", description: "Opcional: true = montado de fábrica (+ R$ 999); false = kit desmontado (padrão)." },
                            quantidade: { type: "NUMBER", description: "Quantidade (padrão 1)." },
                            metodo_pagamento: { type: "STRING", description: "'pix' ou 'credit_card'." },
                            shipping_option_id: { type: "STRING", description: "ID da transportadora retornado em Calcular_frete_totem (se omitido, usa o frete mais econômico disponível)." },
                            cupom: { type: "STRING", description: "Opcional: cupom de desconto." },
                            observacoes: { type: "STRING", description: "Observações técnicas de furação ou customização." }
                        },
                        required: ["nome", "email", "whatsapp", "cep", "rua", "numero", "bairro", "cidade", "estado", "modelo", "metodo_pagamento"]
                    }
                },
                {
                    name: "Consultar_pedido_totem",
                    description: "Consulta o status de pagamento, produção CNC, checklist e link de pagamento/rastreio de um pedido na plataforma Totem Pro.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            numero_pedido: { type: "STRING", description: "Número do pedido (ex: TOT-2026-...) ou ID." },
                            whatsapp: { type: "STRING", description: "WhatsApp do cliente." },
                            cnpj: { type: "STRING", description: "Opcional: CNPJ corporativo cadastrado no pedido (NUNCA peça CPF ao cliente)." },
                            email: { type: "STRING", description: "E-mail cadastrado no pedido." },
                            token: { type: "STRING", description: "Token de acompanhamento opcional." }
                        }
                    }
                },
                {
                    name: "Pre_cadastrar_cliente_totem",
                    description: "Pré-cadastra ou atualiza os dados do cliente (nome/razão social, CNPJ B2B opcional se já enviado espontaneamente, WhatsApp, e-mail e endereço/CEP, inclusive os lidos de PDFs enviados) diretamente no site Totem Pro para agilizar carrinho pronto ou fechamento. NUNCA solicite CPF.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            nome: { type: "STRING", description: "Nome completo ou Razão Social." },
                            cnpj: { type: "STRING", description: "Opcional: CNPJ da empresa B2B se já informado espontaneamente (NUNCA solicite CPF)." },
                            email: { type: "STRING", description: "E-mail do cliente (opcional)." },
                            whatsapp: { type: "STRING", description: "WhatsApp com DDD (opcional)." },
                            cep: { type: "STRING", description: "CEP de entrega com 8 dígitos (opcional)." },
                            rua: { type: "STRING", description: "Rua/logradouro (opcional)." },
                            numero: { type: "STRING", description: "Número (opcional)." },
                            complemento: { type: "STRING", description: "Complemento (opcional)." },
                            bairro: { type: "STRING", description: "Bairro (opcional)." },
                            cidade: { type: "STRING", description: "Cidade (opcional)." },
                            estado: { type: "STRING", description: "UF com 2 letras (opcional)." }
                        }
                    }
                },
                {
                    name: "Criar_carrinho_pronto_totem",
                    description: "Monta um carrinho pronto multi-item diretamente no site Totem Pro (retornando link direto /montagem/CODIGO + valores validados ao vivo) já com os produtos escolhidos e pré-preenchimento opcional do cliente/entrega/frete se já informados.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            itens: {
                                type: "ARRAY",
                                description: "Lista de totens a adicionar no carrinho pronto (suporta múltiplos modelos/cores/quantidades).",
                                items: {
                                    type: "OBJECT",
                                    properties: {
                                        modelo: { type: "STRING", description: "'parede', 'balcao' ou 'piso'." },
                                        cor: { type: "STRING", description: "'branco', 'preto' ou 'preto com branco'." },
                                        modalidade: { type: "STRING", description: "'cabinet' (apenas gabinete) ou 'kit' (com hardware)." },
                                        kit_ou_monitor: { type: "STRING", description: "Nome/ID do Kit ou monitor p/ recorte." },
                                        monitor_para_recorte: { type: "STRING", description: "Opcional: monitor p/ recorte grátis." },
                                        itens_removidos_do_kit: { type: "ARRAY", items: { type: "STRING" }, description: "Opcional: itens removidos do kit." },
                                        impressora: { type: "STRING", description: "Opcional: modelo da impressora térmica." },
                                        leitor: { type: "STRING", description: "Opcional: modelo do leitor 2D." },
                                        incluir_montagem: { type: "BOOLEAN", description: "Exclusivo Kit: true = montado de fábrica (+R$999), false = desmontado." },
                                        quantidade: { type: "NUMBER", description: "Quantidade (padrão 1)." }
                                    },
                                    required: ["modelo"]
                                }
                            },
                            cep: { type: "STRING", description: "Opcional: CEP para calcular e pré-vincular o frete no carrinho." },
                            cupom: { type: "STRING", description: "Opcional: cupom de desconto." },
                            titulo: { type: "STRING", description: "Opcional: título amigável do carrinho/projeto." },
                            metodo_pagamento: { type: "STRING", description: "Opcional: 'pix' ou 'credit_card'." },
                            nome: { type: "STRING", description: "Opcional: nome/empresa do cliente p/ pré-cadastro no carrinho." },
                            cnpj: { type: "STRING", description: "Opcional: CNPJ da empresa B2B p/ pré-cadastro no carrinho (NUNCA peça CPF)." },
                            email: { type: "STRING", description: "Opcional: e-mail do cliente." },
                            whatsapp: { type: "STRING", description: "Opcional: WhatsApp do cliente." },
                            rua: { type: "STRING", description: "Opcional: logradouro de entrega." },
                            numero: { type: "STRING", description: "Opcional: número do endereço." },
                            complemento: { type: "STRING", description: "Opcional: complemento." },
                            bairro: { type: "STRING", description: "Opcional: bairro." },
                            cidade: { type: "STRING", description: "Opcional: cidade." },
                            estado: { type: "STRING", description: "Opcional: UF." },
                            observacoes: { type: "STRING", description: "Opcional: observações técnicas do projeto (ex: bandeja frontal)." }
                        },
                        required: ["itens"]
                    }
                },
                {
                    name: "Enviar_orcamento_pdf_totem",
                    description: "Gera um Orçamento Oficial em PDF com valores 100% validados ao vivo na API (inclui link do carrinho pronto se aplicável) e envia o arquivo .pdf diretamente para o cliente no WhatsApp.",
                    parameters: {
                        type: "OBJECT",
                        properties: {
                            itens: {
                                type: "ARRAY",
                                description: "Itens validados do orçamento PDF.",
                                items: {
                                    type: "OBJECT",
                                    properties: {
                                        modelo: { type: "STRING", description: "'parede', 'balcao' ou 'piso'." },
                                        cor: { type: "STRING", description: "'branco', 'preto' ou 'preto com branco'." },
                                        modalidade: { type: "STRING", description: "'cabinet' ou 'kit'." },
                                        kit_ou_monitor: { type: "STRING", description: "Opcional: Kit ou monitor p/ recorte." },
                                        monitor_para_recorte: { type: "STRING", description: "Opcional: monitor p/ recorte." },
                                        itens_removidos_do_kit: { type: "ARRAY", items: { type: "STRING" } },
                                        impressora: { type: "STRING" },
                                        leitor: { type: "STRING" },
                                        incluir_montagem: { type: "BOOLEAN" },
                                        quantidade: { type: "NUMBER" }
                                    },
                                    required: ["modelo"]
                                }
                            },
                            titulo: { type: "STRING", description: "Opcional: título da proposta no cabeçalho do PDF." },
                            cep: { type: "STRING", description: "Opcional: CEP para incluir o frete calculado no PDF." },
                            cupom: { type: "STRING", description: "Opcional: cupom promocional." },
                            nome: { type: "STRING", description: "Opcional: nome/empresa do cliente no PDF." },
                            cnpj: { type: "STRING", description: "Opcional: CNPJ da empresa B2B no PDF (NUNCA peça CPF)." },
                            email: { type: "STRING", description: "Opcional: e-mail." },
                            whatsapp: { type: "STRING", description: "Opcional: WhatsApp." },
                            cidade: { type: "STRING", description: "Opcional: cidade." },
                            estado: { type: "STRING", description: "Opcional: UF." },
                            observacoes: { type: "STRING", description: "Opcional: observações técnicas (ex: painel liso, bandeja teclado/mouse)." }
                        },
                        required: ["itens"]
                    }
                }
            ].filter(decl => {
                if (isCourierOperationalMode) {
                    return (
                        decl.name === 'Acionar_cliente_entrega_motoboy' ||
                        decl.name === 'Registrar_anotacao_crm_interna' ||
                        decl.name === 'Consultar_cep'
                    );
                }
                if (decl.name === 'Acionar_cliente_entrega_motoboy') {
                    return false;
                }
                if (postDeliveryComplaintRes?.escalated) {
                    const blockedSalesTools = new Set([
                        'Consultar_produtos_cardapio',
                        'Consultar_adicionais_produto',
                        'Verificar_preco_promocao_ao_vivo',
                        'Enviar_pedido_gastrofood',
                        'Iniciar_transacao_pix'
                    ]);
                    if (blockedSalesTools.has(decl.name)) return false;
                }
                if (decl.name === 'Verificar_horario_loja_gastrofood') {
                    return !domainCaps.allowTotemProTools && !domainCaps.isExplicitNonFoodCategory && (
                        enabledEndpoints.includes('pedido') || enabledEndpoints.includes('cardapio')
                    );
                }
                if (decl.name === 'Calcular_taxa_entrega_gastrofood') {
                    return !domainCaps.allowTotemProTools && !domainCaps.isExplicitNonFoodCategory && (
                        enabledEndpoints.includes('pedido') || enabledEndpoints.includes('cep')
                    );
                }
                if (decl.name === 'Alterar_pagamento_pedido_pendente') {
                    return !domainCaps.allowTotemProTools && !domainCaps.isExplicitNonFoodCategory && (
                        enabledEndpoints.includes('pedido') || enabledEndpoints.includes('pix') || enabledEndpoints.includes('status')
                    );
                }
                const endpointKey = endpointToolsMap[decl.name];
                if (!endpointKey) return true; // Sempre habilitado
                if (endpointKey === 'totem_pro') return Boolean(domainCaps.allowTotemProTools);
                return enabledEndpoints.includes(endpointKey);
            });

            const modelConfig = {
                model: modelName,
                systemInstruction: { parts: [{ text: systemPrompt }] },
                generationConfig: {
                    temperature: Number(botSettings.temperature) || 0.7
                }
            };

            if (functionDeclarations.length > 0) {
                modelConfig.tools = [{ functionDeclarations }];
            }

            const model = activeGenAI.getGenerativeModel(modelConfig);

            // Monta o histórico explícito (role: 'user' | 'model') em generateContent para compatibilidade total
            // com Gemini 3.8 Flash (evita chat.sendMessage do SDK legado que injeta role: 'function' e gera 400 Bad Request).
            const conversationContents = [];
            for (const h of history) {
                const role = h?.role === 'model' ? 'model' : 'user';
                const parts = Array.isArray(h?.parts) ? h.parts.filter(Boolean).map((p) => ({ ...p })) : [];
                if (parts.length === 0) continue;
                if (conversationContents.length > 0 && conversationContents[conversationContents.length - 1].role === role) {
                    conversationContents[conversationContents.length - 1].parts.push(...parts);
                } else {
                    conversationContents.push({ role, parts });
                }
            }

            let finalResponseText = '';
            let usedContingencyFallback = false;
            let keepLooping = true;
            let loopCount = 0;
            const MAX_LOOPS = 10;
            let cardapioSearchCount = 0;
            let totemFirewallRetryCount = 0;
            const totemLedger = createTotemVerificationLedger();

            let toolTriggeredHumanHandoff = false;
            let suporteBlockedEscalationAttempt = null;
            let currentBatchToolNames = [];
            const toolExecutionHistory = [];
            const executedToolSignatures = new Set();
            const sessionOrderContext = {
                lastOrderCpf: null,
                lastOrderCustomerName: null,
                validatedGastrofoodCpf: null,
                lastCreatedOrderId: priorRecentConvOrder?.lastCreatedOrderId || null,
                lastCreatedOrderNumber: priorRecentConvOrder?.lastCreatedOrderNumber || null,
                lastCreatedOrderPagto: priorRecentConvOrder?.lastCreatedOrderPagto || null,
                lastCreatedOrderTotal: priorRecentConvOrder?.lastCreatedOrderTotal || null,
                lastSubmittedOrderPayload: priorRecentConvOrder?.lastSubmittedOrderPayload || null,
                lastPixPublicUrl: null,
                lastBlockedUnavailableItems: Array.isArray(recentBlockedEntry?.unavailableItems)
                    ? [...recentBlockedEntry.unavailableItems]
                    : [],
                toolExecutionHistory
            };

            const collectRecentReceiptAndExpectedTotal = (explicitSummary = '', explicitExpectedTotal = null) => {
                const textPieces = [explicitSummary, textMessage].filter(Boolean);
                for (const m of (activeSessionMsgs || []).slice(-6)) {
                    const imgOcr = m?.media_metadata?.image_analysis?.text || (typeof m?.media_metadata?.image_analysis === 'string' ? m.media_metadata.image_analysis : '');
                    const docOcr = m?.media_metadata?.document_analysis?.text || (typeof m?.media_metadata?.document_analysis === 'string' ? m.media_metadata.document_analysis : '');
                    if (imgOcr) textPieces.push(imgOcr);
                    if (docOcr) textPieces.push(docOcr);
                    if (m?.sender_type === 'client' && m?.text_content) textPieces.push(m.text_content);
                }
                const pendingPix = getPendingGastrofoodPixOrder({
                    tenantId,
                    conversationId,
                    storeId: companySettings?.gfood_store_id || '',
                    phone: contactInfo?.phone || ''
                });
                let expectedTotal = Number(explicitExpectedTotal || sessionOrderContext.lastCreatedOrderTotal || pendingPix?.total || 0);
                if (!(expectedTotal > 0)) {
                    for (let i = (activeSessionMsgs || []).length - 1; i >= 0; i--) {
                        const sm = activeSessionMsgs[i];
                        if (sm?.sender_type === 'bot' && sm?.text_content) {
                            const qrMatch = String(sm.text_content).match(/(?:QR\s*Code\s+de|Total(?:\s+final)?\s*:?)\s*\*{0,2}\s*R\$\s*(\d+(?:[.,]\d{2})?)/i);
                            if (qrMatch) {
                                expectedTotal = Number(qrMatch[1].replace(',', '.'));
                                if (expectedTotal > 0) break;
                            }
                        }
                    }
                }
                if (!(expectedTotal > 0)) {
                    const latestOrder = contactInfo?.customer_profile?.recent_orders?.[0];
                    if (latestOrder?.total > 0 && latestOrder?.date && (Date.now() - Date.parse(latestOrder.date)) < 45 * 60 * 1000) {
                        expectedTotal = Number(latestOrder.total);
                    }
                }
                return {
                    receiptText: textPieces.join('\n'),
                    expectedTotal: expectedTotal > 0 ? expectedTotal : null,
                    pendingPix
                };
            };

            const initialTurnImageParts = [];
            const imageItemsInTurn = (Array.isArray(mediaItems) ? mediaItems : [])
                .filter((it) => it && it.messageType === 'image' && (it.base64Image || it.mediaUrl))
                .slice(0, 3);
            for (const imgIt of imageItemsInTurn) {
                try {
                    const b64 = imgIt.base64Image || await loadImageBase64({ mediaUrl: imgIt.mediaUrl });
                    if (b64) {
                        initialTurnImageParts.push({
                            inlineData: {
                                mimeType: imgIt.mimeType || 'image/jpeg',
                                data: b64
                            }
                        });
                    }
                } catch (_) {}
            }

            const nonEmptySafeText = (typeof textMessage === 'string' && textMessage.trim() !== '')
                ? textMessage.trim()
                : '';
            const safeUserText = nonEmptySafeText || (
                activeMessageType === 'document'
                    ? '[Cliente enviou um arquivo/documento anexo sem legenda adicional]'
                    : activeMessageType === 'image'
                    ? '[Cliente enviou uma imagem sem legenda adicional]'
                    : 'Olá'
            );
            const initialUserParts = [{ text: safeUserText }, ...initialTurnImageParts];
            if (conversationContents.length > 0 && conversationContents[conversationContents.length - 1].role === 'user') {
                conversationContents[conversationContents.length - 1].parts.push(...initialUserParts);
            } else {
                conversationContents.push({ role: 'user', parts: initialUserParts });
            }
            // Garantia anti-400 Gemini API: garante que cada turno tenha ao menos 1 part não vazio e o último turno seja sempre 'user'
            for (let ci = conversationContents.length - 1; ci >= 0; ci--) {
                const turn = conversationContents[ci];
                turn.parts = (turn.parts || []).filter((p) => p && (p.inlineData || p.functionCall || p.functionResponse || (typeof p.text === 'string' && p.text.trim() !== '')));
                if (turn.parts.length === 0) conversationContents.splice(ci, 1);
            }
            if (conversationContents.length === 0 || conversationContents[conversationContents.length - 1].role !== 'user') {
                conversationContents.push({ role: 'user', parts: [{ text: safeUserText }] });
            }

            const executeSingleToolCall = async (call, callSignature) => {
                let functionResult = {};

                if (call.name === "Consultar_produtos_cardapio") {
                    cardapioSearchCount++;
                }

                if (executedToolSignatures.has(callSignature)) {
                    console.warn(`[AutomationWorker] Prevenção de loop repetitivo na conversa ${conversationId}: tool "${call.name}" chamada com mesmos argumentos.`);
                    return {
                        aviso: `Você já executou a ferramenta ${call.name} com exatamente estes mesmos parâmetros nesta interação. Use as informações já obtidas no histórico desta conversa para responder diretamente ao cliente sem repetir chamadas de ferramentas.`
                    };
                }
                if (call.name === "Consultar_produtos_cardapio" && cardapioSearchCount > 4) {
                    console.warn(`[AutomationWorker] Prevenção de loop de cardápio na conversa ${conversationId}: limite de 4 buscas por mensagem atingido.`);
                    return {
                        total_encontrados: 0,
                        produtos: [],
                        limite_atingido: true,
                        orientacao: "Limite máximo de consultas de cardápio atingido para esta mensagem. NÃO chame mais nenhuma ferramenta de cardápio ou produto. Responda imediatamente ao cliente com as opções apuradas ou informe com gentileza a indisponibilidade do item."
                    };
                }

                executedToolSignatures.add(callSignature);
                if (call.name === "Buscar_janelas_disponiveis") {
                                // Simulação de janelas (Mock para o exemplo, poderia consultar o BD)
                            functionResult = { disponiveis: ["09:00", "10:30", "14:00", "16:00"] };
                        } 
                        else if (call.name === "Criar_agendamento") {
                            const { data, error } = await supabase.from('appointments').insert({
                                tenant_id: tenantId,
                                contact_id: contactId,
                                start_time: call.args.data_hora,
                                end_time: new Date(new Date(call.args.data_hora).getTime() + 60*60*1000).toISOString(),
                                notes: call.args.assunto
                            }).select('id');
                            functionResult = error ? { erro: error.message } : { sucesso: true, id: data[0].id };
                        }
                        else if (call.name === "Buscar_agendamentos_do_contato") {
                            const { data } = await supabase.from('appointments')
                                .select('*')
                                .eq('contact_id', contactId)
                                .in('status', ['scheduled']);
                            functionResult = data && data.length > 0 ? { agendamentos: data } : { agendamentos: [] };
                        }
                        else if (call.name === "Enviar_texto_separado") {
                            const sepTagStrip = stripAiTopicCompletedTag(call.args?.texto);
                            if (
                                sepTagStrip.hasTopicCompletedTag &&
                                !isCourierOperationalMode &&
                                !postDeliveryComplaintRes?.escalated
                            ) {
                                sawTopicCompletedTagInSeparateTool = true;
                            }
                            if (sock && sepTagStrip.cleanText) {
                                let safeSepText = sepTagStrip.cleanText;
                                if (suporteSchedulePolicy.enabled && !suporteSchedulePolicy.allowHumanTransfer) {
                                    const sepGuard = enforceSuporteXPointTransferGuardrail({
                                        responseText: safeSepText,
                                        policyEvaluation: suporteSchedulePolicy,
                                        requestedHumanTransfer: false,
                                        inboundText: textMessage
                                    });
                                    safeSepText = sepGuard.responseText;
                                }
                                await sock.sendMessage(jid, { text: safeSepText }, { isBot: true, botName: botSettings?.name || 'Luna IA', botId: botSettings?.id });
                            }
                            functionResult = {
                                status: sepTagStrip.cleanText
                                    ? "Mensagem enviada com sucesso"
                                    : "Tag de conclusão processada sem texto adicional"
                            };
                        }
                        else if (call.name === "Acionar_cliente_entrega_motoboy") {
                            const rt = await getRealtimeLazy();
                            const bagRes = await getActiveDeliveriesForCourier({
                                supabase: dbClient,
                                tenantId,
                                courierContact: contactInfo
                            });
                            const pool = bagRes.courierDeliveries.length > 0 ? bagRes.courierDeliveries : bagRes.storeDeliveries;
                            const queryHint = [call.args?.numero_pedido, call.args?.nome_cliente, call.args?.motivo_dificuldade]
                                .filter(Boolean)
                                .join(' ');
                            let targetDeliv = null;
                            if (pool.length === 1) {
                                targetDeliv = pool[0];
                            } else if (pool.length > 1) {
                                const scored = pool
                                    .map((d) => ({ d, score: scoreDeliveryCandidateForCourierMessage(queryHint, d) }))
                                    .sort((a, b) => b.score - a.score);
                                if (scored[0].score > 0 && scored[0].score > (scored[1]?.score || 0)) {
                                    targetDeliv = scored[0].d;
                                }
                            }
                            if (!targetDeliv && pool.length > 1) {
                                functionResult = {
                                    sucesso: false,
                                    precisa_desambiguar: true,
                                    entregas_ativas: pool.map((d, idx) => ({
                                        opcao: idx + 1,
                                        numero_pedido: d.order_number,
                                        cliente: d.customer_name,
                                        endereco: d.address_summary
                                    })),
                                    orientacao: "O entregador possui mais de uma entrega ativa em rota. Pergunte com lista numerada (1, 2...) qual pedido/cliente está com dificuldade antes de acionar!"
                                };
                            } else if (!targetDeliv) {
                                functionResult = {
                                    sucesso: false,
                                    orientacao: "Nenhuma entrega ativa em rota localizada. Peça ao entregador o número do pedido ou nome do cliente."
                                };
                            } else {
                                const legA = await executeCourierToCustomerBridgeLegA({
                                    supabase: dbClient,
                                    realtime: rt,
                                    sock,
                                    tenantId,
                                    instanceId,
                                    courierContact: contactInfo,
                                    courierConvId: conversationId,
                                    courierJid: jid,
                                    targetDelivery: targetDeliv,
                                    reason: call.args?.motivo_dificuldade || textMessage,
                                    botName: botSettings?.name || 'Luna IA'
                                });
                                onIrreversibleSideEffect?.();
                                functionResult = {
                                    sucesso: legA.ok,
                                    mensagem_enviada_ao_cliente: legA.customerSent,
                                    confirmacao_para_motoboy: legA.courierReplyText,
                                    orientacao: "Cliente já foi acionado no WhatsApp e a anotação CRM foi gravada em ambas as conversas! Confirme ao motoboy o endereço e ponto de referência do cliente."
                                };
                            }
                        }
                        else if (call.name === "Registrar_anotacao_crm_interna") {
                            const isSuporteTransferBlockedNow =
                                Boolean(suporteSchedulePolicy?.enabled && !suporteSchedulePolicy.allowHumanTransfer);
                            const hasEscalationInSameTurn =
                                !isSuporteTransferBlockedNow && (
                                    currentBatchToolNames.includes('Escalar_humano') ||
                                    toolExecutionHistory.some(
                                        (t) =>
                                            t.toolName === 'Escalar_humano' &&
                                            t.result?.transferencia_humana_bloqueada_por_horario !== true
                                    ) ||
                                    toolTriggeredHumanHandoff
                                );
                            const combinedNoteProbe = `${call.args?.titulo || ''} ${call.args?.dificuldade_encontrada || ''} ${call.args?.motivo_acionamento_ou_alerta || ''}`;
                            const activeUnpaidPixNow = Boolean(
                                getPendingGastrofoodPixOrder({
                                    tenantId,
                                    conversationId,
                                    storeId: companySettings?.gfood_store_id || '',
                                    phone: contactInfo?.phone || ''
                                }) ||
                                preTurnPendingPixLinks.length > 0 ||
                                liveErpStatusPreTurn?.isUnpaidPixWaitingGateway
                            );
                            const alreadyRanSwitchTool = toolExecutionHistory.some((t) => t.toolName === 'Alterar_pagamento_pedido_pendente');
                            const looksLikeFakePaymentSwitchNote =
                                activeUnpaidPixNow &&
                                !alreadyRanSwitchTool &&
                                !hasEscalationInSameTurn &&
                                /\b(altera[cç][aã]o.*pagamento|troca.*pagamento|mudan[cç]a.*pagamento|forma\s+de\s+pagamento|pix\s+para\s+(?:cart[aã]o|cr[eé]dito|d[eé]bito|dinheiro)|cart[aã]o\s+na\s+entrega|maquininha)\b/i.test(combinedNoteProbe);

                            const alreadyRanOrderSendThisTurn = toolExecutionHistory.some((t) => t.toolName === 'Enviar_pedido_gastrofood');
                            const looksLikeFakeSubstitutionNoteWithoutOrder =
                                isOrderCapableRole &&
                                hasNoLaunchedOrderForCurrentCart &&
                                !sessionOrderContext.lastCreatedOrderId &&
                                !sessionOrderContext.lastCreatedOrderNumber &&
                                (Boolean(recentBlockedEntry) || hasRecentSubstitutionPromptInChat) &&
                                !alreadyRanOrderSendThisTurn &&
                                !hasEscalationInSameTurn &&
                                /\b(substitui[cç][aã]o|substituir|troca|trocar|no\s+lugar|acompanhamento|cozinha|pedido|adicional|vinagrete|pur[eê]|farofa|fritas|salada)\b/i.test(combinedNoteProbe);

                            if (looksLikeFakeSubstitutionNoteWithoutOrder) {
                                functionResult = {
                                    sucesso: false,
                                    anotacao_interna_crm_gravada: false,
                                    bloqueado_lancar_pedido_substituido: true,
                                    orientacao: 'BLOQUEADO: Nenhum pedido real (ACdPedido) foi gerado no ERP GastroFood ainda para este carrinho (ele NÃO está na cozinha; a tentativa anterior foi bloqueada por item indisponível)! Anotar no CRM NÃO cria o pedido! Execute AGORA MESMO a ferramenta "Enviar_pedido_gastrofood" substituindo o item indisponível pela nova opção escolhida pelo cliente!'
                                };
                            } else if (looksLikeFakePaymentSwitchNote) {
                                const detectedChoice = detectExplicitOfflinePaymentChoiceFromText(textMessage);
                                functionResult = {
                                    sucesso: false,
                                    anotacao_interna_crm_gravada: false,
                                    bloqueado_usar_ferramenta_oficial: true,
                                    orientacao: detectedChoice.type === 'explicit'
                                        ? `BLOQUEADO: Anotar no CRM NÃO altera o pedido Pix no ERP GastroFood nem libera o pedido para a cozinha! Como o cliente já informou "${detectedChoice.friendlyLabel}", chame AGORA MESMO a ferramenta "Alterar_pagamento_pedido_pendente" com nova_forma_pagamento: "${detectedChoice.method}"!`
                                        : 'BLOQUEADO: Anotar no CRM NÃO altera o pedido Pix no ERP GastroFood! Como o cliente disse apenas "cartão" sem especificar Crédito ou Débito, pergunte primeiro se será Cartão de Crédito ou Cartão de Débito na entrega, SEM afirmar "já atualizei" ainda!'
                                };
                            } else if (hasEscalationInSameTurn) {
                                functionResult = {
                                    sucesso: true,
                                    anotacao_interna_crm_gravada: true,
                                    consolidada_com_escalonamento_humano: true,
                                    orientacao: "A transferência humana (Escalar_humano) já registrou a Anotação CRM interna consolidada deste turno. Encerre sua resposta confirmando brevemente que chamou uma pessoa responsável."
                                };
                            } else {
                                const noteRes = await recordAiCrmInternalNote({
                                    supabase: dbClient,
                                    tenantId,
                                    contactId: contactId || contactInfo?.id,
                                    conversationId,
                                    category: 'ai_reported_anomaly',
                                    title: call.args?.titulo || 'Anomalia reportada pela IA no atendimento',
                                    difficulty: call.args?.dificuldade_encontrada || '',
                                    escalationReason: call.args?.motivo_acionamento_ou_alerta || '',
                                    clientLastMessage: textMessage
                                });
                                functionResult = {
                                    sucesso: Boolean(noteRes.recorded || noteRes.deduplicated),
                                    anotacao_interna_crm_gravada: Boolean(noteRes.recorded),
                                    orientacao: "Anotação CRM registrada internamente para a equipe (invisível ao cliente no WhatsApp). Continue o atendimento ao cliente com naturalidade."
                                };
                            }
                        }
                        else if (call.name === "Escalar_humano") {
                            const motivoPreview = String(call.args?.motivo || '');
                            const dificuldadePreview = String(call.args?.dificuldade_detalhada || '');
                            if (suporteSchedulePolicy.enabled && !suporteSchedulePolicy.allowHumanTransfer) {
                                suporteBlockedEscalationAttempt = {
                                    motivo: motivoPreview,
                                    dificuldade: dificuldadePreview
                                };
                                functionResult = {
                                    sucesso: false,
                                    transferencia_humana_bloqueada_por_horario: true,
                                    atendimento_ia_mantido_ativo: true,
                                    modo_plantao_atual: suporteSchedulePolicy.shiftMode,
                                    proximo_retorno_humano: suporteSchedulePolicy.callbackOpeningLabel,
                                    orientacao: `BLOQUEIO SOBERANO DE HORÁRIO (Suporte X-Point): A transferência humana NÃO é permitida neste momento (${suporteSchedulePolicy.shiftSummaryPt}). É TERMINANTEMENTE PROIBIDO dizer que vai transferir ou chamar um técnico/atendente agora! Ajude o cliente ao máximo com o passo a passo técnico da Base RAG e, em último caso, informe com transparência que registrou um chamado técnico para retorno da nossa equipe ${suporteSchedulePolicy.callbackOpeningLabel} (solicitando Nome Fantasia ou CNPJ da loja e resumo/print caso ainda não informados).`
                                };
                            } else if (
                                periodNotice.isActive &&
                                isClosedCheckoutOrSiteErrorDuringPeriodNotice({
                                    textMessage,
                                    motivo: motivoPreview,
                                    dificuldade: dificuldadePreview
                                })
                            ) {
                                functionResult = {
                                    sucesso: false,
                                    escalonamento_bloqueado_recesso_ativo: true,
                                    atendimento_mantido_ativo: true,
                                    titulo_periodo: periodNotice.title,
                                    proxima_abertura: periodNotice.formattedEndBr,
                                    orientacao: `NÃO ESCALE PARA HUMANO: A mensagem/erro no site ou cardápio digital (ex.: loja fechada, carrinho bloqueado ou error.message catch) ocorre de forma esperada porque estamos fechados para ${periodNotice.title} até ${periodNotice.formattedEndBr} — NÃO é um bug técnico! Explique isso com gentileza e tranquilidade ao cliente informando o retorno em ${periodNotice.formattedEndBr}, sem pausar a conversa nem chamar atendente.`
                                };
                            } else if (sessionOrderContext.orderAlertHandledWithoutPause) {
                                functionResult = {
                                    sucesso: true,
                                    atendimento_mantido_ativo: true,
                                    orientacao: "ATENÇÃO: A equipe do caixa JÁ FOI NOTIFICADA automaticamente na impressora térmica física e na Anotação CRM interna sobre este pedido! NÃO pause nem encerre a conversa e NÃO diga 'vou chamar um atendente'; apenas confirme com simpatia que o pedido foi encaminhado para conferência prioritária da cozinha/caixa e permaneça à disposição."
                                };
                            } else {
                                const motivoStr = String(call.args?.motivo || '');
                                const dificuldadeStr = String(call.args?.dificuldade_detalhada || '');
                                const isPixValidationEscalation = /\b(comprovante|pix|pagamento)\b/i.test(motivoStr);
                                const isTrustedSuperClient = Boolean(
                                    contactInfo?.customer_profile?.trusted_pix_receipt === true ||
                                    Number(contactInfo?.customer_profile?.total_orders_count || 0) > 2
                                ) && contactInfo?.customer_profile?.trusted_pix_override !== 'force_manual_validation';

                                let autoReleasedTrustedPix = null;
                                if (isPixValidationEscalation && isTrustedSuperClient) {
                                    const { receiptText, expectedTotal, pendingPix } = collectRecentReceiptAndExpectedTotal('', null);
                                    if (receiptText && expectedTotal > 0) {
                                        autoReleasedTrustedPix = await confirmTrustedCustomerPixOrderAndNotifyPrinter({
                                            tenantId,
                                            conversationId,
                                            contactInfo,
                                            companySettings,
                                            pedidoId: sessionOrderContext.lastCreatedOrderId || pendingPix?.pedidoId || '',
                                            cdPedido: sessionOrderContext.lastCreatedOrderNumber || pendingPix?.cdPedido || '',
                                            expectedOrderTotal: expectedTotal,
                                            receiptAnalysisText: receiptText,
                                            logFn: (entry) => console.log(`[Gastrofood API] ${JSON.stringify({ type: 'gastrofood_api', ...entry })}`)
                                        });
                                    }
                                }

                                if (autoReleasedTrustedPix?.ok) {
                                    onIrreversibleSideEffect?.();
                                    preTurnPendingPixLinks = [];
                                    if (liveErpStatusPreTurn) liveErpStatusPreTurn.isUnpaidPixWaitingGateway = false;
                                    functionResult = {
                                        sucesso: true,
                                        comprovante_pix_liberado_automaticamente: true,
                                        numero_pedido: autoReleasedTrustedPix.cdPedido || '',
                                        aviso_impressora_disparado: autoReleasedTrustedPix.printedThermalAlert,
                                        orientacao: "SUPER CLIENTE (> 2 pedidos): O comprovante PIX foi validado com sucesso, o pedido já foi liberado diretamente para a cozinha e um recado foi impresso na impressora do caixa para conferência! NÃO diga que vai chamar uma pessoa responsável; apenas agradeça o comprovante com muito carinho e confirme que o pedido já está sendo preparado!"
                                    };
                                } else {
                                    onIrreversibleSideEffect?.();
                                    toolTriggeredHumanHandoff = true;
                                    if (conversationId) {
                                        if (!this.pendingHandoffConvs) this.pendingHandoffConvs = new Set();
                                        this.pendingHandoffConvs.add(conversationId);
                                        closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                                        await clearOrderConfirmationCandidateAsyncSafe({
                                            tenantId,
                                            conversationId,
                                            reason: 'human_handoff_tool'
                                        });
                                    }
                                    const printerOutcome = await this.triggerAvisoImpressaoDetalhado({
                                        tenantId,
                                        conversationId,
                                        contactInfo,
                                        jid,
                                        companySettings,
                                        motivo: call.args?.motivo,
                                        textMessage
                                    });
                                    await recordAiCrmInternalNote({
                                        supabase: dbClient,
                                        tenantId,
                                        contactId: contactId || contactInfo?.id,
                                        conversationId,
                                        category: 'human_handoff',
                                        title: `Atendimento escalado para operador humano (${motivoStr || 'solicitação'})`,
                                        difficulty: dificuldadeStr || `A IA acionou transferência humana durante o atendimento (motivo: "${motivoStr || 'não especificado'}").`,
                                        escalationReason: `Acionada pessoa responsável para assumir o caso: ${motivoStr || 'atendimento humano'}.`,
                                        actionTaken: 'IA pausada temporariamente para atendimento humano.',
                                        printerAlertDispatched: printerOutcome.dispatched,
                                        printerAlertStatus: printerOutcome.printerAlertStatus,
                                        orderNumber: sessionOrderContext.lastCreatedOrderNumber || preTurnPendingPixLinks[0]?.orderNumber || liveErpStatusPreTurn?.orderNumber || '',
                                        orderId: sessionOrderContext.lastCreatedOrderId || preTurnPendingPixLinks[0]?.orderId || liveErpStatusPreTurn?.orderId || '',
                                        clientLastMessage: textMessage
                                    });
                                    functionResult = { status: "Atendimento transferido para a equipe humana e Anotação CRM interna registrada. Encerre sua participação informando cordial e brevemente ao cliente que uma pessoa responsável foi chamada para atendê-lo." };
                                }
                            }
                        }
                        else if (call.name === "Confirmar_comprovante_pix_cliente_antigo") {
                            const { receiptText, expectedTotal, pendingPix } = collectRecentReceiptAndExpectedTotal(
                                call.args?.resumo_comprovante || '',
                                call.args?.valor_esperado || null
                            );
                            const releaseOutcome = await confirmTrustedCustomerPixOrderAndNotifyPrinter({
                                tenantId,
                                conversationId,
                                contactInfo,
                                companySettings,
                                pedidoId: call.args?.id_pedido || sessionOrderContext.lastCreatedOrderId || pendingPix?.pedidoId || '',
                                cdPedido: sessionOrderContext.lastCreatedOrderNumber || pendingPix?.cdPedido || '',
                                expectedOrderTotal: expectedTotal,
                                receiptAnalysisText: receiptText,
                                logFn: (entry) => console.log(`[Gastrofood API] ${JSON.stringify({ type: 'gastrofood_api', ...entry })}`)
                            });

                            if (releaseOutcome.ok) {
                                onIrreversibleSideEffect?.();
                                preTurnPendingPixLinks = [];
                                if (liveErpStatusPreTurn) liveErpStatusPreTurn.isUnpaidPixWaitingGateway = false;
                                closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                                await markPixPaymentLinksPaid({
                                    conversationId,
                                    orderId: call.args?.id_pedido || sessionOrderContext.lastCreatedOrderId || pendingPix?.pedidoId || '',
                                    orderNumber: releaseOutcome.cdPedido || sessionOrderContext.lastCreatedOrderNumber || pendingPix?.cdPedido || '',
                                    supabaseClient: dbClient
                                }).catch(() => {});
                                functionResult = {
                                    sucesso: true,
                                    ok: true,
                                    pedido_liberado_cozinha: releaseOutcome.releasedInGastrofood,
                                    aviso_impresso_no_caixa: releaseOutcome.printedThermalAlert,
                                    numero_pedido: releaseOutcome.cdPedido || '',
                                    valor_validado: releaseOutcome.verification?.extractedAmount ?? expectedTotal,
                                    orientacao: "Comprovante PIX aceito com sucesso para este cliente recorrente! O pedido já foi liberado em PIX para preparo e a impressora térmica do estabelecimento imprimiu o lembrete para o caixa confirmar o PIX no banco. Responda com simpatia confirmando o recebimento do comprovante e que o pedido já seguiu para preparo!"
                                };
                            } else {
                                const reason = releaseOutcome.verification?.reason || 'requires_human';
                                functionResult = {
                                    sucesso: false,
                                    ok: false,
                                    motivo_bloqueio: reason,
                                    valor_lido_comprovante: releaseOutcome.verification?.extractedAmount ?? null,
                                    valor_esperado_pedido: expectedTotal,
                                    orientacao: reason === 'insufficient_order_history'
                                        ? "Este cliente ainda não possui mais de 2 pedidos concluídos na casa. Chame 'Escalar_humano' (motivo: 'validar comprovante pix cliente novo') para que um operador valide o comprovante."
                                        : reason === 'amount_mismatch'
                                        ? "O valor identificado no comprovante diverge do total esperado do pedido. Chame 'Escalar_humano' (motivo: 'divergencia valor comprovante pix') para conferência humana."
                                        : "Não foi possível confirmar automaticamente a imagem como comprovante PIX. Chame 'Escalar_humano' (motivo: 'validar comprovante pix') para conferência humana."
                                };
                            }
                        }
                        else if (call.name === "Alterar_pagamento_pedido_pendente") {
                            if (periodNotice.isActive && periodNotice.blockOrders !== false) {
                                functionResult = {
                                    sucesso: false,
                                    ok: false,
                                    bloqueado_loja_fechada: true,
                                    bloqueado_recesso_programado: true,
                                    titulo_periodo: periodNotice.title,
                                    mensagem_loja: periodNotice.message,
                                    proxima_abertura: periodNotice.formattedEndBr,
                                    orientacao: `BLOQUEIO DE PAUSA / RECESSO PROGRAMADO (${periodNotice.title}): A loja está fechada até ${periodNotice.formattedEndBr} e não há cozinha ativa para liberar ou converter pedidos pendentes agora. Informe o cliente com cordialidade sobre o retorno em ${periodNotice.formattedEndBr}.`
                                };
                            } else {
                            const rawNewMethod = String(call.args?.nova_forma_pagamento || '').trim();
                            const rawTrocoPara = (call.args?.troco_para !== undefined && call.args?.troco_para !== null && call.args?.troco_para !== '')
                                ? Number(call.args.troco_para)
                                : null;
                            const explicitOrdNum = String(call.args?.numero_pedido || '').replace(/[{}#\s]/g, '').trim() || null;
                            const pendingPixHint = getPendingGastrofoodPixOrder({
                                tenantId,
                                conversationId,
                                storeId: companySettings?.gfood_store_id || '',
                                phone: contactInfo?.phone || ''
                            });
                            const isExplicitUuid = Boolean(
                                explicitOrdNum &&
                                /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(explicitOrdNum)
                            );
                            const resolvedOrderId = isExplicitUuid
                                ? explicitOrdNum
                                : (
                                    (!explicitOrdNum || explicitOrdNum === String(sessionOrderContext.lastCreatedOrderNumber || preTurnPendingPixLinks[0]?.orderNumber || pendingPixHint?.cdPedido || ''))
                                        ? (sessionOrderContext.lastCreatedOrderId || pendingPixHint?.pedidoId || preTurnPendingPixLinks[0]?.orderId || liveErpStatusPreTurn?.orderId || null)
                                        : null
                                );
                            const resolvedOrderNum = (!isExplicitUuid && explicitOrdNum)
                                ? explicitOrdNum
                                : (
                                    sessionOrderContext.lastCreatedOrderNumber ||
                                    pendingPixHint?.cdPedido ||
                                    preTurnPendingPixLinks[0]?.orderNumber ||
                                    liveErpStatusPreTurn?.orderNumber ||
                                    null
                                );

                            let result;
                            try {
                                result = await convertUnpaidPixOrderPaymentSafe({
                                    tenantId,
                                    conversationId,
                                    contactId: contactId || contactInfo?.id || null,
                                    phone: contactInfo?.phone || jid || '',
                                    companySettings,
                                    contactInfo,
                                    orderId: resolvedOrderId,
                                    orderNumber: resolvedOrderNum,
                                    newPaymentMethod: rawNewMethod,
                                    changeForAmount: Number.isFinite(rawTrocoPara) && rawTrocoPara > 0 ? rawTrocoPara : null,
                                    supabaseClient: dbClient,
                                    dispatchPrinterAlertFn: async (printerPayload) => {
                                        const rawMsg = typeof printerPayload === 'string'
                                            ? printerPayload
                                            : (printerPayload?.message || `TROCA PAGTO WHATSAPP: PEDIDO #${printerPayload?.orderNumber || 'S/N'} P/ ${printerPayload?.normalizedPaymentMethod || 'ENTREGA'}`);
                                        return await dispatchAvisoImpressao({
                                            companySettings,
                                            message: normalizeThermalPrinterText(rawMsg, 145),
                                            action: 'Aviso Impressao Troca Pagto Pix->Entrega',
                                            tenantId,
                                            logFn: logGastrofoodCall
                                        });
                                    }
                                });
                            } catch (errConv) {
                                result = {
                                    ok: false,
                                    errorCode: 'CONVERSION_EXCEPTION',
                                    orderId: resolvedOrderId,
                                    orderNumber: resolvedOrderNum,
                                    attempt1Error: errConv?.message || String(errConv)
                                };
                            }

                            if (result?.ok === true) {
                                onIrreversibleSideEffect?.();
                                closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                                preTurnPendingPixLinks = [];
                                const updatedOrdId = result.newOrderId || result.orderId || sessionOrderContext.lastCreatedOrderId;
                                const updatedOrdNum = result.newOrderNumber || result.orderNumber || sessionOrderContext.lastCreatedOrderNumber;
                                sessionOrderContext.lastCreatedOrderId = updatedOrdId || sessionOrderContext.lastCreatedOrderId;
                                sessionOrderContext.lastCreatedOrderNumber = updatedOrdNum || sessionOrderContext.lastCreatedOrderNumber;
                                sessionOrderContext.lastCreatedOrderPagto = result.normalizedPaymentMethod || rawNewMethod;
                                if (Number(result.orderTotal) > 0) {
                                    sessionOrderContext.lastCreatedOrderTotal = Number(result.orderTotal);
                                }
                                if (conversationId) {
                                    this.recentOrderByConversation?.set(conversationId, {
                                        lastCreatedOrderId: sessionOrderContext.lastCreatedOrderId,
                                        lastCreatedOrderNumber: sessionOrderContext.lastCreatedOrderNumber,
                                        lastCreatedOrderPagto: sessionOrderContext.lastCreatedOrderPagto,
                                        lastCreatedOrderTotal: sessionOrderContext.lastCreatedOrderTotal,
                                        lastSubmittedOrderPayload: sessionOrderContext.lastSubmittedOrderPayload || null,
                                        timestamp: Date.now()
                                    });
                                }
                                if (liveErpStatusPreTurn) {
                                    liveErpStatusPreTurn = {
                                        ...liveErpStatusPreTurn,
                                        orderId: updatedOrdId,
                                        orderNumber: updatedOrdNum,
                                        status: Number(result.status || 2),
                                        isUnpaidPixWaitingGateway: false,
                                        isIntegratedInPdv: true
                                    };
                                }

                                if (result.mode === 'in_place_update') {
                                    functionResult = {
                                        ok: true,
                                        sucesso: true,
                                        mode: 'in_place_update',
                                        numero_pedido: result.orderNumber,
                                        id_pedido: result.orderId,
                                        status_gastrofood: result.status ?? 2,
                                        forma_pagamento_atualizada: result.normalizedPaymentMethod,
                                        valor_total: result.orderTotal,
                                        valor_recebido_troco: result.receivedAmount,
                                        integrado_pdv_cozinha: true,
                                        orientacao: `SUCESSO! O Pedido #${result.orderNumber} foi atualizado diretamente no GastroFood para "${result.normalizedPaymentMethod}" (Status = 2) e integrado direto no PDV/cozinha! Confirme com simpatia ao cliente que a forma de pagamento foi alterada e o Pedido #${result.orderNumber} já foi liberado para preparo na cozinha.`
                                    };
                                } else if (result.mode === 'replacement_order') {
                                    functionResult = {
                                        ok: true,
                                        sucesso: true,
                                        mode: 'replacement_order',
                                        pedido_pix_anterior: result.oldOrderNumber,
                                        novo_numero_pedido: result.newOrderNumber || result.orderNumber,
                                        id_novo_pedido: result.newOrderId || result.orderId,
                                        forma_pagamento_atualizada: result.normalizedPaymentMethod,
                                        valor_total: result.orderTotal,
                                        valor_recebido_troco: result.receivedAmount,
                                        integrado_pdv_cozinha: true,
                                        orientacao: `SUCESSO! O Pedido Pix #${result.oldOrderNumber} foi substituído pelo novo Pedido #${result.newOrderNumber || result.orderNumber} com pagamento em "${result.normalizedPaymentMethod}", já liberado direto para o PDV/cozinha! Informe com clareza e simpatia ao cliente o novo número do Pedido #${result.newOrderNumber || result.orderNumber} e que ele já seguiu para preparo na cozinha.`
                                    };
                                } else {
                                    functionResult = {
                                        ok: true,
                                        sucesso: true,
                                        mode: 'already_integrated_in_pdv',
                                        numero_pedido: result.orderNumber,
                                        id_pedido: result.orderId,
                                        status_gastrofood: result.status,
                                        forma_pagamento_solicitada: result.normalizedPaymentMethod,
                                        aviso_impressora_caixa_enviado: true,
                                        orientacao: `O Pedido #${result.orderNumber} já estava integrado no PDV/cozinha (Status = ${result.status}) e um aviso automático na impressora térmica foi enviado ao caixa para levar a maquininha/troco (${result.normalizedPaymentMethod})! Confirme isso com tranquilidade ao cliente.`
                                    };
                                }
                            } else if (result?.requiresClarification || result?.errorCode === 'AMBIGUOUS_CARD_TYPE') {
                                functionResult = {
                                    ok: false,
                                    sucesso: false,
                                    errorCode: 'AMBIGUOUS_CARD_TYPE',
                                    requiresClarification: true,
                                    orientacao: result?.message || 'O cliente disse apenas "cartão" sem especificar Crédito ou Débito. Pergunte educadamente se será no Cartão de Crédito ou Cartão de Débito na entrega, SEM afirmar "já atualizei" ainda!'
                                };
                            } else if (result?.errorCode === 'INVALID_CHANGE_AMOUNT') {
                                functionResult = {
                                    ok: false,
                                    sucesso: false,
                                    errorCode: 'INVALID_CHANGE_AMOUNT',
                                    valor_total_pedido: result?.orderTotal,
                                    orientacao: result?.message || `O valor informado para troco é menor que o total do pedido (R$ ${Number(result?.orderTotal || 0).toFixed(2).replace('.', ',')}). Pergunte ao cliente para qual valor em dinheiro ele precisa de troco (ou se não precisa de troco).`
                                };
                            } else {
                                onIrreversibleSideEffect?.();
                                toolTriggeredHumanHandoff = true;
                                if (conversationId) {
                                    if (!this.pendingHandoffConvs) this.pendingHandoffConvs = new Set();
                                    this.pendingHandoffConvs.add(conversationId);
                                    closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                                }
                                const printerOutcome = await this.triggerAvisoImpressaoDetalhado({
                                    tenantId,
                                    conversationId,
                                    contactInfo,
                                    jid,
                                    companySettings,
                                    motivo: `troca pix->${rawNewMethod} #${result?.orderNumber || resolvedOrderNum || ''}`.trim(),
                                    textMessage
                                });
                                await recordAiCrmInternalNote({
                                    supabase: dbClient,
                                    tenantId,
                                    contactId: contactId || contactInfo?.id,
                                    conversationId,
                                    category: 'human_handoff',
                                    title: `Falha ao converter Pedido Pix #${result?.orderNumber || resolvedOrderNum || 'pendente'} para ${rawNewMethod}`,
                                    difficulty: `O cliente solicitou alterar o pagamento do pedido Pix pendente para "${rawNewMethod}", mas a conversão automática no ERP falhou (${result?.errorCode || 'erro_erp'}).`,
                                    technicalReason: [result?.attempt1Error, result?.attempt2Error, result?.message].filter(Boolean).join(' | ').slice(0, 400),
                                    escalationReason: `Finalizar manualmente no caixa a troca de Pix para ${rawNewMethod} e liberar o pedido #${result?.orderNumber || resolvedOrderNum || ''} na cozinha.`,
                                    actionTaken: 'IA pausada temporariamente para atendimento humano imediato.',
                                    printerAlertDispatched: printerOutcome.dispatched,
                                    printerAlertStatus: printerOutcome.printerAlertStatus,
                                    orderNumber: result?.orderNumber || resolvedOrderNum || '',
                                    orderId: result?.orderId || resolvedOrderId || '',
                                    clientLastMessage: textMessage
                                });
                                functionResult = {
                                    ok: false,
                                    sucesso: false,
                                    errorCode: result?.errorCode || 'CONVERSION_FAILED',
                                    atendimento_escalado_humano: true,
                                    orientacao: 'ATENÇÃO (HONESTIDADE OBRIGATÓRIA): Não foi possível converter automaticamente o pedido Pix no sistema neste instante, e um atendente humano do caixa JÁ FOI ACIONADO na impressora e no painel. É TERMINANTEMENTE PROIBIDO mentir dizendo que o pedido já foi atualizado ou que está na cozinha! Informe com honestidade e gentileza ao cliente que já chamou uma pessoa responsável do caixa para concluir a alteração do pagamento e liberar o pedido dele imediatamente.'
                                };
                            }
                            }
                        }
                        else if (call.name === "Salvar_preferencias_cliente") {
                            if (contactId && contactInfo) {
                                try {
                                    const prevProf = (contactInfo.customer_profile && typeof contactInfo.customer_profile === 'object')
                                        ? contactInfo.customer_profile
                                        : {};
                                    const loyalty = computeCustomerLoyaltyTier(prevProf.total_orders_count || 0, prevProf);
                                    const nextProf = {
                                        ...prevProf,
                                        version: 1,
                                        customer_tier: loyalty.tier,
                                        customer_tier_label: loyalty.label,
                                        trusted_pix_receipt: loyalty.trustedPixReceipt,
                                        ...(call.args?.preferencia_talheres ? { cutlery_preference: call.args.preferencia_talheres } : {}),
                                        ...(call.args?.modalidade_habitual ? { preferred_fulfillment: call.args.modalidade_habitual } : {}),
                                        ...(call.args?.pagamento_habitual ? { preferred_payment: call.args.pagamento_habitual } : {}),
                                        ...(call.args?.instrucao_entrega ? { delivery_instructions: call.args.instrucao_entrega } : {}),
                                        ...(call.args?.preferencia_preparo ? {
                                            preparation_preferences: Array.from(new Set([
                                                call.args.preferencia_preparo,
                                                ...(Array.isArray(prevProf.preparation_preferences) ? prevProf.preparation_preferences : [])
                                            ])).slice(0, 8)
                                        } : {}),
                                        last_synced_at: new Date().toISOString()
                                    };
                                    await supabase.from('contacts').update({ customer_profile: nextProf }).eq('id', contactId);
                                    contactInfo.customer_profile = nextProf;
                                    functionResult = { sucesso: true, status: "Preferências habituais salvas na Ficha do Contato com sucesso." };
                                } catch (errPref) {
                                    functionResult = { erro: errPref?.message || "Erro ao salvar preferências." };
                                }
                            } else {
                                functionResult = { erro: "Contato não identificado para salvar preferências." };
                            }
                        }
                        else if (call.name === "Atualizar_nome_contato") {
                            if (contactId) {
                                await supabase.from('contacts').update({ name: call.args.nome_cliente }).eq('id', contactId);
                            }
                            functionResult = { status: "Nome do contato atualizado com sucesso no sistema para " + call.args.nome_cliente };
                        }
                        else if (call.name === "Atualizar_endereco_contato") {
                            if (contactId) {
                                try {
                                    // 1. Busca os dados atuais do contato
                                    const { data: contact } = await supabase
                                        .from('contacts')
                                        .select('*')
                                        .eq('id', contactId)
                                        .single();
                                    
                                    if (contact) {
                                        let currentAddresses = Array.isArray(contact.addresses) ? [...contact.addresses] : [];
                                        let mainAddr = currentAddresses[0] || {};
                                        
                                        // 2. Extrai e mescla os dados fornecidos com os existentes
                                        const finalCep = call.args.cep !== undefined ? String(call.args.cep).replace(/\D/g, '') : (mainAddr.cep || contact.cep || '');
                                        const finalStreet = call.args.rua !== undefined ? call.args.rua : (mainAddr.street || mainAddr.address_street || contact.address_street || '');
                                        const finalNumber = call.args.numero !== undefined ? call.args.numero : (mainAddr.number || mainAddr.address_number || contact.address_number || '');
                                        const finalNeighborhood = call.args.bairro !== undefined ? call.args.bairro : (mainAddr.neighborhood || mainAddr.address_neighborhood || contact.address_neighborhood || '');
                                        const finalCity = call.args.cidade !== undefined ? call.args.cidade : (mainAddr.city || mainAddr.address_city || contact.address_city || '');
                                        const finalState = call.args.estado !== undefined ? call.args.estado : (mainAddr.state || mainAddr.address_state || contact.address_state || '');
                                        const finalApartment = call.args.ap !== undefined ? call.args.ap : (mainAddr.apartment || mainAddr.ap || contact.ap || '');
                                        const finalBlock = call.args.bloco !== undefined ? call.args.bloco : (mainAddr.block || contact.block || '');
                                        const finalReference = call.args.referencia !== undefined ? call.args.referencia : (mainAddr.reference || contact.reference || '');
                                        
                                        // 3. Determina as coordenadas
                                        let finalLatitude = mainAddr.latitude || contact.latitude || '';
                                        let finalLongitude = mainAddr.longitude || contact.longitude || '';
                                        
                                        if (call.args.latitude !== undefined && call.args.longitude !== undefined) {
                                            finalLatitude = call.args.latitude;
                                            finalLongitude = call.args.longitude;
                                        } else {
                                            // Se o CEP ou a rua mudaram, recalcula a geolocalização
                                            const cepChanged = call.args.cep !== undefined && String(call.args.cep).replace(/\D/g, '') !== String(contact.cep || '').replace(/\D/g, '');
                                            const streetChanged = call.args.rua !== undefined && call.args.rua !== contact.address_street;
                                            const numChanged = call.args.numero !== undefined && call.args.numero !== contact.address_number;
                                            
                                            if (cepChanged || streetChanged || numChanged || !finalLatitude || !finalLongitude) {
                                                const coords = await getCoordsFromAddress(finalCep, finalStreet, finalNumber, finalCity, finalState);
                                                if (coords.latitude && coords.longitude) {
                                                    finalLatitude = coords.latitude;
                                                    finalLongitude = coords.longitude;
                                                }
                                            }
                                        }
                                        
                                        // 4. Monta o endereço atualizado (suportando múltiplos endereços sem sobrescrever o anterior quando for um novo local)
                                        const isDistinctNewStreet =
                                            Boolean(call.args.rua && mainAddr.street) &&
                                            normalizeSearchText(call.args.rua) !== normalizeSearchText(mainAddr.street) &&
                                            Boolean(mainAddr.number);
                                        const shouldAppendNewAddr =
                                            (call.args.adicionar_novo_endereco === true || isDistinctNewStreet) &&
                                            currentAddresses.length > 0 &&
                                            currentAddresses.length < 5;

                                        const addrLabel = String(
                                            call.args.apelido_endereco ||
                                            (shouldAppendNewAddr ? `Endereço ${currentAddresses.length + 1}` : (mainAddr.label || 'Principal'))
                                        ).trim();

                                        const updatedAddrObj = {
                                            label: addrLabel,
                                            cep: finalCep,
                                            street: finalStreet,
                                            number: finalNumber,
                                            neighborhood: finalNeighborhood,
                                            city: finalCity,
                                            state: finalState,
                                            apartment: finalApartment,
                                            block: finalBlock,
                                            reference: finalReference,
                                            latitude: finalLatitude,
                                            longitude: finalLongitude
                                        };
                                        
                                        if (currentAddresses.length === 0) {
                                            currentAddresses.push(updatedAddrObj);
                                        } else if (shouldAppendNewAddr) {
                                            currentAddresses.push(updatedAddrObj);
                                        } else {
                                            currentAddresses[0] = {
                                                ...currentAddresses[0],
                                                ...updatedAddrObj
                                            };
                                        }

                                        const rootAddr = currentAddresses[0];
                                        // 5. Monta payload de atualização para o Supabase
                                        const updatePayload = {
                                            cep: rootAddr.cep,
                                            address_street: rootAddr.street,
                                            address_number: rootAddr.number,
                                            address_neighborhood: rootAddr.neighborhood,
                                            address_city: rootAddr.city,
                                            address_state: rootAddr.state,
                                            ap: rootAddr.apartment,
                                            block: rootAddr.block,
                                            reference: rootAddr.reference,
                                            latitude: rootAddr.latitude,
                                            longitude: rootAddr.longitude,
                                            addresses: currentAddresses
                                        };
                                        
                                        if (call.args.notes !== undefined) {
                                            updatePayload.notes = call.args.notes;
                                        }
                                        
                                        const { error: updErr } = await supabase.from('contacts').update(updatePayload).eq('id', contactId);
                                        if (updErr) {
                                            console.warn(`[AutomationWorker - Endereço] Aviso ao salvar colunas estendidas (${updErr.message}), aplicando fallback seguro...`);
                                            const { ap, block, reference, ...safeRootPayload } = updatePayload;
                                            await supabase.from('contacts').update(safeRootPayload).eq('id', contactId);
                                        }
                                        if (contactInfo) {
                                            Object.assign(contactInfo, updatePayload);
                                        }
                                        console.log(`[AutomationWorker - Endereço] Contato ${contactId} atualizado com sucesso. Payload:`, updatePayload);
                                        functionResult = { status: "Dados de endereço do contato atualizados com sucesso no sistema (colunas raiz e múltiplos endereços sincronizados)." };
                                    } else {
                                        functionResult = { erro: "Contato não localizado na base de dados." };
                                    }
                                } catch (errUpdate) {
                                    console.error("[AutomationWorker - Endereço] Erro ao atualizar endereço do contato:", errUpdate);
                                    functionResult = { erro: "Erro ao processar a atualização do endereço no banco de dados." };
                                }
                            } else {
                                functionResult = { erro: "Identificação do contato não fornecida no contexto." };
                            }
                        }
                        else if (call.name === "Consultar_cep") {
                            const rawCep = String(call.args.cep || '').replace(/\D/g, '');
                            if (rawCep.length !== 8) {
                                functionResult = { erro: "O CEP fornecido é inválido. Deve conter exatamente 8 algarismos." };
                            } else {
                                let cepSuccess = false;
                                const cepUrl = companySettings.cep_json_url || CEP_DEFAULT_URL;
                                try {
                                    const cepToken = companySettings.cep_json_token || GASTROFOOD_DEFAULT_TOKEN;
                                    const cepPayloadTemplate = companySettings.cep_json_payload || DEFAULT_CEP_PAYLOAD;

                                    let bodyObj = { ACep: rawCep };
                                    if (cepPayloadTemplate) {
                                        try {
                                            const parsed = typeof cepPayloadTemplate === 'string' ? JSON.parse(cepPayloadTemplate) : cepPayloadTemplate;
                                            bodyObj = { ...parsed };
                                            const cepKey = Object.keys(bodyObj).find(k => k.toLowerCase().includes('cep')) || 'ACep';
                                            bodyObj[cepKey] = rawCep;
                                        } catch (e) {}
                                    }
                                    if (companySettings && companySettings.gfood_store_id) {
                                        bodyObj = injectStoreId(bodyObj, companySettings.gfood_store_id);
                                    }

                                    const headers = { 'Content-Type': 'application/json' };
                                    if (cepToken) {
                                        headers['Authorization'] = cepToken.startsWith('Bearer ') ? cepToken : `Bearer ${cepToken}`;
                                    }

                                    console.log(`[AutomationWorker - CEP] Consultando CEP ${rawCep} via Gastrofood API...`);
                                    logGastrofoodCall({
                                        direction: 'request',
                                        action: 'Validar CEP',
                                        method: 'POST',
                                        url: cepUrl,
                                        payload: bodyObj
                                    });

                                    const response = await fetch(cepUrl, {
                                        method: 'POST',
                                        headers,
                                        body: JSON.stringify(bodyObj)
                                    });

                                    if (response.ok) {
                                        const resData = await response.json();
                                        logGastrofoodCall({
                                            direction: 'response',
                                            action: 'Validar CEP',
                                            method: 'POST',
                                            url: cepUrl,
                                            status: response.status,
                                            response: resData
                                        });

                                        const data = resData.data || resData;
                                        if (data && !data.erro && !data.error && (data.logradouro || data.Logradouro || data.rua || data.Rua)) {
                                            functionResult = {
                                                logradouro: data.logradouro || data.Logradouro || data.rua || data.Rua || '',
                                                bairro: data.bairro || data.Bairro || '',
                                                cidade: data.cidade || data.Cidade || data.localidade || data.Localidade || '',
                                                estado: data.estado || data.Estado || data.uf || data.Uf || '',
                                                cep: data.cep || data.Cep || rawCep
                                            };
                                            const coords = await getCoordsFromAddress(rawCep, functionResult.logradouro, '', functionResult.cidade, functionResult.estado);
                                            functionResult.latitude = coords.latitude;
                                            functionResult.longitude = coords.longitude;
                                            cepSuccess = true;
                                        } else {
                                            console.warn(`[AutomationWorker - CEP] Gastrofood retornou resposta vazia ou erro para CEP ${rawCep}:`, data);
                                        }
                                    } else {
                                        const errText = await response.text();
                                        console.warn(`[AutomationWorker - CEP] Falha HTTP na consulta de CEP ${rawCep} via Gastrofood (Status: ${response.status}). Detalhes: ${errText}`);
                                        logGastrofoodCall({
                                            direction: 'error',
                                            action: 'Validar CEP',
                                            method: 'POST',
                                            url: cepUrl,
                                            status: response.status,
                                            error: errText
                                        });
                                    }
                                } catch (errGastroCep) {
                                    console.error("[AutomationWorker - CEP] Erro na consulta do CEP via Gastrofood API:", errGastroCep);
                                    logGastrofoodCall({
                                        direction: 'error',
                                        action: 'Validar CEP',
                                        method: 'POST',
                                        url: cepUrl,
                                        error: errGastroCep.message
                                    });
                                }

                                // Fallback para ViaCEP se falhar ou não retornar dados válidos
                                if (!cepSuccess) {
                                    try {
                                        console.log(`[AutomationWorker - CEP] Consultando CEP ${rawCep} na ViaCEP (Fallback)...`);
                                        const response = await fetch(`https://viacep.com.br/ws/${rawCep}/json/`);
                                        if (response.ok) {
                                            const data = await response.json();
                                            if (data.erro) {
                                                functionResult = { erro: "O CEP pesquisado não foi localizado na base dos Correios." };
                                            } else {
                                                functionResult = {
                                                    logradouro: data.logradouro || '',
                                                    bairro: data.bairro || '',
                                                    cidade: data.localidade || '',
                                                    estado: data.uf || '',
                                                    cep: data.cep || ''
                                                };
                                                const coords = await getCoordsFromAddress(rawCep, functionResult.logradouro, '', functionResult.cidade, functionResult.estado);
                                                functionResult.latitude = coords.latitude;
                                                functionResult.longitude = coords.longitude;
                                                cepSuccess = true;
                                            }
                                        } else {
                                            functionResult = { erro: "Serviço de busca de CEP temporariamente indisponível." };
                                        }
                                    } catch (cepErr) {
                                        console.error("[AutomationWorker - CEP] Erro na requisição ViaCEP:", cepErr);
                                        functionResult = { erro: "Erro ao conectar-se ao servidor de CEP." };
                                    }
                                }

                                // Auto-save address if contact does not have one
                                if (contactId && cepSuccess && functionResult && !functionResult.erro) {
                                    try {
                                        const { data: contact } = await supabase.from('contacts').select('*').eq('id', contactId).single();
                                        if (contact && (!contact.address_street || !contact.cep)) {
                                            let currentAddresses = Array.isArray(contact.addresses) ? [...contact.addresses] : [];
                                            const updatedMainAddr = {
                                                cep: rawCep,
                                                street: functionResult.logradouro || '',
                                                number: '',
                                                neighborhood: functionResult.bairro || '',
                                                city: functionResult.cidade || '',
                                                state: functionResult.estado || '',
                                                apartment: '',
                                                block: '',
                                                reference: '',
                                                latitude: functionResult.latitude || '',
                                                longitude: functionResult.longitude || ''
                                            };
                                            
                                            if (currentAddresses.length === 0) {
                                                currentAddresses.push(updatedMainAddr);
                                            } else {
                                                currentAddresses[0] = {
                                                    ...currentAddresses[0],
                                                    ...updatedMainAddr
                                                };
                                            }
                                            
                                            const updatePayload = {
                                                cep: rawCep,
                                                address_street: functionResult.logradouro || '',
                                                address_neighborhood: functionResult.bairro || '',
                                                address_city: functionResult.cidade || '',
                                                address_state: functionResult.estado || '',
                                                latitude: functionResult.latitude || '',
                                                longitude: functionResult.longitude || '',
                                                addresses: currentAddresses
                                            };
                                            await supabase.from('contacts').update(updatePayload).eq('id', contactId);
                                            console.log(`[AutomationWorker - CEP] Endereço do contato ${contactId} atualizado automaticamente via CEP (colunas e addresses JSONB):`, updatePayload);
                                        }
                                    } catch (dbErr) {
                                        console.error('[AutomationWorker - CEP] Erro ao atualizar endereço do contato:', dbErr);
                                    }
                                }
                            }
                        }
                        else if (call.name === "Verificar_horario_loja_gastrofood") {
                            if (periodNotice.isActive) {
                                functionResult = {
                                    sucesso: true,
                                    aberta: false,
                                    em_recesso_programado: true,
                                    titulo_periodo: periodNotice.title,
                                    mensagem: periodNotice.message,
                                    proxima_abertura: periodNotice.formattedEndBr,
                                    orientacao: `PAUSA / RECADO PROGRAMADO ATIVO (${periodNotice.title}): A loja está fechada em pausa/recesso programado até ${periodNotice.formattedEndBr}. Mensagem oficial da empresa: "${periodNotice.message}". Informe esta data real de retorno (${periodNotice.formattedEndBr}), NUNCA cite horários habituais da semana e NÃO monte nem envie pedidos imediatos.`
                                };
                            } else {
                            try {
                                const storeStatus = await checkGastrofoodStoreOpen({
                                    storeId: companySettings?.gfood_store_id,
                                    companySettings,
                                    forceRefresh: true
                                });
                                logGastrofoodCall({
                                    direction: storeStatus.ok ? 'response' : 'error',
                                    action: 'Verificar Horário de Atendimento',
                                    method: 'POST',
                                    url: companySettings?.horario_json_url || `${GASTROFOOD_BASE_URL}/v6/usuario_2.0/UsuarioService/GetHorarioAtendimento`,
                                    payload: { GuidEstab: companySettings?.gfood_store_id || '' },
                                    status: storeStatus.ok ? 200 : 503,
                                    response: storeStatus
                                });
                                if (!storeStatus.ok) {
                                    functionResult = {
                                        sucesso: false,
                                        aberta: !isClosed,
                                        modo_contingencia_local: true,
                                        horario_cadastrado: vars?.horarioFuncionamento || ''
                                    };
                                } else if (storeStatus.open === false) {
                                    functionResult = {
                                        sucesso: true,
                                        aberta: false,
                                        mensagem: storeStatus.message || 'Fora do horário de atendimento!',
                                        proxima_abertura: storeStatus.nextOpening || '',
                                        orientacao: `A loja está FECHADA no GastroFood neste momento (${storeStatus.message || 'Fora do horário de atendimento!'}${storeStatus.nextOpening ? ` — ${storeStatus.nextOpening}` : ''}). Informe o cliente com simpatia e NÃO monte nem envie pedidos enquanto a loja estiver fechada.`
                                    };
                                } else {
                                    functionResult = {
                                        sucesso: true,
                                        aberta: true,
                                        mensagem: storeStatus.message || 'Loja aberta para pedidos!',
                                        proxima_abertura: storeStatus.nextOpening || ''
                                    };
                                }
                            } catch (errHor) {
                                console.error('[AutomationWorker - HorarioGastrofood] Erro ao verificar horário da loja:', errHor);
                                functionResult = { erro: `Erro ao verificar horário da loja no GastroFood: ${errHor.message}` };
                            }
                            }
                        }
                        else if (call.name === "Calcular_taxa_entrega_gastrofood") {
                            try {
                                const hydratedAddrContact = evaluateContactAddressStatus(contactInfo || {}).hydratedContact || contactInfo || {};
                                let verifiedCust = getVerifiedGastrofoodCustomer({ tenantId, conversationId });
                                const normPhoneForAddr = normalizeGastrofoodPhone(contactInfo?.phone || '');
                                if (!verifiedCust && normPhoneForAddr) {
                                    try {
                                        const lookupForAddr = await fetchGastrofoodCustomerWithAddresses({
                                            rawPhone: normPhoneForAddr,
                                            clienteUrl: companySettings.cliente_json_url || CLIENTE_DEFAULT_URL,
                                            storeId: companySettings?.gfood_store_id,
                                            companySettings,
                                            token: companySettings.cliente_json_token || companySettings.pedido_json_token || GASTROFOOD_DEFAULT_TOKEN
                                        });
                                        if (lookupForAddr.cadastrado && lookupForAddr.idUsuario) {
                                            const fetchedDoc = String(lookupForAddr.dados_cadastro?.CpfCnpj || '').replace(/\D/g, '');
                                            if (fetchedDoc) sessionOrderContext.validatedGastrofoodCpf = fetchedDoc;
                                            recordVerifiedGastrofoodCustomer({
                                                tenantId,
                                                conversationId,
                                                customer: {
                                                    IdUsuario: lookupForAddr.idUsuario,
                                                    Codigo: lookupForAddr.dados_cadastro?.Codigo ?? lookupForAddr.dados_cadastro?.codigo ?? '',
                                                    NomeRazao: lookupForAddr.dados_cadastro?.NomeRazao || contactInfo?.name || '',
                                                    Fantasia: lookupForAddr.dados_cadastro?.Fantasia || '',
                                                    Telefone: normPhoneForAddr,
                                                    CpfCnpj: fetchedDoc,
                                                    ListaEndereco: lookupForAddr.dados_cadastro?.ListaEndereco || []
                                                }
                                            });
                                            verifiedCust = getVerifiedGastrofoodCustomer({ tenantId, conversationId });
                                        }
                                    } catch (_) {}
                                }

                                const quote = await calculateGastrofoodDeliveryQuote({
                                    tenantId,
                                    conversationId,
                                    storeId: companySettings?.gfood_store_id,
                                    companySettings,
                                    savedAddresses: verifiedCust?.ListaEndereco || [],
                                    address: {
                                        IdEndereco: call.args.id_endereco || '',
                                        Cep: call.args.cep || hydratedAddrContact?.cep || '',
                                        Numero: call.args.numero || hydratedAddrContact?.address_number || '',
                                        Logradouro: call.args.logradouro || hydratedAddrContact?.address_street || '',
                                        Bairro: call.args.bairro || hydratedAddrContact?.address_neighborhood || '',
                                        Cidade: call.args.cidade || hydratedAddrContact?.address_city || '',
                                        Uf: call.args.uf || hydratedAddrContact?.address_state || 'SP',
                                        Complemento: call.args.complemento || hydratedAddrContact?.ap || '',
                                        Referencia: hydratedAddrContact?.reference || '',
                                        Bloco: hydratedAddrContact?.block || '',
                                        Ap: hydratedAddrContact?.ap || '',
                                        Latitude: hydratedAddrContact?.latitude || '',
                                        Longitude: hydratedAddrContact?.longitude || ''
                                    }
                                });
                                logGastrofoodCall({
                                    direction: quote.ok ? 'response' : 'error',
                                    action: 'Calcular Taxa e Raio de Entrega',
                                    method: 'POST',
                                    url: companySettings?.taxa_entrega_xdata_url || `${GASTROFOOD_BASE_URL}/v6/usuario_2.0/UsuarioService/GetTaxaEntrega`,
                                    status: quote.ok ? 200 : 422,
                                    response: quote
                                });
                                if (quote.ok && contactInfo && quote.enderecoNormalizado?.Cep && !contactInfo.cep) {
                                    contactInfo.cep = quote.enderecoNormalizado.Cep;
                                    if (quote.latitude && !contactInfo.latitude) contactInfo.latitude = quote.latitude;
                                    if (quote.longitude && !contactInfo.longitude) contactInfo.longitude = quote.longitude;
                                    if (contactId) {
                                        supabase.from('contacts').update({
                                            cep: quote.enderecoNormalizado.Cep,
                                            ...(quote.latitude ? { latitude: quote.latitude } : {}),
                                            ...(quote.longitude ? { longitude: quote.longitude } : {})
                                        }).eq('id', contactId).then(() => {}, () => {});
                                    }
                                }
                                if (!quote.ok) {
                                    functionResult = {
                                        sucesso: false,
                                        dentro_do_raio: false,
                                        erro: quote.motivoBloqueio || 'Não foi possível calcular a taxa de entrega para o endereço informado.'
                                    };
                                } else if (!quote.dentroDoRaio) {
                                    functionResult = {
                                        sucesso: true,
                                        dentro_do_raio: false,
                                        distancia_km: quote.distanciaKm,
                                        distancia_formatada: quote.distanciaFormatted,
                                        motivo_fora_do_raio: quote.motivoBloqueio || 'Endereço fora da área de entrega do restaurante.',
                                        orientacao: 'Este endereço está FORA do raio de atendimento configurado no GastroFood. NÃO aceite entrega para este endereço; informe gentilmente o cliente e ofereça a opção de Retirada na loja (sem taxa).'
                                    };
                                } else {
                                    functionResult = {
                                        sucesso: true,
                                        dentro_do_raio: true,
                                        taxa_entrega: quote.taxaEntrega,
                                        taxa_formatada: `R$ ${Number(quote.taxaEntrega || 0).toFixed(2).replace('.', ',')}`,
                                        distancia_km: quote.distanciaKm,
                                        distancia_formatada: quote.distanciaFormatted,
                                        tempo_viagem: quote.tempoViagem,
                                        tempo_preparo_e_entrega: quote.tempoPreparoEEntrega,
                                        valor_minimo_pedido: quote.valorMinimoPedido,
                                        latitude: quote.latitude,
                                        longitude: quote.longitude,
                                        id_endereco: quote.idEndereco,
                                        endereco: quote.enderecoNormalizado
                                    };
                                }
                            } catch (errTaxa) {
                                console.error('[AutomationWorker - TaxaEntrega] Erro ao calcular taxa de entrega Gastrofood:', errTaxa);
                                functionResult = { erro: `Erro ao calcular taxa de entrega: ${errTaxa.message}` };
                            }
                        }
                        else if (call.name === "Validar_cliente_cadastrado") {
                            const normalizedPhone = normalizeGastrofoodPhone(call.args.telefone || contactInfo?.phone || '');
                            if (!normalizedPhone) {
                                functionResult = { erro: "O número de telefone é obrigatório para verificar o cadastro." };
                            } else {
                                try {
                                    const clienteUrl = companySettings.cliente_json_url || CLIENTE_DEFAULT_URL;
                                    const clienteToken = companySettings.cliente_json_token || GASTROFOOD_DEFAULT_TOKEN;

                                    console.log(`[AutomationWorker - Cliente] Validando telefone normalizado ${normalizedPhone} via Gastrofood API...`);
                                    logGastrofoodCall({
                                        direction: 'request',
                                        action: 'Validar Cliente',
                                        method: 'POST',
                                        url: clienteUrl,
                                        payload: { ATelefone: normalizedPhone }
                                    });

                                    const lookup = await fetchGastrofoodCustomerWithAddresses({
                                        rawPhone: normalizedPhone,
                                        clienteUrl,
                                        storeId: companySettings?.gfood_store_id,
                                        companySettings,
                                        token: clienteToken
                                    });

                                    if (lookup.cadastrado && lookup.dados_cadastro) {
                                        const data = lookup.dados_cadastro;
                                        const fetchedDoc = String(data?.CpfCnpj || data?.cpfCnpj || data?.cpf || '').replace(/\D/g, '');
                                        if (fetchedDoc) {
                                            sessionOrderContext.validatedGastrofoodCpf = fetchedDoc;
                                        }
                                        recordVerifiedGastrofoodCustomer({
                                            tenantId,
                                            conversationId,
                                            customer: {
                                                IdUsuario: lookup.idUsuario,
                                                Codigo: data.Codigo ?? data.codigo ?? '',
                                                NomeRazao: data.NomeRazao || data.nome || contactInfo?.name || '',
                                                Fantasia: data.Fantasia || '',
                                                Telefone: normalizedPhone,
                                                CpfCnpj: fetchedDoc,
                                                ListaEndereco: data.ListaEndereco || []
                                            }
                                        });
                                        logGastrofoodCall({
                                            direction: 'response',
                                            action: 'Validar Cliente',
                                            method: 'POST',
                                            url: clienteUrl,
                                            status: lookup.status || 200,
                                            response: { IdUsuario: lookup.idUsuario, NomeRazao: data.NomeRazao, EnderecosCount: (data.ListaEndereco || []).length }
                                        });
                                        functionResult = {
                                            cadastrado: true,
                                            id_usuario: lookup.idUsuario,
                                            telefone_normalizado: normalizedPhone,
                                            enderecos_cadastrados: data.ListaEndereco || [],
                                            dados_cadastro: data
                                        };
                                    } else if (lookup.status === 404) {
                                        console.log(`[AutomationWorker - Cliente] Cliente ${normalizedPhone} não cadastrado (Status: 404).`);
                                        logGastrofoodCall({
                                            direction: 'response',
                                            action: 'Validar Cliente',
                                            method: 'POST',
                                            url: clienteUrl,
                                            status: 404,
                                            response: { cadastrado: false, mensagem: "Cliente não cadastrado" }
                                        });
                                        functionResult = { cadastrado: false, telefone_normalizado: normalizedPhone };
                                    } else {
                                        console.error(`[AutomationWorker - Cliente] Falha HTTP ao validar cliente ${normalizedPhone} (Status: ${lookup.status}). Detalhes: ${lookup.erroHttp}`);
                                        logGastrofoodCall({
                                            direction: 'error',
                                            action: 'Validar Cliente',
                                            method: 'POST',
                                            url: clienteUrl,
                                            status: lookup.status,
                                            error: lookup.erroHttp
                                        });
                                        functionResult = { erro: `Serviço de validação de cliente indisponível (Status: ${lookup.status})` };
                                    }
                                } catch (errCli) {
                                    console.error("[AutomationWorker - Cliente] Erro ao validar telefone:", errCli);
                                    logGastrofoodCall({
                                        direction: 'error',
                                        action: 'Validar Cliente',
                                        method: 'POST',
                                        url: companySettings.cliente_json_url || CLIENTE_DEFAULT_URL,
                                        error: errCli.message
                                    });
                                    functionResult = { erro: `Erro ao conectar-se ao serviço de validação: ${errCli.message}` };
                                }
                            }
                        }
                        else if (call.name === "Enviar_pedido_gastrofood") {
                            const payloadPedido = call.args.payload_pedido;
                            if (!payloadPedido) {
                                functionResult = { erro: "O payload do pedido é obrigatório." };
                            } else {
                                let parsedInitial = payloadPedido;
                                if (typeof parsedInitial === 'string') {
                                    try {
                                        parsedInitial = JSON.parse(parsedInitial);
                                    } catch (e) {}
                                }
                                const lockStoreId =
                                    companySettings?.gfood_store_id ||
                                    parsedInitial?.jsOrder?.fkStore ||
                                    parsedInitial?.fkStore ||
                                    '';
                                const lockPhone =
                                    contactInfo?.phone ||
                                    parsedInitial?.jsOrder?.custumer?.Telefone ||
                                    parsedInitial?.jsOrder?.customer?.Telefone ||
                                    '';

                                functionResult = await withGastrofoodOrderLock({
                                    tenantId,
                                    conversationId,
                                    storeId: lockStoreId,
                                    phone: lockPhone
                                }, async () => {
                                    const pedidoOrigem = botSettings?.pedido_origem || 'company';
                                    const pedidoUrl = (pedidoOrigem === 'api' && botSettings?.pedido_json_url)
                                        ? botSettings.pedido_json_url
                                        : (companySettings.pedido_json_url || PEDIDO_DEFAULT_URL);
                                    const pedidoToken = (pedidoOrigem === 'api' && botSettings?.pedido_json_token)
                                        ? botSettings.pedido_json_token
                                        : (companySettings.pedido_json_token || GASTROFOOD_DEFAULT_TOKEN);

                                    let finalPayload = parsedInitial;
                                    let firewallOutcome = null;
                                    let effectiveStoreId = lockStoreId;
                                    let effectivePhone = normalizeGastrofoodPhone(lockPhone);
                                    let effectiveCustomerId = '';
                                    let computedOrderTotal = 0;

                                    const attemptPostTimeoutOrderRecovery = async (triggerReason = 'timeout') => {
                                        if (!effectiveStoreId || !effectiveCustomerId) {
                                            return null;
                                        }
                                        console.warn(`[AutomationWorker - Pedido] Verificando BnPedido pós-timeout (${triggerReason}) antes de declarar falha para evitar duplicidade...`);
                                        const recovery = await checkRecentGastrofoodOrderAfterTimeout({
                                            storeId: effectiveStoreId,
                                            customerId: effectiveCustomerId,
                                            subTotal: finalPayload?.jsOrder?.subTotal,
                                            windowSeconds: 120,
                                            token: pedidoToken,
                                            companySettings
                                        });
                                        logGastrofoodCall({
                                            direction: recovery.recovered ? 'response' : 'error',
                                            action: 'Recuperar Pedido Pós-Timeout (BnPedido)',
                                            method: 'GET',
                                            url: `${GASTROFOOD_BASE_URL}/v6/server/nuvem/BnPedido`,
                                            payload: { storeId: effectiveStoreId, customerId: effectiveCustomerId, subTotal: finalPayload?.jsOrder?.subTotal, triggerReason },
                                            status: recovery.recovered ? 200 : 404,
                                            response: recovery
                                        });
                                        if (!recovery.recovered) {
                                            return null;
                                        }

                                        const recoveredResData = recovery.syntheticFinalizeResponse;
                                        const recoveredOrderStatus = Number(recovery.order?.Status ?? (/pix\s*online/i.test(String(finalPayload?.jsOrder?.pagto || '')) ? 1 : 2));
                                        const recoveredOrderPayload = finalPayload?.jsOrder
                                            ? { jsOrder: JSON.parse(JSON.stringify(finalPayload.jsOrder)) }
                                            : (firewallOutcome?.payload || finalPayload || null);
                                        recordSubmittedGastrofoodOrder({
                                            tenantId,
                                            conversationId,
                                            storeId: effectiveStoreId,
                                            phone: effectivePhone,
                                            fingerprint: firewallOutcome?.fingerprint,
                                            pagto: finalPayload?.jsOrder?.pagto || '',
                                            status: recoveredOrderStatus,
                                            total: computedOrderTotal,
                                            response: recoveredResData,
                                            orderPayload: recoveredOrderPayload
                                        });
                                        if (recoveredOrderStatus === 1 && /pix/i.test(String(finalPayload?.jsOrder?.pagto || ''))) {
                                            recordPendingGastrofoodPixOrder({
                                                tenantId,
                                                conversationId,
                                                storeId: effectiveStoreId,
                                                phone: effectivePhone,
                                                pagto: finalPayload?.jsOrder?.pagto || 'Pix Online',
                                                cdPedido: recovery.cdPedido || '',
                                                pedidoId: recovery.pedidoId || '',
                                                fingerprint: firewallOutcome?.fingerprint || '',
                                                status: 1,
                                                total: computedOrderTotal || undefined,
                                                response: recoveredResData,
                                                orderPayload: recoveredOrderPayload
                                            });
                                        }
                                        onIrreversibleSideEffect?.();

                                        if (finalPayload?.jsOrder?.cpf) {
                                            sessionOrderContext.lastOrderCpf = finalPayload.jsOrder.cpf;
                                        }
                                        const custName = finalPayload?.jsOrder?.custumer?.NomeRazao || finalPayload?.jsOrder?.customer?.NomeRazao;
                                        if (custName) {
                                            sessionOrderContext.lastOrderCustomerName = custName;
                                        }
                                        sessionOrderContext.lastCreatedOrderId = recovery.pedidoId || null;
                                        sessionOrderContext.lastCreatedOrderNumber = recovery.cdPedido || null;
                                        sessionOrderContext.lastCreatedOrderPagto = finalPayload?.jsOrder?.pagto || null;
                                        sessionOrderContext.lastSubmittedOrderPayload = recoveredOrderPayload;
                                        if (conversationId) {
                                            this.recentOrderByConversation?.set(conversationId, {
                                                lastCreatedOrderId: sessionOrderContext.lastCreatedOrderId,
                                                lastCreatedOrderNumber: sessionOrderContext.lastCreatedOrderNumber,
                                                lastCreatedOrderPagto: sessionOrderContext.lastCreatedOrderPagto,
                                                lastCreatedOrderTotal: computedOrderTotal,
                                                lastSubmittedOrderPayload: recoveredOrderPayload,
                                                timestamp: Date.now()
                                            });
                                            this.recentBlockedUnavailableByConversation?.delete(conversationId);
                                            closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                                            await clearOrderConfirmationCandidateAsyncSafe({
                                                tenantId,
                                                conversationId,
                                                reason: 'order_recovered_gastrofood'
                                            });
                                        }

                                        const avisoImpressaoDisparado = this.triggerAvisoImpressaoPedidoIA({
                                            tenantId,
                                            conversationId,
                                            contactInfo,
                                            companySettings,
                                            resData: { total: computedOrderTotal, ...recoveredResData },
                                            finalPayload
                                        });

                                        return {
                                            sucesso: true,
                                            recuperado_apos_timeout: true,
                                            cd_pedido: recovery.cdPedido,
                                            id_pedido: recovery.pedidoId,
                                            taxa_entrega_aplicada: finalPayload?.jsOrder?.txDelivery ?? 0,
                                            distancia_aplicada: finalPayload?.jsOrder?.address?.Distancia || '',
                                            subtotal_itens: finalPayload?.jsOrder?.subTotal ?? 0,
                                            total_final: computedOrderTotal,
                                            aviso_impressao_disparado: avisoImpressaoDisparado,
                                            dados_resposta: recoveredResData,
                                            orientacao: `Pedido #${recovery.cdPedido || recovery.pedidoId} foi gravado com sucesso no GastroFood e recuperado via BnPedido após latência na resposta HTTP. NÃO chame Enviar_pedido_gastrofood novamente!`
                                        };
                                    };

                                    try {
                                        const headers = { 'Content-Type': 'application/json' };
                                        if (pedidoToken) {
                                            headers['Authorization'] = pedidoToken.startsWith('Bearer ') ? pedidoToken : `Bearer ${pedidoToken}`;
                                        }

                                        const orderCache = await getOrUpdateCardapioCache(tenantId, companySettings, botSettings, { db: dbClient });
                                        if (!(orderCache.adicionais instanceof Map) || orderCache.adicionais.size === 0) {
                                            orderCache.adicionais = await loadTenantPassosMap(tenantId, { db: dbClient });
                                        }

                                        // Garante passos carregados (JIT se faltarem) para os itens sendo pedidos
                                        const rawOrderItems = finalPayload?.jsOrder?.items || finalPayload?.items || [];
                                        for (const rawIt of rawOrderItems) {
                                            const itNameNorm = normalizeSearchText(rawIt?.name || '');
                                            const matchedProd = (orderCache.produtos || []).find(p =>
                                                p.id === rawIt?.id || p.id === rawIt?.code || (p.codigo && p.codigo === String(rawIt?.code || '')) ||
                                                (itNameNorm && normalizeSearchText(p.name) === itNameNorm)
                                            );
                                            if (matchedProd && !orderCache.adicionais.has(matchedProd.id) && companySettings?.cardapio_json_url) {
                                                await fetchAndPersistProductStepsJIT(tenantId, companySettings, matchedProd, orderCache);
                                            }
                                        }

                                        // PREÇO PROMOCIONAL EM TEMPO REAL NO LANÇAMENTO: atualiza AO VIVO as promoções (BnProduto.PrecoPromocao,
                                        // bypass de cache) e reaplica no catálogo do pedido para que o FinalizeOrder use exatamente o preço vigente
                                        // (ex.: Plus Mega 39,00 -> 2x = 78,00; promoção encerrada volta ao preço base).
                                        try {
                                            await refreshGastrofoodPromotionsLive(tenantId, companySettings);
                                            const orderPromoRecord = gastrofoodCache.getPromotions(tenantId);
                                            if (orderPromoRecord) {
                                                applyGastrofoodPromotionOverlayToCache(orderCache, {
                                                    promoMap: orderPromoRecord.map,
                                                    version: orderPromoRecord.version,
                                                    source: 'order_live_refresh'
                                                });
                                            }
                                        } catch (errOrderPromo) {
                                            console.warn('[AutomationWorker - Pedido] Atualização ao vivo de promoções ignorada:', errOrderPromo?.message);
                                        }

                                        const fullCatalog = {
                                            grupos: orderCache.grupos || [],
                                            produtos: orderCache.produtos || [],
                                            passosByProduto: orderCache.adicionais
                                        };

                                        // Auto-aplica preferência conhecida de talheres/descartáveis (ex: "Não.") caso o cliente recorrente não tenha pedido diferente hoje
                                        const profileDefaulted = applyCustomerProfileDefaultsToOrderPayload({
                                            payload: finalPayload,
                                            customerProfile: contactInfo?.customer_profile,
                                            catalog: fullCatalog,
                                            recentClientText: textMessage
                                        });
                                        finalPayload = profileDefaulted.payload;

                                        const rawOrderPagto = String(finalPayload?.jsOrder?.pagto || finalPayload?.jsOrder?.paymentMethod || finalPayload?.pagto || '').trim();
                                        const normOrderPagto = normalizeSearchText(rawOrderPagto);
                                        const isOnlinePixCandidate =
                                            enabledEndpoints.includes('pix') &&
                                            /\bpix\b/.test(normOrderPagto) &&
                                            !/\b(entrega|maquininha|motoboy|presencial)\b/.test(normOrderPagto);

                                        const {
                                            payload: validatedPayload,
                                            missingMandatoryWarnings,
                                            exceededMaxWarnings,
                                            availabilityTargets
                                        } = normalizeGastrofoodPayloadWithValidation(
                                            finalPayload,
                                            companySettings?.gfood_store_id,
                                            fullCatalog,
                                            { isPixOnline: isOnlinePixCandidate }
                                        );
                                        finalPayload = validatedPayload;

                                        if (missingMandatoryWarnings.length > 0) {
                                            console.warn(`[AutomationWorker - Pedido] Bloqueio preventivo: passos obrigatórios pendentes:`, JSON.stringify(missingMandatoryWarnings));
                                            return {
                                                sucesso: false,
                                                bloqueado_passo_obrigatorio: true,
                                                passos_obrigatorios_faltantes: missingMandatoryWarnings,
                                                orientacao: "ANTES de finalizar e enviar este pedido para a cozinha, pergunte educadamente ao cliente qual opção ele deseja nos passos obrigatórios faltantes acima (ex: descartáveis, sabor do refrigerante, ponto da carne). Assim que ele responder, confirme e chame Enviar_pedido_gastrofood novamente incluindo as escolhas em itemsCuston."
                                            };
                                        }

                                        if (Array.isArray(exceededMaxWarnings) && exceededMaxWarnings.length > 0) {
                                            console.warn(`[AutomationWorker - Pedido] Bloqueio preventivo: limite máximo de opções excedido:`, JSON.stringify(exceededMaxWarnings));
                                            return {
                                                sucesso: false,
                                                bloqueado_limite_opcoes_excedido: true,
                                                passos_acima_do_limite: exceededMaxWarnings,
                                                orientacao: "Alguns passos excederam a quantidade máxima permitida pelo cardápio (qtd_maxima). Oriente gentilmente o cliente a ajustar a quantidade selecionada nesse passo antes de finalizar."
                                            };
                                        }

                                        // CRÍTICO (Spec #4): JAMAIS chamar injectStoreId no payload de FinalizeOrder!
                                        // FinalizeOrder aceita ESTRITAMENTE {"jsOrder": { ... }} na raiz (com fkStore dentro de jsOrder).

                                        if (operatorProhibitedItemsForTurn.length > 0) {
                                            const blockedByOperator = [];
                                            const seenBlockedOp = new Set();
                                            const registerOpBlock = (label) => {
                                                const cleanLabel = String(label || '').trim();
                                                const k = normalizeSearchText(cleanLabel);
                                                if (cleanLabel && k && !seenBlockedOp.has(k)) {
                                                    seenBlockedOp.add(k);
                                                    blockedByOperator.push(cleanLabel);
                                                }
                                            };
                                            for (const ordIt of (finalPayload?.jsOrder?.items || [])) {
                                                if (isItemProhibitedByOperator(ordIt?.name, operatorProhibitedItemsForTurn)) {
                                                    registerOpBlock(ordIt?.name);
                                                }
                                                for (const custIt of (ordIt?.itemsCuston || [])) {
                                                    if (isItemProhibitedByOperator(custIt?.name, operatorProhibitedItemsForTurn)) {
                                                        registerOpBlock(`${custIt?.name}${ordIt?.name ? ` (${ordIt.name})` : ''}`);
                                                    }
                                                }
                                            }
                                            if (blockedByOperator.length > 0) {
                                                sessionOrderContext.lastBlockedUnavailableItems = [...blockedByOperator];
                                                if (conversationId) {
                                                    if (!this.recentBlockedUnavailableByConversation) {
                                                        this.recentBlockedUnavailableByConversation = new BoundedMap(500);
                                                    }
                                                    this.recentBlockedUnavailableByConversation.set(conversationId, {
                                                        unavailableItems: [...blockedByOperator],
                                                        blockedAtMs: Date.now()
                                                    });
                                                }
                                                return {
                                                    sucesso: false,
                                                    bloqueado_item_indisponivel: true,
                                                    bloqueado_pelo_operador: true,
                                                    itens_indisponiveis: blockedByOperator,
                                                    orientacao: `BLOQUEIO SOBERANO DO OPERADOR DA LOJA: O(s) item(ns)/acompanhamento(s) [${blockedByOperator.join(', ')}] foi(foram) informado(s) como ESGOTADO(S)/INDISPONÍVEL(IS) hoje pelo operador nesta conversa! É proibido finalizar o pedido com esse(s) item(ns). Peça gentilmente ao cliente para escolher outra opção disponível antes de reenviar.`
                                                };
                                            }
                                        }

                                        // FIREWALL SOBERANO PRÉ-LANÇAMENTO (Specs #1 Loja Aberta, #2 GetTaxaEntrega, #3 Disponibilidade em Tempo Real, #4 Contrato Limpo, #5 Estado EM_PROCESSAMENTO / PIX Guard)
                                        firewallOutcome = await enforceGastrofoodPreOrderFirewall({
                                            tenantId,
                                            conversationId,
                                            finalPayload,
                                            companySettings,
                                            contactInfo,
                                            catalog: fullCatalog,
                                            availabilityTargets
                                        });

                                        if (firewallOutcome.action === 'deduplicated') {
                                            console.warn(`[AutomationWorker - Pedido] 🛡️ Pedido duplicado interceptado pelo Firewall de Idempotência para conversa ${conversationId}!`);
                                            onIrreversibleSideEffect?.();
                                            await clearOrderConfirmationCandidateAsyncSafe({
                                                tenantId,
                                                conversationId,
                                                reason: 'order_deduplicated_gastrofood'
                                            });
                                            return firewallOutcome.toolResult;
                                        }

                                        if (firewallOutcome.action === 'block') {
                                            if (firewallOutcome.reason === 'pix_awaiting_payment') {
                                                onIrreversibleSideEffect?.();
                                            }
                                            if (
                                                firewallOutcome.toolResult?.bloqueado_item_indisponivel === true &&
                                                Array.isArray(firewallOutcome.toolResult?.itens_indisponiveis)
                                            ) {
                                                sessionOrderContext.lastBlockedUnavailableItems = [...firewallOutcome.toolResult.itens_indisponiveis];
                                                if (conversationId) {
                                                    if (!this.recentBlockedUnavailableByConversation) {
                                                        this.recentBlockedUnavailableByConversation = new BoundedMap(500);
                                                    }
                                                    this.recentBlockedUnavailableByConversation.set(conversationId, {
                                                        unavailableItems: [...firewallOutcome.toolResult.itens_indisponiveis],
                                                        blockedAtMs: Date.now()
                                                    });
                                                }
                                            }
                                            console.warn(`[AutomationWorker - Pedido] 🛡️ Envio bloqueado pelo Firewall Pré-Lançamento (${firewallOutcome.reason}):`, JSON.stringify(firewallOutcome.toolResult));
                                            return firewallOutcome.toolResult;
                                        }

                                        // Sanitização final idempotente Spec #4 (garante apenas { jsOrder }, origin: 13, custumer Ddi "55", sem customer/troco/total e limites estritos VARCHAR(20))
                                        finalPayload = sanitizeOfficialGastrofoodFinalizePayload(firewallOutcome.payload, {
                                            defaultStoreId: companySettings?.gfood_store_id,
                                            catalog: fullCatalog,
                                            isPixOnline: isOnlinePixCandidate
                                        });
                                        effectiveStoreId = finalPayload?.jsOrder?.fkStore || companySettings?.gfood_store_id || lockStoreId;
                                        effectivePhone = finalPayload?.jsOrder?.custumer?.Telefone || normalizeGastrofoodPhone(lockPhone);
                                        effectiveCustomerId = finalPayload?.jsOrder?.fkCustomer || finalPayload?.jsOrder?.custumer?.IdUsuario || '';
                                        computedOrderTotal = Number(
                                            (firewallOutcome.computedTotal ??
                                                (Number(finalPayload?.jsOrder?.subTotal || 0) +
                                                 Number(finalPayload?.jsOrder?.txDelivery || 0) -
                                                 Number(finalPayload?.jsOrder?.discount || 0))
                                            ).toFixed(2)
                                        );

                                        const notifyTeamOnUnrecoverableOrderAnomaly = async ({ title, difficulty, technicalReason }) => {
                                            sessionOrderContext.orderAlertHandledWithoutPause = true;
                                            const alertMsg = buildOrderFailurePrinterMessage({
                                                finalPayload,
                                                contactInfo,
                                                errorReason: technicalReason
                                            });
                                            const printerRes = await dispatchAvisoImpressao({
                                                companySettings,
                                                message: alertMsg,
                                                action: 'Aviso Impressao Alerta Pedido IA',
                                                tenantId,
                                                logFn: logGastrofoodCall
                                            });
                                            await recordAiCrmInternalNote({
                                                supabase: dbClient,
                                                tenantId,
                                                contactId: contactId || contactInfo?.id,
                                                conversationId,
                                                category: 'order_finalize_failure',
                                                title,
                                                difficulty,
                                                technicalReason,
                                                escalationReason: 'Equipe do caixa alertada na impressora térmica e via Anotação CRM para conferência/lançamento manual sem pausar a IA na conversa.',
                                                actionTaken: 'Mantido atendimento da IA ativo (sem pausar conversa) e emitido alerta operacional interno.',
                                                printerAlertDispatched: Boolean(printerRes?.dispatched),
                                                printerAlertStatus: printerRes?.dispatched ? 'dispatched' : 'unavailable',
                                                clientLastMessage: textMessage,
                                                orderPayload: finalPayload
                                            });
                                            return Boolean(printerRes?.dispatched);
                                        };

                                        console.log(`[AutomationWorker - Pedido] Enviando pedido validado (origin=13, timeout=45s, zero auto-retry) para Gastrofood...`);
                                        logGastrofoodCall({
                                            direction: 'request',
                                            action: 'Enviar Pedido',
                                            method: 'POST',
                                            url: pedidoUrl,
                                            payload: finalPayload
                                        });

                                        // Spec #5: Timeout >= 40s (45000ms) e ZERO retry automático HTTP cego!
                                        let response = await fetch(pedidoUrl, {
                                            method: 'POST',
                                            headers,
                                            body: JSON.stringify(finalPayload),
                                            signal: AbortSignal.timeout(45000)
                                        });

                                        if (response.ok) {
                                            let resData = await response.json();
                                            logGastrofoodCall({
                                                direction: 'response',
                                                action: 'Enviar Pedido',
                                                method: 'POST',
                                                url: pedidoUrl,
                                                status: response.status,
                                                response: resData
                                            });

                                            let sucessoLogico =
                                                (response.status === 200 || response.status === 201) &&
                                                Boolean(resData && resData.result !== false && resData.value !== false);

                                            // Auto-recuperação cirúrgica única: se o Postgres/FireDAC rejeitou por VARCHAR (`value too long`, transação revertida sem gravar pedido),
                                            // compacta estritamente todos os campos curtos e reenvia 1 única vez dentro do mesmo lock!
                                            if (!sucessoLogico && /value too long|character varying/i.test(String(resData?.ARetorno || ''))) {
                                                console.warn(`[AutomationWorker - Pedido] Detectada rejeição FireDAC VARCHAR (${resData?.ARetorno}). Aplicando compactGastrofoodPayloadForVarcharRetry e executando 1 retentativa segura...`);
                                                finalPayload = compactGastrofoodPayloadForVarcharRetry(finalPayload, {
                                                    defaultStoreId: effectiveStoreId,
                                                    catalog: fullCatalog,
                                                    isPixOnline: isOnlinePixCandidate
                                                });
                                                logGastrofoodCall({
                                                    direction: 'request',
                                                    action: 'Enviar Pedido (Auto-Retry VARCHAR)',
                                                    method: 'POST',
                                                    url: pedidoUrl,
                                                    payload: finalPayload
                                                });
                                                const retryRes = await fetch(pedidoUrl, {
                                                    method: 'POST',
                                                    headers,
                                                    body: JSON.stringify(finalPayload),
                                                    signal: AbortSignal.timeout(45000)
                                                });
                                                if (retryRes.ok) {
                                                    response = retryRes;
                                                    resData = await retryRes.json();
                                                    logGastrofoodCall({
                                                        direction: 'response',
                                                        action: 'Enviar Pedido (Auto-Retry VARCHAR)',
                                                        method: 'POST',
                                                        url: pedidoUrl,
                                                        status: retryRes.status,
                                                        response: resData
                                                    });
                                                    sucessoLogico =
                                                        (retryRes.status === 200 || retryRes.status === 201) &&
                                                        Boolean(resData && resData.result !== false && resData.value !== false);
                                                }
                                            }

                                            if (sucessoLogico) {
                                                // Se FinalizeOrder retornou UUID dentro de ACdPedido (ex: "{CBDBC361-...}"), resolve imediatamente o inteiro CdPedido (ex: 14453)
                                                const resolvedOrderIds = await resolveGastrofoodOrderNumberFromUuid({
                                                    resData,
                                                    token: pedidoToken,
                                                    companySettings
                                                });
                                                resData = resolvedOrderIds.enrichedResData;

                                                const persistedOrderPayload = finalPayload?.jsOrder
                                                    ? { jsOrder: JSON.parse(JSON.stringify(finalPayload.jsOrder)) }
                                                    : (firewallOutcome?.payload || finalPayload || null);
                                                const isPendingUnpaidPixOrder =
                                                    /pix\s*online/i.test(String(finalPayload?.jsOrder?.pagto || '')) ||
                                                    Boolean(isOnlinePixCandidate && /pix/i.test(String(finalPayload?.jsOrder?.pagto || '')));
                                                const initialErpOrderStatus = isPendingUnpaidPixOrder ? 1 : 2;

                                                recordSubmittedGastrofoodOrder({
                                                    tenantId,
                                                    conversationId,
                                                    storeId: effectiveStoreId,
                                                    phone: effectivePhone,
                                                    fingerprint: firewallOutcome.fingerprint,
                                                    pagto: finalPayload?.jsOrder?.pagto || '',
                                                    status: initialErpOrderStatus,
                                                    total: computedOrderTotal,
                                                    response: resData,
                                                    orderPayload: persistedOrderPayload
                                                });
                                                onIrreversibleSideEffect?.();

                                                if (finalPayload?.jsOrder?.cpf) {
                                                    sessionOrderContext.lastOrderCpf = finalPayload.jsOrder.cpf;
                                                }
                                                const resolvedCustName = finalPayload?.jsOrder?.custumer?.NomeRazao || finalPayload?.jsOrder?.customer?.NomeRazao;
                                                if (resolvedCustName) {
                                                    sessionOrderContext.lastOrderCustomerName = resolvedCustName;
                                                }
                                                const createdMeta = extractGastrofoodOrderMeta(resData, finalPayload, contactInfo);
                                                sessionOrderContext.lastCreatedOrderId = createdMeta.orderId || resolvedOrderIds.pedidoId || null;
                                                sessionOrderContext.lastCreatedOrderNumber = createdMeta.orderNumber || resolvedOrderIds.cdPedido || null;
                                                sessionOrderContext.lastCreatedOrderPagto = finalPayload?.jsOrder?.pagto || null;
                                                sessionOrderContext.lastCreatedOrderTotal = computedOrderTotal;
                                                sessionOrderContext.lastSubmittedOrderPayload = persistedOrderPayload;

                                                if (isPendingUnpaidPixOrder) {
                                                    recordPendingGastrofoodPixOrder({
                                                        tenantId,
                                                        conversationId,
                                                        storeId: effectiveStoreId,
                                                        phone: effectivePhone,
                                                        pagto: finalPayload?.jsOrder?.pagto || 'Pix Online',
                                                        cdPedido: sessionOrderContext.lastCreatedOrderNumber || '',
                                                        pedidoId: sessionOrderContext.lastCreatedOrderId || '',
                                                        fingerprint: firewallOutcome.fingerprint || '',
                                                        status: 1,
                                                        total: computedOrderTotal,
                                                        response: resData,
                                                        orderPayload: persistedOrderPayload
                                                    });
                                                }

                                                if (conversationId) {
                                                    this.recentOrderByConversation?.set(conversationId, {
                                                        lastCreatedOrderId: sessionOrderContext.lastCreatedOrderId,
                                                        lastCreatedOrderNumber: sessionOrderContext.lastCreatedOrderNumber,
                                                        lastCreatedOrderPagto: sessionOrderContext.lastCreatedOrderPagto,
                                                        lastCreatedOrderTotal: computedOrderTotal,
                                                        lastSubmittedOrderPayload: persistedOrderPayload,
                                                        timestamp: Date.now()
                                                    });
                                                    this.recentBlockedUnavailableByConversation?.delete(conversationId);
                                                    closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                                                    await clearOrderConfirmationCandidateAsyncSafe({
                                                        tenantId,
                                                        conversationId,
                                                        reason: 'order_submitted_gastrofood'
                                                    });
                                                }

                                                // Atualiza imediatamente o perfil de compra 360º do cliente na Ficha do Contato
                                                recordOrderInCustomerProfile({
                                                    supabase: dbClient,
                                                    contactInfo,
                                                    finalPayload,
                                                    resData,
                                                    computedTotal: computedOrderTotal,
                                                    companySettings,
                                                    token: pedidoToken,
                                                    isPendingUnpaidPix: isPendingUnpaidPixOrder,
                                                    orderStatus: initialErpOrderStatus
                                                }).catch((errRec) => {
                                                    console.warn('[AutomationWorker - Perfil] Aviso ao gravar pedido no customer_profile:', errRec?.message || errRec);
                                                });

                                                const avisoImpressaoDisparado = this.triggerAvisoImpressaoPedidoIA({
                                                    tenantId,
                                                    conversationId,
                                                    contactInfo,
                                                    companySettings,
                                                    resData: {
                                                        total: computedOrderTotal,
                                                        ...(resData && typeof resData === 'object' ? resData : {})
                                                    },
                                                    finalPayload
                                                });
                                                return {
                                                    sucesso: true,
                                                    status: response.status,
                                                    ...(sessionOrderContext.lastCreatedOrderNumber ? { numero_pedido: sessionOrderContext.lastCreatedOrderNumber } : {}),
                                                    ...(sessionOrderContext.lastCreatedOrderId ? { id_pedido: sessionOrderContext.lastCreatedOrderId } : {}),
                                                    taxa_entrega_aplicada: finalPayload?.jsOrder?.txDelivery ?? 0,
                                                    distancia_aplicada: finalPayload?.jsOrder?.address?.Distancia || '',
                                                    subtotal_itens: finalPayload?.jsOrder?.subTotal ?? 0,
                                                    total_final: computedOrderTotal,
                                                    aviso_impressao_disparado: avisoImpressaoDisparado,
                                                    dados_resposta: resData
                                                };
                                            } else {
                                                clearGastrofoodCartProcessing({
                                                    tenantId,
                                                    conversationId,
                                                    storeId: effectiveStoreId,
                                                    phone: effectivePhone,
                                                    fingerprint: firewallOutcome?.fingerprint
                                                });

                                                const aRetorno = resData?.ARetorno || '';
                                                const printerNotified = await notifyTeamOnUnrecoverableOrderAnomaly({
                                                    title: 'Recusa do ERP GastroFood ao finalizar pedido automático',
                                                    difficulty: 'O cliente confirmou o pedido, porém o endpoint FinalizeOrder do GastroFood retornou result=false.',
                                                    technicalReason: aRetorno || JSON.stringify(resData).slice(0, 300)
                                                });

                                                const isPixOrderAttempt = /pix/i.test(String(finalPayload?.jsOrder?.pagto || ''));
                                                const mensagemErro =
                                                    `O ERP GastroFood retornou instabilidade ao gravar o pedido (${aRetorno || 'result=false'}), MAS o nosso time do caixa JÁ FOI NOTIFICADO AUTOMATICAMENTE na impressora térmica e na Anotação CRM interna com todos os itens e valores! ` +
                                                    `REGRA OBRIGATÓRIA: NÃO tente reenviar o pedido neste turno, NÃO chame "Escalar_humano" e NÃO diga "vou chamar um atendente" (para não pausar a conversa). ` +
                                                    (isPixOrderAttempt
                                                        ? `Confirme ao cliente com simpatia que o pedido já foi registrado e encaminhado ao nosso caixa com prioridade e que o código/chave PIX será enviado por aqui em instantes, permanecendo à disposição.`
                                                        : `Confirme ao cliente com simpatia que o pedido já foi registrado e encaminhado prioritariamente à nossa cozinha/caixa, permanecendo à disposição caso precise de algo mais.`);

                                                console.error(`[AutomationWorker - Pedido] Gastrofood recusou o pedido (Status: ${response.status}). Alerta impresso: ${printerNotified}. Resposta:`, resData);
                                                return {
                                                    sucesso: false,
                                                    status: response.status,
                                                    alerta_impressora_enviado: printerNotified,
                                                    anotacao_crm_registrada: true,
                                                    manter_conversa_ativa_sem_pausar: true,
                                                    erro: mensagemErro,
                                                    dados_resposta: resData
                                                };
                                            }
                                        } else {
                                            const errText = await response.text();
                                            console.error(`[AutomationWorker - Pedido] Falha HTTP ao enviar pedido (Status: ${response.status}). Detalhes: ${errText}`);
                                            logGastrofoodCall({
                                                direction: 'error',
                                                action: 'Enviar Pedido',
                                                method: 'POST',
                                                url: pedidoUrl,
                                                status: response.status,
                                                error: errText
                                            });

                                            if (response.status === 408 || response.status >= 500) {
                                                const recoveredOnGatewayErr = await attemptPostTimeoutOrderRecovery(`http_${response.status}`);
                                                if (recoveredOnGatewayErr) {
                                                    return recoveredOnGatewayErr;
                                                }
                                            }

                                            clearGastrofoodCartProcessing({
                                                tenantId,
                                                conversationId,
                                                storeId: effectiveStoreId,
                                                phone: effectivePhone,
                                                fingerprint: firewallOutcome?.fingerprint
                                            });

                                            const printerNotified = await notifyTeamOnUnrecoverableOrderAnomaly({
                                                title: `Falha HTTP ${response.status} ao enviar pedido ao GastroFood`,
                                                difficulty: 'O servidor do GastroFood retornou erro HTTP ao finalizar o pedido confirmado pelo cliente.',
                                                technicalReason: `HTTP ${response.status}: ${String(errText || '').slice(0, 300)}`
                                            });

                                            return {
                                                sucesso: false,
                                                alerta_impressora_enviado: printerNotified,
                                                anotacao_crm_registrada: true,
                                                manter_conversa_ativa_sem_pausar: true,
                                                erro: `O servidor de pedidos retornou Status ${response.status}, mas o caixa já foi alertado na impressora térmica e na Anotação CRM interna com todos os detalhes do pedido. NÃO reenvie automaticamente neste turno e NÃO chame Escalar_humano; confirme ao cliente com tranquilidade que o pedido já foi encaminhado para conferência imediata da equipe.`
                                            };
                                        }
                                    } catch (errPed) {
                                        console.error("[AutomationWorker - Pedido] Exceção/Timeout ao enviar pedido:", errPed);
                                        logGastrofoodCall({
                                            direction: 'error',
                                            action: 'Enviar Pedido',
                                            method: 'POST',
                                            url: pedidoUrl,
                                            error: errPed.message
                                        });

                                        // Spec #5: Se ocorrer timeout ou queda de socket após envio do POST, consulta BnPedido (últimos 2 min) antes de qualquer resposta!
                                        const recoveredAfterTimeout = await attemptPostTimeoutOrderRecovery(errPed?.name || errPed?.message || 'timeout_or_network');
                                        if (recoveredAfterTimeout) {
                                            console.log(`[AutomationWorker - Pedido] ✅ Pedido #${recoveredAfterTimeout.cd_pedido || recoveredAfterTimeout.id_pedido} recuperado com sucesso de BnPedido após timeout! Duplicidade evitada.`);
                                            return recoveredAfterTimeout;
                                        }

                                        clearGastrofoodCartProcessing({
                                            tenantId,
                                            conversationId,
                                            storeId: effectiveStoreId,
                                            phone: effectivePhone,
                                            fingerprint: firewallOutcome?.fingerprint
                                        });

                                        sessionOrderContext.orderAlertHandledWithoutPause = true;
                                        const alertMsg = buildOrderFailurePrinterMessage({
                                            finalPayload,
                                            contactInfo,
                                            errorReason: errPed?.message || 'timeout'
                                        });
                                        const printerRes = await dispatchAvisoImpressao({
                                            companySettings,
                                            message: alertMsg,
                                            action: 'Aviso Impressao Timeout Pedido IA',
                                            tenantId,
                                            logFn: logGastrofoodCall
                                        });
                                        await recordAiCrmInternalNote({
                                            supabase: dbClient,
                                            tenantId,
                                            contactId: contactId || contactInfo?.id,
                                            conversationId,
                                            category: 'order_finalize_timeout',
                                            title: 'Timeout de rede ao finalizar pedido no GastroFood',
                                            difficulty: 'O endpoint FinalizeOrder excedeu 45s e o pedido não apareceu em BnPedido nos 2 minutos seguintes.',
                                            technicalReason: errPed?.message || String(errPed),
                                            escalationReason: 'Equipe alertada na impressora térmica e na Anotação CRM para confirmar se o pedido entrou no PDV ou lançar manualmente.',
                                            actionTaken: 'Atendimento mantido ativo sem pausar a IA.',
                                            printerAlertDispatched: Boolean(printerRes?.dispatched),
                                            printerAlertStatus: printerRes?.dispatched ? 'dispatched' : 'unavailable',
                                            clientLastMessage: textMessage,
                                            orderPayload: finalPayload
                                        });

                                        return {
                                            sucesso: false,
                                            alerta_impressora_enviado: Boolean(printerRes?.dispatched),
                                            anotacao_crm_registrada: true,
                                            manter_conversa_ativa_sem_pausar: true,
                                            erro: `O serviço de pedidos demorou para responder (${errPed.message}), porém o time do caixa já foi notificado na impressora térmica e na Anotação CRM interna com o resumo completo. NÃO tente reenviar automaticamente neste turno e NÃO chame Escalar_humano; tranquilize o cliente informando que o pedido já está sob conferência imediata da nossa equipe.`
                                        };
                                    }
                                });
                            }
                        }
                        else if (call.name === "Buscar_status_pedido") {
                            const idPedido = call.args.id_pedido || sessionOrderContext.lastCreatedOrderId || sessionOrderContext.lastCreatedOrderNumber;
                            if (!idPedido) {
                                functionResult = { erro: "O ID do pedido é obrigatório para consultar o status." };
                            } else {
                                let requestUrl = companySettings.status_pedido_json_url || STATUS_PEDIDO_DEFAULT_URL;
                                try {
                                    const statusToken = companySettings.status_pedido_json_token || GASTROFOOD_DEFAULT_TOKEN;

                                    const cleanIdPedido = String(idPedido).replace(/[{}#\s]/g, '').trim();
                                    const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
                                    const isUuid = uuidRegex.test(cleanIdPedido);

                                    if (!isUuid) {
                                        if (requestUrl.includes('BnPedido(')) {
                                            requestUrl = requestUrl.replace(/BnPedido\([^)]+\)/, 'BnPedido');
                                        }

                                        let filter = `CdPedido eq ${cleanIdPedido}`;
                                        const storeId = String(companySettings.gfood_store_id || '').replace(/[{}]/g, '').trim();
                                        if (storeId) {
                                            filter += ` and FkUsuarioEstab eq ${storeId}`;
                                        }

                                        if (requestUrl.includes('?')) {
                                            requestUrl += `&$filter=${encodeURIComponent(filter)}`;
                                        } else {
                                            requestUrl += `?$filter=${encodeURIComponent(filter)}`;
                                        }
                                    } else {
                                        if (requestUrl.includes('BnPedido(')) {
                                            requestUrl = requestUrl.replace(/BnPedido\([^)]+\)/, `BnPedido(${cleanIdPedido})`);
                                        } else {
                                            const fullUuidRegex = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/;
                                            if (fullUuidRegex.test(requestUrl)) {
                                                requestUrl = requestUrl.replace(fullUuidRegex, cleanIdPedido);
                                            } else {
                                                requestUrl = requestUrl.endsWith('/') ? `${requestUrl}${cleanIdPedido}` : `${requestUrl}/${cleanIdPedido}`;
                                            }
                                        }
                                    }

                                    const isODataEntityRead = requestUrl.includes('/BnPedido');
                                    const headers = {
                                        'Accept': 'application/json',
                                        ...(isODataEntityRead ? {} : { 'Content-Type': 'application/json' })
                                    };
                                    if (statusToken) {
                                        headers['Authorization'] = statusToken.startsWith('Bearer ') ? statusToken : `Bearer ${statusToken}`;
                                    }

                                    const httpMethod = isODataEntityRead ? 'GET' : 'POST';
                                    const postPayload = isODataEntityRead ? undefined : JSON.stringify({ id: cleanIdPedido, idPedido: cleanIdPedido });

                                    console.log(`[AutomationWorker - Status Pedido] Buscando status do pedido ${cleanIdPedido} via Gastrofood API (${httpMethod})... URL: ${requestUrl}`);
                                    logGastrofoodCall({
                                        direction: 'request',
                                        action: 'Consultar Status',
                                        method: httpMethod,
                                        url: requestUrl,
                                        payload: postPayload || null
                                    });

                                    let response = await fetch(requestUrl, {
                                        method: httpMethod,
                                        headers,
                                        ...(postPayload ? { body: postPayload } : {}),
                                        signal: AbortSignal.timeout(12000)
                                    });

                                    if (!response.ok && isODataEntityRead && response.status === 405) {
                                        response = await fetch(requestUrl, {
                                            method: 'POST',
                                            headers: { ...headers, 'Content-Type': 'application/json' },
                                            body: JSON.stringify({ id: cleanIdPedido, idPedido: cleanIdPedido }),
                                            signal: AbortSignal.timeout(12000)
                                        });
                                    }

                                    if (response.ok) {
                                        const rawText = await response.text();
                                        let resData = null;
                                        if (rawText && rawText.trim().length > 0) {
                                            try {
                                                resData = JSON.parse(rawText);
                                            } catch (parseErr) {
                                                console.warn(`[AutomationWorker - Status Pedido] Resposta da API não é um JSON válido: ${rawText}`);
                                            }
                                        }

                                        logGastrofoodCall({
                                            direction: 'response',
                                            action: 'Consultar Status',
                                            method: httpMethod,
                                            url: requestUrl,
                                            status: response.status,
                                            response: resData || rawText
                                        });

                                        let finalData = resData ? (resData.data || resData) : null;
                                        if (finalData && Array.isArray(finalData.value)) {
                                            finalData = finalData.value.length > 0 ? finalData.value[0] : null;
                                        }

                                        if (!finalData) {
                                            functionResult = { erro: `Pedido número ${cleanIdPedido} não encontrado.` };
                                        } else {
                                            const orderStatusNum = Number(finalData.Status ?? finalData.status ?? 0);
                                            let orientacaoStatus = 'ATENÇÃO: Este pedido JÁ EXISTE no GastroFood. NUNCA chame Enviar_pedido_gastrofood novamente para este pedido!';
                                            if (orderStatusNum === 9) {
                                                clearPendingGastrofoodPixOrder({
                                                    tenantId,
                                                    conversationId,
                                                    storeId: companySettings?.gfood_store_id || '',
                                                    phone: contactInfo?.phone || ''
                                                });
                                                orientacaoStatus = 'Este pedido foi cancelado por expiração do prazo de pagamento PIX (Status = 9). Somente gere um novo pedido se o cliente desejar refazer a compra.';
                                            } else if (orderStatusNum === 1) {
                                                orientacaoStatus = 'O pedido já está criado e aguardando compensação do pagamento PIX (Status = 1). JAMAIS chame Enviar_pedido_gastrofood novamente!';
                                            } else if (orderStatusNum > 1) {
                                                clearPendingGastrofoodPixOrder({
                                                    tenantId,
                                                    conversationId,
                                                    storeId: companySettings?.gfood_store_id || '',
                                                    phone: contactInfo?.phone || ''
                                                });
                                                await markPixPaymentLinksPaid({
                                                    conversationId,
                                                    orderId: cleanIdPedido,
                                                    orderNumber: finalData.CdPedido || sessionOrderContext.lastCreatedOrderNumber || '',
                                                    supabaseClient: supabase
                                                }).catch(() => {});
                                                orientacaoStatus = 'Pagamento confirmado / pedido em andamento no restaurante! JAMAIS chame Enviar_pedido_gastrofood novamente para não duplicar na cozinha.';
                                            }
                                            functionResult = {
                                                sucesso: true,
                                                status_http: response.status,
                                                dados: finalData,
                                                orientacao: orientacaoStatus
                                            };
                                        }
                                    } else {
                                        const errText = await response.text();
                                        console.error(`[AutomationWorker - Status Pedido] Falha HTTP ao buscar status (Status: ${response.status}). Detalhes: ${errText}`);
                                        logGastrofoodCall({
                                            direction: 'error',
                                            action: 'Consultar Status',
                                            method: httpMethod,
                                            url: requestUrl,
                                            status: response.status,
                                            error: errText
                                        });
                                        functionResult = { erro: `Erro ao buscar status do pedido (Status: ${response.status})` };
                                    }
                                } catch (errStat) {
                                    console.error("[AutomationWorker - Status Pedido] Erro ao buscar status:", errStat);
                                    logGastrofoodCall({
                                        direction: 'error',
                                        action: 'Consultar Status',
                                        method: 'GET',
                                        url: requestUrl,
                                        error: errStat.message
                                    });
                                    functionResult = { erro: `Erro ao conectar-se ao serviço de status de pedido: ${errStat.message}` };
                                }
                            }
                        }
                        else if (call.name === "Iniciar_transacao_pix") {
                            const idPedido = String(call.args.id_pedido || sessionOrderContext.lastCreatedOrderId || '').replace(/[{}]/g, '').trim();
                            const idEstab = call.args.id_estab;
                            if (periodNotice.isActive && periodNotice.blockOrders !== false) {
                                functionResult = {
                                    sucesso: false,
                                    ok: false,
                                    bloqueado_loja_fechada: true,
                                    bloqueado_recesso_programado: true,
                                    titulo_periodo: periodNotice.title,
                                    mensagem_loja: periodNotice.message,
                                    proxima_abertura: periodNotice.formattedEndBr,
                                    orientacao: `BLOQUEIO DE PAUSA / RECESSO PROGRAMADO (${periodNotice.title}): A empresa está com lançamentos de pedidos e cobranças PIX pausados até ${periodNotice.formattedEndBr}. NÃO gere cobrança PIX agora; informe cordialmente ao cliente que os pedidos retornam em ${periodNotice.formattedEndBr}.`
                                };
                            } else if (!idPedido) {
                                functionResult = { erro: "O ID do pedido é obrigatório para iniciar a transação PIX." };
                            } else {
                                try {
                                    const pixUrl = companySettings.pagamento_pix_json_url || PAGAMENTO_PIX_DEFAULT_URL;
                                    const pixToken = companySettings.pagamento_pix_json_token || GASTROFOOD_DEFAULT_TOKEN;
                                    const pixPayloadTemplate = companySettings.pagamento_pix_json_payload || DEFAULT_PAGAMENTO_PIX_PAYLOAD;
                                    const effectiveStoreId = companySettings?.gfood_store_id || idEstab || "6D0187D9-E905-4479-AB15-B908F0222607";

                                    const pendingPixForOrder = getPendingGastrofoodPixOrder({
                                        tenantId,
                                        conversationId,
                                        storeId: effectiveStoreId,
                                        phone: contactInfo?.phone || ''
                                    });
                                    const resolvedOrderTotal = Number(
                                        sessionOrderContext.lastCreatedOrderTotal ||
                                        pendingPixForOrder?.total ||
                                        0
                                    );
                                    const resolvedOrderNumber = String(
                                        sessionOrderContext.lastCreatedOrderNumber ||
                                        pendingPixForOrder?.cdPedido ||
                                        ''
                                    ).replace(/^#/, '').trim();
                                    const resolvedStoreWhatsapp =
                                        String(sock?.user?.id || '').split(':')[0].split('@')[0].replace(/\D/g, '') ||
                                        companySettings?.whatsapp ||
                                        companySettings?.telefone_whatsapp ||
                                        companySettings?.phone ||
                                        '';

                                    const resolvedOrderPayloadForPix =
                                        sessionOrderContext.lastSubmittedOrderPayload ||
                                        pendingPixForOrder?.orderPayload ||
                                        priorRecentConvOrder?.lastSubmittedOrderPayload ||
                                        null;

                                    // Garante bloqueio anti-repost de pedido PIX já criado na conversa
                                    recordPendingGastrofoodPixOrder({
                                        tenantId,
                                        conversationId,
                                        storeId: effectiveStoreId,
                                        phone: contactInfo?.phone || '',
                                        pagto: 'Pix Online',
                                        cdPedido: resolvedOrderNumber,
                                        pedidoId: idPedido,
                                        total: resolvedOrderTotal || undefined,
                                        status: 1,
                                        orderPayload: resolvedOrderPayloadForPix
                                    });
                                    onIrreversibleSideEffect?.();

                                    const builtPix = buildGastrofoodPixPayload({
                                        idPedido,
                                        storeId: effectiveStoreId,
                                        transactionAmount: resolvedOrderTotal > 0 ? resolvedOrderTotal : undefined,
                                        nomePagador: call.args.nome_pagador || sessionOrderContext.lastOrderCustomerName,
                                        emailPagador: call.args.email_pagador,
                                        orderCpf: sessionOrderContext.lastOrderCpf,
                                        validatedGastrofoodCpf: sessionOrderContext.validatedGastrofoodCpf,
                                        contactInfo,
                                        pixPayloadTemplate
                                    });

                                    let bodyObj = injectStoreId(builtPix.bodyObj, effectiveStoreId);

                                    const headers = { 'Content-Type': 'application/json' };
                                    if (pixToken) {
                                        headers['Authorization'] = pixToken.startsWith('Bearer ') ? pixToken : `Bearer ${pixToken}`;
                                    }

                                    console.log(`[AutomationWorker - Pagamento PIX] Iniciando transação PIX para pedido ${idPedido}...`);
                                    logGastrofoodCall({
                                        direction: 'request',
                                        action: 'Iniciar Pix',
                                        method: 'POST',
                                        url: pixUrl,
                                        payload: bodyObj
                                    });

                                    const response = await fetch(pixUrl, {
                                        method: 'POST',
                                        headers,
                                        body: JSON.stringify(bodyObj),
                                        signal: AbortSignal.timeout(20000)
                                    });

                                    if (response.ok) {
                                        const resData = await response.json();
                                        logGastrofoodCall({
                                            direction: 'response',
                                            action: 'Iniciar Pix',
                                            method: 'POST',
                                            url: pixUrl,
                                            status: response.status,
                                            response: resData
                                        });

                                        const rawDataObj = (resData && typeof resData === 'object') ? (resData.data || resData) : {};
                                        const rawQrCode =
                                            rawDataObj?.qr_code ||
                                            rawDataObj?.qrCode ||
                                            rawDataObj?.emv ||
                                            rawDataObj?.brcode ||
                                            rawDataObj?.pixCopiaECola ||
                                            '';
                                        const rawExpiresAt =
                                            rawDataObj?.expires_at ||
                                            rawDataObj?.expiresAt ||
                                            rawDataObj?.date_of_expiration ||
                                            null;

                                        const cleanEmv = sanitizePixEmvPayload(rawQrCode);
                                        const emvMeta = cleanEmv ? parsePixEmvMetadata(cleanEmv) : null;
                                        const effectiveAmount = resolvedOrderTotal > 0
                                            ? resolvedOrderTotal
                                            : Number(emvMeta?.amount || rawDataObj?.transaction_amount || 0);

                                        const pixLinkRes = await createPixPaymentLink({
                                            tenantId,
                                            conversationId,
                                            orderId: idPedido,
                                            orderNumber: resolvedOrderNumber || null,
                                            amount: effectiveAmount,
                                            dynamicEmvPayload: cleanEmv || rawQrCode || null,
                                            expiresAt: rawExpiresAt,
                                            companyName: companyName || vars?.nomeIa || 'Loja',
                                            companySettings,
                                            storeWhatsapp: resolvedStoreWhatsapp,
                                            orderPayload: resolvedOrderPayloadForPix,
                                            supabaseClient: dbClient
                                        });

                                        // Strip qr_code_base64 / huge binary blobs from Gemini functionResult to prevent token bloat
                                        const { qr_code_base64: _strippedB64, qrCodeBase64: _strippedB64Camel, ...sanitizedGatewayData } =
                                            (rawDataObj && typeof rawDataObj === 'object') ? rawDataObj : {};
                                        if (cleanEmv && sanitizedGatewayData.qr_code) {
                                            sanitizedGatewayData.qr_code = cleanEmv;
                                        }

                                        if (pixLinkRes.ok && pixLinkRes.charge) {
                                            sessionOrderContext.lastPixPublicUrl = pixLinkRes.publicUrl || sessionOrderContext.lastPixPublicUrl || null;
                                            functionResult = {
                                                sucesso: true,
                                                status_http: response.status,
                                                valor: pixLinkRes.charge.amount,
                                                valor_formatado: pixLinkRes.charge.amountFormatted,
                                                pedido_numero: pixLinkRes.charge.orderNumber || resolvedOrderNumber || undefined,
                                                link_pagamento_pix: pixLinkRes.publicUrl,
                                                codigo_pix_copia_e_cola: pixLinkRes.charge.emvPayload || pixLinkRes.charge.staticEmvPayload || cleanEmv,
                                                titular_pix: pixLinkRes.charge.beneficiaryName || undefined,
                                                chave_pix_estatica: pixLinkRes.charge.staticPixKey || undefined,
                                                expira_em: pixLinkRes.charge.expiresAt || rawExpiresAt || undefined,
                                                orientacao_envio: 'OPÇÃO 1 (PADRÃO PRINCIPAL): Envie ao cliente o link clicável "link_pagamento_pix" em linha destacada, explicando que com 1 toque ele copia o código Pix, abre o app do banco ou lê o QR Code, e peça o comprovante quando concluir. NÃO cole a string bruta "000201..." dentro da mensagem principal (pois o WhatsApp transforma trechos ".com/" internos do código em links azuis quebrados!). OPÇÃO 2 (FALLBACK): Somente se o cliente pedir o código escrito no chat ou relatar erro ao abrir o link, envie 1 mensagem curta de orientação e envie o "codigo_pix_copia_e_cola" puro em mensagem isolada usando Enviar_texto_separado.',
                                                orientacao_anti_duplicidade: 'ATENÇÃO: O pedido já está criado e aguardando pagamento PIX (Status = 1). JAMAIS chame Enviar_pedido_gastrofood uma segunda vez, mesmo quando o cliente avisar que pagou ou enviar comprovante! Para verificar compensação do pagamento, utilize apenas Buscar_status_pedido ou Confirmar_comprovante_pix_cliente_antigo.'
                                            };
                                        } else {
                                            functionResult = {
                                                sucesso: true,
                                                status_http: response.status,
                                                dados: sanitizedGatewayData,
                                                codigo_pix_copia_e_cola: cleanEmv || sanitizedGatewayData.qr_code || undefined,
                                                orientacao_anti_duplicidade: 'ATENÇÃO: O pedido já está criado e aguardando pagamento PIX (Status = 1). JAMAIS chame Enviar_pedido_gastrofood uma segunda vez, mesmo quando o cliente avisar que pagou ou enviar comprovante! Para verificar compensação do pagamento, utilize apenas Buscar_status_pedido.'
                                            };
                                        }
                                    } else {
                                        const errText = await response.text();
                                        console.error(`[AutomationWorker - Pagamento PIX] Falha HTTP ao iniciar PIX (Status: ${response.status}). Detalhes: ${errText}`);
                                        logGastrofoodCall({
                                            direction: 'error',
                                            action: 'Iniciar Pix',
                                            method: 'POST',
                                            url: pixUrl,
                                            status: response.status,
                                            error: errText
                                        });
                                        const classifiedPixErr = classifyGastrofoodPixError(response.status, errText);

                                        // Fallback automático para Checkout Pix 1-Clique com EMV Estático se a loja tiver chave_pix explícita configurada
                                        const staticFallbackLink = await createPixPaymentLink({
                                            tenantId,
                                            conversationId,
                                            orderId: idPedido,
                                            orderNumber: resolvedOrderNumber || null,
                                            amount: resolvedOrderTotal,
                                            dynamicEmvPayload: null,
                                            companyName: companyName || vars?.nomeIa || 'Loja',
                                            companySettings,
                                            storeWhatsapp: resolvedStoreWhatsapp,
                                            orderPayload: resolvedOrderPayloadForPix,
                                            supabaseClient: dbClient
                                        });

                                        sessionOrderContext.orderAlertHandledWithoutPause = true;
                                        const pixAlertMsg = buildOrderFailurePrinterMessage({
                                            finalPayload: {
                                                jsOrder: {
                                                    pagto: 'Pix Online',
                                                    received: resolvedOrderTotal || 0,
                                                    custumer: { NomeRazao: sessionOrderContext.lastOrderCustomerName || contactInfo?.name || '' }
                                                }
                                            },
                                            contactInfo,
                                            errorReason: 'pix_gateway_error',
                                            orderNumber: resolvedOrderNumber || idPedido
                                        });
                                        const pixPrintRes = await dispatchAvisoImpressao({
                                            companySettings,
                                            message: pixAlertMsg,
                                            action: 'Aviso Impressao Alerta PIX IA',
                                            tenantId,
                                            logFn: logGastrofoodCall
                                        });
                                        await recordAiCrmInternalNote({
                                            supabase: dbClient,
                                            tenantId,
                                            contactId: contactId || contactInfo?.id,
                                            conversationId,
                                            category: 'pix_gateway_failure',
                                            title: 'Pedido criado no GastroFood, mas geração automática de QR PIX dinâmico falhou',
                                            difficulty: 'O pedido JÁ FOI CRIADO com sucesso no GastroFood (Status = 1), porém o gateway PIX retornou erro ao gerar o código dinâmico.',
                                            technicalReason: `HTTP ${response.status}: ${String(errText || '').slice(0, 300)}`,
                                            escalationReason: staticFallbackLink.ok
                                                ? 'Contingência automática ativada com sucesso: link Pix estático oficial da loja enviado ao cliente! Apenas conferir comprovante.'
                                                : 'NÃO recriar o pedido! Apenas enviar a chave/código PIX ao cliente e confirmar pagamento quando receber o comprovante.',
                                            printerAlertDispatched: Boolean(pixPrintRes?.dispatched),
                                            printerAlertStatus: pixPrintRes?.dispatched ? 'dispatched' : 'unavailable',
                                            orderNumber: resolvedOrderNumber || '',
                                            orderId: idPedido,
                                            clientLastMessage: textMessage
                                        });

                                        if (staticFallbackLink.ok && staticFallbackLink.charge) {
                                            sessionOrderContext.lastPixPublicUrl = staticFallbackLink.publicUrl || sessionOrderContext.lastPixPublicUrl || null;
                                            functionResult = {
                                                sucesso: true,
                                                modo_contingencia_estatico: true,
                                                valor: staticFallbackLink.charge.amount,
                                                valor_formatado: staticFallbackLink.charge.amountFormatted,
                                                pedido_numero: staticFallbackLink.charge.orderNumber || resolvedOrderNumber || undefined,
                                                link_pagamento_pix: staticFallbackLink.publicUrl,
                                                codigo_pix_copia_e_cola: staticFallbackLink.charge.emvPayload || staticFallbackLink.charge.staticEmvPayload,
                                                titular_pix: staticFallbackLink.charge.beneficiaryName || undefined,
                                                chave_pix_estatica: staticFallbackLink.charge.staticPixKey || undefined,
                                                orientacao_envio: 'Envie ao cliente o link clicável "link_pagamento_pix" para que ele copie o Pix em 1 toque ou leia o QR Code com o valor exato do pedido, e peça o comprovante quando concluir. NUNCA peça CPF ao cliente.',
                                                orientacao_anti_duplicidade: 'ATENÇÃO: O pedido JÁ FOI CRIADO no GastroFood. JAMAIS chame Enviar_pedido_gastrofood novamente!'
                                            };
                                        } else {
                                            functionResult = {
                                                ...classifiedPixErr,
                                                precisa_cpf: false,
                                                id_pedido_ja_criado: idPedido,
                                                numero_pedido_ja_criado: resolvedOrderNumber || undefined,
                                                orientacao_anti_duplicidade: 'O pedido JÁ FOI CRIADO no GastroFood e o caixa já foi alertado na impressora e na Anotação CRM interna para auxiliar com o PIX. NUNCA peça CPF ao cliente, NÃO chame Enviar_pedido_gastrofood novamente e NÃO chame Escalar_humano; confirme ao cliente o número do pedido criado e informe que o código/chave PIX já está sendo enviado em instantes.'
                                            };
                                        }
                                    }
                                } catch (errPix) {
                                    console.error("[AutomationWorker - Pagamento PIX] Erro ao iniciar PIX:", errPix);
                                    logGastrofoodCall({
                                        direction: 'error',
                                        action: 'Iniciar Pix',
                                        method: 'POST',
                                        url: companySettings.pagamento_pix_json_url || PAGAMENTO_PIX_DEFAULT_URL,
                                        error: errPix.message
                                    });
                                    const fallbackTotalOnCatch = Number(sessionOrderContext.lastCreatedOrderTotal || 0);
                                    const fallbackOrderNumOnCatch = String(sessionOrderContext.lastCreatedOrderNumber || '').replace(/^#/, '').trim();
                                    const fallbackWhatsappOnCatch =
                                        String(sock?.user?.id || '').split(':')[0].split('@')[0].replace(/\D/g, '') ||
                                        companySettings?.whatsapp ||
                                        '';
                                    const catchOrderPayloadForPix =
                                        sessionOrderContext.lastSubmittedOrderPayload ||
                                        priorRecentConvOrder?.lastSubmittedOrderPayload ||
                                        null;
                                    const staticCatchLink = await createPixPaymentLink({
                                        tenantId,
                                        conversationId,
                                        orderId: idPedido,
                                        orderNumber: fallbackOrderNumOnCatch || null,
                                        amount: fallbackTotalOnCatch,
                                        dynamicEmvPayload: null,
                                        companyName: companyName || vars?.nomeIa || 'Loja',
                                        companySettings,
                                        storeWhatsapp: fallbackWhatsappOnCatch,
                                        orderPayload: catchOrderPayloadForPix,
                                        supabaseClient: dbClient
                                    }).catch(() => ({ ok: false }));

                                    sessionOrderContext.orderAlertHandledWithoutPause = true;
                                    const pixAlertMsg = buildOrderFailurePrinterMessage({
                                        finalPayload: {
                                            jsOrder: {
                                                pagto: 'Pix Online',
                                                received: fallbackTotalOnCatch,
                                                custumer: { NomeRazao: sessionOrderContext.lastOrderCustomerName || contactInfo?.name || '' }
                                            }
                                        },
                                        contactInfo,
                                        errorReason: 'pix_network_timeout',
                                        orderNumber: fallbackOrderNumOnCatch || idPedido
                                    });
                                    const pixPrintRes = await dispatchAvisoImpressao({
                                        companySettings,
                                        message: pixAlertMsg,
                                        action: 'Aviso Impressao Timeout PIX IA',
                                        tenantId,
                                        logFn: logGastrofoodCall
                                    });
                                    await recordAiCrmInternalNote({
                                        supabase: dbClient,
                                        tenantId,
                                        contactId: contactId || contactInfo?.id,
                                        conversationId,
                                        category: 'pix_gateway_timeout',
                                        title: 'Pedido criado no GastroFood, mas serviço PIX sofreu timeout',
                                        difficulty: 'O pedido JÁ FOI CRIADO no GastroFood (Status = 1), porém houve falha de conexão/timeout ao gerar o QR Code PIX.',
                                        technicalReason: errPix?.message || String(errPix),
                                        escalationReason: staticCatchLink?.ok
                                            ? 'Contingência automática ativada: link Pix estático oficial da loja enviado ao cliente!'
                                            : 'NÃO recriar o pedido! Apenas enviar a chave/código PIX ao cliente no chat.',
                                        printerAlertDispatched: Boolean(pixPrintRes?.dispatched),
                                        printerAlertStatus: pixPrintRes?.dispatched ? 'dispatched' : 'unavailable',
                                        orderNumber: fallbackOrderNumOnCatch,
                                        orderId: idPedido,
                                        clientLastMessage: textMessage
                                    });
                                    if (staticCatchLink?.ok && staticCatchLink.charge) {
                                        sessionOrderContext.lastPixPublicUrl = staticCatchLink.publicUrl || sessionOrderContext.lastPixPublicUrl || null;
                                        functionResult = {
                                            sucesso: true,
                                            modo_contingencia_estatico: true,
                                            valor: staticCatchLink.charge.amount,
                                            valor_formatado: staticCatchLink.charge.amountFormatted,
                                            pedido_numero: staticCatchLink.charge.orderNumber || fallbackOrderNumOnCatch || undefined,
                                            link_pagamento_pix: staticCatchLink.publicUrl,
                                            codigo_pix_copia_e_cola: staticCatchLink.charge.emvPayload || staticCatchLink.charge.staticEmvPayload,
                                            titular_pix: staticCatchLink.charge.beneficiaryName || undefined,
                                            chave_pix_estatica: staticCatchLink.charge.staticPixKey || undefined,
                                            orientacao_envio: 'Envie ao cliente o link clicável "link_pagamento_pix" para copiar o Pix em 1 toque ou ler o QR Code, e peça o comprovante quando concluir. NUNCA peça CPF ao cliente.',
                                            orientacao_anti_duplicidade: 'ATENÇÃO: O pedido JÁ FOI CRIADO no GastroFood. JAMAIS chame Enviar_pedido_gastrofood novamente!'
                                        };
                                    } else {
                                        functionResult = {
                                            precisa_cpf: false,
                                            erro: `O pedido JÁ FOI CRIADO no GastroFood, porém o serviço de QR PIX demorou a responder (${errPix.message}). O caixa já foi alertado na impressora térmica e na Anotação CRM interna! NUNCA peça CPF ao cliente, NÃO chame Enviar_pedido_gastrofood novamente nem Escalar_humano; confirme o pedido ao cliente e informe que o código PIX será confirmado por aqui em instantes.`
                                        };
                                    }
                                }
                            }
                        }
                        else if (call.name === "Cadastrar_cliente_gastrofood") {
                            const nome = String(call.args.nome || contactInfo?.name || '').trim();
                            const telefone = normalizeGastrofoodPhone(call.args.telefone || contactInfo?.phone || '');
                            if (!nome || !telefone) {
                                functionResult = { erro: "Nome e telefone celular são obrigatórios para cadastrar o cliente." };
                            } else {
                                const cadastrarUrl = companySettings.cadastro_cliente_json_url || CADASTRO_CLIENTE_DEFAULT_URL;
                                try {
                                    const cadastrarToken = companySettings.cadastro_cliente_json_token || GASTROFOOD_DEFAULT_TOKEN;

                                    // Pré-checagem anti-duplicidade: CreateUserWithAuthentication do GastroFood não possui UNIQUE constraint em telefone!
                                    const existingLookup = await fetchGastrofoodCustomerWithAddresses({
                                        rawPhone: telefone,
                                        clienteUrl: companySettings.cliente_json_url || CLIENTE_DEFAULT_URL,
                                        storeId: companySettings?.gfood_store_id,
                                        companySettings,
                                        token: companySettings.cliente_json_token || cadastrarToken
                                    });
                                    if (existingLookup.cadastrado && existingLookup.idUsuario) {
                                        recordVerifiedGastrofoodCustomer({
                                            tenantId,
                                            conversationId,
                                            customer: {
                                                IdUsuario: existingLookup.idUsuario,
                                                Codigo: existingLookup.dados_cadastro?.Codigo ?? existingLookup.dados_cadastro?.codigo ?? '',
                                                NomeRazao: existingLookup.dados_cadastro?.NomeRazao || nome,
                                                Fantasia: existingLookup.dados_cadastro?.Fantasia || '',
                                                Telefone: telefone,
                                                CpfCnpj: existingLookup.dados_cadastro?.CpfCnpj || '',
                                                ListaEndereco: existingLookup.dados_cadastro?.ListaEndereco || []
                                            }
                                        });
                                        functionResult = {
                                            sucesso: true,
                                            ja_cadastrado_reutilizado: true,
                                            id_usuario: existingLookup.idUsuario,
                                            mensagem: "Cliente já possuía cadastro ativo no Gastrofood! ID existente reutilizado com segurança sem duplicar conta.",
                                            dados: existingLookup.dados_cadastro
                                        };
                                    } else {
                                        const cadastrarPayloadTemplate = companySettings.cadastro_cliente_json_payload || DEFAULT_CADASTRO_CLIENTE_PAYLOAD;

                                        let bodyObj = {
                                            JSONUser: {
                                                name: nome,
                                                ddi: "55",
                                                phone: telefone,
                                                verified: true
                                            }
                                        };

                                        if (cadastrarPayloadTemplate) {
                                            try {
                                                const parsed = typeof cadastrarPayloadTemplate === 'string' ? JSON.parse(cadastrarPayloadTemplate) : cadastrarPayloadTemplate;
                                                bodyObj = { ...parsed };
                                                if (!bodyObj.JSONUser) bodyObj.JSONUser = {};
                                                bodyObj.JSONUser.name = nome;
                                                bodyObj.JSONUser.ddi = "55";
                                                bodyObj.JSONUser.phone = telefone;
                                                bodyObj.JSONUser.verified = true;
                                            } catch (e) {}
                                        }
                                        if (companySettings && companySettings.gfood_store_id) {
                                            bodyObj = injectStoreId(bodyObj, companySettings.gfood_store_id);
                                        }

                                        const headers = { 'Content-Type': 'application/json' };
                                        if (cadastrarToken) {
                                            headers['Authorization'] = cadastrarToken.startsWith('Bearer ') ? cadastrarToken : `Bearer ${cadastrarToken}`;
                                        }

                                        console.log(`[AutomationWorker - Cadastro Cliente] Cadastrando cliente ${nome} (${telefone}) via Gastrofood API...`);
                                        logGastrofoodCall({
                                            direction: 'request',
                                            action: 'Cadastrar Cliente',
                                            method: 'POST',
                                            url: cadastrarUrl,
                                            payload: bodyObj
                                        });

                                        const response = await fetch(cadastrarUrl, {
                                            method: 'POST',
                                            headers,
                                            body: JSON.stringify(bodyObj),
                                            signal: AbortSignal.timeout(12000)
                                        });

                                        if (response.ok) {
                                            const resData = await response.json();
                                            logGastrofoodCall({
                                                direction: 'response',
                                                action: 'Cadastrar Cliente',
                                                method: 'POST',
                                                url: cadastrarUrl,
                                                status: response.status,
                                                response: resData
                                            });

                                            const createdData = resData.data || resData || {};
                                            const createdUserId = String(createdData.userId || createdData.IdUsuario || createdData.id || '').replace(/[{}]/g, '').trim().toUpperCase();
                                            if (createdUserId) {
                                                recordVerifiedGastrofoodCustomer({
                                                    tenantId,
                                                    conversationId,
                                                    customer: {
                                                        IdUsuario: createdUserId,
                                                        Codigo: createdData.Codigo ?? createdData.codigo ?? '',
                                                        NomeRazao: nome,
                                                        Telefone: telefone
                                                    }
                                                });
                                            }

                                            functionResult = {
                                                sucesso: (response.status === 200 || response.status === 201) && createdData.result !== false,
                                                status_http: response.status,
                                                id_usuario: createdUserId || undefined,
                                                mensagem: "Cliente cadastrado com sucesso no Gastrofood! Cadastro ativo e apto para pedidos. Não execute Validar_cliente_cadastrado nem tente cadastrar novamente. Prossiga com o atendimento ou fechamento do pedido.",
                                                dados: createdData
                                            };
                                        } else {
                                            const errText = await response.text();
                                            console.error(`[AutomationWorker - Cadastro Cliente] Falha HTTP ao cadastrar cliente (Status: ${response.status}). Detalhes: ${errText}`);
                                            logGastrofoodCall({
                                                direction: 'error',
                                                action: 'Cadastrar Cliente',
                                                method: 'POST',
                                                url: cadastrarUrl,
                                                status: response.status,
                                                error: errText
                                            });
                                            functionResult = { erro: `Erro ao cadastrar cliente no sistema (Status: ${response.status})` };
                                        }
                                    }
                                } catch (errCad) {
                                    console.error("[AutomationWorker - Cadastro Cliente] Erro ao cadastrar cliente:", errCad);
                                    logGastrofoodCall({
                                        direction: 'error',
                                        action: 'Cadastrar Cliente',
                                        method: 'POST',
                                        url: cadastrarUrl,
                                        error: errCad.message
                                    });
                                    functionResult = { erro: `Erro ao conectar-se ao serviço de cadastro de cliente: ${errCad.message}` };
                                }
                            }
                        }
                        else if (call.name === "Consultar_produtos_cardapio") {
                            try {
                                console.log(`[AutomationWorker - Cardápio] Consultando produtos do tenant ${tenantId}...`);
                                
                                const cache = await getOrUpdateCardapioCache(tenantId, companySettings, botSettings, { db: dbClient });
                                if (!(cache.adicionais instanceof Map) || cache.adicionais.size === 0) {
                                    cache.adicionais = await loadTenantPassosMap(tenantId, { db: dbClient });
                                }
                                const wantsLivePriceCheck = call.args?.verificar_preco_ao_vivo === true || String(call.args?.verificar_preco_ao_vivo || '').toLowerCase() === 'true';
                                const produtoIdArgCardapio = String(call.args?.produto_id || '').trim();
                                let livePriceVerifiedAt = null;
                                if (wantsLivePriceCheck || produtoIdArgCardapio) {
                                    const liveRefresh = await refreshGastrofoodPromotionsLive(tenantId, companySettings, {
                                        productIds: produtoIdArgCardapio ? [produtoIdArgCardapio] : []
                                    });
                                    applyGastrofoodPromotionOverlayToCache(cache, (() => {
                                        const rec = gastrofoodCache.getPromotions(tenantId);
                                        return rec ? { promoMap: rec.map, version: rec.version, source: 'live_refresh' } : liveRefresh.batch;
                                    })());
                                    if (liveRefresh.batch?.ok || liveRefresh.productChecks.some(c => c?.ok)) {
                                        livePriceVerifiedAt = liveRefresh.verifiedAt;
                                    }
                                }

                                let termo = (call.args.termo_busca || '').trim();
                                const toolQuestionsAvail = inboundQuestionsAvailability || isCustomerAvailabilityChallenge(termo);
                                const radarCardapio = await evaluateTurnLiveCatalogAvailability({
                                    forceRefresh: toolQuestionsAvail,
                                    cache
                                });
                                const liveAvailCardapio = radarCardapio.liveAvail;
                                const passosMap = radarCardapio.effectivePassosMap instanceof Map
                                    ? radarCardapio.effectivePassosMap
                                    : (cache.adicionais instanceof Map ? cache.adicionais : new Map());

                                const productsList = cache.produtos || [];
                                const groupsList = cache.grupos || [];
                                
                                const gruposMap = {};
                                groupsList.forEach(g => {
                                    gruposMap[g.id] = g.descricao;
                                });

                                let baseCardapioUrl = domainCaps.effectiveLinkCardapio || '';
                                if (baseCardapioUrl) {
                                    baseCardapioUrl = baseCardapioUrl.replace(/\/+$/, '');
                                    if (!baseCardapioUrl.includes('/loja/')) {
                                        const companySlug = (companySettings.slug || companyName || 'loja').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, '');
                                        if (companySlug) {
                                            baseCardapioUrl = `${baseCardapioUrl}/loja/${companySlug}`;
                                        }
                                    }
                                }

                                if (!termo && produtoIdArgCardapio) {
                                    const productUuidArg = extractGastrofoodProductUuidFromUrlOrText(produtoIdArgCardapio);
                                    const byId = productsList.find(p => String(p.id) === produtoIdArgCardapio || (productUuidArg && String(p.id).toUpperCase() === productUuidArg));
                                    if (byId?.name) termo = byId.name;
                                }

                                const filteredCatalog = filterGastrofoodCatalog({
                                    grupos: groupsList,
                                    produtos: productsList,
                                    passosByProduto: passosMap
                                });
                                const activeGroups = filteredCatalog.grupos.filter((g) => {
                                    if (!liveAvailCardapio || liveAvailCardapio.groupDegraded) return true;
                                    const gUuid = cleanGastrofoodUuid(g?.id || g?.IdGrupo || '');
                                    if (!gUuid || !liveAvailCardapio.checkedGroupSet?.has(gUuid)) return true;
                                    return liveAvailCardapio.availableGroupSet.has(gUuid);
                                });
                                const activeProducts = filteredCatalog.produtos.filter((p) => {
                                    if (isItemProhibitedByOperator(p?.name, operatorProhibitedItemsForTurn)) return false;
                                    if (liveAvailCardapio && !liveAvailCardapio.productDegraded) {
                                        const pUuid = cleanGastrofoodUuid(String(p?.id || '').split('_')[0]);
                                        if (pUuid && liveAvailCardapio.checkedProductSet?.has(pUuid) && !liveAvailCardapio.availableProductSet.has(pUuid)) {
                                            return false;
                                        }
                                    }
                                    if (liveAvailCardapio && !liveAvailCardapio.groupDegraded) {
                                        const gUuid = cleanGastrofoodUuid(p?.grupo_id || p?.groupId || '');
                                        if (gUuid && liveAvailCardapio.checkedGroupSet?.has(gUuid) && !liveAvailCardapio.availableGroupSet.has(gUuid)) {
                                            return false;
                                        }
                                    }
                                    return true;
                                });

                                const matchedPausedForQuery = matchPausedCatalogItemsByQuery(
                                    [termo, inboundQuestionsAvailability ? textMessage : ''].filter(Boolean).join(' ; '),
                                    {
                                        pausedMainProducts: liveAvailCardapio?.pausedMainProducts || [],
                                        pausedStepOptions: liveAvailCardapio?.pausedStepOptions || [],
                                        pausedGroups: liveAvailCardapio?.pausedGroups || [],
                                        operatorProhibitedItems: operatorProhibitedItemsForTurn
                                    }
                                );
                                const pausedToolFields = matchedPausedForQuery.items.length > 0
                                    ? {
                                        indisponivel_agora_no_gastrofood: matchedPausedForQuery.names,
                                        itens_ou_acompanhamentos_indisponiveis_relacionados: matchedPausedForQuery.items
                                    }
                                    : {};

                                // 1. Busca semântica unificada (Produtos Pai + Subitens/Sabores/Acompanhamentos aninhados em cardapio_opcoes já filtrados ao vivo!)
                                const catalogSearch = searchCatalogAndSubitems({
                                    produtos: activeProducts,
                                    grupos: activeGroups,
                                    passosByProduto: passosMap,
                                    termo,
                                    limit: termo ? 25 : 200
                                });

                                // 2. Preserva expansão por sinônimos de categoria quando cliente busca por categoria ampla (ex: "bebidas", "marmita")
                                const searchNormalized = normalizeSearchText(termo);
                                const existingIds = new Set(catalogSearch.resultados.map(r => r.id));

                                if (searchNormalized) {
                                    const isMarmitaSearch = ['marmita', 'marmitas', 'marmitex', 'quentinha', 'quentinhas', 'almoco', 'almocos', 'refeicao', 'refeicoes', 'prato feito', 'pratos feitos', 'pf', 'comida', 'comida caseira', 'executivo', 'prato executivo', 'pratos', 'almocar'].some(syn => searchNormalized.includes(syn) || syn.includes(searchNormalized));
                                    const isBurgerSearch = ['hamburguer', 'hamburgueres', 'burger', 'burgers', 'lanche', 'lanches', 'sanduiche', 'sanduiches', 'artesanal', 'combo', 'combos'].some(syn => searchNormalized.includes(syn) || syn.includes(searchNormalized));
                                    const isDrinkSearch = ['bebida', 'bebidas', 'refrigerante', 'refrigerantes', 'refri', 'suco', 'sucos', 'cerveja', 'cervejas', 'agua', 'aguas', 'drink', 'drinks', 'chopp', 'coca', 'coca cola', 'coca zero', 'guarana', 'fanta', 'sprite', 'pepsi', 'lata', 'litro'].some(syn => searchNormalized.includes(syn) || syn.includes(searchNormalized));
                                    const isDessertSearch = ['sobremesa', 'sobremesas', 'doce', 'doces', 'acai', 'acais', 'sorvete', 'sorvetes', 'milk shake', 'milkshake', 'milkshakes'].some(syn => searchNormalized.includes(syn) || syn.includes(searchNormalized));
                                    const isPortionSearch = ['porcao', 'porcoes', 'petisco', 'petiscos', 'batata', 'fritas', 'mandioca', 'salame', 'frango a passarinho'].some(syn => searchNormalized.includes(syn) || syn.includes(searchNormalized));

                                    const categoryMatches = activeProducts.filter(p => {
                                        if (existingIds.has(p.id)) return false;
                                        const pName = normalizeSearchText(p.name);
                                        const pDesc = normalizeSearchText(p.description);
                                        const pGrupo = normalizeSearchText(gruposMap[p.grupo_id]);

                                        if (isMarmitaSearch && (pGrupo.includes('refeic') || pGrupo.includes('almoc') || pGrupo.includes('prato') || pDesc.includes('refeicao') || pDesc.includes('refeicoes') || pName.includes('feijoada') || pName.includes('marmit'))) return true;
                                        if (isBurgerSearch && (pGrupo.includes('lanch') || pGrupo.includes('burg') || pGrupo.includes('combo'))) return true;
                                        if (isDrinkSearch && (pGrupo.includes('bebid') || pGrupo.includes('suc') || pGrupo.includes('drink') || pGrupo.includes('refrig') || pName.includes('coca') || pName.includes('refrigerante') || pName.includes('guarana') || pName.includes('suco') || pName.includes('agua') || pName.includes('bebida'))) return true;
                                        if (isDessertSearch && (pGrupo.includes('sobremes') || pGrupo.includes('acai') || pGrupo.includes('milk'))) return true;
                                        if (isPortionSearch && (pGrupo.includes('porc') || pGrupo.includes('petisc'))) return true;
                                        return false;
                                    });

                                    for (const p of categoryMatches.slice(0, 20)) {
                                        const steps = passosMap.get(p.id) || [];
                                        const minDisplay = computeProductMinDisplayPrice(p, steps);
                                        catalogSearch.resultados.push({
                                            id: p.id,
                                            codigo: p.codigo || '',
                                            codigo_pdv: p.codigo_pdv || '',
                                            nome: p.name,
                                            categoria: gruposMap[p.grupo_id] || 'Outros',
                                            preco: Number(p.price || 0),
                                            preco_exibicao: minDisplay,
                                            preco_original: Number(p.preco_original ?? p.price ?? 0),
                                            preco_promocional: p.em_promocao === true ? Number(p.preco_promocional || 0) : null,
                                            em_promocao: p.em_promocao === true,
                                            preco_texto: buildGastrofoodPriceText(p, minDisplay),
                                            descricao: p.description ? String(p.description).slice(0, 180) : '',
                                            possui_passos: steps.length > 0,
                                            passos_resumo: steps.map(st => `${st.pergunta || st.sub_titulo}${(st.obrigatorio || st.qtd_min > 0) ? ' [OBRIGATÓRIO]' : ''}${st.qtd_free > 0 ? ` [${st.qtd_free} grátis]` : ''}`),
                                            subitens_correspondentes: []
                                        });
                                    }
                                }

                                const liveGroupEval = (!gastrofoodGroupAvailability && companySettings?.gfood_store_id)
                                    ? await fetchTenantGastrofoodGroupAvailability({
                                        storeId: companySettings.gfood_store_id,
                                        companySettings
                                    }).catch(() => null)
                                    : gastrofoodGroupAvailability;

                                const prodGroupById = new Map();
                                for (const p of activeProducts) {
                                    if (p?.id && p?.grupo_id) {
                                        prodGroupById.set(String(p.id), String(p.grupo_id).replace(/[{}]/g, '').trim().toLowerCase());
                                    }
                                }

                                const formattedProducts = catalogSearch.resultados.map(item => {
                                    const grpLower = prodGroupById.get(String(item.id)) || '';
                                    const grpEval = (grpLower && liveGroupEval?.byGroupId)
                                        ? liveGroupEval.byGroupId.get(grpLower)
                                        : null;
                                    const catAvailableNow = grpEval ? grpEval.availableNow : true;
                                    return {
                                        produto_id: item.id,
                                        codigo: item.codigo,
                                        codigo_pdv: item.codigo_pdv,
                                        categoria: item.categoria,
                                        categoria_disponivel_agora: catAvailableNow,
                                        ...(grpEval?.scheduleSummary ? { horario_categoria: grpEval.scheduleSummary } : {}),
                                        ...(!catAvailableNow && grpEval?.reason ? { motivo_indisponibilidade_categoria: grpEval.reason } : {}),
                                        nome: item.nome,
                                        descricao: item.descricao || 'Sem descrição',
                                        preco: item.preco_exibicao,
                                        preco_base: item.preco,
                                        preco_original: item.preco_original ?? item.preco,
                                        preco_promocional: item.preco_promocional ?? null,
                                        em_promocao: item.em_promocao === true,
                                        preco_texto: item.preco_texto,
                                        ...(livePriceVerifiedAt ? { verificado_ao_vivo: true, verificado_ao_vivo_em: livePriceVerifiedAt } : {}),
                                        possui_passos: item.possui_passos,
                                        passos_resumo: item.passos_resumo,
                                        subitens_correspondentes: item.subitens_correspondentes,
                                        link_produto: `${baseCardapioUrl}/produto/${item.id}`
                                    };
                                });

                                if (productsList.length === 0) {
                                    functionResult = { 
                                        origem: cache.origem,
                                        total_encontrados: 0,
                                        produtos: [],
                                        ...pausedToolFields,
                                        cardapio_em_atualizacao: true,
                                        orientacao: "O cardápio digital está temporariamente sendo atualizado no sistema. NÃO realize novas chamadas de busca de ferramentas nesta mesma mensagem. Informe com gentileza ao cliente que o cardápio está em atualização e envie o link oficial do cardápio digital."
                                    };
                                } else if (formattedProducts.length === 0 && catalogSearch.encontrados_como_sabores_ou_adicionais.length === 0) {
                                    const destaques = activeProducts.slice(0, 5).map(p => ({
                                        nome: p.name,
                                        preco: computeProductMinDisplayPrice(p, passosMap.get(p.id) || []),
                                        categoria: gruposMap[p.grupo_id] || 'Geral'
                                    }));
                                    if (matchedPausedForQuery.items.length > 0) {
                                        const activeMealAlts = collectActiveAccompanimentSampleNames({
                                            products: activeProducts,
                                            passosMap,
                                            limit: 10
                                        });
                                        functionResult = {
                                            origem: cache.origem,
                                            total_encontrados: 0,
                                            produtos: [],
                                            indisponivel_agora: true,
                                            ...pausedToolFields,
                                            ...(activeMealAlts.length > 0 ? { acompanhamentos_ativos_disponiveis_hoje: activeMealAlts } : {}),
                                            produtos_destaque: destaques,
                                            orientacao: `VERIFICADO AO VIVO NO GASTROFOOD: [${matchedPausedForQuery.names.join(', ')}] consta(m) como ESGOTADO(S)/PAUSADO(S) AGORA NO GASTROFOOD! É TERMINANTEMENTE PROIBIDO dizer "Temos sim" ou oferecer este(s) item(ns) com base na Base RAG ou histórico. Confirme imediatamente ao cliente com simpatia que infelizmente hoje estamos sem ${matchedPausedForQuery.names.join(' e ')}, e sugira apenas opções ativas${activeMealAlts.length > 0 ? ` (${activeMealAlts.join(', ')})` : ''}.`
                                        };
                                    } else {
                                        functionResult = { 
                                            origem: cache.origem,
                                            total_encontrados: 0,
                                            produtos: [],
                                            produtos_destaque: destaques,
                                            orientacao: "Nenhum produto nem subitem correspondente foi encontrado no cardápio para este termo. Responda ao cliente informando com educação que não dispomos dessa opção específica no momento e apresente alternativas reais."
                                        };
                                    }
                                } else {
                                    const unavailableCatsNow = Array.isArray(liveGroupEval?.unavailableNow)
                                        ? liveGroupEval.unavailableNow.map(u => ({
                                            categoria: u.name,
                                            horario_habitual: u.scheduleSummary,
                                            motivo: u.reason
                                        }))
                                        : [];
                                    const pausedWarningPrefix = matchedPausedForQuery.names.length > 0
                                        ? `🚫 ESGOTADO/PAUSADO AGORA NO GASTROFOOD: [${matchedPausedForQuery.names.join(', ')}] está(ão) INDISPONÍVEL(IS) hoje! JAMAIS diga que temos esses itens; ofereça apenas as opções ativas retornadas abaixo. `
                                        : '';
                                    functionResult = { 
                                        origem: cache.origem,
                                        total_encontrados: formattedProducts.length,
                                        ...(livePriceVerifiedAt ? { precos_verificados_ao_vivo_em: livePriceVerifiedAt, fonte_precos: 'GastroFood BnProduto ao vivo' } : {}),
                                        ...(unavailableCatsNow.length > 0 ? { categorias_encerradas_ou_pausadas_agora: unavailableCatsNow } : {}),
                                        ...pausedToolFields,
                                        encontrados_como_sabores_ou_adicionais: catalogSearch.encontrados_como_sabores_ou_adicionais,
                                        produtos: formattedProducts,
                                        orientacao_uso: pausedWarningPrefix +
                                            (formattedProducts.some(fp => fp.em_promocao === true)
                                            ? "PROMOÇÃO ATIVA: produtos com 'em_promocao: true' devem ser apresentados como 'De R$ <preco_original> por R$ <preco_promocional>' e cobrados pelo preço promocional. "
                                            : "") +
                                            (formattedProducts.some(fp => fp.categoria_disponivel_agora === false)
                                            ? "ATENÇÃO CRÍTICA: Produtos com 'categoria_disponivel_agora: false' pertencem a uma categoria cujo turno JÁ ENCERROU ou está PAUSADA na cozinha agora! NÃO ofereça nem monte pedido desses itens; informe o horário da categoria ('horario_categoria') e sugira imediatamente itens com 'categoria_disponivel_agora: true'. "
                                            : "") +
                                            (catalogSearch.encontrados_como_sabores_ou_adicionais.length > 0
                                                ? "IMPORTANTE: Se o cliente pediu um sabor/item aninhado (ex: Coca-Cola, Guaraná), ele está disponível dentro dos Produtos Pai listados em 'encontrados_como_sabores_ou_adicionais' e 'subitens_correspondentes'. Chame 'Consultar_adicionais_produto' no produto pai escolhido para confirmar as regras exatas!"
                                                : "Se o produto possuir 'possui_passos: true', chame 'Consultar_adicionais_produto' antes de fechar o preço ou confirmar que não há adicionais.")
                                    };
                                }
                            } catch (errCard) {
                                console.error('[AutomationWorker - Cardápio] Erro na busca de produtos:', errCard);
                                functionResult = { erro: `Erro ao processar cardápio: ${errCard.message}` };
                            }
                        }
                        else if (call.name === "Verificar_preco_promocao_ao_vivo") {
                            try {
                                const cacheLive = await getOrUpdateCardapioCache(tenantId, companySettings, botSettings, { db: dbClient });
                                const verification = await verifyGastrofoodLivePrice({
                                    companySettings,
                                    tenantId,
                                    catalogProducts: cacheLive?.produtos || [],
                                    produtoId: String(call.args?.produto_id || '').trim(),
                                    nomeProduto: String(call.args?.nome_produto || '').trim(),
                                    urlProduto: String(call.args?.url_produto || '').trim(),
                                    precoCitadoCliente: call.args?.preco_citado_cliente ?? null,
                                    logFn: logGastrofoodCall,
                                    defaultToken: GASTROFOOD_DEFAULT_TOKEN
                                });
                                // Atualiza imediatamente o overlay em memória de TODOS os caches do tenant com o resultado ao vivo
                                const recLive = gastrofoodCache.getPromotions(tenantId);
                                if (recLive) {
                                    reapplyKnownPromotionsToTenantCaches(tenantId, { promoMap: recLive.map, version: recLive.version, source: 'live_product' });
                                }
                                let liveLinkBase = String(domainCaps.effectiveLinkCardapio || '').replace(/\/+$/, '');
                                if (liveLinkBase && !liveLinkBase.includes('/loja/')) {
                                    const slugLive = (companySettings.slug || companyName || 'loja').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, '');
                                    if (slugLive) liveLinkBase = `${liveLinkBase}/loja/${slugLive}`;
                                }
                                functionResult = {
                                    ...verification,
                                    ...(verification.produto_id && liveLinkBase ? { link_produto: `${liveLinkBase}/produto/${verification.produto_id}` } : {})
                                };
                            } catch (errLivePrice) {
                                console.error('[AutomationWorker - Preço ao vivo] Erro na verificação de preço/promoção:', errLivePrice);
                                functionResult = {
                                    verificado: false,
                                    erro: `Falha na verificação ao vivo: ${errLivePrice.message}`,
                                    orientacao: 'NÃO afirme que conferiu no sistema. Informe com gentileza que vai confirmar o valor e ofereça o link oficial do produto.'
                                };
                            }
                        }
                        else if (call.name === "Consultar_adicionais_produto") {
                            const nomeProduto = String(call.args.nome_produto || call.args.termo_busca || call.args.acompanhamento || '').trim();
                            const produtoIdArg = String(call.args.produto_id || '').trim();
                            if (!nomeProduto && !produtoIdArg) {
                                functionResult = { erro: "O nome_produto ou produto_id é obrigatório para consultar os adicionais." };
                            } else {
                                try {
                                    console.log(`[AutomationWorker - Adicionais] Buscando adicionais de "${nomeProduto || produtoIdArg}"...`);
                                    
                                    const cache = await getOrUpdateCardapioCache(tenantId, companySettings, botSettings, { db: dbClient });
                                    if (!(cache.adicionais instanceof Map) || cache.adicionais.size === 0) {
                                        cache.adicionais = await loadTenantPassosMap(tenantId, { db: dbClient });
                                    }
                                    const addonAvailChallenge = inboundQuestionsAvailability || isCustomerAvailabilityChallenge(nomeProduto);
                                    const radarAdicionais = await evaluateTurnLiveCatalogAvailability({
                                        forceRefresh: addonAvailChallenge,
                                        cache
                                    });
                                    const liveAvailAddon = radarAdicionais.liveAvail;
                                    const productsList = cache.produtos || [];
                                    const passosMap = radarAdicionais.effectivePassosMap instanceof Map
                                        ? radarAdicionais.effectivePassosMap
                                        : (cache.adicionais instanceof Map ? cache.adicionais : new Map());

                                    let produto = null;
                                    let bestProdMatchScore = 0;
                                    if (produtoIdArg) {
                                        produto = productsList.find(p => p.id === produtoIdArg || p.codigo === produtoIdArg);
                                        if (produto) bestProdMatchScore = 1000;
                                    }
                                    if (!produto && nomeProduto) {
                                        const qNorm = normalizeSearchText(nomeProduto);
                                        // Prioriza match exato ou melhor correspondência em produtos válidos
                                        const scored = productsList
                                            .map(p => {
                                                const pNorm = normalizeSearchText(p.name);
                                                let s = 0;
                                                if (pNorm === qNorm) s = 1000;
                                                else if (pNorm.startsWith(qNorm) || qNorm.startsWith(pNorm)) s = 700;
                                                else if (pNorm.includes(qNorm)) s = 550;
                                                else if (qNorm.includes(pNorm) && pNorm.length >= 4) s = 450;
                                                if (s > 0 && shouldKeepCatalogProduct(p, passosMap.get(p.id) || [])) s += 100;
                                                return { p, s };
                                            })
                                            .filter(x => x.s > 0)
                                            .sort((a, b) => b.s - a.s);
                                        produto = scored[0]?.p || null;
                                        bestProdMatchScore = scored[0]?.s || 0;
                                    }

                                    const directPausedOptionMatch = (!produtoIdArg && nomeProduto)
                                        ? matchPausedCatalogItemsByQuery(nomeProduto, {
                                            pausedMainProducts: [],
                                            pausedStepOptions: liveAvailAddon?.pausedStepOptions || [],
                                            pausedGroups: [],
                                            operatorProhibitedItems: operatorProhibitedItemsForTurn
                                        })
                                        : { names: [], items: [], optionsOnly: [] };

                                    const inboundPausedOptionMatch = inboundQuestionsAvailability
                                        ? matchPausedCatalogItemsByQuery(textMessage, {
                                            pausedMainProducts: liveAvailAddon?.pausedMainProducts || [],
                                            pausedStepOptions: liveAvailAddon?.pausedStepOptions || [],
                                            pausedGroups: liveAvailAddon?.pausedGroups || [],
                                            operatorProhibitedItems: operatorProhibitedItemsForTurn
                                        })
                                        : { names: [], items: [] };

                                    // Suporte direto a busca por nome de acompanhamento (ex: Meire 13:25 "Hj não tem arroz com brócolis nem purê?" antes de escolher prato!)
                                    if ((!produto || bestProdMatchScore < 850) && directPausedOptionMatch.optionsOnly.length > 0) {
                                        const combinedNames = [...new Set([
                                            ...directPausedOptionMatch.names,
                                            ...inboundPausedOptionMatch.names
                                        ])];
                                        const combinedItems = [
                                            ...directPausedOptionMatch.items,
                                            ...inboundPausedOptionMatch.items.filter(
                                                (it) => !directPausedOptionMatch.items.some((d) => normalizeSearchText(d.nome) === normalizeSearchText(it.nome))
                                            )
                                        ];
                                        const activeMealSides = collectActiveAccompanimentSampleNames({
                                            products: productsList,
                                            passosMap,
                                            limit: 10
                                        });
                                        functionResult = {
                                            consulta_acompanhamento_direta: true,
                                            termo_consultado: nomeProduto,
                                            disponivel: false,
                                            indisponivel_agora: true,
                                            indisponivel_agora_no_gastrofood: combinedNames,
                                            itens_ou_acompanhamentos_indisponiveis_relacionados: combinedItems,
                                            ...(activeMealSides.length > 0 ? { acompanhamentos_ativos_disponiveis_hoje: activeMealSides } : {}),
                                            orientacao: `VERIFICADO AO VIVO NO GASTROFOOD: O(s) acompanhamento(s)/item(ns) [${combinedNames.join(', ')}] consta(m) como ESGOTADO(S)/PAUSADO(S) AGORA no sistema GastroFood (indisponivel_agora: true)! É TERMINANTEMENTE PROIBIDO dizer "Temos sim" ou oferecer este(s) item(ns). Confirme imediatamente ao cliente com simpatia que infelizmente hoje estamos sem ${combinedNames.join(' e ')}, e apresente apenas acompanhamentos ativos${activeMealSides.length > 0 ? `: ${activeMealSides.join(', ')}` : ''}.`
                                        };
                                    } else if (!produto) {
                                        const directActiveMatches = nomeProduto
                                            ? findActiveStepOptionMatchesByQuery(nomeProduto, { products: productsList, passosMap })
                                            : [];
                                        if (directActiveMatches.length > 0) {
                                            functionResult = {
                                                consulta_acompanhamento_direta: true,
                                                termo_consultado: nomeProduto,
                                                disponivel: true,
                                                indisponivel_agora: false,
                                                opcoes_ativas_encontradas: directActiveMatches,
                                                ...(inboundPausedOptionMatch.names.length > 0
                                                    ? {
                                                        indisponivel_agora_no_gastrofood: inboundPausedOptionMatch.names,
                                                        itens_ou_acompanhamentos_indisponiveis_relacionados: inboundPausedOptionMatch.items
                                                    }
                                                    : {}),
                                                orientacao: inboundPausedOptionMatch.names.length > 0
                                                    ? `O acompanhamento "${directActiveMatches[0].nome}" está DISPONÍVEL hoje, porém ATENÇÃO: [${inboundPausedOptionMatch.names.join(', ')}] está(ão) ESGOTADO(S)/PAUSADO(S) AGORA no GastroFood!`
                                                    : `O acompanhamento/opcional "${directActiveMatches[0].nome}" está DISPONÍVEL hoje nos produtos listados em 'opcoes_ativas_encontradas'.`
                                            };
                                        } else {
                                            functionResult = {
                                                erro: `Produto "${nomeProduto || produtoIdArg}" não localizado no cardápio.`,
                                                ...(inboundPausedOptionMatch.names.length > 0
                                                    ? {
                                                        indisponivel_agora: true,
                                                        indisponivel_agora_no_gastrofood: inboundPausedOptionMatch.names,
                                                        itens_ou_acompanhamentos_indisponiveis_relacionados: inboundPausedOptionMatch.items
                                                    }
                                                    : {})
                                            };
                                        }
                                    } else {
                                        const wantsLiveAddonPrice = call.args?.verificar_preco_ao_vivo === true || String(call.args?.verificar_preco_ao_vivo || '').toLowerCase() === 'true';
                                        let addonLiveVerifiedAt = null;
                                        if (wantsLiveAddonPrice && extractGastrofoodProductUuidFromUrlOrText(produto.id)) {
                                            const liveRefreshAddon = await refreshGastrofoodPromotionsLive(tenantId, companySettings, { productIds: [produto.id] });
                                            const recAddon = gastrofoodCache.getPromotions(tenantId);
                                            if (recAddon) applyGastrofoodPromotionOverlayToCache(cache, { promoMap: recAddon.map, version: recAddon.version, source: 'live_refresh' });
                                            if (liveRefreshAddon.productChecks.some(c => c?.ok)) addonLiveVerifiedAt = liveRefreshAddon.verifiedAt;
                                        }
                                        const buildPromoPriceFields = () => ({
                                            preco_base: Number(produto.price || 0),
                                            preco_original: Number(produto.preco_original ?? produto.price ?? 0),
                                            preco_promocional: produto.em_promocao === true ? Number(produto.preco_promocional || 0) : null,
                                            em_promocao: produto.em_promocao === true,
                                            preco_texto: buildGastrofoodPriceText(produto),
                                            ...(addonLiveVerifiedAt ? { verificado_ao_vivo: true, verificado_ao_vivo_em: addonLiveVerifiedAt } : {})
                                        });
                                        let passosAtivos = passosMap.get(produto.id);

                                        if (!passosAtivos || passosAtivos.length === 0) {
                                            console.log(`[AutomationWorker - Adicionais] Cache sem passos ativos para ${produto.name} (${produto.id}). Verificando BD...`);
                                            const { data: dbPassos, error: errPassos } = await dbClient
                                                .from('cardapio_passos')
                                                .select('*')
                                                .eq('produto_id', produto.id)
                                                .eq('tenant_id', tenantId)
                                                .order('ordem', { ascending: true });

                                            if (errPassos) throw errPassos;

                                            const realActivePassos = (dbPassos || []).filter(ps => ps.ativo !== false);
                                            const hasDummyConfirmedNoSteps = (dbPassos || []).some(ps => String(ps.id || '').startsWith('no_steps_') && ps.ativo === false);

                                            if (realActivePassos.length > 0) {
                                                const stepIds = realActivePassos.map(s => s.id);
                                                const { data: dbOpcoes, error: errOpcoes } = await dbClient
                                                    .from('cardapio_opcoes')
                                                    .select('*')
                                                    .eq('tenant_id', tenantId)
                                                    .in('passo_id', stepIds)
                                                    .order('ordem', { ascending: true });

                                                if (errOpcoes) throw errOpcoes;

                                                const opMap = new Map();
                                                const inactiveOpMap = new Map();
                                                (dbOpcoes || []).forEach(op => {
                                                    if (op.ativo === false) {
                                                        if (!inactiveOpMap.has(op.passo_id)) inactiveOpMap.set(op.passo_id, []);
                                                        inactiveOpMap.get(op.passo_id).push(op);
                                                        return;
                                                    }
                                                    if (!opMap.has(op.passo_id)) opMap.set(op.passo_id, []);
                                                    opMap.get(op.passo_id).push(op);
                                                });

                                                passosAtivos = realActivePassos.map(ps => ({
                                                    ...ps,
                                                    opcoes: opMap.get(ps.id) || [],
                                                    _inactiveOpcoes: inactiveOpMap.get(ps.id) || []
                                                }));
                                                if (cache.adicionais instanceof Map) {
                                                    cache.adicionais.set(produto.id, passosAtivos);
                                                }
                                                passosMap.set(produto.id, passosAtivos);
                                            } else if (!hasDummyConfirmedNoSteps && companySettings?.cardapio_json_url) {
                                                // FALLBACK JUST-IN-TIME NA API GASTROFOOD (ProdutoComPassos)
                                                console.log(`[AutomationWorker - Adicionais JIT] Consultando ProdutoComPassos ao vivo para ${produto.name} (${produto.id})...`);
                                                passosAtivos = await fetchAndPersistProductStepsJIT(tenantId, companySettings, produto, cache, { db: dbClient });
                                            } else {
                                                passosAtivos = [];
                                            }
                                        } else {
                                            console.log(`[AutomationWorker - Adicionais] Cache HIT para adicionais do produto ${produto.name} (${produto.id}): ${passosAtivos.length} passos.`);
                                        }

                                        // Validação de disponibilidade em tempo real dos complementos (produto_opcao_id) + produto pai via ValidateProductsByDisponibility (cache 60s)
                                        const customStepFetch =
                                            AutomationWorker._testStepDisponibilityFetchImpl ||
                                            companySettings?._stepDisponibilityFetchImpl ||
                                            null;
                                        const shouldRunStepDisponibilityCheck = Boolean(
                                            (companySettings?.gfood_store_id || companySettings?.cardapio_json_url || companySettings?.pedido_json_url || customStepFetch) &&
                                            !(
                                                process.env.NODE_TEST_CONTEXT &&
                                                !customStepFetch &&
                                                companySettings?._enableLiveDisponibilityInTests !== true &&
                                                globalThis.fetch === ORIGINAL_NATIVE_FETCH
                                            )
                                        );

                                        if (shouldRunStepDisponibilityCheck) {
                                            const targetUuids = collectStepProductUuidsForDisponibility(passosAtivos, produto.id);
                                            if (targetUuids.length > 0) {
                                                const disponibility = await filterAvailableGastrofoodProductIds({
                                                    storeId: companySettings?.gfood_store_id || '',
                                                    companySettings,
                                                    productIds: targetUuids,
                                                    ttlMs: 60_000,
                                                    fetchImpl: customStepFetch || globalThis.fetch
                                                });

                                                if (disponibility.ok) {
                                                    const cleanParentUuid = cleanGastrofoodUuid(String(produto.id || '').split('_')[0]);
                                                    if (cleanParentUuid && !disponibility.availableSet.has(cleanParentUuid)) {
                                                        produto.ativo = false;
                                                        produto._pausedByLiveDisponibility = true;
                                                        if (disponibility.fromLiveApi && tenantId) {
                                                            Promise.resolve(
                                                                dbClient
                                                                    .from('cardapio_produtos')
                                                                    .update({ ativo: false })
                                                                    .eq('tenant_id', tenantId)
                                                                    .eq('id', produto.id)
                                                            ).catch(() => {});
                                                        }
                                                    } else if (Array.isArray(passosAtivos) && passosAtivos.length > 0) {
                                                        const stepFilterRes = applyLiveDisponibilityToProductSteps(
                                                            passosAtivos,
                                                            disponibility.availableSet,
                                                            { mutate: true, restoreReactivated: Boolean(disponibility.fromLiveApi) }
                                                        );
                                                        passosAtivos = stepFilterRes.steps;
                                                        passosMap.set(produto.id, passosAtivos);

                                                        if (stepFilterRes.newlyUnavailableOptionUuids.length > 0 && tenantId) {
                                                            console.log(`[AutomationWorker - Adicionais LiveGuard] Ocultando complementos pausados em tempo real para "${produto.name}": ${stepFilterRes.newlyUnavailableOptionUuids.join(', ')}`);
                                                            Promise.resolve(
                                                                dbClient
                                                                    .from('cardapio_opcoes')
                                                                    .update({ ativo: false })
                                                                    .eq('tenant_id', tenantId)
                                                                    .in('produto_opcao_id', stepFilterRes.newlyUnavailableOptionUuids)
                                                            ).catch((healErr) => {
                                                                console.warn('[AutomationWorker - Adicionais LiveGuard] Aviso no self-heal de cardapio_opcoes:', healErr?.message || healErr);
                                                            });
                                                        }

                                                        // Se uma opção anteriormente inativa voltou a ficar ativa no ERP, re-sincroniza ProdutoComPassos (com cooldown de 5m)
                                                        if (
                                                            disponibility.fromLiveApi &&
                                                            stepFilterRes.reactivatedOptionUuids.length > 0 &&
                                                            companySettings?.cardapio_json_url
                                                        ) {
                                                            const cooldownKey = `${tenantId}:${produto.id}`;
                                                            const lastJitAt = productStepUnpauseJitCooldown.get(cooldownKey) || 0;
                                                            if (Date.now() - lastJitAt > 5 * 60 * 1000) {
                                                                productStepUnpauseJitCooldown.set(cooldownKey, Date.now());
                                                                try {
                                                                    const refreshedSteps = await fetchAndPersistProductStepsJIT(tenantId, companySettings, produto, cache, { db: dbClient });
                                                                    if (Array.isArray(refreshedSteps) && refreshedSteps.length > 0) {
                                                                        const rechecked = applyLiveDisponibilityToProductSteps(
                                                                            refreshedSteps,
                                                                            disponibility.availableSet,
                                                                            { mutate: true }
                                                                        );
                                                                        passosAtivos = rechecked.steps;
                                                                        passosMap.set(produto.id, passosAtivos);
                                                                    }
                                                                } catch (_) {}
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }

                                        // Aplica filtro de itens proibidos pelo operador na conversa atual (sem mutar cache global)
                                        if (operatorProhibitedItemsForTurn.length > 0 && Array.isArray(passosAtivos) && passosAtivos.length > 0) {
                                            passosAtivos = passosAtivos.map((st) => {
                                                const kept = [];
                                                const inact = Array.isArray(st._inactiveOpcoes) ? [...st._inactiveOpcoes] : [];
                                                for (const opt of (st.opcoes || [])) {
                                                    if (isItemProhibitedByOperator(opt?.descricao, operatorProhibitedItemsForTurn)) {
                                                        inact.push({ ...opt, ativo: false, _blockedByOperator: true });
                                                    } else {
                                                        kept.push(opt);
                                                    }
                                                }
                                                return { ...st, opcoes: kept, _inactiveOpcoes: inact };
                                            });
                                        }

                                        const pausedNamesOnThisDish = [];
                                        const seenPausedDishOpt = new Set();
                                        for (const st of (Array.isArray(passosAtivos) ? passosAtivos : [])) {
                                            for (const inactOpt of (st?._inactiveOpcoes || [])) {
                                                const dName = String(inactOpt?.descricao || '').trim();
                                                const dNorm = normalizeSearchText(dName);
                                                if (dName && !seenPausedDishOpt.has(dNorm)) {
                                                    seenPausedDishOpt.add(dNorm);
                                                    pausedNamesOnThisDish.push(dName);
                                                }
                                            }
                                        }
                                        for (const opProhib of operatorProhibitedItemsForTurn) {
                                            const pNorm = normalizeSearchText(opProhib);
                                            if (opProhib && !seenPausedDishOpt.has(pNorm)) {
                                                seenPausedDishOpt.add(pNorm);
                                                pausedNamesOnThisDish.push(opProhib);
                                            }
                                        }

                                        const parentGrp = (cache.grupos || []).find(g => String(g.id) === String(produto.grupo_id)) || null;
                                        const parentGrpUuid = cleanGastrofoodUuid(produto.grupo_id || '');
                                        const parentGroupPausedLive = Boolean(
                                            parentGrpUuid &&
                                            liveAvailAddon &&
                                            !liveAvailAddon.groupDegraded &&
                                            liveAvailAddon.checkedGroupSet?.has(parentGrpUuid) &&
                                            !liveAvailAddon.availableGroupSet.has(parentGrpUuid)
                                        );
                                        const parentProdBlockedByOperator = isItemProhibitedByOperator(produto.name, operatorProhibitedItemsForTurn);

                                        if (!shouldKeepCatalogProduct(produto, passosAtivos, parentGrp) || parentGroupPausedLive || parentProdBlockedByOperator) {
                                            functionResult = {
                                                produto_id: produto.id,
                                                codigo: produto.codigo || '',
                                                produto_nome: produto.name,
                                                disponivel: false,
                                                indisponivel_agora: true,
                                                produto_indisponivel: true,
                                                orientacao: `ATENÇÃO: O produto "${produto.name}" está PAUSADO ou INDISPONÍVEL para delivery no GastroFood neste momento. NÃO ofereça nem adicione este produto ao pedido; informe cordialmente o cliente e sugira alternativas ativas do cardápio.`
                                            };
                                        } else if (!passosAtivos || passosAtivos.length === 0) {
                                            functionResult = { 
                                                produto_id: produto.id,
                                                codigo: produto.codigo || '',
                                                produto_nome: produto.name,
                                                disponivel: true,
                                                possui_passos: false,
                                                ...buildPromoPriceFields(),
                                                mensagem: "Este produto realmente não possui adicionais ou passos obrigatórios no sistema GastroFood. Prossiga normalmente." 
                                            };
                                        } else {
                                            const formatted = formatStepsForAITool(produto, passosAtivos);
                                            functionResult = {
                                                ...formatted,
                                                ...buildPromoPriceFields(),
                                                disponivel: true,
                                                produto_nome: produto.name,
                                                passos_adicionais: formatted.passos,
                                                ...(pausedNamesOnThisDish.length > 0
                                                    ? {
                                                        opcoes_indisponiveis_pausadas_agora: pausedNamesOnThisDish,
                                                        alerta_opcoes_indisponiveis: `🚫 ATENÇÃO: Os seguintes acompanhamentos/opcionais deste prato estão ESGOTADOS/PAUSADOS AGORA no GastroFood e JAMAIS podem ser oferecidos nem incluídos no pedido (mesmo que constem no RAG): ${pausedNamesOnThisDish.join(', ')}. Ofereça APENAS os itens presentes em 'passos_adicionais'.`
                                                    }
                                                    : {}),
                                                ...(inboundPausedOptionMatch.names.length > 0
                                                    ? {
                                                        acompanhamento_perguntado_indisponivel_agora: true,
                                                        indisponivel_agora_no_gastrofood: inboundPausedOptionMatch.names
                                                    }
                                                    : {})
                                            };
                                        }
                                    }
                                } catch (errAdd) {
                                    console.error('[AutomationWorker - Adicionais] Erro ao buscar adicionais:', errAdd);
                                    functionResult = { erro: `Erro ao buscar opcionais: ${errAdd.message}` };
                                }
                            }
                        }
                        else if (call.name === "Consultar_catalogo_totem") {
                            try {
                                const baseUrl = domainCaps.totemSiteUrl || resolveTotemSiteBaseUrl(companySettings, botSettings);
                                functionResult = await getCatalogSummary({
                                    baseUrl,
                                    filtroModelo: call.args?.filtro_modelo || ''
                                });
                            } catch (errTotemCat) {
                                functionResult = { ok: false, liveVerified: false, erro: `Erro ao consultar catálogo Totem Pro: ${errTotemCat.message}` };
                            }
                            totemLedger.recordToolResult(call.name, functionResult);
                        }
                        else if (call.name === "Calcular_frete_totem") {
                            try {
                                const baseUrl = domainCaps.totemSiteUrl || resolveTotemSiteBaseUrl(companySettings, botSettings);
                                functionResult = await quoteShipping({
                                    baseUrl,
                                    cep: call.args?.cep,
                                    modelQuery: call.args?.modelo || 'parede',
                                    quantity: call.args?.quantidade || 1
                                });
                            } catch (errTotemShip) {
                                functionResult = { ok: false, liveVerified: false, erro: `Erro ao calcular frete Totem Pro: ${errTotemShip.message}` };
                            }
                            totemLedger.recordToolResult(call.name, functionResult);
                        }
                        else if (call.name === "Gerar_configuracao_totem") {
                            try {
                                const baseUrl = domainCaps.totemSiteUrl || resolveTotemSiteBaseUrl(companySettings, botSettings);
                                const apiKey = resolveTotemApiKey(companySettings, botSettings);
                                functionResult = await quoteTotemAndShare({
                                    baseUrl,
                                    apiKey,
                                    modelQuery: call.args?.modelo || 'parede',
                                    colorQuery: call.args?.cor || 'branco',
                                    purchaseMode: call.args?.modalidade || null,
                                    monitorQuery: call.args?.kit_ou_monitor || '',
                                    cutoutMonitorQuery: call.args?.monitor_para_recorte || '',
                                    removedKitItemIds: call.args?.itens_removidos_do_kit || [],
                                    printerQuery: call.args?.impressora || '',
                                    readerQuery: call.args?.leitor || '',
                                    includeAssemblyService: Boolean(call.args?.incluir_montagem),
                                    quantity: call.args?.quantidade || 1,
                                    cep: call.args?.cep || '',
                                    couponCode: call.args?.cupom || '',
                                    title: call.args?.titulo || ''
                                });
                            } catch (errTotemQuote) {
                                functionResult = { ok: false, liveVerified: false, erro: `Erro ao gerar configuração Totem Pro: ${errTotemQuote.message}` };
                            }
                            totemLedger.recordToolResult(call.name, functionResult);
                        }
                        else if (call.name === "Criar_pedido_totem") {
                            if (periodNotice.isActive && periodNotice.blockOrders !== false) {
                                functionResult = {
                                    ok: false,
                                    sucesso: false,
                                    liveVerified: false,
                                    bloqueado_loja_fechada: true,
                                    bloqueado_recesso_programado: true,
                                    titulo_periodo: periodNotice.title,
                                    mensagem_loja: periodNotice.message,
                                    proxima_abertura: periodNotice.formattedEndBr,
                                    orientacao: `BLOQUEIO DE PAUSA / RECESSO PROGRAMADO (${periodNotice.title}): O faturamento e lançamento imediato de pedidos estão pausados até ${periodNotice.formattedEndBr}. Você pode tirar dúvidas técnicas e enviar configurações/orçamentos informativos, avisando que os pedidos retornam em ${periodNotice.formattedEndBr}.`
                                };
                                totemLedger.recordToolResult(call.name, functionResult);
                            } else {
                            try {
                                const baseUrl = domainCaps.totemSiteUrl || resolveTotemSiteBaseUrl(companySettings, botSettings);
                                const apiKey = resolveTotemApiKey(companySettings, botSettings);
                                const created = await createTotemOrder({
                                    baseUrl,
                                    apiKey,
                                    payload: {
                                        ...call.args,
                                        cpf_cnpj: call.args?.cnpj || call.args?.cpf_cnpj || '',
                                        whatsapp: call.args?.whatsapp || contactInfo?.phone || ''
                                    }
                                });
                                functionResult = created;
                                if (created?.ok && conversationId && created.orderId) {
                                    closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                                    const { data: convMeta } = await supabase
                                        .from('conversations')
                                        .select('metadata')
                                        .eq('id', conversationId)
                                        .maybeSingle();
                                    const prevMeta = (convMeta?.metadata && typeof convMeta.metadata === 'object') ? convMeta.metadata : {};
                                    await supabase.from('conversations').update({
                                        metadata: {
                                            ...prevMeta,
                                            lastTotemOrderId: created.orderId,
                                            lastTotemOrderNumber: created.orderNumber,
                                            lastTotemTrackingUrl: created.trackingUrl
                                        }
                                    }).eq('id', conversationId);
                                }
                            } catch (errTotemOrder) {
                                functionResult = { ok: false, liveVerified: false, erro: `Erro ao lançar pedido Totem Pro: ${errTotemOrder.message}` };
                            }
                            totemLedger.recordToolResult(call.name, functionResult);
                            }
                        }
                        else if (call.name === "Consultar_pedido_totem") {
                            try {
                                const baseUrl = domainCaps.totemSiteUrl || resolveTotemSiteBaseUrl(companySettings, botSettings);
                                const apiKey = resolveTotemApiKey(companySettings, botSettings);
                                let fallbackOrderId = call.args?.numero_pedido || '';
                                let fallbackToken = call.args?.token || '';
                                if (!fallbackOrderId && conversationId) {
                                    const { data: convMeta } = await supabase
                                        .from('conversations')
                                        .select('metadata')
                                        .eq('id', conversationId)
                                        .maybeSingle();
                                    fallbackOrderId = convMeta?.metadata?.lastTotemOrderId || convMeta?.metadata?.lastTotemOrderNumber || '';
                                    if (!fallbackToken && convMeta?.metadata?.lastTotemTrackingUrl) {
                                        try {
                                            fallbackToken = new URL(convMeta.metadata.lastTotemTrackingUrl).searchParams.get('token') || '';
                                        } catch {}
                                    }
                                }
                                functionResult = await lookupTotemOrderStatus({
                                    baseUrl,
                                    apiKey,
                                    query: call.args?.numero_pedido || '',
                                    orderId: fallbackOrderId,
                                    orderNumber: call.args?.numero_pedido || '',
                                    whatsapp: call.args?.whatsapp || contactInfo?.phone || '',
                                    document: call.args?.cnpj || call.args?.cpf_cnpj || '',
                                    email: call.args?.email || '',
                                    token: fallbackToken
                                });
                            } catch (errTotemLookup) {
                                functionResult = { ok: false, liveVerified: false, erro: `Erro ao consultar pedido Totem Pro: ${errTotemLookup.message}` };
                            }
                            totemLedger.recordToolResult(call.name, functionResult);
                        }
                        else if (call.name === "Pre_cadastrar_cliente_totem") {
                            try {
                                const baseUrl = domainCaps.totemSiteUrl || resolveTotemSiteBaseUrl(companySettings, botSettings);
                                const apiKey = resolveTotemApiKey(companySettings, botSettings);
                                functionResult = await upsertTotemCustomer({
                                    baseUrl,
                                    apiKey,
                                    cliente: {
                                        nome: call.args?.nome || contactInfo?.name || '',
                                        cpf_cnpj: call.args?.cnpj || call.args?.cpf_cnpj || '',
                                        email: call.args?.email || '',
                                        whatsapp: call.args?.whatsapp || contactInfo?.phone || ''
                                    },
                                    endereco: (call.args?.cep || call.args?.rua || call.args?.cidade) ? {
                                        cep: call.args?.cep || '',
                                        rua: call.args?.rua || '',
                                        numero: call.args?.numero || '',
                                        complemento: call.args?.complemento || '',
                                        bairro: call.args?.bairro || '',
                                        cidade: call.args?.cidade || '',
                                        estado: call.args?.estado || ''
                                    } : null,
                                    cep: call.args?.cep || ''
                                });
                            } catch (errCustUpsert) {
                                functionResult = { ok: false, liveVerified: false, erro: `Erro ao pré-cadastrar cliente Totem Pro: ${errCustUpsert.message}` };
                            }
                        }
                        else if (call.name === "Criar_carrinho_pronto_totem") {
                            try {
                                const baseUrl = domainCaps.totemSiteUrl || resolveTotemSiteBaseUrl(companySettings, botSettings);
                                const apiKey = resolveTotemApiKey(companySettings, botSettings);
                                const docArgCart = call.args?.cnpj || call.args?.cpf_cnpj || '';
                                const hasCustFields = Boolean(call.args?.nome || docArgCart || call.args?.email);
                                functionResult = await createSharedCartTotem({
                                    baseUrl,
                                    apiKey,
                                    itens: call.args?.itens,
                                    cep: call.args?.cep || '',
                                    cupom: call.args?.cupom || '',
                                    titulo: call.args?.titulo || '',
                                    metodo_pagamento: call.args?.metodo_pagamento || null,
                                    observacoes: call.args?.observacoes || '',
                                    cliente: hasCustFields ? {
                                        nome: call.args?.nome || contactInfo?.name || '',
                                        cpf_cnpj: docArgCart,
                                        email: call.args?.email || '',
                                        whatsapp: call.args?.whatsapp || contactInfo?.phone || ''
                                    } : null,
                                    endereco: (call.args?.cep || call.args?.rua || call.args?.cidade) ? {
                                        cep: call.args?.cep || '',
                                        rua: call.args?.rua || '',
                                        numero: call.args?.numero || '',
                                        complemento: call.args?.complemento || '',
                                        bairro: call.args?.bairro || '',
                                        cidade: call.args?.cidade || '',
                                        estado: call.args?.estado || ''
                                    } : null
                                });
                            } catch (errCart) {
                                functionResult = { ok: false, liveVerified: false, erro: `Erro ao criar carrinho pronto Totem Pro: ${errCart.message}` };
                            }
                            totemLedger.recordToolResult(call.name, functionResult);
                        }
                        else if (call.name === "Enviar_orcamento_pdf_totem") {
                            try {
                                const baseUrl = domainCaps.totemSiteUrl || resolveTotemSiteBaseUrl(companySettings, botSettings);
                                const apiKey = resolveTotemApiKey(companySettings, botSettings);
                                const docArgPdf = call.args?.cnpj || call.args?.cpf_cnpj || '';
                                const verifiedCart = await createSharedCartTotem({
                                    baseUrl,
                                    apiKey,
                                    itens: call.args?.itens,
                                    cep: call.args?.cep || '',
                                    cupom: call.args?.cupom || '',
                                    titulo: call.args?.titulo || 'Orçamento Oficial Totem Pro',
                                    observacoes: call.args?.observacoes || '',
                                    cliente: (call.args?.nome || docArgPdf || call.args?.email) ? {
                                        nome: call.args?.nome || contactInfo?.name || '',
                                        cpf_cnpj: docArgPdf,
                                        email: call.args?.email || '',
                                        whatsapp: call.args?.whatsapp || contactInfo?.phone || ''
                                    } : null,
                                    endereco: (call.args?.cep || call.args?.cidade) ? {
                                        cep: call.args?.cep || '',
                                        cidade: call.args?.cidade || '',
                                        estado: call.args?.estado || ''
                                    } : null
                                });

                                if (!verifiedCart?.ok || verifiedCart.liveVerified === false) {
                                    functionResult = verifiedCart || { ok: false, liveVerified: false, erro: 'Falha ao validar valores para o PDF.' };
                                } else {
                                    const refCode = verifiedCart.shareCode || `${Date.now().toString(36).toUpperCase().slice(-5)}`;
                                    const fileName = `Orcamento-TotemPro-${refCode}.pdf`;
                                    const pdfBuffer = await generateTotemQuotePdfBuffer({
                                        quoteNumber: `ORC-${refCode}`,
                                        title: call.args?.titulo || verifiedCart.title || 'Orçamento Oficial Totem Pro',
                                        companyName: vars?.nomeIa || companyName || 'X-Point Soluções — Totem Pro',
                                        companyCnpj: companySettings?.cnpj || '',
                                        siteUrl: baseUrl,
                                        shareUrl: verifiedCart.shareUrl || '',
                                        shareCode: verifiedCart.shareCode || '',
                                        customer: {
                                            name: call.args?.nome || contactInfo?.name || '',
                                            document: docArgPdf,
                                            whatsapp: call.args?.whatsapp || contactInfo?.phone || '',
                                            email: call.args?.email || ''
                                        },
                                        deliveryAddress: (call.args?.cep || call.args?.cidade) ? {
                                            cep: call.args?.cep || '',
                                            cidade: call.args?.cidade || '',
                                            city: call.args?.cidade || '',
                                            state: call.args?.estado || ''
                                        } : null,
                                        items: verifiedCart.items || [],
                                        selectedShipping: verifiedCart.selectedShipping || null,
                                        shippingQuotes: verifiedCart.shippingQuotes || [],
                                        pricing: verifiedCart.pricing || {},
                                        appliedCoupon: verifiedCart.appliedCoupon || null,
                                        notes: call.args?.observacoes || ''
                                    });

                                    let realtimeClient = null;
                                    try { realtimeClient = (await import('../realtime-publisher/index.js')).default; } catch (_) {}

                                    const dispatchRes = await dispatchTotemQuotePdfOnWhatsapp({
                                        sock,
                                        supabase,
                                        realtime: realtimeClient,
                                        tenantId,
                                        instanceId,
                                        conversationId,
                                        jid,
                                        botSettings,
                                        pdfBuffer,
                                        fileName,
                                        caption: `Segue o seu Orçamento Oficial Totem Pro (${verifiedCart.pricing?.totalPixWithShippingFormatted || verifiedCart.pricing?.subtotalPixFormatted} no PIX)!`
                                    });

                                    functionResult = {
                                        ...verifiedCart,
                                        pdfGenerated: true,
                                        sentToWhatsapp: dispatchRes.sentToWhatsapp,
                                        fileName: dispatchRes.fileName,
                                        mediaUrl: dispatchRes.mediaUrl,
                                        liveVerified: true
                                    };
                                }
                            } catch (errPdfQuote) {
                                functionResult = { ok: false, liveVerified: false, erro: `Erro ao gerar/enviar orçamento PDF Totem Pro: ${errPdfQuote.message}` };
                            }
                            totemLedger.recordToolResult(call.name, functionResult);
                        }
                else {
                    functionResult = { erro: "Ferramenta desconhecida" };
                }

                return functionResult;
            };

            // Executa com Function Calling Loop (role: 'model' + role: 'user' para functionResponse)
            let ragHallucinationRetryCount = 0;
            let pausedCatalogGuardRetryCount = 0;
            const collectActiveCatalogNamesForGuard = () => {
                const prods = Array.isArray(turnCatalogCacheRef?.produtos)
                    ? turnCatalogCacheRef.produtos.filter((p) => p && p.ativo !== false).map((p) => p.name).filter(Boolean)
                    : [];
                const opts = [];
                if (turnCatalogCacheRef?.adicionais instanceof Map) {
                    for (const steps of turnCatalogCacheRef.adicionais.values()) {
                        for (const st of (Array.isArray(steps) ? steps : [])) {
                            for (const o of (st?.opcoes || [])) {
                                if (o?.ativo !== false && o?.descricao) opts.push(o.descricao);
                            }
                        }
                    }
                }
                return {
                    activeProductNames: prods,
                    activeOptionNames: [...new Set(opts)]
                };
            };
            while (keepLooping && loopCount < MAX_LOOPS) {
                loopCount++;
                try {
                    const { result } = await executeGenerateContentWithModelFallback({
                        genAI: activeGenAI,
                        primaryModel: model,
                        modelConfig,
                        contents: conversationContents,
                        operationPrefix: `model.generateContent (Iteração ${loopCount})`,
                        primaryMaxRetries: 2,
                        fallbackMaxRetries: 3,
                        fallbackModelName: 'gemini-2.5-flash'
                    });
                    const response = result.response;
                    const candidateParts = response?.candidates?.[0]?.content?.parts || [];
                    const calls = response.functionCalls();

                    if (calls && calls.length > 0) {
                        // Preserva integralmente os parts originais do modelo (incluindo thoughtSignature do Gemini 3.8)
                        conversationContents.push({
                            role: 'model',
                            parts: candidateParts.length > 0
                                ? candidateParts
                                : calls.map((c) => ({
                                    functionCall: {
                                        name: c.name,
                                        args: c.args || {},
                                        ...(c.id ? { id: c.id } : {})
                                    }
                                }))
                        });

                        const functionResponseParts = [];
                        currentBatchToolNames = calls.map((c) => c?.name).filter(Boolean);
                        for (const call of calls) {
                            const callSignature = `${call.name}:${JSON.stringify(call.args || {})}`;
                            console.log(`[AutomationWorker] AI quer chamar a tool: ${call.name} (Loop ${loopCount}/${MAX_LOOPS})`);
                            toolExecutionHistory.push({
                                step: loopCount,
                                toolName: call.name,
                                args: call.args
                            });

                            const functionResult = await executeSingleToolCall(call, callSignature);

                            if (toolExecutionHistory.length > 0) {
                                toolExecutionHistory[toolExecutionHistory.length - 1].result = functionResult;
                            }
                            if (
                                call.name === 'Enviar_pedido_gastrofood' &&
                                functionResult?.bloqueado_item_indisponivel === true &&
                                Array.isArray(functionResult?.itens_indisponiveis)
                            ) {
                                sessionOrderContext.lastBlockedUnavailableItems = [...functionResult.itens_indisponiveis];
                            }
                            sessionOrderContext.toolExecutionHistory = toolExecutionHistory;

                            functionResponseParts.push({
                                functionResponse: {
                                    name: call.name,
                                    ...(call.id ? { id: call.id } : {}),
                                    response: functionResult
                                }
                            });
                        }

                        // Regra estrita da Gemini 3.8 API: functionResponse DEVE ser enviado no turno role: 'user'
                        conversationContents.push({
                            role: 'user',
                            parts: functionResponseParts
                        });
                    } else {
                        // Sem tools a chamar, extrai texto final
                        finalResponseText = response.text();
                        if (domainCaps.allowTotemProTools && finalResponseText) {
                            const authorizedRecurringPlanCents = extractMonetaryAmountsFromText(
                                String(companySettings?.pricingPlans || '')
                            ).map((m) => m.cents);
                            const fwCheck = validateTotemResponseAgainstLedger({
                                text: finalResponseText,
                                ledger: totemLedger,
                                authorizedRecurringPlanCents,
                                domainCaps,
                                botSettings
                            });
                            if (!fwCheck.ok && totemFirewallRetryCount < 2 && loopCount < MAX_LOOPS) {
                                totemFirewallRetryCount += 1;
                                const violationSummary = fwCheck.violations.map((v) => v.detail).join(' | ');
                                console.warn(`[TotemPriceFirewall] Resposta bloqueada na tentativa #${totemFirewallRetryCount} (conversa ${conversationId}): ${violationSummary}`);
                                conversationContents.push({
                                    role: 'model',
                                    parts: candidateParts.length > 0 ? candidateParts : [{ text: finalResponseText }]
                                });
                                conversationContents.push({
                                    role: 'user',
                                    parts: [{
                                        text: `[BLOQUEIO DE SEGURANÇA DO SISTEMA — TRAVA FAIL-CLOSED DE PREÇO E PIX (Tentativa ${totemFirewallRetryCount}/2)]: Sua resposta anterior foi interceptada por conter: ${violationSummary}\nREGRAS INEGOCIÁVEIS:\n1) Se precisa citar QUALQUER valor em R$, CHAME AGORA 'Consultar_catalogo_totem', 'Gerar_configuracao_totem' ou 'Criar_carrinho_pronto_totem' ao vivo e use APENAS os números exatos retornados pela ferramenta.\n2) NUNCA divulgue chave PIX estática (UUID, CNPJ, Cora, e-mail) — código PIX só via 'Criar_pedido_totem' ou 'Consultar_pedido_totem'. Mas citar "PIX: R$ X,XX" com valor validado pela API é permitido.\n3) NUNCA mande o cliente entrar no site para conferir se o preço está certo! Em vez disso, dê a resposta validada por aqui ou gere o carrinho pronto / orçamento PDF.\n4) Lembre: "Apenas Gabinete" é só furação CNC grátis (+R$0, sem tela). "Gabinete + Kit" vai DESMONTADO por padrão (+R$ 999 se quiser montado de fábrica).`
                                    }]
                                });
                                continue;
                            }
                        }
                        if (finalResponseText && ragHallucinationRetryCount < 1 && loopCount < MAX_LOOPS) {
                            const ragAuditCheck = auditRagGroundingAndHallucination({
                                semanticMatches,
                                responseText: finalResponseText,
                                queryText: expandedQueryText || textMessage,
                                toolExecutionHistory,
                                companySettings,
                                systemAuthorizedInstallments: domainCaps.allowTotemProTools ? [10] : []
                            });
                            if (ragAuditCheck.hasContradiction && ragAuditCheck.correctionDirective) {
                                ragHallucinationRetryCount += 1;
                                console.warn(`[RagAntiHallucination] Extrapolação/contradição interceptada antes do envio (conversa ${conversationId}):`, JSON.stringify(ragAuditCheck.violations));
                                conversationContents.push({
                                    role: 'model',
                                    parts: candidateParts.length > 0 ? candidateParts : [{ text: finalResponseText }]
                                });
                                conversationContents.push({
                                    role: 'user',
                                    parts: [{ text: ragAuditCheck.correctionDirective }]
                                });
                                continue;
                            }
                        }
                        const orderAlreadyLaunchedInTurn = toolExecutionHistory.some(
                            (t) => t.toolName === 'Enviar_pedido_gastrofood' && t.result?.sucesso === true
                        );
                        if (
                            finalResponseText &&
                            !orderAlreadyLaunchedInTurn &&
                            pausedCatalogGuardRetryCount < 1 &&
                            loopCount < MAX_LOOPS &&
                            !isCourierOperationalMode &&
                            !domainCaps.isExplicitNonFoodCategory &&
                            !domainCaps.allowTotemProTools &&
                            (turnLiveCatalogAvailability || operatorProhibitedItemsForTurn.length > 0)
                        ) {
                            const { activeProductNames, activeOptionNames } = collectActiveCatalogNamesForGuard();
                            const pausedLeak = inspectResponseForPausedCatalogLeak({
                                responseText: finalResponseText,
                                inboundText: textMessage,
                                pausedMainProducts: turnLiveCatalogAvailability?.pausedMainProducts || [],
                                pausedStepOptions: turnLiveCatalogAvailability?.pausedStepOptions || [],
                                operatorProhibitedItems: operatorProhibitedItemsForTurn,
                                activeProductNames,
                                activeOptionNames
                            });
                            if (!pausedLeak.ok && pausedLeak.leakedItems.length > 0) {
                                pausedCatalogGuardRetryCount += 1;
                                const activeAltsHint = collectActiveAccompanimentSampleNames({
                                    products: turnCatalogCacheRef?.produtos || [],
                                    passosMap: turnCatalogCacheRef?.adicionais instanceof Map ? turnCatalogCacheRef.adicionais : null,
                                    limit: 10
                                });
                                console.warn(`[AutomationWorker - AntiPausedItemGuard] Item pausado/proibido interceptado antes do envio (conversa ${conversationId}): ${pausedLeak.leakedItems.join(', ')}`);
                                conversationContents.push({
                                    role: 'model',
                                    parts: candidateParts.length > 0 ? candidateParts : [{ text: finalResponseText }]
                                });
                                conversationContents.push({
                                    role: 'user',
                                    parts: [{
                                        text:
                                            `[BLOQUEIO SOBERANO DO RADAR AO VIVO GASTROFOOD — ITEM PAUSADO/INDISPONÍVEL DETECTADO NA SUA RESPOSTA]:\n` +
                                            `Sua resposta anterior ofereceu, confirmou disponibilidade ou incluiu no Resumo do Pedido o(s) seguinte(s) item(ns) que estão ESGOTADOS/PAUSADOS AGORA no GastroFood (ou bloqueados pelo operador): **${pausedLeak.leakedItems.join(', ')}**.\n` +
                                            `REESCREVA SUA RESPOSTA IMEDIATAMENTE CUMPRINDO ESTAS REGRAS INEGOCIÁVEIS:\n` +
                                            `1) É TERMINANTEMENTE PROIBIDO dizer "Temos sim", sugerir como opção ou manter ${pausedLeak.leakedItems.join(', ')} em qualquer Resumo do Pedido!\n` +
                                            `2) Informe com simpatia e transparência que infelizmente ${pausedLeak.leakedItems.join(' / ')} está indisponível/esgotado hoje no sistema.\n` +
                                            `3) Ofereça ou peça para o cliente escolher APENAS entre opções ativas confirmadas${activeAltsHint.length > 0 ? ` (${activeAltsHint.join(', ')})` : ''} antes de fechar o resumo!`
                                    }]
                                });
                                continue;
                            }
                        }
                        keepLooping = false;
                    }
                } catch (loopError) {
                    const errMsg = loopError?.message || String(loopError);
                    const errStatus = loopError?.status || loopError?.response?.status || 'N/A';
                    const errName = loopError?.name || loopError?.constructor?.name || 'UnknownError';
                    
                    if (errMsg.includes('PROHIBITED_CONTENT')) {
                        console.warn(`[AutomationWorker] O processamento da conversa ${conversationId} foi bloqueado pela API do Gemini devido a conteúdo proibido (PROHIBITED_CONTENT). Mensagem do cliente: "${textMessage}"`);
                        finalResponseText = "Desculpe, não posso responder a essa pergunta devido às diretrizes de segurança de conteúdo do sistema.";
                        usedContingencyFallback = true;
                    } else if (errMsg.includes('401') || errMsg.includes('Unauthorized') || errMsg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') || errMsg.includes('UNAUTHENTICATED') || errMsg.includes('API_KEY_INVALID') || errMsg.includes('API_KEY_SERVICE_BLOCKED') || errMsg.includes('API key not valid') || errMsg.includes('403') || errMsg.includes('PERMISSION_DENIED') || errMsg.includes('leaked')) {
                        const decryptedTenantKey = tenantApiKey ? decryptGeminiKey(tenantApiKey) : '';
                        const usedKey = activeGenAI?._apiKey || decryptedTenantKey || decryptGeminiKey(process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY || '');
                        if (usedKey) blacklistGeminiKey(usedKey, errMsg.slice(0, 100));
                        if (decryptedTenantKey) blacklistGeminiKey(decryptedTenantKey, errMsg.slice(0, 100));
                        this.genAI = this.getGenAI();
                        const fallbackGenAI = this.getGenAI();
                        if (fallbackGenAI && fallbackGenAI !== activeGenAI && loopCount < MAX_LOOPS) {
                            console.info(`[AutomationWorker] Chave personalizada falhou para o tenant ${tenantId}; alternando automaticamente para a chave global do servidor no mesmo turno.`);
                            activeGenAI = fallbackGenAI;
                            model = activeGenAI.getGenerativeModel(modelConfig);
                            continue;
                        }
                        const now = Date.now();
                        const lastWarn = geminiAuthWarnTracker.get(`auth_${tenantId}`) || 0;
                        if (now - lastWarn > 60 * 60 * 1000) {
                            geminiAuthWarnTracker.set(`auth_${tenantId}`, now);
                            console.info(`[AutomationWorker] Contingência de Autenticação/Chave Gemini para o tenant ${tenantId}: ${errMsg.slice(0, 140)}. Acionando contingência inteligente.`);
                        }
                        usedContingencyFallback = true;
                        finalResponseText = await this.generateContingencyResponse({ textMessage, botSettings, instanceId, companySettings, companyName, conversationId, contactInfo, tenantId, isClosed, vars });
                        keepLooping = false;
                    } else if (errMsg.includes('404') || errMsg.includes('NOT_FOUND') || errMsg.includes('is not found')) {
                        const now = Date.now();
                        const lastWarn = geminiAuthWarnTracker.get(`404_${modelName}`) || 0;
                        if (now - lastWarn > 60 * 60 * 1000) {
                            geminiAuthWarnTracker.set(`404_${modelName}`, now);
                            console.warn(`[AutomationWorker] ⚠️ Modelo de IA "${modelName}" não encontrado ou descontinuado na API do Gemini. Acionando contingência inteligente.`);
                        }
                        usedContingencyFallback = true;
                        finalResponseText = await this.generateContingencyResponse({ textMessage, botSettings, instanceId, companySettings, companyName, conversationId, contactInfo, tenantId, isClosed, vars });
                    } else if (errMsg.includes('500') || errMsg.includes('Internal error') || errMsg.includes('CircuitBreaker:OPEN') || errMsg.includes('An internal error has occurred')) {
                        console.warn(`[AutomationWorker] Oscilação de servidor 500 na API Gemini na conversa ${conversationId} (Iteração ${loopCount}): ${errMsg.slice(0, 150)}. Aplicando resposta de contingência amigável.`);
                        usedContingencyFallback = true;
                        const hadCardapio = toolExecutionHistory.some(t => t.toolName === 'Consultar_produtos_cardapio');
                        if (hadCardapio && vars?.linkCardapio) {
                            finalResponseText = `Consultei as opções do nosso cardápio para você! Você também pode conferir tudo pelo link: ${vars.linkCardapio}\nQual item você gostaria de pedir?`;
                        } else {
                            finalResponseText = await this.generateContingencyResponse({ textMessage, botSettings, instanceId, companySettings, companyName, conversationId, contactInfo, tenantId, isClosed, vars });
                        }
                    } else {
                        const errorDetail = `[AutomationWorker] Erro no loop de função (Iteração ${loopCount}) para conversa ${conversationId}:\n` +
                            `Mensagem de gatilho do cliente: "${textMessage}"\n` +
                            `Erro: ${errName} - ${errMsg} (Status: ${errStatus})\n` +
                            `Histórico de chamadas de tools executadas até a falha:\n` +
                            JSON.stringify(toolExecutionHistory, null, 2);

                        console.error(errorDetail);
                        usedContingencyFallback = true;
                        finalResponseText = await this.generateContingencyResponse({ textMessage, botSettings, instanceId, companySettings, companyName, conversationId, contactInfo, tenantId, isClosed, vars });
                    }
                    keepLooping = false;
                }
            }

            if (loopCount >= MAX_LOOPS) {
                const loopDetail = `[AutomationWorker] Falha de Execução: Loop infinito de I.A. (mais de 5 iterações) detectado na conversa ${conversationId}.\n` +
                    `Mensagem de gatilho do cliente: "${textMessage}"\n` +
                    `Histórico completo de chamadas e retornos de ferramentas durante o loop:\n` +
                    JSON.stringify(toolExecutionHistory, null, 2) + `\n` +
                    `Isso costuma acontecer quando o prompt do bot instrui a IA a chamar ferramentas repetidamente ou quando o retorno de uma ferramenta não satisfaz os critérios da IA. Corrija o prompt ou adicione validações nas ferramentas correspondentes.`;

                console.error(loopDetail);
                if (tenantId && (contactId || contactInfo?.id)) {
                    recordAiCrmInternalNote({
                        supabase: dbClient,
                        tenantId,
                        contactId: contactId || contactInfo?.id,
                        conversationId,
                        category: 'ai_max_tool_loops',
                        title: 'Limite máximo de iterações de ferramentas atingido pela IA',
                        difficulty: `A IA executou ${loopCount} ciclos de ferramentas na mesma mensagem sem concluir resposta textual direta.`,
                        technicalReason: `Tools acionadas: ${toolExecutionHistory.map(t => t.toolName).join(' -> ')}`,
                        escalationReason: 'Verificar contexto da conversa caso o cliente ainda aguarde conclusão.',
                        clientLastMessage: textMessage
                    }).catch(() => {});
                }
                finalResponseText = finalResponseText || "Desculpe, encontrei uma dificuldade técnica. Em que posso ajudar?";
            }

            // Gera a prévia do JSON de pedido em background se o bot possuir capacidade de pedido de gastronomia/ERP
            if (domainCaps.allowRealtimeOrderDraft && companySettings.gfood_store_id && !(periodNotice.isActive && periodNotice.blockOrders !== false)) {
                // Roda de forma totalmente assíncrona
                (async () => {
                    try {
                        const historyForDraft = passedHistory || [];
                        const formattedHist = historyForDraft.map(h => `${h.role === 'model' ? 'Bot' : 'Cliente'}: ${h.parts[0].text}`).join('\n') + `\nCliente: ${textMessage}\nBot: ${finalResponseText}`;

                        const draftGenAI = this.getGenAI(companySettings?.gemini_api_key);
                        if (!draftGenAI) return;

                        const draftModel = draftGenAI.getGenerativeModel({ 
                            model: 'gemini-2.5-flash',
                            generationConfig: { responseMimeType: "application/json" }
                        });

                        const draftPrompt = `Você é um extrator de dados de pedidos. Analise a conversa abaixo e monte o estado atual do pedido no formato JSON esperado pela API do Gastrofood (jsOrder). Extraia todos os itens, adicionais, dados do cliente, endereço e forma de pagamento identificados.

Conversa:
${formattedHist}

Estrutura JSON de exemplo:
{
  "jsOrder": {
    "origin": 13,
    "module": 1,
    "fkCustomer": "GUID_DO_CLIENTE_OU_PADRAO",
    "fkStore": "${companySettings.gfood_store_id || ''}",
    "subTotal": 0,
    "received": 0,
    "txDelivery": 0,
    "discount": 0,
    "cpf": "",
    "pagto": "Forma de pagamento (Dinheiro, Pix Online, Pix, Cartao Credito, Debito com Maquininha)",
    "address": {
      "Cep": "00000000",
      "Logradouro": "Rua",
      "Numero": "S/N",
      "Bairro": "Bairro",
      "Cidade": "Cidade",
      "Uf": "SP"
    },
    "items": [
      {
        "code": "ID_DO_PRODUTO",
        "name": "Nome do Produto",
        "amount": 1,
        "price": 0,
        "itemsCuston": []
      }
    ],
    "custumer": {
      "IdUsuario": "GUID_DO_CLIENTE_OU_PADRAO",
      "NomeRazao": "Nome do Cliente",
      "Fantasia": "",
      "CpfCnpj": "",
      "Ddi": "55",
      "Telefone": "Telefone do Cliente"
    }
  }
}

Preencha apenas os campos que você conseguir identificar na conversa. Mantenha "cpf" e "CpfCnpj" sempre vazios ("") sem jamais solicitar CPF. Responda APENAS com o JSON puro, seguindo estritamente a estrutura exemplificada.`;

                        const draftResult = await callWithGeminiRetry(
                            () => draftModel.generateContent(draftPrompt),
                            'draftOrder.generateContent'
                        );
                        const draftText = draftResult.response.text().trim();
                        
                        try {
                            const parsedDraft = JSON.parse(draftText);
                            const normalizedDraft = normalizeGastrofoodPayload(parsedDraft, companySettings.gfood_store_id);
                            
                            logGastrofoodCall({
                                direction: 'request',
                                action: 'Montagem de Pedido (Tempo Real)',
                                method: 'POST',
                                url: `${GASTROFOOD_BASE_URL}/v6/server/nuvem/PedidoCardapioService/RascunhoPedido`,
                                payload: normalizedDraft
                            });

                            logGastrofoodCall({
                                direction: 'response',
                                action: 'Montagem de Pedido (Tempo Real)',
                                method: 'POST',
                                url: `${GASTROFOOD_BASE_URL}/v6/server/nuvem/PedidoCardapioService/RascunhoPedido`,
                                status: 200,
                                response: { sucesso: true, mensagem: "Rascunho em tempo real atualizado", state: "draft" }
                            });
                        } catch (e) {
                            console.warn("[AutomationWorker - Draft] Falha ao parsear ou normalizar o JSON de rascunho gerado:", e.message);
                        }
                    } catch (draftErr) {
                        const errMsg = draftErr?.message || String(draftErr);
                        if (!errMsg.includes('401') && !errMsg.includes('403') && !errMsg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED')) {
                            console.warn("[AutomationWorker - Draft] Erro ao extrair rascunho do pedido em tempo real:", errMsg.slice(0, 120));
                        }
                    }
                })();
            }

            // 3B. REDE DE SEGURANÇA DETERMINÍSTICA PÓS-GERAÇÃO:
            // (a) Troca de pagamento de Pix pendente não executada pelo LLM (zero-tool RAG bypass ou "Já atualizei" prematuro em "vai ser cartão")
            // (b) Firewall Anti-Alucinação de preparo na cozinha quando o pedido segue em Status = 1 (Pix não pago)
            let handledAmbiguousCardClarification = false;
            const pendingPixAfterLoop = (!isCourierOperationalMode && !domainCaps.allowTotemProTools && !domainCaps.isExplicitNonFoodCategory)
                ? getPendingGastrofoodPixOrder({
                    tenantId,
                    conversationId,
                    storeId: companySettings?.gfood_store_id || '',
                    phone: contactInfo?.phone || ''
                })
                : null;
            const ranOrderCreationThisTurn = toolExecutionHistory.some((t) => t.toolName === 'Enviar_pedido_gastrofood');
            const ranPaymentSwitchThisTurn = toolExecutionHistory.some(
                (t) => t.toolName === 'Alterar_pagamento_pedido_pendente' && !t.result?.requiresClarification
            );
            const ranPixReceiptReleaseThisTurn = toolExecutionHistory.some(
                (t) => t.toolName === 'Confirmar_comprovante_pix_cliente_antigo' && t.result?.ok === true
            );
            const hasUnpaidPendingPixAfterLoop = Boolean(
                !ranOrderCreationThisTurn &&
                !ranPixReceiptReleaseThisTurn &&
                (
                    pendingPixAfterLoop ||
                    preTurnPendingPixLinks.length > 0 ||
                    liveErpStatusPreTurn?.isUnpaidPixWaitingGateway === true
                )
            );

            const clientFirstNameForGuard = (contactInfo?.name && contactInfo.name !== 'Cliente' && contactInfo.name !== 'Cliente Simulador')
                ? contactInfo.name.trim().split(' ')[0]
                : '';
            const clientGreetingForGuard = clientFirstNameForGuard ? `, ${clientFirstNameForGuard}` : '';

            if (hasUnpaidPendingPixAfterLoop && !isCourierOperationalMode && !usedContingencyFallback && !(periodNotice.isActive && periodNotice.blockOrders !== false)) {
                const targetPendingOrdId =
                    pendingPixAfterLoop?.pedidoId ||
                    preTurnPendingPixLinks[0]?.orderId ||
                    liveErpStatusPreTurn?.orderId ||
                    sessionOrderContext.lastCreatedOrderId ||
                    null;
                const targetPendingOrdNum = String(
                    pendingPixAfterLoop?.cdPedido ||
                    preTurnPendingPixLinks[0]?.orderNumber ||
                    liveErpStatusPreTurn?.orderNumber ||
                    sessionOrderContext.lastCreatedOrderNumber ||
                    ''
                ).replace(/^#/, '').trim() || null;

                const paymentChoice = detectExplicitOfflinePaymentChoiceFromText(textMessage);

                if (paymentChoice.type === 'explicit' && !ranPaymentSwitchThisTurn && !toolTriggeredHumanHandoff) {
                    console.warn(`[AutomationWorker - PixSwitchSafetyNet] Cliente solicitou troca explícita para "${paymentChoice.method}" em pedido Pix pendente (#${targetPendingOrdNum || targetPendingOrdId || '?'}) sem execução da tool pelo LLM. Executando convertUnpaidPixOrderPayment deterministicamente!`);
                    let autoSwitchRes;
                    try {
                        autoSwitchRes = await convertUnpaidPixOrderPaymentSafe({
                            tenantId,
                            conversationId,
                            contactId: contactId || contactInfo?.id || null,
                            phone: contactInfo?.phone || jid || '',
                            companySettings,
                            contactInfo,
                            orderId: targetPendingOrdId,
                            orderNumber: targetPendingOrdNum,
                            newPaymentMethod: paymentChoice.method,
                            changeForAmount: paymentChoice.changeForAmount,
                            supabaseClient: dbClient,
                            dispatchPrinterAlertFn: async (printerPayload) => {
                                const rawMsg = typeof printerPayload === 'string'
                                    ? printerPayload
                                    : (printerPayload?.message || `TROCA PAGTO WHATSAPP: PEDIDO #${printerPayload?.orderNumber || 'S/N'} P/ ${printerPayload?.normalizedPaymentMethod || 'ENTREGA'}`);
                                return await dispatchAvisoImpressao({
                                    companySettings,
                                    message: normalizeThermalPrinterText(rawMsg, 145),
                                    action: 'Aviso Impressao SafetyNet Pix->Entrega',
                                    tenantId,
                                    logFn: logGastrofoodCall
                                });
                            }
                        });
                    } catch (errAutoSw) {
                        autoSwitchRes = {
                            ok: false,
                            errorCode: 'CONVERSION_EXCEPTION',
                            orderId: targetPendingOrdId,
                            orderNumber: targetPendingOrdNum,
                            attempt1Error: errAutoSw?.message || String(errAutoSw)
                        };
                    }

                    toolExecutionHistory.push({
                        step: loopCount + 1,
                        toolName: 'Alterar_pagamento_pedido_pendente',
                        args: {
                            nova_forma_pagamento: paymentChoice.method,
                            ...(paymentChoice.changeForAmount ? { troco_para: paymentChoice.changeForAmount } : {}),
                            ...(targetPendingOrdNum ? { numero_pedido: targetPendingOrdNum } : {}),
                            safety_net: true
                        },
                        result: autoSwitchRes
                    });

                    if (autoSwitchRes?.ok === true) {
                        onIrreversibleSideEffect?.();
                        closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                        preTurnPendingPixLinks = [];
                        const finalOrdId = autoSwitchRes.newOrderId || autoSwitchRes.orderId || targetPendingOrdId;
                        const finalOrdNum = autoSwitchRes.newOrderNumber || autoSwitchRes.orderNumber || targetPendingOrdNum;
                        sessionOrderContext.lastCreatedOrderId = finalOrdId || sessionOrderContext.lastCreatedOrderId;
                        sessionOrderContext.lastCreatedOrderNumber = finalOrdNum || sessionOrderContext.lastCreatedOrderNumber;
                        sessionOrderContext.lastCreatedOrderPagto = autoSwitchRes.normalizedPaymentMethod || paymentChoice.method;
                        if (conversationId) {
                            this.recentOrderByConversation?.set(conversationId, {
                                lastCreatedOrderId: sessionOrderContext.lastCreatedOrderId,
                                lastCreatedOrderNumber: sessionOrderContext.lastCreatedOrderNumber,
                                lastCreatedOrderPagto: sessionOrderContext.lastCreatedOrderPagto,
                                lastCreatedOrderTotal: autoSwitchRes.orderTotal || sessionOrderContext.lastCreatedOrderTotal,
                                lastSubmittedOrderPayload: sessionOrderContext.lastSubmittedOrderPayload || null,
                                timestamp: Date.now()
                            });
                        }
                        if (liveErpStatusPreTurn) {
                            liveErpStatusPreTurn.isUnpaidPixWaitingGateway = false;
                            liveErpStatusPreTurn.isIntegratedInPdv = true;
                        }

                        const trocoSuffix = paymentChoice.method === 'Dinheiro'
                            ? (paymentChoice.changeForAmount
                                ? ` (com troco para R$ ${paymentChoice.changeForAmount.toFixed(2).replace('.', ',')})`
                                : ' (se precisar de troco, é só me avisar o valor por aqui!)')
                            : '';

                        if (autoSwitchRes.mode === 'replacement_order') {
                            finalResponseText =
                                `Perfeito${clientGreetingForGuard}! Cancelei a cobrança Pix anterior${autoSwitchRes.oldOrderNumber ? ` (#${autoSwitchRes.oldOrderNumber})` : ''} e já gerei o seu **novo Pedido #${autoSwitchRes.newOrderNumber || finalOrdNum}** com pagamento em **${paymentChoice.friendlyLabel}** na entrega${trocoSuffix}.\n\n` +
                                `Ele já foi liberado direto para a nossa cozinha preparar! 👨‍🍳🍔`;
                        } else if (autoSwitchRes.mode === 'already_integrated_in_pdv') {
                            finalResponseText =
                                `Perfeito${clientGreetingForGuard}! O seu **Pedido${finalOrdNum ? ` #${finalOrdNum}` : ''}** já está integrado na nossa cozinha e enviei um aviso automático na impressora do caixa para o entregador levar ${paymentChoice.deliveryEquipment}! 😉🛵`;
                        } else {
                            finalResponseText =
                                `Perfeito${clientGreetingForGuard}! Já atualizei o seu **Pedido${finalOrdNum ? ` #${finalOrdNum}` : ''}** no sistema para **${paymentChoice.friendlyLabel}** na entrega${trocoSuffix} e ele já foi liberado direto para a nossa cozinha preparar! 👨‍🍳🍔`;
                        }
                    } else if (autoSwitchRes?.errorCode === 'INVALID_CHANGE_AMOUNT') {
                        finalResponseText =
                            `O total do seu **Pedido${targetPendingOrdNum ? ` #${targetPendingOrdNum}` : ''}** é **R$ ${Number(autoSwitchRes.orderTotal || 0).toFixed(2).replace('.', ',')}**. Para qual valor em dinheiro você precisa de troco (ou não precisa de troco)? 😊`;
                    } else {
                        onIrreversibleSideEffect?.();
                        toolTriggeredHumanHandoff = true;
                        if (conversationId) {
                            if (!this.pendingHandoffConvs) this.pendingHandoffConvs = new Set();
                            this.pendingHandoffConvs.add(conversationId);
                            closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                        }
                        const printerOutcome = await this.triggerAvisoImpressaoDetalhado({
                            tenantId,
                            conversationId,
                            contactInfo,
                            jid,
                            companySettings,
                            motivo: `troca pix->${paymentChoice.method} #${targetPendingOrdNum || ''}`.trim(),
                            textMessage
                        });
                        await recordAiCrmInternalNote({
                            supabase: dbClient,
                            tenantId,
                            contactId: contactId || contactInfo?.id,
                            conversationId,
                            category: 'human_handoff',
                            title: `Falha ao converter Pedido Pix #${targetPendingOrdNum || 'pendente'} para ${paymentChoice.method}`,
                            difficulty: `Safety net acionou conversão automática do Pix pendente para "${paymentChoice.method}", porém o ERP retornou falha (${autoSwitchRes?.errorCode || 'erro_erp'}).`,
                            technicalReason: [autoSwitchRes?.attempt1Error, autoSwitchRes?.attempt2Error, autoSwitchRes?.message].filter(Boolean).join(' | ').slice(0, 400),
                            escalationReason: `Concluir manualmente no caixa a troca para ${paymentChoice.friendlyLabel} e liberar o Pedido #${targetPendingOrdNum || ''} na cozinha.`,
                            actionTaken: 'IA pausada temporariamente e equipe humana acionada.',
                            printerAlertDispatched: printerOutcome.dispatched,
                            printerAlertStatus: printerOutcome.printerAlertStatus,
                            orderNumber: targetPendingOrdNum || '',
                            orderId: targetPendingOrdId || '',
                            clientLastMessage: textMessage
                        });
                        finalResponseText =
                            `Entendi${clientGreetingForGuard}! Vou chamar uma pessoa responsável do nosso caixa agora mesmo para finalizar a alteração do pagamento do seu **Pedido${targetPendingOrdNum ? ` #${targetPendingOrdNum}` : ''}** para **${paymentChoice.friendlyLabel}** e liberar para a cozinha imediatamente! Um momento, por favor. 😊`;
                    }
                } else if (paymentChoice.type === 'ambiguous_card' && !toolTriggeredHumanHandoff) {
                    const hasPrematureUpdateClaim =
                        /\b(j[aá]\s+(?:atualizei|alterei|mudei|troquei|registrei|deixei\s+registrado|anotei|liberei)|sendo\s+preparado|na\s+cozinha|levar\s+a\s+maquininha)\b/i.test(String(finalResponseText || ''));
                    const asksCreditOrDebit =
                        /cr[eé]dito[\s\S]{0,40}d[eé]bito|d[eé]bito[\s\S]{0,40}cr[eé]dito/i.test(String(finalResponseText || ''));
                    if (hasPrematureUpdateClaim || !asksCreditOrDebit) {
                        handledAmbiguousCardClarification = true;
                        finalResponseText =
                            `Perfeito! Para eu já atualizar e liberar seu pedido${targetPendingOrdNum ? ` #${targetPendingOrdNum}` : ''} direto para a cozinha, será no Cartão de Crédito ou Cartão de Débito?`;
                    } else {
                        handledAmbiguousCardClarification = true;
                    }
                }
            }

            // Firewall Determinístico Pós-Geração contra Vazamento de Item Pausado/Proibido no Resumo do Pedido ou Afirmação Falsa ("Temos sim")
            const orderSucceededThisTurnForGuard = toolExecutionHistory.some(
                (t) => t.toolName === 'Enviar_pedido_gastrofood' && t.result?.sucesso === true
            );
            if (
                finalResponseText &&
                !orderSucceededThisTurnForGuard &&
                !usedContingencyFallback &&
                !isCourierOperationalMode &&
                !domainCaps.isExplicitNonFoodCategory &&
                !domainCaps.allowTotemProTools &&
                (turnLiveCatalogAvailability || operatorProhibitedItemsForTurn.length > 0)
            ) {
                const { activeProductNames: postActiveProds, activeOptionNames: postActiveOpts } = collectActiveCatalogNamesForGuard();
                const postPausedLeak = inspectResponseForPausedCatalogLeak({
                    responseText: finalResponseText,
                    inboundText: textMessage,
                    pausedMainProducts: turnLiveCatalogAvailability?.pausedMainProducts || [],
                    pausedStepOptions: turnLiveCatalogAvailability?.pausedStepOptions || [],
                    operatorProhibitedItems: operatorProhibitedItemsForTurn,
                    activeProductNames: postActiveProds,
                    activeOptionNames: postActiveOpts
                });
                if (
                    !postPausedLeak.ok &&
                    postPausedLeak.leakedItems.length > 0 &&
                    (postPausedLeak.inOrderSummary || postPausedLeak.isAvailabilityClaim || pausedCatalogGuardRetryCount > 0)
                ) {
                    const activeAltsFinal = collectActiveAccompanimentSampleNames({
                        products: turnCatalogCacheRef?.produtos || [],
                        passosMap: turnCatalogCacheRef?.adicionais instanceof Map ? turnCatalogCacheRef.adicionais : null,
                        limit: 8
                    });
                    console.warn(`[AutomationWorker - AntiPausedItemGuard] Reescrita determinística acionada na conversa ${conversationId} para bloquear itens pausados/proibidos: ${postPausedLeak.leakedItems.join(', ')}`);
                    finalResponseText = buildDeterministicPausedItemRewrite({
                        leakedItems: postPausedLeak.leakedItems,
                        inOrderSummary: postPausedLeak.inOrderSummary,
                        clientFirstName: clientFirstNameForGuard,
                        activeAlternatives: activeAltsFinal
                    });
                }
            }

            // Firewall Determinístico de Saída contra Alucinação de Cozinha/Preparo quando Status = 1 (Pix Não Pago)
            if (
                liveErpStatusPreTurn?.isUnpaidPixWaitingGateway === true &&
                !handledAmbiguousCardClarification &&
                !isCourierOperationalMode
            ) {
                const unpaidOrdNum = String(
                    liveErpStatusPreTurn.orderNumber ||
                    preTurnPendingPixLinks[0]?.orderNumber ||
                    pendingPixAfterLoop?.cdPedido ||
                    sessionOrderContext.lastCreatedOrderNumber ||
                    ''
                ).replace(/^#/, '').trim();
                const ordRefText = unpaidOrdNum ? ` **#${unpaidOrdNum}**` : '';
                const textNow = String(finalResponseText || '');
                const matchesKitchenHallucination = UNPAID_PIX_KITCHEN_HALLUCINATION_RE.test(textNow);
                const mentionsTruthfulUnpaidPix =
                    /(?:aguardando|pendente|falta)[\s\S]{0,60}(?:pix|pagamento)|ainda\s+n[aã]o\s+(?:foi\s+pago|entrou\s+(?:em\s+preparo|na\s+cozinha)|liberado)/i.test(textNow);
                const hasHardFalseKitchenClaim =
                    /sendo\s+preparado|finalizando\s+o\s+preparo|a\s+todo\s+vapor|agilizando\s+tudo|saindo\s+para\s+entrega/i.test(textNow);

                if (
                    hasHardFalseKitchenClaim ||
                    (matchesKitchenHallucination && !mentionsTruthfulUnpaidPix) ||
                    (isStatusOrDelayQuery && !toolTriggeredHumanHandoff && !mentionsTruthfulUnpaidPix)
                ) {
                    console.warn(`[AutomationWorker - UnpaidPixOutputFirewall] Alucinação de preparo na cozinha interceptada para Pedido #${unpaidOrdNum || '?'} (Status=1). Substituindo por resposta transparente!`);
                    if (toolTriggeredHumanHandoff || toolExecutionHistory.some((t) => t.toolName === 'Escalar_humano')) {
                        finalResponseText =
                            `Sinto muito pela espera${clientGreetingForGuard}! Conferi agora no sistema e vi que o seu **Pedido${ordRefText}** ainda constava aguardando a confirmação do pagamento Pix (por isso não havia entrado na cozinha). Já chamei uma pessoa responsável da nossa equipe para te atender agora mesmo e resolver isso com prioridade! 🙏`;
                    } else {
                        finalResponseText =
                            `Oi${clientGreetingForGuard}! Conferi agora mesmo no nosso sistema e o seu **Pedido${ordRefText}** ainda consta **aguardando a confirmação do pagamento Pix**, por isso ele ainda não entrou em preparo na cozinha. 🙏\n\n` +
                            `Se você já fez o Pix, pode me enviar o **comprovante** por aqui para eu validar! Ou, se preferir pagar na entrega, é só me responder **Cartão de Crédito**, **Cartão de Débito** ou **Dinheiro** que eu já converto e libero o seu pedido imediatamente para a cozinha! 😊`;
                    }
                }
            }

            // Sanitização e Garantia de Resposta para Opt-In de Acompanhamento de Pedido em Tempo Real (somente quando NÃO for Status=1 não pago!)
            const isOrderTrackingMessage =
                domainCaps.allowOrderTrackingGuidelines &&
                !liveErpStatusPreTurn?.isUnpaidPixWaitingGateway &&
                (
                    /atualizações?\s+em\s+tempo\s+real\s+sobre\s+o\s+andamento\s+do\s+meu\s+pedido/i.test(textMessage) ||
                    (/andamento\s+do\s+meu\s+pedido/i.test(textMessage) && /Nº?\s*\d+/i.test(textMessage))
                );

            if (isOrderTrackingMessage) {
                const matchOrder = textMessage.match(/Nº?\s*(\d+)/i);
                const orderNum = matchOrder ? matchOrder[1] : '';
                
                // Se a resposta gerada contiver negativas como "não consegui encontrar", "sinto muito", "não encontrei", "erro temporário"
                const hasNegativePattern = /não\s+consegui\s+encontrar|não\s+encontrei|erro\s+temporário|não\s+foi\s+possível\s+localizar|desculpe/i.test(finalResponseText || '');

                if (hasNegativePattern || !finalResponseText || finalResponseText.trim() === '') {
                    const clientFirstName = (contactInfo?.name && contactInfo.name !== 'Cliente' && contactInfo.name !== 'Cliente Simulador')
                        ? contactInfo.name.split(' ')[0]
                        : '';
                    const clientGreeting = clientFirstName ? ` ${clientFirstName}` : '';
                    const orderRef = orderNum ? ` de número ${orderNum}` : (matchOrder ? ` ${matchOrder[0]}` : '');

                    finalResponseText = `Perfeito${clientGreeting}! Pode deixar que assim que o seu pedido${orderRef} sair para entrega ou tiver qualquer atualização no andamento, avisaremos você por aqui em tempo real! 😉🛵`;
                    console.log(`[AutomationWorker] Resposta de Acompanhamento em Tempo Real sanitizada com sucesso: "${finalResponseText}"`);
                }
            }

            try {
                const { default: sManager } = await import('../session-manager/index.js');
                sManager.logMonitoringEvent(instanceId, 'bot_generation_success', { 
                    jid, 
                    response_preview: finalResponseText ? finalResponseText.substring(0, 150) : ''
                }).catch(()=>{});
            } catch (logErr) {}

            // Camada 2 Pós-LLM: Intercepta token [SILENCIO_ENCERRAMENTO] ou [NO_REPLY] sem NUNCA acionar fallback de contingência
            // (e sobrescreve caso o LLM tenha emitido [SILENCIO_ENCERRAMENTO] indevidamente durante o Estágio 1)!
            const postLlmSilentCheck = interceptSilentClosureToken(finalResponseText, {
                isTechnicalSupport: domainCaps.isTechnicalSupportBot,
                inboundText: textMessage,
                lastOutboundText: supportOutboundCtx?.lastOutboundText || ''
            });
            if (postLlmSilentCheck.silentAck) {
                console.info(
                    `[SupportSilentAck] Token pós-LLM [SILENCIO_ENCERRAMENTO]/[NO_REPLY] interceptado na conversa ${conversationId || jid}. Suprimindo envio sem fallback de contingência.`
                );
                return { silentAck: true, text: '' };
            }
            if (postLlmSilentCheck.overriddenStage1Closure && postLlmSilentCheck.text) {
                console.info(
                    `[SupportClosureEtiquette] Override Estágio 1 aplicado na conversa ${conversationId || jid}: substituindo [SILENCIO_ENCERRAMENTO] por despedida cordial.`
                );
                finalResponseText = postLlmSilentCheck.text;
            }

            // 3B. Gate Determinístico de Horário, Plantão, Domingo, Feriado & Triagem de Emergência exclusivo do Suporte X-Point
            if (suporteSchedulePolicy.enabled && typeof finalResponseText === 'string') {
                const suporteGuard = enforceSuporteXPointTransferGuardrail({
                    responseText: finalResponseText,
                    policyEvaluation: suporteSchedulePolicy,
                    requestedHumanTransfer: Boolean(toolTriggeredHumanHandoff || suporteBlockedEscalationAttempt),
                    inboundText: textMessage,
                    escalationMotivo: suporteBlockedEscalationAttempt?.motivo || '',
                    escalationDifficulty: suporteBlockedEscalationAttempt?.dificuldade || ''
                });
                finalResponseText = suporteGuard.responseText;

                if (!suporteSchedulePolicy.allowHumanTransfer) {
                    toolTriggeredHumanHandoff = false;
                    if (conversationId) {
                        this.pendingHandoffConvs?.delete(conversationId);
                    }
                    if (
                        suporteGuard.shouldRecordScheduledCallbackNote &&
                        suporteGuard.scheduledCallbackNote &&
                        tenantId &&
                        (contactId || contactInfo?.id)
                    ) {
                        await recordAiCrmInternalNote({
                            supabase: dbClient,
                            tenantId,
                            contactId: contactId || contactInfo?.id,
                            conversationId,
                            ...suporteGuard.scheduledCallbackNote,
                            clientLastMessage: textMessage
                        });
                    }
                }
            }

            // 4. Detecção e Acionamento de Aviso de Impressão quando a IA transferir/chamar humano no texto
            if (
                finalResponseText &&
                typeof finalResponseText === 'string' &&
                (!suporteSchedulePolicy.enabled || suporteSchedulePolicy.allowHumanTransfer)
            ) {
                const isSuporteTechHandoff =
                    suporteSchedulePolicy.enabled &&
                    /\b(?:vou|estou)\s+(?:chamar|transferir|encaminhar|passar|acionar)\b[\s\w,]*?\b(?:um|uma|o|a|nosso|nossa|para\s+(?:um|uma|o|a|nosso|nossa))?\s*(?:t[eé]cnic[oa]|analista|plantonista|suporte\s+n2)\b/i.test(
                        finalResponseText
                    );
                const isHandoffResponse = isSuporteTechHandoff ||
                                          /\b(?:vou|estou)\s+(?:chamar|transferir|encaminhar|passar|acionar)\b[\s\w,]*?\b(?:um|uma|o|a|para\s+(?:um|uma|o|a))?\s*(?:atendente|humano|pessoa|equipe|respons[áa]vel|operador)\b/i.test(finalResponseText) ||
                                          /\bvou\s+chamar\s+(?:uma\s+pessoa|algu[ée]m|um\s+atendente)\b/i.test(finalResponseText) ||
                                          /\b(?:transferindo|encaminhando)\s+(?:voc[êe]|seu\s+atendimento|o\s+atendimento)\b/i.test(finalResponseText);

                if (isHandoffResponse && !sessionOrderContext.orderAlertHandledWithoutPause) {
                    console.log(`[AutomationWorker] Detecção de transferência humana agendada pós-envio: "${finalResponseText.substring(0, 80)}..."`);
                    onIrreversibleSideEffect?.();
                    if (conversationId) {
                        if (!this.pendingHandoffConvs) this.pendingHandoffConvs = new Set();
                        this.pendingHandoffConvs.add(conversationId);
                    }
                    const alreadyRanEscalarOrNote =
                        toolTriggeredHumanHandoff ||
                        toolExecutionHistory.some(
                            (t) => t.toolName === 'Escalar_humano' || t.toolName === 'Registrar_anotacao_crm_interna'
                        );
                    const alreadyRanEscalarTool =
                        toolTriggeredHumanHandoff ||
                        toolExecutionHistory.some((t) => t.toolName === 'Escalar_humano');

                    let textHandoffPrinterOutcome = null;
                    if (!alreadyRanEscalarTool) {
                        textHandoffPrinterOutcome = await this.triggerAvisoImpressaoDetalhado({
                            tenantId,
                            conversationId,
                            contactInfo,
                            jid,
                            companySettings,
                            motivo: textMessage,
                            textMessage
                        });
                    }
                    if (!alreadyRanEscalarOrNote && tenantId && (contactId || contactInfo?.id)) {
                        recordAiCrmInternalNote({
                            supabase: dbClient,
                            tenantId,
                            contactId: contactId || contactInfo?.id,
                            conversationId,
                            category: 'human_handoff',
                            title: 'Transferência para atendimento humano detectada na resposta da IA',
                            difficulty: 'A IA informou no texto que acionou uma pessoa/atendente para prosseguir com a solicitação.',
                            escalationReason: `Trecho enviado ao cliente: "${finalResponseText.replace(/\s+/g, ' ').trim().slice(0, 180)}"`,
                            actionTaken: 'IA pausada temporariamente para atendimento humano.',
                            ...(textHandoffPrinterOutcome
                                ? {
                                    printerAlertDispatched: textHandoffPrinterOutcome.dispatched,
                                    printerAlertStatus: textHandoffPrinterOutcome.printerAlertStatus
                                }
                                : {}),
                            clientLastMessage: textMessage
                        }).catch(() => {});
                    }
                }
            }

            if (!finalResponseText || typeof finalResponseText !== 'string' || finalResponseText.trim() === '') {
                usedContingencyFallback = true;
                finalResponseText = await this.generateContingencyResponse({
                    textMessage,
                    botSettings,
                    instanceId,
                    companySettings,
                    companyName,
                    conversationId,
                    contactInfo,
                    contactId,
                    jid,
                    tenantId,
                    isClosed,
                    vars,
                    hasActiveSession: isOngoingSessionFlag,
                    hasGreetingInCurrentSession: hasGreetingFlag,
                    messageType: activeMessageType,
                    isCourierOperationalMode,
                    courierOperationalBag,
                    postDeliveryComplaintRes,
                    supabaseClient: dbClient,
                    realtimeClient: resolvedRealtime
                });
            }

            const preFwTagStrip = stripAiTopicCompletedTag(finalResponseText);
            finalResponseText = preFwTagStrip.cleanText;
            let hasAiTopicCompletedTag = Boolean(
                (preFwTagStrip.hasTopicCompletedTag || sawTopicCompletedTagInSeparateTool) &&
                !usedContingencyFallback &&
                !isCourierOperationalMode &&
                !postDeliveryComplaintRes?.escalated
            );

            if (domainCaps.allowTotemProTools) {
                const finalFwCheck = validateTotemResponseAgainstLedger({
                    text: finalResponseText,
                    ledger: totemLedger,
                    domainCaps,
                    botSettings
                });
                if (!finalFwCheck.ok) {
                    const violationSummary = finalFwCheck.violations.map((v) => v.detail).join(' | ');
                    console.error(`[TotemPriceFirewall] HARD FAIL-CLOSED BLOCK (conversa ${conversationId}, bot=${botSettings?.name}): ${violationSummary} | BlockedPreview="${String(finalResponseText).slice(0, 180)}"`);
                    try {
                        const { default: sManager } = await import('../session-manager/index.js');
                        sManager.logMonitoringEvent(instanceId, 'totem_price_firewall_blocked', {
                            jid,
                            conversationId,
                            botName: botSettings?.name || null,
                            violations: finalFwCheck.violations,
                            unverifiedAmountsCents: finalFwCheck.unverifiedAmountsCents,
                            unverifiedPixCount: finalFwCheck.unverifiedPixStrings.length,
                            blockedPreview: String(finalResponseText).slice(0, 200)
                        }).catch(() => {});
                    } catch (_) {}
                    usedContingencyFallback = true;
                    hasAiTopicCompletedTag = false;
                    finalResponseText = buildFailClosedTotemFallback({
                        userMessage: textMessage,
                        hasActiveSession: isOngoingSessionFlag,
                        domainCaps,
                        botSettings,
                        companyName: vars?.nomeIa || companyName
                    });
                }
            }

            const ragAudioOutcome = resolveReusableRagAudioDirective(
                finalResponseText,
                eligibleReusableRagAudios
            );
            finalResponseText = ragAudioOutcome.cleanText;
            const resolvedReusableRagAudio = !usedContingencyFallback
                ? ragAudioOutcome.reusableRagAudio
                : null;

            finalResponseText = stripAiTopicCompletedTag(finalResponseText).cleanText;
            finalResponseText = stripRedundantSessionGreeting(finalResponseText, {
                hasGreetingInCurrentSession
            });
            finalResponseText = formatAiMessageForWhatsApp(finalResponseText);

            const usedImageVision = Boolean(
                initialTurnImageParts.length > 0 ||
                /An[áa]lise Visual \(Gemini Vision\)/i.test(String(textMessage || '')) ||
                activeSessionMsgs.some((sm) => Boolean(sm?.media_metadata?.image_analysis))
            );
            const usedAudioTranscript = Boolean(
                /\[[ÁA]udio[^\]]*transcrito\]/i.test(String(textMessage || '')) ||
                activeSessionMsgs.some((sm) => Boolean(sm?.transcription))
            );
            const attribution = evaluateResponseAttribution({
                semanticMatches,
                queryText: expandedQueryText || textMessage,
                responseText: finalResponseText,
                toolExecutionHistory,
                companySettings,
                usedImageVision,
                usedAudioTranscript,
                usedMemoryHistory: history.length > 0 || activeSessionMsgs.length > 0,
                usedReasoningCorrections: Boolean(correctionsText),
                isContingencyFallback: usedContingencyFallback
            });

            if (hasAiTopicCompletedTag) {
                attribution.topic_completed_tag = true;
            }
            if (resolvedReusableRagAudio) {
                attribution.reusable_rag_audio = resolvedReusableRagAudio;
            }

            if (!this.lastAttributionByConv) this.lastAttributionByConv = new Map();
            if (!this.lastReusableRagAudioByConv) this.lastReusableRagAudioByConv = new Map();
            const attrKey = conversationId || jid;
            if (attrKey) {
                if (this.lastAttributionByConv.size > 500) {
                    const firstAttrKey = this.lastAttributionByConv.keys().next().value;
                    if (firstAttrKey) this.lastAttributionByConv.delete(firstAttrKey);
                }
                this.lastAttributionByConv.set(attrKey, attribution);
                if (resolvedReusableRagAudio) {
                    if (this.lastReusableRagAudioByConv.size > 500) {
                        const firstAudioKey = this.lastReusableRagAudioByConv.keys().next().value;
                        if (firstAudioKey) this.lastReusableRagAudioByConv.delete(firstAudioKey);
                    }
                    this.lastReusableRagAudioByConv.set(attrKey, resolvedReusableRagAudio);
                } else {
                    this.lastReusableRagAudioByConv.delete(attrKey);
                }
            }
            if (typeof onReusableRagAudio === 'function' && resolvedReusableRagAudio) {
                try { onReusableRagAudio(resolvedReusableRagAudio); } catch (_) {}
            }
            if (typeof onAttribution === 'function') {
                try { onAttribution(attribution); } catch (_) {}
            }
            if (typeof onSessionContext === 'function') {
                try {
                    onSessionContext({
                        ...sessionOrderContext,
                        toolExecutionHistory,
                        topicCompletedByAi: hasAiTopicCompletedTag,
                        reusableRagAudio: resolvedReusableRagAudio,
                        isStoreClosed: Boolean(isClosed),
                        companyName,
                        companySettings,
                        domainCaps,
                        activeSessionMsgs,
                        contactInfo,
                        continuityContext
                    });
                } catch (_) {}
            }

            return finalResponseText;

        } catch (error) {
            console.error('[AutomationWorker] Falha ao processar AI na geração:', error);
            try {
                const { default: sManager } = await import('../session-manager/index.js');
                sManager.logMonitoringEvent(instanceId, 'bot_generation_failed', { 
                    jid, 
                    error: error?.message || String(error)
                }).catch(()=>{});
            } catch (logErr) {}
            return await this.generateContingencyResponse({ 
                textMessage: textMessage || '', 
                botSettings: botSettings || null,
                instanceId: instanceId || null,
                companySettings: companySettings || {}, 
                companyName: companyName || '', 
                conversationId: conversationId || null, 
                contactInfo: contactInfo || null, 
                contactId: contactId || null,
                jid: jid || null,
                tenantId: tenantId || null, 
                isClosed: !!isClosed, 
                vars: vars || null,
                hasActiveSession: isOngoingSessionFlag,
                hasGreetingInCurrentSession: hasGreetingFlag,
                messageType: activeMessageType,
                isCourierOperationalMode,
                courierOperationalBag,
                postDeliveryComplaintRes,
                supabaseClient: dbClient,
                realtimeClient: resolvedRealtime
            });
        }
        });
    }

    async checkCanSendAiResponse(conversationId, contactId, jid = null, supabaseClient = supabase, instanceId = null, turnContext = null) {
        try {
            const recentPauseReason = this.isRecentlyHumanPaused({ conversationId, instanceId, contactId, jid });
            if (recentPauseReason) {
                return {
                    allowed: false,
                    reason: `Intervenção recente de operador humano (${recentPauseReason})`
                };
            }

            const nowMs = Date.now();
            const nowIso = new Date(nowMs).toISOString();

            const [convRes, contactRes, humanGuard] = await Promise.all([
                conversationId
                    ? supabaseClient
                        .from('conversations')
                        .select('id, tenant_id, status, ai_paused, ai_paused_manually, snoozed_until, updated_at')
                        .eq('id', conversationId)
                        .maybeSingle()
                    : Promise.resolve({ data: null, error: null }),
                contactId
                    ? supabaseClient
                        .from('contacts')
                        .select('id, tenant_id, bot_status, bot_paused_until, customer_profile')
                        .eq('id', contactId)
                        .maybeSingle()
                    : Promise.resolve({ data: null, error: null }),
                conversationId
                    ? fetchRecentHumanConversationGuard({ supabase: supabaseClient, conversationId, nowMs })
                    : Promise.resolve({ blocked: false, messages: [] })
            ]);

            if (convRes?.error) {
                const transient = isTransientSupabaseError(convRes.error);
                console.warn(`[AutomationWorker] Erro ao consultar conversa em checkCanSendAiResponse (fail-closed${transient ? ', transitório: job será reagendado' : ''}):`, convRes.error.message);
                return {
                    allowed: false,
                    transient,
                    reason: `Falha ao validar estado da conversa (${convRes.error.message})`
                };
            }

            const currentConv = convRes?.data || null;
            const currentContact = contactRes?.data || null;
            const effectiveTenantId =
                turnContext?.tenantId ||
                currentConv?.tenant_id ||
                currentContact?.tenant_id ||
                null;

            // 🛵 Entregador Ativo em Turno: ignora `bot_status === 'paused'` legado (usado para bloquear cardápio),
            // respeitando rigorosamente intervenção humana nos últimos 20 min ou pausa manual na conversa durante o turno!
            if (isActiveShiftCourier(currentContact, { now: new Date(nowMs) })) {
                const isHumanWithin20m = Boolean(
                    humanGuard?.blocked &&
                    (typeof humanGuard.ageMs !== 'number' || humanGuard.ageMs <= COURIER_HUMAN_TAKEOVER_WINDOW_MS)
                );
                if (isHumanWithin20m) {
                    return {
                        allowed: false,
                        reason: `Operador humano conversou com o entregador nos últimos 20 min (${humanGuard.lastHumanAt})`
                    };
                }
                const courierRoute = evaluateCourierOperationalRouting({
                    contact: currentContact,
                    conversation: currentConv,
                    recentMessages: Array.isArray(humanGuard?.messages) ? humanGuard.messages : [],
                    isMemHumanPaused: false,
                    nowMs
                });
                if (!courierRoute.allowed) {
                    return {
                        allowed: false,
                        reason: `Modo entregador bloqueado (${courierRoute.reason})`
                    };
                }
                return { allowed: true, isCourierMode: true };
            }

            if (humanGuard?.blocked) {
                return {
                    allowed: false,
                    reason: `Operador humano acionou/conversou recentemente com o cliente (${humanGuard.lastHumanAt})`
                };
            }

            // 🛵 Ponte Motoboy ↔ Cliente Ativa (incluindo Pino GPS proativo em SAIU_PARA_ENTREGA):
            // permite resposta/repasse imediato do cliente ao motoboy mesmo em conversa `open` sem humano ativo!
            if (
                hasActiveCustomerDeliveryBridge(currentContact, {
                    tenantId: effectiveTenantId,
                    contactId,
                    rawPayload: turnContext?.rawPayload || null,
                    mediaItems: Array.isArray(turnContext?.mediaItems) ? turnContext.mediaItems : [],
                    messageType: turnContext?.messageType || 'text',
                    textMessage: turnContext?.textMessage || '',
                    now: new Date(nowMs)
                })
            ) {
                return { allowed: true, isDeliveryBridgeMode: true };
            }
            const pauseExpiry = currentContact?.bot_paused_until || null;
            const pauseExpiryMs = pauseExpiry ? new Date(pauseExpiry).getTime() : 0;
            const isTempPaused = Boolean(Number.isFinite(pauseExpiryMs) && pauseExpiryMs > nowMs);

            if (currentContact?.bot_status === 'paused') {
                return {
                    allowed: false,
                    reason: `Contato ${contactId} com bot_status='paused'`
                };
            }

            if (isTempPaused) {
                return {
                    allowed: false,
                    reason: `Contato ${contactId} com pausa temporária de operador ativa até ${pauseExpiry}`
                };
            }

            if (currentConv) {
                // Reativa automaticamente quando a pausa temporária (bot_paused_until) já expirou e NÃO é pausa definitiva no contato
                if (shouldAutoExpireTemporaryPause({ conversation: currentConv, contact: currentContact, humanGuard, nowMs })) {
                    const nextStatus = resolveExpiredTemporaryPauseTargetStatus(currentConv.status);
                    console.log(`[AutomationWorker] Período de pausa temporária (${pauseExpiry}) expirou para a conversa ${conversationId}. Reativando IA automaticamente.`);
                    Promise.all([
                        supabaseClient.from('conversations').update({ ai_paused: false, ai_paused_manually: false, status: nextStatus }).eq('id', conversationId),
                        contactId ? supabaseClient.from('contacts').update({ bot_paused_until: null }).eq('id', contactId) : Promise.resolve()
                    ]).catch((err) => {
                        console.warn('[AutomationWorker] Falha ao auto-reativar IA pós-pausa temporária:', err?.message || err);
                    });
                    currentConv.ai_paused = false;
                    currentConv.ai_paused_manually = false;
                    currentConv.status = nextStatus;
                }

                const isPaused = currentConv.ai_paused === true;
                const isHumanHandled = currentConv.status === 'open' && !currentConv.ai_paused;
                const isSnoozed = currentConv.status === 'snoozed' || Boolean(currentConv.snoozed_until && currentConv.snoozed_until > nowIso);

                if (isPaused || isHumanHandled || isSnoozed) {
                    return {
                        allowed: false,
                        reason: `Conversa em estado restritivo (status: ${currentConv.status}, ai_paused: ${isPaused}, snoozed: ${isSnoozed})`
                    };
                }
            }

            return { allowed: true };
        } catch (e) {
            console.error('[AutomationWorker] Erro ao verificar permissão de envio da IA:', e);
            return { allowed: false, transient: isTransientSupabaseError(e), reason: `Exceção na validação de pausa humana: ${e?.message || e}` };
        }
    }

    async sendFinalResponse(params, finalResponseText, coordOpts = null) {
        if (interceptSilentClosureToken(finalResponseText).silentAck) {
            return { sent: false, silentAck: true, reason: 'silent_closure_ack' };
        }
        const { tenantId, instanceId, conversationId, contactId, jid, botSettings, sock, botDelay } = params;
        const db = params?.supabaseClient || coordOpts?.supabaseClient || supabase;
        const isCustomDb = db !== supabase;
        const convKey = coordOpts?.key || conversationId || jid;
        const forceDeliver = Boolean(coordOpts?.forceDeliverIfNotCancelled);
        const isSuperseded = () => Boolean(
            coordOpts?.job?.cancelled ||
            (!forceDeliver && coordOpts?.expectedSeq != null && convKey && this.turnCoordinator?.getInboundSeq(convKey) !== coordOpts.expectedSeq)
        );

        try {
            // DOUBLE CHECK 1: Validação no banco de dados ANTES de simular digitação
            const bridgeTurnCtx = this._buildBridgeTurnContext(coordOpts?.job || params);
            const check1 = await this.checkCanSendAiResponse(conversationId, contactId, jid, db, instanceId, bridgeTurnCtx);
            if (!check1.allowed) {
                console.log(`[AutomationWorker] Envio de IA abortado no Double-Check 1 para conversa ${conversationId}: ${check1.reason}`);
                this.pendingHandoffConvs?.delete(conversationId);
                return { sent: false, reason: check1.reason };
            }

            if (isSuperseded()) {
                return { sent: false, reason: 'superseded_by_new_inbound' };
            }

            const sendTimeAudioDirective = resolveReusableRagAudioDirective(
                finalResponseText,
                coordOpts?.eligibleReusableRagAudios || []
            );
            const sendTimeTagStrip = stripAiTopicCompletedTag(sendTimeAudioDirective.cleanText);
            finalResponseText = formatAiMessageForWhatsApp(sendTimeTagStrip.cleanText);

            const convLookupKey = conversationId || convKey;
            const cachedConvReusableAudio = convLookupKey
                ? this.lastReusableRagAudioByConv?.get(convLookupKey) || null
                : null;
            if (convLookupKey && this.lastReusableRagAudioByConv?.has(convLookupKey)) {
                this.lastReusableRagAudioByConv.delete(convLookupKey);
            }
            const pendingReusableRagAudio =
                coordOpts?.reusableRagAudio ||
                coordOpts?.sessionContext?.reusableRagAudio ||
                params?.reusableRagAudio ||
                sendTimeAudioDirective.reusableRagAudio ||
                cachedConvReusableAudio ||
                null;
            if (finalResponseText && sock) {
                if (!this.turnCoordinator) {
                    this.turnCoordinator = new ConversationTurnCoordinator();
                }

                // Simulação de digitação interruptível (Atraso Humano) baseada no botDelay
                let delaySec = Number(botDelay);
                if (!coordOpts?.allowShortDelay) {
                    delaySec = delaySec || 0;
                    if (delaySec < 5) {
                        delaySec = Math.floor(Math.random() * 6) + 5; // Gera valor entre 5 e 10 segundos
                    }
                } else if (!Number.isFinite(delaySec) || delaySec < 0) {
                    delaySec = 0;
                }

                if (delaySec > 0) {
                    const isSocketReady = sock && sock.ws && (sock.ws.readyState === 1 || sock.ws.readyState === undefined) && sock.user;
                    if (isSocketReady) {
                        try {
                            await sock.sendPresenceUpdate('composing', jid);
                        } catch (e) {
                            console.warn('[AutomationWorker] Falha não-bloqueante ao enviar presença composing:', e.message || e);
                        }
                    }
                    const waitResult = await this.turnCoordinator.interruptibleSleep(convKey, delaySec * 1000, isSuperseded);
                    if (isSocketReady) {
                        try {
                            await sock.sendPresenceUpdate('paused', jid);
                        } catch (e) {}
                    }
                    if (waitResult?.superseded || isSuperseded()) {
                        return { sent: false, reason: 'superseded_by_new_inbound' };
                    }
                }

                // DOUBLE CHECK 2: Validação no banco de dados APÓS a digitação e IMEDIATAMENTE ANTES do envio
                const check2 = await this.checkCanSendAiResponse(conversationId, contactId, jid, db, instanceId, bridgeTurnCtx);
                if (!check2.allowed) {
                    console.log(`[AutomationWorker] Envio de IA abortado no Double-Check 2 (pós-digitação) para conversa ${conversationId}: ${check2.reason}`);
                    this.pendingHandoffConvs?.delete(conversationId);
                    try {
                        await sock.sendPresenceUpdate('paused', jid);
                    } catch (e) {}
                    return { sent: false, reason: check2.reason };
                }

                if (isSuperseded()) {
                    return { sent: false, reason: 'superseded_by_new_inbound' };
                }

                let recentMsgsForDedup = [];
                if (conversationId) {
                    try {
                        if (isCustomDb) {
                            const { data: customRecent } = await db
                                .from('messages')
                                .select('id, text_content, transcription, message_type, sender_type, direction, timestamp, raw_payload')
                                .eq('conversation_id', conversationId)
                                .order('timestamp', { ascending: false })
                                .limit(8);
                            recentMsgsForDedup = Array.isArray(customRecent) ? [...customRecent].reverse() : [];
                        } else {
                            recentMsgsForDedup = await this.getRawRecentConversationMessages(tenantId, conversationId, 8);
                            if (!recentMsgsForDedup || recentMsgsForDedup.length === 0) {
                                recentMsgsForDedup = await this.getActiveSessionMessages(tenantId, conversationId, 6);
                            }
                        }
                    } catch (_) {}
                }
                const dupCheck = detectDuplicateBotReply({
                    candidateText: finalResponseText,
                    recentSentEntry: this.turnCoordinator.getRecentSentReply(convKey),
                    activeSessionMsgs: recentMsgsForDedup
                });
                if (dupCheck.duplicate) {
                    console.warn(`[AutomationWorker] Envio duplicado bloqueado (${dupCheck.reason}) para conversa ${convKey}.`);
                    return { sent: false, reason: `duplicate_${dupCheck.reason}` };
                }

                const welcomeSuppression = shouldSuppressRedundantWelcomeTurn({
                    inboundText: coordOpts?.job?.lastGeneratedUserText || params?.textMessage || '',
                    candidateReplyText: finalResponseText,
                    recentConversationMsgs: recentMsgsForDedup
                });
                if (welcomeSuppression.suppress) {
                    console.warn(`[AutomationWorker] Boas-vindas redundante suprimida (${welcomeSuppression.reason}) para conversa ${convKey}.`);
                    return { sent: false, reason: welcomeSuppression.reason };
                }

                // Garante socket ativo ou acorda conexão caso tenha oscilado durante o delay de digitação
                let activeSock = sock;
                const isSockReady = (s) => {
                    if (!s) return false;
                    if (s.ws?.isOpen === true) return true;
                    if (s.ws?.socket?.readyState === 1) return true;
                    if (s.ws?.readyState === 1) return true;
                    const meId = s.user?.id || s.authState?.creds?.me?.id || s.authState?.creds?.me?.jid;
                    if (meId && !s.ws?.isClosed && !s.ws?.isClosing && (!s.ws?.socket || s.ws?.socket?.readyState === 1)) return true;
                    return false;
                };

                if (!isSockReady(activeSock)) {
                    try {
                        const { default: sManager, isSocketOpen: sManagerIsOpen } = await import('../session-manager/index.js');
                        if (sManager) {
                            const freshSock = await sManager.getSocketOrWake(tenantId, instanceId, false);
                            if (freshSock && (isSockReady(freshSock) || (sManagerIsOpen && sManagerIsOpen(freshSock)))) {
                                activeSock = freshSock;
                            }
                        }
                    } catch (wakeErr) {
                        console.warn('[AutomationWorker] Não foi possível renovar socket fechado:', wakeErr.message);
                    }
                }

                let msgResult = null;
                let insertedBotMsgId = null;
                const extraRawPayload = (coordOpts?.extraRawPayload && typeof coordOpts.extraRawPayload === 'object')
                    ? coordOpts.extraRawPayload
                    : {};
                const attribution = coordOpts?.attribution || (
                    extraRawPayload.copilot_operator_outreach
                        ? null
                        : (this.lastAttributionByConv?.get(conversationId || convKey) || null)
                );
                const attributionPayloadFields = {
                    ...(attribution ? {
                        response_source: attribution.response_source,
                        rag_sources: attribution.rag_sources,
                        tools_used: attribution.tools_used,
                        grounding_audit: attribution.grounding_audit,
                        multimodal_context: attribution.multimodal_context,
                        retrieved_chunks_count: attribution.retrieved_chunks_count,
                        grounded_chunks_count: attribution.grounded_chunks_count,
                        ...(attribution.topic_completed_tag ? { topic_completed_tag: true } : {})
                    } : {}),
                    ...(sendTimeTagStrip.hasTopicCompletedTag ? { topic_completed_tag: true } : {}),
                    ...extraRawPayload
                };
                const { isSocketOpen: sManagerIsOpen } = await import('../session-manager/index.js').catch(() => ({}));
                const isReady = isSockReady(activeSock) || (sManagerIsOpen && sManagerIsOpen(activeSock));

                const deterministicOutboundId = generateSafeMessageId(activeSock);

                const deliverViaFallback = async (reason = 'Socket desconectado ou em reconexão') => {
                    console.log(`[AutomationWorker] ${reason}. Enfileirando resposta de IA com fallback resiliente para ${jid} (msgId=${deterministicOutboundId})...`);
                    try {
                        const isCustomInjectedDb = Boolean(db && db !== supabase);
                        const { default: sManager } = !isCustomInjectedDb
                            ? await import('../session-manager/index.js')
                            : { default: null };
                        if (!isCustomInjectedDb && sManager && typeof sManager.enqueueMessage === 'function') {
                            await sManager.enqueueMessage(instanceId, {
                                targetJid: jid,
                                type: 'text',
                                content: { text: finalResponseText },
                                options: {
                                    messageId: deterministicOutboundId,
                                    isBot: true,
                                    isAutomation: true,
                                    botName: botSettings?.name || 'Luna IA',
                                    botId: botSettings?.id || null,
                                    ...attributionPayloadFields
                                }
                            });
                        } else {
                            await db.from('wa_outgoing_messages').insert({
                                tenant_id: tenantId,
                                instance_id: instanceId,
                                chat_jid: jid,
                                message_type: 'text',
                                body: finalResponseText,
                                status: 'pending',
                                priority: 1,
                                options: {
                                    messageId: deterministicOutboundId,
                                    isBot: true,
                                    isAutomation: true,
                                    senderType: 'bot',
                                    botName: botSettings?.name || 'Luna IA',
                                    botId: botSettings?.id || null,
                                    ...attributionPayloadFields
                                }
                            });
                        }
                    } catch (enqErr) {
                        console.error('[AutomationWorker] Falha ao enfileirar mensagem de fallback:', enqErr.message);
                    }

                    // Registra mensagem pendente no banco com o mesmo whatsapp_message_id determinístico
                    try {
                        const { data: savedFallbackMsg } = await db.from('messages').insert({
                            tenant_id: tenantId,
                            instance_id: instanceId,
                            conversation_id: conversationId,
                            direction: 'outbound',
                            message_type: 'text',
                            status: 'pending',
                            text_content: finalResponseText,
                            whatsapp_message_id: deterministicOutboundId,
                            sender_type: 'bot',
                            raw_payload: {
                                fallback: true,
                                bot_name: botSettings?.name || 'IA ChatBoot',
                                bot_id: botSettings?.id,
                                ...attributionPayloadFields
                            }
                        }).select('*').single();

                        if (savedFallbackMsg?.id) {
                            insertedBotMsgId = savedFallbackMsg.id;
                        }

                        if (conversationId) {
                            await db.from('conversations').update({
                                updated_at: new Date().toISOString(),
                                last_message_at: new Date().toISOString(),
                                last_message_preview: finalResponseText.substring(0, 50)
                            }).eq('id', conversationId);
                        }

                        if (savedFallbackMsg && !isCustomDb && !coordOpts?.skipLiveRealtime) {
                            const { default: realtime } = await import('../realtime-publisher/index.js');
                            await realtime.publishInboxEvent(tenantId, 'message.new', {
                                message: savedFallbackMsg,
                                contact_phone: jid.split('@')[0],
                                conversation_id: conversationId
                            });
                        }
                    } catch (saveErr) {
                        console.warn('[AutomationWorker] Aviso ao registrar mensagem pendente de fallback no BD:', saveErr.message);
                    }
                };

                if (coordOpts?.job) {
                    coordOpts.job.dispatched = true;
                }

                if (!isReady) {
                    await deliverViaFallback(`Socket da instância ${instanceId} desconectado ou em reconexão`);
                } else {
                    try {
                        const sendFn = activeSock.sendMessage || activeSock.originalSendMessage;
                        msgResult = await sendFn(
                            jid,
                            { text: finalResponseText },
                            {
                                messageId: deterministicOutboundId,
                                isBot: true,
                                botName: botSettings?.name || 'Luna IA',
                                botId: botSettings?.id
                            }
                        );
                    } catch (directErr) {
                        const errMsg = directErr?.message || String(directErr || '');
                        // CRÍTICO: Em TIMEOUT_BAILEYS_SOCKET_SEND / TIMEOUT_FASTPATH_SEND o frame JÁ foi escrito no WebSocket!
                        // Fazer retry cego após 200ms gera um SEGUNDO disparo real no WhatsApp (causando duas mensagens de boas-vindas!).
                        const isPostWireAckTimeout =
                            errMsg.includes('TIMEOUT_BAILEYS_SOCKET_SEND') ||
                            errMsg.includes('TIMEOUT_FASTPATH_SEND');

                        if (isPostWireAckTimeout) {
                            console.warn(`[AutomationWorker] Timeout de ACK pós-envio para ${jid} (msgId=${deterministicOutboundId}). Preservando idempotência sem retry duplicado.`);
                            msgResult = {
                                key: { id: deterministicOutboundId, fromMe: true, remoteJid: jid },
                                ackTimeout: true
                            };
                        } else {
                            const isPreWireConnClosed = Boolean(
                                errMsg && (
                                    errMsg.includes('Connection Closed') ||
                                    errMsg.includes('Connection was lost') ||
                                    errMsg.includes('not open') ||
                                    errMsg.includes('closed') ||
                                    errMsg.includes('ECONNRESET') ||
                                    errMsg.includes('reading \'id\'')
                                )
                            );
                            if (isPreWireConnClosed) {
                                await deliverViaFallback(`Socket fechado antes do envio direto (${errMsg})`);
                            } else {
                                throw directErr;
                            }
                        }
                    }
                }
                if (!isCustomDb && !coordOpts?.skipLiveRealtime) {
                    try {
                        const { default: sManager } = await import('../session-manager/index.js');
                        sManager.logMonitoringEvent(instanceId, 'bot_message_sent', { 
                            jid, 
                            message_id: msgResult?.key?.id,
                            bot_name: botSettings?.name
                        }).catch(()=>{});
                    } catch (logErr) {}
                }
                if (msgResult && msgResult.key) {
                    const botPayload = {
                        ...msgResult,
                        bot_name: botSettings?.name || 'Luna IA',
                        bot_id: botSettings?.id,
                        ...attributionPayloadFields
                    };
                    let { data: savedMsg, error: insBotErr } = await db.from('messages').insert({
                        tenant_id: tenantId,
                        instance_id: instanceId,
                        conversation_id: conversationId,
                        direction: 'outbound',
                        message_type: 'text',
                        status: 'sent',
                        text_content: finalResponseText,
                        whatsapp_message_id: msgResult.key.id,
                        sender_type: 'bot',
                        raw_payload: botPayload
                    }).select('*').single();

                    if (insBotErr && msgResult.key.id) {
                        const { data: updatedBotMsg } = await db.from('messages')
                            .update({
                                sender_type: 'bot',
                                raw_payload: botPayload
                            })
                            .eq('whatsapp_message_id', msgResult.key.id)
                            .eq('instance_id', instanceId)
                            .select('*')
                            .maybeSingle();
                        if (updatedBotMsg) savedMsg = updatedBotMsg;
                    }
                    if (savedMsg?.id) {
                        insertedBotMsgId = savedMsg.id;
                    }

                    if (conversationId) {
                        await db.from('conversations').update({
                            updated_at: new Date().toISOString(),
                            last_message_at: new Date().toISOString(),
                            last_message_preview: finalResponseText.substring(0, 50)
                        }).eq('id', conversationId);
                    }

                    if (savedMsg && !isCustomDb && !coordOpts?.skipLiveRealtime) {
                        const { default: realtime } = await import('../realtime-publisher/index.js');
                        await realtime.publishInboxEvent(tenantId, 'message.new', {
                            message: savedMsg,
                            contact_phone: jid.split('@')[0],
                            conversation_id: conversationId
                        });
                    }
                }

                let dispatchedReusableAudioOutcome = null;
                if (
                    pendingReusableRagAudio?.audioUrl &&
                    pendingReusableRagAudio?.chunkId &&
                    !botSettings?.is_simulation &&
                    instanceId !== 'simulador'
                ) {
                    dispatchedReusableAudioOutcome = await dispatchReusableRagAudioToCustomer({
                        supabase: db,
                        isCustomDb,
                        skipLiveRealtime: Boolean(coordOpts?.skipLiveRealtime),
                        tenantId,
                        instanceId,
                        conversationId,
                        jid,
                        botSettings,
                        sock: activeSock,
                        isSocketReady: Boolean(isReady),
                        reusableRagAudio: pendingReusableRagAudio
                    });
                }

                let didTriggerHumanHandoff = false;
                if (conversationId && this.pendingHandoffConvs?.has(conversationId)) {
                    didTriggerHumanHandoff = true;
                    this.pendingHandoffConvs.delete(conversationId);
                    ticketAutoResolveManager.cancelPendingPostReplyResolve(conversationId);
                    closingSoonNudgeManager.clearCandidate({ tenantId, conversationId });
                    await clearOrderConfirmationCandidateAsyncSafe({
                        tenantId,
                        conversationId,
                        reason: 'human_handoff_dispatched'
                    });
                    await db.from('conversations').update({
                        status: 'open',
                        ai_paused: true,
                        ai_paused_manually: false
                    }).eq('id', conversationId);
                    console.log(`[AutomationWorker] Transferência humana efetivada APÓS envio da resposta na conversa ${conversationId}.`);
                }

                // Watcher 3m + 3m de resumo de pedido pronto para lançamento (apenas respostas reais ao WhatsApp, nunca simulação nem nudges automatizados)
                if (
                    !botSettings?.is_simulation &&
                    instanceId !== 'simulador' &&
                    !didTriggerHumanHandoff &&
                    tenantId &&
                    conversationId &&
                    !extraRawPayload?.order_confirmation_followup_stage &&
                    !extraRawPayload?.closing_soon_nudge_key
                ) {
                    try {
                        const orderConfirmMod = AutomationWorker._testOrderConfirmationOverrides || (await loadOrderConfirmationFollowUpModule());
                        const detectSummaryFn = orderConfirmMod?.detectLaunchReadyOrderSummary;
                        const followUpMgr = orderConfirmMod?.orderConfirmationFollowUpManager;
                        if (typeof detectSummaryFn === 'function' && followUpMgr && typeof followUpMgr.registerCandidate === 'function') {
                            const sessionCtx = coordOpts?.sessionContext || params?.sessionContext || params?.sessionOrderContext || null;
                            let resolvedContactInfo = sessionCtx?.contactInfo || params?.contactInfo || null;
                            if (!resolvedContactInfo && contactId) {
                                try {
                                    const { data: fetchedContact } = await db
                                        .from('contacts')
                                        .select('id, name, phone, id_gastro_food')
                                        .eq('id', contactId)
                                        .maybeSingle();
                                    resolvedContactInfo = fetchedContact || null;
                                } catch (_) {}
                            }
                            const resolvedCompanySettings = sessionCtx?.companySettings || params?.companySettings || {};
                            const resolvedDomainCaps =
                                sessionCtx?.domainCaps ||
                                params?.domainCaps ||
                                resolveBotDomainCapabilities({
                                    botSettings,
                                    companySettings: resolvedCompanySettings,
                                    specialistRole: this.detectSpecialistRole(botSettings)
                                });
                            const resolvedIsStoreClosed = Boolean(sessionCtx?.isStoreClosed ?? params?.isStoreClosed ?? false);
                            const estabGuid = String(resolvedCompanySettings?.gfood_store_id || '').replace(/[{}#\s]/g, '').trim();
                            const contactPhone =
                                resolvedContactInfo?.phone ||
                                params?.phone ||
                                (jid ? String(jid).split('@')[0].split(':')[0].replace(/\D/g, '') : '');
                            const hasVerifiedCustomer = Boolean(
                                getVerifiedGastrofoodCustomer({ tenantId, conversationId }) ||
                                resolvedContactInfo?.id_gastro_food
                            );
                            const hasVerifiedDeliveryQuote = Boolean(
                                findVerifiedDeliveryQuote({ tenantId, conversationId })
                            );
                            const hasRecentOrder = Boolean(
                                sessionCtx?.lastCreatedOrderId ||
                                sessionCtx?.lastCreatedOrderNumber ||
                                hasRecentSubmittedOrInFlightGastrofoodOrder({
                                    tenantId,
                                    conversationId,
                                    storeId: estabGuid,
                                    phone: contactPhone
                                })
                            );

                            const summaryCheck = detectSummaryFn({
                                responseText: finalResponseText,
                                sessionOrderContext: sessionCtx,
                                domainCaps: resolvedDomainCaps,
                                companySettings: resolvedCompanySettings,
                                isStoreClosed: resolvedIsStoreClosed,
                                hasVerifiedCustomer,
                                hasVerifiedDeliveryQuote,
                                hasRecentOrder
                            });

                            if (summaryCheck?.ready === true) {
                                followUpMgr.registerCandidate({
                                    tenantId,
                                    conversationId,
                                    contactId: resolvedContactInfo?.id || contactId || null,
                                    instanceId,
                                    jid,
                                    phone: contactPhone,
                                    customerName: resolvedContactInfo?.name || '',
                                    summaryMessageId: insertedBotMsgId || msgResult?.key?.id || null,
                                    summaryText: finalResponseText,
                                    summaryTimestampMs: Date.now(),
                                    paymentKind: summaryCheck.paymentKind
                                });
                            }
                        }
                    } catch (errConfirmHook) {
                        console.warn('[AutomationWorker - OrderConfirmationHook] Aviso não-bloqueante ao avaliar resumo de pedido:', errConfirmHook?.message || errConfirmHook);
                    }
                }

                closingSoonNudgeManager.touchStoreReply({ tenantId, conversationId, atMs: Date.now() });
                this.turnCoordinator?.recordSentReply(convKey, finalResponseText);
                return {
                    sent: true,
                    reason: null,
                    cleanText: finalResponseText,
                    reusableRagAudio: pendingReusableRagAudio
                        ? {
                            chunkId: pendingReusableRagAudio.chunkId,
                            audioUrl: pendingReusableRagAudio.audioUrl,
                            mimeType: pendingReusableRagAudio.mimeType || 'audio/ogg; codecs=opus',
                            transcript: pendingReusableRagAudio.transcript || ''
                        }
                        : null,
                    reusableAudioSent: Boolean(dispatchedReusableAudioOutcome?.sent),
                    hadTopicCompletedTag: Boolean(
                        attribution?.topic_completed_tag || sendTimeTagStrip.hasTopicCompletedTag
                    ),
                    didTriggerHumanHandoff
                };
            }
            return { sent: false, reason: 'missing_sock_or_text' };
        } catch (err) {
            console.error('[AutomationWorker] Falha ao registrar ou enviar resposta final no BD:', err);
            return { sent: false, reason: err?.message || 'send_error' };
        }
    }
}

export const AutomationAgent = AutomationWorker;
export { AutomationWorker, GeminiCircuitBreakerManager, normalizeGastrofoodPayloadWithValidation };
const defaultAutomationWorker = new AutomationWorker();
ticketAutoResolveManager.setAutomationWorker(defaultAutomationWorker);

closingSoonNudgeManager.configure({
    supabase,
    nodeId: NODE_ID,
    checkCanSendAiResponseFn: (conversationId, contactId, jid, dbClient, instanceId, turnContext = null) =>
        defaultAutomationWorker.checkCanSendAiResponse(conversationId, contactId, jid, dbClient || supabase, instanceId, turnContext),
    sendNudgeFn: async ({ candidate, messageText, nudgeKey, closingStatus }) => {
        let liveSock = null;
        try {
            const { default: sManager } = await import('../session-manager/index.js');
            if (sManager) {
                liveSock = await sManager.getSocketOrWake(candidate.tenantId, candidate.instanceId, false).catch(() => null);
                if (!liveSock && sManager.sessions?.has(candidate.instanceId)) {
                    liveSock = sManager.sessions.get(candidate.instanceId)?.sock || null;
                }
            }
        } catch {}

        return defaultAutomationWorker.sendFinalResponse(
            {
                tenantId: candidate.tenantId,
                instanceId: candidate.instanceId,
                conversationId: candidate.conversationId,
                contactId: candidate.contactId,
                jid: candidate.jid,
                botSettings: candidate.botSettings || { name: 'Luna IA' },
                sock: liveSock || { ws: { isClosed: true } },
                botDelay: 2
            },
            messageText,
            {
                allowShortDelay: true,
                extraRawPayload: {
                    closing_soon_nudge_key: nudgeKey,
                    closing_soon_shift_end: closingStatus.shiftEndHHMM,
                    closing_soon_minutes_remaining: closingStatus.minutesRemaining
                }
            }
        );
    }
});

export default defaultAutomationWorker;
