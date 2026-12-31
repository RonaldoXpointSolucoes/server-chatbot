import { isTechnicalSupportContext } from './domain-capabilities.js';

export const DEFAULT_FAIL_CLOSED_TOTEM_URL = 'https://totem.xpointsolucoes.com.br';

function normalizeAsciiLower(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function parseBrazilianCurrencyToCents(raw) {
  const clean = String(raw || '').replace(/R\$\s*/gi, '').trim();
  if (!clean) return null;

  if (clean.includes(',')) {
    const normalized = clean.replace(/\./g, '').replace(',', '.');
    const parsed = Number.parseFloat(normalized);
    return Number.isFinite(parsed) ? Math.round(parsed * 100) : null;
  }

  if (/^\d{1,3}(\.\d{3})+$/.test(clean)) {
    const parsed = Number.parseInt(clean.replace(/\./g, ''), 10);
    return Number.isFinite(parsed) ? parsed * 100 : null;
  }

  if (/^\d+\.\d{1,2}$/.test(clean)) {
    const parsed = Number.parseFloat(clean);
    return Number.isFinite(parsed) ? Math.round(parsed * 100) : null;
  }

  if (/^\d+$/.test(clean)) {
    const parsed = Number.parseInt(clean, 10);
    return Number.isFinite(parsed) ? parsed * 100 : null;
  }

  return null;
}

export function extractMonetaryAmountsFromText(text) {
  const raw = String(text || '');
  if (!raw.trim()) return [];

  const seenRanges = [];
  const matches = [];

  const registerMatch = (fullMatchIndex, fullMatchLength, rawAmount, kind) => {
    const end = fullMatchIndex + fullMatchLength;
    const overlaps = seenRanges.some(
      (r) => !(end <= r.start || fullMatchIndex >= r.end)
    );
    if (overlaps) return;

    const cents = parseBrazilianCurrencyToCents(rawAmount);
    if (cents === null || !Number.isFinite(cents)) return;
    seenRanges.push({ start: fullMatchIndex, end });
    matches.push({ raw: rawAmount, cents, kind, index: fullMatchIndex });
  };

  // 1. Notação explícita R$ X.XXX,XX ou R$ XXX
  const explicitBrlRegex = /R\$\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/gi;
  for (const m of raw.matchAll(explicitBrlRegex)) {
    registerMatch(m.index ?? 0, m[0].length, m[1], 'explicit_brl');
  }

  // 2. Valor acompanhado da palavra "reais" ou "real"
  const reaisWordRegex = /\b(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:reais|real)\b/gi;
  for (const m of raw.matchAll(reaisWordRegex)) {
    registerMatch(m.index ?? 0, m[0].length, m[1], 'word_reais');
  }

  // 3. Parcelas com valor numérico (ex: "10x de 125,73" ou "10x 125,73" sem "R$")
  const installmentRegex = /(?:^|[\s(])(?:[1-9]|1[0-9]|24)x\s+(?:de\s+)?(?:R\$\s*)?(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+,\d{1,2})(?![\d"%]|\s*(?:mm|cm|kg|gb|mb|ghz|mhz|pol))/gi;
  for (const m of raw.matchAll(installmentRegex)) {
    registerMatch(m.index ?? 0, m[0].length, m[1], 'installment_value');
  }

  // 4. Números precedidos por verbo/rótulo de preço mesmo sem R$ (ex: "fica em 2.499,00" ou "custa 2499")
  const contextualPriceRegex =
    /(?:custa(?:m)?|valor(?:\s+(?:de|atual|final|total))?|pre[çc]o(?:\s+(?:de|atual|final|total))?|fica(?:\s+em)?|sai(?:\s+por)?|total(?:iza)?(?:\s+(?:de|em))?|por\s+apenas|sinal\s+de)\s*[:\-]?\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d{2,6},\d{2}|\d{3,6})(?![\d.,/%"]|\s*(?:%|mm|cm|m\b|kg|gb|tb|mb|ghz|mhz|polegadas|pol|horas?|h\b|dias?|meses|anos?|x\b))/gi;
  for (const m of raw.matchAll(contextualPriceRegex)) {
    registerMatch(m.index ?? 0, m[0].length, m[1], 'contextual_price');
  }

  return matches.sort((a, b) => a.index - b.index);
}

export function extractPixReferencesFromText(text) {
  const raw = String(text || '');
  if (!raw.trim()) return [];

  const refs = [];
  const seen = new Set();
  const pushRef = (kind, value) => {
    const clean = String(value || '').trim();
    if (!clean) return;
    const key = `${kind}:${clean.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    refs.push({ kind, value: clean });
  };

  // 1. Código EMV PIX Copia-e-Cola oficial
  const emvRegex = /\b000201[0-9A-Za-z.\-/_*+@]{20,}/g;
  for (const m of raw.matchAll(emvRegex)) {
    pushRef('emv_code', m[0]);
  }

  // 2. Qualquer referência explícita a chave PIX ou divulgação de dados PIX
  const hasPixKeyword = /\bpix\b|\bcora\b/i.test(raw);
  if (hasPixKeyword) {
    const uuidRegex = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
    for (const m of raw.matchAll(uuidRegex)) {
      pushRef('pix_uuid_key', m[0]);
    }

    const chavePixPhraseRegex = /\bchave\s*(?:do\s*|de\s*)?pix\b[^\n.;!?]{0,120}/gi;
    for (const m of raw.matchAll(chavePixPhraseRegex)) {
      pushRef('pix_key_disclosure', m[0]);
    }

    const pixRecipientRegex =
      /\bpix\s*(?:[:\-]|cnpj|cpf|email|e-mail|aleat[oó]ria|celular|telefone|copia\s*e\s*cola|para\s+pagamento)\s*[:\-]?\s*([^\n.;!?]{2,140})/gi;
    for (const m of raw.matchAll(pixRecipientRegex)) {
      const fullMatch = String(m[0] || '');
      const candidate = (m[1] || fullMatch).trim();
      const strippedCandidate = candidate.replace(/^[*_~`>\s()[\]-]+/, '').trim();
      const normCandidate = normalizeAsciiLower(strippedCandidate);
      // Se o conteúdo após "PIX Copia e Cola:" for um código EMV (000201...), ele já é validado pelo emvRegex
      if (/^000201[0-9A-Za-z]/i.test(strippedCandidate)) continue;
      // Permite legendas de preço ou forma de pagamento ("PIX: **R$ 1.790,00**", "PIX: à vista", "PIX: via Mercado Pago", "PIX: geramos no checkout")
      // desde que NÃO traga chave/CPF/CNPJ/email/telefone de destinatário.
      const hasRecipientKeyField = /\b(?:cnpj|cpf|email|e-mail|aleat[oó]ria|celular|telefone|chave)\b/i.test(fullMatch);
      const isCurrencyOrMethodCaption =
        !hasRecipientKeyField &&
        (
          /^(?:r\$|\d{1,3}(?:\.\d{3})*(?:,\d{2})?\b)/i.test(strippedCandidate) ||
          /^(?:a\s+vista|com\s+desconto|confirmado|ou\s+cartao|mercado\s+pago|qr\s*code|link\s+de\s+pagamento|gerado\s+no|geramos\s+no|no\s+checkout|no\s+valor\s+de|pagamento|direto\s+no|pelo\s+checkout|via\s+mercado\s+pago)\b/i.test(normCandidate)
        ) &&
        !/@|[0-9a-f]{8}-[0-9a-f]{4}-|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/i.test(strippedCandidate);
      if (!isCurrencyOrMethodCaption) {
        pushRef('pix_disclosure', m[0]);
      }
    }

    const cnpjNearPixRegex = /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/g;
    for (const m of raw.matchAll(cnpjNearPixRegex)) {
      const idx = m.index ?? 0;
      const localWindow = raw.slice(Math.max(0, idx - 60), Math.min(raw.length, idx + m[0].length + 60));
      if (/chave|pix\s*(?:cnpj|em|no|da|do|:|-)|transfer|pagar\s+no\s+cnpj|banco\s+cora/i.test(localWindow)) {
        pushRef('pix_cnpj_key', m[0]);
      }
    }
  }

  // Chave estática antiga conhecida bloqueada mesmo sem palavra "pix" ao lado
  if (raw.toLowerCase().includes('194dc499-e284-4249-9ecc-9182440e3edf')) {
    pushRef('legacy_static_pix_key', '194dc499-e284-4249-9ecc-9182440e3edf');
  }

  return refs;
}

function addAllowedCents(set, val) {
  const num = Number(val);
  if (Number.isFinite(num) && num >= 0) {
    set.add(Math.round(num));
  }
}

export function createTotemVerificationLedger() {
  const allowedCents = new Set();
  const verifiedBaseSubtotalsCents = new Set();
  const verifiedShippingOptionsCents = new Set();
  const allowedPixStrings = new Set();
  const toolsCalled = [];
  let verifiedLiveCalls = 0;

  const registerBaseSubtotal = (val) => {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0) {
      const c = Math.round(num);
      verifiedBaseSubtotalsCents.add(c);
      allowedCents.add(c);
      for (const ship of verifiedShippingOptionsCents) {
        allowedCents.add(c + ship);
      }
    }
  };

  const registerShippingOption = (val) => {
    const num = Number(val);
    if (Number.isFinite(num) && num >= 0) {
      const s = Math.round(num);
      verifiedShippingOptionsCents.add(s);
      allowedCents.add(s);
      for (const base of verifiedBaseSubtotalsCents) {
        allowedCents.add(base + s);
      }
    }
  };

  const recordToolResult = (toolName, result) => {
    if (!result || result.ok !== true || result.liveVerified === false) {
      return { recorded: false, reason: result?.erro || 'unverified_tool_result' };
    }

    verifiedLiveCalls += 1;
    toolsCalled.push(toolName);
    addAllowedCents(allowedCents, 0);

    // Suporte nativo para array consolidado vindo de Totem-Landing /api/integrations/ai-concierge
    if (Array.isArray(result.pricing?.allowedPricesCents)) {
      for (const c of result.pricing.allowedPricesCents) {
        addAllowedCents(allowedCents, c);
      }
    }

    if (toolName === 'Consultar_catalogo_totem') {
      for (const m of result.modelos || []) {
        registerBaseSubtotal(m.pix_valor_cents);
        registerBaseSubtotal(m.cartao_1x_cents);
        registerBaseSubtotal(m.cartao_10x_total_cents);
        addAllowedCents(allowedCents, m.cartao_10x_parcela_cents);
      }
      for (const c of result.cores || []) {
        addAllowedCents(allowedCents, c.acrescimo_cents);
      }
      for (const k of result.kits_de_hardware_completos || result.kits_e_monitores || []) {
        addAllowedCents(allowedCents, k.acrescimo_cents);
        for (const item of k.itens || []) {
          addAllowedCents(allowedCents, item.priceCents ?? item.valor_cents);
        }
      }
      addAllowedCents(allowedCents, result.servico_montagem_fabrica_cents);
      for (const fee of result.taxas_especiais_cnc || []) {
        addAllowedCents(allowedCents, fee.priceCents);
      }
      // Totais pré-computados seguros caso a ferramenta retorne pacotes combinados no sumário
      for (const comboCents of result.valores_combinados_autorizados_cents || []) {
        registerBaseSubtotal(comboCents);
      }
    }

    if (toolName === 'Calcular_frete_totem') {
      for (const q of result.opcoes_frete || []) {
        registerShippingOption(q.valor_cents ?? q.priceCents);
      }
    }

    if (toolName === 'Gerar_configuracao_totem' || toolName === 'Criar_carrinho_pronto_totem' || toolName === 'Enviar_orcamento_pdf_totem') {
      const p = result.pricing || {};
      const pricingFields = [
        'cabinetPixCents',
        'colorAdjustmentCents',
        'kitHardwareCents',
        'assemblyServiceCents',
        'unitPixCents',
        'subtotalPixCents',
        'discountCents',
        'subtotalCard1xCents',
        'subtotalCard10xTotalCents',
        'subtotalCard10xInstallmentCents',
        'shippingCents',
        'totalPixWithShippingCents',
        'totalCard1xWithShippingCents',
        'totalCard10xTotalWithShippingCents',
        'totalCard10xInstallmentCents',
        'pixSubtotalCents',
        'pixTotalCents',
        'cardTotalCents'
      ];
      for (const field of pricingFields) {
        addAllowedCents(allowedCents, p[field]);
      }
      for (const subField of ['unitPixCents', 'subtotalPixCents', 'subtotalCard1xCents', 'subtotalCard10xTotalCents', 'pixSubtotalCents', 'cardTotalCents']) {
        registerBaseSubtotal(p[subField]);
      }
      for (const topField of ['pixTotalCents', 'pixSubtotalCents', 'cardTotalCents', 'couponDiscountCents', 'shippingCents', 'assemblyServicePriceCents']) {
        addAllowedCents(allowedCents, result[topField]);
      }
      registerBaseSubtotal(result.pixSubtotalCents);
      registerBaseSubtotal(result.cardTotalCents);
      if (p.shippingCents !== undefined) registerShippingOption(p.shippingCents);
      if (result.shippingCents !== undefined) registerShippingOption(result.shippingCents);
      for (const item of result.items || result.itens || []) {
        addAllowedCents(allowedCents, item.unitPriceCents);
        registerBaseSubtotal(item.subtotalCents);
        addAllowedCents(allowedCents, item.pricing?.unitPixCents);
        registerBaseSubtotal(item.pricing?.subtotalPixCents);
      }
      for (const q of result.shippingQuotes || result.opcoes_frete || []) {
        registerShippingOption(q.priceCents ?? q.valor_cents);
      }
      for (const item of result.kitDetails?.includedItems || []) {
        addAllowedCents(allowedCents, item.priceCents);
      }
      for (const item of result.kitDetails?.removedItems || []) {
        addAllowedCents(allowedCents, item.priceCents);
      }
      if (result.configuration?.color) {
        addAllowedCents(allowedCents, result.configuration.color.adjustmentCents);
      }
    }

    if (toolName === 'Criar_pedido_totem') {
      addAllowedCents(allowedCents, result.totalCents);
      addAllowedCents(allowedCents, result.shippingCents);
      if (typeof result.pixCode === 'string' && result.pixCode.trim().length > 10) {
        allowedPixStrings.add(result.pixCode.trim());
      }
    }

    if (toolName === 'Consultar_pedido_totem') {
      for (const o of result.orders || []) {
        addAllowedCents(allowedCents, o.totalCents);
        if (typeof o.pixCode === 'string' && o.pixCode.trim().length > 10) {
          allowedPixStrings.add(o.pixCode.trim());
        }
      }
    }

    return { recorded: true };
  };

  return {
    get verifiedLiveCalls() {
      return verifiedLiveCalls;
    },
    get toolsCalled() {
      return [...toolsCalled];
    },
    allowedCents,
    allowedPixStrings,
    recordToolResult
  };
}

export function validateTotemResponseAgainstLedger({
  text,
  ledger,
  authorizedRecurringPlanCents = [],
  isTechnicalSupportBot = false,
  domainCaps = null,
  botSettings = null,
  instanceConfig = null,
  instanceName = ''
} = {}) {
  if (
    isTechnicalSupportBot === true ||
    domainCaps?.isTechnicalSupportBot === true ||
    isTechnicalSupportContext({ botSettings, instanceConfig, instanceName })
  ) {
    return {
      ok: true,
      skipped: true,
      skippedReason: 'technical_support_bot',
      violations: [],
      extractedAmounts: [],
      extractedPix: [],
      unverifiedAmountsCents: [],
      unverifiedPixStrings: []
    };
  }

  const safeText = String(text || '');
  const extractedAmounts = extractMonetaryAmountsFromText(safeText);
  const extractedPix = extractPixReferencesFromText(safeText);
  const violations = [];
  const unverifiedAmountsCents = [];
  const unverifiedPixStrings = [];

  const normText = normalizeAsciiLower(safeText);
  const hasMonthlySaasContext =
    /(?:\/mes\b|por\s+mes\b|mensal|mensalidade|plano\s+basico|plano\s+intermediario|plano\s+premium|\berp\b|\bdatadivas\b)/.test(normText) &&
    !/(?:gabinete|mdf|madefibra|router\s+cnc|frete\s+pac|frete\s+sedex)/.test(normText);
  const recurringPlanSet = new Set(
    (Array.isArray(authorizedRecurringPlanCents) ? authorizedRecurringPlanCents : [])
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v) && v > 0)
  );

  if (extractedAmounts.length > 0) {
    const amountsRequiringTotemLedger = extractedAmounts.filter(
      (a) => !(hasMonthlySaasContext && recurringPlanSet.has(a.cents))
    );

    if (amountsRequiringTotemLedger.length > 0) {
      if (!ledger || ledger.verifiedLiveCalls === 0) {
        violations.push({
          code: 'NO_LIVE_PRICE_VALIDATION',
          detail: `Resposta informou valores (${amountsRequiringTotemLedger.map((a) => a.raw).join(', ')}) sem nenhuma consulta validada na base/API ao vivo neste turno.`
        });
        for (const a of amountsRequiringTotemLedger) {
          unverifiedAmountsCents.push(a.cents);
        }
      } else {
        for (const a of amountsRequiringTotemLedger) {
          if (!ledger.allowedCents.has(a.cents)) {
            unverifiedAmountsCents.push(a.cents);
          }
        }
        if (unverifiedAmountsCents.length > 0) {
          violations.push({
            code: 'UNVERIFIED_PRICE_AMOUNT',
            detail: `Valores não conferem com o retorno oficial da API ao vivo neste turno: ${unverifiedAmountsCents.map((c) => `R$ ${(c / 100).toFixed(2)}`).join(', ')}.`
          });
        }
      }
    }
  }

  if (extractedPix.length > 0) {
    for (const ref of extractedPix) {
      const isAuthorizedEmv =
        ref.kind === 'emv_code' &&
        ledger?.allowedPixStrings instanceof Set &&
        ledger.allowedPixStrings.has(ref.value.trim());

      if (!isAuthorizedEmv) {
        unverifiedPixStrings.push(ref.value);
      }
    }

    if (unverifiedPixStrings.length > 0) {
      violations.push({
        code: 'UNVERIFIED_PIX_KEY',
        detail: `Chave/código PIX bloqueado pois não veio validado de Criar_pedido_totem/Consultar_pedido_totem ao vivo neste turno.`
      });
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    extractedAmounts,
    extractedPix,
    unverifiedAmountsCents: Array.from(new Set(unverifiedAmountsCents)),
    unverifiedPixStrings: Array.from(new Set(unverifiedPixStrings))
  };
}

export function buildFailClosedTotemFallback({
  userMessage = '',
  hasActiveSession = false,
  isTechnicalSupportBot = false,
  domainCaps = null,
  botSettings = null,
  instanceConfig = null,
  instanceName = '',
  companyName = ''
} = {}) {
  if (
    isTechnicalSupportBot === true ||
    domainCaps?.isTechnicalSupportBot === true ||
    isTechnicalSupportContext({ botSettings, instanceConfig, instanceName })
  ) {
    const cleanBrand = String(companyName || '').trim();
    if (hasActiveSession) {
      return `Recebi sua mensagem por aqui! Me envie os detalhes do erro (ou o ID do RustDesk da máquina afetada) para darmos sequência imediata ao seu suporte. 🛠️`;
    }
    return `Olá! Aqui é o Suporte Técnico${cleanBrand ? ` da ${cleanBrand}` : ''}. 🛠️\n\nDe qual loja você fala e qual problema técnico ou dúvida operacional precisa resolver agora?`;
  }

  const normalized = normalizeAsciiLower(userMessage);

  if (/(?:confuso|duvida|qual\s+escolher|ajuda|indica)/.test(normalized)) {
    return (
      `Fica tranquilo, vou simplificar para você passo a passo! 😊\n\n` +
      `Trabalhamos em dois formatos principais sob medida em MDF CNC:\n` +
      `1️⃣ *Apenas o Gabinete CNC* (furação gratuita exata para a sua própria tela, impressora e leitor)\n` +
      `2️⃣ *Gabinete + Kit de Montagem* (All-in-One Touch, impressora térmica e acessórios — você escolhe se vai desmontado ou montado de fábrica e pode incluir ou remover peças)\n\n` +
      `Me conta qual modelo prefere (*Parede*, *Balcão* ou *Piso*), a cor e se já possui equipamentos ou quer o kit completo que já calculo o orçamento oficial e monto tudo certinho para você!`
    );
  }

  if (hasActiveSession) {
    return (
      `Estou validando os detalhes exatos da sua configuração para não te passar nenhum dado impreciso. 😊\n\n` +
      `Para eu fechar o orçamento completo ao vivo (com opção de **orçamento em PDF**, **link de carrinho pronto** ou pagamento direto via **PIX / Cartão em até 10x**), me confirme só o modelo desejado (*Parede*, *Balcão* ou *Piso*), cor, se vai querer *só o gabinete* ou *com kit completo* e a quantidade!`
    );
  }

  return (
    `Para eu montar o seu orçamento validado ao vivo com total precisão (sem chutes) e já preparar a proposta em PDF ou o pagamento via PIX/Cartão, me confirme:\n` +
    `1️⃣ Qual modelo prefere (*Parede*, *Balcão* ou *Piso*) e cor?\n` +
    `2️⃣ Deseja *apenas o gabinete* (furação grátis) ou *com kit de equipamentos* (e se quer remover/ajustar alguma peça)?\n` +
    `3️⃣ Quantidade e seu *CEP* para o cálculo oficial de frete!`
  );
}

const OBNOXIOUS_RAG_PATTERNS = [
  /194dc499-e284-4249-9ecc-9182440e3edf/i,
  /35\.912\.495\/0001-00/,
  /\brodonaves\b.*(?:pix|banco|ag[eê]ncia|conta|cnpj)/i,
  /\bbanco\s+cora\b/i,
  /\bchave\s*(?:do\s*)?pix\b/i,
  /\bvalor\s+m[eé]dio\s+de\s+cada\s+venda\b/i,
  /\bvaga\s+de\s+gar[çc]om\b/i,
  /\bsal[áa]rio\s+bruto\b/i,
  /\bvendedor\(a\).*(?:sal[áa]rio|venda)/i,
  /Segue\s+seu\s+pedido[\s\S]*?-DataDivas/i,
  /\bligeirinho\s+bebidas\b/i,
  /\baitek\s+24\b/i,
  /\baitek\s+27\b/i,
  /\bdell\s+24\b.*(?:7\.400|8\.000)/i,
  /\bvila\s+indiana\b.*taxa\s+de\s+entrega/i,
  /\bapp\s+(?:da\s+adega|distribuidora)\b.*(?:32\.000|17\.000)/i,
  /\bgabinete\s+preto\s+padr[ãa]o\s*:\s*r\$\s*1\.190/i
];

export function sanitizeTotemRagChunksForPrompt(chunks = []) {
  if (!Array.isArray(chunks)) return [];
  const out = [];
  for (const chunk of chunks) {
    const rawContent = String(chunk?.content || '');
    if (!rawContent.trim()) continue;

    const isCanonicalCatalog =
      chunk?.metadata?.source === 'totem_pro_catalog_sync' ||
      chunk?.metadata?.source === 'xpoint_official_website_rag' ||
      chunk?.metadata?.canonical === true;

    if (isCanonicalCatalog) {
      out.push(chunk);
      continue;
    }

    if (OBNOXIOUS_RAG_PATTERNS.some((re) => re.test(rawContent))) {
      continue;
    }

    // Preserva 100% do conhecimento técnico/comercial humano neutralizando preços estáticos históricos
    // e links genéricos da etapa=1 para jamais conflitar com o TotemPriceFirewall ao vivo.
    const sanitizedContent = rawContent
      .replace(
        /https?:\/\/totem\.xpointsolucoes\.com\.br\/monte-seu-totem\?[^\s)\]]*etapa=1[^\s)\]]*/gi,
        'https://totem.xpointsolucoes.com.br'
      )
      .replace(
        /R\$\s*\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\b\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?\s*reais\b/gi,
        '[valor consultado ao vivo na API Totem Pro]'
      );

    out.push({
      ...chunk,
      content: sanitizedContent
    });
  }
  return out;
}
