import { parseMesasTransferidasEntry, parseMoneyToCents } from './cashFileParsers.mjs';

/**
 * Motor de correlação Pedido/Comanda -> Itens Consumidos e geração de
 * inteligência operacional e auditoria a partir dos 7 relatórios do DataDivas.
 */

export function normalizeOrderNumber(rawNum) {
  const s = String(rawNum || '').trim();
  if (!s) return '';
  if (/^\d+$/.test(s)) {
    return String(Number(s));
  }
  return s.toUpperCase();
}

function normalizeAsciiToken(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

export function normalizeOrderModule(rawMod, origin = '', machineName = '') {
  const u = normalizeAsciiToken(rawMod);
  const hint = normalizeAsciiToken(`${origin || ''} ${machineName || ''}`);

  if (u.includes('TOTEM') || u.includes('AUTOATEND') || u.includes('AUTO ATEND') || u.includes('QUIOSQUE')) {
    return 'TOTEM';
  }
  if (u.includes('MESA') || u.includes('COMANDA')) return 'MESA';
  if (u.includes('DELIV') || u.includes('ENTREGA') || u.includes('IFOOD')) return 'DELIVERY';
  if (u.includes('BALC') || u.includes('RETIRA') || u.includes('CAIXA') || u.includes('V.DIRETA')) {
    if (hint.includes('TOTEM') || hint.includes('AUTOATEND') || hint.includes('AUTO ATEND')) {
      return 'TOTEM';
    }
    return 'BALCAO';
  }
  if (hint.includes('TOTEM') || hint.includes('AUTOATEND') || hint.includes('AUTO ATEND') || hint.includes('QUIOSQUE')) return 'TOTEM';
  if (hint.includes('DELIV') || hint.includes('ENTREGA') || hint.includes('IFOOD')) return 'DELIVERY';
  if (hint.includes('MESA') || hint.includes('COMANDA')) return 'MESA';
  if (hint.includes('BALC') || hint.includes('RETIRA') || hint.includes('V.DIRETA')) return 'BALCAO';
  return u || 'OUTRO';
}

const KNOWN_PDV_MODULE_LABELS = {
  DELIVERY: 'Delivery',
  MESA: 'Mesa',
  BALCAO: 'Balcão',
  TOTEM: 'Totem'
};

/**
 * Resolve o módulo normalizado e o rótulo legível de um item/operação do PDV
 * (`Delivery`, `Mesa`, `Balcão`, `Totem` ou `OUTROS`).
 */
export function resolvePdvOrderModuleMeta(sysItem) {
  if (!sysItem) return { key: 'OUTROS', label: 'PDV' };
  const modRaw =
    sysItem?.metadata?.modulo ||
    sysItem?.metadata?.module ||
    sysItem?.metadata?.orderDetail?.module ||
    '';
  if (sysItem?.side && sysItem.side !== 'system' && normalizeAsciiToken(sysItem?.source || '') !== 'PDV') {
    return { key: 'OUTROS', label: 'PDV' };
  }
  const origRaw = sysItem?.metadata?.origem || sysItem?.metadata?.orderDetail?.origin || '';
  let mod = normalizeOrderModule(modRaw, origRaw, sysItem?.terminalName || '');

  if (!KNOWN_PDV_MODULE_LABELS[mod]) {
    const descUpper = normalizeAsciiToken(sysItem?.description || '');
    if (/\b(DELIVERY|ENTREGA|IFOOD|MOTOBOY)\b/.test(descUpper)) mod = 'DELIVERY';
    else if (/\b(MESA|COMANDA)\b/.test(descUpper)) mod = 'MESA';
    else if (/\b(BALCAO|RETIRA|V\.DIRETA)\b/.test(descUpper)) mod = 'BALCAO';
    else if (/\b(TOTEM|AUTOATEND|AUTO ATEND|QUIOSQUE)\b/.test(descUpper)) mod = 'TOTEM';
  }

  if (KNOWN_PDV_MODULE_LABELS[mod]) {
    return { key: mod, label: KNOWN_PDV_MODULE_LABELS[mod] };
  }
  return { key: 'OUTROS', label: 'PDV' };
}

/**
 * Verifica se um evento de auditoria (desconto, cancelamento, remoção de taxa, mesa reaberta)
 * pertence ao pedido/módulo inspecionado sem colidir Delivery #9 com Mesa #9.
 */
export function isAuditEventMatchingOrderScope(event, targetOrderRef, targetModuleKey = 'OUTROS') {
  const normTarget = normalizeOrderNumber(targetOrderRef);
  if (!normTarget) return false;
  const candidateOrders = [event?.orderNumber, event?.table]
    .map((val) => normalizeOrderNumber(val ?? ''))
    .filter(Boolean);
  if (candidateOrders.length === 0 || !candidateOrders.includes(normTarget)) return false;

  const targetMod = String(targetModuleKey || 'OUTROS').toUpperCase();
  if (!targetMod || targetMod === 'OUTROS' || targetMod === 'OUTRO') return true;

  const eventMod = normalizeOrderModule(event?.module || '');
  if (!eventMod || eventMod === 'OUTRO' || eventMod === 'OUTROS') return true;
  if (!KNOWN_PDV_MODULE_LABELS[eventMod]) return true;
  return eventMod === targetMod;
}

const DISCOUNT_SOURCE_PRIORITY = {
  'Planilha Descontos': 4,
  'Fita Fechamento': 3,
  'Planilha PDV (Desc. Casa)': 2,
  'Item Vendido': 1
};

const GENERIC_DISCOUNT_REASONS = new Set(['', 'DESCONTO', 'DESCONTO 10% / CAIXA', 'DESCONTO CASA']);

function isGenericDiscountEntry(reasonToken, detailsToken) {
  if (reasonToken === 'DESCONTO CASA') return true;
  return GENERIC_DISCOUNT_REASONS.has(reasonToken) && !detailsToken;
}

/**
 * Consolida descontos idênticos repetidos pelo DataDivas ERP em múltiplas linhas de itens
 * ou duplicados entre fontes (`pdv_descontos`, `pdv_itens_vendidos` e fita `.txt`),
 * mantendo módulos distintos (ex.: Mesa #9 × Delivery #9) e descontos distintos separados.
 */
export function deduplicateDiscountEvents(rawRows = []) {
  const result = [];

  for (const raw of rawRows || []) {
    if (!raw) continue;
    const normOrder = normalizeOrderNumber(raw.orderNumber);
    const modRaw = raw.module || '';
    const modNorm = normalizeOrderModule(modRaw);
    const modKnown = KNOWN_PDV_MODULE_LABELS[modNorm] ? modNorm : '';
    const amountCents = Number(raw.amountCents || 0);
    const reasonNorm = normalizeAsciiToken(raw.reason || '');
    const detailsNorm = normalizeAsciiToken(raw.details || '');
    const empNorm = normalizeAsciiToken(raw.employee || '');
    const isGenericIncoming = isGenericDiscountEntry(reasonNorm, detailsNorm);

    const existingIdx = result.findIndex((existing) => {
      const exOrder = normalizeOrderNumber(existing.orderNumber);
      if (normOrder || exOrder) {
        if (normOrder !== exOrder) return false;
      } else {
        if (normalizeAsciiToken(existing.timeStr) !== normalizeAsciiToken(raw.timeStr)) return false;
      }
      if (Number(existing.amountCents || 0) !== amountCents) return false;

      const exModNorm = normalizeOrderModule(existing.module || '');
      const exModKnown = KNOWN_PDV_MODULE_LABELS[exModNorm] ? exModNorm : '';
      if (modKnown && exModKnown && modKnown !== exModKnown) return false;

      const exReason = normalizeAsciiToken(existing.reason || '');
      const exDetails = normalizeAsciiToken(existing.details || '');
      const exEmp = normalizeAsciiToken(existing.employee || '');
      const isGenericExisting = isGenericDiscountEntry(exReason, exDetails);

      if (isGenericIncoming || isGenericExisting) {
        return true;
      }
      if (reasonNorm !== exReason) return false;
      if (detailsNorm && exDetails && detailsNorm !== exDetails) return false;
      if (empNorm && exEmp && empNorm !== exEmp) return false;
      return true;
    });

    if (existingIdx === -1) {
      result.push({ ...raw });
      continue;
    }

    const prev = result[existingIdx];
    const prevPrio = DISCOUNT_SOURCE_PRIORITY[prev.source] || 0;
    const nextPrio = DISCOUNT_SOURCE_PRIORITY[raw.source] || 0;
    const prevReason = normalizeAsciiToken(prev.reason || '');
    const prevGeneric = isGenericDiscountEntry(prevReason, normalizeAsciiToken(prev.details || ''));

    const preferredSource =
      (!isGenericIncoming && prevGeneric) || nextPrio > prevPrio ? raw.source : prev.source;

    result[existingIdx] = {
      ...prev,
      source: preferredSource,
      module: modKnown ? raw.module || prev.module : prev.module || raw.module,
      timeStr: prev.timeStr || raw.timeStr || '',
      reason:
        !isGenericIncoming && (prevGeneric || (!prev.reason && raw.reason))
          ? raw.reason
          : prev.reason || raw.reason || '',
      details:
        !isGenericIncoming && prevGeneric
          ? raw.details || prev.details || ''
          : isGenericIncoming && !prevGeneric
            ? prev.details || raw.details || ''
            : raw.details && (!prev.details || raw.details.length > prev.details.length)
              ? raw.details
              : prev.details || '',
      employee: prev.employee || raw.employee || ''
    };
  }

  return result;
}

export function buildOrderScopeKey(orderNumber, moduleName, origin = '', machineName = '') {
  const num = normalizeOrderNumber(orderNumber);
  const mod = normalizeOrderModule(moduleName, origin, machineName);
  return num ? `${mod}#${num}` : '';
}

/**
 * Converte linhas brutas de auditoria do TXT DataDivas
 * (ex: "Mesa 050 reaberta | Recebimento excluido 2.0 | Codigo: 277702")
 * em rótulos e orientação prática em português.
 */
export function formatReopenedTableAudit(entry) {
  const parsedTransfer = parseMesasTransferidasEntry(entry);
  const rawText = parsedTransfer.rawText;

  if (parsedTransfer.kind === 'transfer' && parsedTransfer.fromTable && parsedTransfer.toTable) {
    const valStr = parsedTransfer.amountCents > 0
      ? ` (R$ ${(parsedTransfer.amountCents / 100).toFixed(2).replace('.', ',')})`
      : '';
    return {
      rawText,
      kind: 'transfer',
      fromTable: parsedTransfer.fromTable,
      toTable: parsedTransfer.toTable,
      amountCents: parsedTransfer.amountCents,
      table: parsedTransfer.toTable,
      orderNumber: parsedTransfer.orderNumber || '',
      tableLabel: `Mesa ${parsedTransfer.fromTable} ➔ ${parsedTransfer.toTable}`,
      actionTitle: `Mesa ${parsedTransfer.fromTable} transferida para Mesa ${parsedTransfer.toTable}${valStr}`,
      eventTag: 'Mesa transferida',
      eventDetail: parsedTransfer.amountCents > 0
        ? `Transferência entre mesas registrada na fita de Caixa Cego no valor de R$ ${(parsedTransfer.amountCents / 100).toFixed(2).replace('.', ',')}.`
        : 'Transferência entre mesas registrada na fita de Caixa Cego.',
      auditHint: `Confira se os pedidos e pagamentos lançados na Mesa ${parsedTransfer.toTable} contemplam o consumo vindo da Mesa ${parsedTransfer.fromTable}.`
    };
  }

  const tableMatch = rawText.match(/Mesa\s+(\d+)/i);
  const codeMatch = rawText.match(/C[oó]digo:\s*([A-Z0-9-]+)/i);
  const exclMatch = rawText.match(/Recebimento\s+exclu[ií]do(?:\s+([\d.,]+))?/i);

  const tableNum = String(entry?.table || (tableMatch ? tableMatch[1] : '')).trim();
  const code = String(entry?.orderNumber || (codeMatch ? codeMatch[1] : '')).trim();
  const exclRaw = exclMatch && exclMatch[1] ? exclMatch[1].trim() : '';

  const isReopened = /reaberta/i.test(rawText);
  const isTransferred = /transferida/i.test(rawText);
  const hasExcludedReceipt = /recebimento\s+exclu[ií]do/i.test(rawText);

  const tableLabel = tableNum ? `Mesa ${tableNum}` : 'Mesa / Comanda';
  const actionTitle = isReopened
    ? `${tableLabel} reaberta após fechamento`
    : isTransferred
      ? `${tableLabel} transferida no PDV`
      : rawText || 'Alteração de mesa registrada no PDV';

  let eventTag = isReopened ? 'Reabertura no PDV' : 'Auditoria PDV';
  let eventDetail = '';
  if (hasExcludedReceipt) {
    eventTag = 'Recebimento excluído';
    if (exclRaw && exclRaw.includes(',')) {
      eventDetail = `Um lançamento anterior (${exclRaw.startsWith('R$') ? exclRaw : `R$ ${exclRaw}`}) foi removido no PDV ao reabrir a conta.`;
    } else if (exclRaw) {
      eventDetail = `Um recebimento anterior foi excluído no PDV ao reabrir a conta (ocorrência/reg. ${exclRaw}).`;
    } else {
      eventDetail = 'Um recebimento anterior foi excluído no PDV ao reabrir a conta.';
    }
  } else if (rawText) {
    const cleanParts = rawText
      .split('|')
      .map((p) => p.trim())
      .filter((p) => p && !/^C[oó]digo:/i.test(p) && !/^Mesa\s+\d+/i.test(p));
    eventDetail = cleanParts.join(' • ');
  }

  const auditHint =
    'Verifique se o cliente alterou a forma de pagamento ou dividiu a conta após a reabertura — esse evento costuma explicar divergências entre PDV e banco.';

  return {
    rawText,
    kind: parsedTransfer.kind || 'reopened',
    fromTable: parsedTransfer.fromTable || '',
    toTable: parsedTransfer.toTable || '',
    amountCents: parsedTransfer.amountCents || parseMoneyToCents(exclRaw || 0),
    table: tableNum,
    orderNumber: code,
    tableLabel,
    actionTitle,
    eventTag,
    eventDetail,
    auditHint
  };
}

/**
 * Converte descrições pipe do DataDivas ("COMBO|(1,000)PLUS CHURRASCO|(1,000)BATATA...") em título + subitens legíveis.
 */
export function formatSoldProductName(rawProduct) {
  const str = String(rawProduct || '').trim();
  if (!str.includes('|')) {
    return { displayName: str, comboParts: [] };
  }
  const tokens = str
    .split('|')
    .map((t) => t.trim())
    .filter(Boolean);
  const prefix = tokens[0] || 'COMBO';
  const parts = tokens.slice(1).map((part) => part.replace(/^\(\s*[\d.,]+\s*\)\s*/, '').trim()).filter(Boolean);
  if (parts.length === 0) return { displayName: str, comboParts: [] };
  return {
    displayName: `${prefix}: ${parts[0]}`,
    comboParts: parts
  };
}

export function parseTimeStrToSeconds(timeStr) {
  const m = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0);
}

/**
 * Classifica o horário nas faixas operacionais do restaurante:
 * - Café da Manhã: 07:00 – 10:59:59 (07:00 às 11:00)
 * - Almoço:        11:00 – 16:59:59 (11:00 às 17:00)
 * - Jantar:        17:00 – 23:59:59 (17:00 às 23:59 — toda venda até 23:59 é unificada ao Jantar)
 * - Madrugada:     00:00 – 06:59:59 (após 23:59 até 07:00)
 */
export function classifyDayPeriodBySeconds(secondsOfDay, timeStr = '') {
  const trimmedTime = String(timeStr || '').trim();
  const numSec = Number(secondsOfDay);
  const hasExplicitTime =
    Boolean(trimmedTime) || (Number.isFinite(numSec) && numSec > 0) || secondsOfDay === 0;
  if (!hasExplicitTime) {
    return { periodKey: 'OUTROS', periodLabel: 'Madrugada', rangeLabel: '00:00 às 07:00' };
  }
  const rawSec =
    Number.isFinite(numSec) && numSec > 0
      ? numSec
      : trimmedTime
        ? parseTimeStrToSeconds(trimmedTime)
        : 0;
  const sec = ((Math.floor(rawSec) % 86400) + 86400) % 86400;
  if (sec >= 7 * 3600 && sec < 11 * 3600) {
    return { periodKey: 'CAFE', periodLabel: 'Café da Manhã', rangeLabel: '07:00 às 11:00' };
  }
  if (sec >= 11 * 3600 && sec < 17 * 3600) {
    return { periodKey: 'ALMOCO', periodLabel: 'Almoço', rangeLabel: '11:00 às 17:00' };
  }
  if (sec >= 17 * 3600 && sec < 24 * 3600) {
    return { periodKey: 'JANTAR', periodLabel: 'Jantar', rangeLabel: '17:00 às 23:59' };
  }
  return { periodKey: 'OUTROS', periodLabel: 'Madrugada', rangeLabel: '00:00 às 07:00' };
}

/**
 * Enriquece um registro de cancelamento (novo ou salvo em snapshot) extraindo:
 * - Quem lançou (`launchedBy` / Garçom),
 * - Quem cancelou (`cancelledBy` + canal `App Garçom` vs `Caixa / Terminal PDV`),
 * - Motivo limpo mesmo quando gravado dentro de `"EXCLUIDO PELO APP GARÇOM. MOTIVO: ..."`,
 * - Preço unitário, decomposição de combo, horário, período do dia e categoria.
 */
export function enrichCancellationRecord(raw = {}) {
  const product = String(raw.product || raw.item || '').trim();
  const parsedProd = formatSoldProductName(product);
  const qty = Math.max(1, Number(raw.qty || 1));
  const totalCents = Math.max(0, Math.round(Number(raw.totalCents || 0)));
  const rawUnit = Math.max(0, Math.round(Number(raw.unitCents || 0)));
  const unitCents = rawUnit > 0 ? rawUnit : Math.round(totalCents / qty);

  const waiter = String(raw.waiter || '').trim();
  const operator = String(raw.operator || '').trim();
  const reason = String(raw.reason || '').trim();
  const reasonDetails = String(raw.reasonDetails || '').trim();
  const launchedBy = waiter && waiter !== '-' ? waiter : '';

  const appWaiterMatch = reasonDetails.match(
    /EXCLU[IÍ]DO\s+PELO\s+APP\s+GAR[CÇ]OM\.?\s*(?:MOTIVO\s*:\s*(.*))?$/i
  );

  let cancelChannel = 'pdv';
  let cancelChannelLabel = 'PDV';
  let cancelledBy = '';
  let effectiveReason = reason && reason !== '-' ? reason : '';
  let cleanDetails = reasonDetails;

  if (appWaiterMatch) {
    cancelChannel = 'app_garcom';
    cancelChannelLabel = 'App Garçom';
    cancelledBy = (operator && operator !== '-' ? operator : '') || launchedBy || 'App Garçom';
    const extracted = String(appWaiterMatch[1] || '').trim();
    if (!effectiveReason) {
      effectiveReason = extracted || 'Excluído pelo App Garçom';
    }
    cleanDetails = extracted ? `Excluído pelo App Garçom • Motivo: ${extracted}` : reasonDetails;
  } else if (operator && operator !== '-') {
    cancelChannel = 'terminal_caixa';
    cancelChannelLabel = 'Caixa / Terminal PDV';
    cancelledBy = operator;
    if (!effectiveReason) {
      effectiveReason = reasonDetails || 'Cancelado no Caixa';
    }
  } else {
    cancelledBy = launchedBy || 'Não informado';
    if (!effectiveReason) {
      effectiveReason = reasonDetails || 'Motivo não informado';
    }
  }

  const timeStr = String(raw.timeStr || '').trim();
  const secondsOfDay =
    Number(raw.secondsOfDay || 0) > 0 ? Number(raw.secondsOfDay) : parseTimeStrToSeconds(timeStr);
  const period = classifyDayPeriodBySeconds(secondsOfDay, timeStr);

  const rawGroup = String(raw.rawGroup || raw.group || '').trim();
  const subGroup = String(raw.subGroup || raw.group || '').trim();
  const categoryLabel =
    rawGroup && subGroup && normalizeAsciiToken(rawGroup) !== normalizeAsciiToken(subGroup) && normalizeAsciiToken(rawGroup) !== 'DIVERSOS'
      ? `${rawGroup} • ${subGroup}`
      : subGroup || rawGroup || '';

  return {
    code: String(raw.code || '').trim(),
    product,
    displayName: parsedProd.displayName || product,
    comboParts: parsedProd.comboParts,
    qty,
    unitCents,
    totalCents,
    table: String(raw.table ?? raw.orderNumber ?? '').trim(),
    module: String(raw.module || '').trim(),
    origin: String(raw.origin || '').trim(),
    dateStr: String(raw.dateStr || '').trim(),
    timeStr,
    secondsOfDay,
    periodKey: period.periodKey,
    periodLabel: period.periodLabel,
    waiter,
    operator,
    launchedBy,
    cancelledBy,
    cancelChannel,
    cancelChannelLabel,
    machineName: String(raw.machineName || '').trim(),
    turn: String(raw.turn || '').trim(),
    reason,
    reasonDetails,
    effectiveReason,
    cleanDetails,
    group: subGroup || rawGroup,
    rawGroup,
    subGroup,
    categoryLabel
  };
}

/**
 * Separa os cancelamentos de uma mesma mesa/pedido entre os que ocorreram
 * durante a ocupação/comanda inspecionada (`sameRound`) e os que ocorreram
 * em outra ocupação/horário da mesma mesa no mesmo dia (`otherRounds`).
 */
export function classifyOrderCancellationsByRound(cancellations = [], orderDetail = null, anchorItem = null) {
  const enriched = (Array.isArray(cancellations) ? cancellations : []).map((c) => enrichCancellationRecord(c));
  if (enriched.length === 0) return { sameRound: [], otherRounds: [] };

  const anchorSec =
    Number(anchorItem?.secondsOfDay || 0) > 0
      ? Number(anchorItem.secondsOfDay)
      : parseTimeStrToSeconds(anchorItem?.timeStr || '');

  const winStart =
    orderDetail && Number.isFinite(Number(orderDetail.windowStartSec))
      ? Number(orderDetail.windowStartSec)
      : anchorSec > 0
        ? Math.max(0, anchorSec - 3 * 3600)
        : 0;
  const winEnd =
    orderDetail && Number.isFinite(Number(orderDetail.windowEndSec)) && Number(orderDetail.windowEndSec) > 0
      ? Number(orderDetail.windowEndSec)
      : anchorSec > 0
        ? anchorSec + 15 * 60
        : 86400;

  const sameRound = [];
  const otherRounds = [];
  for (const canc of enriched) {
    if (!canc.secondsOfDay || (!anchorSec && !orderDetail)) {
      sameRound.push(canc);
      continue;
    }
    if (canc.secondsOfDay >= winStart && canc.secondsOfDay <= winEnd) {
      sameRound.push(canc);
    } else {
      otherRounds.push(canc);
    }
  }
  return { sameRound, otherRounds };
}

function buildProductReferencePriceMap(nonAggregateItems = []) {
  const byKey = new Map();
  for (const it of nonAggregateItems) {
    const unitCents = Math.max(0, Math.round(Number(it?.unitCents || 0)));
    const totalCents = Math.max(0, Math.round(Number(it?.totalCents || 0)));
    const qty = Math.max(1, Number(it?.qty || 1));
    const effectiveUnit = unitCents > 0 ? unitCents : totalCents > 0 ? Math.round(totalCents / qty) : 0;
    if (effectiveUnit <= 0) continue;

    const code = String(it?.code || '').trim();
    const prodKey = normalizeAsciiToken(formatSoldProductName(it?.product).displayName || it?.product || '');
    const keys = [];
    if (code && code !== '000000') keys.push(`CODE:${code}`);
    if (prodKey) keys.push(`NAME:${prodKey}`);

    for (const k of keys) {
      const cur = byKey.get(k) || {
        unitPrices: [],
        paidCount: 0,
        sampleOrders: []
      };
      cur.unitPrices.push(effectiveUnit);
      cur.paidCount += 1;
      const ordLabel = it?.orderNumber ? `${normalizeOrderModule(it?.module || '') === 'DELIVERY' ? 'Deliv.' : 'Mesa'} ${it.orderNumber}` : '';
      if (ordLabel && !cur.sampleOrders.includes(ordLabel) && cur.sampleOrders.length < 3) {
        cur.sampleOrders.push(ordLabel);
      }
      byKey.set(k, cur);
    }
  }

  const resolved = new Map();
  for (const [k, entry] of byKey.entries()) {
    const sorted = [...entry.unitPrices].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || sorted[0] || 0;
    resolved.set(k, {
      referenceUnitCents: median,
      paidCount: entry.paidCount,
      sampleOrders: entry.sampleOrders
    });
  }
  return resolved;
}

function classifySoldItemZeroPrice(it, refPriceMap) {
  const totalCents = Math.round(Number(it?.totalCents || 0));
  const unitCents = Math.round(Number(it?.unitCents || 0));
  if (totalCents > 0 || unitCents > 0) {
    return { isZeroPriced: false };
  }

  const code = String(it?.code || '').trim();
  const parsedName = formatSoldProductName(it?.product);
  const prodToken = normalizeAsciiToken(parsedName.displayName || it?.product || '');
  const ref =
    (code && code !== '000000' ? refPriceMap.get(`CODE:${code}`) : null) ||
    (prodToken ? refPriceMap.get(`NAME:${prodToken}`) : null) ||
    null;

  if (ref && ref.referenceUnitCents > 0) {
    const refBrl = `R$ ${(ref.referenceUnitCents / 100).toFixed(2).replace('.', ',')}`;
    const samples = ref.sampleOrders.length > 0 ? ` (${ref.sampleOrders.join(', ')})` : '';
    return {
      isZeroPriced: true,
      zeroPriceKind: 'normally_paid_zeroed',
      referenceUnitCents: ref.referenceUnitCents,
      referencePaidCount: ref.paidCount,
      referenceSampleOrders: ref.sampleOrders,
      zeroPriceContextNote: `Este item costuma ser cobrado a ${refBrl} — vendido com valor em ${ref.paidCount} outro(s) pedido(s) do turno${samples}. A planilha do PDV não exporta observação livre para este código.`
    };
  }

  if (/^(AVISO|OBS\b|OBSERVACAO|RECADO|BRINDE|CORTESIA|CAIPIRINHA\s*FEIJOA|GELATINA)/.test(prodToken)) {
    const isNote = /^(AVISO|OBS\b|OBSERVACAO|RECADO)/.test(prodToken);
    return {
      isZeroPriced: true,
      zeroPriceKind: 'courtesy_or_kitchen_note',
      referenceUnitCents: 0,
      referencePaidCount: 0,
      referenceSampleOrders: [],
      zeroPriceContextNote: isNote
        ? 'Registro informativo/recado de produção no PDV (sem valor comercial).'
        : 'Cortesia ou acompanhamento gratuito padrão do cardápio.'
    };
  }

  return {
    isZeroPriced: true,
    zeroPriceKind: 'unpriced_item',
    referenceUnitCents: 0,
    referencePaidCount: 0,
    referenceSampleOrders: [],
    zeroPriceContextNote:
      'Item lançado com R$ 0,00 e sem descrição complementar exportada nos relatórios do DataDivas — verifique se é guarnição inclusa ou item não cobrado.'
  };
}

function getUniqueSorted(values) {
  return Array.from(new Set(values.map((v) => String(v || '').trim()).filter(Boolean)));
}

/**
 * Resolve o nome curto/truncado do garçom no TXT Mov.Caixa (ex: "KARINA JES")
 * com o nome completo na planilha de Itens Vendidos (ex: "KARINA JESSICA").
 */
function matchTxtWaiterCommissionCents(waiterName, waiterSummary = []) {
  const norm = normalizeAsciiToken(waiterName);
  if (!norm || !Array.isArray(waiterSummary) || waiterSummary.length === 0) return null;
  for (const row of waiterSummary) {
    const wTok = normalizeAsciiToken(row?.waiter || '');
    if (!wTok) continue;
    if (norm === wTok || norm.startsWith(wTok) || wTok.startsWith(norm)) {
      return Math.max(0, Math.round(Number(row?.commissionCents || 0)));
    }
  }
  return null;
}

/**
 * Deduplica `Taxa Serviço` do DataDivas por rodada/comanda:
 * - Em DELIVERY, `Taxa Serviço` representa Taxa de Entrega (nunca 10% de garçom).
 * - Em MESA/SALÃO/BALCÃO, a mesma taxa total da mesa repete em todas as linhas e é rateada
 *   uma única vez por rodada/valor entre os garçons participantes.
 */
export function computeOrderServiceAndDeliveryFees(soldRows = [], txtSummary = null) {
  const rows = (Array.isArray(soldRows) ? soldRows : []).filter((it) => it && !it.isAggregateRow);
  const serviceFeeByWaiter = new Map();
  const deliveryGroups = new Map();
  const tableGroups = new Map();

  for (const it of rows) {
    const fee = Math.max(0, Math.round(Number(it.serviceFeeCents || 0)));
    if (fee <= 0) continue;
    const modKey = normalizeOrderModule(it.module, it.origin, it.machineName);
    const numKey = normalizeOrderNumber(it.orderNumber) || `row_${deliveryGroups.size + tableGroups.size}`;

    if (modKey === 'DELIVERY') {
      const origKey = normalizeAsciiToken(it.origin || 'DELIVERY');
      const dKey = `${origKey}#${numKey}`;
      if (!deliveryGroups.has(dKey)) deliveryGroups.set(dKey, []);
      deliveryGroups.get(dKey).push(it);
    } else {
      const tKey = `${modKey}#${numKey}`;
      if (!tableGroups.has(tKey)) tableGroups.set(tKey, []);
      tableGroups.get(tKey).push(it);
    }
  }

  let deliveryFeeTotalCents = 0;
  let deliveryOrdersWithFeeCount = 0;
  const deliveryFeeByOrigin = new Map();
  for (const groupItems of deliveryGroups.values()) {
    const seenFeeRounds = [];
    for (const it of groupItems) {
      const fee = Math.max(0, Math.round(Number(it.serviceFeeCents || 0)));
      const sec = Number(it.secondsOfDay || 0);
      const existing = seenFeeRounds.find(
        (r) => r.fee === fee && (sec === 0 || r.lastSec === 0 || Math.abs(sec - r.lastSec) <= 45 * 60)
      );
      if (!existing) {
        seenFeeRounds.push({ fee, lastSec: sec, origin: String(it.origin || 'Delivery').trim() || 'Delivery' });
      } else if (sec > 0) {
        existing.lastSec = sec;
      }
    }
    for (const r of seenFeeRounds) {
      deliveryFeeTotalCents += r.fee;
      deliveryOrdersWithFeeCount += 1;
      deliveryFeeByOrigin.set(r.origin, (deliveryFeeByOrigin.get(r.origin) || 0) + r.fee);
    }
  }

  let mesaServiceFeeTotalCents = 0;
  const ROUND_WINDOW_SEC = 45 * 60;
  for (const groupItems of tableGroups.values()) {
    const sorted = [...groupItems].sort((a, b) => Number(a.secondsOfDay || 0) - Number(b.secondsOfDay || 0));
    const rounds = [];
    for (const it of sorted) {
      const fee = Math.max(0, Math.round(Number(it.serviceFeeCents || 0)));
      const sec = Number(it.secondsOfDay || 0);
      const matchRound = rounds.find((r) => {
        const closeTime = sec === 0 || r.lastSec === 0 || Math.abs(sec - r.lastSec) <= ROUND_WINDOW_SEC;
        return r.fee === fee && closeTime;
      });
      if (matchRound) {
        matchRound.items.push(it);
        if (sec > 0) matchRound.lastSec = sec;
      } else {
        rounds.push({ fee, lastSec: sec, items: [it] });
      }
    }

    for (const r of rounds) {
      mesaServiceFeeTotalCents += r.fee;
      const waiterTotals = new Map();
      let roundItemsTotalCents = 0;
      for (const it of r.items) {
        const wKey = String(it.waiter || 'NÃO INFORMADO').trim() || 'NÃO INFORMADO';
        const val = Math.max(0, Math.round(Number(it.totalCents || 0)));
        roundItemsTotalCents += val;
        waiterTotals.set(wKey, (waiterTotals.get(wKey) || 0) + val);
      }

      const waiterEntries = Array.from(waiterTotals.entries());
      if (waiterEntries.length === 1) {
        const [onlyWaiter] = waiterEntries[0];
        serviceFeeByWaiter.set(onlyWaiter, (serviceFeeByWaiter.get(onlyWaiter) || 0) + r.fee);
      } else if (waiterEntries.length > 1) {
        let allocated = 0;
        const denom = roundItemsTotalCents > 0 ? roundItemsTotalCents : waiterEntries.length;
        waiterEntries.forEach(([wKey, wVal], idx) => {
          const share =
            idx === waiterEntries.length - 1
              ? Math.max(0, r.fee - allocated)
              : Math.round((r.fee * (roundItemsTotalCents > 0 ? wVal : 1)) / denom);
          allocated += share;
          serviceFeeByWaiter.set(wKey, (serviceFeeByWaiter.get(wKey) || 0) + share);
        });
      }
    }
  }

  const officialCommissionByWaiter = new Map();
  const txtWaiters = Array.isArray(txtSummary?.waiterSummary) ? txtSummary.waiterSummary : [];
  if (txtWaiters.length > 0) {
    for (const it of rows) {
      const wName = String(it.waiter || '').trim();
      if (!wName || officialCommissionByWaiter.has(wName)) continue;
      const comm = matchTxtWaiterCommissionCents(wName, txtWaiters);
      if (comm !== null) officialCommissionByWaiter.set(wName, comm);
    }
  }

  return {
    mesaServiceFeeTotalCents,
    deliveryFeeTotalCents,
    deliveryOrdersWithFeeCount,
    deliveryFeeByOrigin,
    serviceFeeByWaiter,
    officialCommissionByWaiter,
    houseServiceFeeCents: Number(txtSummary?.taxaCasaCents || 0)
  };
}

/**
 * Vincula os itens detalhados (`pdv_itens_vendidos`) a cada pagamento (`systemItems`)
 * respeitando (Módulo, Número do Pedido/Mesa) e a ordem cronológica das rodadas de fechamento no turno.
 */
export function linkSoldItemsToPdvOperations({ systemItems = [], soldItems = [], pdvRows = [] }) {
  const nonAggregateItems = (soldItems || []).filter((it) => !it.isAggregateRow);
  const refPriceMap = buildProductReferencePriceMap(nonAggregateItems);
  const itemsByScope = new Map();

  for (const item of nonAggregateItems) {
    const scopeKey = buildOrderScopeKey(item.orderNumber, item.module, item.origin, item.machineName);
    if (!scopeKey) continue;
    if (!itemsByScope.has(scopeKey)) itemsByScope.set(scopeKey, []);
    itemsByScope.get(scopeKey).push(item);
  }

  for (const list of itemsByScope.values()) {
    list.sort((a, b) => (a.secondsOfDay || 0) - (b.secondsOfDay || 0));
  }

  const zeroClosuresByScope = new Map();
  for (const row of pdvRows || []) {
    if (!row || Math.round(Number(row.amountCents || 0)) !== 0) continue;
    const sk = buildOrderScopeKey(
      row.numero || row.orderNumber,
      row.modulo || row.module || '',
      row.origem || row.origin || '',
      row.nomeMaquina || row.machineName || ''
    );
    if (!sk) continue;
    const sec = Number(row.secondsOfDay || 0) > 0 ? Number(row.secondsOfDay) : parseTimeStrToSeconds(row.timeStr);
    if (!zeroClosuresByScope.has(sk)) zeroClosuresByScope.set(sk, []);
    zeroClosuresByScope.get(sk).push({
      timeStr: String(row.timeStr || '').trim(),
      secondsOfDay: sec,
      operator: String(row.operador || row.operatorName || '').trim(),
      machineName: String(row.nomeMaquina || row.machineName || '').trim(),
      formaPagto: String(row.formaPagto || '').trim(),
      administradora: String(row.administradora || '').trim()
    });
  }
  for (const list of zeroClosuresByScope.values()) {
    list.sort((a, b) => (a.secondsOfDay || 0) - (b.secondsOfDay || 0));
  }

  const paymentsByScope = new Map();
  for (const pay of systemItems || []) {
    const scopeKey = buildOrderScopeKey(
      pay.referenceCode,
      pay.metadata?.module || pay.metadata?.modulo || '',
      pay.metadata?.origin || pay.metadata?.origem || '',
      pay.terminalName || ''
    );
    if (!scopeKey) continue;
    if (!paymentsByScope.has(scopeKey)) paymentsByScope.set(scopeKey, []);
    paymentsByScope.get(scopeKey).push(pay);
  }

  const SPLIT_PAYMENT_WINDOW_SEC = 30 * 60;
  const orderDetailsBySystemId = {};

  for (const [scopeKey, rawPays] of paymentsByScope.entries()) {
    const scopeItems = itemsByScope.get(scopeKey) || [];
    if (scopeItems.length === 0) continue;

    const sortedPays = [...rawPays].sort((a, b) => (a.secondsOfDay || 0) - (b.secondsOfDay || 0));

    // Agrupa pagamentos divididos da mesma rodada (ex: 50% Pix + 50% Crédito na mesma mesa)
    const rounds = [];
    for (const pay of sortedPays) {
      const prevRound = rounds[rounds.length - 1];
      const paySec = pay.secondsOfDay || 0;
      const isCloseToPrev = prevRound && Math.abs(paySec - prevRound.lastPaySec) <= SPLIT_PAYMENT_WINDOW_SEC;
      const itemsAddedBetweenPays = prevRound
        ? scopeItems.some(
            (it) => (it.secondsOfDay || 0) > prevRound.lastPaySec + 60 && (it.secondsOfDay || 0) <= paySec + 60
          )
        : false;

      if (isCloseToPrev && !itemsAddedBetweenPays) {
        prevRound.payments.push(pay);
        prevRound.lastPaySec = paySec;
      } else {
        rounds.push({
          payments: [pay],
          firstPaySec: paySec,
          lastPaySec: paySec
        });
      }
    }

    let cursor = 0;
    for (let rIdx = 0; rIdx < rounds.length; rIdx++) {
      const round = rounds[rIdx];
      const isLastRound = rIdx === rounds.length - 1;
      let cursorBeforeRound = cursor;
      const rawRoundItems = [];

      while (cursor < scopeItems.length) {
        const it = scopeItems[cursor];
        const itSec = it.secondsOfDay || 0;
        // Tolerância +120s porque pedidos Delivery/Totem às vezes registram pagamento e itens no mesmo minuto
        if (isLastRound || itSec <= round.lastPaySec + 120) {
          rawRoundItems.push(it);
          cursor++;
        } else {
          break;
        }
      }
      void cursorBeforeRound;

      const prevRoundEndSec = rIdx > 0 ? rounds[rIdx - 1].lastPaySec : 0;
      const scopeZeroClosures = (zeroClosuresByScope.get(scopeKey) || []).filter(
        (zc) => zc.secondsOfDay > prevRoundEndSec && zc.secondsOfDay < round.firstPaySec - 120
      );
      const firstPaidItemSec = rawRoundItems
        .filter((it) => Math.round(Number(it.totalCents || 0)) > 0)
        .reduce((min, it) => {
          const s = Number(it.secondsOfDay || 0);
          return s > 0 && (min === 0 || s < min) ? s : min;
        }, 0);

      const toCompactItem = (it, linkedZeroClosure = null) => {
        const parsedName = formatSoldProductName(it.product);
        const zeroMeta = classifySoldItemZeroPrice(it, refPriceMap);
        const opUpper = normalizeAsciiToken(it.operator || '');
        const launchChannelLabel =
          opUpper === 'PEDIDO WEB'
            ? 'App Garçom (PEDIDO WEB)'
            : opUpper.includes('TOTEM')
              ? 'Totem Autoatendimento'
              : String(it.operator || '').trim();
        return {
          code: it.code || '',
          product: it.product || '',
          displayName: parsedName.displayName,
          comboParts: parsedName.comboParts,
          qty: Number(it.qty || 1),
          unitCents: Number(it.unitCents || 0),
          totalCents: Number(it.totalCents || 0),
          serviceFeeCents: Number(it.serviceFeeCents || 0),
          discountCents: Number(it.discountCents || 0),
          bonusCents: Number(it.bonusCents || 0),
          group: it.group || '',
          subGroup: it.subGroup || '',
          origin: it.origin || '',
          machineName: it.machineName || '',
          turn: it.turn || '',
          timeStr: it.timeStr || '',
          secondsOfDay: Number(it.secondsOfDay || 0) || parseTimeStrToSeconds(it.timeStr),
          waiter: it.waiter || '',
          operator: it.operator || '',
          launchChannelLabel,
          feeRemovalReason: it.feeRemovalReason || '',
          feeRemovalDetails: it.feeRemovalDetails || '',
          feeRemovalOperator: it.feeRemovalOperator || '',
          discountReason: it.discountReason || '',
          discountDetails: it.discountDetails || '',
          discountOperator: it.discountOperator || '',
          ...zeroMeta,
          ...(linkedZeroClosure ? { linkedZeroClosure } : {})
        };
      };

      const roundItems = [];
      const priorZeroClosureItems = [];
      for (const it of rawRoundItems) {
        const itSec = Number(it.secondsOfDay || 0) || parseTimeStrToSeconds(it.timeStr);
        const isZeroItem = Math.round(Number(it.totalCents || 0)) === 0;
        const matchedZeroClosure =
          isZeroItem && scopeZeroClosures.length > 0
            ? scopeZeroClosures.find(
                (zc) =>
                  itSec > 0 &&
                  zc.secondsOfDay >= itSec - 15 &&
                  zc.secondsOfDay <= itSec + 10 * 60 &&
                  (firstPaidItemSec === 0 || zc.secondsOfDay < firstPaidItemSec - 180)
              ) || null
            : null;

        if (matchedZeroClosure && (firstPaidItemSec === 0 || firstPaidItemSec - itSec >= 300)) {
          priorZeroClosureItems.push(
            toCompactItem(it, {
              ...matchedZeroClosure,
              delaySec: Math.max(0, matchedZeroClosure.secondsOfDay - itSec)
            })
          );
        } else {
          roundItems.push(toCompactItem(it, matchedZeroClosure));
        }
      }

      // DataDivas repete a Taxa Serviço total do pedido em todas as linhas do mesmo fechamento
      const uniqueServiceFees = getUniqueSorted(
        roundItems.filter((it) => Number(it.serviceFeeCents || 0) > 0).map((it) => it.serviceFeeCents)
      ).map(Number);
      const estimatedServiceFeeCents =
        uniqueServiceFees.length === 1
          ? uniqueServiceFees[0]
          : roundItems.reduce((max, it) => Math.max(max, Number(it.serviceFeeCents || 0)), 0);

      const itemsSubtotalCents = roundItems.reduce((s, it) => s + Number(it.totalCents || 0), 0);
      const uniqueItemDiscounts = deduplicateDiscountEvents(
        roundItems
          .filter((it) => Number(it.discountCents || 0) > 0 || it.discountReason)
          .map((it) => ({
            orderNumber: round.payments[0]?.referenceCode || it.orderNumber || '',
            module: it.module || '',
            amountCents: Number(it.discountCents || 0),
            reason: it.discountReason || '',
            details: it.discountDetails || '',
            employee: it.discountOperator || it.operator || ''
          }))
      );
      const itemDiscountsCents = uniqueItemDiscounts.reduce((s, d) => s + Number(d.amountCents || 0), 0);
      const totalOrderPaidCents = round.payments.reduce((s, p) => s + Number(p.amountCents || 0), 0);

      const compactItems = roundItems;
      const lastPriorZeroSec = priorZeroClosureItems.reduce(
        (max, z) => Math.max(max, Number(z.linkedZeroClosure?.secondsOfDay || z.secondsOfDay || 0)),
        0
      );
      const windowStartSec = Math.max(prevRoundEndSec + (rIdx > 0 ? 1 : 0), lastPriorZeroSec > 0 ? lastPriorZeroSec + 1 : 0);
      const windowEndSec = round.lastPaySec + 180;
      const zeroPricedItemsCount =
        compactItems.filter((i) => i.isZeroPriced).length + priorZeroClosureItems.length;
      const suspiciousZeroItemsCount =
        compactItems.filter((i) => i.zeroPriceKind === 'normally_paid_zeroed').length +
        priorZeroClosureItems.filter((i) => i.zeroPriceKind === 'normally_paid_zeroed').length;

      const orderDetail = {
        scopeKey,
        orderNumber: normalizeOrderNumber(round.payments[0]?.referenceCode),
        module: normalizeOrderModule(round.payments[0]?.metadata?.module || round.payments[0]?.metadata?.modulo || ''),
        origin: roundItems[0]?.origin || String(round.payments[0]?.metadata?.origin || round.payments[0]?.metadata?.origem || ''),
        waiters: getUniqueSorted(roundItems.map((it) => it.waiter)),
        operators: getUniqueSorted(round.payments.map((p) => p.operatorName)),
        splitCount: round.payments.length,
        totalPaidCents: totalOrderPaidCents,
        itemsSubtotalCents,
        serviceFeeCents: estimatedServiceFeeCents,
        itemDiscountsCents,
        hasFeeRemoval: roundItems.some((it) => Boolean(it.feeRemovalReason || it.feeRemovalDetails)),
        hasDiscount: roundItems.some((it) => Number(it.discountCents || 0) > 0 || Boolean(it.discountReason)),
        zeroPricedItemsCount,
        suspiciousZeroItemsCount,
        windowStartSec,
        windowEndSec,
        firstItemTimeStr: compactItems[0]?.timeStr || '',
        lastPaymentTimeStr: round.payments[round.payments.length - 1]?.timeStr || '',
        items: compactItems,
        priorZeroClosureItems
      };

      for (const pay of round.payments) {
        orderDetailsBySystemId[pay.id] = orderDetail;
      }
    }
  }

  return orderDetailsBySystemId;
}

/**
 * Associa os devedores das notas pendentes do fechamento (.txt) aos lançamentos `pendente` do PDV
 * pelo valor exato em centavos, listando candidatos quando houver empate entre pessoas distintas.
 */
export function linkPendingDebtorsToSystemItems({ systemItems = [], pendingDebtors = [] } = {}) {
  const result = {};
  if (!Array.isArray(systemItems) || !Array.isArray(pendingDebtors) || pendingDebtors.length === 0) {
    return result;
  }

  const debtorsByAmount = new Map();
  for (const entry of pendingDebtors) {
    const rawName = String(entry?.debtor || entry?.debtorName || '').replace(/\s+/g, ' ').trim();
    const amountCents = Math.round(Number(entry?.amountCents || 0));
    if (!rawName || amountCents <= 0) continue;
    if (!debtorsByAmount.has(amountCents)) {
      debtorsByAmount.set(amountCents, []);
    }
    debtorsByAmount.get(amountCents).push(rawName);
  }

  for (const sys of systemItems) {
    if (!sys || sys.category !== 'pendente') continue;
    const amountCents = Math.round(Number(sys.amountCents || 0));
    const names = debtorsByAmount.get(amountCents);
    if (!names || names.length === 0) continue;

    const uniqueNames = [];
    const seenUpper = new Set();
    for (const name of names) {
      const upper = name.toUpperCase();
      if (!seenUpper.has(upper)) {
        seenUpper.add(upper);
        uniqueNames.push(name);
      }
    }

    if (uniqueNames.length === 1) {
      result[sys.id] = {
        debtorName: uniqueNames[0],
        debtorMatchType: 'exact_amount',
        debtorCandidates: [uniqueNames[0]]
      };
    } else if (uniqueNames.length > 1) {
      result[sys.id] = {
        debtorName: '',
        debtorMatchType: 'ambiguous_same_amount',
        debtorCandidates: uniqueNames
      };
    }
  }

  return result;
}

/**
 * Classifica isenções da taxa de 10% (Consumo Interno, Nota Pendente Equipe, Ajuste/Totem vs. Atraso real)
 * e detecta "Desconto Fantasma 10%" (quando o TXT chama remoção de 10% de "DESCONTO.10%" sem desconto real em produtos).
 */
export function classifyFeeRemovalsAndPhantomDiscounts({
  rawFeeRemovals = [],
  soldRows = [],
  discountsFile = null,
  summaryTxtFile = null,
  txtFile = null,
  pdvFile = null
} = {}) {
  const pdvByScope = new Map();
  const pdvByOrder = new Map();
  for (const r of pdvFile?.rows || []) {
    if (!r) continue;
    const mod = normalizeOrderModule(r.modulo || r.module || '', r.origem || r.origin || '', r.nomeMaquina || '');
    const num = normalizeOrderNumber(r.numero || r.orderNumber || '');
    if (!num) continue;
    const scopeKey = `${mod}#${num}`;
    if (!pdvByScope.has(scopeKey)) pdvByScope.set(scopeKey, []);
    pdvByScope.get(scopeKey).push(r);
    if (!pdvByOrder.has(num)) pdvByOrder.set(num, []);
    pdvByOrder.get(num).push(r);
  }

  const soldByScope = new Map();
  for (const it of soldRows || []) {
    if (!it) continue;
    const sk = buildOrderScopeKey(it.orderNumber, it.module, it.origin, it.machineName);
    if (!soldByScope.has(sk)) soldByScope.set(sk, []);
    soldByScope.get(sk).push(it);
  }

  const CATEGORY_LABELS = {
    internal_staff: 'Consumo Interno / Equipe',
    pending_staff: 'Nota Pendente / Equipe',
    operational_adjustment: 'Ajuste Operacional / Totem',
    customer_delay: 'Isenção Real (Atraso / Cliente)'
  };

  let feeRemovalItemsBaseCents = 0;
  let internalFeeRemovalBaseCents = 0;
  let customerFeeRemovalBaseCents = 0;

  const classifiedFeeRemovals = (rawFeeRemovals || []).map((it) => {
    const scopeKey = buildOrderScopeKey(it.orderNumber, it.module, it.origin, it.machineName);
    const num = normalizeOrderNumber(it.orderNumber || '');
    const orderPdvRows = pdvByScope.get(scopeKey) || pdvByOrder.get(num) || [];
    const orderSoldRows = soldByScope.get(scopeKey) || [];
    const prodToken = normalizeAsciiToken(it.product || '');
    const reasonToken = normalizeAsciiToken(`${it.reason || ''} ${it.details || ''}`);

    const hasInternalPayment = orderPdvRows.some(
      (p) => p.category === 'consumo_interno' || /CONSUMO\s*INTERNO/.test(normalizeAsciiToken(p.formaPagto || ''))
    );
    const hasPendingPayment = orderPdvRows.some(
      (p) => p.category === 'pendente' || /PENDENTE/.test(normalizeAsciiToken(p.formaPagto || ''))
    );
    const hasStaffProduct =
      /FUNCIONARI|CONSUMO\s*INTERNO/.test(prodToken) ||
      (orderSoldRows.length > 0 &&
        orderSoldRows.every((s) => /FUNCIONARI|CONSUMO\s*INTERNO/.test(normalizeAsciiToken(s.product || ''))));
    const isOperationalAdj =
      /ACERTAR|AJUSTE|VALOR\s+DO\s+PEDIDO|TOTEM|TOTEN|CORINGA/.test(prodToken) ||
      /ACERTAR|AJUSTE\s+TOTEM|TOTEN/.test(reasonToken);

    let removalCategory = 'customer_delay';
    if (hasInternalPayment || hasStaffProduct) {
      removalCategory = 'internal_staff';
    } else if (hasPendingPayment) {
      removalCategory = 'pending_staff';
    } else if (isOperationalAdj) {
      removalCategory = 'operational_adjustment';
    }

    const itemTotal = Math.max(0, Number(it.totalCents || 0));
    feeRemovalItemsBaseCents += itemTotal;
    if (removalCategory === 'customer_delay') {
      customerFeeRemovalBaseCents += itemTotal;
    } else {
      internalFeeRemovalBaseCents += itemTotal;
    }

    return {
      ...it,
      removalCategory,
      removalCategoryLabel: CATEGORY_LABELS[removalCategory],
      isOperationalOrInternal: removalCategory !== 'customer_delay'
    };
  });

  const explicitDiscountRowsCount = Array.isArray(discountsFile?.rows) ? discountsFile.rows.length : 0;
  const itemLevelDiscountsCents = (soldRows || []).reduce((s, r) => s + Math.max(0, Number(r?.discountCents || 0)), 0);
  const descCasaCents = (pdvFile?.rows || []).reduce((s, r) => s + Math.max(0, Number(r?.descontoCasaCents || 0)), 0);
  const caixaDescontosSum = (summaryTxtFile?.summary?.caixaDescontos || []).reduce(
    (s, d) => s + Math.max(0, Number(d?.discountCents || 0)),
    0
  );
  const txtDiscountCents = Math.max(
    Number(txtFile?.summary?.descontosCents || txtFile?.summary?.descontoCents || 0),
    Number(summaryTxtFile?.summary?.descontosCents || summaryTxtFile?.summary?.desconto10Cents || 0),
    caixaDescontosSum
  );

  const expectedTenPctFromItems = Math.round(feeRemovalItemsBaseCents * 0.1);
  const feeOrderNums = new Set(classifiedFeeRemovals.map((f) => normalizeOrderNumber(f.orderNumber)).filter(Boolean));
  const caixaDescontosOrders = (summaryTxtFile?.summary?.caixaDescontos || [])
    .map((d) => normalizeOrderNumber(String(d?.mod || '').replace(/^[A-Z]+/i, '') || d?.pedido || ''))
    .filter(Boolean);
  const caixaDescontosMatchFeeOrders =
    caixaDescontosOrders.length > 0 && caixaDescontosOrders.every((n) => feeOrderNums.has(n));

  const tenPctMatchesTxt =
    txtDiscountCents > 0 &&
    classifiedFeeRemovals.length > 0 &&
    (Math.abs(txtDiscountCents - expectedTenPctFromItems) <= Math.max(200, Math.round(txtDiscountCents * 0.12)) ||
      caixaDescontosMatchFeeOrders);

  const discountsRepresentFeeRemovalsOnly =
    explicitDiscountRowsCount === 0 &&
    itemLevelDiscountsCents === 0 &&
    descCasaCents === 0 &&
    tenPctMatchesTxt;

  const phantomDiscountCents = discountsRepresentFeeRemovalsOnly ? txtDiscountCents : 0;
  const effectiveProductDiscountsCents = discountsRepresentFeeRemovalsOnly
    ? 0
    : explicitDiscountRowsCount > 0 || itemLevelDiscountsCents > 0 || descCasaCents > 0
      ? Math.max(
          Number(discountsFile?.summary?.totalDiscountCents || 0),
          itemLevelDiscountsCents + descCasaCents,
          txtDiscountCents
        )
      : txtDiscountCents;

  return {
    classifiedFeeRemovals,
    discountsRepresentFeeRemovalsOnly,
    phantomDiscountCents,
    effectiveProductDiscountsCents,
    feeRemovalItemsBaseCents,
    internalFeeRemovalBaseCents,
    customerFeeRemovalBaseCents
  };
}

/**
 * Gera radar consolidado de anomalias operacionais críticas nos 7 relatórios do DataDivas.
 */
export function buildCriticalOperationalAlerts({
  pdvFile = null,
  soldRows = [],
  reopenedTables = [],
  feeRemovals = [],
  zeroPdvReceipts = []
} = {}) {
  const pdvRows = Array.isArray(pdvFile?.rows) ? pdvFile.rows : [];
  const blankMap = new Map();
  const changeAnomalies = [];
  const rowsByScopeAmt = new Map();

  for (const r of pdvRows) {
    if (!r) continue;
    const amt = Math.max(0, Math.round(Number(r.amountCents || 0)));
    const op = String(r.operador || r.operatorName || '').trim();
    const term = String(r.nomeMaquina || r.terminalName || 'Não identificado').trim() || 'Não identificado';
    const mod = normalizeOrderModule(r.modulo || r.module || '', r.origem || r.origin || '', term);
    const num = normalizeOrderNumber(r.numero || r.orderNumber || '');

    if (!op && amt > 0) {
      const cur = blankMap.get(term) || {
        terminal: term,
        count: 0,
        totalCents: 0,
        severity: 'media',
        examples: []
      };
      cur.count += 1;
      cur.totalCents += amt;
      if (cur.totalCents >= 50000 || cur.count >= 5) cur.severity = 'alta';
      if (cur.examples.length < 5) {
        cur.examples.push({
          orderNumber: r.numero || num,
          module: mod,
          amountCents: amt,
          timeStr: r.timeStr || '',
          payment: r.formaPagto || ''
        });
      }
      blankMap.set(term, cur);
    }

    if (amt > 0 && num) {
      const key = `${mod}#${num}#${amt}`;
      if (!rowsByScopeAmt.has(key)) rowsByScopeAmt.set(key, []);
      rowsByScopeAmt.get(key).push({ ...r, _mod: mod, _num: num, _amt: amt });
    }

    const rec = r.receivedCents !== null && r.receivedCents !== undefined ? Math.round(Number(r.receivedCents)) : null;
    const chg = Math.max(0, Math.round(Number(r.changeCents || 0)));
    const changeRatio = amt > 0 ? chg / amt : 0;
    const isShortReceived = rec !== null && rec > 0 && rec < amt;
    const isHighChange = chg >= 10000 || (chg >= 2000 && changeRatio >= 0.25);
    if (isShortReceived || isHighChange) {
      changeAnomalies.push({
        orderNumber: r.numero || num,
        module: mod,
        amountCents: amt,
        receivedCents: rec,
        changeCents: chg,
        timeStr: r.timeStr || '',
        operator: op || 'Não informado',
        terminal: term,
        severity: isShortReceived || chg >= 10000 ? 'alta' : 'atencao',
        reason: isShortReceived
          ? 'Valor recebido menor que o total do pedido'
          : chg >= 10000
            ? 'Troco atípico (>= R$ 100,00)'
            : `Troco alto (${Math.round(changeRatio * 100)}% do pedido)`
      });
    }
  }

  const rapidPdvDuplicates = [];
  for (const [key, list] of rowsByScopeAmt.entries()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => Number(a.secondsOfDay || 0) - Number(b.secondsOfDay || 0));
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1];
      const b = sorted[i];
      const secA = Number(a.secondsOfDay || 0);
      const secB = Number(b.secondsOfDay || 0);
      if (secA <= 0 || secB <= 0) continue;
      const gapSeconds = secB - secA;
      if (gapSeconds >= 0 && gapSeconds <= 15) {
        rapidPdvDuplicates.push({
          scopeKey: `${a._mod}#${a._num}`,
          duplicateKey: key,
          orderNumber: a.numero || a._num,
          module: a._mod,
          amountCents: a._amt,
          gapSeconds,
          timeA: a.timeStr || '',
          timeB: b.timeStr || '',
          operatorA: a.operador || 'Não informado',
          operatorB: b.operador || 'Não informado',
          terminalA: a.nomeMaquina || '',
          paymentA: a.formaPagto || ''
        });
      }
    }
  }

  const manualAdjustmentItems = [];
  for (const it of soldRows || []) {
    if (!it) continue;
    const prodUpper = normalizeAsciiToken(it.product || '');
    if (/ACERTAR|VALOR\s+DO\s+PEDIDO|AJUSTE\s+DE\s+VALOR|CORINGA/.test(prodUpper)) {
      manualAdjustmentItems.push({
        orderNumber: it.orderNumber || '',
        module: normalizeOrderModule(it.module || '', it.origin || '', it.machineName || ''),
        product: it.product || '',
        totalCents: Math.max(0, Number(it.totalCents || 0)),
        operator: it.operator || it.feeRemovalOperator || '',
        waiter: it.waiter || '',
        machineName: it.machineName || '',
        timeStr: it.timeStr || ''
      });
    }
  }

  const blankOperatorBatches = Array.from(blankMap.values()).sort((a, b) => b.totalCents - a.totalCents);
  const feeRemovalsCustomerCount = (feeRemovals || []).filter((f) => !f.isOperationalOrInternal).length;
  const feeRemovalsInternalCount = (feeRemovals || []).filter((f) => f.isOperationalOrInternal).length;
  const suspiciousZeroReceiptsCount = (zeroPdvReceipts || []).filter((z) => !z.isOperationalNoteOnly).length;

  return {
    blankOperatorBatches,
    rapidPdvDuplicates,
    manualAdjustmentItems,
    changeAnomalies,
    reopenedTablesCount: (reopenedTables || []).length,
    feeRemovalsCustomerCount,
    feeRemovalsInternalCount,
    suspiciousZeroReceiptsCount,
    totalCount:
      blankOperatorBatches.length +
      rapidPdvDuplicates.length +
      manualAdjustmentItems.length +
      changeAnomalies.length +
      (reopenedTables || []).length +
      suspiciousZeroReceiptsCount
  };
}

/**
 * Consolida todos os insights operacionais e alertas de auditoria dos 7 relatórios do DataDivas.
 */
export function buildAuditInsights({
  soldItemsFile = null,
  cancelledFile = null,
  discountsFile = null,
  txtFile = null,
  summaryTxtFile = null,
  pdvFile = null
}) {
  const soldRows = (soldItemsFile?.rows || []).filter((r) => r && !r.isAggregateRow);
  const complementsRows = (soldItemsFile?.rows || []).filter((r) => r && r.isAggregateRow);
  const complementsCents = complementsRows.reduce((s, r) => s + Number(r.totalCents || 0), 0);

  // 1. Cancelamentos ricos (preferência para pdv_cancelamentos; fallback para fita .txt)
  const cancelledRows = Array.isArray(cancelledFile?.rows) && cancelledFile.rows.length > 0
    ? cancelledFile.rows.map((r) =>
        enrichCancellationRecord({
          code: r.code || '',
          product: r.product || '',
          qty: Number(r.qty || 1),
          unitCents: Number(r.unitCents || 0),
          totalCents: Number(r.totalCents || 0),
          table: r.orderNumber || '',
          module: r.module || '',
          origin: r.origin || '',
          dateStr: r.dateStr || '',
          timeStr: r.timeStr || '',
          secondsOfDay: Number(r.secondsOfDay || 0),
          waiter: r.waiter || '',
          operator: r.operator || '',
          machineName: r.machineName || '',
          turn: r.turn || '',
          reason: r.reason || '',
          reasonDetails: r.reasonDetails || '',
          rawGroup: r.group || '',
          subGroup: r.subGroup || r.group || '',
          group: r.subGroup || r.group || ''
        })
      )
    : (txtFile?.summary?.cancelledItems || []).map((c) =>
        enrichCancellationRecord({
          code: '',
          product: c.item || '',
          qty: Number(c.qty || 1),
          totalCents: 0,
          table: c.table || ''
        })
      );

  // 2. Descontos detalhados (mescla planilha pdv_descontos + fita fechamento_resumo_txt + descontos em itens + desc. casa)
  const rawDiscountRows = [];
  for (const r of discountsFile?.rows || []) {
    rawDiscountRows.push({
      source: 'Planilha Descontos',
      orderNumber: r.orderNumber || '',
      module: r.origin || '',
      timeStr: r.timeStr || '',
      amountCents: Number(r.discountCents || 0),
      reason: r.reason || '',
      details: r.details || '',
      employee: r.employee || ''
    });
  }
  for (const d of summaryTxtFile?.summary?.caixaDescontos || []) {
    rawDiscountRows.push({
      source: 'Fita Fechamento',
      orderNumber: d.pedido || '',
      module: d.mod || '',
      timeStr: d.hora || '',
      amountCents: Number(d.discountCents || 0),
      reason: 'Desconto 10% / Caixa',
      details: '',
      employee: summaryTxtFile?.summary?.operatorName || ''
    });
  }
  for (const it of soldRows) {
    if (Number(it.discountCents || 0) > 0 || it.discountReason) {
      rawDiscountRows.push({
        source: 'Item Vendido',
        orderNumber: it.orderNumber || '',
        module: `${it.module || ''} ${it.origin || ''}`.trim(),
        timeStr: it.timeStr || '',
        amountCents: Number(it.discountCents || 0),
        reason: it.discountReason || it.product || '',
        details: it.discountDetails || '',
        employee: it.discountOperator || it.operator || ''
      });
    }
  }
  for (const row of pdvFile?.rows || []) {
    const casaDisc = Number(row?.descontoCasaCents || 0);
    if (casaDisc <= 0) continue;
    rawDiscountRows.push({
      source: 'Planilha PDV (Desc. Casa)',
      orderNumber: row.numero || '',
      module: `${row.modulo || ''} ${row.origem || ''}`.trim(),
      timeStr: row.timeStr || '',
      amountCents: casaDisc,
      reason: 'Desconto Casa',
      details: row.formaPagto || '',
      employee: row.operador || ''
    });
  }
  const discountRows = deduplicateDiscountEvents(rawDiscountRows);

  // 3. Remoções de Taxa de Serviço (classificadas em Interno/Pendente/Ajuste vs Atraso real) e Detecção de Desconto Fantasma 10%
  const rawFeeRemovals = soldRows
    .filter((it) => Boolean(it.feeRemovalReason || it.feeRemovalDetails || it.feeRemovalOperator))
    .map((it) => ({
      orderNumber: it.orderNumber || '',
      module: it.module || '',
      origin: it.origin || '',
      machineName: it.machineName || '',
      product: it.product || '',
      totalCents: Number(it.totalCents || 0),
      timeStr: it.timeStr || '',
      secondsOfDay: Number(it.secondsOfDay || 0),
      waiter: it.waiter || '',
      reason: it.feeRemovalReason || '',
      details: it.feeRemovalDetails || '',
      operator: it.feeRemovalOperator || it.operator || ''
    }));

  const feeClassification = classifyFeeRemovalsAndPhantomDiscounts({
    rawFeeRemovals,
    soldRows,
    discountsFile,
    summaryTxtFile,
    txtFile,
    pdvFile
  });
  const feeRemovals = feeClassification.classifiedFeeRemovals;
  const markedDiscountRows = feeClassification.discountsRepresentFeeRemovalsOnly
    ? discountRows.map((d) =>
        d.source === 'Fita Fechamento' ? { ...d, isPhantomFeeRemoval: true } : d
      )
    : discountRows;

  // 4. Mesas transferidas, reabertas, recebimentos excluídos e lançamentos R$ 0,00 (filtrando AVISO operacional)
  const reopenedTables = (summaryTxtFile?.summary?.mesasTransferidas || []).map((entry) => {
    const parsedEntry = parseMesasTransferidasEntry(entry);
    return {
      ...parsedEntry,
      ...formatReopenedTableAudit(parsedEntry)
    };
  });

  const zeroSoldByScope = new Map();
  const zeroSoldByOrder = new Map();
  for (const it of soldRows) {
    if (!it || !it.orderNumber) continue;
    const sk = buildOrderScopeKey(it.orderNumber, it.module, it.origin, it.machineName);
    const num = normalizeOrderNumber(it.orderNumber);
    if (!zeroSoldByScope.has(sk)) zeroSoldByScope.set(sk, []);
    zeroSoldByScope.get(sk).push(it);
    if (num) {
      if (!zeroSoldByOrder.has(num)) zeroSoldByOrder.set(num, []);
      zeroSoldByOrder.get(num).push(it);
    }
  }

  const zeroPdvReceipts = (pdvFile?.rows || [])
    .filter((r) => Number(r.amountCents || 0) === 0 && (r.orderNumber || r.numero))
    .map((r) => {
      const tableCode = r.orderNumber || r.numero || '';
      const modName = r.module || r.modulo || 'MESA';
      const opName = r.operatorName || r.operador || '-';
      const sk = buildOrderScopeKey(tableCode, modName, r.origem || r.origin || '', r.nomeMaquina || '');
      const num = normalizeOrderNumber(tableCode);
      const matchedSold = zeroSoldByScope.get(sk) || zeroSoldByOrder.get(num) || [];
      const isOperationalNoteOnly =
        matchedSold.length > 0 &&
        matchedSold.every((s) => {
          const tok = normalizeAsciiToken(s.product || '');
          return (
            Number(s.totalCents || 0) === 0 &&
            /^(AVISO|OBS\b|OBSERVACAO|RECADO|BRINDE|CAIPIRINHA\s*FEIJOA)/.test(tok)
          );
        });
      return {
        rawText: isOperationalNoteOnly
          ? `Nota operacional R$ 0,00 em ${modName} ${tableCode} (${matchedSold.map((s) => s.product).join(', ')})`
          : `Lançamento R$ 0,00 em ${modName} ${tableCode} (${r.timeStr || '-'}) • Op: ${opName}`,
        table: tableCode,
        module: normalizeOrderModule(modName, r.origem || r.origin || '', r.nomeMaquina || ''),
        timeStr: r.timeStr || '',
        operatorName: opName,
        terminal: r.nomeMaquina || '',
        isOperationalNoteOnly,
        matchedProducts: matchedSold.map((s) => s.product).filter(Boolean)
      };
    });

  const criticalAlerts = buildCriticalOperationalAlerts({
    pdvFile,
    soldRows,
    reopenedTables,
    feeRemovals,
    zeroPdvReceipts
  });

  // 5. Ranking de Produtos, Garçons e Canais (a partir de pdv_itens_vendidos)
  const byProduct = new Map();
  const byWaiter = new Map();
  const byModule = new Map();
  const bySubGroup = new Map();
  const feeStats = computeOrderServiceAndDeliveryFees(soldRows, txtFile?.summary || null);

  for (const it of soldRows) {
    const qty = Number(it.qty || 1);
    const total = Number(it.totalCents || 0);
    const prodKey = formatSoldProductName(it.product).displayName || it.product || 'Produto';
    const curProd = byProduct.get(prodKey) || { name: prodKey, qty: 0, totalCents: 0, category: it.subGroup || it.group || '' };
    curProd.qty += qty;
    curProd.totalCents += total;
    byProduct.set(prodKey, curProd);

    const waiterKey = String(it.waiter || 'NÃO INFORMADO').trim() || 'NÃO INFORMADO';
    const curWaiter = byWaiter.get(waiterKey) || {
      name: waiterKey,
      itemsCount: 0,
      totalCents: 0,
      feeRemovalsCount: 0,
      serviceFeeCents: 0,
      officialCommissionCents: feeStats.officialCommissionByWaiter.get(waiterKey) ?? null,
      bonusCents: 0,
      itemDiscountsCents: 0
    };
    curWaiter.itemsCount += qty;
    curWaiter.totalCents += total;
    curWaiter.bonusCents += Number(it.bonusCents || 0);
    curWaiter.itemDiscountsCents += Number(it.discountCents || 0);
    if (it.feeRemovalReason) curWaiter.feeRemovalsCount += 1;
    byWaiter.set(waiterKey, curWaiter);

    const modKey = normalizeOrderModule(it.module);
    const curMod = byModule.get(modKey) || { module: modKey, itemsCount: 0, totalCents: 0 };
    curMod.itemsCount += qty;
    curMod.totalCents += total;
    byModule.set(modKey, curMod);

    const subKey = String(it.subGroup || it.group || 'OUTROS').trim() || 'OUTROS';
    const curSub = bySubGroup.get(subKey) || { name: subKey, qty: 0, totalCents: 0 };
    curSub.qty += qty;
    curSub.totalCents += total;
    bySubGroup.set(subKey, curSub);
  }

  for (const [wName, wRow] of byWaiter.entries()) {
    wRow.serviceFeeCents = feeStats.serviceFeeByWaiter.get(wName) || 0;
  }

  return {
    totalSoldItemsCount: soldRows.length,
    complementsCents,
    serviceFeeTotalCents: feeStats.mesaServiceFeeTotalCents,
    deliveryFeeTotalCents: feeStats.deliveryFeeTotalCents,
    houseServiceFeeCents: feeStats.houseServiceFeeCents,
    deliveryFeeByOrigin: Object.fromEntries(feeStats.deliveryFeeByOrigin.entries()),
    internalConsumptionCostCents: Number(summaryTxtFile?.summary?.consumoInternoCustoCents || 0),
    cancelledDetails: cancelledRows,
    discountDetails: markedDiscountRows,
    discountsRepresentFeeRemovalsOnly: feeClassification.discountsRepresentFeeRemovalsOnly,
    phantomDiscountCents: feeClassification.phantomDiscountCents,
    effectiveProductDiscountsCents: feeClassification.effectiveProductDiscountsCents,
    feeRemovals,
    reopenedTables,
    zeroPdvReceipts,
    suspiciousZeroReceiptsCount: criticalAlerts.suspiciousZeroReceiptsCount,
    criticalAlerts,
    topProducts: Array.from(byProduct.values()).sort((a, b) => b.totalCents - a.totalCents).slice(0, 15),
    byWaiter: Array.from(byWaiter.values()).sort((a, b) => b.totalCents - a.totalCents),
    byModule: Array.from(byModule.values()).sort((a, b) => b.totalCents - a.totalCents),
    bySubGroup: Array.from(bySubGroup.values()).sort((a, b) => b.totalCents - a.totalCents).slice(0, 20)
  };
}

/**
 * Cruza faltas digitais (`missingInBank`) com eventos de mesa reaberta,
 * recebimentos R$ 0,00 e lançamentos repetidos em poucos segundos no PDV.
 */
export function annotateMissingItemsWithOperationalHints({
  missingItems = [],
  reopenedTables = [],
  zeroPdvReceipts = []
} = {}) {
  const list = Array.isArray(missingItems) ? missingItems : [];
  if (list.length === 0) return list;

  const reopenedByTable = new Map();
  for (const entry of reopenedTables || []) {
    const key = normalizeOrderNumber(entry?.table);
    if (!key) continue;
    const arr = reopenedByTable.get(key) || [];
    arr.push(entry);
    reopenedByTable.set(key, arr);
  }

  const zeroByTable = new Map();
  for (const entry of zeroPdvReceipts || []) {
    const key = normalizeOrderNumber(entry?.table);
    if (!key) continue;
    const arr = zeroByTable.get(key) || [];
    arr.push(entry);
    zeroByTable.set(key, arr);
  }

  return list.map((item) => {
    const alerts = [];
    const tableKey = normalizeOrderNumber(item?.referenceCode);
    const mod = normalizeOrderModule(item?.metadata?.modulo || item?.metadata?.module || '');

    if (tableKey) {
      const reopened = reopenedByTable.get(tableKey) || [];
      if (reopened.length > 0 && (!mod || mod === 'MESA' || mod === 'OUTRO')) {
        const first = reopened[0];
        alerts.push({
          code: 'reopened_table',
          severity: 'warning',
          label: `Mesa ${first.table || tableKey} reaberta no PDV`,
          detail: first.orderNumber
            ? `Caixa Cego registrou ${first.eventTag || 'reabertura'} (Cód. ${first.orderNumber}) — verifique estorno/troca sem cobrança na máquina.`
            : `Caixa Cego registrou ${first.eventTag || 'reabertura'} — verifique estorno/troca sem cobrança na máquina.`
        });
      }

      const nearbyDupes = list.filter(
        (other) =>
          other.id !== item.id &&
          normalizeOrderNumber(other.referenceCode) === tableKey &&
          Number(other.amountCents || 0) === Number(item.amountCents || 0) &&
          Math.abs(Number(other.secondsOfDay || 0) - Number(item.secondsOfDay || 0)) <= 60
      );
      if (nearbyDupes.length > 0) {
        const minGapSec = Math.min(
          ...nearbyDupes.map((o) => Math.abs(Number(o.secondsOfDay || 0) - Number(item.secondsOfDay || 0)))
        );
        alerts.push({
          code: 'rapid_duplicate',
          severity: 'warning',
          label: `${nearbyDupes.length + 1}x mesmo valor em ${minGapSec}s`,
          detail: `Lançamentos idênticos em ${minGapSec}s na mesma comanda (${item.referenceCode}) sem par na maquininha.`
        });
      }

      const zeroRows = zeroByTable.get(tableKey) || [];
      if (zeroRows.length > 0 && (!mod || mod === 'MESA' || mod === 'OUTRO')) {
        alerts.push({
          code: 'zero_receipt_on_table',
          severity: 'info',
          label: `Mesa ${tableKey} c/ lançamento R$ 0,00`,
          detail: zeroRows[0].rawText || `Há lançamento R$ 0,00 registrado na Mesa ${tableKey}.`
        });
      }
    }

    if (alerts.length === 0) return item;
    return {
      ...item,
      metadata: {
        ...(item.metadata || {}),
        operationalAlerts: alerts
      }
    };
  });
}

const PDV_CHANNEL_LABELS = {
  DELIVERY: 'Delivery',
  MESA: 'Mesa',
  BALCAO: 'Balcão',
  TOTEM: 'Totem',
  OUTROS: 'Outros'
};

const PAYMENT_CATEGORY_LABELS = {
  cartao: 'Cartão',
  pix: 'PIX',
  dinheiro: 'Dinheiro',
  pendente: 'Pendente',
  ifood: 'iFood/Online',
  ticket: 'Ticket',
  outros: 'Outros'
};

function resolveOrderModuleKey(sysItem) {
  return resolvePdvOrderModuleMeta(sysItem).key;
}

/**
 * Consolida os pedidos do PDV organizados por canal (Delivery, Mesa, Balcão, Totem, Pendente e Outros),
 * correlacionando pagamentos, recebimentos conciliados, faltas, devedores e itens consumidos.
 */
export function buildPdvOrdersCatalog(result = {}) {
  const systemItems = Array.isArray(result?.systemItems) ? result.systemItems : [];
  const matchedPairs = Array.isArray(result?.matchedPairs) ? result.matchedPairs : [];
  const missingInBank = Array.isArray(result?.missingInBank) ? result.missingInBank : [];
  const suggestions = Array.isArray(result?.suggestions) ? result.suggestions : [];
  const audit = result?.auditInsights || {};

  const missingIds = new Set(missingInBank.map((m) => m?.id).filter(Boolean));
  const suggestionIds = new Set();
  for (const sug of suggestions) {
    for (const s of sug?.systemItems || []) {
      if (s?.id) suggestionIds.add(s.id);
    }
  }

  const matchedRealBySysId = new Map();
  for (const pair of matchedPairs) {
    const reals = Array.isArray(pair?.realItems) ? pair.realItems : [];
    for (const s of pair?.systemItems || []) {
      if (!s?.id) continue;
      const cur = matchedRealBySysId.get(s.id) || [];
      matchedRealBySysId.set(s.id, [...cur, ...reals]);
    }
  }

  const cancelledSet = new Set((audit.cancelledDetails || []).map((c) => normalizeOrderNumber(c?.table)).filter(Boolean));
  const feeRemovalSet = new Set((audit.feeRemovals || []).map((f) => normalizeOrderNumber(f?.orderNumber)).filter(Boolean));
  const discountSet = new Set((audit.discountDetails || []).map((d) => normalizeOrderNumber(d?.orderNumber)).filter(Boolean));
  const reopenedSet = new Set(
    (audit.reopenedTables || [])
      .flatMap((r) => [normalizeOrderNumber(r?.table), normalizeOrderNumber(r?.orderNumber)])
      .filter(Boolean)
  );

  const rawBuckets = new Map();
  const SPLIT_WINDOW_SEC = 30 * 60;

  for (const sys of systemItems) {
    if (!sys || !sys.id) continue;
    const modKey = resolveOrderModuleKey(sys);
    const orderNumber = normalizeOrderNumber(sys.referenceCode || sys.metadata?.orderDetail?.orderNumber || '');
    const orderDetail = sys.metadata?.orderDetail || null;

    if (!orderNumber) {
      const uniqueKey = `${modKey}#__row_${sys.id}`;
      rawBuckets.set(uniqueKey, [{ sys, modKey, orderNumber: '', orderDetail }]);
      continue;
    }

    const baseKey = orderDetail?.scopeKey || `${modKey}#${orderNumber}`;
    const existingList = rawBuckets.get(baseKey);
    if (!existingList) {
      rawBuckets.set(baseKey, [{ sys, modKey, orderNumber, orderDetail }]);
      continue;
    }

    // Separa rodadas diferentes na mesma mesa se houver grande intervalo ou outra comanda de itens
    const prev = existingList[existingList.length - 1];
    const sameDetailRef = Boolean(orderDetail && prev.orderDetail && orderDetail === prev.orderDetail);
    const closeInTime = Math.abs(Number(sys.secondsOfDay || 0) - Number(prev.sys.secondsOfDay || 0)) <= SPLIT_WINDOW_SEC;
    if (sameDetailRef || (!orderDetail && !prev.orderDetail && closeInTime)) {
      existingList.push({ sys, modKey, orderNumber, orderDetail: orderDetail || prev.orderDetail });
    } else {
      const roundKey = `${baseKey}#round_${sys.id}`;
      rawBuckets.set(roundKey, [{ sys, modKey, orderNumber, orderDetail }]);
    }
  }

  const orders = [];
  for (const [bucketKey, entries] of rawBuckets.entries()) {
    entries.sort((a, b) => Number(a.sys.secondsOfDay || 0) - Number(b.sys.secondsOfDay || 0));
    const anchor = entries[0].sys;
    const modKey = entries[0].modKey;
    const orderNumber = entries[0].orderNumber;
    const orderDetail = entries.find((e) => e.orderDetail)?.orderDetail || null;
    const normOrderNum = normalizeOrderNumber(orderNumber);

    const pairedItems = [];
    const seenRealIds = new Set();
    const payments = [];
    const paymentCatSet = new Set();
    const operatorsSet = new Set();
    let totalCents = 0;
    let isPending = false;
    let hasMissing = false;
    let hasSuggestion = false;
    let hasMatched = false;
    let hasCash = false;
    let debtorName = '';
    const debtorCandidatesSet = new Set();

    for (const { sys } of entries) {
      const amt = Number(sys.amountCents || 0);
      totalCents += amt;
      const cat = String(sys.category || 'outros').toLowerCase();
      paymentCatSet.add(cat);
      if (sys.operatorName) operatorsSet.add(String(sys.operatorName).trim());
      if (sys.metadata?.debtorName && !debtorName) debtorName = String(sys.metadata.debtorName).trim();
      for (const cand of sys.metadata?.debtorCandidates || []) {
        if (cand) debtorCandidatesSet.add(String(cand).trim());
      }

      const linkedReals = matchedRealBySysId.get(sys.id) || [];
      for (const r of linkedReals) {
        if (r?.id && !seenRealIds.has(r.id)) {
          seenRealIds.add(r.id);
          pairedItems.push(r);
        }
      }

      let payStatus = 'outros';
      if (cat === 'pendente') {
        isPending = true;
        payStatus = 'pendente';
      } else if (linkedReals.length > 0) {
        hasMatched = true;
        payStatus = 'conciliado';
      } else if (missingIds.has(sys.id)) {
        hasMissing = true;
        payStatus = 'em_falta';
      } else if (suggestionIds.has(sys.id)) {
        hasSuggestion = true;
        payStatus = 'sugestao';
      } else if (cat === 'dinheiro') {
        hasCash = true;
        payStatus = 'dinheiro';
      }

      const rawMethod = String(sys.metadata?.administradora || sys.metadata?.formaPagto || PAYMENT_CATEGORY_LABELS[cat] || cat).trim();
      payments.push({
        id: sys.id,
        amountCents: amt,
        category: cat,
        methodLabel: rawMethod,
        timeStr: sys.timeStr || '',
        secondsOfDay: Number(sys.secondsOfDay || 0),
        operatorName: sys.operatorName || '',
        paymentStatus: payStatus,
        systemItem: sys
      });
    }

    const reconcilStatus = hasMissing
      ? 'em_falta'
      : hasSuggestion
        ? 'sugestao'
        : isPending
          ? 'pendente'
          : hasMatched
            ? 'conciliado'
            : hasCash
              ? 'dinheiro'
              : 'outros';

    for (const op of orderDetail?.operators || []) {
      if (op) operatorsSet.add(String(op).trim());
    }
    const waiters = Array.isArray(orderDetail?.waiters) ? orderDetail.waiters.filter(Boolean) : [];
    const items = Array.isArray(orderDetail?.items) ? orderDetail.items : [];
    const itemsCount = items.length;
    const itemsPreview = itemsCount > 0
      ? items.slice(0, 2).map((x) => `${x.qty}x ${x.displayName}`).join(', ') + (itemsCount > 2 ? ` (+${itemsCount - 2})` : '')
      : '';
    const searchableItemsText = items
      .flatMap((x) => [x.displayName, x.product, ...(x.comboParts || [])])
      .filter(Boolean)
      .join(' ');

    const hasCancelledItem = Boolean(normOrderNum && cancelledSet.has(normOrderNum));
    const hasFeeRemoval = Boolean(orderDetail?.hasFeeRemoval || (normOrderNum && feeRemovalSet.has(normOrderNum)));
    const hasDiscount = Boolean(orderDetail?.hasDiscount || (normOrderNum && discountSet.has(normOrderNum)));
    const hasReopenedTable = Boolean(normOrderNum && reopenedSet.has(normOrderNum));
    const hasOperationalAlert = Boolean(hasMissing || hasCancelledItem || hasFeeRemoval || hasDiscount || hasReopenedTable);

    const moduleLabel = PDV_CHANNEL_LABELS[modKey] || 'Outros';
    const orderTitle = orderNumber ? `${moduleLabel} #${orderNumber}` : `${moduleLabel} (${anchor.timeStr || 'PDV'})`;

    orders.push({
      id: bucketKey,
      anchorId: anchor.id,
      anchorSystemItem: anchor,
      pairedItems,
      moduleKey: modKey,
      moduleLabel,
      orderNumber,
      orderTitle,
      origin: String(anchor.metadata?.origem || orderDetail?.origin || modKey).trim(),
      terminalName: anchor.terminalName || '',
      dateStr: anchor.dateStr || '',
      timeStr: anchor.timeStr || '',
      secondsOfDay: Number(anchor.secondsOfDay || 0),
      totalCents,
      itemsSubtotalCents: Number(orderDetail?.itemsSubtotalCents || 0),
      serviceFeeCents: Number(orderDetail?.serviceFeeCents || 0),
      discountCents: Number(orderDetail?.itemDiscountsCents || 0),
      itemsCount,
      itemsPreview,
      searchableItemsText,
      orderDetail,
      payments,
      paymentCategories: Array.from(paymentCatSet),
      isPending,
      debtorName,
      debtorCandidates: Array.from(debtorCandidatesSet),
      operators: Array.from(operatorsSet),
      waiters,
      reconcilStatus,
      hasCancelledItem,
      hasFeeRemoval,
      hasDiscount,
      hasReopenedTable,
      hasOperationalAlert
    });
  }

  orders.sort((a, b) => (b.secondsOfDay || 0) - (a.secondsOfDay || 0));

  const makeSummary = (key, label) => ({ key, label, count: 0, totalCents: 0 });
  const moduleSummaries = {
    ALL: makeSummary('ALL', 'Todos'),
    DELIVERY: makeSummary('DELIVERY', 'Delivery'),
    MESA: makeSummary('MESA', 'Mesa'),
    BALCAO: makeSummary('BALCAO', 'Balcão'),
    TOTEM: makeSummary('TOTEM', 'Totem'),
    PENDENTE: makeSummary('PENDENTE', 'Pendente'),
    OUTROS: makeSummary('OUTROS', 'Outros')
  };

  for (const ord of orders) {
    moduleSummaries.ALL.count += 1;
    moduleSummaries.ALL.totalCents += ord.totalCents;
    const targetBucket = moduleSummaries[ord.moduleKey] || moduleSummaries.OUTROS;
    targetBucket.count += 1;
    targetBucket.totalCents += ord.totalCents;
    if (ord.isPending) {
      moduleSummaries.PENDENTE.count += 1;
      moduleSummaries.PENDENTE.totalCents += ord.payments
        .filter((p) => p.category === 'pendente')
        .reduce((s, p) => s + p.amountCents, 0);
    }
  }

  return { orders, moduleSummaries };
}

/**
 * Filtra e ordena os pedidos do catálogo PDV por canal, forma de pagamento, status, operador e busca livre.
 */
export function filterPdvOrdersCatalog(
  orders = [],
  {
    moduleFilter = 'ALL',
    paymentFilter = 'all',
    statusFilter = 'all',
    operatorFilter = 'all',
    query = '',
    sortBy = 'recent'
  } = {}
) {
  const qNorm = normalizeAsciiToken(query);
  const filtered = (Array.isArray(orders) ? orders : []).filter((ord) => {
    if (!ord) return false;
    if (moduleFilter === 'PENDENTE') {
      if (!ord.isPending) return false;
    } else if (moduleFilter && moduleFilter !== 'ALL' && ord.moduleKey !== moduleFilter) {
      return false;
    }

    if (paymentFilter && paymentFilter !== 'all') {
      if (!ord.paymentCategories?.includes(paymentFilter)) return false;
    }

    if (statusFilter && statusFilter !== 'all') {
      if (statusFilter === 'alertas') {
        if (!ord.hasOperationalAlert) return false;
      } else if (ord.reconcilStatus !== statusFilter) {
        return false;
      }
    }

    if (operatorFilter && operatorFilter !== 'all') {
      const targetOp = normalizeAsciiToken(operatorFilter);
      const hasOp = [...(ord.operators || []), ...(ord.waiters || [])].some(
        (person) => normalizeAsciiToken(person) === targetOp
      );
      if (!hasOp) return false;
    }

    if (qNorm) {
      const amountFixed = (Number(ord.totalCents || 0) / 100).toFixed(2);
      const amountBr = amountFixed.replace('.', ',');
      const hay = normalizeAsciiToken([
        ord.orderTitle,
        ord.orderNumber,
        ord.moduleLabel,
        ord.origin,
        ord.debtorName,
        ...(ord.debtorCandidates || []),
        ...(ord.operators || []),
        ...(ord.waiters || []),
        ord.searchableItemsText,
        ...(ord.payments || []).map((p) => p.methodLabel),
        amountFixed,
        amountBr
      ].join(' '));
      if (!hay.includes(qNorm)) return false;
    }

    return true;
  });

  const sorted = [...filtered];
  if (sortBy === 'oldest') {
    sorted.sort((a, b) => (a.secondsOfDay || 0) - (b.secondsOfDay || 0));
  } else if (sortBy === 'amount_desc') {
    sorted.sort((a, b) => (b.totalCents || 0) - (a.totalCents || 0));
  } else if (sortBy === 'amount_asc') {
    sorted.sort((a, b) => (a.totalCents || 0) - (b.totalCents || 0));
  } else if (sortBy === 'order_number') {
    sorted.sort((a, b) => String(a.orderNumber || 'zzz').localeCompare(String(b.orderNumber || 'zzz'), 'pt-BR', { numeric: true }));
  } else {
    sorted.sort((a, b) => (b.secondsOfDay || 0) - (a.secondsOfDay || 0));
  }

  return sorted;
}

/**
 * Localiza lançamentos do PDV correspondentes a um pedido, mesa (ex.: M090 / 071) ou código de auditoria.
 */
export function findMatchingPdvOperationsForAudit({
  systemItems = [],
  orderNumber = '',
  table = '',
  extraTables = [],
  moduleHint = '',
  timeStr = ''
} = {}) {
  const list = Array.isArray(systemItems) ? systemItems : [];
  if (list.length === 0) return [];

  const normOrder = normalizeOrderNumber(orderNumber);
  const tableCandidates = new Set(
    [table, ...extraTables]
      .map((t) => {
        const s = String(t || '').trim();
        const mPrefix = s.match(/^M0*(\d+)$/i);
        return normalizeOrderNumber(mPrefix ? mPrefix[1] : s);
      })
      .filter(Boolean)
  );
  const mHintPrefix = String(moduleHint || '').trim().match(/^M0*(\d+)$/i);
  if (mHintPrefix) {
    tableCandidates.add(normalizeOrderNumber(mHintPrefix[1]));
  }
  const normalizedMod = mHintPrefix ? 'MESA' : normalizeOrderModule(moduleHint || '');

  const scored = [];
  for (const item of list) {
    if (!item) continue;
    const itemOrder = normalizeOrderNumber(item.referenceCode || item.metadata?.orderDetail?.orderNumber || '');
    const itemMod = normalizeOrderModule(
      item.metadata?.modulo || item.metadata?.module || item.metadata?.orderDetail?.module || '',
      item.metadata?.origem || '',
      item.terminalName || ''
    );
    let score = 0;

    if (normOrder && itemOrder && itemOrder === normOrder) {
      score += 100;
    }
    if (tableCandidates.size > 0 && itemOrder && tableCandidates.has(itemOrder)) {
      if (!normalizedMod || normalizedMod === 'OUTRO' || itemMod === normalizedMod || itemMod === 'OUTRO') {
        score += 80;
      } else {
        score += 20;
      }
    }
    if (score > 0 && timeStr && item.timeStr) {
      if (item.timeStr.slice(0, 5) === String(timeStr).slice(0, 5)) score += 15;
    }
    if (score > 0) {
      scored.push({ item, score });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.item);
}
