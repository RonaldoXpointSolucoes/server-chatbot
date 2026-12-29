/**
 * Monitor Proativo de Confirmação e Auto-Lançamento de Resumo de Pedido (`3m + 3m`)
 * (`order-confirmation-followup-manager.js`)
 *
 * Resolve o caso forense Bruno Lins (`11:34` resumo completo pronto com todos os itens,
 * endereço/frete e forma de pagamento definida aguardando apenas o "Sim" final por 25 minutos):
 *
 * 1. `detectLaunchReadyOrderSummary` (Validador Estrito de 6 Portões):
 *    - Portão 1: Domínio com máquina de pedidos ativa, loja aberta e nenhum pedido já criado/em voo na sessão.
 *    - Portão 2: Cabeçalho explícito de resumo (`Resumo do (seu) Pedido`) + total monetário (`R$ X,XX`) + itens + CTA final de confirmação (`Posso confirmar...?` / `Ficou tudo certinho...?`).
 *    - Portão 3: Forma de pagamento explícita e sem ambiguidade (`pix`, `credit_card`, `debit_card`, `cash`), rejeitando suposições ("ou me avise se preferir", "crédito ou débito?", "qual a forma de pagamento?", "precisa de troco?").
 *    - Portão 4: Modalidade verificada — Delivery com cotação/taxa `R$` + logradouro e número concretos no resumo (sem perguntar CEP/endereço), ou Retirada/Consumo no local explícito.
 *    - Portão 5: Zero perguntas abertas bloqueantes (`?`) sobre ponto da carne, acompanhamentos, bebidas, sachês/molhos/upsells, endereço ou pagamento após remover os CTAs puros de confirmação.
 *    - Portão 6: Ausência de aviso de indisponibilidade/esgotamento ou transbordo humano na própria mensagem.
 *
 * 2. Ciclo `3m + 3m` Serializado por Conversa (`turnCoordinator.runSerialized`):
 *    - Estágio 1 (`+3m` de silêncio absoluto): envia 1 lembrete cordial perguntando se ficou tudo certinho e se pode enviar para a cozinha (`order_confirmation_followup_stage: 'reminder_3m'`).
 *    - Estágio 2 (`+3m` após o lembrete = `6m` totais de silêncio): executa one-shot silencioso via `AutomationWorker.generateResponse` (`is_simulation: true, copilot_authorized: true`) e verifica estritamente `lastCreatedOrderNumber || lastCreatedOrderId`:
 *      • Sucesso Cartão/Dinheiro: confirma `Pedido Nº <orderNumber>` lançado para não atrasar o preparo na cozinha.
 *      • Sucesso Pix (`Status=1`): envia `#<orderNumber>` + link `/pix/...` informando com transparência que aguarda o pagamento/comprovante Pix para liberar o preparo na cozinha.
 *      • Bloqueio por item pausado/esgotado (`ValidateProductsByDisponibility`, ex.: `Banana Frita`): pergunta honestamente ao cliente no WhatsApp por qual opção deseja substituir + registra nota interna CRM.
 *      • Falha técnica de API/timeout: JAMAIS envia mensagem falsa de pedido lançado; registra nota interna CRM + alerta na impressora térmica.
 */

import {
  cleanGastrofoodUuid,
  checkGastrofoodStoreOpen,
  hasRecentSubmittedOrInFlightGastrofoodOrder
} from './gastrofood-order-firewall.js';
import {
  findPendingPixLinksForConversation,
  resolvePixPublicBaseUrl
} from '../pix/pix-link-service.js';
import { createInternalCrmNote } from './crm-internal-note-helper.js';
import {
  buildOrderFailurePrinterMessage,
  dispatchAvisoImpressao
} from './aviso-impressao-helper.js';
import { evaluateAiPeriodNotice } from './ai-period-notice.js';

export const FIRST_REMINDER_DELAY_MS = 3 * 60 * 1000; // 3 min
export const SECOND_AUTO_LAUNCH_DELAY_MS = 3 * 60 * 1000; // +3 min (6 min total)
export const SWEEP_INTERVAL_MS = 20_000; // 20s
export const MAX_AGE_MS = 20 * 60 * 1000; // 20 min

const TOPIC_COMPLETED_TAG_REGEX = /\[\[TICKET_CONCLU[IÍ]DO\]\]/gi;

const SUMMARY_HEADER_REGEX = /(?:📋\s*)?[*_~]*\s*resumo\s+do\s+(?:seu\s+)?pedido\b/i;
const SUMMARY_TOTAL_REGEX =
  /\b(?:valor\s+total|total\s+geral|total(?:\s+do\s+pedido|\s+final)?)(?:[*_~]|\s)*:(?:[*_~]|\s)*(R\$\s*\d+(?:\.\d{3})*[.,]\d{2})/i;
const SUMMARY_ITEM_LINE_REGEX =
  /(?:\b\d+\s*x\s+[A-Za-zÀ-ÿ0-9]|^[ \t]*(?:[•*\-▪▸]|🍔|🥪|🍕|🍟|🥤|🍱|🥩)\s*(?:\*{0,2}\d+\s*x\b|[A-Za-zÀ-ÿ]{3,}))/im;
const FINAL_CONFIRMATION_CTA_REGEX =
  /(?:\b(?:posso|podemos)\s+(?:confirmar|lan[çc]ar|enviar|fechar|finalizar|mandar|registrar)\b[^?]{0,120}\?|\bficou\s+tudo\s+certinho[^?]{0,120}\?|\btudo\s+(?:certinho|certo)\s+(?:no\s+resumo|com\s+o\s+(?:seu\s+)?pedido|para\s+(?:confirmar|enviar|fechar))[^?]{0,120}\?)/i;

const ORDER_ALREADY_ANNOUNCED_REGEX =
  /(?:⭐\s*\*?Segue\s+seu\s+pedido\*?\s*⭐|\bpedido\s*(?:n[º°o.]?|#)\s*\d{3,}\b|\bseu\s+pedido\s+(?:j[aá]\s+)?foi\s+(?:registrado|lan[çc]ado|enviado\s+para\s+a\s+cozinha|confirmado\s+e\s+enviado)\b|SEU\s+PEDIDO\s+EST[ÁA]\s+SENDO\s+PREPARADO)/i;

const SUMMARY_UNAVAILABILITY_OR_HANDOFF_REGEX =
  /\b(?:vou\s+chamar\s+um\s+atendente|transferir\s+para\s+(?:um\s+)?(?:atendente|humano)|acabou\s+de\s+(?:pausar|esgotar)|est[aá]\s+(?:indispon[ií]vel|esgotad[oa]|pausad[oa])\s+no\s+(?:sistema|card[aá]pio|momento))\b/i;

const AMBIGUOUS_PAYMENT_TEXT_REGEX =
  /(?:\bou\s+me\s+avise\s+se\s+preferir\b|\bcr[eé]dito\s+ou\s+d[eé]bito\b|\bd[eé]bito\s+ou\s+cr[eé]dito\b|\bqual\s+(?:a\s+|ser[aá]\s+a\s+)?forma\s+de\s+pagamento\b|\bcomo\s+(?:prefere|deseja|vai)\s+pagar\b|\bcomo\s+ser[aá]\s+o\s+pagamento\b|\btroco\s+para\s+quanto\b|(?<!n[aã]o\s)\b(?:precisa|vai\s+precisar|precisar[aá])\s+de\s+troco\s*(?:\?|para\b)|\b(?:pix|cart[aã]o|dinheiro)\s+ou\s+(?:pix|cart[aã]o|dinheiro)\s*\?)/i;

const PAYMENT_LINE_GLOBAL_REGEX =
  /(?:forma\s+de\s+pagamento|pagamento)(?:[*_~]|\s)*:(?:[*_~]|\s)*([^\r\n]+)/gi;

const OPEN_ADDRESS_OR_MODALITY_QUESTION_REGEX =
  /(?:\b(?:qual\s+(?:[eé]\s+)?(?:o\s+)?(?:seu\s+)?(?:cep|endere[çc]o|n[uú]mero|bairro)|(?:me\s+)?(?:informe|passa|passe|envie|mande)\s+(?:o\s+)?(?:seu\s+)?(?:cep|endere[çc]o|n[uú]mero(?:\s+da\s+(?:casa|resid[êe]ncia))?))\b|\bentrega\s+ou\s+retirada\s*\?|\bser[aá]\s+(?:para\s+)?entrega\s+ou\s+retirada\b)/i;

const DELIVERY_SIGNAL_REGEX =
  /(?:(?:modalidade|tipo(?:\s+de\s+pedido)?)(?:[*_~]|\s)*:[^\r\n]*\b(?:entrega|delivery)\b|(?:endere[çc]o(?:\s+de\s+entrega)?|entrega|local\s+de\s+entrega)(?:[*_~]|\s)*:[^\r\n]+|(?:taxa\s+de\s+entrega|frete)(?:[*_~]|\s)*:(?:[*_~]|\s)*(?:R\$\s*\d+[.,]\d{2}|gr[aá]tis|isenta))/i;

const DELIVERY_FEE_IN_TEXT_REGEX =
  /(?:taxa\s+de\s+entrega|frete)(?:[*_~]|\s)*:(?:[*_~]|\s)*(?:R\$\s*\d+[.,]\d{2}|gr[aá]tis|isenta\b)/i;

const PICKUP_OR_DINEIN_SIGNAL_REGEX =
  /\b(?:retirada(?:\s+no\s+(?:balc[aã]o|local))?|retirar\s+no\s+(?:balc[aã]o|local)|balc[aã]o|consumo\s+no\s+local|comer\s+no\s+local|sal[aã]o|mesa\s+\d+)\b/i;

const BLOCKING_OPEN_QUESTION_KEYWORDS_REGEX =
  /\b(?:gostaria\s+de\s+(?:adicionar|incluir|pedir|levar|escolher|trocar)|(?:quer|queria|deseja|prefere)\s+(?:adicionar|incluir|levar|pedir|algum[a]?|mais\s+algum[a]?)|algum[a]?\s+(?:bebida|refrigerante|suco|sobremesa|adicional|por[çc][aã]o|molho|sach[eê]|acomp\w*|complemento|item\s+extra)|sach[eê]s?\s+de\s+molho|mais\s+algum[a]?\s+(?:coisa|item|bebida|lanche|por[çc][aã]o)|qual\s+(?:[eé]\s+)?(?:o\s+)?ponto|ponto\s+da\s+carne|quais?\s+acompanhamentos?|qual\s+acompanhamento|qual\s+op[çc][aã]o|quais?\s+op[çc][õo]es|qual\s+sabor|(?:precisa|deseja|envia(?:mos)?|quer)\s+(?:de\s+)?talher(?:es)?|descart[aá]veis|complemento|qual\s+(?:[eé]\s+)?(?:o\s+|a\s+)?(?:seu\s+|sua\s+)?(?:cep|endere[çc]o|n[uú]mero|bairro|forma\s+de\s+pagamento)|cr[eé]dito\s+ou\s+d[eé]bito|troco|entrega\s+ou\s+retirada|cpf\s+na\s+nota)\b/i;

const PURE_CONFIRMATION_QUESTION_REGEX =
  /(?:\b(?:posso|podemos)\s+(?:confirmar|lan[çc]ar|enviar|fechar|finalizar|mandar|registrar|prosseguir|liberar)\b|\b(?:ficou|est[aá])\s+tudo\s+(?:certinho|certo|correto|ok|confirmado)\b|\btudo\s+(?:certinho|certo|correto|ok)\b[^?]{0,60}\?$|\bconfirma\s+(?:o\s+(?:envio|pedido|resumo)|esses?\s+(?:dados|itens))\b)/i;

const ORDER_OR_PDV_ACTIVITY_REGEX =
  /(?:⭐\s*\*?Segue\s+seu\s+pedido\*?\s*⭐|Segue\s+seu\s+pedido|SEU\s+PEDIDO\s+EST[ÁA]\s+SENDO\s+PREPARADO|SEU\s+PEDIDO\s+EST[ÁA]\s+A\s+CAMINHO|SEU\s+PEDIDO\s+FOI\s+CONCLU[ÍI]DO|\bPedido\s*(?:N[º°o.]?|#)\s*:?\s*\*?\d{3,}\b|\/pix\/[A-Za-z0-9]{6,24})/i;

function extractCustomerFirstName(rawName = '') {
  const cleaned = String(rawName || '').trim();
  if (!cleaned) return '';
  if (
    /^(?:cliente|cliente\s+simulador|visitante|contato|whatsapp|usuario|usuário|desconhecido|\+?\d[\d\s()-]+)$/i.test(
      cleaned
    )
  ) {
    return '';
  }
  const firstToken =
    cleaned
      .split(/\s+/)[0]
      ?.replace(/^[^A-Za-zÀ-ÿ]+|[^A-Za-zÀ-ÿ]+$/g, '') || '';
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
    (msg.includes('column') && msg.includes('does not exist'))
  );
}

function classifyPaymentLine(rawPaymentValue = '') {
  const val = String(rawPaymentValue || '')
    .replace(/[*_~`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!val) return { kind: null, ambiguous: true };

  if (
    /\b(?:a\s+definir|a\s+confirmar|pendente|informar|escolher)\b/i.test(val) ||
    AMBIGUOUS_PAYMENT_TEXT_REGEX.test(val) ||
    val.includes('?')
  ) {
    return { kind: null, ambiguous: true };
  }

  const hasPix = /\bpix\b/i.test(val);
  const hasCredit = /\bcr[eé]dito\b/i.test(val);
  const hasDebit = /\bd[eé]bito\b/i.test(val);
  const hasCash = /\b(?:dinheiro|esp[eé]cie)\b/i.test(val);

  const matchedKinds = [
    hasPix ? 'pix' : null,
    hasCredit ? 'credit_card' : null,
    hasDebit ? 'debit_card' : null,
    hasCash ? 'cash' : null
  ].filter(Boolean);

  if (matchedKinds.length !== 1) {
    return { kind: null, ambiguous: matchedKinds.length > 1 };
  }

  return { kind: matchedKinds[0], ambiguous: false };
}

function hasConcreteDeliveryAddressInSummary(text = '') {
  const lines = String(text || '').split(/\r?\n/);

  for (const rawLine of lines) {
    const cleanLine = rawLine.replace(/[*_~`]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleanLine) continue;

    // Explicit Endereço / Entrega / Local line
    const addrMatch = cleanLine.match(
      /(?:📍\s*)?\b(?:endere[çc]o(?:\s+de\s+entrega)?|local\s+de\s+entrega|entrega)\s*:\s*(.+)$/i
    );
    if (addrMatch && addrMatch[1]) {
      const addrBody = addrMatch[1].trim();
      if (
        /\b(?:a\s+confirmar|a\s+definir|informar|pendente|qual\s+o)\b/i.test(addrBody) ||
        addrBody.includes('?')
      ) {
        return false;
      }
      const hasLetters = /[A-Za-zÀ-ÿ]{3,}/.test(addrBody);
      const hasNumberOrSn =
        /(?:,\s*|\bn[º°o.]?\s*|\s+)\d{1,6}[A-Za-z]?\b/i.test(addrBody) ||
        /\bs\s*\/\s*n\b|\bsem\s+n[uú]mero\b/i.test(addrBody);
      if (hasLetters && hasNumberOrSn) {
        return true;
      }
    }

    // Street prefix + name + number anywhere in summary lines
    if (
      /\b(?:rua|r\.|avenida|av\.|alameda|al\.|travessa|tv\.|estrada|est\.|rodovia|rod\.|pra[çc]a|p[çc]a\.|viela|largo)\s+[A-Za-zÀ-ÿ0-9.'\-\s]{2,70}?(?:,\s*|\s+n[º°o.]?\s*|\s+)\d{1,6}[A-Za-z]?\b/i.test(
        cleanLine
      )
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Extrai nomes de itens/complementos/categorias indisponíveis de `toolExecutionHistory`,
 * `lastBlockedUnavailableItems` ou texto de retorno da IA.
 */
export function extractUnavailableItemsFromExecution({
  toolExecutionHistory = [],
  lastBlockedUnavailableItems = [],
  aiText = ''
} = {}) {
  const collected = [];
  let isItemUnavailableBlock = false;
  let rawReason = '';

  const pushUnique = (rawItem) => {
    const clean = String(rawItem || '')
      .replace(/^[\s•*\-"'“”]+|[\s"'“”.]+$/g, '')
      .trim();
    if (!clean || clean.length > 120) return;
    if (!collected.some((existing) => existing.toLowerCase() === clean.toLowerCase())) {
      collected.push(clean);
    }
  };

  if (Array.isArray(lastBlockedUnavailableItems) && lastBlockedUnavailableItems.length > 0) {
    isItemUnavailableBlock = true;
    for (const item of lastBlockedUnavailableItems) pushUnique(item);
  }

  if (Array.isArray(toolExecutionHistory)) {
    for (const entry of toolExecutionHistory) {
      const res = entry?.result;
      if (!res || typeof res !== 'object') continue;

      if (
        res.bloqueado_item_indisponivel === true ||
        (Array.isArray(res.itens_indisponiveis) && res.itens_indisponiveis.length > 0)
      ) {
        isItemUnavailableBlock = true;
        if (typeof res.orientacao === 'string' && !rawReason) {
          rawReason = res.orientacao.trim();
        }
        if (Array.isArray(res.itens_indisponiveis)) {
          for (const it of res.itens_indisponiveis) pushUnique(it);
        }
        if (Array.isArray(res.produtos_indisponiveis)) {
          for (const prod of res.produtos_indisponiveis) {
            pushUnique(typeof prod === 'object' ? prod?.name || prod?.id : prod);
          }
        }
        if (Array.isArray(res.grupos_indisponiveis)) {
          for (const grp of res.grupos_indisponiveis) {
            const grpName = typeof grp === 'object' ? grp?.name || grp?.id : grp;
            if (grpName) pushUnique(`Categoria "${grpName}"`);
          }
        }
      }
    }
  }

  const cleanAiText = String(aiText || '').trim();
  if (cleanAiText) {
    if (!rawReason) rawReason = cleanAiText;

    const firewallListMatch = cleanAiText.match(
      /est[aã]o\s+pausados\/indispon[ií]veis\s+no\s+GastroFood\s+neste\s+momento:\s*([^.\n]+)/i
    );
    if (firewallListMatch && firewallListMatch[1]) {
      isItemUnavailableBlock = true;
      for (const part of firewallListMatch[1].split(/,|(?:\s+e\s+)/i)) {
        pushUnique(part);
      }
    }

    const pausedPhraseMatches = [
      ...cleanAiText.matchAll(
        /(?:o\s+item|o\s+complemento|a\s+op[çc][aã]o|o\s+acompanhamento|que)\s+\*{0,2}["“]?([A-Za-zÀ-ÿ0-9][A-Za-zÀ-ÿ0-9\s()\-/]{1,55}?)["”]?\*{0,2}\s+(?:acabou\s+de\s+(?:pausar|esgotar)|est[aá]\s+(?:pausad[oa]|indispon[ií]vel|esgotad[oa]))/gi
      )
    ];
    for (const m of pausedPhraseMatches) {
      if (m[1]) {
        isItemUnavailableBlock = true;
        pushUnique(m[1]);
      }
    }

    if (
      !isItemUnavailableBlock &&
      /\b(?:bloqueado_item_indisponivel|itens_indisponiveis|item\s+indispon[ií]vel|acabou\s+de\s+(?:pausar|esgotar)|itens?\s+(?:ou\s+complementos?\s+)?(?:pausad[oa]s?|esgotad[oa]s?|indispon[ií]veis))\b/i.test(
        cleanAiText
      ) &&
      !/\b(?:loja\s+fechada|fora\s+do\s+hor[aá]rio\s+de\s+atendimento)\b/i.test(cleanAiText)
    ) {
      isItemUnavailableBlock = true;
    }
  }

  return {
    isItemUnavailableBlock,
    unavailableItems: collected,
    rawReason
  };
}

/**
 * Validador Estrito de 6 Portões para Resumo de Pedido Pronto para Lançamento.
 */
export function detectLaunchReadyOrderSummary({
  responseText = '',
  sessionOrderContext = null,
  domainCaps = null,
  companySettings = null,
  isStoreClosed = false,
  hasVerifiedCustomer = false,
  hasVerifiedDeliveryQuote = false,
  hasRecentOrder = false
} = {}) {
  const reject = (reason) => ({
    ready: false,
    reason,
    paymentKind: null,
    totalFormatted: null
  });

  // PORTÃO 1 — Pré-requisitos de domínio, loja aberta e ausência de pedido já criado/em voo
  if (domainCaps?.allowOrderStateMachine === false) {
    return reject('order_state_machine_disabled');
  }
  if (companySettings && evaluateAiPeriodNotice(companySettings?.ai_period_notice).isActive) {
    return reject('period_notice_active');
  }
  if (isStoreClosed) {
    return reject('store_closed');
  }
  if (hasRecentOrder) {
    return reject('recent_or_inflight_order_exists');
  }
  if (
    sessionOrderContext?.lastCreatedOrderId ||
    sessionOrderContext?.lastCreatedOrderNumber
  ) {
    return reject('order_already_created_in_session');
  }

  const cleanText = String(responseText || '')
    .replace(TOPIC_COMPLETED_TAG_REGEX, '')
    .trim();
  if (!cleanText) {
    return reject('empty_response');
  }

  if (ORDER_ALREADY_ANNOUNCED_REGEX.test(cleanText)) {
    return reject('order_already_announced_in_text');
  }

  // PORTÃO 2 — Cabeçalho explícito de Resumo + Valor Total concreto + Itens + CTA final de confirmação
  if (!SUMMARY_HEADER_REGEX.test(cleanText)) {
    return reject('missing_order_summary_header');
  }

  const totalMatch = cleanText.match(SUMMARY_TOTAL_REGEX);
  if (!totalMatch || !totalMatch[1]) {
    return reject('missing_concrete_monetary_total');
  }
  const totalFormatted = totalMatch[1].replace(/\s+/g, ' ').trim();

  if (!SUMMARY_ITEM_LINE_REGEX.test(cleanText)) {
    return reject('missing_summary_item_lines');
  }

  if (!FINAL_CONFIRMATION_CTA_REGEX.test(cleanText)) {
    return reject('missing_final_confirmation_cta');
  }

  // PORTÃO 3 — Forma de pagamento explícita e sem ambiguidade
  if (AMBIGUOUS_PAYMENT_TEXT_REGEX.test(cleanText)) {
    return reject('ambiguous_or_open_payment');
  }

  const paymentMatches = [...cleanText.matchAll(PAYMENT_LINE_GLOBAL_REGEX)];
  if (paymentMatches.length === 0) {
    return reject('missing_explicit_payment_line');
  }

  let resolvedPaymentKind = null;
  for (const pm of paymentMatches) {
    const parsed = classifyPaymentLine(pm[1]);
    if (parsed.ambiguous || !parsed.kind) {
      return reject('ambiguous_or_unspecified_payment_method');
    }
    if (resolvedPaymentKind && resolvedPaymentKind !== parsed.kind) {
      return reject('conflicting_payment_methods_in_summary');
    }
    resolvedPaymentKind = parsed.kind;
  }

  if (!resolvedPaymentKind) {
    return reject('missing_explicit_payment_line');
  }

  // PORTÃO 4 — Modalidade (Entrega vs Retirada/Salão) verificada e sem pedir CEP/endereço
  if (OPEN_ADDRESS_OR_MODALITY_QUESTION_REGEX.test(cleanText)) {
    return reject('open_fulfillment_or_address_question');
  }

  const isPickupOrDineIn = PICKUP_OR_DINEIN_SIGNAL_REGEX.test(cleanText);
  const isDelivery = DELIVERY_SIGNAL_REGEX.test(cleanText) && !(isPickupOrDineIn && !/taxa\s+de\s+entrega/i.test(cleanText));

  if (isDelivery) {
    const hasQuoteSignal =
      Boolean(hasVerifiedDeliveryQuote) || DELIVERY_FEE_IN_TEXT_REGEX.test(cleanText);
    if (!hasQuoteSignal) {
      return reject('missing_verified_delivery_quote');
    }
    if (!hasConcreteDeliveryAddressInSummary(cleanText)) {
      return reject('missing_concrete_delivery_address');
    }
  } else if (!isPickupOrDineIn) {
    return reject('missing_verified_fulfillment');
  }

  // PORTÃO 5 — Zero perguntas abertas bloqueantes (ponto, acompanhamentos, bebidas, molhos/upsells, troco, endereço)
  const questionClauses = cleanText.match(/[^.!?\r\n]*\?/g) || [];
  if (questionClauses.length === 0) {
    return reject('missing_final_confirmation_cta');
  }

  for (const rawQuestion of questionClauses) {
    const q = rawQuestion.replace(/[*_~`]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!q) continue;

    if (BLOCKING_OPEN_QUESTION_KEYWORDS_REGEX.test(q)) {
      return reject('open_blocking_question_in_summary');
    }

    if (!PURE_CONFIRMATION_QUESTION_REGEX.test(q)) {
      return reject('unrecognized_open_question_in_summary');
    }
  }

  // PORTÃO 6 — Ausência de alerta de item indisponível/pausado ou escalonamento humano no resumo
  if (SUMMARY_UNAVAILABILITY_OR_HANDOFF_REGEX.test(cleanText)) {
    return reject('summary_contains_unavailability_or_handoff');
  }

  return {
    ready: true,
    reason: 'launch_ready_summary',
    paymentKind: resolvedPaymentKind,
    totalFormatted,
    hasVerifiedCustomer: Boolean(hasVerifiedCustomer)
  };
}

/**
 * Constrói o lembrete amigável de 3 minutos após o resumo completo sem resposta.
 */
export function buildOrderConfirmation3mReminderMessage({
  customerFirstName = ''
} = {}) {
  const firstName = extractCustomerFirstName(customerFirstName);
  const greeting = firstName ? `Oi, ${firstName}! 😊` : 'Oi! 😊';
  return `${greeting} Ficou tudo certinho no resumo do seu pedido acima? Posso confirmar o envio para a cozinha?`;
}

/**
 * Constrói a mensagem de confirmação honesta de 6 minutos (`3m + 3m`) após lançamento real verificado.
 * - Para Cartão / Dinheiro: informa `Pedido Nº <orderNumber>` já enviado para não atrasar o preparo na cozinha.
 * - Para Pix (`Status=1`): envia `#<orderNumber>` + `pixPublicUrl` explicando com transparência que aguarda
 *   o pagamento/comprovante Pix para liberar o preparo na cozinha (NUNCA afirma falsamente que já está preparando!).
 */
export function buildOrderAutoLaunched6mMessage({
  customerFirstName = '',
  orderNumber = '',
  paymentKind = 'offline',
  pixPublicUrl = ''
} = {}) {
  const firstName = extractCustomerFirstName(customerFirstName);
  const greeting = firstName ? `Oi, ${firstName}!` : 'Oi!';
  const cleanOrderNum = String(orderNumber || '').replace(/^#/, '').trim();
  const cleanUrl = String(pixPublicUrl || '').trim();
  const isPix = String(paymentKind || '').trim().toLowerCase() === 'pix';

  if (isPix) {
    const orderLabel = cleanOrderNum ? `*Pedido #${cleanOrderNum}*` : 'seu pedido';
    const linkClause = cleanUrl ? `\n\n🔗 *Link para pagamento Pix:* ${cleanUrl}` : '';
    return (
      `${greeting} Como você já havia confirmado todos os detalhes anteriormente, ` +
      `já deixei o seu ${orderLabel} gerado e reservado aqui no sistema! 😊` +
      `${linkClause}\n\n` +
      `Assim que concluir o pagamento Pix${cleanUrl ? ' pelo link acima' : ''} (ou me enviar o comprovante por aqui), ` +
      `ele já entra imediatamente em preparo na cozinha! 🍔`
    );
  }

  const orderLabel = cleanOrderNum ? `*Pedido #${cleanOrderNum}*` : '*pedido*';
  return (
    `${greeting} Como você já havia confirmado todos os detalhes anteriormente, ` +
    `já lancei o seu ${orderLabel} para não atrasar o seu preparo na cozinha! 🚀🍔`
  );
}

/**
 * Constrói a mensagem transparente de substituição quando o auto-lançamento (ou Copiloto) esbarra
 * em item/complemento recém-pausado ou esgotado no GastroFood (ex.: `Banana Frita`).
 */
export function buildOrderAutoLaunchBlockedItemMessage({
  customerFirstName = '',
  unavailableItems = [],
  fallbackReason = ''
} = {}) {
  const firstName = extractCustomerFirstName(customerFirstName);
  const greeting = firstName ? `Oi, ${firstName}!` : 'Oi!';

  const parsedFallback =
    (!Array.isArray(unavailableItems) || unavailableItems.length === 0) && fallbackReason
      ? extractUnavailableItemsFromExecution({ aiText: fallbackReason }).unavailableItems
      : [];

  const sourceList =
    Array.isArray(unavailableItems) && unavailableItems.length > 0
      ? unavailableItems
      : parsedFallback;

  const cleanItems = [];
  for (const raw of sourceList) {
    const s = String(raw || '').trim();
    if (s && !cleanItems.some((e) => e.toLowerCase() === s.toLowerCase())) {
      cleanItems.push(s);
    }
  }

  if (cleanItems.length === 1) {
    return (
      `${greeting} Fui lançar o seu pedido agora na cozinha e o sistema acusou que *${cleanItems[0]}* acabou de esgotar/pausar no cardápio. 😕\n\n` +
      `Por qual outra opção disponível você prefere substituir (ou prefere retirar esse item) para eu já liberar o seu pedido imediatamente?`
    );
  }

  if (cleanItems.length > 1) {
    return (
      `${greeting} Fui lançar o seu pedido agora na cozinha e o sistema acusou que os seguintes itens acabaram de esgotar/pausar no cardápio: *${cleanItems.join(', ')}*. 😕\n\n` +
      `Por quais opções disponíveis você prefere substituir (ou prefere retirar) para eu já liberar o seu pedido imediatamente?`
    );
  }

  return (
    `${greeting} Fui lançar o seu pedido agora na cozinha e o sistema acusou que um dos itens selecionados acabou de esgotar/pausar no cardápio. 😕\n\n` +
    `Pode me confirmar por qual outra opção disponível você prefere substituir para eu já liberar o seu pedido imediatamente?`
  );
}

function isOrchestratorBotRow(bot) {
  if (!bot || typeof bot !== 'object') return false;
  const name = String(bot.name || '').toLowerCase();
  const role = String(bot.role || '').toLowerCase();
  const cat = String(bot.category || '').toLowerCase();
  return (
    name.includes('orquestrador') ||
    role === 'orquestrador' ||
    cat === 'orquestrador'
  );
}

function pickOrderCapableBot(botsData = [], instanceId = null, worker = null, companySettings = {}) {
  const allBots = Array.isArray(botsData)
    ? botsData.filter((b) => b && typeof b === 'object' && b.status === 'active')
    : [];
  const fallback = {
    id: null,
    name: companySettings?.nome_ia || 'Luna IA'
  };
  if (allBots.length === 0) return fallback;

  const isBound = (b) => {
    if (!instanceId || instanceId === 'simulador') return true;
    return Array.isArray(b.channels) && b.channels.includes(instanceId);
  };

  const isOrderCapable = (b) => {
    if (typeof worker?.detectSpecialistRole === 'function') {
      const r = worker.detectSpecialistRole(b);
      if (r === 'order' || r === 'unified') return true;
    }
    const eps = Array.isArray(b.enabled_endpoints) ? b.enabled_endpoints : [];
    return eps.includes('pedido') || eps.includes('totem_pro');
  };

  const specialists = allBots.filter((b) => !isOrchestratorBotRow(b) && b.autoReply !== false);
  const boundOrder = specialists.find((b) => isBound(b) && isOrderCapable(b));
  if (boundOrder) return boundOrder;

  const anyOrder = specialists.find((b) => isOrderCapable(b));
  if (anyOrder) return anyOrder;

  const boundAny = specialists.find((b) => isBound(b));
  return boundAny || specialists[0] || allBots[0] || fallback;
}

export class OrderConfirmationFollowUpManager {
  constructor(deps = {}) {
    this.supabase = null;
    this.nodeId = null;
    this.env = null;
    this.isInstanceAllowedForNodeFn = null;
    this.hasActiveSessionLeaseFn = null;
    this.automationWorker = null;
    this.sendWhatsAppTextFn = null;
    this.checkStoreOpenFn = null;
    this.hasRecentOrderFn = null;
    this.findPendingPixLinksFn = null;
    this.createInternalCrmNoteFn = null;
    this.dispatchPrinterAlertFn = null;

    this.firstReminderDelayMs = FIRST_REMINDER_DELAY_MS;
    this.secondAutoLaunchDelayMs = SECOND_AUTO_LAUNCH_DELAY_MS;
    this.sweepIntervalMs = SWEEP_INTERVAL_MS;
    this.maxAgeMs = MAX_AGE_MS;

    this.candidates = new Map(); // conversationId -> candidate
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
    if (deps.automationWorker !== undefined) {
      this.automationWorker = deps.automationWorker;
    }
    if (deps.sendWhatsAppTextFn !== undefined) {
      this.sendWhatsAppTextFn = deps.sendWhatsAppTextFn;
    }
    if (deps.checkStoreOpenFn !== undefined) {
      this.checkStoreOpenFn = deps.checkStoreOpenFn;
    }
    if (deps.hasRecentOrderFn !== undefined) {
      this.hasRecentOrderFn = deps.hasRecentOrderFn;
    }
    if (deps.findPendingPixLinksFn !== undefined) {
      this.findPendingPixLinksFn = deps.findPendingPixLinksFn;
    }
    if (deps.createInternalCrmNoteFn !== undefined) {
      this.createInternalCrmNoteFn = deps.createInternalCrmNoteFn;
    }
    if (deps.dispatchPrinterAlertFn !== undefined) {
      this.dispatchPrinterAlertFn = deps.dispatchPrinterAlertFn;
    }
    if (deps.firstReminderDelayMs !== undefined && Number(deps.firstReminderDelayMs) > 0) {
      this.firstReminderDelayMs = Number(deps.firstReminderDelayMs);
    }
    if (deps.secondAutoLaunchDelayMs !== undefined && Number(deps.secondAutoLaunchDelayMs) > 0) {
      this.secondAutoLaunchDelayMs = Number(deps.secondAutoLaunchDelayMs);
    }
    if (deps.sweepIntervalMs !== undefined && Number(deps.sweepIntervalMs) > 0) {
      this.sweepIntervalMs = Number(deps.sweepIntervalMs);
    }
    if (deps.maxAgeMs !== undefined && Number(deps.maxAgeMs) > 0) {
      this.maxAgeMs = Number(deps.maxAgeMs);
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
        '[OrderConfirmationFollowUpManager] Suspenso automaticamente (APP_ENV=alpha / IS_LOCAL_DEV / DISABLE_AUTO_START_SESSIONS).'
      );
      return false;
    }
    if (this.intervalId) return true;

    const intervalMs =
      Number(this.sweepIntervalMs) > 0 ? Number(this.sweepIntervalMs) : SWEEP_INTERVAL_MS;

    console.log(
      `[OrderConfirmationFollowUpManager] Inicializando monitor 3m+3m de resumos de pedido aguardando confirmação (sweep=${Math.round(
        intervalMs / 1000
      )}s)...`
    );
    this.intervalId = setInterval(() => {
      this.runSweepOnce().catch((err) => {
        console.warn(
          '[OrderConfirmationFollowUpManager] Aviso no sweep periódico:',
          err?.message || err
        );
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
    this.candidates.clear();
    this.sweepInFlight = false;
  }

  registerCandidate({
    tenantId,
    conversationId,
    contactId = null,
    instanceId = null,
    jid = null,
    phone = '',
    customerName = '',
    summaryMessageId = null,
    summaryText = '',
    summaryTimestampMs = Date.now(),
    paymentKind = 'offline'
  } = {}) {
    const cleanConvId = String(conversationId || '').trim();
    const cleanTenantId = String(tenantId || '').trim();
    if (!cleanConvId || !cleanTenantId) {
      return { registered: false, reason: 'missing_identifiers' };
    }

    const safeTs = Number.isFinite(Number(summaryTimestampMs))
      ? Number(summaryTimestampMs)
      : Date.now();

    const candidate = {
      tenantId: cleanTenantId,
      conversationId: cleanConvId,
      contactId: contactId || null,
      instanceId: instanceId || null,
      jid: jid ? String(jid).trim() : null,
      phone: String(phone || '').trim(),
      customerName: String(customerName || '').trim(),
      summaryMessageId: summaryMessageId || null,
      summaryText: String(summaryText || ''),
      summaryTimestampMs: safeTs,
      reminderTimestampMs: null,
      reminderMessageId: null,
      paymentKind: paymentKind || 'offline',
      state: 'AWAITING_3M_REMINDER',
      registeredAtMs: Date.now()
    };

    this.candidates.set(cleanConvId, candidate);
    return { registered: true, candidate };
  }

  clearCandidate({ tenantId = null, conversationId, reason = '' } = {}) {
    const cleanConvId = String(conversationId || '').trim();
    if (!cleanConvId) return false;

    const existing = this.candidates.get(cleanConvId);
    if (!existing) return false;

    const cleanTenantId = tenantId ? String(tenantId).trim() : '';
    if (cleanTenantId && existing.tenantId && existing.tenantId !== cleanTenantId) {
      return false;
    }

    this.candidates.delete(cleanConvId);
    if (reason) {
      existing.clearedReason = reason;
    }
    return true;
  }

  hasActiveCandidate({ tenantId = null, conversationId, nowMs = Date.now() } = {}) {
    const cleanConvId = String(conversationId || '').trim();
    if (!cleanConvId) return false;

    const existing = this.candidates.get(cleanConvId);
    if (!existing) return false;

    const cleanTenantId = tenantId ? String(tenantId).trim() : '';
    if (cleanTenantId && existing.tenantId && existing.tenantId !== cleanTenantId) {
      return false;
    }

    const safeNowMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    if (safeNowMs - Number(existing.summaryTimestampMs || 0) > this.maxAgeMs) {
      this.candidates.delete(cleanConvId);
      return false;
    }

    return true;
  }

  getCandidate(conversationId) {
    const cleanConvId = String(conversationId || '').trim();
    if (!cleanConvId) return null;
    return this.candidates.get(cleanConvId) || null;
  }

  async _resolveAutomationWorker() {
    if (this.automationWorker) return this.automationWorker;
    try {
      const mod = await import('./agent.js');
      return mod?.default || null;
    } catch {
      return null;
    }
  }

  async _persistOutboundMessage({
    db,
    tenantId,
    instanceId,
    conversationId,
    messageText,
    whatsappMessageId,
    rawPayloadExtra,
    nowIso
  }) {
    if (!db || typeof db.from !== 'function') return null;

    const rawPayload = {
      ...rawPayloadExtra,
      bot_name: 'Luna IA',
      metadata: rawPayloadExtra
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
      metadata: rawPayloadExtra,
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

  async _dispatchOutboundWhatsAppMessage({
    db,
    worker,
    candidate,
    conv,
    contact,
    messageText,
    rawPayloadExtra,
    nowIso
  }) {
    const tenantId = conv.tenant_id || candidate.tenantId;
    const instanceId = conv.instance_id || candidate.instanceId || null;
    const rawPhoneDigits = String(contact?.phone || candidate.phone || '').replace(/\D/g, '');
    const jid =
      contact?.whatsapp_jid ||
      candidate?.jid ||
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
        contactId: conv.contact_id || contact?.id || null,
        jid,
        phone: contact?.phone || rawPhoneDigits,
        text: messageText,
        messageText,
        metadata: rawPayloadExtra,
        rawPayload: rawPayloadExtra,
        candidate,
        conv,
        contact
      });

      if (customRes && customRes.sent === false) {
        return { sent: false, reason: customRes.reason || 'custom_sender_rejected' };
      }

      const msgId =
        customRes?.messageId ||
        customRes?.key?.id ||
        `ORD_CONFIRM_${conv.id}_${Date.now()}`;

      let savedMsg = null;
      if (!customRes?.persistedInDb) {
        savedMsg = await this._persistOutboundMessage({
          db,
          tenantId,
          instanceId,
          conversationId: conv.id,
          messageText,
          whatsappMessageId: msgId,
          rawPayloadExtra,
          nowIso
        });
      }

      return {
        sent: true,
        messageId: msgId,
        savedMessageId: savedMsg?.id || customRes?.savedMessageId || null,
        usedProductionSendFinal: false
      };
    }

    // 2. Production dispatch mirroring `pix-followup-manager.js` (`sessionManager` + `AutomationWorker.sendFinalResponse`)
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

    const activeWorker = worker || (await this._resolveAutomationWorker());
    if (activeWorker && typeof activeWorker.sendFinalResponse === 'function') {
      try {
        const workerRes = await activeWorker.sendFinalResponse(
          {
            tenantId,
            instanceId,
            conversationId: conv.id,
            contactId: conv.contact_id || contact?.id || null,
            jid,
            botSettings: { name: 'Luna IA' },
            sock: liveSock || { ws: { isClosed: true } },
            botDelay: 1,
            supabaseClient: db
          },
          messageText,
          {
            allowShortDelay: true,
            forceDeliverIfNotCancelled: true,
            supabaseClient: db,
            extraRawPayload: {
              ...rawPayloadExtra,
              metadata: rawPayloadExtra
            }
          }
        );
        return {
          sent: Boolean(workerRes?.sent),
          reason: workerRes?.reason || null,
          usedProductionSendFinal: true
        };
      } catch {}
    }

    // 3. Direct socket fallback
    if (liveSock && typeof liveSock.sendMessage === 'function') {
      const msgRes = await liveSock.sendMessage(jid, { text: messageText });
      const msgId = msgRes?.key?.id || `ORD_CONFIRM_${conv.id}_${Date.now()}`;
      const savedMsg = await this._persistOutboundMessage({
        db,
        tenantId,
        instanceId,
        conversationId: conv.id,
        messageText,
        whatsappMessageId: msgId,
        rawPayloadExtra,
        nowIso
      });
      return {
        sent: true,
        messageId: msgId,
        savedMessageId: savedMsg?.id || null,
        usedProductionSendFinal: false
      };
    }

    return { sent: false, reason: 'no_whatsapp_dispatcher_available' };
  }

  _hasPendingInboundWorkerJob(worker, conversationId) {
    if (!worker?.pendingJobs || typeof worker.pendingJobs.entries !== 'function') {
      return false;
    }
    const direct = worker.pendingJobs.get?.(conversationId);
    if (direct && !direct.cancelled) return true;

    for (const [, job] of worker.pendingJobs.entries()) {
      if (!job || job.cancelled) continue;
      if (job.params?.conversationId === conversationId) return true;
    }
    return false;
  }

  _inspectPostSummaryMessages(messages = [], liveCandidate, stage = 'AWAITING_3M_REMINDER') {
    const summaryTs = Number(liveCandidate.summaryTimestampMs || 0);
    const reminderTs = Number(liveCandidate.reminderTimestampMs || 0);
    const anchorMs = stage === 'REMINDER_3M_SENT' && reminderTs > 0 ? reminderTs : summaryTs;

    let existingReminderRow = null;

    for (const m of Array.isArray(messages) ? messages : []) {
      if (!m || typeof m !== 'object') continue;

      if (liveCandidate.summaryMessageId && String(m.id) === String(liveCandidate.summaryMessageId)) {
        continue;
      }

      const mTs = m.timestamp ? new Date(m.timestamp).getTime() : 0;
      const stageTag =
        m?.raw_payload?.order_confirmation_followup_stage ||
        m?.metadata?.order_confirmation_followup_stage ||
        m?.raw_payload?.metadata?.order_confirmation_followup_stage ||
        '';

      if (stageTag === 'auto_launched_6m' || stageTag === 'auto_launch_blocked_item') {
        if (!mTs || mTs >= summaryTs - 2000) {
          return { abort: true, reason: 'already_processed_stage2_in_db' };
        }
      }

      if (
        stageTag === 'reminder_3m' ||
        (liveCandidate.reminderMessageId && String(m.id) === String(liveCandidate.reminderMessageId))
      ) {
        if (!mTs || mTs >= summaryTs - 2000) {
          existingReminderRow = m;
        }
        continue;
      }

      const sender = String(m.sender_type || '').trim().toLowerCase();
      const dir = String(m.direction || '').trim().toLowerCase();
      const txt = String(m.text_content || m.transcription || '').trim();

      // Skip the summary message itself when `summaryMessageId` wasn't passed or timestamp rounded
      const isOutboundBot =
        sender === 'bot' || dir === 'outbound' || dir === 'outgoing';
      if (
        isOutboundBot &&
        mTs > 0 &&
        Math.abs(mTs - summaryTs) <= 5000 &&
        ((liveCandidate.summaryText && txt === liveCandidate.summaryText.trim()) ||
          SUMMARY_HEADER_REGEX.test(txt))
      ) {
        continue;
      }

      // Only inspect messages strictly after summaryTs (and for non-client outbound messages, > anchorMs)
      if (mTs > 0 && mTs <= summaryTs) {
        continue;
      }

      const isClientInbound =
        sender === 'client' || dir === 'inbound' || dir === 'incoming';
      if (isClientInbound) {
        return { abort: true, reason: 'customer_replied' };
      }

      const isHumanOperator =
        sender === 'human' || sender === 'agent' || sender === 'user';
      if (isHumanOperator) {
        return { abort: true, reason: 'human_operator_intervened' };
      }

      if (txt && ORDER_OR_PDV_ACTIVITY_REGEX.test(txt)) {
        return { abort: true, reason: 'order_or_pdv_message_detected' };
      }

      if (mTs > anchorMs + 1000) {
        return { abort: true, reason: 'subsequent_conversation_activity' };
      }
    }

    return { abort: false, existingReminderRow };
  }

  async _processCandidateInLock(snapshotCandidate, { db, worker, safeNowMs, nowIso }) {
    const convId = snapshotCandidate.conversationId;
    const liveCandidate = this.candidates.get(convId);
    if (!liveCandidate) {
      return { conversationId: convId, action: 'aborted', reason: 'candidate_cleared_before_lock' };
    }

    const abortAndClear = (reason) => {
      this.clearCandidate({
        tenantId: liveCandidate.tenantId,
        conversationId: convId,
        reason
      });
      return { conversationId: convId, action: 'cleared', reason };
    };

    if (safeNowMs - Number(liveCandidate.summaryTimestampMs || 0) > this.maxAgeMs) {
      return abortAndClear('expired_max_age');
    }

    if (this._hasPendingInboundWorkerJob(worker, convId)) {
      return abortAndClear('inbound_turn_in_flight');
    }

    // 1. Load conversation & contact
    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select(
        'id, tenant_id, contact_id, instance_id, status, ai_paused, ai_paused_manually, snoozed_until, last_message_at, last_message_preview'
      )
      .eq('id', convId)
      .maybeSingle();

    if (convErr || !conv) {
      return abortAndClear('conversation_not_found');
    }

    const effectiveTenantId = conv.tenant_id || liveCandidate.tenantId;
    const effectiveInstanceId = conv.instance_id || liveCandidate.instanceId || null;

    // 2. Re-verify node permission & active session lease
    if (typeof this.isInstanceAllowedForNodeFn === 'function' && effectiveInstanceId) {
      if (!this.isInstanceAllowedForNodeFn(effectiveInstanceId, effectiveTenantId)) {
        return abortAndClear('node_disallowed');
      }
    }

    if (typeof this.hasActiveSessionLeaseFn === 'function' && effectiveInstanceId) {
      const hasLease = await this.hasActiveSessionLeaseFn({
        instanceId: effectiveInstanceId,
        tenantId: effectiveTenantId,
        supabase: db,
        nodeId: this.nodeId
      });
      if (!hasLease) {
        return abortAndClear('no_session_lease');
      }
    }

    // 3. Re-verify conversation & contact active AI eligibility
    const convStatus = String(conv.status || '').trim().toLowerCase();
    if (
      convStatus === 'resolved' ||
      convStatus === 'closed' ||
      convStatus === 'snoozed' ||
      conv.ai_paused === true ||
      conv.ai_paused_manually === true
    ) {
      return abortAndClear('conversation_resolved_or_paused');
    }

    if (conv.snoozed_until) {
      const snoozeMs = new Date(conv.snoozed_until).getTime();
      if (Number.isFinite(snoozeMs) && snoozeMs > safeNowMs) {
        return abortAndClear('conversation_snoozed');
      }
    }

    const resolvedContactId = conv.contact_id || liveCandidate.contactId || null;
    let contact = null;
    if (resolvedContactId) {
      const { data: cRow } = await db
        .from('contacts')
        .select(
          'id, tenant_id, name, custom_name, phone, whatsapp_jid, is_blocked, bot_status, bot_paused_until, id_gastro_food, customer_profile'
        )
        .eq('id', resolvedContactId)
        .maybeSingle();
      contact = cRow || null;
    }

    if (!contact || contact.is_blocked === true) {
      return abortAndClear('contact_missing_or_blocked');
    }
    if (String(contact.bot_status || '').trim().toLowerCase() === 'paused') {
      return abortAndClear('contact_bot_paused');
    }
    if (contact.bot_paused_until) {
      const pausedUntilMs = new Date(contact.bot_paused_until).getTime();
      if (Number.isFinite(pausedUntilMs) && pausedUntilMs > safeNowMs) {
        return abortAndClear('contact_bot_paused_until_active');
      }
    }

    // 4. Query `messages` in `conversationId` since summaryTimestampMs
    const queryCutoffIso = new Date(
      Math.max(0, Number(liveCandidate.summaryTimestampMs || safeNowMs) - 2000)
    ).toISOString();
    const { data: postMsgsRaw } = await db
      .from('messages')
      .select('id, sender_type, direction, message_type, text_content, transcription, timestamp, metadata, raw_payload')
      .eq('conversation_id', conv.id)
      .gte('timestamp', queryCutoffIso)
      .order('timestamp', { ascending: true })
      .limit(40);

    const postCheck = this._inspectPostSummaryMessages(
      Array.isArray(postMsgsRaw) ? postMsgsRaw : [],
      liveCandidate,
      liveCandidate.state
    );
    if (postCheck.abort) {
      return abortAndClear(postCheck.reason);
    }

    // Idempotency recovery: if Stage 1 reminder is already in DB, advance state instead of duplicating
    if (
      liveCandidate.state === 'AWAITING_3M_REMINDER' &&
      postCheck.existingReminderRow
    ) {
      const existingTs = postCheck.existingReminderRow.timestamp
        ? new Date(postCheck.existingReminderRow.timestamp).getTime()
        : safeNowMs;
      liveCandidate.state = 'REMINDER_3M_SENT';
      liveCandidate.reminderTimestampMs = Number.isFinite(existingTs) ? existingTs : safeNowMs;
      liveCandidate.reminderMessageId = postCheck.existingReminderRow.id || null;

      if (safeNowMs - liveCandidate.reminderTimestampMs < this.secondAutoLaunchDelayMs) {
        return {
          conversationId: conv.id,
          action: 'synced_existing_reminder_3m',
          sent: false
        };
      }
    }

    // 5. Load company settings & re-verify firewall recent/in-flight order + live store open status
    let companyName = '';
    let companySettings = {};
    if (effectiveTenantId) {
      try {
        const { data: comp } = await db
          .from('companies')
          .select('id, name, settings')
          .eq('id', effectiveTenantId)
          .maybeSingle();
        if (typeof comp?.name === 'string') companyName = comp.name;
        if (comp?.settings && typeof comp.settings === 'object') {
          companySettings = comp.settings;
        }
      } catch {}
    }

    if (evaluateAiPeriodNotice(companySettings?.ai_period_notice, safeNowMs).isActive) {
      return abortAndClear('period_notice_active');
    }

    const cleanStoreId = cleanGastrofoodUuid(companySettings?.gfood_store_id || '');
    const effectivePhone = contact.phone || liveCandidate.phone || '';

    const checkRecentOrder =
      this.hasRecentOrderFn || hasRecentSubmittedOrInFlightGastrofoodOrder;
    if (
      checkRecentOrder({
        tenantId: effectiveTenantId,
        conversationId: conv.id,
        storeId: cleanStoreId,
        phone: effectivePhone
      })
    ) {
      return abortAndClear('recent_or_inflight_order_exists');
    }

    if (cleanStoreId || typeof this.checkStoreOpenFn === 'function') {
      const checkOpen = this.checkStoreOpenFn || checkGastrofoodStoreOpen;
      const storeOpenRes = await checkOpen({
        storeId: cleanStoreId,
        companySettings,
        forceRefresh: true
      }).catch(() => ({ ok: false, open: null }));
      if (storeOpenRes?.open === false) {
        return abortAndClear('store_closed');
      }
    }

    const customerDisplayName =
      contact.custom_name ||
      contact.name ||
      liveCandidate.customerName ||
      contact.customer_profile?.full_name ||
      '';

    // =========================================================================
    // STAGE 1: 3-Minute Friendly Reminder (`AWAITING_3M_REMINDER` -> `REMINDER_3M_SENT`)
    // =========================================================================
    if (liveCandidate.state === 'AWAITING_3M_REMINDER') {
      if (safeNowMs - Number(liveCandidate.summaryTimestampMs || 0) < this.firstReminderDelayMs) {
        return { conversationId: conv.id, action: 'waiting_3m_reminder', sent: false };
      }

      const reminderText = buildOrderConfirmation3mReminderMessage({
        customerFirstName: customerDisplayName
      });

      const stage1Payload = {
        automated_nudge: true,
        order_confirmation_followup_stage: 'reminder_3m'
      };

      const dispatchRes = await this._dispatchOutboundWhatsAppMessage({
        db,
        worker,
        candidate: liveCandidate,
        conv,
        contact,
        messageText: reminderText,
        rawPayloadExtra: stage1Payload,
        nowIso
      });

      if (!dispatchRes?.sent) {
        return {
          conversationId: conv.id,
          stage: 'reminder_3m',
          sent: false,
          reason: dispatchRes?.reason || 'reminder_dispatch_failed'
        };
      }

      liveCandidate.state = 'REMINDER_3M_SENT';
      liveCandidate.reminderTimestampMs = dispatchRes.usedProductionSendFinal
        ? Math.max(safeNowMs, Date.now())
        : safeNowMs;
      liveCandidate.reminderMessageId =
        dispatchRes.savedMessageId || dispatchRes.messageId || null;

      return {
        conversationId: conv.id,
        stage: 'reminder_3m',
        sent: true,
        messageText: reminderText
      };
    }

    // =========================================================================
    // STAGE 2: +3-Minute Auto-Launch (`REMINDER_3M_SENT` -> One-Shot `AUTO_LAUNCHING`)
    // =========================================================================
    if (liveCandidate.state === 'REMINDER_3M_SENT') {
      if (
        safeNowMs - Number(liveCandidate.reminderTimestampMs || 0) <
        this.secondAutoLaunchDelayMs
      ) {
        return { conversationId: conv.id, action: 'waiting_6m_auto_launch', sent: false };
      }

      liveCandidate.state = 'AUTO_LAUNCHING';
      try {
        const activeWorker = worker || (await this._resolveAutomationWorker());
        if (!activeWorker || typeof activeWorker.generateResponse !== 'function') {
          return {
            conversationId: conv.id,
            stage: 'auto_launch_technical_failure',
            sent: false,
            autoLaunched: false,
            reason: 'automation_worker_unavailable'
          };
        }

        let botsData = [];
        let baseInstructions = companySettings?.bot_instructions || '';
        try {
          const [botsRes, instRes] = await Promise.all([
            db.from('bots').select('*').eq('tenant_id', effectiveTenantId),
            effectiveInstanceId && effectiveInstanceId !== 'simulador'
              ? db
                  .from('whatsapp_instances')
                  .select('settings')
                  .eq('id', effectiveInstanceId)
                  .maybeSingle()
              : Promise.resolve({ data: null })
          ]);
          if (Array.isArray(botsRes?.data)) botsData = botsRes.data;
          if (instRes?.data?.settings?.bot_instructions) {
            baseInstructions = instRes.data.settings.bot_instructions;
          }
        } catch {}

        const chosenBot = pickOrderCapableBot(
          botsData,
          effectiveInstanceId,
          activeWorker,
          companySettings
        );
        const botSettings = {
          ...(chosenBot && typeof chosenBot === 'object' ? chosenBot : {}),
          is_simulation: true,
          copilot_authorized: true
        };

        const rawPhoneDigits = String(effectivePhone || '').replace(/\D/g, '');
        const rawJid =
          contact.whatsapp_jid ||
          liveCandidate.jid ||
          (rawPhoneDigits ? `${rawPhoneDigits}@s.whatsapp.net` : '');

        const autoConfirmPrompt =
          '[AUTO-CONFIRMAÇÃO POR TEMPO ESGOTADO (3M+3M APÓS RESUMO COMPLETO ACORDADO)]: ' +
          'O cliente já escolheu e concordou com todos os itens, modalidade/endereço e forma de pagamento no resumo acima e não respondeu após o lembrete de 3 minutos. ' +
          'Execute AGORA a ferramenta Enviar_pedido_gastrofood com os dados exatos do resumo (e Iniciar_transacao_pix caso a forma de pagamento do resumo seja Pix). ' +
          'NÃO invente dados e NÃO altere itens.';

        let capturedCtx = null;
        const aiOutput = await activeWorker.generateResponse({
          tenantId: effectiveTenantId,
          instanceId: effectiveInstanceId || 'simulador',
          conversationId: conv.id,
          contactId: contact.id,
          jid: rawJid,
          textMessage: autoConfirmPrompt,
          messageType: 'text',
          botId: botSettings.id || null,
          botSettings,
          sock: null,
          botDelay: 0,
          botInstructions: baseInstructions,
          supabaseClient: db,
          onSessionContext: (ctx) => {
            capturedCtx = ctx;
          }
        });

        const orderNumber = String(capturedCtx?.lastCreatedOrderNumber || '')
          .replace(/^#/, '')
          .trim();
        const orderId = String(capturedCtx?.lastCreatedOrderId || '').trim();

        // CASE A: REAL ORDER LAUNCH SUCCEEDED
        if (orderNumber || orderId) {
          const displayOrderNumber = orderNumber || orderId;
          const isPixPayment =
            String(liveCandidate.paymentKind || '').toLowerCase() === 'pix' ||
            /pix/i.test(String(capturedCtx?.lastCreatedOrderPagto || ''));

          let pixPublicUrl = String(capturedCtx?.lastPixPublicUrl || '').trim();
          if (!pixPublicUrl && isPixPayment) {
            const findPixFn =
              this.findPendingPixLinksFn || findPendingPixLinksForConversation;
            const pendingLinks = await findPixFn({
              tenantId: effectiveTenantId,
              conversationId: conv.id,
              orderId: orderId || null,
              orderNumber: orderNumber || null,
              supabaseClient: db
            }).catch(() => []);

            if (Array.isArray(pendingLinks) && pendingLinks[0]?.shortCode) {
              const baseUrl = resolvePixPublicBaseUrl(this.env || process.env);
              pixPublicUrl = `${baseUrl}/pix/${pendingLinks[0].shortCode}`;
            } else if (typeof aiOutput === 'string') {
              const urlMatch = aiOutput.match(/https?:\/\/[^\s)]+\/pix\/[A-Za-z0-9]{6,24}/i);
              if (urlMatch) pixPublicUrl = urlMatch[0];
            }
          }

          const effectivePaymentKind =
            isPixPayment || pixPublicUrl ? 'pix' : liveCandidate.paymentKind;

          const confirmText = buildOrderAutoLaunched6mMessage({
            customerFirstName: customerDisplayName,
            orderNumber: displayOrderNumber,
            paymentKind: effectivePaymentKind,
            pixPublicUrl
          });

          const stage2Payload = {
            automated_nudge: true,
            order_confirmation_followup_stage: 'auto_launched_6m',
            order_number: orderNumber || null,
            order_id: orderId || null,
            payment_kind: effectivePaymentKind
          };

          const dispatchRes = await this._dispatchOutboundWhatsAppMessage({
            db,
            worker: activeWorker,
            candidate: liveCandidate,
            conv,
            contact,
            messageText: confirmText,
            rawPayloadExtra: stage2Payload,
            nowIso
          });

          return {
            conversationId: conv.id,
            stage: 'auto_launched_6m',
            sent: Boolean(dispatchRes?.sent),
            autoLaunched: true,
            orderNumber: orderNumber || null,
            orderId: orderId || null,
            paymentKind: effectivePaymentKind,
            pixPublicUrl: pixPublicUrl || null,
            messageText: confirmText
          };
        }

        // CASE B: NO ORDER CREATED — Inspect toolExecutionHistory for unavailable items vs technical error
        const unavailableAnalysis = extractUnavailableItemsFromExecution({
          toolExecutionHistory: capturedCtx?.toolExecutionHistory || [],
          lastBlockedUnavailableItems: capturedCtx?.lastBlockedUnavailableItems || [],
          aiText: String(aiOutput || '')
        });

        const recordNoteFn = this.createInternalCrmNoteFn || createInternalCrmNote;

        if (unavailableAnalysis.isItemUnavailableBlock) {
          const blockedMsg = buildOrderAutoLaunchBlockedItemMessage({
            customerFirstName: customerDisplayName,
            unavailableItems: unavailableAnalysis.unavailableItems,
            fallbackReason: unavailableAnalysis.rawReason
          });

          const blockedPayload = {
            automated_nudge: true,
            order_confirmation_followup_stage: 'auto_launch_blocked_item',
            unavailable_items: unavailableAnalysis.unavailableItems
          };

          const dispatchRes = await this._dispatchOutboundWhatsAppMessage({
            db,
            worker: activeWorker,
            candidate: liveCandidate,
            conv,
            contact,
            messageText: blockedMsg,
            rawPayloadExtra: blockedPayload,
            nowIso
          });

          await recordNoteFn({
            supabase: db,
            tenantId: effectiveTenantId,
            contactId: contact.id,
            conversationId: conv.id,
            category: 'ai_reported_anomaly',
            title: 'Auto-confirmação (3m+3m) bloqueada por item esgotado/pausado no GastroFood',
            difficulty: `Ao tentar lançar automaticamente o pedido após 6 minutos sem resposta do cliente, o GastroFood bloqueou por indisponibilidade de: ${
              unavailableAnalysis.unavailableItems.join(', ') ||
              unavailableAnalysis.rawReason ||
              'item pausado'
            }.`,
            actionTaken:
              'Enviada mensagem transparente ao cliente no WhatsApp perguntando por qual opção deseja substituir para liberar o pedido imediatamente.',
            nowMs: safeNowMs
          }).catch(() => {});

          return {
            conversationId: conv.id,
            stage: 'auto_launch_blocked_item',
            sent: Boolean(dispatchRes?.sent),
            autoLaunched: false,
            blockedByUnavailableItem: true,
            unavailableItems: unavailableAnalysis.unavailableItems,
            messageText: blockedMsg
          };
        }

        // Technical / non-availability failure: NEVER send a fake launch message to customer!
        const techReason =
          unavailableAnalysis.rawReason ||
          String(aiOutput || 'O pedido não retornou número/ID confirmado no GastroFood.').trim();

        let printerDispatched = false;
        if (!capturedCtx?.orderAlertHandledWithoutPause) {
          const printerFn = this.dispatchPrinterAlertFn || dispatchAvisoImpressao;
          const alertMsg = buildOrderFailurePrinterMessage({
            contactInfo: contact,
            errorReason: techReason
          });
          const printerRes = await printerFn({
            companySettings,
            message: alertMsg,
            action: 'Aviso Impressao Alerta AutoConfirmacao 6m',
            tenantId: effectiveTenantId
          }).catch(() => ({ dispatched: false }));
          printerDispatched = Boolean(printerRes?.dispatched);
        }

        await recordNoteFn({
          supabase: db,
          tenantId: effectiveTenantId,
          contactId: contact.id,
          conversationId: conv.id,
          category: 'human_handoff',
          title: 'Falha técnica na auto-confirmação de pedido (3m+3m) — verificar atendimento',
          difficulty:
            'O resumo do pedido permaneceu sem resposta após o lembrete de 3m, porém a tentativa automática de lançamento aos 6m não gerou pedido no GastroFood.',
          technicalReason: techReason,
          escalationReason:
            'Nenhuma confirmação falsa foi enviada ao cliente. Verifique o resumo na conversa e finalize ou oriente o cliente.',
          actionTaken: 'Registrado alerta operacional interno sem enviar confirmação falsa no WhatsApp.',
          printerAlertDispatched: printerDispatched,
          printerAlertStatus: printerDispatched ? 'dispatched' : 'unavailable',
          nowMs: safeNowMs
        }).catch(() => {});

        return {
          conversationId: conv.id,
          stage: 'auto_launch_technical_failure',
          sent: false,
          autoLaunched: false,
          blockedByUnavailableItem: false,
          reason: techReason,
          companyName
        };
      } finally {
        this.clearCandidate({
          tenantId: liveCandidate.tenantId,
          conversationId: conv.id,
          reason: 'stage2_one_shot_finalized'
        });
      }
    }

    return { conversationId: conv.id, action: 'noop', state: liveCandidate.state };
  }

  async runSweepOnce({ nowMs = Date.now(), forceRun = false } = {}) {
    if (!forceRun && this.isSuspendedByEnv()) {
      return {
        swept: 0,
        remindersSent: 0,
        autoLaunched: 0,
        blockedItemsNotified: 0,
        results: [],
        suspended: true
      };
    }
    if (this.sweepInFlight) {
      return {
        swept: 0,
        remindersSent: 0,
        autoLaunched: 0,
        blockedItemsNotified: 0,
        results: [],
        skippedInFlight: true
      };
    }
    if (this.candidates.size === 0) {
      return {
        swept: 0,
        remindersSent: 0,
        autoLaunched: 0,
        blockedItemsNotified: 0,
        results: []
      };
    }
    if (!this.supabase || typeof this.supabase.from !== 'function') {
      return {
        swept: 0,
        remindersSent: 0,
        autoLaunched: 0,
        blockedItemsNotified: 0,
        results: [],
        reason: 'missing_supabase'
      };
    }

    this.sweepInFlight = true;
    try {
      const safeNowMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
      const nowIso = new Date(safeNowMs).toISOString();
      const snapshot = [...this.candidates.values()];
      const worker = await this._resolveAutomationWorker();

      const results = [];
      let remindersSent = 0;
      let autoLaunched = 0;
      let blockedItemsNotified = 0;

      for (const candidate of snapshot) {
        if (!candidate?.conversationId) continue;

        if (safeNowMs - Number(candidate.summaryTimestampMs || 0) > this.maxAgeMs) {
          this.clearCandidate({
            tenantId: candidate.tenantId,
            conversationId: candidate.conversationId,
            reason: 'expired_max_age'
          });
          results.push({
            conversationId: candidate.conversationId,
            action: 'cleared',
            reason: 'expired_max_age'
          });
          continue;
        }

        if (
          candidate.state === 'AWAITING_3M_REMINDER' &&
          safeNowMs - Number(candidate.summaryTimestampMs || 0) < this.firstReminderDelayMs
        ) {
          results.push({
            conversationId: candidate.conversationId,
            action: 'waiting_3m_reminder',
            sent: false
          });
          continue;
        }

        if (
          candidate.state === 'REMINDER_3M_SENT' &&
          safeNowMs - Number(candidate.reminderTimestampMs || 0) < this.secondAutoLaunchDelayMs
        ) {
          results.push({
            conversationId: candidate.conversationId,
            action: 'waiting_6m_auto_launch',
            sent: false
          });
          continue;
        }

        if (candidate.state === 'AUTO_LAUNCHING') {
          continue;
        }

        const runSerialized =
          typeof worker?.turnCoordinator?.runSerialized === 'function'
            ? (fn) => worker.turnCoordinator.runSerialized(candidate.conversationId, fn)
            : (fn) => fn();

        try {
          const outcome = await runSerialized(() =>
            this._processCandidateInLock(candidate, {
              db: this.supabase,
              worker,
              safeNowMs,
              nowIso
            })
          );
          results.push(outcome);
          if (outcome?.stage === 'reminder_3m' && outcome.sent) {
            remindersSent += 1;
          } else if (outcome?.stage === 'auto_launched_6m' && outcome.autoLaunched) {
            autoLaunched += 1;
          } else if (outcome?.stage === 'auto_launch_blocked_item' && outcome.sent) {
            blockedItemsNotified += 1;
          }
        } catch (err) {
          results.push({
            conversationId: candidate.conversationId,
            action: 'exception',
            error: err?.message || String(err)
          });
        }
      }

      return {
        swept: snapshot.length,
        remindersSent,
        autoLaunched,
        blockedItemsNotified,
        results
      };
    } finally {
      this.sweepInFlight = false;
    }
  }
}

export const orderConfirmationFollowUpManager = new OrderConfirmationFollowUpManager();
export default orderConfirmationFollowUpManager;
