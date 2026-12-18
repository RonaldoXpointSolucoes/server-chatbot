import {
  buildPdvOrdersCatalog,
  classifyDayPeriodBySeconds,
  enrichCancellationRecord,
  formatSoldProductName,
  normalizeOrderNumber,
  parseTimeStrToSeconds
} from './cashOperationItemsHelper.mjs';

export const CORE_SECTORS_META = [
  {
    key: 'MESA',
    label: 'Atendimento Mesa',
    shortLabel: 'Mesa (Salão)',
    subtitle: 'Consumo local no salão & comandas'
  },
  {
    key: 'DELIVERY',
    label: 'Atendimento Delivery',
    shortLabel: 'Delivery (Casa)',
    subtitle: 'Entregas em domicílio & canais digitais'
  },
  {
    key: 'BALCAO',
    label: 'Atendimento Balcão',
    shortLabel: 'Balcão (Retirada)',
    subtitle: 'Clientes que retiram no balcão / venda direta'
  }
];

export const DAY_PERIODS_META = [
  {
    key: 'ALL',
    label: 'Dia Completo',
    shortLabel: 'Todos os Horários',
    rangeLabel: '00:00 – 23:59'
  },
  {
    key: 'CAFE',
    label: 'Café da Manhã',
    shortLabel: 'Café da Manhã',
    rangeLabel: '07:00 – 11:00'
  },
  {
    key: 'ALMOCO',
    label: 'Almoço',
    shortLabel: 'Almoço',
    rangeLabel: '11:00 – 17:00'
  },
  {
    key: 'JANTAR',
    label: 'Jantar',
    shortLabel: 'Jantar',
    rangeLabel: '17:00 – 23:59'
  },
  {
    key: 'OUTROS',
    label: 'Madrugada',
    shortLabel: 'Madrugada (00h–07h)',
    rangeLabel: '00:00 – 07:00'
  }
];

function toAsciiUpper(val) {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

/**
 * Classifica qualquer pedido/item exatamente em um dos 3 grandes setores da operação:
 * `MESA` (Salão), `DELIVERY` (Casa) ou `BALCAO` (Retirada), preservando sub-canais (ex.: Totem, GastroFood, ChatBot-CRM).
 */
export function resolveCanonicalSectorInfo({
  modulo = '',
  origem = '',
  operador = '',
  terminalName = '',
  description = '',
  isPendingSettlement = false
} = {}) {
  const modU = toAsciiUpper(modulo);
  const origU = toAsciiUpper(origem);
  const opU = toAsciiUpper(operador);
  const termU = toAsciiUpper(terminalName);
  const descU = toAsciiUpper(description);

  const isSelfService =
    modU.includes('TOTEM') ||
    origU.includes('TOTEM') ||
    opU.includes('TOTEM') ||
    opU.includes('AUTOATEND') ||
    termU.includes('TOTEM') ||
    termU.includes('DESKTOP-S7VUVBE');

  let sectorKey = '';
  if (modU.includes('DELIV') || modU.includes('ENTREGA') || modU.includes('IFOOD')) {
    sectorKey = 'DELIVERY';
  } else if (modU.includes('MESA') || modU.includes('COMANDA') || modU.includes('SALAO')) {
    sectorKey = 'MESA';
  } else if (modU.includes('BALC') || modU.includes('RETIRA') || modU.includes('V.DIRETA')) {
    sectorKey = 'BALCAO';
  }

  if (!sectorKey) {
    const combined = `${origU} ${descU}`;
    if (/\b(DELIV|ENTREGA|GASTROFOOD|IFOOD|CHATBOT|MOTOBOY)\b/.test(combined)) {
      sectorKey = 'DELIVERY';
    } else if (/\b(MESA|COMANDA)\b/.test(combined)) {
      sectorKey = 'MESA';
    } else {
      sectorKey = 'BALCAO';
    }
  }

  let subChannelLabel = '';
  if (sectorKey === 'DELIVERY') {
    const cleanOrig = String(origem || '').trim();
    if (cleanOrig && toAsciiUpper(cleanOrig) !== 'DELIVERY') {
      subChannelLabel = cleanOrig;
    } else {
      subChannelLabel = 'Delivery Direto';
    }
  } else if (sectorKey === 'MESA') {
    subChannelLabel = isSelfService ? 'Autoatendimento Salão (Totem)' : 'Garçom / Salão';
  } else {
    if (isPendingSettlement || descU.includes('PAGTO NP')) {
      subChannelLabel = 'Quitação Nota Pendente';
    } else {
      subChannelLabel = isSelfService ? 'Autoatendimento Balcão (Totem)' : 'Balcão / Retirada';
    }
  }

  return {
    sectorKey,
    isSelfService,
    subChannelLabel
  };
}

function buildQuickRefPriceMap(rawSoldRows = []) {
  const byKey = new Map();
  for (const r of rawSoldRows) {
    if (!r || r.isAggregateRow) continue;
    const unit = Math.max(0, Math.round(Number(r.unitCents || 0)));
    const total = Math.max(0, Math.round(Number(r.totalCents || 0)));
    const qty = Math.max(1, Number(r.qty || 1));
    const eff = unit > 0 ? unit : total > 0 ? Math.round(total / qty) : 0;
    if (eff <= 0) continue;
    const code = String(r.code || '').trim();
    const disp = toAsciiUpper(formatSoldProductName(r.product).displayName || r.product || '');
    if (code && code !== '000000') {
      const list = byKey.get(`C:${code}`) || [];
      list.push(eff);
      byKey.set(`C:${code}`, list);
    }
    if (disp) {
      const list = byKey.get(`N:${disp}`) || [];
      list.push(eff);
      byKey.set(`N:${disp}`, list);
    }
  }
  const out = new Map();
  for (const [k, arr] of byKey.entries()) {
    const sorted = [...arr].sort((a, b) => a - b);
    out.set(k, {
      referenceUnitCents: sorted[Math.floor(sorted.length / 2)] || sorted[0] || 0,
      paidCount: sorted.length
    });
  }
  return out;
}

/**
 * Motor analítico interativo dos 3 Grandes Setores (`Mesa`, `Delivery`, `Balcão`)
 * cruzados com os Períodos Operacionais (`Café 07–11h`, `Almoço 11–17h`, `Jantar 17–23h`).
 */
export function buildSectorAndPeriodAnalytics({
  result,
  parsedFiles = [],
  activeSector = 'ALL',
  activePeriod = 'ALL'
} = {}) {
  const catalog = buildPdvOrdersCatalog(result || {});
  const rawOrders = Array.isArray(catalog?.orders) ? catalog.orders : [];

  const sectorByOrderNumber = new Map();
  const enrichedOrders = rawOrders.map((ord) => {
    const sys = ord.anchorSystemItem || {};
    const sectorInfo = resolveCanonicalSectorInfo({
      modulo: sys?.metadata?.modulo || sys?.metadata?.module || ord.orderDetail?.module || ord.moduleKey || '',
      origem: ord.origin || sys?.metadata?.origem || '',
      operador: (ord.operators || [])[0] || sys.operatorName || '',
      terminalName: ord.terminalName || sys.terminalName || '',
      description: ord.orderTitle || sys.description || '',
      isPendingSettlement: Boolean(sys?.metadata?.isPendingSettlement)
    });
    const period = classifyDayPeriodBySeconds(ord.secondsOfDay, ord.timeStr);
    const normNum = normalizeOrderNumber(ord.orderNumber);
    if (normNum && !sectorByOrderNumber.has(normNum)) {
      sectorByOrderNumber.set(normNum, sectorInfo.sectorKey);
    }
    return {
      ...ord,
      sectorKey: sectorInfo.sectorKey,
      isSelfService: sectorInfo.isSelfService,
      subChannelLabel: sectorInfo.subChannelLabel,
      periodKey: period.periodKey,
      periodLabel: period.periodLabel
    };
  });

  // Fonte de itens vendidos com horário próprio de lançamento
  const soldFile = (Array.isArray(parsedFiles) ? parsedFiles : []).find(
    (f) => f && f.status === 'ok' && f.fileType === 'pdv_itens_vendidos' && Array.isArray(f.rows)
  );
  const rawSoldRows = soldFile
    ? soldFile.rows.filter((r) => r && !r.isAggregateRow)
    : enrichedOrders.flatMap((ord) =>
        [...(ord.orderDetail?.items || []), ...(ord.orderDetail?.priorZeroClosureItems || [])].map((it) => ({
          ...it,
          orderNumber: ord.orderNumber,
          module: ord.sectorKey,
          origin: ord.origin
        }))
      );

  const refPrices = buildQuickRefPriceMap(rawSoldRows);

  const enrichedSoldItems = rawSoldRows.map((it) => {
    const parsedName = formatSoldProductName(it.product);
    const sectorInfo = resolveCanonicalSectorInfo({
      modulo: it.module || '',
      origem: it.origin || '',
      operador: it.operator || '',
      terminalName: it.machineName || ''
    });
    const sec = Number(it.secondsOfDay || 0) || parseTimeStrToSeconds(it.timeStr);
    const period = classifyDayPeriodBySeconds(sec, it.timeStr);
    const totalCents = Math.round(Number(it.totalCents || 0));
    const unitCents = Math.round(Number(it.unitCents || 0));
    const isZero = totalCents === 0 && unitCents === 0;
    const code = String(it.code || '').trim();
    const dispKey = toAsciiUpper(parsedName.displayName || it.product || '');
    const ref =
      (code && code !== '000000' ? refPrices.get(`C:${code}`) : null) ||
      (dispKey ? refPrices.get(`N:${dispKey}`) : null) ||
      null;
    const isSuspiciousZero = isZero && Boolean(ref && ref.referenceUnitCents > 0);

    return {
      code,
      product: String(it.product || ''),
      displayName: parsedName.displayName || String(it.product || ''),
      comboParts: parsedName.comboParts,
      qty: Math.max(1, Number(it.qty || 1)),
      unitCents,
      totalCents,
      group: String(it.group || '').trim(),
      subGroup: String(it.subGroup || it.group || '').trim(),
      orderNumber: String(it.orderNumber || '').trim(),
      timeStr: String(it.timeStr || '').trim(),
      secondsOfDay: sec,
      waiter: String(it.waiter || '').trim(),
      operator: String(it.operator || '').trim(),
      machineName: String(it.machineName || '').trim(),
      sectorKey: sectorInfo.sectorKey,
      subChannelLabel: sectorInfo.subChannelLabel,
      periodKey: period.periodKey,
      periodLabel: period.periodLabel,
      isZeroPriced: isZero,
      isSuspiciousZero,
      referenceUnitCents: ref?.referenceUnitCents || Number(it.referenceUnitCents || 0),
      referencePaidCount: ref?.paidCount || Number(it.referencePaidCount || 0)
    };
  });

  // Cancelamentos enriquecidos com setor + período
  const rawCancellations = Array.isArray(result?.auditInsights?.cancelledDetails)
    ? result.auditInsights.cancelledDetails
    : [];
  const enrichedCancellations = rawCancellations.map((raw) => {
    const c = enrichCancellationRecord(raw);
    let sectorKey = '';
    if (c.module) {
      sectorKey = resolveCanonicalSectorInfo({ modulo: c.module, origem: c.origin }).sectorKey;
    } else {
      const normNum = normalizeOrderNumber(c.table);
      if (normNum && sectorByOrderNumber.has(normNum)) {
        sectorKey = sectorByOrderNumber.get(normNum);
      } else if (/^0\d+/.test(String(c.table || ''))) {
        sectorKey = 'MESA';
      } else {
        sectorKey = 'MESA';
      }
    }
    return {
      ...c,
      sectorKey
    };
  });

  const normalizePeriodKey = (k) => (k === 'MADRUGADA' ? 'OUTROS' : k);
  const matchesPeriod = (pKey, filterKey) => {
    const normFilter = normalizePeriodKey(filterKey);
    return normFilter === 'ALL' || pKey === normFilter;
  };
  const matchesSector = (sKey, filterKey) => filterKey === 'ALL' || sKey === filterKey;

  // 1. Cards dos 3 Setores (respeitando activePeriod)
  const ordersInPeriod = enrichedOrders.filter((o) => matchesPeriod(o.periodKey, activePeriod));
  const periodGrandTotalCents = ordersInPeriod.reduce((s, o) => s + Number(o.totalCents || 0), 0);

  const sectors = CORE_SECTORS_META.map((meta) => {
    const secOrders = ordersInPeriod.filter((o) => o.sectorKey === meta.key);
    const secItems = enrichedSoldItems.filter(
      (i) => i.sectorKey === meta.key && matchesPeriod(i.periodKey, activePeriod)
    );
    const secCancs = enrichedCancellations.filter(
      (c) => c.sectorKey === meta.key && matchesPeriod(c.periodKey, activePeriod)
    );

    const totalCents = secOrders.reduce((s, o) => s + Number(o.totalCents || 0), 0);
    const ordersCount = secOrders.length;
    const paymentsCount = secOrders.reduce((s, o) => s + (o.payments?.length || 1), 0);
    const avgTicketCents = ordersCount > 0 ? Math.round(totalCents / ordersCount) : 0;
    const sharePct =
      periodGrandTotalCents > 0 ? Number(((totalCents / periodGrandTotalCents) * 100).toFixed(1)) : 0;

    const subMap = new Map();
    const payMix = { pix: 0, cartao: 0, dinheiro: 0, pendente: 0, outros: 0 };
    let missingCount = 0;
    let suggestionsCount = 0;
    let feesCents = 0;
    let discountsCents = 0;

    for (const o of secOrders) {
      const subCur = subMap.get(o.subChannelLabel) || { label: o.subChannelLabel, count: 0, totalCents: 0 };
      subCur.count += 1;
      subCur.totalCents += Number(o.totalCents || 0);
      subMap.set(o.subChannelLabel, subCur);

      feesCents += Number(o.serviceFeeCents || 0);
      discountsCents += Number(o.discountCents || 0);
      if (o.reconcilStatus === 'em_falta') missingCount += 1;
      if (o.reconcilStatus === 'sugestao') suggestionsCount += 1;

      for (const p of o.payments || []) {
        const cat = p.category || 'outros';
        if (payMix[cat] !== undefined) payMix[cat] += Number(p.amountCents || 0);
        else payMix.outros += Number(p.amountCents || 0);
      }
    }

    const zeroItems = secItems.filter((i) => i.isZeroPriced);
    return {
      ...meta,
      ordersCount,
      paymentsCount,
      totalCents,
      avgTicketCents,
      sharePct,
      itemsQty: secItems.filter((i) => !i.isZeroPriced).reduce((s, i) => s + i.qty, 0),
      feesCents,
      discountsCents,
      missingCount,
      suggestionsCount,
      cancelledCount: secCancs.length,
      cancelledCents: secCancs.reduce((s, c) => s + c.totalCents, 0),
      zeroItemsCount: zeroItems.length,
      suspiciousZeroCount: zeroItems.filter((i) => i.isSuspiciousZero).length,
      subChannels: Array.from(subMap.values()).sort((a, b) => b.totalCents - a.totalCents),
      paymentMix: payMix
    };
  });

  // 2. Cards dos Períodos (respeitando activeSector)
  const ordersInSector = enrichedOrders.filter((o) => matchesSector(o.sectorKey, activeSector));
  const sectorGrandTotalCents = ordersInSector.reduce((s, o) => s + Number(o.totalCents || 0), 0);

  const periods = DAY_PERIODS_META.filter((p) => p.key !== 'ALL').map((meta) => {
    const pOrders = ordersInSector.filter((o) => o.periodKey === meta.key);
    const pItems = enrichedSoldItems.filter(
      (i) => i.periodKey === meta.key && matchesSector(i.sectorKey, activeSector)
    );
    const pCancs = enrichedCancellations.filter(
      (c) => c.periodKey === meta.key && matchesSector(c.sectorKey, activeSector)
    );

    const totalCents = pOrders.reduce((s, o) => s + Number(o.totalCents || 0), 0);
    const ordersCount = pOrders.length;
    const avgTicketCents = ordersCount > 0 ? Math.round(totalCents / ordersCount) : 0;
    const sharePct =
      sectorGrandTotalCents > 0 ? Number(((totalCents / sectorGrandTotalCents) * 100).toFixed(1)) : 0;

    const prodMap = new Map();
    const grpMap = new Map();
    for (const it of pItems) {
      if (it.isZeroPriced) continue;
      const pCur = prodMap.get(it.displayName) || {
        name: it.displayName,
        subGroup: it.subGroup,
        qty: 0,
        totalCents: 0
      };
      pCur.qty += it.qty;
      pCur.totalCents += it.totalCents;
      prodMap.set(it.displayName, pCur);

      const gName = it.subGroup || it.group || 'OUTROS';
      const gCur = grpMap.get(gName) || { name: gName, qty: 0, totalCents: 0 };
      gCur.qty += it.qty;
      gCur.totalCents += it.totalCents;
      grpMap.set(gName, gCur);
    }

    const sectorBreakdown = CORE_SECTORS_META.map((sec) => {
      const subOrds = pOrders.filter((o) => o.sectorKey === sec.key);
      return {
        key: sec.key,
        shortLabel: sec.shortLabel,
        ordersCount: subOrds.length,
        totalCents: subOrds.reduce((s, o) => s + Number(o.totalCents || 0), 0)
      };
    });

    return {
      ...meta,
      ordersCount,
      totalCents,
      avgTicketCents,
      sharePct,
      itemsQty: pItems.filter((i) => !i.isZeroPriced).reduce((s, i) => s + i.qty, 0),
      cancelledCount: pCancs.length,
      cancelledCents: pCancs.reduce((s, c) => s + c.totalCents, 0),
      zeroItemsCount: pItems.filter((i) => i.isZeroPriced).length,
      topProducts: Array.from(prodMap.values())
        .sort((a, b) => b.totalCents - a.totalCents || b.qty - a.qty)
        .slice(0, 5),
      topGroups: Array.from(grpMap.values())
        .sort((a, b) => b.totalCents - a.totalCents)
        .slice(0, 5),
      sectorBreakdown
    };
  });

  // 3. Slice Ativo (activeSector x activePeriod)
  const sliceOrders = enrichedOrders.filter(
    (o) => matchesSector(o.sectorKey, activeSector) && matchesPeriod(o.periodKey, activePeriod)
  );
  const sliceItems = enrichedSoldItems.filter(
    (i) => matchesSector(i.sectorKey, activeSector) && matchesPeriod(i.periodKey, activePeriod)
  );
  const sliceCancellations = enrichedCancellations.filter(
    (c) => matchesSector(c.sectorKey, activeSector) && matchesPeriod(c.periodKey, activePeriod)
  );

  const sliceTotalCents = sliceOrders.reduce((s, o) => s + Number(o.totalCents || 0), 0);
  const prodMap = new Map();
  const grpMap = new Map();
  const staffMap = new Map();

  for (const it of sliceItems) {
    if (!it.isZeroPriced) {
      const pCur = prodMap.get(it.displayName) || {
        name: it.displayName,
        code: it.code,
        subGroup: it.subGroup,
        qty: 0,
        totalCents: 0
      };
      pCur.qty += it.qty;
      pCur.totalCents += it.totalCents;
      prodMap.set(it.displayName, pCur);

      const gName = it.subGroup || it.group || 'OUTROS';
      const gCur = grpMap.get(gName) || { name: gName, qty: 0, totalCents: 0 };
      gCur.qty += it.qty;
      gCur.totalCents += it.totalCents;
      grpMap.set(gName, gCur);
    }
    const person = it.waiter || it.operator || '';
    if (person && person !== '-') {
      const sCur = staffMap.get(person) || { name: person, itemsQty: 0, totalCents: 0 };
      sCur.itemsQty += it.qty;
      sCur.totalCents += it.totalCents;
      staffMap.set(person, sCur);
    }
  }

  const subChannelsMap = new Map();
  const payMix = { pix: 0, cartao: 0, dinheiro: 0, pendente: 0, outros: 0 };
  for (const o of sliceOrders) {
    const sub = subChannelsMap.get(o.subChannelLabel) || {
      label: o.subChannelLabel,
      sectorKey: o.sectorKey,
      count: 0,
      totalCents: 0
    };
    sub.count += 1;
    sub.totalCents += Number(o.totalCents || 0);
    subChannelsMap.set(o.subChannelLabel, sub);

    for (const p of o.payments || []) {
      const cat = p.category || 'outros';
      if (payMix[cat] !== undefined) payMix[cat] += Number(p.amountCents || 0);
      else payMix.outros += Number(p.amountCents || 0);
    }
  }

  const hasOutOfHoursActivity =
    periods.find((p) => p.key === 'OUTROS')?.ordersCount > 0 ||
    periods.find((p) => p.key === 'OUTROS')?.cancelledCount > 0;

  return {
    allOrdersCount: enrichedOrders.length,
    allTotalCents: enrichedOrders.reduce((s, o) => s + Number(o.totalCents || 0), 0),
    sectors,
    periods,
    hasOutOfHoursActivity,
    activeSlice: {
      activeSector,
      activePeriod,
      orders: sliceOrders,
      ordersCount: sliceOrders.length,
      totalCents: sliceTotalCents,
      avgTicketCents: sliceOrders.length > 0 ? Math.round(sliceTotalCents / sliceOrders.length) : 0,
      itemsQty: sliceItems.filter((i) => !i.isZeroPriced).reduce((s, i) => s + i.qty, 0),
      feesCents: sliceOrders.reduce((s, o) => s + Number(o.serviceFeeCents || 0), 0),
      topProducts: Array.from(prodMap.values())
        .sort((a, b) => b.totalCents - a.totalCents || b.qty - a.qty)
        .slice(0, 12),
      topGroups: Array.from(grpMap.values())
        .sort((a, b) => b.totalCents - a.totalCents)
        .slice(0, 8),
      zeroPricedItems: sliceItems.filter((i) => i.isZeroPriced),
      cancellations: sliceCancellations,
      subChannels: Array.from(subChannelsMap.values()).sort((a, b) => b.totalCents - a.totalCents),
      paymentMix: payMix,
      staffActive: Array.from(staffMap.values())
        .sort((a, b) => b.totalCents - a.totalCents)
        .slice(0, 8)
    }
  };
}
