import * as XLSX from 'xlsx';
import { parseMoneyToCents, parseCashDateTime } from './cashFileParsers.mjs';
import { normalizeCatalogUnit, normalizeProductNameForMatch } from './cashProductCatalogEngine.mjs';

const XLSXLib = (XLSX?.read && XLSX?.SSF && XLSX?.utils) ? XLSX : (Reflect.get(XLSX, 'default') || XLSX);

function stripAccentsUpper(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function parseLocaleNumber(val) {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  let str = String(val).trim();
  if (!str) return 0;
  str = str.replace(/[^0-9.,-]/g, '');
  if (!str || str === '-') return 0;
  const lastComma = str.lastIndexOf(',');
  const lastDot = str.lastIndexOf('.');
  if (lastComma !== -1 && lastDot !== -1) {
    str = lastComma > lastDot ? str.replace(/\./g, '').replace(',', '.') : str.replace(/,/g, '');
  } else if (lastComma !== -1) {
    str = str.replace(',', '.');
  }
  const n = Number.parseFloat(str);
  return Number.isFinite(n) ? n : 0;
}

function parseMinMaxCell(raw) {
  const s = String(raw || '').trim();
  if (!s || !s.includes('/')) return { minStockQty: 0, maxStockQty: 0 };
  const [minPart, maxPart] = s.split('/');
  return {
    minStockQty: Math.max(0, parseLocaleNumber(minPart)),
    maxStockQty: Math.max(0, parseLocaleNumber(maxPart))
  };
}

function parsePeriodRangeFromText(text) {
  const matches = [...String(text || '').matchAll(/(\d{2}\/\d{2}\/\d{4})/g)];
  if (matches.length >= 2) {
    const start = parseCashDateTime(matches[0][1]).dateStr;
    const end = parseCashDateTime(matches[1][1]).dateStr;
    return { periodStart: start, periodEnd: end };
  }
  if (matches.length === 1) {
    const dt = parseCashDateTime(matches[0][1]).dateStr;
    return { periodStart: dt, periodEnd: dt };
  }
  return { periodStart: '', periodEnd: '' };
}

function buildColumnIndexMap(row) {
  const map = new Map();
  (Array.isArray(row) ? row : []).forEach((cell, idx) => {
    const k = stripAccentsUpper(cell);
    if (k && !map.has(k)) map.set(k, idx);
  });
  return map;
}

function findCol(colMap, ...candidates) {
  for (const cand of candidates) {
    const target = stripAccentsUpper(cand);
    if (colMap.has(target)) return colMap.get(target);
    for (const [k, idx] of colMap.entries()) {
      if (k.includes(target)) return idx;
    }
  }
  return -1;
}

/**
 * Detecta automaticamente o tipo de planilha de estoque/CMV/lista de compras.
 */
export function detectInventoryExcelType(rawMatrix, fileName = '') {
  const rows = Array.isArray(rawMatrix) ? rawMatrix : [];
  const headText = rows
    .slice(0, 10)
    .flat()
    .map((c) => stripAccentsUpper(c))
    .filter(Boolean)
    .join(' | ');

  if (
    headText.includes('ESTOQUE INICIAL') &&
    headText.includes('ESTOQUE FINAL') &&
    (headText.includes('ITENS DE ESTOQUE') || headText.includes('CMV'))
  ) {
    return 'inventory_cmv';
  }

  if (
    headText.includes('LISTA DE COMPRAS') ||
    (headText.includes('FORNECEDOR') &&
      (headText.includes('COMPRAR') || headText.includes('MONTANTE') || headText.includes('MIN / MAX')))
  ) {
    return 'purchase_list';
  }

  const fnameUpper = stripAccentsUpper(fileName);
  if (fnameUpper.includes('CMV')) return 'inventory_cmv';
  if (fnameUpper.includes('COMPRA')) return 'purchase_list';
  return 'unknown';
}

function parseInventoryCmvMatrix(rawMatrix, fmtMatrix) {
  let periodStart = '';
  let periodEnd = '';
  let reportedCmvCents = 0;
  let reportedCmvPercent = 0;
  let reportedRevenueCents = 0;
  let reportedInitialTotalCents = 0;
  let reportedPurchasesTotalCents = 0;
  let reportedFinalTotalCents = 0;
  let headerIdx = -1;

  for (let r = 0; r < Math.min(10, rawMatrix.length); r++) {
    const raw = rawMatrix[r] || [];
    const fmt = fmtMatrix[r] || raw;
    for (let c = 0; c < raw.length; c++) {
      const label = stripAccentsUpper(fmt[c] ?? raw[c]);
      if (!label) continue;
      if (label.includes('PERIODO:')) {
        const range = parsePeriodRangeFromText(fmt[c] ?? raw[c]);
        if (range.periodStart) periodStart = range.periodStart;
        if (range.periodEnd) periodEnd = range.periodEnd;
      } else if (label === 'CMV (R$)' && c + 1 < raw.length) {
        reportedCmvCents = parseMoneyToCents(raw[c + 1]);
      } else if (label === 'CMV (%)' && c + 1 < raw.length) {
        reportedCmvPercent = parseLocaleNumber(raw[c + 1]);
      } else if (label.includes('FATURAMENTO') && c + 1 < raw.length) {
        reportedRevenueCents = parseMoneyToCents(raw[c + 1]);
      }
    }
    const rowJoined = raw.map((x) => stripAccentsUpper(x)).join('|');
    if (rowJoined.includes('ITENS DE ESTOQUE') && rowJoined.includes('ESTOQUE INICIAL')) {
      headerIdx = r;
      // Linha imediatamente acima geralmente traz os totais
      if (r > 0) {
        const prev = rawMatrix[r - 1] || [];
        const totalCols = [];
        for (let c = 0; c < prev.length - 1; c++) {
          if (stripAccentsUpper(prev[c]) === 'TOTAL:') {
            totalCols.push(parseMoneyToCents(prev[c + 1]));
          }
        }
        if (totalCols.length >= 3) {
          reportedInitialTotalCents = totalCols[0];
          reportedPurchasesTotalCents = totalCols[1];
          reportedFinalTotalCents = totalCols[2];
        }
      }
      break;
    }
  }

  if (headerIdx === -1) {
    return { ok: false, errorMessage: 'Cabecalho de CMV (ITENS DE ESTOQUE / ESTOQUE INICIAL) nao encontrado.' };
  }

  const headerRow = rawMatrix[headerIdx] || [];
  const subHeaderRow = rawMatrix[headerIdx + 1] || [];
  const colMap = buildColumnIndexMap(headerRow);
  const colTipo = findCol(colMap, 'TIPO');
  const colItem = findCol(colMap, 'ITENS DE ESTOQUE', 'DESCRICAO', 'PRODUTO');
  const colCat = findCol(colMap, 'CATEGORIA', 'GRUPO');
  const colUnit = findCol(colMap, 'UN. MEDIDA', 'UNIDADE', 'UN');
  const colPrice = findCol(colMap, 'PRECO', 'CUSTO');
  const colInitBase = findCol(colMap, 'ESTOQUE INICIAL');
  const colPurBase = findCol(colMap, 'COMPRAS');
  const colEndBase = findCol(colMap, 'ESTOQUE FINAL');

  const resolveSubCols = (baseIdx) => {
    if (baseIdx === -1) return { qtyIdx: -1, valIdx: -1 };
    const subA = stripAccentsUpper(subHeaderRow[baseIdx]);
    const subB = stripAccentsUpper(subHeaderRow[baseIdx + 1]);
    if (subA.includes('QTD') && subB.includes('VALOR')) {
      return { qtyIdx: baseIdx, valIdx: baseIdx + 1 };
    }
    return { qtyIdx: baseIdx, valIdx: baseIdx + 1 };
  };

  const initCols = resolveSubCols(colInitBase);
  const purCols = resolveSubCols(colPurBase);
  const endCols = resolveSubCols(colEndBase);
  const startDataRow = stripAccentsUpper(subHeaderRow.join('')).includes('QTD') ? headerIdx + 2 : headerIdx + 1;

  const items = [];
  const anomalies = [];
  let sumInitialCents = 0;
  let sumPurchasesCents = 0;
  let sumFinalCents = 0;
  let adjustedInitialCents = 0;
  let adjustedPurchasesCents = 0;
  let adjustedFinalCents = 0;
  let excludedOutliersCount = 0;

  for (let r = startDataRow; r < rawMatrix.length; r++) {
    const raw = rawMatrix[r] || [];
    const fmt = fmtMatrix[r] || raw;
    const name = colItem !== -1 ? String(fmt[colItem] ?? raw[colItem] ?? '').trim() : '';
    if (!name || /^total$/i.test(name)) continue;

    const itemType = colTipo !== -1 ? String(fmt[colTipo] ?? 'M. PRIMA').trim().toUpperCase() : 'M. PRIMA';
    const category = colCat !== -1 ? String(fmt[colCat] ?? '').trim() : '';
    const rawUnit = colUnit !== -1 ? String(fmt[colUnit] ?? 'UN').trim() : 'UN';
    const unit = normalizeCatalogUnit(rawUnit);
    const unitPriceCents = colPrice !== -1 ? parseMoneyToCents(raw[colPrice]) : 0;

    const initialQty = initCols.qtyIdx !== -1 ? parseLocaleNumber(raw[initCols.qtyIdx]) : 0;
    const initialValueCents = initCols.valIdx !== -1 ? parseMoneyToCents(raw[initCols.valIdx]) : 0;
    const purchasesQty = purCols.qtyIdx !== -1 ? parseLocaleNumber(raw[purCols.qtyIdx]) : 0;
    const purchasesValueCents = purCols.valIdx !== -1 ? parseMoneyToCents(raw[purCols.valIdx]) : 0;
    const finalQty = endCols.qtyIdx !== -1 ? parseLocaleNumber(raw[endCols.qtyIdx]) : 0;
    const finalValueCents = endCols.valIdx !== -1 ? parseMoneyToCents(raw[endCols.valIdx]) : 0;

    const itemCmvCents = initialValueCents + purchasesValueCents - finalValueCents;
    const anomalyReasons = [];
    let excludeFromAdjustedCmv = false;

    if (unitPriceCents >= 100000) {
      anomalyReasons.push(`Preco unitario extremo: R$ ${(unitPriceCents / 100).toFixed(2)}`);
      excludeFromAdjustedCmv = true;
      anomalies.push({
        rowIndex: r + 1,
        code: 'PRICE_OUTLIER',
        severity: 'critical',
        itemName: name,
        unit,
        unitPriceCents,
        impactCents: itemCmvCents,
        excludeFromAdjustedCmv: true,
        message: `Preco unitario anomalo (R$ ${(unitPriceCents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}/${unit}) distorce o CMV em R$ ${(itemCmvCents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}.`
      });
    } else if (
      Math.abs(itemCmvCents) >= 1000000 ||
      (reportedRevenueCents > 0 && Math.abs(itemCmvCents) > reportedRevenueCents * 0.45)
    ) {
      anomalyReasons.push(`Impacto extremo de CMV no item: R$ ${(itemCmvCents / 100).toFixed(2)}`);
      excludeFromAdjustedCmv = true;
      anomalies.push({
        rowIndex: r + 1,
        code: 'EXTREME_CMV_DISTORTION',
        severity: 'critical',
        itemName: name,
        unit,
        unitPriceCents,
        impactCents: itemCmvCents,
        excludeFromAdjustedCmv: true,
        message: `Variacao de estoque extrema (${initialQty} -> ${finalQty} ${unit}, impacto R$ ${(itemCmvCents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}) sugere erro de contagem ou unidade.`
      });
    } else if (itemCmvCents < -50000) {
      anomalyReasons.push(`CMV negativo no item: R$ ${(itemCmvCents / 100).toFixed(2)}`);
      anomalies.push({
        rowIndex: r + 1,
        code: 'NEGATIVE_CMV_UNEXPLAINED',
        severity: 'warning',
        itemName: name,
        unit,
        unitPriceCents,
        impactCents: itemCmvCents,
        excludeFromAdjustedCmv: false,
        message: `Estoque final (R$ ${(finalValueCents / 100).toFixed(2)}) supera inicial + compras sem entrada correspondente.`
      });
    }

    if (purchasesQty > 0 && purchasesValueCents > 0 && unitPriceCents > 0) {
      const impliedPurUnitCents = Math.round(purchasesValueCents / purchasesQty);
      const ratio = Math.max(impliedPurUnitCents, unitPriceCents) / Math.max(1, Math.min(impliedPurUnitCents, unitPriceCents));
      if (ratio >= 3 && Math.abs(impliedPurUnitCents - unitPriceCents) >= 500) {
        anomalyReasons.push(`Divergencia compra vs preco unitario`);
        if (!excludeFromAdjustedCmv) {
          anomalies.push({
            rowIndex: r + 1,
            code: 'PURCHASE_UNIT_MISMATCH',
            severity: 'warning',
            itemName: name,
            unit,
            unitPriceCents,
            impactCents: purchasesValueCents,
            excludeFromAdjustedCmv: false,
            message: `Compra de ${purchasesQty} a R$ ${(impliedPurUnitCents / 100).toFixed(2)} diverge do preco base R$ ${(unitPriceCents / 100).toFixed(2)} (provavel compra em CX/PCT vs contagem em ${unit}).`
          });
        }
      }
    }

    sumInitialCents += initialValueCents;
    sumPurchasesCents += purchasesValueCents;
    sumFinalCents += finalValueCents;

    if (excludeFromAdjustedCmv) {
      excludedOutliersCount += 1;
    } else {
      adjustedInitialCents += initialValueCents;
      adjustedPurchasesCents += purchasesValueCents;
      adjustedFinalCents += finalValueCents;
    }

    items.push({
      rowIndex: r + 1,
      itemType,
      name,
      normalizedName: normalizeProductNameForMatch(name),
      category,
      unit,
      rawUnit,
      unitPriceCents,
      initialQty,
      initialValueCents,
      purchasesQty,
      purchasesValueCents,
      finalQty,
      finalValueCents,
      itemCmvCents,
      netQtyDelta: Number((initialQty + purchasesQty - finalQty).toFixed(4)),
      isOutlier: anomalyReasons.length > 0,
      excludeFromAdjustedCmv,
      anomalyReasons
    });
  }

  const cmvGrossCents = sumInitialCents + sumPurchasesCents - sumFinalCents;
  const cmvAdjustedCents = adjustedInitialCents + adjustedPurchasesCents - adjustedFinalCents;
  const cmvPercentGross =
    reportedRevenueCents > 0 ? Number(((cmvGrossCents / reportedRevenueCents) * 100).toFixed(2)) : reportedCmvPercent;
  const cmvPercentAdjusted =
    reportedRevenueCents > 0 ? Number(((cmvAdjustedCents / reportedRevenueCents) * 100).toFixed(2)) : 0;

  return {
    ok: true,
    reportType: 'inventory_cmv',
    periodStart,
    periodEnd,
    referenceDate: periodEnd || periodStart,
    summary: {
      totalItems: items.length,
      revenueCents: reportedRevenueCents,
      reportedCmvCents,
      reportedCmvPercent,
      reportedInitialTotalCents,
      reportedPurchasesTotalCents,
      reportedFinalTotalCents,
      initialTotalCents: sumInitialCents,
      purchasesTotalCents: sumPurchasesCents,
      finalTotalCents: sumFinalCents,
      adjustedInitialTotalCents: adjustedInitialCents,
      adjustedPurchasesTotalCents: adjustedPurchasesCents,
      adjustedFinalTotalCents: adjustedFinalCents,
      cmvGrossCents,
      cmvAdjustedCents,
      cmvPercentGross,
      cmvPercentAdjusted,
      excludedOutliersCount,
      anomaliesCount: anomalies.length,
      criticalAnomaliesCount: anomalies.filter((a) => a.severity === 'critical').length
    },
    anomalies,
    items
  };
}

function parsePurchaseListMatrix(rawMatrix, fmtMatrix) {
  let referenceDate = '';
  let reportedStockTotalCents = 0;
  let reportedPurchaseBudgetCents = 0;
  let budgetVarianceCents = 0;
  let headerIdx = -1;

  for (let r = 0; r < Math.min(12, rawMatrix.length); r++) {
    const raw = rawMatrix[r] || [];
    const fmt = fmtMatrix[r] || raw;
    for (let c = 0; c < raw.length; c++) {
      const cellStr = stripAccentsUpper(fmt[c] ?? raw[c]);
      if (cellStr.includes('LISTA DE COMPRAS')) {
        for (let k = c + 1; k < raw.length; k++) {
          if (raw[k] !== '' && raw[k] !== null && raw[k] !== undefined) {
            const dt = parseCashDateTime(raw[k]);
            if (dt.dateStr) {
              referenceDate = dt.dateStr;
              break;
            }
          }
        }
      } else if (cellStr === 'ESTOQUE ATUAL' && c + 1 < raw.length) {
        reportedStockTotalCents = parseMoneyToCents(raw[c + 1]);
      } else if (cellStr.includes('CUSTO TOTAL DE COMPRAS') && c + 1 < raw.length) {
        reportedPurchaseBudgetCents = parseMoneyToCents(raw[c + 1]);
      } else if (cellStr.includes('ORCAMENTO DE') && c + 1 < raw.length) {
        budgetVarianceCents = parseMoneyToCents(raw[c + 1]);
      }
    }
    const rowJoined = raw.map((x) => stripAccentsUpper(x)).join('|');
    if (rowJoined.includes('DESCRICAO') && rowJoined.includes('FORNECEDOR')) {
      headerIdx = r;
      break;
    }
  }

  if (headerIdx === -1) {
    return { ok: false, errorMessage: 'Cabecalho de Lista de Compras (DESCRICAO / FORNECEDOR) nao encontrado.' };
  }

  const headerRow = rawMatrix[headerIdx] || [];
  const headerFmtRow = fmtMatrix[headerIdx] || headerRow;
  const colMap = buildColumnIndexMap(headerRow);
  const colDesc = findCol(colMap, 'DESCRICAO', 'PRODUTO');
  const colSup = findCol(colMap, 'FORNECEDOR');
  const colCost = findCol(colMap, 'CUSTO', 'PRECO');
  const colBuy = findCol(colMap, 'COMPRAR');
  const colAmount = findCol(colMap, 'MONTANTE', 'VALOR');
  const colGroup = findCol(colMap, 'GRUPO', 'CATEGORIA');
  const colCounted = findCol(colMap, 'CONTADO');
  const colMinMax = findCol(colMap, 'MIN / MAX', 'MIN/MAX');
  const colDiff = findCol(colMap, 'DIFERENCA');

  // Detecta coluna de data anterior (ex.: "05/12") entre Contado e Min/Max
  let colPrevCount = -1;
  let previousCountDate = '';
  for (let c = 0; c < headerRow.length; c++) {
    const lbl = String(headerFmtRow[c] ?? headerRow[c] ?? '').trim();
    const dm = lbl.match(/^(\d{2})\/(\d{2})(?:\/(\d{2,4}))?$/);
    if (dm) {
      colPrevCount = c;
      const year = dm[3] ? (dm[3].length === 2 ? `20${dm[3]}` : dm[3]) : (referenceDate.slice(0, 4) || String(new Date().getFullYear()));
      previousCountDate = `${year}-${dm[2]}-${dm[1]}`;
      break;
    }
  }

  const items = [];
  const anomalies = [];
  let sumStockValueCents = 0;
  let adjustedStockValueCents = 0;
  let belowMinStockCount = 0;
  let excludedOutliersCount = 0;

  for (let r = headerIdx + 1; r < rawMatrix.length; r++) {
    const raw = rawMatrix[r] || [];
    const fmt = fmtMatrix[r] || raw;
    const name = colDesc !== -1 ? String(fmt[colDesc] ?? raw[colDesc] ?? '').trim() : '';
    if (!name || /^total$/i.test(name)) continue;

    const supplierName = colSup !== -1 ? String(fmt[colSup] ?? '').trim() : '';
    const unitPriceCents = colCost !== -1 ? parseMoneyToCents(raw[colCost]) : 0;
    const buyQty = colBuy !== -1 ? parseLocaleNumber(raw[colBuy]) : 0;
    const stockValueCents = colAmount !== -1 ? parseMoneyToCents(raw[colAmount]) : 0;
    const category = colGroup !== -1 ? String(fmt[colGroup] ?? '').trim() : '';
    const countedQty = colCounted !== -1 ? parseLocaleNumber(raw[colCounted]) : 0;
    const previousCountQty = colPrevCount !== -1 ? parseLocaleNumber(raw[colPrevCount]) : 0;
    const { minStockQty, maxStockQty } = colMinMax !== -1 ? parseMinMaxCell(fmt[colMinMax] ?? raw[colMinMax]) : { minStockQty: 0, maxStockQty: 0 };
    const diffQty = colDiff !== -1 ? parseLocaleNumber(raw[colDiff]) : 0;

    if (minStockQty > 0 && countedQty < minStockQty) belowMinStockCount += 1;

    const anomalyReasons = [];
    let excludeFromAdjusted = false;
    if (unitPriceCents >= 100000) {
      anomalyReasons.push(`Custo unitario extremo: R$ ${(unitPriceCents / 100).toFixed(2)}`);
      excludeFromAdjusted = true;
      anomalies.push({
        rowIndex: r + 1,
        code: 'PRICE_OUTLIER',
        severity: 'critical',
        itemName: name,
        unit: 'UN',
        unitPriceCents,
        impactCents: stockValueCents,
        excludeFromAdjustedCmv: true,
        message: `Custo unitario anomalo (R$ ${(unitPriceCents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}) infla o montante para R$ ${(stockValueCents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}.`
      });
    } else if (Math.abs(diffQty) >= 500) {
      anomalyReasons.push(`Diferenca extrema na contagem: ${diffQty}`);
      anomalies.push({
        rowIndex: r + 1,
        code: 'MASSIVE_DIFF_ANOMALY',
        severity: 'warning',
        itemName: name,
        unit: 'UN',
        unitPriceCents,
        impactCents: Math.round(Math.abs(diffQty) * unitPriceCents),
        excludeFromAdjustedCmv: false,
        message: `Diferenca de contagem anormal (${diffQty}) entre periodo anterior e atual.`
      });
    }

    sumStockValueCents += stockValueCents;
    if (excludeFromAdjusted) excludedOutliersCount += 1;
    else adjustedStockValueCents += stockValueCents;

    items.push({
      rowIndex: r + 1,
      itemType: 'ESTOQUE',
      name,
      normalizedName: normalizeProductNameForMatch(name),
      supplierName,
      category,
      unit: 'UN',
      unitPriceCents,
      buyQty,
      stockValueCents,
      countedQty,
      previousCountQty,
      minStockQty,
      maxStockQty,
      diffQty,
      isOutlier: anomalyReasons.length > 0,
      excludeFromAdjustedCmv: excludeFromAdjusted,
      anomalyReasons
    });
  }

  return {
    ok: true,
    reportType: 'purchase_list',
    periodStart: previousCountDate || referenceDate,
    periodEnd: referenceDate,
    referenceDate,
    summary: {
      totalItems: items.length,
      reportedStockTotalCents,
      reportedPurchaseBudgetCents,
      budgetVarianceCents,
      stockValueGrossCents: sumStockValueCents,
      stockValueAdjustedCents: adjustedStockValueCents,
      belowMinStockCount,
      needsPurchaseCount: items.filter((i) => i.buyQty > 0).length,
      excludedOutliersCount,
      anomaliesCount: anomalies.length,
      criticalAnomaliesCount: anomalies.filter((a) => a.severity === 'critical').length
    },
    anomalies,
    items
  };
}

/**
 * Faz o parsing de planilhas Excel (.xlsx/.xls) de CMV ou Lista de Compras.
 */
export function parseInventoryExcelBuffer(buffer, fileName = '') {
  try {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || []);
    if (!bytes.length) {
      return { ok: false, errorMessage: 'Buffer Excel vazio.', reportType: 'unknown', periodStart: '', periodEnd: '', referenceDate: '', summary: {}, anomalies: [], items: [] };
    }
    const safeBytes = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
    const wb = XLSXLib.read(safeBytes, { type: 'array' });

    for (const sheetName of wb.SheetNames || []) {
      const sheet = wb.Sheets[sheetName];
      if (!sheet) continue;
      const rawMatrix = XLSXLib.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: true });
      const fmtMatrix = XLSXLib.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false });
      const reportType = detectInventoryExcelType(rawMatrix, fileName);

      if (reportType === 'inventory_cmv') {
        const res = parseInventoryCmvMatrix(rawMatrix, fmtMatrix);
        if (res.ok) return { ...res, sheetName, fileName };
      } else if (reportType === 'purchase_list') {
        const res = parsePurchaseListMatrix(rawMatrix, fmtMatrix);
        if (res.ok) return { ...res, sheetName, fileName };
      }
    }

    return {
      ok: false,
      errorMessage: `Layout de planilha de estoque/CMV nao reconhecido${fileName ? ` (${fileName})` : ''}.`,
      reportType: 'unknown',
      periodStart: '',
      periodEnd: '',
      referenceDate: '',
      summary: {},
      anomalies: [],
      items: []
    };
  } catch (err) {
    return {
      ok: false,
      errorMessage: err?.message || 'Erro ao ler planilha Excel de estoque/CMV.',
      reportType: 'unknown',
      periodStart: '',
      periodEnd: '',
      referenceDate: '',
      summary: {},
      anomalies: [],
      items: []
    };
  }
}

/**
 * Calcula o resumo consolidado de CMV do periodo cruzando contagem, compras NF-e e faturamento.
 */
export function calculatePeriodCmvSummary({
  inventorySnapshot = null,
  nfePurchasesCents = 0,
  revenueCents = 0,
  useAdjusted = true
} = {}) {
  const snapSummary = inventorySnapshot?.summary || {};
  const periodStart = inventorySnapshot?.periodStart || inventorySnapshot?.period_start || '';
  const periodEnd = inventorySnapshot?.periodEnd || inventorySnapshot?.period_end || '';
  const referenceDate = inventorySnapshot?.referenceDate || inventorySnapshot?.reference_date || periodEnd || periodStart;

  const snapRevenueCents = Number(snapSummary.revenueCents ?? inventorySnapshot?.revenue_cents ?? 0) || 0;
  const effectiveRevenueCents = Math.round(Number(revenueCents || 0)) > 0 ? Math.round(Number(revenueCents)) : snapRevenueCents;
  const nfeCents = Math.max(0, Math.round(Number(nfePurchasesCents || 0) || 0));

  const initialGrossCents = Number(snapSummary.initialTotalCents ?? 0) || 0;
  const purchasesGrossCents = Number(snapSummary.purchasesTotalCents ?? 0) || 0;
  const finalGrossCents = Number(snapSummary.finalTotalCents ?? snapSummary.stockValueGrossCents ?? 0) || 0;

  const initialAdjCents =
    snapSummary.adjustedInitialTotalCents !== undefined ? Number(snapSummary.adjustedInitialTotalCents) : initialGrossCents;
  const purchasesAdjCents =
    snapSummary.adjustedPurchasesTotalCents !== undefined ? Number(snapSummary.adjustedPurchasesTotalCents) : purchasesGrossCents;
  const finalAdjCents =
    snapSummary.adjustedFinalTotalCents !== undefined
      ? Number(snapSummary.adjustedFinalTotalCents)
      : Number(snapSummary.stockValueAdjustedCents ?? finalGrossCents);

  const usedInitialCents = useAdjusted ? initialAdjCents : initialGrossCents;
  const sheetPurchasesCents = useAdjusted ? purchasesAdjCents : purchasesGrossCents;
  const usedFinalCents = useAdjusted ? finalAdjCents : finalGrossCents;

  const cmvGrossCents =
    snapSummary.cmvGrossCents !== undefined
      ? Number(snapSummary.cmvGrossCents)
      : Number(inventorySnapshot?.cmv_gross_cents ?? (initialGrossCents + purchasesGrossCents - finalGrossCents));

  const cmvAdjustedCents =
    snapSummary.cmvAdjustedCents !== undefined
      ? Number(snapSummary.cmvAdjustedCents)
      : Number(inventorySnapshot?.cmv_adjusted_cents ?? (initialAdjCents + purchasesAdjCents - finalAdjCents));

  let effectivePurchasesCents = sheetPurchasesCents;
  let cmvUsedCents = useAdjusted ? cmvAdjustedCents : cmvGrossCents;

  if (!inventorySnapshot) {
    effectivePurchasesCents = nfeCents;
    cmvUsedCents = nfeCents;
  } else if (nfeCents > 0) {
    effectivePurchasesCents = nfeCents;
    cmvUsedCents = usedInitialCents + nfeCents - usedFinalCents;
  }

  const cmvPercent =
    effectiveRevenueCents > 0 ? Number(((cmvUsedCents / effectiveRevenueCents) * 100).toFixed(2)) : 0;
  const grossMarginCents = effectiveRevenueCents > 0 ? effectiveRevenueCents - cmvUsedCents : 0;
  const grossMarginPercent =
    effectiveRevenueCents > 0 ? Number(((grossMarginCents / effectiveRevenueCents) * 100).toFixed(2)) : 0;

  let status = 'healthy';
  if (effectiveRevenueCents <= 0) status = 'no_revenue';
  else if (cmvUsedCents < 0 || cmvPercent > 50) status = 'distortion_detected';
  else if (cmvPercent > 36) status = 'critical';
  else if (cmvPercent > 32) status = 'attention';

  return {
    ok: true,
    periodStart,
    periodEnd,
    referenceDate,
    revenueCents: effectiveRevenueCents,
    initialStockCents: usedInitialCents,
    purchasesCents: effectivePurchasesCents,
    sheetPurchasesCents,
    nfePurchasesCents: nfeCents,
    finalStockCents: usedFinalCents,
    cmvGrossCents,
    cmvAdjustedCents,
    cmvUsedCents,
    cmvPercent,
    grossMarginCents,
    grossMarginPercent,
    useAdjusted: Boolean(useAdjusted),
    anomaliesCount: Number(snapSummary.anomaliesCount ?? inventorySnapshot?.anomalies_count ?? 0) || 0,
    criticalAnomaliesCount: Number(snapSummary.criticalAnomaliesCount ?? 0) || 0,
    excludedOutliersCount: Number(snapSummary.excludedOutliersCount ?? 0) || 0,
    status
  };
}
