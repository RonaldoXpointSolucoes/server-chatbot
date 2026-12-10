/**
 * Motor puro de Inteligência Executiva, Engenharia de Cardápio (Curva ABC),
 * Cascata de Caixa Real, Saúde Fiscal (NFC-e/SAT), Mapa de Calor Horário e
 * Radar Antifraude 360° a partir dos 7 relatórios do DataDivas e adquirentes.
 */

import { buildAcquirerFeeComparison } from './cashReconciliationServiceHelper.mjs';
import {
  computeOrderServiceAndDeliveryFees,
  formatSoldProductName,
  normalizeOrderModule,
  normalizeOrderNumber
} from './cashOperationItemsHelper.mjs';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const WEEKDAY_LABELS_PT = Object.freeze([
  'Dom',
  'Seg',
  'Ter',
  'Qua',
  'Qui',
  'Sex',
  'Sáb'
]);

export const WEEKDAY_ORDER_MON_FIRST = Object.freeze([1, 2, 3, 4, 5, 6, 0]);

export const BI_PERIOD_OPTIONS = Object.freeze([
  { key: '7d', label: '7 dias', days: 7 },
  { key: '15d', label: '15 dias', days: 15 },
  { key: '30d', label: '30 dias', days: 30 },
  { key: 'month', label: 'Mês de Referência', days: null },
  { key: 'all', label: 'Todo o Histórico', days: null }
]);

const DRAWER_CATEGORY_RULES = [
  {
    key: 'hortifruti_insumos',
    label: 'Hortifruti, Carnes & Mercado',
    rx: /hortifruti|verdura|legume|tomate|cebola|alface|p[aã]o|p[aã]es|carne|frango|queijo|presunto|mercado|atacad|a[cç]ougue|tempero|ovo|leite|manteiga|farinha/i
  },
  {
    key: 'gelo_bebidas',
    label: 'Gelo, Água & Bebidas',
    rx: /\bgelo\b|[aá]gua|refri|cerveja|coca|bebida|suco|chopp|energetico|energ[eé]tico/i
  },
  {
    key: 'entregas_motoboy',
    label: 'Motoboy, Fretes & Entregas',
    rx: /motoboy|moto|entreg|frete|combust|gasolina|etanol|uber|ifood|99food/i
  },
  {
    key: 'vales_equipe',
    label: 'Vales, Diárias & Equipe',
    rx: /\bvale\b|adiantamento|di[aá]ria|sal[aá]rio|comiss[aã]o|extra|gar[cç]om|cozinha|chapeiro|bolo|passagem|funcion[aá]rio/i
  },
  {
    key: 'gas_utilidades',
    label: 'Gás, Embalagens & Manutenção',
    rx: /\bg[aá]s\b|embalag|sacola|descart[aá]vel|limpeza|detergente|papel|bobina|manuten[cç]|conserto|pe[cç]a/i
  }
];

function normalizeTokenUpper(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

export function normalizePersonIdentity(rawName) {
  const cleaned = String(rawName || '').trim();
  const key = normalizeTokenUpper(cleaned);
  if (
    !key ||
    key === '-' ||
    key === 'NAO INFORMADO' ||
    key === 'NÃO INFORMADO' ||
    key === 'SEM INFORMACAO' ||
    key === 'SISTEMA' ||
    key === 'N/A'
  ) {
    return { key: 'NAO_INFORMADO', display: 'Não informado', isUnknown: true };
  }
  return { key, display: cleaned, isUnknown: false };
}

export function normalizeTerminalIdentity(rawTerminal) {
  const cleaned = String(rawTerminal || '').trim();
  const key = normalizeTokenUpper(cleaned);
  if (!key || key === '-' || key === 'N/A') {
    return { key: 'TERMINAL_NAO_IDENTIFICADO', display: 'Terminal não identificado', isUnknown: true };
  }
  return { key, display: cleaned, isUnknown: false };
}

export function normalizeDebtorIdentity(rawDebtor) {
  const cleaned = String(rawDebtor || '')
    .replace(/[([{\-:;,.]+$/g, '')
    .trim();
  const key = normalizeTokenUpper(cleaned).replace(/[^A-Z0-9 ]+/g, '').trim();
  return {
    key: key || 'CLIENTE_NAO_IDENTIFICADO',
    display: cleaned || String(rawDebtor || '').trim() || 'Cliente sem nome'
  };
}

export function parseHourFromRecord(record) {
  if (!record || typeof record !== 'object') return null;
  const sec = Number(record.secondsOfDay);
  const timeStr = String(record.timeStr || record.hora || '').trim();
  if (Number.isFinite(sec) && sec > 0) {
    return Math.max(0, Math.min(23, Math.floor((sec % 86400) / 3600)));
  }
  if (Number.isFinite(sec) && sec === 0 && (record.hasTime || /^00:\d{2}/.test(timeStr))) {
    return 0;
  }
  const m = timeStr.match(/(\d{1,2})[:h](\d{2})/i);
  if (!m) return null;
  const hh = Number(m[1]);
  if (!Number.isFinite(hh) || hh < 0 || hh > 23) return null;
  return hh;
}

export function resolveIsoWeekdayIndex(dateStr) {
  const iso = String(dateStr || '').trim().slice(0, 10);
  if (!ISO_DATE_RE.test(iso)) return null;
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return d.getUTCDay();
}

export function shiftIsoDateDays(dateStr, deltaDays) {
  const iso = String(dateStr || '').trim().slice(0, 10);
  if (!ISO_DATE_RE.test(iso)) return '';
  const d = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

/**
 * Classifica uma descrição de saída/pagamento da gaveta em categoria gerencial legível.
 */
export function categorizeDrawerOutflowLabel(label, { isSangria = false, kind = '' } = {}) {
  if (isSangria || kind === 'sangria_fechamento' || kind === 'sangria_intermediaria') {
    return { key: 'sangria_deposito', label: 'Sangrias / Retiradas de Caixa', isOperationalExpense: false };
  }
  const raw = String(label || '').trim();
  for (const rule of DRAWER_CATEGORY_RULES) {
    if (rule.rx.test(raw)) {
      return { key: rule.key, label: rule.label, isOperationalExpense: true };
    }
  }
  return { key: 'fornecedores_gerais', label: 'Pagamentos & Fornecedores', isOperationalExpense: true };
}

function normalizeOutflowItemName(rawLabel) {
  const cleaned = String(rawLabel || '')
    .replace(/^\*+\s*/, '')
    .replace(/\b(baixa em contas a pagar|ref\.?|pgto\.?|pagto\.?)\b/gi, '')
    .replace(/\bR\$\s*[\d.,]+/gi, '')
    .replace(/\s+\d{1,3}(?:\.\d{3})*,\d{2}\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || String(rawLabel || '').trim() || 'Saída / Vale de Caixa';
}

/**
 * Classifica ranking em Curva ABC Pareto (`A`: até 80%, `B`: 80-95%, `C`: acima de 95%).
 */
export function classifyAbcRanking(items = [], valueField = 'totalCents') {
  const list = Array.isArray(items) ? items.filter((it) => it && Number(it[valueField] || 0) >= 0) : [];
  const totalValue = list.reduce((acc, it) => acc + Math.max(0, Number(it[valueField] || 0)), 0);
  if (totalValue <= 0) {
    return list.map((it) => ({ ...it, sharePct: 0, cumulativePct: 0, abcClass: 'C' }));
  }

  let running = 0;
  return list.map((it, idx) => {
    const val = Math.max(0, Number(it[valueField] || 0));
    const sharePct = Number(((val / totalValue) * 100).toFixed(1));
    const prevCumPct = (running / totalValue) * 100;
    running += val;
    const cumulativePct = Number(((running / totalValue) * 100).toFixed(1));
    const abcClass = idx === 0 || prevCumPct < 80 ? 'A' : prevCumPct < 95 ? 'B' : 'C';
    return {
      ...it,
      sharePct,
      cumulativePct,
      abcClass
    };
  });
}

/**
 * Calcula o Termômetro de Saúde Fiscal comparando `CUPONS FISCAIS EMITIDOS` (.txt)
 * com a base de venda do PDV e o lastro digital obrigatório (PIX + Cartões).
 */
export function computeFiscalHealthSummary({
  couponsCount = 0,
  couponsCents = 0,
  salesBaseCents = 0,
  digitalMandatoryCents = 0,
  hasTxtReport = false
} = {}) {
  const q = Math.max(0, Math.round(Number(couponsCount || 0)));
  const cCents = Math.max(0, Math.round(Number(couponsCents || 0)));
  const base = Math.max(0, Math.round(Number(salesBaseCents || 0)));
  const digitalBase = Math.max(0, Math.round(Number(digitalMandatoryCents || 0)));

  if (!hasTxtReport && q === 0 && cCents === 0) {
    return {
      hasFiscalData: false,
      status: 'unavailable',
      couponsCount: 0,
      couponsCents: 0,
      salesBaseCents: base,
      digitalMandatoryCents: digitalBase,
      fiscalCoveragePct: 0,
      unissuedEstimateCents: 0,
      digitalExposureCents: 0,
      avgCouponCents: 0,
      headline: 'Importe a Fita Movimento de Caixa (.txt) para auditar cupons fiscais emitidos.'
    };
  }

  const fiscalCoveragePct = base > 0 ? Number(((cCents / base) * 100).toFixed(1)) : cCents > 0 ? 100 : 0;
  const unissuedEstimateCents = Math.max(0, base - cCents);
  const digitalExposureCents = Math.max(0, digitalBase - cCents);
  const avgCouponCents = q > 0 ? Math.round(cCents / q) : 0;

  let status = 'ok';
  if (base > 0) {
    if (fiscalCoveragePct < 50 || digitalExposureCents > Math.round(digitalBase * 0.2)) {
      status = 'critical';
    } else if (fiscalCoveragePct < 85) {
      status = 'attention';
    }
  }

  const headline =
    digitalExposureCents > 0
      ? `Atenção: Cupons emitidos cobrem menos que a venda digital rastreada (PIX + Cartão).`
      : status === 'ok'
        ? `Boa cobertura fiscal no período (${fiscalCoveragePct.toFixed(1).replace('.', ',')}% da venda base).`
        : status === 'attention'
          ? `Parcela relevante em dinheiro/pedidos sem emissão fiscal registrada.`
          : `Baixa cobertura fiscal emitida em relação ao faturamento.`;

  return {
    hasFiscalData: true,
    status,
    couponsCount: q,
    couponsCents: cCents,
    salesBaseCents: base,
    digitalMandatoryCents: digitalBase,
    fiscalCoveragePct,
    unissuedEstimateCents,
    digitalExposureCents,
    avgCouponCents,
    headline
  };
}

/**
 * Monta a Cascata de Caixa Real ("Quanto Sobrou de Verdade?").
 */
export function computeCashWaterfallSummary({
  receiptsTotalCents = 0,
  discountsCents = 0,
  discountsRepresentFeeRemovalsOnly = false,
  phantomDiscountCents = 0,
  cancelledCents = 0,
  mdrFeeCents = 0,
  internalConsumptionCents = 0,
  internalConsumptionCostCents = 0,
  supplierOutflowsCents = 0,
  serviceFeeCents = 0,
  deliveryFeeCents = 0
} = {}) {
  const receipts = Math.max(0, Math.round(Number(receiptsTotalCents || 0)));
  const discounts = Math.max(0, Math.round(Number(discountsCents || 0)));
  const cancelled = Math.max(0, Math.round(Number(cancelledCents || 0)));
  const mdr = Math.max(0, Math.round(Number(mdrFeeCents || 0)));
  const internalRetail = Math.max(0, Math.round(Number(internalConsumptionCents || 0)));
  const internalCost = Math.max(0, Math.round(Number(internalConsumptionCostCents || 0)));
  const hasRealCmvCost = internalCost > 0;
  const effectiveInternalCostCents = hasRealCmvCost ? internalCost : internalRetail;
  const suppliers = Math.max(0, Math.round(Number(supplierOutflowsCents || 0)));

  const potentialGrossCents = receipts + discounts + cancelled;
  const netOperationalCashCents = receipts - mdr - effectiveInternalCostCents - suppliers;
  const netMarginPct = receipts > 0 ? Number(((netOperationalCashCents / receipts) * 100).toFixed(1)) : 0;
  const leakageCents = discounts + cancelled + mdr + effectiveInternalCostCents;
  const leakagePct = potentialGrossCents > 0 ? Number(((leakageCents / potentialGrossCents) * 100).toFixed(1)) : 0;

  return {
    potentialGrossCents,
    receiptsTotalCents: receipts,
    discountsCents: discounts,
    discountsRepresentFeeRemovalsOnly: Boolean(discountsRepresentFeeRemovalsOnly),
    phantomDiscountCents: Math.max(0, Math.round(Number(phantomDiscountCents || 0))),
    cancelledCents: cancelled,
    mdrFeeCents: mdr,
    internalConsumptionCents: internalRetail,
    internalConsumptionCostCents: internalCost,
    effectiveInternalCostCents,
    hasRealCmvCost,
    supplierOutflowsCents: suppliers,
    serviceFeeCents: Math.max(0, Math.round(Number(serviceFeeCents || 0))),
    deliveryFeeCents: Math.max(0, Math.round(Number(deliveryFeeCents || 0))),
    netOperationalCashCents,
    netMarginPct,
    leakageCents,
    leakagePct,
    steps: [
      { key: 'potential', label: 'Venda Potencial (c/ Descontos e Cancelados)', amountCents: potentialGrossCents, kind: 'base' },
      { key: 'discounts', label: '(-) Descontos Concedidos', amountCents: -discounts, kind: 'pre_loss' },
      { key: 'cancelled', label: '(-) Itens Cancelados', amountCents: -cancelled, kind: 'pre_loss' },
      { key: 'receipts', label: '(=) Receita Apurada nos Canais (PDV)', amountCents: receipts, kind: 'subtotal' },
      { key: 'mdr', label: '(-) Taxas de Cartão (MDR)', amountCents: -mdr, kind: 'cost' },
      {
        key: 'internal_cmv',
        label: hasRealCmvCost ? '(-) Consumo Equipe (CMV Real)' : '(-) Consumo Interno (Valor PDV)',
        amountCents: -effectiveInternalCostCents,
        kind: 'cost'
      },
      { key: 'suppliers', label: '(-) Saídas / Fornecedores da Gaveta', amountCents: -suppliers, kind: 'cost' },
      { key: 'net_cash', label: '(=) Geração Líquida Operacional', amountCents: netOperationalCashCents, kind: 'result' }
    ]
  };
}

/**
 * Agrupa e sumariza as saídas detalhadas da gaveta por categoria e fornecedor.
 */
export function categorizeDrawerOutflows(saidasDetalhadas = [], fallbackSupplierCents = 0) {
  const catMap = new Map();
  const itemMap = new Map();
  let operationalOutflowsCents = 0;
  let sangriaCents = 0;
  let rawOperationalRowCount = 0;

  const list = Array.isArray(saidasDetalhadas) ? saidasDetalhadas : [];
  for (const row of list) {
    if (!row) continue;
    const rawAmt = Math.max(0, Math.round(Number(row.amountCents || 0)));
    const amt = Math.max(0, Math.round(Number(row.effectiveAmountCents ?? row.amountCents ?? 0)));
    const cat = categorizeDrawerOutflowLabel(row.label, {
      isSangria: Boolean(row.isSangria),
      kind: String(row.kind || '')
    });

    if (cat.isOperationalExpense && rawAmt > 0) {
      rawOperationalRowCount += 1;
    }
    if (amt <= 0) continue;

    if (!cat.isOperationalExpense) {
      sangriaCents += amt;
      continue;
    }

    operationalOutflowsCents += amt;
    const curCat = catMap.get(cat.key) || {
      key: cat.key,
      label: cat.label,
      count: 0,
      totalCents: 0
    };
    curCat.count += 1;
    curCat.totalCents += amt;
    catMap.set(cat.key, curCat);

    const itemName = normalizeOutflowItemName(row.label);
    const itemKey = normalizeTokenUpper(itemName);
    const curItem = itemMap.get(itemKey) || {
      name: itemName,
      categoryKey: cat.key,
      categoryLabel: cat.label,
      count: 0,
      totalCents: 0
    };
    curItem.count += 1;
    curItem.totalCents += amt;
    itemMap.set(itemKey, curItem);
  }

  if (operationalOutflowsCents === 0 && rawOperationalRowCount === 0 && Number(fallbackSupplierCents || 0) > 0) {
    const fbAmt = Math.round(Number(fallbackSupplierCents || 0));
    operationalOutflowsCents = fbAmt;
    catMap.set('fornecedores_gerais', {
      key: 'fornecedores_gerais',
      label: 'Pagamentos a Fornecedores (.txt)',
      count: 1,
      totalCents: fbAmt
    });
  }

  const byCategory = Array.from(catMap.values())
    .sort((a, b) => b.totalCents - a.totalCents)
    .map((c) => ({
      ...c,
      sharePct: operationalOutflowsCents > 0 ? Number(((c.totalCents / operationalOutflowsCents) * 100).toFixed(1)) : 0
    }));

  const topOutflows = Array.from(itemMap.values())
    .sort((a, b) => b.totalCents - a.totalCents)
    .slice(0, 15);

  return {
    totalOperationalOutflowsCents: operationalOutflowsCents,
    totalSangriaOutflowsCents: sangriaCents,
    byCategory,
    topOutflows
  };
}

/**
 * Calcula score de risco proporcional e flags para cada funcionário acumulado.
 */
export function finalizeEmployeeRiskMetrics(emp) {
  const waiterSales = Math.max(0, Number(emp.waiterSalesCents || 0));
  const opSales = Math.max(0, Number(emp.operatorSalesCents || 0));
  const salesBaseCents = Math.max(waiterSales, opSales);
  const cancelsCents = Math.max(0, Number(emp.cancelsCents || 0));
  const cancelsCount = Math.max(0, Number(emp.cancelsCount || 0));
  const feeRemovalsCount = Math.max(0, Number(emp.feeRemovalsCount || 0));
  const feeRemovalBaseCents = Math.max(0, Number(emp.feeRemovalBaseCents || 0));
  const feeRemovalsInternalCount = Math.max(0, Number(emp.feeRemovalsInternalCount || 0));
  const feeRemovalsInternalBaseCents = Math.max(0, Number(emp.feeRemovalsInternalBaseCents || 0));
  const hasSeparatedRemovals =
    emp.feeRemovalsCustomerCount !== undefined || emp.feeRemovalsInternalCount !== undefined;
  const feeRemovalsCustomerCount = hasSeparatedRemovals
    ? Math.max(0, Number(emp.feeRemovalsCustomerCount || 0))
    : feeRemovalsCount;
  const feeRemovalCustomerBaseCents = hasSeparatedRemovals
    ? Math.max(0, Number(emp.feeRemovalCustomerBaseCents || 0))
    : feeRemovalBaseCents;
  const estimatedLostFeeCents = Math.round(feeRemovalCustomerBaseCents * 0.1);
  const discountsCents = Math.max(0, Number(emp.discountsCents || 0));
  const discountsCount = Math.max(0, Number(emp.discountsCount || 0));
  const zeroReceiptsCount = Math.max(0, Number(emp.zeroReceiptsCount || 0));
  const blankReceiptsCount = Math.max(0, Number(emp.blankReceiptsCount || 0));
  const lateNightEventsCount = Math.max(0, Number(emp.lateNightEventsCount || 0));

  const cancelRatePct = salesBaseCents > 0 ? Number(((cancelsCents / salesBaseCents) * 100).toFixed(1)) : 0;
  const feeRemovalDenominator = waiterSales > 0 ? waiterSales : salesBaseCents;
  const feeRemovalRatePct =
    feeRemovalDenominator > 0 ? Number(((feeRemovalCustomerBaseCents / feeRemovalDenominator) * 100).toFixed(1)) : 0;
  const discountRatePct = salesBaseCents > 0 ? Number(((discountsCents / salesBaseCents) * 100).toFixed(1)) : 0;

  let riskScore = 0;
  const riskFlags = [];

  if (!emp.isUnknown) {
    if (cancelRatePct >= 2.5 || cancelsCount >= 3) {
      const pts =
        salesBaseCents > 0
          ? Math.min(35, Math.round(cancelRatePct * 3.2) + (cancelsCount >= 4 ? 8 : 0))
          : Math.min(25, cancelsCount * 6);
      riskScore += pts;
      riskFlags.push(
        salesBaseCents > 0
          ? `Cancelamentos em ${cancelRatePct.toFixed(1).replace('.', ',')}% da venda (${cancelsCount}x)`
          : `${cancelsCount} cancelamento(s) no caixa`
      );
    }

    if (feeRemovalRatePct >= 8 || feeRemovalsCustomerCount >= 3) {
      const pts =
        feeRemovalDenominator > 0
          ? Math.min(30, Math.round(feeRemovalRatePct * 1.4) + (feeRemovalsCustomerCount >= 3 ? 6 : 0))
          : Math.min(24, feeRemovalsCustomerCount * 7);
      riskScore += pts;
      riskFlags.push(
        feeRemovalDenominator > 0
          ? `Removeu 10% em ${feeRemovalRatePct.toFixed(1).replace('.', ',')}% do consumo (${feeRemovalsCustomerCount}x)`
          : `Isentou taxa 10% (${feeRemovalsCustomerCount}x)`
      );
    }

    if (discountRatePct >= 3.5 || discountsCount >= 4) {
      const pts =
        salesBaseCents > 0
          ? Math.min(20, Math.round(discountRatePct * 2.2))
          : Math.min(18, discountsCount * 4);
      riskScore += pts;
      riskFlags.push(
        salesBaseCents > 0
          ? `Descontos de ${discountRatePct.toFixed(1).replace('.', ',')}% (${discountsCount}x)`
          : `${discountsCount} desconto(s) aplicado(s)`
      );
    }

    if (zeroReceiptsCount > 0) {
      riskScore += Math.min(20, zeroReceiptsCount * 8);
      riskFlags.push(`${zeroReceiptsCount} lançamento(s) R$ 0,00 no PDV`);
    }

    if (blankReceiptsCount >= 2) {
      riskScore += Math.min(15, blankReceiptsCount * 3);
      riskFlags.push(`${blankReceiptsCount} venda(s) com campo "Recebido" em branco`);
    }

    if (lateNightEventsCount >= 2) {
      riskScore += Math.min(15, lateNightEventsCount * 4);
      riskFlags.push(`${lateNightEventsCount} evento(s) sensível(is) após 22h/madrugada`);
    }
  }

  riskScore = Math.max(0, Math.min(100, riskScore));
  const riskLevel = emp.isUnknown
    ? 'info'
    : riskScore >= 45
      ? 'critico'
      : riskScore >= 20
        ? 'atencao'
        : 'normal';

  const serviceFeeCents = Math.round(Number(emp.serviceFeeCents || 0));
  const bonusCents = Math.round(Number(emp.bonusCents || 0));
  const officialCommissionCents =
    emp.officialCommissionCents !== null && emp.officialCommissionCents !== undefined
      ? Math.round(Number(emp.officialCommissionCents))
      : null;

  return {
    key: emp.key,
    name: emp.name,
    isUnknown: Boolean(emp.isUnknown),
    roles: Array.from(emp.roles || []),
    itemsCount: Math.round(Number(emp.itemsCount || 0)),
    ordersCount: Math.round(Number(emp.ordersCount || 0)),
    waiterSalesCents: waiterSales,
    operatorSalesCents: opSales,
    salesBaseCents,
    serviceFeeCents,
    officialCommissionCents,
    bonusCents,
    totalCommissionAndBonusCents: serviceFeeCents + bonusCents,
    cancelsCount,
    cancelsCents,
    cancelRatePct,
    feeRemovalsCount,
    feeRemovalBaseCents,
    feeRemovalsInternalCount,
    feeRemovalsInternalBaseCents,
    feeRemovalsCustomerCount,
    feeRemovalCustomerBaseCents,
    estimatedLostFeeCents,
    feeRemovalRatePct,
    discountsCount,
    discountsCents,
    discountRatePct,
    zeroReceiptsCount,
    blankReceiptsCount,
    lateNightEventsCount,
    riskScore,
    riskLevel,
    riskFlags
  };
}

function getOrCreateEmployeeBucket(map, rawName) {
  const id = normalizePersonIdentity(rawName);
  let bucket = map.get(id.key);
  if (!bucket) {
    bucket = {
      key: id.key,
      name: id.display,
      isUnknown: id.isUnknown,
      roles: new Set(),
      itemsCount: 0,
      ordersCount: 0,
      waiterSalesCents: 0,
      operatorSalesCents: 0,
      serviceFeeCents: 0,
      bonusCents: 0,
      cancelsCount: 0,
      cancelsCents: 0,
      feeRemovalsCount: 0,
      feeRemovalBaseCents: 0,
      feeRemovalsInternalCount: 0,
      feeRemovalsInternalBaseCents: 0,
      feeRemovalsCustomerCount: 0,
      feeRemovalCustomerBaseCents: 0,
      discountsCount: 0,
      discountsCents: 0,
      zeroReceiptsCount: 0,
      blankReceiptsCount: 0,
      lateNightEventsCount: 0
    };
    map.set(id.key, bucket);
  }
  return bucket;
}

export function resolveTerminalDeviceRole(rawName) {
  const upper = normalizeTokenUpper(rawName);
  if (!upper || upper === 'TERMINAL_NAO_IDENTIFICADO') return 'Não identificado';
  if (/POS[-\s]?REDE|\bREDE\b|\bTEF\b|MAQUININHA|N960|L300|SMART\s*POS|GETNET|CIELO|STONE|C6\s*PAY/.test(upper)) {
    return 'POS Mobile / Rede';
  }
  if (/TOTEM|AUTOATEND|S7VUVBE/.test(upper)) {
    return 'Totem Autoatendimento';
  }
  if (/SERVIDOR|CAIXA\s*0?1|PDV\s*PRINCIPAL/.test(upper)) {
    return 'Caixa Principal / Servidor';
  }
  if (/NOTEBOOK|NOT\b|GARCOM|TABLET|DESKTOP/.test(upper)) {
    return 'Terminal Auxiliar';
  }
  return 'PDV / Terminal';
}

const REAL_CHANNEL_META = Object.freeze({
  MESA: { label: 'Mesas / Salão', isSelfService: false, isDigital: false },
  TOTEM: { label: 'Totem Autoatendimento', isSelfService: true, isDigital: true },
  GASTROFOOD: { label: 'GastroFood Online', isSelfService: true, isDigital: true },
  DELIVERY_PROPRIO: { label: 'Delivery Próprio', isSelfService: false, isDigital: true },
  BALCAO: { label: 'Balcão', isSelfService: false, isDigital: false },
  IFOOD: { label: 'iFood Marketplace', isSelfService: true, isDigital: true },
  PAGTO_NP: { label: 'Quitação Fiado (Pagto NP)', isSelfService: false, isDigital: false }
});

export function resolveCanonicalRealChannel(record = {}) {
  const modUp = normalizeTokenUpper(record?.modulo || record?.module || '');
  const origUp = normalizeTokenUpper(record?.origem || record?.origin || '');
  const opUp = normalizeTokenUpper(record?.operador || record?.operatorName || '');
  const combo = `${modUp} ${origUp}`;

  if (modUp.includes('PAGTO NP')) return 'PAGTO_NP';
  if (/GASTRO\s*FOOD/.test(combo)) return 'GASTROFOOD';
  if (/IFOOD/.test(combo)) return 'IFOOD';
  if (/TOTEM|AUTOATEND/.test(`${combo} ${opUp}`)) return 'TOTEM';
  const baseMod = normalizeOrderModule(record?.modulo || record?.module, record?.origem || record?.origin, record?.nomeMaquina || record?.machineName);
  if (baseMod === 'DELIVERY') return 'DELIVERY_PROPRIO';
  if (baseMod === 'BALCAO') return 'BALCAO';
  if (baseMod === 'TOTEM') return 'TOTEM';
  return 'MESA';
}

function classifyComboIngredientPart(rawPart, partIndex = 0) {
  const up = normalizeTokenUpper(rawPart);
  if (!up) return 'extras';
  if (/AO\s*PONTO|BEM\s*PASSAD|MAL\s*PASSAD|AO\s*TEMPO|AOTEMP|\bPONTO\b|\bSELAD/i.test(up)) return 'doneness';
  if (/MAIONESE|MOLHO|KETCHUP|MOSTARDA|BARBECUE|BACONESE|CHIPOTLE|CHEDDAR\s*CREM|CATUPIRY|GELEIA|\bALHO\b/i.test(up)) return 'sauces';
  if (/COCA|GUARANA|FANTA|SPRITE|PEPSI|SCHWEPPES|SCHWPPES|H2O|SUCO|\bAGUA\b|REFRI|CHOPP|CERVEJA|DEL\s*VALLE|TUBAINA|KUAT|LATA/i.test(up)) return 'drinks';
  if (/BATATA|FRITA|ONION|ANEIS|NUGGET|MANDIOCA|POLENTA|ARROZ|SALADA|FAROFA|PAO\s*DE\s*ALHO/i.test(up)) return 'sides';
  if (partIndex === 0) return 'burgers';
  return 'extras';
}

function finalizeComboBucket(map) {
  const arr = Array.from(map.values()).sort((a, b) => b.qty - a.qty);
  const totalQty = arr.reduce((s, x) => s + x.qty, 0);
  return arr.map((x) => ({
    name: x.name,
    qty: x.qty,
    sharePct: totalQty > 0 ? Number(((x.qty / totalQty) * 100).toFixed(1)) : 0
  }));
}

function createComboAccumulator() {
  return {
    totalCombosQty: 0,
    totalCombosCents: 0,
    hasGenericGroupWarning: false,
    burgers: new Map(),
    sides: new Map(),
    drinks: new Map(),
    sauces: new Map(),
    doneness: new Map(),
    extras: new Map()
  };
}

function pushComboBucketEntry(map, rawName, qty) {
  const cleaned = String(rawName || '').trim();
  const key = normalizeTokenUpper(cleaned);
  if (!key) return;
  const cur = map.get(key) || { name: cleaned, qty: 0 };
  cur.qty += qty;
  map.set(key, cur);
}

function finalizeComboAccumulator(acc) {
  return {
    totalCombosQty: acc.totalCombosQty,
    totalCombosCents: acc.totalCombosCents,
    hasGenericGroupWarning: Boolean(acc.hasGenericGroupWarning),
    burgers: finalizeComboBucket(acc.burgers),
    sides: finalizeComboBucket(acc.sides),
    drinks: finalizeComboBucket(acc.drinks),
    sauces: finalizeComboBucket(acc.sauces),
    doneness: finalizeComboBucket(acc.doneness),
    extras: finalizeComboBucket(acc.extras)
  };
}

function isLikelyStaffName(rawName, employeeFirstNamesSet) {
  const up = normalizeTokenUpper(rawName);
  if (!up) return false;
  if (/FUNCIONARI|BURGUER\s*PLUS|BURGUERPLUS|\bBURGUER\b|GERENTE|COZINHA|CHAPEIRO|MOTOBOY|GARCOM|\bCAIXA\b|EQUIPE/.test(up)) {
    return true;
  }
  const firstWord = up.split(' ')[0];
  return Boolean(firstWord && firstWord.length >= 4 && employeeFirstNamesSet.has(firstWord));
}

function buildStaffAccountLedger({
  pendingDebtors = [],
  receivedPendingPayments = [],
  internalConsumptionCents = 0,
  internalConsumptionCostCents = 0,
  valesItems = [],
  employees = []
} = {}) {
  const employeeFirstNames = new Set();
  for (const e of employees || []) {
    if (!e || e.isUnknown) continue;
    const w = normalizeTokenUpper(e.name).split(' ')[0];
    if (w && w.length >= 4) employeeFirstNames.add(w);
  }

  const debtorAcc = new Map();
  let totalPendingCents = 0;
  let staffPendingCents = 0;

  for (const p of pendingDebtors || []) {
    const id = normalizeDebtorIdentity(p?.debtor || p?.name || '');
    if (!id.key) continue;
    const amt = Math.max(0, Math.round(Number(p?.amountCents || 0)));
    if (amt <= 0) continue;
    const occ = Math.max(1, Math.round(Number(p?.occurrencesCount || 1)));
    const staffFlag = p?.isLikelyStaff !== undefined ? Boolean(p.isLikelyStaff) : isLikelyStaffName(id.display, employeeFirstNames);
    const cur = debtorAcc.get(id.key) || {
      key: id.key,
      name: id.display,
      amountCents: 0,
      occurrencesCount: 0,
      isLikelyStaff: staffFlag
    };
    cur.amountCents += amt;
    cur.occurrencesCount += occ;
    if (staffFlag) cur.isLikelyStaff = true;
    debtorAcc.set(id.key, cur);
    totalPendingCents += amt;
    if (cur.isLikelyStaff) staffPendingCents += amt;
  }

  const recAcc = new Map();
  let receivedPendingTotalCents = 0;
  for (const r of receivedPendingPayments || []) {
    const id = normalizeDebtorIdentity(r?.debtor || r?.name || '');
    if (!id.key) continue;
    const amt = Math.max(0, Math.round(Number(r?.amountCents || 0)));
    if (amt <= 0) continue;
    const method = String(r?.method || '').trim();
    const cur = recAcc.get(id.key) || {
      key: id.key,
      name: id.display,
      method,
      amountCents: 0,
      occurrencesCount: 0
    };
    cur.amountCents += amt;
    cur.occurrencesCount += Math.max(1, Math.round(Number(r?.occurrencesCount || 1)));
    if (!cur.method && method) cur.method = method;
    recAcc.set(id.key, cur);
    receivedPendingTotalCents += amt;
  }

  const valeAcc = new Map();
  let staffValesCents = 0;
  for (const v of valesItems || []) {
    const label = String(v?.name || v?.label || '').trim();
    const key = normalizeTokenUpper(label);
    const amt = Math.max(0, Math.round(Number(v?.totalCents ?? v?.amountCents ?? 0)));
    if (!key || amt <= 0) continue;
    const cur = valeAcc.get(key) || {
      key,
      name: label,
      amountCents: 0,
      count: 0
    };
    cur.amountCents += amt;
    cur.count += Math.max(1, Math.round(Number(v?.count || 1)));
    valeAcc.set(key, cur);
    staffValesCents += amt;
  }

  const customerPendingCents = Math.max(0, totalPendingCents - staffPendingCents);
  const internalPendingSharePct =
    totalPendingCents > 0 ? Number(((staffPendingCents / totalPendingCents) * 100).toFixed(1)) : 0;
  const effectiveInternalCost =
    internalConsumptionCostCents > 0 ? internalConsumptionCostCents : internalConsumptionCents;

  return {
    pendingDebtors: Array.from(debtorAcc.values()).sort((a, b) => b.amountCents - a.amountCents),
    receivedPendingPayments: Array.from(recAcc.values()).sort((a, b) => b.amountCents - a.amountCents),
    vales: Array.from(valeAcc.values()).sort((a, b) => b.amountCents - a.amountCents),
    totalPendingCents,
    staffPendingCents,
    customerPendingCents,
    internalPendingSharePct,
    receivedPendingTotalCents,
    netPendingVariationCents: totalPendingCents - receivedPendingTotalCents,
    internalConsumptionCents: Math.max(0, Math.round(Number(internalConsumptionCents || 0))),
    internalConsumptionCostCents: Math.max(0, Math.round(Number(internalConsumptionCostCents || 0))),
    staffValesCents,
    totalStaffBenefitAndAdvanceCents: staffPendingCents + effectiveInternalCost + staffValesCents
  };
}

function getOrCreateTerminalBucket(map, rawTerminal) {
  const id = normalizeTerminalIdentity(rawTerminal);
  let bucket = map.get(id.key);
  if (!bucket) {
    bucket = {
      key: id.key,
      name: id.display,
      isUnknown: id.isUnknown,
      deviceRole: resolveTerminalDeviceRole(id.display),
      ordersCount: 0,
      salesCents: 0,
      cancelsCount: 0,
      cancelsCents: 0,
      blankReceiptsCount: 0,
      blankOperatorCount: 0,
      blankOperatorCents: 0,
      zeroReceiptsCount: 0,
      atypicalChangeCount: 0,
      changeTotalCents: 0,
      paymentMix: {
        pixCents: 0,
        creditoCents: 0,
        debitoCents: 0,
        dinheiroCents: 0,
        pendenteCents: 0,
        outrosCents: 0
      }
    };
    map.set(id.key, bucket);
  }
  return bucket;
}

function resolveFilesFromSource({ parsedFiles, result, session }) {
  if (Array.isArray(parsedFiles) && parsedFiles.length > 0) return parsedFiles;
  if (Array.isArray(session?.reconciled_summary?.parsedFilesSnapshot)) {
    return session.reconciled_summary.parsedFilesSnapshot;
  }
  if (Array.isArray(result?.parsedFiles)) return result.parsedFiles;
  return [];
}

function findFileByType(filesList, fileType) {
  for (const item of filesList || []) {
    const f = item?.parsed || item;
    if (f && f.status !== 'error' && f.fileType === fileType) return f;
  }
  return null;
}

function findFilesByType(filesList, fileType) {
  const matches = [];
  for (const item of filesList || []) {
    const f = item?.parsed || item;
    if (f && f.status !== 'error' && f.fileType === fileType) matches.push(f);
  }
  return matches;
}

/**
 * Extrai a inteligência executiva completa (Saúde Fiscal, Cascata Real,
 * Engenharia de Cardápio ABC + Adicionais, Mapa de Calor por Hora, Radar Antifraude
 * por Equipe/Terminal e Saídas Categorizadas) para uma sessão única ou em edição.
 */
export function buildSessionOwnerIntelligence({ result = null, parsedFiles = null, session = null } = {}) {
  const snap = session?.reconciled_summary || {};
  const effectiveResult = result || {
    referenceDate: session?.reference_date || '',
    storeName: session?.store_name || '',
    operatorName: session?.operator_name || '',
    status: session?.status || 'draft',
    systemTotalCents: Number(session?.system_total_cents || 0),
    realTotalCents: Number(session?.real_total_cents || 0),
    diffTotalCents: Number(session?.diff_cents || 0),
    mirrorRows: snap.mirrorRows || [],
    cashDrawerSummary: snap.cashDrawerSummary || {},
    financialMetrics: snap.financialMetrics || {},
    auditInsights: snap.auditInsights || null,
    systemItems: [],
    realItems: [],
    activeRealItems: []
  };

  const filesList = resolveFilesFromSource({ parsedFiles, result, session });
  const pdvFile = findFileByType(filesList, 'pdv_vendas');
  const soldItemsFile = findFileByType(filesList, 'pdv_itens_vendidos');
  const cancelledFile = findFileByType(filesList, 'pdv_cancelamentos');
  const discountsFile = findFileByType(filesList, 'pdv_descontos');
  const txtFile = findFileByType(filesList, 'fechamento_txt');
  const summaryTxtFile = findFileByType(filesList, 'fechamento_resumo_txt');

  const drawer = effectiveResult.cashDrawerSummary || {};
  const metrics = effectiveResult.financialMetrics || {};
  const audit = effectiveResult.auditInsights || {};
  const mirrorRows = Array.isArray(effectiveResult.mirrorRows) ? effectiveResult.mirrorRows : [];
  const getMirrorCents = (key) => Number((mirrorRows.find((r) => r && r.key === key) || {}).systemCents || 0);

  // 1. Saúde Fiscal (NFC-e / SAT)
  const cuponsQtd = Number(metrics.fiscalCouponsCount ?? txtFile?.summary?.cuponsQtd ?? 0);
  const cuponsCents = Number(metrics.fiscalCouponsCents ?? txtFile?.summary?.cuponsCents ?? 0);
  const grossFromTxt = Number(
    metrics.grossBillingCents ??
      summaryTxtFile?.summary?.faturamentoBrutoCents ??
      txtFile?.summary?.vendasNoGeralCents ??
      0
  );
  const receiptsTotalCents = Number(effectiveResult.systemTotalCents || 0);
  const fiscalSalesBaseCents = receiptsTotalCents > 0 ? receiptsTotalCents : grossFromTxt;
  const digitalMandatoryCents = getMirrorCents('pix') + getMirrorCents('cartao') + getMirrorCents('ticket');
  const fiscalHealth = computeFiscalHealthSummary({
    couponsCount: cuponsQtd,
    couponsCents: cuponsCents,
    salesBaseCents: fiscalSalesBaseCents,
    digitalMandatoryCents,
    hasTxtReport: Boolean(txtFile) || cuponsQtd > 0 || cuponsCents > 0
  });

  // 2. Saídas Categorizadas da Gaveta
  const fallbackSuppliers = Number(
    metrics.supplierPaymentsCents ??
      drawer.saidasPagamentosCents ??
      summaryTxtFile?.summary?.pagamentoFornecedoresCents ??
      0
  );
  const outflowsInsights = categorizeDrawerOutflows(drawer.saidasDetalhadas || [], fallbackSuppliers);

  // 3. Cascata de Caixa Real
  const internalConsumptionCostCents = Number(
    metrics.internalConsumptionCostCents ??
      audit.internalConsumptionCostCents ??
      summaryTxtFile?.summary?.consumoInternoCustoCents ??
      0
  );
  const discountsRepresentFeeRemovalsOnly = Boolean(
    metrics.discountsRepresentFeeRemovalsOnly ?? audit.discountsRepresentFeeRemovalsOnly
  );
  const phantomDiscountCents = Number(metrics.phantomDiscountCents ?? audit.phantomDiscountCents ?? 0);
  const waterfallDiscountsCents = discountsRepresentFeeRemovalsOnly
    ? 0
    : Number(metrics.effectiveProductDiscountsCents ?? audit.effectiveProductDiscountsCents ?? metrics.discountsCents ?? 0);

  const cashWaterfall = computeCashWaterfallSummary({
    receiptsTotalCents,
    discountsCents: waterfallDiscountsCents,
    discountsRepresentFeeRemovalsOnly,
    phantomDiscountCents,
    cancelledCents: metrics.cancelledCents || 0,
    mdrFeeCents: metrics.totalMdrFeeCents || 0,
    internalConsumptionCents: metrics.internalConsumptionCents || 0,
    internalConsumptionCostCents,
    supplierOutflowsCents: outflowsInsights.totalOperationalOutflowsCents,
    serviceFeeCents: metrics.serviceFeeCents || 0,
    deliveryFeeCents: metrics.deliveryFeeCents || 0
  });

  // 4. Engenharia de Cardápio (Produtos, Subgrupos Curva ABC, Adicionais & Canais)
  const soldRows = (soldItemsFile?.rows || []).filter((r) => r && !r.isAggregateRow);
  const complementsAggregateRows = (soldItemsFile?.rows || []).filter((r) => r && r.isAggregateRow);

  const subGroupMap = new Map();
  const productMap = new Map();
  const moduleStatsMap = new Map();
  const realChannelMap = new Map();
  const comboAcc = createComboAccumulator();
  const distinctGroupsSet = new Set();
  const distinctSubGroupsSet = new Set();
  const upsellByModuleMap = new Map();
  const upsellByWaiterMap = new Map();
  const employeeMap = new Map();
  const terminalMap = new Map();
  const turnMap = new Map();

  const hours = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    hourLabel: `${String(hour).padStart(2, '0')}h`,
    salesCents: 0,
    ordersCount: 0,
    itemsCount: 0,
    avgTicketCents: 0,
    cancelledCount: 0,
    cancelledCents: 0,
    discountsCount: 0,
    discountsCents: 0,
    feeRemovalsCount: 0
  }));

  const ensureTurn = (rawTurn) => {
    const tLabel = String(rawTurn || '1').trim() || '1';
    const key = normalizeTokenUpper(tLabel);
    let b = turnMap.get(key);
    if (!b) {
      b = {
        turn: tLabel,
        ordersCount: 0,
        itemsCount: 0,
        salesCents: 0,
        cancelsCount: 0,
        cancelsCents: 0,
        discountsCents: 0
      };
      turnMap.set(key, b);
    }
    return b;
  };

  let explicitUpsellCents = 0;

  const feeStats = soldRows.length > 0
    ? computeOrderServiceAndDeliveryFees(soldRows, txtFile?.summary || null)
    : null;

  if (soldRows.length > 0) {
    for (const it of soldRows) {
      const qty = Number(it.qty || 1);
      const total = Math.max(0, Number(it.totalCents || 0));
      const bonus = Math.max(0, Number(it.bonusCents || 0));
      const itemDisc = Math.max(0, Number(it.discountCents || 0));

      const subKey = String(it.subGroup || it.group || 'OUTROS').trim() || 'OUTROS';
      const rawGroupTok = normalizeTokenUpper(it.group || '');
      if (rawGroupTok) distinctGroupsSet.add(rawGroupTok);
      const rawSubTok = normalizeTokenUpper(it.subGroup || '');
      if (rawSubTok) distinctSubGroupsSet.add(rawSubTok);

      const subCur = subGroupMap.get(subKey) || { name: subKey, qty: 0, totalCents: 0 };
      subCur.qty += qty;
      subCur.totalCents += total;
      subGroupMap.set(subKey, subCur);

      const formatted = formatSoldProductName(it.product);
      if (formatted.comboParts && formatted.comboParts.length > 0) {
        comboAcc.totalCombosQty += qty;
        comboAcc.totalCombosCents += total;
        formatted.comboParts.forEach((part, partIdx) => {
          const bucketName = classifyComboIngredientPart(part, partIdx);
          pushComboBucketEntry(comboAcc[bucketName], part, qty);
        });
      }
      const prodKey = formatted.displayName || String(it.product || 'Produto').trim();
      const prodCur = productMap.get(prodKey) || { name: prodKey, qty: 0, totalCents: 0, category: subKey };
      prodCur.qty += qty;
      prodCur.totalCents += total;
      productMap.set(prodKey, prodCur);

      const modKey = normalizeOrderModule(it.module, it.origin, it.machineName);
      const modCur = moduleStatsMap.get(modKey) || { module: modKey, itemsCount: 0, totalCents: 0, ordersCount: 0 };
      modCur.itemsCount += qty;
      modCur.totalCents += total;
      moduleStatsMap.set(modKey, modCur);

      const isExplicitComplementItem = /ADICION|COMPLEMENT|BORDA|ACRESC|EXTRA\b/i.test(`${it.subGroup || ''} ${it.group || ''} ${it.product || ''}`);
      if (isExplicitComplementItem && total > 0) {
        explicitUpsellCents += total;
        const uMod = upsellByModuleMap.get(modKey) || { module: modKey, totalCents: 0, count: 0 };
        uMod.totalCents += total;
        uMod.count += qty;
        upsellByModuleMap.set(modKey, uMod);

        const wId = normalizePersonIdentity(it.waiter);
        if (!wId.isUnknown) {
          const uW = upsellByWaiterMap.get(wId.key) || { name: wId.display, totalCents: 0, count: 0 };
          uW.totalCents += total;
          uW.count += qty;
          upsellByWaiterMap.set(wId.key, uW);
        }
      }

      if (it.waiter) {
        const wBucket = getOrCreateEmployeeBucket(employeeMap, it.waiter);
        wBucket.roles.add('Garçom');
        wBucket.itemsCount += qty;
        wBucket.waiterSalesCents += total;
        wBucket.bonusCents += bonus;
      }

      const h = parseHourFromRecord(it);
      if (h !== null) {
        hours[h].itemsCount += qty;
      }
      if (it.turn) {
        ensureTurn(it.turn).itemsCount += qty;
      }
    }
    if (feeStats) {
      for (const [rawWaiterName, dedupFeeCents] of feeStats.serviceFeeByWaiter.entries()) {
        const wb = getOrCreateEmployeeBucket(employeeMap, rawWaiterName);
        wb.serviceFeeCents = dedupFeeCents;
      }
      for (const emp of employeeMap.values()) {
        const comm = feeStats.officialCommissionByWaiter.get(emp.name);
        if (comm !== undefined) emp.officialCommissionCents = comm;
      }
    }
  } else {
    for (const s of audit.bySubGroup || []) {
      subGroupMap.set(s.name, { name: s.name, qty: Number(s.qty || 0), totalCents: Number(s.totalCents || 0) });
    }
    for (const p of audit.topProducts || []) {
      productMap.set(p.name, { name: p.name, qty: Number(p.qty || 0), totalCents: Number(p.totalCents || 0), category: p.category || '' });
    }
    for (const m of audit.byModule || []) {
      moduleStatsMap.set(m.module, { module: m.module, itemsCount: Number(m.itemsCount || 0), totalCents: Number(m.totalCents || 0), ordersCount: 0 });
    }
    for (const w of audit.byWaiter || []) {
      const wb = getOrCreateEmployeeBucket(employeeMap, w.name);
      wb.roles.add('Garçom');
      wb.itemsCount += Number(w.itemsCount || 0);
      wb.waiterSalesCents += Number(w.totalCents || 0);
      wb.serviceFeeCents += Number(w.serviceFeeCents || 0);
      wb.bonusCents += Number(w.bonusCents || 0);
    }
  }

  // Recebimentos PDV (pdv_vendas ou fallback systemItems): alimenta horários, operadores, terminais, trocos e canais
  const seenSittingByModNum = new Map();
  const seenOrdersByTerm = new Set();
  const seenOrdersByOp = new Set();
  const TABLE_NEW_SITTING_GAP_SEC = 20 * 60;
  const rawPdvSourceRows = Array.isArray(pdvFile?.rows) && pdvFile.rows.length > 0
    ? pdvFile.rows.map((r) => ({
        numero: r.numero || '',
        modulo: r.modulo || '',
        origem: r.origem || '',
        category: r.category || '',
        subType: r.subType || '',
        administradora: r.administradora || '',
        formaPagto: r.formaPagto || '',
        amountCents: Number(r.amountCents || 0),
        receivedCents: r.receivedCents,
        recebidoEmBranco: Boolean(r.recebidoEmBranco),
        changeCents: Number(r.changeCents || 0),
        timeStr: r.timeStr || '',
        secondsOfDay: r.secondsOfDay,
        hasTime: r.hasTime,
        operador: r.operador || '',
        nomeMaquina: r.nomeMaquina || r.origem || '',
        turno: r.turno || ''
      }))
    : (effectiveResult.systemItems || []).map((s) => ({
        numero: s.referenceCode || '',
        modulo: s.metadata?.modulo || '',
        origem: s.metadata?.origem || '',
        category: s.category || '',
        subType: s.subCategory || '',
        administradora: s.metadata?.administradora || '',
        formaPagto: s.metadata?.formaPagto || '',
        amountCents: Number(s.amountCents || 0),
        receivedCents: null,
        recebidoEmBranco: Boolean(s.metadata?.recebidoEmBranco),
        changeCents: Number(s.metadata?.changeCents || 0),
        timeStr: s.timeStr || '',
        secondsOfDay: s.secondsOfDay,
        hasTime: Boolean(s.timeStr),
        operador: s.operatorName || '',
        nomeMaquina: s.terminalName || '',
        turno: s.metadata?.turno || ''
      }));

  const pdvSourceRows = [...rawPdvSourceRows].sort(
    (a, b) => Number(a.secondsOfDay || 0) - Number(b.secondsOfDay || 0)
  );

  const benignZeroReceiptKeys = new Set(
    (audit.zeroPdvReceipts || [])
      .filter((z) => z && z.isOperationalNoteOnly)
      .map((z) => `${normalizeOrderModule(z.module || 'MESA')}#${normalizeOrderNumber(z.table)}#${z.timeStr || ''}`)
  );

  let hasHourlySalesFromPdv = false;
  for (let rowIdx = 0; rowIdx < pdvSourceRows.length; rowIdx++) {
    const r = pdvSourceRows[rowIdx];
    const amt = Math.max(0, Number(r.amountCents || 0));
    const modUpper = normalizeTokenUpper(r.modulo || '');
    const isPendingSettlement = modUpper.includes('PAGTO NP');
    const modKey = isPendingSettlement ? 'PAGTO_NP' : normalizeOrderModule(r.modulo, r.origem, r.nomeMaquina);
    const modCur = moduleStatsMap.get(modKey) || { module: modKey, itemsCount: 0, totalCents: 0, ordersCount: 0 };

    const sec = Number.isFinite(Number(r.secondsOfDay)) ? Number(r.secondsOfDay) : 0;
    const baseNum = String(r.numero || '').trim();
    const baseModNumKey = baseNum && baseNum !== '0'
      ? `${modKey}#${modKey === 'DELIVERY' ? `${normalizeTokenUpper(r.origem || '')}:` : ''}${baseNum}`
      : `anon#${rowIdx}`;

    const prevSitting = seenSittingByModNum.get(baseModNumKey);
    const isMesaReusedAfterGap =
      prevSitting &&
      modKey === 'MESA' &&
      (r.hasTime || sec > 0) &&
      (prevSitting.hasTime || prevSitting.lastSec > 0) &&
      Math.abs(sec - prevSitting.lastSec) > TABLE_NEW_SITTING_GAP_SEC;

    let sittingIdx = 1;
    let isNewSitting = false;
    if (!prevSitting) {
      isNewSitting = true;
      sittingIdx = 1;
      seenSittingByModNum.set(baseModNumKey, { count: 1, lastSec: sec, hasTime: Boolean(r.hasTime || sec > 0) });
    } else if (isMesaReusedAfterGap) {
      isNewSitting = true;
      prevSitting.count += 1;
      prevSitting.lastSec = sec;
      sittingIdx = prevSitting.count;
    } else {
      sittingIdx = prevSitting.count;
      if (sec > 0) prevSitting.lastSec = sec;
    }

    const sittingToken = `${baseModNumKey}#S${sittingIdx}`;
    const isNewOrder = isNewSitting;
    if (isNewOrder) {
      modCur.ordersCount += 1;
    }
    // Se não houve arquivo Itens Vendidos, usamos o recebido PDV por módulo como receita do canal
    if (soldRows.length === 0 && (!audit.byModule || audit.byModule.length === 0)) {
      modCur.totalCents += amt;
    }
    moduleStatsMap.set(modKey, modCur);

    const opBucket = getOrCreateEmployeeBucket(employeeMap, r.operador);
    if (!opBucket.isUnknown) opBucket.roles.add('Operador PDV');
    const opOrderToken = `${opBucket.key}|${sittingToken}`;
    if (!seenOrdersByOp.has(opOrderToken)) {
      seenOrdersByOp.add(opOrderToken);
      opBucket.ordersCount += 1;
    }
    opBucket.operatorSalesCents += amt;
    const normZeroNum = normalizeOrderNumber(r.numero || r.orderNumber || '');
    const pdvZeroKey = `${modKey}#${normZeroNum}#${r.timeStr || ''}`;
    const isBenignZeroReceipt = benignZeroReceiptKeys.has(pdvZeroKey);
    if (amt === 0 && r.numero && !isBenignZeroReceipt) opBucket.zeroReceiptsCount += 1;
    if (r.recebidoEmBranco && amt > 0) opBucket.blankReceiptsCount += 1;

    const termBucket = getOrCreateTerminalBucket(terminalMap, r.nomeMaquina);
    const termOrderToken = `${termBucket.key}|${sittingToken}`;
    if (!seenOrdersByTerm.has(termOrderToken)) {
      seenOrdersByTerm.add(termOrderToken);
      termBucket.ordersCount += 1;
    }
    termBucket.salesCents += amt;
    if (!String(r.operador || '').trim() && amt > 0) {
      termBucket.blankOperatorCount += 1;
      termBucket.blankOperatorCents += amt;
    }
    if (amt > 0) {
      const payCat = normalizeTokenUpper(r.category || '');
      const paySub = normalizeTokenUpper(`${r.subType || ''} ${r.administradora || ''} ${r.formaPagto || ''}`);
      if (payCat === 'PIX' || /PIX/.test(paySub)) {
        termBucket.paymentMix.pixCents += amt;
      } else if (payCat === 'CARTAO') {
        if (/DEB|ELECTRON|MAESTRO/.test(paySub)) {
          termBucket.paymentMix.debitoCents += amt;
        } else {
          termBucket.paymentMix.creditoCents += amt;
        }
      } else if (payCat === 'DINHEIRO') {
        termBucket.paymentMix.dinheiroCents += amt;
      } else if (payCat === 'PENDENTE') {
        termBucket.paymentMix.pendenteCents += amt;
      } else {
        termBucket.paymentMix.outrosCents += amt;
      }

      const realChKey = resolveCanonicalRealChannel(r);
      const rcMeta = REAL_CHANNEL_META[realChKey] || { label: realChKey, isSelfService: false, isDigital: false };
      const rcCur = realChannelMap.get(realChKey) || {
        channel: realChKey,
        label: rcMeta.label,
        isSelfService: rcMeta.isSelfService,
        isDigital: rcMeta.isDigital,
        totalCents: 0,
        ordersCount: 0
      };
      rcCur.totalCents += amt;
      if (isNewOrder) rcCur.ordersCount += 1;
      realChannelMap.set(realChKey, rcCur);
    }
    if (amt === 0 && r.numero && !isBenignZeroReceipt) termBucket.zeroReceiptsCount += 1;
    if (r.recebidoEmBranco && amt > 0) termBucket.blankReceiptsCount += 1;
    if (r.changeCents > 0) {
      termBucket.changeTotalCents += r.changeCents;
      if (r.changeCents >= 15000) termBucket.atypicalChangeCount += 1;
    }

    const h = parseHourFromRecord(r);
    if (h !== null && amt > 0) {
      hasHourlySalesFromPdv = true;
      hours[h].salesCents += amt;
      if (isNewOrder) hours[h].ordersCount += 1;
    }
    if (r.turno) {
      const tb = ensureTurn(r.turno);
      tb.salesCents += amt;
      if (isNewOrder) tb.ordersCount += 1;
    }
  }

  // Caso não tenha PlanilhaRecebimento, usa timestamp dos Itens Vendidos para o Mapa de Calor Horário
  if (!hasHourlySalesFromPdv && soldRows.length > 0) {
    for (const it of soldRows) {
      const h = parseHourFromRecord(it);
      if (h !== null) {
        hours[h].salesCents += Math.max(0, Number(it.totalCents || 0));
      }
      if (it.turn) {
        ensureTurn(it.turn).salesCents += Math.max(0, Number(it.totalCents || 0));
      }
    }
  }

  // Cancelamentos -> Horas, Turno, Equipe e Terminal
  const cancelList = Array.isArray(cancelledFile?.rows) && cancelledFile.rows.length > 0
    ? cancelledFile.rows
    : (audit.cancelledDetails || []);
  for (const c of cancelList) {
    const amt = Math.max(0, Number(c.totalCents || 0));
    const qty = Math.max(1, Number(c.qty || 1));
    const h = parseHourFromRecord(c);
    const isLate = h !== null && (h >= 22 || h <= 5);
    if (h !== null) {
      hours[h].cancelledCount += 1;
      hours[h].cancelledCents += amt;
    }
    const targetPerson = c.operator || c.waiter || '';
    const eb = getOrCreateEmployeeBucket(employeeMap, targetPerson);
    if (!eb.isUnknown && c.operator) eb.roles.add('Operador PDV');
    if (!eb.isUnknown && c.waiter) eb.roles.add('Garçom');
    eb.cancelsCount += 1;
    eb.cancelsCents += amt;
    if (isLate) eb.lateNightEventsCount += 1;

    if (c.waiter && c.operator && normalizePersonIdentity(c.waiter).key !== normalizePersonIdentity(c.operator).key) {
      const wb = getOrCreateEmployeeBucket(employeeMap, c.waiter);
      wb.roles.add('Garçom');
      wb.cancelsCount += 1;
      wb.cancelsCents += amt;
    }

    const tb = getOrCreateTerminalBucket(terminalMap, c.machineName || '');
    tb.cancelsCount += 1;
    tb.cancelsCents += amt;

    if (c.turn) {
      const turnB = ensureTurn(c.turn);
      turnB.cancelsCount += qty > 0 ? 1 : 0;
      turnB.cancelsCents += amt;
    }
  }

  // Descontos -> Horas, Turno e Equipe (ignora entradas sintéticas de Fita quando TXT apenas espelha remoção de 10%)
  const discountList = Array.isArray(discountsFile?.rows) && discountsFile.rows.length > 0
    ? discountsFile.rows.map((r) => ({
        amountCents: Number(r.discountCents || 0),
        employee: r.employee || '',
        timeStr: r.timeStr || '',
        turn: r.turn || '',
        isPhantomFeeRemoval: false
      }))
    : (audit.discountDetails || [])
        .filter((d) => !d.isPhantomFeeRemoval)
        .map((d) => ({
          amountCents: Number(d.amountCents || 0),
          employee: d.employee || '',
          timeStr: d.timeStr || '',
          turn: '',
          isPhantomFeeRemoval: false
        }));

  for (const d of discountList) {
    if (d.isPhantomFeeRemoval) continue;
    const amt = Math.max(0, Number(d.amountCents || 0));
    const h = parseHourFromRecord(d);
    const isLate = h !== null && (h >= 22 || h <= 5);
    if (h !== null) {
      hours[h].discountsCount += 1;
      hours[h].discountsCents += amt;
    }
    const eb = getOrCreateEmployeeBucket(employeeMap, d.employee);
    eb.discountsCount += 1;
    eb.discountsCents += amt;
    if (isLate) eb.lateNightEventsCount += 1;
    if (d.turn) ensureTurn(d.turn).discountsCents += amt;
  }

  // Remoções de Taxa 10% -> Horas e Equipe (separa Interno/Equipe vs Atraso Real Cliente)
  for (const fr of audit.feeRemovals || []) {
    const baseAmt = Math.max(0, Number(fr.totalCents || 0));
    const h = parseHourFromRecord(fr);
    const isLate = h !== null && (h >= 22 || h <= 5);
    const isInternalOrOp = Boolean(fr.isOperationalOrInternal);
    if (h !== null && !isInternalOrOp) {
      hours[h].feeRemovalsCount += 1;
    }
    const wId = normalizePersonIdentity(fr.waiter);
    const oId = normalizePersonIdentity(fr.operator);
    const primaryKey = !wId.isUnknown ? fr.waiter : fr.operator;
    const pb = getOrCreateEmployeeBucket(employeeMap, primaryKey);
    pb.feeRemovalsCount += 1;
    pb.feeRemovalBaseCents += baseAmt;
    if (isInternalOrOp) {
      pb.feeRemovalsInternalCount += 1;
      pb.feeRemovalsInternalBaseCents += baseAmt;
    } else {
      pb.feeRemovalsCustomerCount += 1;
      pb.feeRemovalCustomerBaseCents += baseAmt;
      if (isLate) pb.lateNightEventsCount += 1;
    }

    if (!wId.isUnknown && !oId.isUnknown && wId.key !== oId.key) {
      const ob = getOrCreateEmployeeBucket(employeeMap, fr.operator);
      ob.roles.add('Operador PDV');
      ob.feeRemovalsCount += 1;
      ob.feeRemovalBaseCents += baseAmt;
      if (isInternalOrOp) {
        ob.feeRemovalsInternalCount += 1;
        ob.feeRemovalsInternalBaseCents += baseAmt;
      } else {
        ob.feeRemovalsCustomerCount += 1;
        ob.feeRemovalCustomerBaseCents += baseAmt;
        if (isLate) ob.lateNightEventsCount += 1;
      }
    }
  }

  // Finaliza Mapa Horário e Picos
  for (const hb of hours) {
    hb.avgTicketCents = hb.ordersCount > 0 ? Math.round(hb.salesCents / hb.ordersCount) : 0;
  }
  const activeHours = hours.filter((h) => h.salesCents > 0 || h.ordersCount > 0 || h.cancelledCount > 0 || h.feeRemovalsCount > 0);
  const peakHour = [...hours].sort((a, b) => b.salesCents - a.salesCents)[0] || null;
  const maxHourSales = peakHour?.salesCents || 1;
  const enrichedHours = hours.map((h) => ({
    ...h,
    intensityPct: maxHourSales > 0 ? Math.round((h.salesCents / maxHourSales) * 100) : 0
  }));
  const lateNightHours = enrichedHours.filter((h) => h.hour >= 22 || h.hour <= 5);
  const lateNightCancelsCount = lateNightHours.reduce((s, h) => s + h.cancelledCount, 0);
  const lateNightCancelsCents = lateNightHours.reduce((s, h) => s + h.cancelledCents, 0);

  // Finaliza Complementos / Adicionais
  const aggregateComplementsCents = complementsAggregateRows.reduce((s, r) => s + Math.max(0, Number(r.totalCents || 0)), 0);
  const auditComplementsCents = Number(audit.complementsCents || 0);
  const totalComplementsCents = Math.max(aggregateComplementsCents, auditComplementsCents, explicitUpsellCents);

  const subGroupsRanked = classifyAbcRanking(
    Array.from(subGroupMap.values()).sort((a, b) => b.totalCents - a.totalCents)
  );
  const topProductsRanked = classifyAbcRanking(
    Array.from(productMap.values()).sort((a, b) => b.totalCents - a.totalCents).slice(0, 20)
  );
  const channelsTotalCents = Array.from(moduleStatsMap.values()).reduce((s, m) => s + m.totalCents, 0);
  const channels = Array.from(moduleStatsMap.values())
    .sort((a, b) => b.totalCents - a.totalCents)
    .map((m) => ({
      ...m,
      sharePct: channelsTotalCents > 0 ? Number(((m.totalCents / channelsTotalCents) * 100).toFixed(1)) : 0,
      avgTicketCents: m.ordersCount > 0 ? Math.round(m.totalCents / m.ordersCount) : 0
    }));

  comboAcc.hasGenericGroupWarning =
    soldRows.length > 0 && distinctGroupsSet.size <= 1 && distinctGroupsSet.has('DIVERSOS') && distinctSubGroupsSet.size >= 2;
  const comboIntelligence = finalizeComboAccumulator(comboAcc);

  if (realChannelMap.size === 0 && soldRows.length > 0) {
    for (const it of soldRows) {
      const chKey = resolveCanonicalRealChannel({
        modulo: it.module,
        origem: it.origin,
        operador: it.operator,
        nomeMaquina: it.machineName
      });
      const rcMeta = REAL_CHANNEL_META[chKey] || { label: chKey, isSelfService: false, isDigital: false };
      const cur = realChannelMap.get(chKey) || {
        channel: chKey,
        label: rcMeta.label,
        isSelfService: rcMeta.isSelfService,
        isDigital: rcMeta.isDigital,
        totalCents: 0,
        ordersCount: 0
      };
      cur.totalCents += Math.max(0, Number(it.totalCents || 0));
      realChannelMap.set(chKey, cur);
    }
  }

  const realChannelsTotalCents = Array.from(realChannelMap.values()).reduce((s, c) => s + c.totalCents, 0);
  const realChannels = Array.from(realChannelMap.values())
    .sort((a, b) => b.totalCents - a.totalCents)
    .map((c) => ({
      ...c,
      sharePct: realChannelsTotalCents > 0 ? Number(((c.totalCents / realChannelsTotalCents) * 100).toFixed(1)) : 0,
      avgTicketCents: c.ordersCount > 0 ? Math.round(c.totalCents / c.ordersCount) : 0
    }));
  const operationalRealChannelsCents = realChannels
    .filter((c) => c.channel !== 'PAGTO_NP')
    .reduce((s, c) => s + c.totalCents, 0);
  const selfServiceCents = realChannels.filter((c) => c.isSelfService).reduce((s, c) => s + c.totalCents, 0);
  const digitalChannelsCents = realChannels.filter((c) => c.isDigital).reduce((s, c) => s + c.totalCents, 0);
  const selfServiceSharePct =
    operationalRealChannelsCents > 0 ? Number(((selfServiceCents / operationalRealChannelsCents) * 100).toFixed(1)) : 0;
  const digitalChannelSharePct =
    operationalRealChannelsCents > 0 ? Number(((digitalChannelsCents / operationalRealChannelsCents) * 100).toFixed(1)) : 0;

  const itemsTotalRevenueCents = subGroupsRanked.reduce((s, g) => s + g.totalCents, 0) || receiptsTotalCents;
  const complementsSharePct =
    itemsTotalRevenueCents > 0 ? Number(((totalComplementsCents / itemsTotalRevenueCents) * 100).toFixed(1)) : 0;

  const employees = Array.from(employeeMap.values())
    .map(finalizeEmployeeRiskMetrics)
    .sort((a, b) => {
      if (a.isUnknown !== b.isUnknown) return a.isUnknown ? 1 : -1;
      return b.riskScore - a.riskScore || b.salesBaseCents - a.salesBaseCents;
    });

  const terminals = Array.from(terminalMap.values())
    .sort((a, b) => {
      if (a.isUnknown !== b.isUnknown) return a.isUnknown ? 1 : -1;
      return b.salesCents - a.salesCents;
    });

  const criticalRiskEmployees = employees.filter((e) => !e.isUnknown && e.riskLevel === 'critico');
  const attentionRiskEmployees = employees.filter((e) => !e.isUnknown && e.riskLevel === 'atencao');

  const valesOutflows = outflowsInsights.topOutflows.filter(
    (o) => o.categoryKey === 'vales_equipe' || /\bVALE\b|ADIANTAMENTO|FUNC\.?/i.test(o.name)
  );
  const staffAccountLedger = buildStaffAccountLedger({
    pendingDebtors: metrics.pendingDebtors || txtFile?.summary?.pendingDebtors || [],
    receivedPendingPayments: metrics.receivedPendingPayments || txtFile?.summary?.receivedPendingPayments || [],
    internalConsumptionCents: metrics.internalConsumptionCents || 0,
    internalConsumptionCostCents,
    valesItems: valesOutflows,
    employees
  });

  return {
    fiscalHealth,
    cashWaterfall,
    outflowsInsights,
    staffAccountLedger,
    menuEngineering: {
      totalItemsSoldCount: soldRows.length > 0 ? soldRows.length : Number(audit.totalSoldItemsCount || 0),
      itemsTotalRevenueCents,
      complementsCents: totalComplementsCents,
      complementsSharePct,
      complementsByModule: Array.from(upsellByModuleMap.values()).sort((a, b) => b.totalCents - a.totalCents),
      complementsByWaiter: Array.from(upsellByWaiterMap.values()).sort((a, b) => b.totalCents - a.totalCents),
      subGroups: subGroupsRanked,
      topProducts: topProductsRanked,
      channels,
      realChannels,
      selfServiceSharePct,
      digitalChannelSharePct,
      hasGenericGroupWarning: comboIntelligence.hasGenericGroupWarning,
      comboIntelligence
    },
    hourlyHeatmap: {
      hours: enrichedHours,
      activeHoursCount: activeHours.length,
      peakHour: peakHour && peakHour.salesCents > 0 ? peakHour : null,
      lateNightCancelsCount,
      lateNightCancelsCents,
      byTurn: Array.from(turnMap.values()).sort((a, b) => b.salesCents - a.salesCents)
    },
    fraudRadar: {
      employees,
      terminals,
      criticalCount: criticalRiskEmployees.length,
      attentionCount: attentionRiskEmployees.length,
      totalEstimatedLostFeeCents: employees.reduce((s, e) => s + e.estimatedLostFeeCents, 0),
      reopenedTablesCount: Array.isArray(audit.reopenedTables) ? audit.reopenedTables.length : 0,
      zeroPdvReceiptsCount: Number(
        audit.suspiciousZeroReceiptsCount ??
          (Array.isArray(audit.zeroPdvReceipts) ? audit.zeroPdvReceipts.filter((z) => !z.isOperationalNoteOnly).length : 0)
      ),
      criticalAlerts: audit.criticalAlerts || null
    }
  };
}

/**
 * Filtra sessões elegíveis para o BI Executivo conforme preset de período e busca de turno.
 */
export function filterBiSessionsByPeriod(sessions = [], periodKey = '30d', shiftFilter = 'ALL') {
  const valid = (Array.isArray(sessions) ? sessions : []).filter(
    (s) => s && ISO_DATE_RE.test(String(s.reference_date || '').slice(0, 10))
  );
  if (valid.length === 0) return { filtered: [], minDate: '', maxDate: '', anchorDate: '' };

  const sortedDates = valid.map((s) => String(s.reference_date).slice(0, 10)).sort();
  const anchorDate = sortedDates[sortedDates.length - 1];

  let dateFiltered = valid;
  if (periodKey === '7d' || periodKey === '15d' || periodKey === '30d') {
    const days = periodKey === '7d' ? 7 : periodKey === '15d' ? 15 : 30;
    const minCutoff = shiftIsoDateDays(anchorDate, -(days - 1));
    dateFiltered = valid.filter((s) => String(s.reference_date).slice(0, 10) >= minCutoff);
  } else if (periodKey === 'month') {
    const monthPrefix = anchorDate.slice(0, 7);
    dateFiltered = valid.filter((s) => String(s.reference_date).slice(0, 10).startsWith(monthPrefix));
  }

  const finalFiltered =
    shiftFilter && shiftFilter !== 'ALL'
      ? dateFiltered.filter((s) => normalizeTokenUpper(s.shift_label || 'Diário') === normalizeTokenUpper(shiftFilter))
      : dateFiltered;

  const finalDates = finalFiltered.map((s) => String(s.reference_date).slice(0, 10)).sort();
  return {
    filtered: finalFiltered,
    minDate: finalDates[0] || anchorDate,
    maxDate: finalDates[finalDates.length - 1] || anchorDate,
    anchorDate
  };
}

/**
 * Consolida múltiplos fechamentos salvos (7 DataDivas + Banco/Maquininhas) no Painel BI Executivo.
 */
export function aggregateMultiSessionCashBi({
  sessions = [],
  periodKey = '30d',
  shiftFilter = 'ALL'
} = {}) {
  const { filtered, minDate, maxDate, anchorDate } = filterBiSessionsByPeriod(sessions, periodKey, shiftFilter);

  const distinctDatesSet = new Set();
  const distinctShiftsSet = new Set();

  let balancedCount = 0;
  let totalSystemCents = 0;
  let totalRealCents = 0;
  let totalDiffCents = 0;
  let totalMdrFeeCents = 0;
  let totalNetDigitalCents = 0;
  let totalCancelledCents = 0;
  let totalCancelledCount = 0;
  let totalDiscountsCents = 0;
  let totalEffectiveDiscountsCents = 0;
  let totalPhantomDiscountsCents = 0;
  let totalInternalConsumptionCents = 0;
  let totalInternalConsumptionCostCents = 0;
  let totalDeliveryFeeCents = 0;
  let totalServiceFeeCents = 0;
  let totalGuestCount = 0;
  let totalSangriaCents = 0;
  let totalCashCountedCents = 0;
  let couponsCount = 0;
  let couponsCents = 0;
  let fiscalSalesBaseCents = 0;
  let digitalMandatoryCents = 0;
  let hasAnyTxtFiscal = false;
  let totalComplementsCents = 0;
  let totalReopenedTablesCount = 0;
  let totalZeroReceiptsCount = 0;

  const subGroupMap = new Map();
  const productMap = new Map();
  const moduleMap = new Map();
  const realChannelMap = new Map();
  const periodComboAcc = createComboAccumulator();
  const upsellByModuleMap = new Map();
  const upsellByWaiterMap = new Map();
  const employeeMap = new Map();
  const terminalMap = new Map();
  const periodReceivedPendingList = [];
  const periodValesList = [];
  const periodPendingList = [];
  const outflowCategoryMap = new Map();
  const outflowItemMap = new Map();
  const debtorMap = new Map();
  const allCardItems = [];
  let totalOperationalOutflowsCents = 0;

  // Matriz Dia da Semana (0..6) x Hora (0..23)
  const weekdayHourCells = {};
  const weekdayTotals = Array.from({ length: 7 }, (_, dayIdx) => ({
    dayIdx,
    label: WEEKDAY_LABELS_PT[dayIdx],
    salesCents: 0,
    ordersCount: 0,
    cancelledCount: 0,
    cancelledCents: 0,
    sessionsCount: 0
  }));
  const hourlyTotals = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    hourLabel: `${String(hour).padStart(2, '0')}h`,
    salesCents: 0,
    ordersCount: 0,
    itemsCount: 0,
    avgTicketCents: 0,
    cancelledCount: 0,
    cancelledCents: 0,
    discountsCount: 0,
    discountsCents: 0,
    feeRemovalsCount: 0
  }));

  for (const s of sessions || []) {
    if (s?.shift_label) distinctShiftsSet.add(String(s.shift_label).trim());
  }

  for (const session of filtered) {
    const refDate = String(session.reference_date || '').slice(0, 10);
    if (refDate) distinctDatesSet.add(refDate);

    const intel = buildSessionOwnerIntelligence({ session });
    const snap = session.reconciled_summary || {};
    const metrics = snap.financialMetrics || {};
    const drawer = snap.cashDrawerSummary || {};
    const mirrorRows = Array.isArray(snap.mirrorRows) ? snap.mirrorRows : [];
    const getMirrorSys = (key) => Number((mirrorRows.find((r) => r && r.key === key) || {}).systemCents || 0);

    if (session.status === 'balanced') balancedCount += 1;
    totalSystemCents += Number(session.system_total_cents || 0);
    totalRealCents += Number(session.real_total_cents || 0);
    totalDiffCents += Number(session.diff_cents || 0);
    totalMdrFeeCents += Number(metrics.totalMdrFeeCents || 0);
    totalNetDigitalCents += Number(metrics.totalNetDigitalCents || 0);
    totalCancelledCents += Number(metrics.cancelledCents || 0);
    totalCancelledCount += Number(metrics.cancelledCount || 0);
    totalDiscountsCents += Number(metrics.discountsCents || 0);
    totalEffectiveDiscountsCents += Number(intel.cashWaterfall.discountsCents || 0);
    totalPhantomDiscountsCents += Number(intel.cashWaterfall.phantomDiscountCents || 0);
    totalInternalConsumptionCents += Number(metrics.internalConsumptionCents || 0);
    totalInternalConsumptionCostCents += Number(intel.cashWaterfall.internalConsumptionCostCents || 0);
    totalDeliveryFeeCents += Number(metrics.deliveryFeeCents || 0);
    totalServiceFeeCents += Number(metrics.serviceFeeCents || 0);
    totalGuestCount += Number(metrics.guestCount || 0);
    totalSangriaCents += Number(session.cash_sangria_cents || drawer.sangriaCents || 0);
    if (session.cash_drawer_counted_cents !== null && session.cash_drawer_counted_cents !== undefined) {
      totalCashCountedCents += Number(session.cash_drawer_counted_cents || 0);
    }

    if (intel.fiscalHealth.hasFiscalData) {
      hasAnyTxtFiscal = true;
      couponsCount += intel.fiscalHealth.couponsCount;
      couponsCents += intel.fiscalHealth.couponsCents;
      fiscalSalesBaseCents += intel.fiscalHealth.salesBaseCents;
      digitalMandatoryCents += getMirrorSys('pix') + getMirrorSys('cartao') + getMirrorSys('ticket');
    }

    totalComplementsCents += intel.menuEngineering.complementsCents;
    totalReopenedTablesCount += intel.fraudRadar.reopenedTablesCount;
    totalZeroReceiptsCount += intel.fraudRadar.zeroPdvReceiptsCount;

    for (const sg of intel.menuEngineering.subGroups) {
      const cur = subGroupMap.get(sg.name) || { name: sg.name, qty: 0, totalCents: 0 };
      cur.qty += sg.qty;
      cur.totalCents += sg.totalCents;
      subGroupMap.set(sg.name, cur);
    }
    for (const p of intel.menuEngineering.topProducts) {
      const cur = productMap.get(p.name) || { name: p.name, qty: 0, totalCents: 0, category: p.category || '' };
      cur.qty += p.qty;
      cur.totalCents += p.totalCents;
      productMap.set(p.name, cur);
    }
    for (const ch of intel.menuEngineering.channels) {
      const cur = moduleMap.get(ch.module) || { module: ch.module, itemsCount: 0, totalCents: 0, ordersCount: 0 };
      cur.itemsCount += ch.itemsCount;
      cur.totalCents += ch.totalCents;
      cur.ordersCount += ch.ordersCount;
      moduleMap.set(ch.module, cur);
    }
    for (const rc of intel.menuEngineering.realChannels || []) {
      const cur = realChannelMap.get(rc.channel) || {
        channel: rc.channel,
        label: rc.label,
        isSelfService: rc.isSelfService,
        isDigital: rc.isDigital,
        totalCents: 0,
        ordersCount: 0
      };
      cur.totalCents += rc.totalCents;
      cur.ordersCount += rc.ordersCount;
      realChannelMap.set(rc.channel, cur);
    }
    if (intel.menuEngineering.comboIntelligence) {
      const ci = intel.menuEngineering.comboIntelligence;
      periodComboAcc.totalCombosQty += Number(ci.totalCombosQty || 0);
      periodComboAcc.totalCombosCents += Number(ci.totalCombosCents || 0);
      if (ci.hasGenericGroupWarning) periodComboAcc.hasGenericGroupWarning = true;
      for (const bucketKey of ['burgers', 'sides', 'drinks', 'sauces', 'doneness', 'extras']) {
        for (const item of ci[bucketKey] || []) {
          pushComboBucketEntry(periodComboAcc[bucketKey], item.name, Number(item.qty || 0));
        }
      }
    }
    if (intel.staffAccountLedger) {
      for (const d of intel.staffAccountLedger.pendingDebtors || []) periodPendingList.push(d);
      for (const r of intel.staffAccountLedger.receivedPendingPayments || []) periodReceivedPendingList.push(r);
      for (const v of intel.staffAccountLedger.vales || []) periodValesList.push(v);
    }
    for (const cm of intel.menuEngineering.complementsByModule) {
      const cur = upsellByModuleMap.get(cm.module) || { module: cm.module, totalCents: 0, count: 0 };
      cur.totalCents += cm.totalCents;
      cur.count += cm.count;
      upsellByModuleMap.set(cm.module, cur);
    }
    for (const cw of intel.menuEngineering.complementsByWaiter) {
      const cur = upsellByWaiterMap.get(cw.name) || { name: cw.name, totalCents: 0, count: 0 };
      cur.totalCents += cw.totalCents;
      cur.count += cw.count;
      upsellByWaiterMap.set(cw.name, cur);
    }

    // Funcionários & Terminais
    for (const emp of intel.fraudRadar.employees) {
      const eb = getOrCreateEmployeeBucket(employeeMap, emp.isUnknown ? 'Não informado' : emp.name);
      for (const r of emp.roles || []) eb.roles.add(r);
      eb.itemsCount += emp.itemsCount;
      eb.ordersCount += emp.ordersCount;
      eb.waiterSalesCents += emp.waiterSalesCents;
      eb.operatorSalesCents += emp.operatorSalesCents;
      eb.serviceFeeCents += emp.serviceFeeCents;
      eb.bonusCents += emp.bonusCents;
      eb.cancelsCount += emp.cancelsCount;
      eb.cancelsCents += emp.cancelsCents;
      eb.feeRemovalsCount += emp.feeRemovalsCount;
      eb.feeRemovalBaseCents += emp.feeRemovalBaseCents;
      eb.feeRemovalsInternalCount += Number(emp.feeRemovalsInternalCount || 0);
      eb.feeRemovalsInternalBaseCents += Number(emp.feeRemovalsInternalBaseCents || 0);
      eb.feeRemovalsCustomerCount += Number(emp.feeRemovalsCustomerCount ?? emp.feeRemovalsCount ?? 0);
      eb.feeRemovalCustomerBaseCents += Number(emp.feeRemovalCustomerBaseCents ?? emp.feeRemovalBaseCents ?? 0);
      eb.discountsCount += emp.discountsCount;
      eb.discountsCents += emp.discountsCents;
      eb.zeroReceiptsCount += emp.zeroReceiptsCount;
      eb.blankReceiptsCount += emp.blankReceiptsCount;
      eb.lateNightEventsCount += emp.lateNightEventsCount;
    }

    for (const t of intel.fraudRadar.terminals) {
      const tb = getOrCreateTerminalBucket(terminalMap, t.isUnknown ? '' : t.name);
      tb.ordersCount += t.ordersCount;
      tb.salesCents += t.salesCents;
      tb.cancelsCount += t.cancelsCount;
      tb.cancelsCents += t.cancelsCents;
      tb.blankReceiptsCount += t.blankReceiptsCount;
      tb.blankOperatorCount += Number(t.blankOperatorCount || 0);
      tb.blankOperatorCents += Number(t.blankOperatorCents || 0);
      tb.zeroReceiptsCount += t.zeroReceiptsCount;
      tb.atypicalChangeCount += t.atypicalChangeCount;
      tb.changeTotalCents += t.changeTotalCents;
      if (t.paymentMix) {
        tb.paymentMix.pixCents += Number(t.paymentMix.pixCents || 0);
        tb.paymentMix.creditoCents += Number(t.paymentMix.creditoCents || 0);
        tb.paymentMix.debitoCents += Number(t.paymentMix.debitoCents || 0);
        tb.paymentMix.dinheiroCents += Number(t.paymentMix.dinheiroCents || 0);
        tb.paymentMix.pendenteCents += Number(t.paymentMix.pendenteCents || 0);
        tb.paymentMix.outrosCents += Number(t.paymentMix.outrosCents || 0);
      }
    }

    // Saídas da gaveta
    totalOperationalOutflowsCents += intel.outflowsInsights.totalOperationalOutflowsCents;
    for (const cat of intel.outflowsInsights.byCategory) {
      const cur = outflowCategoryMap.get(cat.key) || { key: cat.key, label: cat.label, count: 0, totalCents: 0 };
      cur.count += cat.count;
      cur.totalCents += cat.totalCents;
      outflowCategoryMap.set(cat.key, cur);
    }
    for (const it of intel.outflowsInsights.topOutflows) {
      const key = normalizeTokenUpper(it.name);
      const cur = outflowItemMap.get(key) || {
        name: it.name,
        categoryKey: it.categoryKey,
        categoryLabel: it.categoryLabel,
        count: 0,
        totalCents: 0
      };
      cur.count += it.count;
      cur.totalCents += it.totalCents;
      outflowItemMap.set(key, cur);
    }

    // Fiado / Notas pendentes recorrentes
    for (const d of metrics.pendingDebtors || []) {
      const amt = Math.max(0, Number(d?.amountCents || 0));
      if (amt <= 0) continue;
      const did = normalizeDebtorIdentity(d?.debtor);
      const cur = debtorMap.get(did.key) || {
        key: did.key,
        name: did.display,
        occurrencesCount: 0,
        totalCents: 0,
        maxCents: 0,
        dates: [],
        lastSeenDate: ''
      };
      cur.occurrencesCount += 1;
      cur.totalCents += amt;
      if (amt > cur.maxCents) cur.maxCents = amt;
      if (refDate && !cur.dates.includes(refDate)) cur.dates.push(refDate);
      if (refDate && (!cur.lastSeenDate || refDate > cur.lastSeenDate)) cur.lastSeenDate = refDate;
      debtorMap.set(did.key, cur);
    }

    // Matriz Horária & Dia da Semana
    const weekdayIdx = resolveIsoWeekdayIndex(refDate);
    if (weekdayIdx !== null) {
      weekdayTotals[weekdayIdx].sessionsCount += 1;
    }
    for (const h of intel.hourlyHeatmap.hours) {
      const ht = hourlyTotals[h.hour];
      ht.salesCents += h.salesCents;
      ht.ordersCount += h.ordersCount;
      ht.itemsCount += h.itemsCount;
      ht.cancelledCount += h.cancelledCount;
      ht.cancelledCents += h.cancelledCents;
      ht.discountsCount += h.discountsCount;
      ht.discountsCents += h.discountsCents;
      ht.feeRemovalsCount += h.feeRemovalsCount;

      if (weekdayIdx !== null && (h.salesCents > 0 || h.ordersCount > 0 || h.cancelledCount > 0)) {
        weekdayTotals[weekdayIdx].salesCents += h.salesCents;
        weekdayTotals[weekdayIdx].ordersCount += h.ordersCount;
        weekdayTotals[weekdayIdx].cancelledCount += h.cancelledCount;
        weekdayTotals[weekdayIdx].cancelledCents += h.cancelledCents;

        const cellKey = `${weekdayIdx}_${h.hour}`;
        const cell = weekdayHourCells[cellKey] || {
          dayIdx: weekdayIdx,
          hour: h.hour,
          salesCents: 0,
          ordersCount: 0,
          cancelledCount: 0,
          cancelledCents: 0
        };
        cell.salesCents += h.salesCents;
        cell.ordersCount += h.ordersCount;
        cell.cancelledCount += h.cancelledCount;
        cell.cancelledCents += h.cancelledCents;
        weekdayHourCells[cellKey] = cell;
      }
    }

    // Cartões brutos para comparação acumulada de adquirentes
    const snapshotFiles = Array.isArray(snap.parsedFilesSnapshot) ? snap.parsedFilesSnapshot : [];
    for (const acqType of ['adquirente_rede', 'adquirente_c6pay']) {
      for (const acqFile of findFilesByType(snapshotFiles, acqType)) {
        for (const [rIdx, r] of (acqFile.rows || []).entries()) {
          if (!r || r.isApproved === false || r.category !== 'cartao') continue;
          if (refDate && r.dateStr && ISO_DATE_RE.test(r.dateStr) && r.dateStr !== refDate) continue;
          allCardItems.push({
            id: `${session.id}_${acqType}_${rIdx}`,
            source: r.source || (acqType === 'adquirente_rede' ? 'rede' : 'c6pay'),
            category: 'cartao',
            subType: r.subType || 'credito',
            amountCents: Number(r.amountCents || 0),
            feeCents: Number(r.feeCents || 0),
            netAmountCents: r.netCents != null ? Number(r.netCents) : Math.max(0, Number(r.amountCents || 0) - Number(r.feeCents || 0)),
            metadata: {
              bandeira: r.bandeira || '',
              modalidade: r.subType || ''
            }
          });
        }
      }
    }
  }

  for (const ht of hourlyTotals) {
    ht.avgTicketCents = ht.ordersCount > 0 ? Math.round(ht.salesCents / ht.ordersCount) : 0;
  }
  const peakHour = [...hourlyTotals].sort((a, b) => b.salesCents - a.salesCents)[0] || null;
  const maxHourSales = peakHour?.salesCents || 1;
  const hoursWithIntensity = hourlyTotals.map((h) => ({
    ...h,
    intensityPct: maxHourSales > 0 ? Math.round((h.salesCents / maxHourSales) * 100) : 0
  }));

  const distinctDaysCount = Math.max(distinctDatesSet.size, filtered.length > 0 ? 1 : 0);
  const fiscalHealth = computeFiscalHealthSummary({
    couponsCount,
    couponsCents,
    salesBaseCents: fiscalSalesBaseCents,
    digitalMandatoryCents,
    hasTxtReport: hasAnyTxtFiscal
  });

  const cashWaterfall = computeCashWaterfallSummary({
    receiptsTotalCents: totalSystemCents,
    discountsCents: totalEffectiveDiscountsCents,
    discountsRepresentFeeRemovalsOnly: totalEffectiveDiscountsCents === 0 && totalPhantomDiscountsCents > 0,
    phantomDiscountCents: totalPhantomDiscountsCents,
    cancelledCents: totalCancelledCents,
    mdrFeeCents: totalMdrFeeCents,
    internalConsumptionCents: totalInternalConsumptionCents,
    internalConsumptionCostCents: totalInternalConsumptionCostCents,
    supplierOutflowsCents: totalOperationalOutflowsCents,
    serviceFeeCents: totalServiceFeeCents,
    deliveryFeeCents: totalDeliveryFeeCents
  });

  const acquirerRaw = buildAcquirerFeeComparison(allCardItems);
  const dailySavingsAvg = distinctDaysCount > 0 ? Math.round((acquirerRaw.headlineSavingsCents || 0) / distinctDaysCount) : 0;
  const acquirerSavings = {
    ...acquirerRaw,
    periodSavingsCents: acquirerRaw.headlineSavingsCents || 0,
    projectedMonthlySavingsCents: dailySavingsAvg * 30,
    projectedAnnualSavingsCents: dailySavingsAvg * 365
  };

  const subGroupsRanked = classifyAbcRanking(Array.from(subGroupMap.values()).sort((a, b) => b.totalCents - a.totalCents));
  const topProductsRanked = classifyAbcRanking(
    Array.from(productMap.values()).sort((a, b) => b.totalCents - a.totalCents).slice(0, 30)
  );
  const modTotalCents = Array.from(moduleMap.values()).reduce((s, m) => s + m.totalCents, 0);
  const channels = Array.from(moduleMap.values())
    .sort((a, b) => b.totalCents - a.totalCents)
    .map((m) => ({
      ...m,
      sharePct: modTotalCents > 0 ? Number(((m.totalCents / modTotalCents) * 100).toFixed(1)) : 0,
      avgTicketCents: m.ordersCount > 0 ? Math.round(m.totalCents / m.ordersCount) : 0
    }));

  const itemsTotalRevenueCents = subGroupsRanked.reduce((s, g) => s + g.totalCents, 0) || totalSystemCents;
  const complementsSharePct =
    itemsTotalRevenueCents > 0 ? Number(((totalComplementsCents / itemsTotalRevenueCents) * 100).toFixed(1)) : 0;

  const employees = Array.from(employeeMap.values())
    .map(finalizeEmployeeRiskMetrics)
    .sort((a, b) => {
      if (a.isUnknown !== b.isUnknown) return a.isUnknown ? 1 : -1;
      return b.riskScore - a.riskScore || b.salesBaseCents - a.salesBaseCents;
    });

  const terminals = Array.from(terminalMap.values()).sort((a, b) => {
    if (a.isUnknown !== b.isUnknown) return a.isUnknown ? 1 : -1;
    return b.salesCents - a.salesCents;
  });

  const maxWeekdaySales = Math.max(1, ...weekdayTotals.map((w) => w.salesCents));
  const maxMatrixCellSales = Math.max(1, ...Object.values(weekdayHourCells).map((c) => c.salesCents));
  const bestWeekday = [...weekdayTotals].filter((w) => w.salesCents > 0).sort((a, b) => b.salesCents - a.salesCents)[0] || null;

  const avgTicketPerGuestCents =
    totalGuestCount > 0 ? Math.round(totalSystemCents / totalGuestCount) : 0;

  const outflowsByCategory = Array.from(outflowCategoryMap.values())
    .sort((a, b) => b.totalCents - a.totalCents)
    .map((c) => ({
      ...c,
      sharePct: totalOperationalOutflowsCents > 0 ? Number(((c.totalCents / totalOperationalOutflowsCents) * 100).toFixed(1)) : 0
    }));

  const topOutflows = Array.from(outflowItemMap.values())
    .sort((a, b) => b.totalCents - a.totalCents)
    .slice(0, 20);

  const recurringDebtors = Array.from(debtorMap.values())
    .map((d) => ({
      ...d,
      avgCents: d.occurrencesCount > 0 ? Math.round(d.totalCents / d.occurrencesCount) : 0,
      dates: [...d.dates].sort()
    }))
    .sort((a, b) => b.totalCents - a.totalCents || b.occurrencesCount - a.occurrencesCount);

  const comboIntelligence = finalizeComboAccumulator(periodComboAcc);
  const realChannelsTotalCents = Array.from(realChannelMap.values()).reduce((s, c) => s + c.totalCents, 0);
  const realChannels = Array.from(realChannelMap.values())
    .sort((a, b) => b.totalCents - a.totalCents)
    .map((c) => ({
      ...c,
      sharePct: realChannelsTotalCents > 0 ? Number(((c.totalCents / realChannelsTotalCents) * 100).toFixed(1)) : 0,
      avgTicketCents: c.ordersCount > 0 ? Math.round(c.totalCents / c.ordersCount) : 0
    }));
  const operationalRealChannelsCents = realChannels
    .filter((c) => c.channel !== 'PAGTO_NP')
    .reduce((s, c) => s + c.totalCents, 0);
  const selfServiceCents = realChannels.filter((c) => c.isSelfService).reduce((s, c) => s + c.totalCents, 0);
  const digitalChannelsCents = realChannels.filter((c) => c.isDigital).reduce((s, c) => s + c.totalCents, 0);
  const selfServiceSharePct =
    operationalRealChannelsCents > 0 ? Number(((selfServiceCents / operationalRealChannelsCents) * 100).toFixed(1)) : 0;
  const digitalChannelSharePct =
    operationalRealChannelsCents > 0 ? Number(((digitalChannelsCents / operationalRealChannelsCents) * 100).toFixed(1)) : 0;

  const staffAccountLedger = buildStaffAccountLedger({
    pendingDebtors: periodPendingList,
    receivedPendingPayments: periodReceivedPendingList,
    internalConsumptionCents: totalInternalConsumptionCents,
    internalConsumptionCostCents: totalInternalConsumptionCostCents,
    valesItems: periodValesList,
    employees
  });

  return {
    periodKey,
    minDate,
    maxDate,
    anchorDate,
    availableShifts: Array.from(distinctShiftsSet),
    totals: {
      sessionsCount: filtered.length,
      distinctDaysCount,
      balancedCount,
      totalSystemCents,
      totalRealCents,
      totalDiffCents,
      totalMdrFeeCents,
      totalNetDigitalCents,
      totalCancelledCents,
      totalCancelledCount,
      totalDiscountsCents,
      totalInternalConsumptionCents,
      totalInternalConsumptionCostCents,
      totalDeliveryFeeCents,
      totalServiceFeeCents,
      totalEstimatedLostServiceFeeCents: employees.reduce((s, e) => s + e.estimatedLostFeeCents, 0),
      totalBonusCents: employees.reduce((s, e) => s + e.bonusCents, 0),
      totalItemServiceFeeCents: employees.reduce((s, e) => s + e.serviceFeeCents, 0),
      totalComplementsCents,
      totalGuestCount,
      avgTicketPerGuestCents,
      totalSangriaCents,
      totalCashCountedCents,
      totalOperationalOutflowsCents
    },
    fiscalHealth,
    cashWaterfall,
    acquirerSavings,
    staffAccountLedger,
    menuEngineering: {
      itemsTotalRevenueCents,
      complementsCents: totalComplementsCents,
      complementsSharePct,
      complementsByModule: Array.from(upsellByModuleMap.values()).sort((a, b) => b.totalCents - a.totalCents),
      complementsByWaiter: Array.from(upsellByWaiterMap.values()).sort((a, b) => b.totalCents - a.totalCents),
      subGroups: subGroupsRanked,
      topProducts: topProductsRanked,
      channels,
      realChannels,
      selfServiceSharePct,
      digitalChannelSharePct,
      hasGenericGroupWarning: comboIntelligence.hasGenericGroupWarning,
      comboIntelligence
    },
    fraudRadar: {
      employees,
      terminals,
      criticalCount: employees.filter((e) => !e.isUnknown && e.riskLevel === 'critico').length,
      attentionCount: employees.filter((e) => !e.isUnknown && e.riskLevel === 'atencao').length,
      totalEstimatedLostFeeCents: employees.reduce((s, e) => s + e.estimatedLostFeeCents, 0),
      reopenedTablesCount: totalReopenedTablesCount,
      zeroPdvReceiptsCount: totalZeroReceiptsCount
    },
    heatmap: {
      hours: hoursWithIntensity,
      peakHour: peakHour && peakHour.salesCents > 0 ? peakHour : null,
      weekdays: weekdayTotals.map((w) => ({
        ...w,
        intensityPct: Math.round((w.salesCents / maxWeekdaySales) * 100)
      })),
      bestWeekday,
      cells: weekdayHourCells,
      maxCellSalesCents: maxMatrixCellSales
    },
    outflows: {
      totalOperationalOutflowsCents,
      byCategory: outflowsByCategory,
      topOutflows
    },
    recurringDebtors
  };
}
