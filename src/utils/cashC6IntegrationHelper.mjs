/**
 * Helpers puros e determinísticos da integração C6 Bank (mTLS BaaS) + PayGo / C6 Pay EDI & Chargebacks.
 *
 * Responsabilidades:
 * 1. Cálculo de janela inteligente D+0..D+1 útil para o botão 1-clique "C6-Rel" (`resolveC6RelSyncDateWindow`),
 *    cobrindo vendas/PIX do dia do caixa e a liquidação `PAYGO` + virada de madrugada do próximo dia útil.
 * 2. Detecção e parsing completo de arquivos EDI de Conciliação e Chargebacks da PayGo / C6 Pay:
 *    - JSON EDI V2 (`paygodev.readme.io/docs/introducao-edi` e `chargeback`: `c6-pay.sales`, `settlements.sales`,
 *      `settlements.chargebacks`, `settlements.refunds`, `settlements.adjusts`, e `/reconciliation/v2/transactions`)
 *    - EDI Posicional / Delimitado (`A0` header, `L0` lote, `CV` / `RV` vendas, `CB` chargeback,
 *      `CC` cancelamento, `AJ` ajuste a débito, `T9` / `A9` trailer)
 *    - Planilhas / CSVs de EDI & Chargebacks PayGo / C6 Pay
 * 3. Conversão sem duplicidade dos payloads `/api/v1/cash-reconciliation/c6/sync` (e `fetchC6BankReports`)
 *    para `UploadedCashFileItem[]` (Conferência Caixa) e `StoredSettlementOfxFile` + alertas/resoluções de
 *    Chargeback (Conciliação de Recebimentos no Banco).
 */

import {
  DEFAULT_FORMULA_CONFIG,
  classifyOfxCredit,
  normalizeAsciiUpper
} from './cashFormulaRules.mjs';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const FIXED_BR_HOLIDAYS_MMDD = Object.freeze([
  '01-01', // Confraternização Universal
  '04-21', // Tiradentes
  '05-01', // Dia do Trabalhador
  '09-07', // Independência do Brasil
  '10-12', // Nossa Senhora Aparecida
  '11-02', // Finados
  '11-15', // Proclamação da República
  '11-20', // Consciência Negra
  '12-25'  // Natal
]);

const FIXED_BR_HOLIDAYS_SET = new Set(FIXED_BR_HOLIDAYS_MMDD);

export const PAYGO_CHARGEBACK_REASON_LABELS = Object.freeze({
  '10.1': 'Fraude EMV Chip Liability Shift',
  '10.2': 'Fraude EMV Sem PIN',
  '10.3': 'Fraude Cartão Presente',
  '10.4': 'Fraude Cartão Não Presente / Contestação do Portador',
  '10.5': 'Monitoramento de Fraude Visa',
  '11.1': ' Boletim de Recuperação de Cartão',
  '11.2': 'Transação Recusada',
  '11.3': 'Transação Sem Autorização',
  '12.1': 'Apresentação Fora do Prazo',
  '12.5': 'Valor Incorreto Processado',
  '12.6': 'Processamento Duplicado / Pago por Outro Meio',
  '13.1': 'Mercadoria ou Serviço Não Recebido',
  '13.2': 'Recorrência Cancelada',
  '13.3': 'Mercadoria ou Serviço com Defeito / Divergente',
  '13.6': 'Crédito Não Processado',
  '13.7': 'Mercadoria / Serviço Cancelado',
  '30': 'Serviço Não Prestado / Mercadoria Não Recebida',
  '37': 'Transação Não Reconhecida pelo Portador (Fraude)',
  '53': 'Mercadoria / Serviço em Desacordo',
  '60': 'Cancelamento / Crédito Não Processado',
  '81': 'Fraude Ambiente Presencial (Chip)',
  '82': 'Transação Duplicada',
  '83': 'Fraude Ambiente Cartão Não Presente',
  '4808': 'Transação Não Autorizada (Mastercard)',
  '4834': 'Duplicidade ou Pagamento por Outro Meio (Mastercard)',
  '4837': 'Transação Não Reconhecida pelo Portador / Fraude (Mastercard)',
  '4853': 'Desacordo Comercial do Portador (Mastercard)',
  '4855': 'Mercadoria ou Serviço Não Entregue (Mastercard)',
  '4860': 'Crédito / Estorno Não Processado (Mastercard)',
  '4863': 'Portador Não Reconhece a Compra (Mastercard)',
  PIX_DEV: 'Devolução PIX no Extrato / BaaS C6',
  CANCEL: 'Cancelamento / Estorno de Venda',
  AJ_DEB: 'Ajuste Financeiro a Débito'
});

function pad2(n) {
  return String(n).padStart(2, '0');
}

function getLocalTodayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function addDaysIsoC6(isoDate, deltaDays) {
  const m = String(isoDate || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(deltaDays || 0)));
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

export function isBusinessDayC6(dateIso) {
  const clean = String(dateIso || '').trim();
  if (!ISO_DATE_RE.test(clean)) return false;
  const dt = new Date(`${clean}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return false;
  const dow = dt.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const mmdd = clean.slice(5, 10);
  return !FIXED_BR_HOLIDAYS_SET.has(mmdd);
}

export function nextBusinessDayIso(dateIso) {
  const clean = String(dateIso || '').trim();
  if (!ISO_DATE_RE.test(clean)) return '';
  let candidate = addDaysIsoC6(clean, 1);
  let safety = 0;
  while (candidate && !isBusinessDayC6(candidate) && safety < 15) {
    candidate = addDaysIsoC6(candidate, 1);
    safety += 1;
  }
  return candidate;
}

/**
 * Calcula a janela automática `[startDate, endDate]` para o botão de 1 clique "C6-Rel" na Conferência de Caixa:
 * - `startDate = referenceDateIso` (vendas C6 Pay e PIX recebidos em D+0)
 * - `endDate = nextBusinessDayIso(referenceDateIso)` (liquidação D+1 útil `PAYGO` + PIX de madrugada D+1,
 *   rolando automaticamente Sex/Sáb/Dom e feriados fixos para o próximo dia útil).
 */
export function resolveC6RelSyncDateWindow(referenceDateIso, fallbackTodayIso = '') {
  const cleanRef = String(referenceDateIso || '').trim();
  const cleanFallback = String(fallbackTodayIso || '').trim();
  const startDate = ISO_DATE_RE.test(cleanRef)
    ? cleanRef
    : ISO_DATE_RE.test(cleanFallback)
      ? cleanFallback
      : getLocalTodayIso();
  const endDate = nextBusinessDayIso(startDate) || addDaysIsoC6(startDate, 1) || startDate;
  return {
    startDate,
    endDate,
    referenceDate: startDate,
    expectedSettlementDate: endDate
  };
}

/**
 * Normaliza o intervalo `[startDate, endDate]` selecionado na tela de Conciliação de Recebimentos no Banco,
 * estendendo opcionalmente `endDate` até o próximo dia útil da última venda quando `includeDPlus1Grace` = true.
 */
export function resolveC6BankSettlementRange(startDateIso, endDateIso, fallbackTodayIso = '') {
  const today = ISO_DATE_RE.test(String(fallbackTodayIso || '').trim())
    ? String(fallbackTodayIso).trim()
    : getLocalTodayIso();
  const rawStart = String(startDateIso || '').trim();
  const rawEnd = String(endDateIso || '').trim();

  if (!ISO_DATE_RE.test(rawStart) && !ISO_DATE_RE.test(rawEnd)) {
    return {
      startDate: addDaysIsoC6(today, -29),
      endDate: today
    };
  }
  const s = ISO_DATE_RE.test(rawStart) ? rawStart : rawEnd;
  const e = ISO_DATE_RE.test(rawEnd) ? rawEnd : rawStart;
  return s <= e ? { startDate: s, endDate: e } : { startDate: e, endDate: s };
}

function formatBrlFromCentsLocal(cents) {
  const num = Math.round(Number(cents || 0));
  const abs = Math.abs(num);
  const sign = num < 0 ? '-' : '';
  const intPart = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const decPart = String(abs % 100).padStart(2, '0');
  return `${sign}R$ ${intPart},${decPart}`;
}

function parseFlexibleMoneyToCents(value, { integerIsCents = false } = {}) {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 0;
    if (integerIsCents && Number.isInteger(value)) return value;
    return Math.round(value * 100);
  }

  let str = String(value).trim();
  if (!str || str === '-') return 0;

  let negative = false;
  if (str.startsWith('(') && str.endsWith(')')) {
    negative = true;
    str = str.slice(1, -1);
  }
  if (str.includes('-')) {
    const stripped = str.replace(/[R$\s*+]/gi, '');
    if (stripped.startsWith('-') || stripped.endsWith('-')) negative = true;
  }

  const digitsOnlyMatch = str.match(/^[+-]?(\d+)$/);
  if (digitsOnlyMatch && integerIsCents) {
    const rawInt = Number.parseInt(digitsOnlyMatch[1], 10);
    return negative ? -Math.abs(rawInt) : rawInt;
  }

  str = str.replace(/[^0-9.,]/g, '');
  if (!str) return 0;

  const lastDot = str.lastIndexOf('.');
  const lastComma = str.lastIndexOf(',');
  if (lastDot !== -1 && lastComma !== -1) {
    if (lastComma > lastDot) {
      str = str.replace(/\./g, '').replace(',', '.');
    } else {
      str = str.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    const after = str.slice(lastComma + 1);
    if (after.length <= 6) {
      str = str.replace(',', '.');
    } else {
      str = str.replace(/,/g, '');
    }
  } else if (lastDot !== -1) {
    const parts = str.split('.');
    if (parts.length > 2) {
      const dec = parts.pop();
      str = `${parts.join('')}.${dec}`;
    }
  }

  const parsed = Number.parseFloat(str);
  if (!Number.isFinite(parsed)) return 0;
  const cents = Math.round(parsed * 100);
  return negative ? -Math.abs(cents) : cents;
}

function normalizeEdiDateAndTime(dateVal, timeVal = '') {
  let dateStr = '';
  let timeStr = '';

  const rawD = String(dateVal ?? '').trim();
  if (rawD) {
    const iso = rawD.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    const br4 = rawD.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
    const ymd8 = rawD.match(/^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2}))?$/);
    const dmy8 = !ymd8 ? null : null;
    void dmy8;

    if (iso) {
      dateStr = `${iso[1]}-${pad2(Number(iso[2]))}-${pad2(Number(iso[3]))}`;
    } else if (br4) {
      dateStr = `${br4[3]}-${pad2(Number(br4[2]))}-${pad2(Number(br4[1]))}`;
    } else if (ymd8) {
      const y = Number(ymd8[1]);
      const m = Number(ymd8[2]);
      const d = Number(ymd8[3]);
      if (y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        dateStr = `${ymd8[1]}-${ymd8[2]}-${ymd8[3]}`;
        if (ymd8[4] !== undefined) {
          timeStr = `${ymd8[4]}:${ymd8[5]}:${ymd8[6]}`;
        }
      } else {
        // Fallback DDMMYYYY
        const dd = Number(rawD.slice(0, 2));
        const mm = Number(rawD.slice(2, 4));
        const yyyy = Number(rawD.slice(4, 8));
        if (yyyy >= 1990 && yyyy <= 2100 && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
          dateStr = `${yyyy}-${pad2(mm)}-${pad2(dd)}`;
        }
      }
    }

    const embeddedTime = rawD.match(/(?:\s|T)(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (embeddedTime) {
      timeStr = `${pad2(Number(embeddedTime[1]))}:${embeddedTime[2]}:${embeddedTime[3] || '00'}`;
    }
  }

  const rawT = String(timeVal ?? '').trim();
  if (rawT) {
    const colonMatch = rawT.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    const hms6 = rawT.match(/^(\d{2})(\d{2})(\d{2})$/);
    const hm4 = rawT.match(/^(\d{2})(\d{2})$/);
    if (colonMatch) {
      timeStr = `${pad2(Number(colonMatch[1]))}:${colonMatch[2]}:${colonMatch[3] || '00'}`;
    } else if (hms6) {
      timeStr = `${hms6[1]}:${hms6[2]}:${hms6[3]}`;
    } else if (hm4) {
      timeStr = `${hm4[1]}:${hm4[2]}:00`;
    }
  }

  const hasTime = Boolean(timeStr);
  let secondsOfDay = 0;
  if (timeStr) {
    const [hh, mm, ss] = timeStr.split(':').map(Number);
    secondsOfDay = (hh || 0) * 3600 + (mm || 0) * 60 + (ss || 0);
  }
  return { dateStr, timeStr, secondsOfDay, hasTime };
}

function normalizePaymentCategoryAndSubType(rawPaymentType) {
  const upper = normalizeAsciiUpper(rawPaymentType);
  if (upper.includes('PIX') || upper.includes('WALLET') || upper.includes('CARTEIRA')) {
    return { category: 'pix', subType: 'pix' };
  }
  if (upper.includes('DEBIT') || upper === 'D' || upper === 'DEB') {
    return { category: 'cartao', subType: 'debito' };
  }
  return { category: 'cartao', subType: 'credito' };
}

function resolveChargebackReasonLabel(reasonCode, explicitReason = '', fallbackKind = 'chargeback') {
  const cleanCode = String(reasonCode ?? '').trim();
  const cleanExplicit = String(explicitReason ?? '').trim();
  const mapped = cleanCode ? PAYGO_CHARGEBACK_REASON_LABELS[cleanCode] || '' : '';
  if (cleanExplicit && mapped && !normalizeAsciiUpper(cleanExplicit).includes(normalizeAsciiUpper(mapped))) {
    return `${cleanExplicit} (${mapped})`;
  }
  if (cleanExplicit) return cleanExplicit;
  if (mapped) return mapped;
  if (fallbackKind === 'refund') return PAYGO_CHARGEBACK_REASON_LABELS.CANCEL;
  if (fallbackKind === 'debit_adjust') return PAYGO_CHARGEBACK_REASON_LABELS.AJ_DEB;
  if (fallbackKind === 'pix_return') return PAYGO_CHARGEBACK_REASON_LABELS.PIX_DEV;
  return 'Contestação / Chargeback Adquirente C6 Pay (PayGo)';
}

function pickProp(obj, ...keys) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') {
      return obj[k];
    }
  }
  return undefined;
}

/**
 * Normaliza um objeto de chargeback / estorno / ajuste a débito (seja vindo de PayGo EDI V2, EDI posicional,
 * CSV ou resposta de `/c6/sync`) para o contrato canônico compartilhado entre backend e frontend.
 */
export function normalizeC6ChargebackRecord(rawCb, index = 0) {
  if (!rawCb || typeof rawCb !== 'object') return null;

  const rawKind = String(pickProp(rawCb, 'kind', 'recordType', 'type_kind') || '').trim().toLowerCase();
  const rawTypeStr = normalizeAsciiUpper(pickProp(rawCb, 'type', 'status', 'record_code') || '');
  let kind = 'chargeback';
  if (rawKind === 'refund' || rawKind === 'debit_adjust' || rawKind === 'pix_return' || rawKind === 'chargeback') {
    kind = rawKind;
  } else if (rawTypeStr.includes('PIX') || rawTypeStr.includes('DEVOL')) {
    kind = 'pix_return';
  } else if (rawTypeStr === 'CC' || rawTypeStr.includes('CANCEL') || rawTypeStr.includes('REFUND') || rawTypeStr.includes('ESTORNO')) {
    kind = 'refund';
  } else if (rawTypeStr === 'AJ' || rawTypeStr.includes('AJUST')) {
    kind = 'debit_adjust';
  }

  const rawDate = pickProp(
    rawCb,
    'dateStr',
    'chargeback-solicitation-date',
    'chargebackSolicitationDate',
    'refund-solicitation-date',
    'refundSolicitationDate',
    'settlement-date',
    'settlementDate',
    'date',
    'transaction-date'
  );
  const rawTime = pickProp(
    rawCb,
    'timeStr',
    'chargeback-solicitation-hour',
    'chargebackSolicitationHour',
    'refund-solicitation-hour',
    'refundSolicitationHour',
    'transaction-hour'
  );
  const dt = normalizeEdiDateAndTime(rawDate, rawTime);
  const settlementDt = normalizeEdiDateAndTime(
    pickProp(rawCb, 'settlementDate', 'settlement-date', 'expected-date') || ''
  );
  const origSaleDt = normalizeEdiDateAndTime(
    pickProp(rawCb, 'originalSaleDate', 'original-sale-date', 'saleDate', 'sale-date', 'transaction-date') || ''
  );

  const hasExplicitCents =
    typeof rawCb.amountCents === 'number' ||
    typeof rawCb.grossCents === 'number' ||
    typeof rawCb.netCents === 'number';

  const grossCents =
    typeof rawCb.grossCents === 'number'
      ? Math.abs(Math.round(rawCb.grossCents))
      : Math.abs(
          parseFlexibleMoneyToCents(
            pickProp(rawCb, 'gross-amount', 'grossAmount', 'amount', 'valor', 'value') ??
              (hasExplicitCents ? rawCb.amountCents / 100 : 0)
          )
        );

  const mdrCents =
    typeof rawCb.mdrCents === 'number'
      ? Math.abs(Math.round(rawCb.mdrCents))
      : Math.abs(parseFlexibleMoneyToCents(pickProp(rawCb, 'mdr', 'fee', 'feeAmount', 'taxa') ?? 0));

  const netCents =
    typeof rawCb.netCents === 'number'
      ? Math.abs(Math.round(rawCb.netCents))
      : pickProp(rawCb, 'net-amount', 'netAmount', 'valorLiquido') !== undefined
        ? Math.abs(parseFlexibleMoneyToCents(pickProp(rawCb, 'net-amount', 'netAmount', 'valorLiquido')))
        : Math.max(0, grossCents - mdrCents);

  const amountCents =
    typeof rawCb.amountCents === 'number' && rawCb.amountCents !== 0
      ? Math.abs(Math.round(rawCb.amountCents))
      : grossCents || netCents;

  if (amountCents === 0 && !dt.dateStr && !settlementDt.dateStr) {
    return null;
  }

  const nsu = String(pickProp(rawCb, 'nsu', 'NSU', 'nsu_cv') ?? '').trim();
  const authCode = String(
    pickProp(rawCb, 'authCode', 'authorization-code', 'authorizationCode', 'codigo_autorizacao') ?? ''
  ).trim();
  const tid = String(pickProp(rawCb, 'tid', 'TID', 'transactionId', 'rtrId', 'endToEndId') ?? '').trim();
  const bandeira = String(pickProp(rawCb, 'bandeira', 'brand-name', 'brandName', 'brand') ?? '').trim();
  const paymentType = String(pickProp(rawCb, 'paymentType', 'payment-type', 'modality', 'modalidade') ?? '').trim();
  const cardNumber = String(pickProp(rawCb, 'cardNumber', 'card-number', 'maskedCard') ?? '').trim();
  const terminalId = String(pickProp(rawCb, 'terminalId', 'terminal-id', 'terminalCode', 'idPdc') ?? '').trim();
  const reasonCode = String(
    pickProp(rawCb, 'reasonCode', 'reason-code', 'motivoCodigo', 'codigoRazao') ?? ''
  ).trim();
  const rawReasonText = String(
    pickProp(rawCb, 'reasonLabel', 'reason-transaction', 'reasonTransaction', 'reason', 'motivo') ?? ''
  ).trim();
  const reasonLabel = resolveChargebackReasonLabel(reasonCode, rawReasonText, kind);

  const statusDefault =
    kind === 'refund'
      ? 'CANCELAMENTO'
      : kind === 'debit_adjust'
        ? 'AJUSTE A DEBITO'
        : kind === 'pix_return'
          ? 'DEVOLUCAO PIX'
          : 'CHARGEBACK';
  const status = String(pickProp(rawCb, 'status') || statusDefault).trim();

  const dateStr = dt.dateStr || settlementDt.dateStr || origSaleDt.dateStr || '';
  const originalSaleDate =
    origSaleDt.dateStr && origSaleDt.dateStr !== rawCb['chargeback-solicitation-date']
      ? origSaleDt.dateStr
      : String(rawCb.originalSaleDate || '').trim();

  const idSeed =
    String(pickProp(rawCb, 'id') || '').trim() ||
    `cb_${kind}_${dateStr || 'semdata'}_${nsu || tid || authCode || index}_${amountCents}`;

  const memoParts = [
    status,
    bandeira,
    nsu ? `NSU ${nsu}` : '',
    authCode ? `AUT ${authCode}` : '',
    reasonCode ? `Cód. ${reasonCode}` : '',
    reasonLabel
  ].filter(Boolean);
  const memo = String(pickProp(rawCb, 'memo') || memoParts.join(' • ')).trim();

  return {
    id: idSeed,
    kind,
    dateStr,
    settlementDate: settlementDt.dateStr || dateStr,
    originalSaleDate,
    amountCents,
    grossCents: grossCents || amountCents,
    netCents: netCents || amountCents,
    mdrCents,
    nsu,
    authCode,
    tid,
    bandeira,
    paymentType,
    cardNumber,
    terminalId,
    reasonCode,
    reasonLabel,
    status,
    memo
  };
}

function buildFinalEdiParsedFile({ fileName, rows, chargebacks, ediFormat, extraWarnings = [] }) {
  const dateCounts = new Map();
  let minDate = '';
  let maxDate = '';

  for (const r of rows) {
    if (!r.dateStr) continue;
    dateCounts.set(r.dateStr, (dateCounts.get(r.dateStr) || 0) + 1);
    if (!minDate || r.dateStr < minDate) minDate = r.dateStr;
    if (!maxDate || r.dateStr > maxDate) maxDate = r.dateStr;
  }

  if (!minDate && chargebacks.length > 0) {
    for (const cb of chargebacks) {
      const d = cb.dateStr || cb.originalSaleDate || cb.settlementDate || '';
      if (!d) continue;
      if (!minDate || d < minDate) minDate = d;
      if (!maxDate || d > maxDate) maxDate = d;
    }
  }

  const datesSorted = [...dateCounts.entries()].sort((a, b) => b[1] - a[1]);
  const mainDate = datesSorted[0]?.[0] || minDate || '';
  const totalDatedRows = [...dateCounts.values()].reduce((s, c) => s + c, 0);
  const expectedNextDay = mainDate ? addDaysIsoC6(mainDate, 1) : '';
  const isSingleDayVirada =
    datesSorted.length <= 1 ||
    (datesSorted.length === 2 &&
      datesSorted[1][0] === expectedNextDay &&
      datesSorted[1][1] <= Math.max(5, Math.floor(totalDatedRows * 0.25)));

  const chargebacksTotalCents = chargebacks.reduce((acc, cb) => acc + Math.abs(Number(cb.amountCents || 0)), 0);
  const warnings = [...extraWarnings];
  if (chargebacks.length > 0) {
    warnings.unshift(
      `Alerta EDI PayGo/C6 Pay: ${chargebacks.length} registro(s) de Chargeback/Cancelamento/Ajuste a Débito identificado(s) (${formatBrlFromCentsLocal(chargebacksTotalCents)}).`
    );
  }

  return {
    fileName,
    fileType: 'adquirente_c6pay',
    status: 'ok',
    periodStart: isSingleDayVirada && mainDate ? mainDate : minDate,
    periodEnd: isSingleDayVirada && mainDate ? mainDate : maxDate,
    warnings,
    rows,
    summary: {
      totalRows: rows.length,
      approvedRows: rows.filter((r) => r.isApproved).length,
      deniedRows: rows.filter((r) => !r.isApproved).length,
      distinctDatesCount: dateCounts.size,
      isSingleDayVirada,
      isSummaryReport: false,
      isPaygoEdi: true,
      ediFormat,
      ediChargebacks: chargebacks,
      chargebacksCount: chargebacks.length,
      chargebacksTotalCents
    }
  };
}

function isProtectedLegacyCashTxt(trimmed) {
  if (!trimmed) return true;
  if (/<OFX>/i.test(trimmed) || /<STMTTRN>/i.test(trimmed) || /OFXHEADER:/i.test(trimmed)) {
    return true;
  }
  if (
    /FECHAMENTO DE CAIXA/i.test(trimmed) &&
    (/FATURAMENTO LIQUIDO/i.test(trimmed) || /CAIXA \/ DESCONTOS/i.test(trimmed) || /\bCONTROLE\b/i.test(trimmed))
  ) {
    return true;
  }
  if (
    /MOVIMENTO FECHADO:/i.test(trimmed) ||
    /\bMOV\.?\s*CAIXA\b/i.test(trimmed) ||
    (/ENTRADAS NO TOTAL/i.test(trimmed) && /SAIDAS NO TOTAL/i.test(trimmed))
  ) {
    return true;
  }
  return false;
}

const POSITIONAL_EDI_PREFIX_RE = /^(A0|L0|CV|RV|CB|CC|AJ|T9|A9|L9)(?:[;|,]|(?=[0-9A-Z\s]{8,}))/i;

/**
 * Detecta se um texto bruto representa um arquivo EDI / Chargeback da PayGo ou C6 Pay
 * (JSON EDI V2, Posicional `A0`/`CV`/`RV`/`CB`/`CC`/`AJ`/`T9` ou CSV EDI/Chargeback),
 * garantindo zero colisão com OFX ou fitas `.txt` do PDV (`fechamento_txt` / `fechamento_resumo_txt`).
 */
export function isPaygoEdiText(text, fileName = '') {
  const trimmed = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!trimmed || isProtectedLegacyCashTxt(trimmed)) return false;

  const lowerName = String(fileName || '').trim().toLowerCase();

  // 1. JSON PayGo EDI V2 / D+0 Transactions / Chargebacks
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        if (Array.isArray(parsed)) {
          return parsed.some(
            (item) =>
              item &&
              typeof item === 'object' &&
              ('gross-amount' in item ||
                'chargeback-solicitation-date' in item ||
                'refund-solicitation-date' in item ||
                ('nsu' in item && ('brand-name' in item || 'authorization-code' in item || 'payment-type' in item)))
          );
        }
        if (
          'c6-pay' in parsed ||
          'c6_pay' in parsed ||
          'c6Pay' in parsed ||
          'paygo' in parsed ||
          Array.isArray(parsed.chargebacks) ||
          (parsed.settlements &&
            typeof parsed.settlements === 'object' &&
            (Array.isArray(parsed.settlements.sales) ||
              Array.isArray(parsed.settlements.chargebacks) ||
              Array.isArray(parsed.settlements.refunds) ||
              Array.isArray(parsed.settlements.adjusts)))
        ) {
          return true;
        }
        const listCandidate = Array.isArray(parsed.sales)
          ? parsed.sales
          : Array.isArray(parsed.transactions)
            ? parsed.transactions
            : Array.isArray(parsed.content)
              ? parsed.content
              : null;
        if (
          listCandidate &&
          listCandidate.some(
            (item) =>
              item &&
              typeof item === 'object' &&
              ('gross-amount' in item ||
                'chargeback-solicitation-date' in item ||
                ('nsu' in item && ('brand-name' in item || 'authorization-code' in item || 'terminal-id' in item || 'mdr' in item)))
          )
        ) {
          return true;
        }
      }
    } catch {
      return false;
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;

  // 2. EDI Posicional ou Delimitado por ; / | (A0, L0, CV, RV, CB, CC, AJ, T9, A9)
  const firstUpper = lines[0].toUpperCase();
  const matchingRecordLines = lines.filter((line) => {
    const up = line.toUpperCase();
    if (!POSITIONAL_EDI_PREFIX_RE.test(up)) return false;
    // Exige dígitos na linha (datas/valores/CNPJ) para nunca confundir prosa comum iniciada por "CV " ou "CC "
    return (line.match(/\d/g) || []).length >= 4;
  });

  if (matchingRecordLines.length > 0) {
    const startsWithHeader = /^A0(?:[;|,]|[0-9A-Z\s]{6,})/i.test(firstUpper);
    const hasTrailer = matchingRecordLines.some((l) => /^(T9|A9|L9)/i.test(l));
    const txRecordsCount = matchingRecordLines.filter((l) => /^(CV|RV|CB|CC|AJ)/i.test(l)).length;
    if (
      (startsWithHeader && (txRecordsCount >= 1 || hasTrailer)) ||
      (txRecordsCount >= 1 && (hasTrailer || lowerName.endsWith('.edi'))) ||
      (txRecordsCount >= 2 && matchingRecordLines.length >= Math.ceil(lines.length * 0.6))
    ) {
      return true;
    }
  }

  // 3. CSV EDI PayGo / Chargebacks (colunas oficiais da documentação PayGo ou exportação de Chargebacks)
  const headJoined = normalizeAsciiUpper(lines.slice(0, 5).join(' | '));
  if (
    headJoined.includes('CHARGEBACK-SOLICITATION-DATE') ||
    headJoined.includes('REFUND-SOLICITATION-DATE') ||
    (headJoined.includes('GROSS-AMOUNT') && (headJoined.includes('BRAND-NAME') || headJoined.includes('PAYMENT-TYPE') || headJoined.includes('MERCHANT-CODE'))) ||
    (headJoined.includes('REASON-TRANSACTION') && headJoined.includes('SETTLEMENT-DATE')) ||
    ((headJoined.includes('DATA DO CHARGEBACK') || headJoined.includes('DATA CONTESTACAO') || headJoined.includes('MOTIVO CHARGEBACK')) &&
      (headJoined.includes('VALOR') || headJoined.includes('NSU')))
  ) {
    return true;
  }

  return false;
}

function parsePaygoJsonPayload(parsedJson, fileName) {
  const root = Array.isArray(parsedJson) ? { sales: parsedJson } : parsedJson;
  const c6PayNode =
    (root['c6-pay'] && typeof root['c6-pay'] === 'object' ? root['c6-pay'] : null) ||
    (root.c6_pay && typeof root.c6_pay === 'object' ? root.c6_pay : null) ||
    (root.c6Pay && typeof root.c6Pay === 'object' ? root.c6Pay : null) ||
    (root.paygo && typeof root.paygo === 'object' ? root.paygo : null) ||
    root;

  const settlementsNode =
    c6PayNode.settlements && typeof c6PayNode.settlements === 'object'
      ? c6PayNode.settlements
      : root.settlements && typeof root.settlements === 'object'
        ? root.settlements
        : {};

  const othersNode =
    root.others && typeof root.others === 'object' ? root.others : {};

  const rawSalesSources = [
    ...(Array.isArray(c6PayNode.sales) ? c6PayNode.sales : []),
    ...(Array.isArray(settlementsNode.sales) ? settlementsNode.sales : []),
    ...(Array.isArray(othersNode.sales) ? othersNode.sales : []),
    ...(Array.isArray(othersNode['e-wallet']) ? othersNode['e-wallet'] : []),
    ...(Array.isArray(root.transactions) ? root.transactions : []),
    ...(Array.isArray(root.content) ? root.content : [])
  ];

  const rawChargebacks = [
    ...(Array.isArray(settlementsNode.chargebacks) ? settlementsNode.chargebacks.map((x) => ({ ...x, kind: 'chargeback' })) : []),
    ...(Array.isArray(c6PayNode.chargebacks) ? c6PayNode.chargebacks.map((x) => ({ ...x, kind: 'chargeback' })) : []),
    ...(Array.isArray(root.chargebacks) ? root.chargebacks.map((x) => ({ ...x, kind: 'chargeback' })) : [])
  ];

  const rawRefunds = [
    ...(Array.isArray(settlementsNode.refunds) ? settlementsNode.refunds.map((x) => ({ ...x, kind: 'refund' })) : []),
    ...(Array.isArray(c6PayNode.refunds) ? c6PayNode.refunds.map((x) => ({ ...x, kind: 'refund' })) : []),
    ...(Array.isArray(othersNode.refunds) ? othersNode.refunds.map((x) => ({ ...x, kind: 'refund' })) : []),
    ...(Array.isArray(root.refunds) ? root.refunds.map((x) => ({ ...x, kind: 'refund' })) : [])
  ];

  const rawAdjusts = [
    ...(Array.isArray(settlementsNode.adjusts) ? settlementsNode.adjusts : []),
    ...(Array.isArray(c6PayNode.adjusts) ? c6PayNode.adjusts : []),
    ...(Array.isArray(root.adjusts) ? root.adjusts : [])
  ];

  const saleByKey = new Map();
  const chargebacks = [];
  const cbSeenKeys = new Set();

  const pushChargeback = (rawItem, idx) => {
    const norm = normalizeC6ChargebackRecord(rawItem, idx);
    if (!norm) return;
    const dedupKey = `${norm.kind}|${norm.dateStr}|${norm.nsu}|${norm.authCode}|${norm.tid}|${norm.amountCents}`;
    if (cbSeenKeys.has(dedupKey)) return;
    cbSeenKeys.add(dedupKey);
    chargebacks.push(norm);
  };

  for (let idx = 0; idx < rawSalesSources.length; idx += 1) {
    const item = rawSalesSources[idx];
    if (!item || typeof item !== 'object') continue;

    // Se algum item dentro de content/transactions for explicitamente um chargeback
    if (item['chargeback-solicitation-date'] || normalizeAsciiUpper(item.status || '') === 'CHARGEBACK') {
      pushChargeback({ ...item, kind: 'chargeback' }, idx);
      continue;
    }
    if (item['refund-solicitation-date']) {
      pushChargeback({ ...item, kind: 'refund' }, idx);
      continue;
    }

    const signal = String(pickProp(item, 'amount-signal', 'amountSignal') || '+').trim();
    const statusRaw = String(pickProp(item, 'status', 'transactionStatus') || (signal === '-' ? 'CANCELADA' : 'APROVADA')).trim();
    const statusUpper = normalizeAsciiUpper(statusRaw);

    if (signal === '-' && (statusUpper.includes('CHARGEBACK') || statusUpper.includes('ESTORN') || statusUpper.includes('CANCEL'))) {
      pushChargeback(
        {
          ...item,
          kind: statusUpper.includes('CHARGEBACK') ? 'chargeback' : 'refund'
        },
        idx
      );
      continue;
    }

    const dt = normalizeEdiDateAndTime(
      pickProp(item, 'transaction-date', 'transactionDate', 'dateStr', 'date', 'settlement-date'),
      pickProp(item, 'transaction-hour', 'transactionHour', 'timeStr', 'time')
    );

    const hasExplicitCents = typeof item.amountCents === 'number';
    const isIntradayIntegerCents =
      !hasExplicitCents &&
      item['gross-amount'] === undefined &&
      item.grossAmount === undefined &&
      typeof item.amount === 'number' &&
      Number.isInteger(item.amount) &&
      ('installmentAmount' in item || 'acquirerName' in item || 'merchantId' in item);

    const grossCents = hasExplicitCents
      ? Math.abs(Math.round(item.amountCents))
      : Math.abs(
          parseFlexibleMoneyToCents(
            pickProp(item, 'gross-amount', 'grossAmount', 'amount', 'valorBruto', 'valor'),
            { integerIsCents: isIntradayIntegerCents }
          )
        );
    const feeCents =
      typeof item.feeCents === 'number'
        ? Math.abs(Math.round(item.feeCents))
        : Math.abs(parseFlexibleMoneyToCents(pickProp(item, 'mdr', 'feeAmount', 'fee', 'taxa') ?? 0));
    const netRaw = pickProp(item, 'net-amount', 'netAmount', 'valorLiquido');
    const netCents =
      typeof item.netCents === 'number'
        ? Math.round(item.netCents)
        : netRaw !== undefined
          ? Math.abs(parseFlexibleMoneyToCents(netRaw))
          : Math.max(0, grossCents - feeCents);

    if (!dt.dateStr && grossCents === 0) continue;

    const nsu = String(pickProp(item, 'nsu', 'NSU') ?? '').trim();
    const authCode = String(pickProp(item, 'authorization-code', 'authorizationCode', 'authCode') ?? '').trim();
    const tid = String(pickProp(item, 'tid', 'TID', 'transactionId') ?? '').trim();
    const terminalId = String(pickProp(item, 'terminal-id', 'terminalId', 'terminalCode', 'idPdc') ?? '').trim();
    const bandeira = String(pickProp(item, 'brand-name', 'brandName', 'bandeira', 'brand') ?? '').trim();
    const payMeta = normalizePaymentCategoryAndSubType(
      pickProp(item, 'payment-type', 'paymentType', 'modality', 'modalidade', 'subType') || ''
    );
    const expectedSettlementDt = normalizeEdiDateAndTime(
      pickProp(item, 'settlement-date', 'settlementDate', 'expected-date', 'expectedSettlementDate') || ''
    );

    const isRejected =
      signal === '-' ||
      statusUpper.includes('CANCEL') ||
      statusUpper.includes('NEGAD') ||
      statusUpper.includes('RECUSAD') ||
      statusUpper.includes('ESTORN') ||
      statusUpper.includes('NAO AUTORIZ');
    const isApproved = !isRejected && grossCents > 0;

    const dedupKey =
      String(item.id || '').trim() ||
      (tid ? `tid:${tid}` : '') ||
      `sale:${dt.dateStr}|${dt.timeStr}|${nsu}|${authCode}|${grossCents}|${bandeira}`;

    const prev = saleByKey.get(dedupKey);
    if (prev) {
      if (!prev.expectedSettlementDate && expectedSettlementDt.dateStr) {
        prev.expectedSettlementDate = expectedSettlementDt.dateStr;
      }
      continue;
    }

    saleByKey.set(dedupKey, {
      rowIndex: saleByKey.size + 1,
      source: 'c6pay',
      isApproved,
      statusRaw: statusRaw || (isApproved ? 'APROVADA' : 'NEGADA'),
      category: payMeta.category,
      subType: payMeta.subType,
      bandeira,
      amountCents: grossCents,
      feeCents,
      netCents,
      nsu,
      authCode,
      tid,
      idPdc: terminalId,
      terminalCode: terminalId,
      expectedSettlementDate:
        expectedSettlementDt.dateStr ||
        (dt.dateStr ? (payMeta.subType === 'pix' ? dt.dateStr : nextBusinessDayIso(dt.dateStr)) : ''),
      dateStr: dt.dateStr,
      timeStr: dt.timeStr,
      secondsOfDay: dt.secondsOfDay,
      hasTime: dt.hasTime
    });
  }

  rawChargebacks.forEach((cb, i) => pushChargeback(cb, i));
  rawRefunds.forEach((rf, i) => pushChargeback(rf, i + 10000));

  rawAdjusts.forEach((adj, i) => {
    if (!adj || typeof adj !== 'object') return;
    const signal = String(pickProp(adj, 'amount-signal', 'amountSignal') || '').trim();
    const typeUpper = normalizeAsciiUpper(pickProp(adj, 'type', 'adjustType') || '');
    const rawAmt = Number(pickProp(adj, 'amount', 'gross-amount', 'net-amount') || 0);
    const isDebitAdjust =
      signal === '-' ||
      rawAmt < 0 ||
      typeUpper.includes('DEBIT') ||
      typeUpper.includes('CHARGEBACK') ||
      typeUpper.includes('ESTORN');
    if (isDebitAdjust) {
      pushChargeback({ ...adj, kind: 'debit_adjust' }, i + 20000);
    }
  });

  return buildFinalEdiParsedFile({
    fileName,
    rows: Array.from(saleByKey.values()),
    chargebacks,
    ediFormat: 'paygo_json'
  });
}

function splitDelimitedEdiLine(line) {
  if (line.includes(';')) return line.split(';').map((s) => s.trim());
  if (line.includes('|')) return line.split('|').map((s) => s.trim());
  return null;
}

/**
 * Parser de registros EDI Posicionais (largura fixa padrão PayGo/Adquirentes) e Delimitados (`;` ou `|`):
 * - `A0`: Header do arquivo
 * - `L0`: Header de lote
 * - `CV` / `RV`: Comprovante de Venda / Resumo de Vendas
 * - `CB`: Chargeback (Contestação)
 * - `CC`: Cancelamento / Estorno
 * - `AJ`: Ajuste Financeiro (Débito/Crédito)
 * - `T9` / `A9` / `L9`: Trailers
 */
function parsePaygoPositionalOrDelimitedEdi(text, fileName) {
  const lines = String(text || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const cvRows = [];
  const rvFallbackRows = [];
  const chargebacks = [];
  let headerRefDate = '';

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    const recType = line.slice(0, 2).toUpperCase();
    const parts = splitDelimitedEdiLine(line);

    if (recType === 'A0' || recType === 'L0') {
      if (parts) {
        for (let p = 1; p < parts.length; p += 1) {
          const dt = normalizeEdiDateAndTime(parts[p]);
          if (dt.dateStr) {
            headerRefDate = headerRefDate || dt.dateStr;
            break;
          }
        }
      } else {
        const mDate = line.slice(2).match(/(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/);
        if (mDate && !headerRefDate) {
          headerRefDate = `${mDate[1]}-${mDate[2]}-${mDate[3]}`;
        }
      }
      continue;
    }

    if (recType === 'T9' || recType === 'A9' || recType === 'L9') {
      continue;
    }

    if (recType === 'CV' || recType === 'RV') {
      let rowObj = null;

      if (parts && parts.length >= 5) {
        // Layout delimitado flexível:
        // CV;DATA;HORA;NSU;AUT;BANDEIRA;MODALIDADE;BRUTO;TAXA;LIQUIDO;TERMINAL;DATA_LIQ
        const dt = normalizeEdiDateAndTime(parts[1], /^\d{2}:?\d{2}/.test(parts[2] || '') ? parts[2] : '');
        const hasHourCol = Boolean(dt.hasTime && /^\d{2}:?\d{2}/.test(parts[2] || ''));
        const offset = hasHourCol ? 3 : 2;

        const nsu = parts[offset] || '';
        const authCode = parts[offset + 1] || '';
        const bandeira = parts[offset + 2] || '';
        const modalityRaw = parts[offset + 3] || 'CREDITO';
        const grossRaw = parts[offset + 4] ?? parts[parts.length - 1];
        const feeRaw = parts[offset + 5] ?? '0';
        const netRaw = parts[offset + 6];
        const terminalId = parts[offset + 7] || '';
        const settlementRaw = parts[offset + 8] || '';

        const intCentsGuess = (val) => /^\d{3,}$/.test(String(val || '').trim()) && !/[.,]/.test(String(val || ''));
        const grossCents = Math.abs(parseFlexibleMoneyToCents(grossRaw, { integerIsCents: intCentsGuess(grossRaw) }));
        const feeCents = Math.abs(parseFlexibleMoneyToCents(feeRaw, { integerIsCents: intCentsGuess(feeRaw) }));
        const netCents =
          netRaw !== undefined && netRaw !== ''
            ? Math.abs(parseFlexibleMoneyToCents(netRaw, { integerIsCents: intCentsGuess(netRaw) }))
            : Math.max(0, grossCents - feeCents);
        const payMeta = normalizePaymentCategoryAndSubType(modalityRaw);
        const expectedDt = normalizeEdiDateAndTime(settlementRaw);

        rowObj = {
          rowIndex: idx + 1,
          source: 'c6pay',
          isApproved: grossCents > 0,
          statusRaw: 'APROVADA',
          category: payMeta.category,
          subType: payMeta.subType,
          bandeira,
          amountCents: grossCents,
          feeCents,
          netCents,
          nsu,
          authCode,
          tid: '',
          idPdc: terminalId,
          terminalCode: terminalId,
          expectedSettlementDate:
            expectedDt.dateStr ||
            (dt.dateStr ? (payMeta.subType === 'pix' ? dt.dateStr : nextBusinessDayIso(dt.dateStr)) : ''),
          dateStr: dt.dateStr || headerRefDate,
          timeStr: dt.timeStr,
          secondsOfDay: dt.secondsOfDay,
          hasTime: dt.hasTime
        };
      } else if (!parts && line.length >= 42) {
        // Layout posicional largura fixa:
        // [0..2]=CV/RV, [2..16]=CNPJ(14), [16..24]=YYYYMMDD(8), [24..30]=HHMMSS(6),
        // [30..42]=NSU(12), [42..48]=AUT(6), [48..50]=MOD(2: CR/DB/PX), [50..60]=BANDEIRA(10),
        // [60..72]=BRUTO_CENTS(12), [72..84]=TAXA_CENTS(12), [84..96]=LIQ_CENTS(12),
        // [96..104]=DATA_LIQ(8), [104..116]=TERMINAL(12)
        const cnpjPrefix = /^\d{14}/.test(line.slice(2, 16));
        const base = cnpjPrefix ? 16 : 2;
        const rawDate8 = line.slice(base, base + 8);
        const rawTime6 = /^\d{6}$/.test(line.slice(base + 8, base + 14)) ? line.slice(base + 8, base + 14) : '';
        const dt = normalizeEdiDateAndTime(rawDate8, rawTime6);
        const cur = base + 8 + (rawTime6 ? 6 : 0);

        const nsu = line.slice(cur, cur + 12).trim().replace(/^0+(?=\d)/, '');
        const authCode = line.slice(cur + 12, cur + 18).trim();
        const modToken = line.slice(cur + 18, cur + 20).trim();
        const bandeira = line.slice(cur + 20, cur + 30).trim();
        const grossCents = Number.parseInt(line.slice(cur + 30, cur + 42).trim() || '0', 10) || 0;
        const feeCents = Number.parseInt(line.slice(cur + 42, cur + 54).trim() || '0', 10) || 0;
        const netParsed = Number.parseInt(line.slice(cur + 54, cur + 66).trim() || '0', 10);
        const netCents = Number.isFinite(netParsed) && netParsed > 0 ? netParsed : Math.max(0, grossCents - feeCents);
        const liqDt = normalizeEdiDateAndTime(line.slice(cur + 66, cur + 74).trim());
        const terminalId = line.slice(cur + 74, cur + 86).trim();
        const payMeta = normalizePaymentCategoryAndSubType(
          modToken === 'DB' ? 'DEBITO' : modToken === 'PX' ? 'PIX' : modToken || 'CREDITO'
        );

        if (dt.dateStr || grossCents > 0) {
          rowObj = {
            rowIndex: idx + 1,
            source: 'c6pay',
            isApproved: grossCents > 0,
            statusRaw: 'APROVADA',
            category: payMeta.category,
            subType: payMeta.subType,
            bandeira,
            amountCents: grossCents,
            feeCents,
            netCents,
            nsu,
            authCode,
            tid: '',
            idPdc: terminalId,
            terminalCode: terminalId,
            expectedSettlementDate:
              liqDt.dateStr ||
              (dt.dateStr ? (payMeta.subType === 'pix' ? dt.dateStr : nextBusinessDayIso(dt.dateStr)) : ''),
            dateStr: dt.dateStr || headerRefDate,
            timeStr: dt.timeStr,
            secondsOfDay: dt.secondsOfDay,
            hasTime: dt.hasTime
          };
        }
      }

      if (rowObj && (rowObj.amountCents > 0 || rowObj.dateStr)) {
        if (recType === 'CV') cvRows.push(rowObj);
        else rvFallbackRows.push(rowObj);
      }
      continue;
    }

    if (recType === 'CB' || recType === 'CC' || recType === 'AJ') {
      const kind = recType === 'CB' ? 'chargeback' : recType === 'CC' ? 'refund' : 'debit_adjust';

      if (parts && parts.length >= 4) {
        // Layout delimitado:
        // CB;DATA_CB;DATA_VENDA_ORIG;VALOR;NSU;AUT;BANDEIRA;COD_RAZAO;MOTIVO;TERMINAL
        // AJ;DATA_AJ;SINAL(-/D/+);VALOR;COD_RAZAO;MOTIVO
        if (recType === 'AJ') {
          const dtAj = normalizeEdiDateAndTime(parts[1]);
          const sigToken = normalizeAsciiUpper(parts[2] || '-');
          const isCreditAj = sigToken === '+' || sigToken === 'C' || sigToken === 'CREDITO';
          if (isCreditAj) continue;
          const hasSignalCol = /^[-+DC]$|^DEBIT|^CREDIT/i.test(parts[2] || '');
          const amtRaw = hasSignalCol ? parts[3] : parts[2];
          const intGuess = /^\d{3,}$/.test(String(amtRaw || '').trim()) && !/[.,]/.test(String(amtRaw || ''));
          const amtCents = Math.abs(parseFlexibleMoneyToCents(amtRaw, { integerIsCents: intGuess }));
          const reasonCode = (hasSignalCol ? parts[4] : parts[3]) || 'AJ_DEB';
          const reasonLabel = (hasSignalCol ? parts[5] : parts[4]) || '';
          const norm = normalizeC6ChargebackRecord(
            {
              kind: 'debit_adjust',
              dateStr: dtAj.dateStr || headerRefDate,
              amountCents: amtCents,
              reasonCode,
              reasonLabel,
              status: 'AJUSTE A DEBITO'
            },
            idx
          );
          if (norm) chargebacks.push(norm);
        } else {
          const dtCb = normalizeEdiDateAndTime(parts[1]);
          const maybeOrigDt = normalizeEdiDateAndTime(parts[2]);
          const hasOrigDateCol = Boolean(maybeOrigDt.dateStr);
          const amtIdx = hasOrigDateCol ? 3 : 2;
          const amtRaw = parts[amtIdx] || '0';
          const intGuess = /^\d{3,}$/.test(String(amtRaw).trim()) && !/[.,]/.test(String(amtRaw));
          const amtCents = Math.abs(parseFlexibleMoneyToCents(amtRaw, { integerIsCents: intGuess }));
          const nsu = parts[amtIdx + 1] || '';
          const authCode = parts[amtIdx + 2] || '';
          const bandeira = parts[amtIdx + 3] || '';
          const reasonCode = parts[amtIdx + 4] || '';
          const reasonLabel = parts[amtIdx + 5] || '';
          const terminalId = parts[amtIdx + 6] || '';

          const norm = normalizeC6ChargebackRecord(
            {
              kind,
              dateStr: dtCb.dateStr || headerRefDate,
              originalSaleDate: hasOrigDateCol ? maybeOrigDt.dateStr : '',
              amountCents: amtCents,
              nsu,
              authCode,
              bandeira,
              reasonCode,
              reasonLabel,
              terminalId,
              status: recType === 'CB' ? 'CHARGEBACK' : 'CANCELAMENTO'
            },
            idx
          );
          if (norm) chargebacks.push(norm);
        }
      } else if (!parts && line.length >= 34) {
        // Layout posicional largura fixa para CB / CC / AJ:
        // [0..2]=CB/CC/AJ, [2..16]=CNPJ(14 opcional), [base..base+8]=DATA_CB(8), [base+8..base+16]=DATA_ORIG(8),
        // [base+16..base+28]=NSU(12), [base+28..base+34]=AUT(6), [base+34..base+44]=BANDEIRA(10),
        // [base+44..base+56]=VALOR_CENTS(12), [base+56..base+60]=REASON_CODE(4), [base+60..]=REASON_LABEL
        const cnpjPrefix = /^\d{14}/.test(line.slice(2, 16));
        const base = cnpjPrefix ? 16 : 2;
        const dtCb = normalizeEdiDateAndTime(line.slice(base, base + 8));
        const dtOrig = normalizeEdiDateAndTime(line.slice(base + 8, base + 16));
        const cur = base + (dtOrig.dateStr ? 16 : 8);
        const nsu = line.slice(cur, cur + 12).trim().replace(/^0+(?=\d)/, '');
        const authCode = line.slice(cur + 12, cur + 18).trim();
        const bandeira = line.slice(cur + 18, cur + 28).trim();
        const amtCents = Number.parseInt(line.slice(cur + 28, cur + 40).trim() || '0', 10) || 0;
        const reasonCode = line.slice(cur + 40, cur + 46).trim();
        const reasonLabel = line.slice(cur + 46).trim();

        const norm = normalizeC6ChargebackRecord(
          {
            kind,
            dateStr: dtCb.dateStr || headerRefDate,
            originalSaleDate: dtOrig.dateStr,
            amountCents: amtCents,
            nsu,
            authCode,
            bandeira,
            reasonCode,
            reasonLabel,
            status:
              recType === 'CB'
                ? 'CHARGEBACK'
                : recType === 'CC'
                  ? 'CANCELAMENTO'
                  : 'AJUSTE A DEBITO'
          },
          idx
        );
        if (norm) chargebacks.push(norm);
      }
    }
  }

  const effectiveRows = (cvRows.length > 0 ? cvRows : rvFallbackRows).map((r, i) => ({
    ...r,
    rowIndex: i + 1
  }));

  return buildFinalEdiParsedFile({
    fileName,
    rows: effectiveRows,
    chargebacks,
    ediFormat: 'paygo_positional'
  });
}

function parseSimpleCsvMatrix(text) {
  const cleanText = String(text || '').replace(/^\uFEFF/, '');
  const sampleLine =
    cleanText
      .split(/\r?\n/)
      .find((l) => l.trim().length > 0 && !l.trim().startsWith('"')) || cleanText.slice(0, 500);
  const semicolons = (sampleLine.match(/;/g) || []).length;
  const commas = (sampleLine.match(/,/g) || []).length;
  const delim = semicolons > commas ? ';' : ',';

  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i += 1) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    rows.push(row);
  }
  return rows;
}

export function isPaygoEdiMatrix(matrix) {
  if (!Array.isArray(matrix) || matrix.length < 2) return false;
  for (let i = 0; i < Math.min(matrix.length, 15); i += 1) {
    const row = Array.isArray(matrix[i]) ? matrix[i] : [];
    const upperCells = row.map((c) => normalizeAsciiUpper(c)).filter(Boolean);
    const joined = upperCells.join(' | ');
    if (
      joined.includes('CHARGEBACK-SOLICITATION-DATE') ||
      joined.includes('REFUND-SOLICITATION-DATE') ||
      (joined.includes('GROSS-AMOUNT') &&
        (joined.includes('BRAND-NAME') || joined.includes('PAYMENT-TYPE') || joined.includes('MERCHANT-CODE'))) ||
      (joined.includes('REASON-TRANSACTION') && joined.includes('SETTLEMENT-DATE')) ||
      ((joined.includes('DATA DO CHARGEBACK') || joined.includes('DATA CONTESTACAO') || joined.includes('MOTIVO CHARGEBACK')) &&
        (joined.includes('VALOR') || joined.includes('NSU')))
    ) {
      return true;
    }
  }
  return false;
}

export function parsePaygoEdiMatrix(matrix, fileName = 'paygo_edi.csv') {
  let headerIdx = -1;
  for (let i = 0; i < Math.min(matrix.length, 15); i += 1) {
    const joined = (matrix[i] || []).map((c) => normalizeAsciiUpper(c)).join(' | ');
    if (
      joined.includes('GROSS-AMOUNT') ||
      joined.includes('CHARGEBACK-SOLICITATION-DATE') ||
      joined.includes('REFUND-SOLICITATION-DATE') ||
      joined.includes('DATA DO CHARGEBACK') ||
      joined.includes('DATA CONTESTACAO') ||
      joined.includes('REASON-TRANSACTION')
    ) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) headerIdx = 0;

  const headers = (matrix[headerIdx] || []).map((c) => normalizeAsciiUpper(c));
  const findCol = (...cands) => {
    for (const cand of cands) {
      const target = normalizeAsciiUpper(cand);
      const exact = headers.indexOf(target);
      if (exact !== -1) return exact;
      const sub = headers.findIndex((h) => h && h.includes(target));
      if (sub !== -1) return sub;
    }
    return -1;
  };

  const idxRecordType = findCol('RECORD-TYPE', 'TIPO REGISTRO', 'TIPO', 'OPERATION');
  const idxStatus = findCol('STATUS', 'SITUACAO');
  const idxSignal = findCol('AMOUNT-SIGNAL', 'SINAL');
  const idxTxDate = findCol('TRANSACTION-DATE', 'DATA DA VENDA', 'DATA VENDA', 'DATA');
  const idxTxHour = findCol('TRANSACTION-HOUR', 'HORA DA VENDA', 'HORA');
  const idxCbDate = findCol('CHARGEBACK-SOLICITATION-DATE', 'DATA DO CHARGEBACK', 'DATA CONTESTACAO', 'REFUND-SOLICITATION-DATE');
  const idxCbHour = findCol('CHARGEBACK-SOLICITATION-HOUR', 'REFUND-SOLICITATION-HOUR');
  const idxSettleDate = findCol('SETTLEMENT-DATE', 'EXPECTED-DATE', 'DATA LIQUIDACAO', 'PREVISAO PAGAMENTO');
  const idxGross = findCol('GROSS-AMOUNT', 'VALOR DO CHARGEBACK', 'VALOR DA VENDA BRUTA', 'VALOR BRUTO', 'AMOUNT', 'VALOR');
  const idxMdr = findCol('MDR', 'TAXAS', 'TAXA');
  const idxNet = findCol('NET-AMOUNT', 'VALOR LIQUIDO');
  const idxBrand = findCol('BRAND-NAME', 'BANDEIRA');
  const idxPayType = findCol('PAYMENT-TYPE', 'MODALIDADE', 'FORMA DE PAGAMENTO');
  const idxNsu = findCol('NSU');
  const idxAuth = findCol('AUTHORIZATION-CODE', 'CODIGO AUTORIZACAO', 'AUT');
  const idxTid = findCol('TID');
  const idxTerminal = findCol('TERMINAL-ID', 'ID PDC', 'MAQUININHA');
  const idxReasonCode = findCol('REASON-CODE', 'CODIGO RAZAO', 'COD MOTIVO');
  const idxReasonLabel = findCol('REASON-TRANSACTION', 'MOTIVO CHARGEBACK', 'MOTIVO');

  const isDedicatedChargebackSheet = idxCbDate !== -1 && idxTxDate === -1;
  const rows = [];
  const chargebacks = [];

  for (let r = headerIdx + 1; r < matrix.length; r += 1) {
    const line = matrix[r];
    if (!Array.isArray(line) || line.every((c) => String(c ?? '').trim() === '')) continue;

    const getVal = (i) => (i !== -1 ? String(line[i] ?? '').trim() : '');
    const recUpper = normalizeAsciiUpper(getVal(idxRecordType));
    const statusUpper = normalizeAsciiUpper(getVal(idxStatus));
    const signal = getVal(idxSignal);
    const cbDateRaw = getVal(idxCbDate);

    const grossCents = Math.abs(parseFlexibleMoneyToCents(getVal(idxGross)));
    const feeCents = Math.abs(parseFlexibleMoneyToCents(getVal(idxMdr)));
    const netRaw = getVal(idxNet);
    const netCents = netRaw ? Math.abs(parseFlexibleMoneyToCents(netRaw)) : Math.max(0, grossCents - feeCents);

    const isChargebackRow =
      isDedicatedChargebackSheet ||
      Boolean(cbDateRaw) ||
      recUpper === 'CB' ||
      recUpper === 'CC' ||
      recUpper === 'AJ' ||
      recUpper.includes('CHARGEBACK') ||
      recUpper.includes('REFUND') ||
      statusUpper.includes('CHARGEBACK') ||
      (signal === '-' && (idxReasonLabel !== -1 || idxReasonCode !== -1 || recUpper.includes('DEBIT')));

    if (isChargebackRow) {
      const kind =
        recUpper === 'CC' || recUpper.includes('REFUND') || statusUpper.includes('CANCEL')
          ? 'refund'
          : recUpper === 'AJ' || recUpper.includes('AJUST')
            ? 'debit_adjust'
            : 'chargeback';
      const norm = normalizeC6ChargebackRecord(
        {
          kind,
          dateStr: cbDateRaw || getVal(idxSettleDate) || getVal(idxTxDate),
          timeStr: getVal(idxCbHour) || getVal(idxTxHour),
          settlementDate: getVal(idxSettleDate),
          originalSaleDate: cbDateRaw ? getVal(idxTxDate) : '',
          amountCents: grossCents || netCents,
          grossCents,
          netCents,
          mdrCents: feeCents,
          nsu: getVal(idxNsu),
          authCode: getVal(idxAuth),
          tid: getVal(idxTid),
          bandeira: getVal(idxBrand),
          paymentType: getVal(idxPayType),
          terminalId: getVal(idxTerminal),
          reasonCode: getVal(idxReasonCode),
          reasonLabel: getVal(idxReasonLabel),
          status: getVal(idxStatus) || undefined
        },
        r
      );
      if (norm) chargebacks.push(norm);
      continue;
    }

    const dt = normalizeEdiDateAndTime(getVal(idxTxDate) || getVal(idxSettleDate), getVal(idxTxHour));
    if (!dt.dateStr && grossCents === 0) continue;
    const payMeta = normalizePaymentCategoryAndSubType(getVal(idxPayType));
    const settleDt = normalizeEdiDateAndTime(getVal(idxSettleDate));
    const term = getVal(idxTerminal);
    const isRejected =
      signal === '-' ||
      statusUpper.includes('NEGAD') ||
      statusUpper.includes('RECUSAD') ||
      statusUpper.includes('NAO AUTORIZ');

    rows.push({
      rowIndex: rows.length + 1,
      source: 'c6pay',
      isApproved: !isRejected && grossCents > 0,
      statusRaw: getVal(idxStatus) || 'APROVADA',
      category: payMeta.category,
      subType: payMeta.subType,
      bandeira: getVal(idxBrand),
      amountCents: grossCents,
      feeCents,
      netCents,
      nsu: getVal(idxNsu),
      authCode: getVal(idxAuth),
      tid: getVal(idxTid),
      idPdc: term,
      terminalCode: term,
      expectedSettlementDate:
        settleDt.dateStr ||
        (dt.dateStr ? (payMeta.subType === 'pix' ? dt.dateStr : nextBusinessDayIso(dt.dateStr)) : ''),
      dateStr: dt.dateStr,
      timeStr: dt.timeStr,
      secondsOfDay: dt.secondsOfDay,
      hasTime: dt.hasTime
    });
  }

  return buildFinalEdiParsedFile({
    fileName,
    rows,
    chargebacks,
    ediFormat: 'paygo_csv'
  });
}

/**
 * Faz o parse completo de qualquer conteúdo PayGo / C6 Pay EDI & Chargeback (JSON V2, Posicional/Delimitado ou CSV).
 */
export function parsePaygoEdiContent(text, { fileName = 'paygo_edi.txt' } = {}) {
  const trimmed = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return {
      fileName,
      fileType: 'unknown',
      status: 'error',
      errorMessage: 'Arquivo EDI PayGo vazio.',
      periodStart: '',
      periodEnd: '',
      warnings: [],
      rows: [],
      summary: {}
    };
  }

  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    const parsedJson = JSON.parse(trimmed);
    return parsePaygoJsonPayload(parsedJson, fileName);
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const positionalCount = lines.filter(
    (l) => POSITIONAL_EDI_PREFIX_RE.test(l.toUpperCase()) && (l.match(/\d/g) || []).length >= 4
  ).length;
  const startsWithA0 = lines.length > 0 && /^A0(?:[;|,]|[0-9A-Z\s]{6,})/i.test(lines[0]);

  if (startsWithA0 || positionalCount >= 2 || (positionalCount >= 1 && String(fileName).toLowerCase().endsWith('.edi'))) {
    return parsePaygoPositionalOrDelimitedEdi(trimmed, fileName);
  }

  const csvMatrix = parseSimpleCsvMatrix(trimmed);
  return parsePaygoEdiMatrix(csvMatrix, fileName);
}

/**
 * Converte um texto `virtualOfxText` do C6 Bank em `ParsedCashFileResult` (`fileType: 'extrato_ofx'`),
 * sem depender de import circular com `cashFileParsers.mjs`.
 */
export function parseVirtualC6OfxToParsedFile(
  ofxText,
  {
    fileName = 'C6Bank_API_Extrato.ofx',
    startDate = '',
    endDate = '',
    rulesConfig = DEFAULT_FORMULA_CONFIG
  } = {}
) {
  const text = String(ofxText || '').trim();
  const orgName = (text.match(/<ORG>([^<\r\n]+)/i) || [])[1]?.trim() || 'BANCO C6 S.A.';
  const bankId =
    (text.match(/<BANKID>([^<\r\n]+)/i) || [])[1]?.trim() ||
    (text.match(/<FID>([^<\r\n]+)/i) || [])[1]?.trim() ||
    '336';
  const acctId = (text.match(/<ACCTID>([^<\r\n]+)/i) || [])[1]?.trim() || '';
  const cleanAcct = acctId.replace(/[^a-zA-Z0-9]/g, '');
  const acctLast4 = cleanAcct ? cleanAcct.slice(-4) : '';

  const parseOfxDt = (raw) => {
    const m = String(raw || '').match(/^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})?(\d{2})?)?/);
    if (!m) return { dateStr: '', timeStr: '', secondsOfDay: 0, hasTime: false };
    const dateStr = `${m[1]}-${m[2]}-${m[3]}`;
    const hasTime = m[4] !== undefined;
    const hh = Number(m[4] || 0);
    const mm = Number(m[5] || 0);
    const ss = Number(m[6] || 0);
    return {
      dateStr,
      timeStr: hasTime ? `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}` : '',
      secondsOfDay: hh * 3600 + mm * 60 + ss,
      hasTime
    };
  };

  const dtStart = parseOfxDt((text.match(/<DTSTART>([^<\r\n]+)/i) || [])[1]?.trim() || '');
  const dtEnd = parseOfxDt((text.match(/<DTEND>([^<\r\n]+)/i) || [])[1]?.trim() || '');

  const rows = [];
  const distinctDates = new Set();
  let txMinDate = '';
  let txMaxDate = '';

  for (const match of text.matchAll(/<STMTTRN>([\s\S]*?)<\/STMTTRN>/gi)) {
    const block = match[1];
    const getTag = (tag) => (block.match(new RegExp(`<${tag}>([^<\\r\\n]+)`, 'i')) || [])[1]?.trim() || '';
    const amountCents = parseFlexibleMoneyToCents(getTag('TRNAMT'));
    const trnType = getTag('TRNTYPE').toUpperCase() || (amountCents < 0 ? 'DEBIT' : 'CREDIT');
    const dt = parseOfxDt(getTag('DTPOSTED'));
    const memo = getTag('MEMO');
    const refnum = getTag('REFNUM');
    const fitid = getTag('FITID');
    const isCredit = amountCents > 0 && trnType !== 'DEBIT';
    const ofxClass = isCredit ? classifyOfxCredit(memo, refnum, amountCents, rulesConfig) : 'debito_saida';

    if (dt.dateStr) {
      distinctDates.add(dt.dateStr);
      if (!txMinDate || dt.dateStr < txMinDate) txMinDate = dt.dateStr;
      if (!txMaxDate || dt.dateStr > txMaxDate) txMaxDate = dt.dateStr;
    }

    rows.push({
      source: 'ofx',
      bankName: orgName,
      bankId,
      acctId,
      bankKey: 'banco_336',
      bankCode: '336',
      bankLabel: 'Banco C6',
      acctLast4,
      fitid,
      refnum,
      memo,
      trnType,
      isCredit,
      ofxClass,
      category: ofxClass === 'pix_cliente' ? 'pix' : 'nao_pdv',
      amountCents,
      dateStr: dt.dateStr,
      timeStr: dt.timeStr,
      secondsOfDay: dt.secondsOfDay,
      hasTime: dt.hasTime
    });
  }

  const periodStart = [startDate, dtStart.dateStr, txMinDate].filter((d) => ISO_DATE_RE.test(d)).sort()[0] || '';
  const periodEnd =
    [endDate, dtEnd.dateStr, txMaxDate].filter((d) => ISO_DATE_RE.test(d)).sort().slice(-1)[0] || periodStart;

  return {
    fileName,
    fileType: 'extrato_ofx',
    status: 'ok',
    periodStart,
    periodEnd,
    warnings: [],
    rows,
    summary: {
      bankName: orgName,
      bankId,
      acctId,
      bankKey: 'banco_336',
      bankCode: '336',
      bankLabel: 'Banco C6',
      acctLast4,
      dtStartTime: dtStart.timeStr,
      dtEndTime: dtEnd.timeStr,
      dtEndSeconds: dtEnd.secondsOfDay,
      distinctDatesCount: distinctDates.size,
      txMinDate,
      txMaxDate,
      pixCount: rows.filter((r) => r.ofxClass === 'pix_cliente').length,
      nonPdvCount: rows.filter((r) => r.isCredit && r.ofxClass !== 'pix_cliente').length,
      debitCount: rows.filter((r) => r.ofxClass === 'debito_saida').length,
      c6ApiSync: true
    }
  };
}

/**
 * Converte a resposta de `/api/v1/cash-reconciliation/c6/sync` (ou `fetchC6BankReports`) em:
 * - `uploadedItems`: itens prontos para `CashReconciliationPage` (`files`)
 * - `extraOfxFile`: extrato OFX compactado pronto para o pool de `CashBankSettlementView` (`extraOfxFiles`)
 * - `chargebacks`: lista normalizada e deduplicada de chargebacks/devoluções/ajustes a débito
 * - `stats`: contadores consolidados
 */
export function convertC6SyncPayloadToUploadedItems(syncResponse = {}, options = {}) {
  const safeSync = syncResponse && typeof syncResponse === 'object' ? syncResponse : {};
  const startDate = String(safeSync.startDate || '').trim();
  const endDate = String(safeSync.endDate || startDate || '').trim();
  const syncedAt = String(safeSync.syncedAt || new Date().toISOString()).trim();
  const virtualOfxText = typeof safeSync.virtualOfxText === 'string' ? safeSync.virtualOfxText : '';
  const rulesConfig = options?.rulesConfig || DEFAULT_FORMULA_CONFIG;

  const rawFiles = Array.isArray(safeSync.files) ? safeSync.files : [];
  const parsedFiles = rawFiles
    .filter((f) => f && typeof f === 'object' && f.fileType)
    .map((f) => ({
      ...f,
      status: f.status || 'ok',
      warnings: Array.isArray(f.warnings) ? f.warnings : [],
      rows: Array.isArray(f.rows) ? f.rows : [],
      summary: {
        ...(f.summary && typeof f.summary === 'object' ? f.summary : {}),
        c6ApiSync: true,
        syncedAt
      }
    }));

  const hasOfxFile = parsedFiles.some((f) => f.fileType === 'extrato_ofx');
  if (!hasOfxFile && virtualOfxText.trim()) {
    const rangeSuffix = startDate && endDate ? `${startDate}_a_${endDate}` : startDate || 'sync';
    parsedFiles.unshift(
      parseVirtualC6OfxToParsedFile(virtualOfxText, {
        fileName: `C6Bank_API_Extrato_${rangeSuffix}.ofx`,
        startDate,
        endDate,
        rulesConfig
      })
    );
  }

  // Normaliza e deduplica todos os chargebacks (do topo de syncResponse + summary.ediChargebacks dos arquivos)
  const cbMap = new Map();
  const rawTopCbs = Array.isArray(safeSync.chargebacks) ? safeSync.chargebacks : [];
  rawTopCbs.forEach((cb, i) => {
    const norm = normalizeC6ChargebackRecord(cb, i);
    if (!norm) return;
    const key = `${norm.kind}|${norm.dateStr}|${norm.nsu}|${norm.authCode}|${norm.tid}|${norm.amountCents}`;
    if (!cbMap.has(key)) cbMap.set(key, norm);
  });

  for (const pf of parsedFiles) {
    const fileCbs = Array.isArray(pf.summary?.ediChargebacks) ? pf.summary.ediChargebacks : [];
    fileCbs.forEach((cb, i) => {
      const norm = normalizeC6ChargebackRecord(cb, i + 5000);
      if (!norm) return;
      const key = `${norm.kind}|${norm.dateStr}|${norm.nsu}|${norm.authCode}|${norm.tid}|${norm.amountCents}`;
      if (!cbMap.has(key)) cbMap.set(key, norm);
    });
  }

  const chargebacks = Array.from(cbMap.values());

  // Preserva chargebacks em adquirente_c6pay (se presente) para persistirem junto ao snapshot da sessão
  for (const pf of parsedFiles) {
    if (pf.fileType === 'adquirente_c6pay' && chargebacks.length > 0) {
      pf.summary = {
        ...pf.summary,
        ediChargebacks: chargebacks,
        chargebacksCount: chargebacks.length,
        chargebacksTotalCents: chargebacks.reduce((acc, c) => acc + Math.abs(c.amountCents), 0)
      };
    }
  }

  const uploadedItems = parsedFiles.map((pf, idx) => {
    const isOfx = pf.fileType === 'extrato_ofx';
    const textBody = isOfx && virtualOfxText ? virtualOfxText : undefined;
    const byteSize =
      Number(pf.fileSizeBytes) ||
      (textBody ? textBody.length : JSON.stringify(pf.rows || []).length);
    return {
      id: `c6rel_${pf.fileType}_${startDate || 'sync'}_${idx}`,
      fileName: pf.fileName || (isOfx ? 'C6Bank_API_Extrato.ofx' : `C6Pay_API_${idx + 1}.json`),
      fileSizeBytes: byteSize,
      ...(textBody ? { textContent: textBody } : {}),
      parsed: pf
    };
  });

  const ofxParsed = parsedFiles.find((f) => f.fileType === 'extrato_ofx') || null;
  const extraOfxFile = ofxParsed
    ? {
        id: `c6rel_ofx_${startDate || 'sync'}_${endDate || 'sync'}`,
        fileName: ofxParsed.fileName || `C6Bank_API_Extrato_${startDate}_a_${endDate}.ofx`,
        fileType: 'extrato_ofx',
        uploadedAt: syncedAt,
        periodStart: ofxParsed.periodStart || startDate,
        periodEnd: ofxParsed.periodEnd || endDate || ofxParsed.periodStart || startDate,
        summary: {
          bankKey: String(ofxParsed.summary?.bankKey || 'banco_336'),
          bankLabel: String(ofxParsed.summary?.bankLabel || 'Banco C6'),
          bankCode: String(ofxParsed.summary?.bankCode || '336'),
          bankName: String(ofxParsed.summary?.bankName || 'BANCO C6 S.A.'),
          acctId: String(ofxParsed.summary?.acctId || ''),
          acctLast4: String(ofxParsed.summary?.acctLast4 || ''),
          dtEndTime: String(ofxParsed.summary?.dtEndTime || ''),
          c6ApiSync: true
        },
        rows: Array.isArray(ofxParsed.rows) ? ofxParsed.rows : []
      }
    : null;

  const c6PayParsed = parsedFiles.find((f) => f.fileType === 'adquirente_c6pay') || null;
  const rawStats = safeSync.stats && typeof safeSync.stats === 'object' ? safeSync.stats : {};
  const stats = {
    statementRows: Number(rawStats.statementRows ?? (ofxParsed?.rows?.length || 0)),
    pixRows: Number(
      rawStats.pixRows ??
        (Array.isArray(ofxParsed?.rows)
          ? ofxParsed.rows.filter((r) => r?.ofxClass === 'pix_cliente').length
          : 0)
    ),
    c6PayRows: Number(rawStats.c6PayRows ?? (c6PayParsed?.rows?.length || 0)),
    chargebacksCount: Math.max(Number(rawStats.chargebacksCount || 0), chargebacks.length),
    filesCount: uploadedItems.length
  };

  return {
    uploadedItems,
    extraOfxFile,
    chargebacks,
    stats
  };
}

function isC6ApiGeneratedItem(item, targetType) {
  if (!item) return false;
  const fName = String(item.fileName || item.parsed?.fileName || '').trim();
  const fType = String(item.parsed?.fileType || item.fileType || '').trim();
  if (fType !== targetType) return false;
  if (item.parsed?.summary?.c6ApiSync) return true;
  if (targetType === 'extrato_ofx' && /^C6Bank_API_Extrato_/i.test(fName)) return true;
  if (targetType === 'adquirente_c6pay' && /^C6Pay_API_Vendas_/i.test(fName)) return true;
  return false;
}

/**
 * Mescla os arquivos capturados pelo botão `C6-Rel` na lista `files` da Conferência de Caixa,
 * substituindo capturas anteriores de `C6Bank_API_Extrato_*` e `C6Pay_API_Vendas_*` sem duplicar
 * e preservando integralmente todos os demais relatórios (PDV, Rede, Itaú, Fitas TXT).
 */
export function mergeC6UploadedItemsIntoSessionFiles(existingFiles = [], incomingUploadedItems = []) {
  const safeExisting = Array.isArray(existingFiles) ? existingFiles : [];
  const safeIncoming = Array.isArray(incomingUploadedItems) ? incomingUploadedItems : [];
  if (safeIncoming.length === 0) {
    return { files: [...safeExisting], addedCount: 0, replacedCount: 0 };
  }

  const incomingTypes = new Set(
    safeIncoming
      .filter((it) => isC6ApiGeneratedItem(it, 'extrato_ofx') || isC6ApiGeneratedItem(it, 'adquirente_c6pay'))
      .map((it) => String(it.parsed?.fileType || ''))
  );
  const incomingExactKeys = new Set(
    safeIncoming.map((it) => `${it.fileName}::${it.parsed?.fileType || ''}`)
  );

  let replacedCount = 0;
  const preserved = [];
  for (const ex of safeExisting) {
    const exType = String(ex?.parsed?.fileType || '');
    const exactKey = `${ex?.fileName || ''}::${exType}`;
    const shouldReplaceC6Api =
      (incomingTypes.has('extrato_ofx') && isC6ApiGeneratedItem(ex, 'extrato_ofx')) ||
      (incomingTypes.has('adquirente_c6pay') && isC6ApiGeneratedItem(ex, 'adquirente_c6pay')) ||
      incomingExactKeys.has(exactKey);

    if (shouldReplaceC6Api) {
      replacedCount += 1;
    } else {
      preserved.push(ex);
    }
  }

  const addedCount = Math.max(0, safeIncoming.length - replacedCount);
  return {
    files: [...preserved, ...safeIncoming],
    addedCount,
    replacedCount
  };
}

/**
 * Extrai e deduplica registros `summary.ediChargebacks` presentes em snapshots de sessões ou arquivos parseados.
 */
export function extractC6ChargebacksFromSnapshots(sessionSnapshots = [], extraChargebacks = []) {
  const map = new Map();
  const addCb = (raw, idx) => {
    const norm = normalizeC6ChargebackRecord(raw, idx);
    if (!norm) return;
    const key = `${norm.kind}|${norm.dateStr}|${norm.nsu}|${norm.authCode}|${norm.tid}|${norm.amountCents}`;
    if (!map.has(key)) map.set(key, norm);
  };

  let counter = 0;
  for (const snap of Array.isArray(sessionSnapshots) ? sessionSnapshots : []) {
    const files = Array.isArray(snap?.parsedFilesSnapshot)
      ? snap.parsedFilesSnapshot
      : Array.isArray(snap?.reconciled_summary?.parsedFilesSnapshot)
        ? snap.reconciled_summary.parsedFilesSnapshot
        : snap?.fileType
          ? [snap]
          : [];
    for (const pf of files) {
      const cbs = Array.isArray(pf?.summary?.ediChargebacks) ? pf.summary.ediChargebacks : [];
      for (const cb of cbs) {
        addCb(cb, (counter += 1));
      }
    }
  }

  for (const cb of Array.isArray(extraChargebacks) ? extraChargebacks : []) {
    addCb(cb, (counter += 1));
  }

  return Array.from(map.values());
}

function stripLeadingZeros(val) {
  return String(val || '').trim().replace(/^0+(?=\d)/, '');
}

function daysDiffAbsIso(d1, d2) {
  if (!ISO_DATE_RE.test(String(d1 || '')) || !ISO_DATE_RE.test(String(d2 || ''))) {
    return Number.POSITIVE_INFINITY;
  }
  const t1 = Date.parse(`${d1}T12:00:00Z`);
  const t2 = Date.parse(`${d2}T12:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return Number.POSITIVE_INFINITY;
  return Math.round(Math.abs(t2 - t1) / 86400000);
}

/**
 * Cruza chargebacks / cancelamentos / devoluções da C6 Bank e PayGo EDI com as vendas digitais do PDV (`saleItems`),
 * gerando:
 * - `matchedResolutions`: resoluções automáticas `status: 'chargeback'` para matches 1:1 inequívocos (ex.: mesmo NSU)
 * - `nextManualSettlementMap`: mapa mesclado respeitando eventuais decisões manuais anteriores do usuário
 * - `radarAlerts`: alertas `BankSettlementChargebackAlert` prontos para exibição direta no Radar de Chargebacks
 */
export function convertC6ChargebacksToSettlementResolutions(
  chargebacks = [],
  saleItems = [],
  existingManualMap = {}
) {
  const safeSales = Array.isArray(saleItems) ? saleItems : [];
  const safeExistingMap =
    existingManualMap && typeof existingManualMap === 'object' ? existingManualMap : {};
  const normalizedList = (Array.isArray(chargebacks) ? chargebacks : [])
    .map((cb, idx) => normalizeC6ChargebackRecord(cb, idx))
    .filter(Boolean);

  const matchedResolutions = [];
  const unmatchedChargebacks = [];
  const radarAlerts = [];
  const nextManualSettlementMap = { ...safeExistingMap };
  const nowIso = new Date().toISOString();

  for (const cb of normalizedList) {
    const cbNsuNorm = stripLeadingZeros(cb.nsu);
    const cbAmt = Math.abs(Number(cb.amountCents || 0));
    const cbGross = Math.abs(Number(cb.grossCents || cbAmt));
    const cbNet = Math.abs(Number(cb.netCents || cbAmt));

    // 1. Match exato por NSU
    const byNsu = cbNsuNorm
      ? safeSales.filter((s) => s?.nsu && stripLeadingZeros(s.nsu) === cbNsuNorm)
      : [];

    // 2. Match por data original da venda + valor bruto/líquido compatível
    const byOrigDateAndAmount =
      byNsu.length === 0 && cb.originalSaleDate
        ? safeSales.filter((s) => {
            if (s?.referenceDate !== cb.originalSaleDate) return false;
            const grossMatch = Math.abs(Number(s.grossCents || 0) - cbGross) <= 5;
            const netMatch = Math.abs(Number(s.expectedNetCents || 0) - cbNet) <= 5;
            return grossMatch || netMatch;
          })
        : [];

    // 3. Candidatos por valor nos 45 dias anteriores em canais C6 / PIX
    const byWindowCandidates =
      byNsu.length === 0 && byOrigDateAndAmount.length === 0
        ? safeSales.filter((s) => {
            if (!s) return false;
            const ch = String(s.channel || '');
            if (ch !== 'c6pay' && ch !== 'pix_conta' && ch !== 'pix_maquininha' && ch !== 'cartao_outros') {
              return false;
            }
            if (cb.dateStr && s.referenceDate && s.referenceDate > cb.dateStr) return false;
            if (cb.dateStr && s.referenceDate && daysDiffAbsIso(s.referenceDate, cb.dateStr) > 45) {
              return false;
            }
            const grossMatch = Math.abs(Number(s.grossCents || 0) - cbGross) <= 5;
            const netMatch = Math.abs(Number(s.expectedNetCents || 0) - cbNet) <= 5;
            return grossMatch || netMatch;
          })
        : [];

    const candidates =
      byNsu.length > 0
        ? byNsu
        : byOrigDateAndAmount.length > 0
          ? byOrigDateAndAmount
          : byWindowCandidates;

    const unambiguousSale =
      byNsu.length === 1
        ? byNsu[0]
        : byOrigDateAndAmount.length === 1
          ? byOrigDateAndAmount[0]
          : null;

    const alertId = `c6_edi_cb:${cb.id}`;
    const alertManual = nextManualSettlementMap[alertId] || null;
    const noteText = `C6/PayGo ${cb.status}${cb.nsu ? ` (NSU ${cb.nsu})` : ''}: ${cb.reasonLabel}`;

    if (unambiguousSale?.saleId) {
      const prevSaleRes = nextManualSettlementMap[unambiguousSale.saleId];
      if (!prevSaleRes) {
        const resObj = {
          targetKey: unambiguousSale.saleId,
          targetKind: 'sale',
          status: 'chargeback',
          settledDate: cb.settlementDate || cb.dateStr || unambiguousSale.expectedSettlementDate,
          settledAmountCents: 0,
          note: noteText,
          updatedAt: nowIso
        };
        matchedResolutions.push(resObj);
        nextManualSettlementMap[unambiguousSale.saleId] = resObj;
      }
    } else {
      unmatchedChargebacks.push(cb);
    }

    const candidateSaleIds = candidates.map((s) => s.saleId).filter(Boolean);
    const matchedSaleId = unambiguousSale?.saleId || (candidateSaleIds.length === 1 ? candidateSaleIds[0] : null);
    const isResolvedByManual =
      alertManual?.status === 'ignored' ||
      alertManual?.status === 'settled_manual' ||
      Boolean(matchedSaleId && nextManualSettlementMap[matchedSaleId]?.status === 'chargeback');

    const titlePrefix =
      cb.kind === 'refund'
        ? 'Cancelamento / Estorno C6 Pay (EDI)'
        : cb.kind === 'debit_adjust'
          ? 'Ajuste a Débito C6 Pay (EDI)'
          : cb.kind === 'pix_return'
            ? 'Devolução PIX C6 Bank (API)'
            : 'Chargeback C6 Pay / PayGo (EDI)';

    radarAlerts.push({
      alertId,
      kind: 'c6_edi_chargeback',
      severity: 'critical',
      dateStr: cb.dateStr || cb.settlementDate || cb.originalSaleDate || nowIso.slice(0, 10),
      amountCents: cbAmt,
      title: `${titlePrefix}${cb.bandeira ? ` • ${cb.bandeira}` : ''}${cb.nsu ? ` • NSU ${cb.nsu}` : ''}`,
      detail: `${cb.reasonLabel}${cb.originalSaleDate ? ` • Venda original em ${cb.originalSaleDate.split('-').reverse().join('/')}` : ''}${cb.cardNumber ? ` • Cartão ${cb.cardNumber}` : ''}`,
      bankLabel: 'Banco C6',
      ofxTxKey: null,
      ofxMemo: cb.memo,
      batchKey: unambiguousSale?.batchKey || null,
      matchedSaleId,
      candidateSaleIds,
      isResolved: isResolvedByManual,
      ...(alertManual ? { manualResolution: alertManual } : {})
    });
  }

  return {
    matchedResolutions,
    unmatchedChargebacks,
    radarAlerts,
    nextManualSettlementMap
  };
}

const C6_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Valida o campo `Client ID` da Aba 1 do modal C6-Rel, detectando imediatamente
 * quando o gerenciador de senhas do navegador injeta um endereço de e-mail por engano.
 */
export function validateC6ClientIdInput(rawValue) {
  const trimmed = String(rawValue ?? '').trim();
  if (!trimmed) {
    return {
      valid: false,
      status: 'empty',
      warningMessage: ''
    };
  }

  if (trimmed.includes('@')) {
    return {
      valid: false,
      status: 'looks_like_email',
      warningMessage:
        'O navegador preencheu um e-mail por engano! O Client ID do C6 Bank nunca é um e-mail: use o código UUID de 36 caracteres (ex.: a1b2c3d4-e5f6-7890-abcd-ef1234567890) obtido no Portal C6 Developers.'
    };
  }

  if (C6_UUID_RE.test(trimmed)) {
    return {
      valid: true,
      status: 'looks_like_uuid',
      warningMessage: ''
    };
  }

  if (trimmed.length >= 8 && !/\s/.test(trimmed)) {
    return {
      valid: true,
      status: 'custom_id',
      warningMessage:
        'Dica: o Client ID padrão do C6 Bank costuma ser um código UUID de 36 caracteres com traços (ex.: a1b2c3d4-e5f6-7890-abcd-ef1234567890). Confira se copiou o campo Client ID correto no Portal C6 Developers.'
    };
  }

  return {
    valid: false,
    status: 'custom_id',
    warningMessage:
      'O Client ID informado parece incompleto ou contém espaços inválidos. Copie o código UUID completo de 36 caracteres (ex.: a1b2c3d4-e5f6-7890-abcd-ef1234567890) obtido no Portal C6 Developers.'
  };
}

/**
 * Inspeciona no cliente o arquivo PEM (.crt ou .key) selecionado pelo usuário antes de enviar ao servidor:
 * - Bloqueia certificados A1 (.pfx/.p12) binários de Nota Fiscal ou textos sem bloco PEM.
 * - Detecta troca acidental entre Certificado Público (.crt) e Chave Privada (.key).
 * - Identifica indício de ambiente Sandbox no texto do certificado.
 */
export function inspectC6PemUploadClientSide(pemText, expectedTarget = 'cert') {
  const trimmed = String(pemText ?? '').trim();
  if (!trimmed || !trimmed.includes('-----BEGIN')) {
    return {
      ok: false,
      code: 'NOT_PEM_OR_PFX',
      message:
        'Este arquivo não está em formato PEM (.crt/.key). Atenção: não use o certificado A1 (.pfx/.p12) de Nota Fiscal; o C6 Bank exige o par .crt e .key exclusivo da API BaaS.'
    };
  }

  const hasBeginCertificate = /-----BEGIN\s+(?:TRUSTED\s+)?CERTIFICATE-----/i.test(trimmed);
  const hasPrivateKey = /PRIVATE\s+KEY/i.test(trimmed);

  if (expectedTarget === 'cert' && hasPrivateKey && !hasBeginCertificate) {
    return {
      ok: false,
      code: 'SWAPPED_KEY_IN_CERT',
      message:
        'Você selecionou a Chave Privada (.key) no campo do Certificado Público (.crt). Selecione este arquivo no botão ao lado ("Chave Privada RSA .key")!'
    };
  }

  if (expectedTarget === 'key' && hasBeginCertificate && !hasPrivateKey) {
    return {
      ok: false,
      code: 'SWAPPED_CERT_IN_KEY',
      message:
        'Você selecionou o Certificado Público (.crt) no campo da Chave Privada (.key). Selecione este arquivo no primeiro botão ("Certificado Público .crt")!'
    };
  }

  const detectedEnvironmentHint = /baas-api-sandbox|sandbox/i.test(trimmed) ? 'sandbox' : null;

  return {
    ok: true,
    code: 'VALID_PEM',
    detectedEnvironmentHint
  };
}

export const C6_CREDENTIAL_FIELD_GUIDES = Object.freeze({
  quickSteps: Object.freeze({
    whereToFind:
      'Portal C6 Developers (developers.c6bank.com.br) ou Portal Web C6 Empresas ➔ menu Integrações / APIs BaaS (ou kit técnico enviado pelo gerente BaaS do C6 Bank).',
    howToFill:
      'Siga os 3 passos: (1) copie o Client ID e Client Secret da sua aplicação; (2) envie o par de arquivos mTLS (.crt e .key); (3) clique em Testar Homologação C6 Agora e depois em Salvar Configuração Segura.',
    formatExample: 'Client ID (UUID) + Client Secret + Certificado (.crt) + Chave Privada (.key)',
    importantNote:
      'Importante: NÃO é o certificado A1 (.pfx/.p12) do contador usado para emitir Nota Fiscal; são os 2 arquivos exclusivos (.crt e .key) da API BaaS do C6 Bank.',
    steps: Object.freeze([
      Object.freeze({
        stepNumber: 1,
        title: 'Passo 1 — Portal C6 Developers / Gerente BaaS',
        description:
          'Acesse developers.c6bank.com.br (ou Portal Web C6 Empresas ➔ Integrações / APIs BaaS), habilite os escopos Extrato, PIX e C6 Pay na aplicação da empresa e copie o Client ID e o Client Secret.'
      }),
      Object.freeze({
        stepNumber: 2,
        title: 'Passo 2 — Par de Certificados mTLS (.crt e .key)',
        description:
          'No menu Certificados mTLS do painel C6 Developers (ou no pacote .zip enviado pelo suporte BaaS do C6 Bank), baixe os 2 arquivos da API: o Certificado Público (.crt) e a Chave Privada (.key).'
      }),
      Object.freeze({
        stepNumber: 3,
        title: 'Passo 3 — Testar & Ativar 1-Clique',
        description:
          'Clique em "⚡ Testar Homologação C6 Agora" para validar os 6 itens de conexão abaixo e, em seguida, clique em "Salvar Configuração Segura" para liberar o botão C6-Rel em 1 clique.'
      })
    ])
  }),
  environment: Object.freeze({
    whereToFind:
      'Definido conforme a origem da sua credencial no Portal C6 Developers: credenciais de testes usam Sandbox; credenciais vinculadas à conta PJ real usam Produção.',
    howToFill:
      'Escolha Sandbox (Homologação) apenas para testar chaves fictícias (baas-api-sandbox.c6bank.info) sem tocar na conta real, ou Produção (Conta Real) para puxar o extrato, PIX e C6 Pay reais da empresa (baas-api.c6bank.info).',
    formatExample: 'Sandbox (baas-api-sandbox.c6bank.info) ou Produção (baas-api.c6bank.info)',
    importantNote:
      'Ao selecionar o arquivo .crt abaixo, o sistema lê o certificado X.509 e identifica automaticamente se ele pertence ao ambiente Sandbox ou Produção.'
  }),
  oneClickToggle: Object.freeze({
    whereToFind:
      'Controle interno do sistema localizado à direita da barra de Host mTLS nesta própria janela.',
    howToFill:
      'Mantenha marcado para que o botão "C6-Rel" no topo da Conferência de Caixa e da Conciliação de Recebimentos Banco dispare a captura automática em 1 clique sem abrir configurações.',
    formatExample: 'Marcado = Captura direta em 1 clique | Desmarcado = Abre este painel antes de sincronizar',
    importantNote:
      'Se desmarcar esta opção, suas credenciais continuam salvas no cofre, mas clicar em C6-Rel abrirá esta central em vez de sincronizar direto.'
  }),
  clientId: Object.freeze({
    whereToFind:
      'Portal C6 Developers (developers.c6bank.com.br) ➔ Aplicações / Credenciais OAuth2, ou no arquivo de credenciais do kit BaaS enviado pelo C6 Bank.',
    howToFill:
      'Cole o código UUID de 36 caracteres com traços da sua aplicação. Nunca preencha com seu e-mail pessoal, login do banco ou CNPJ.',
    formatExample: 'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    importantNote:
      'Atenção: se o navegador tentar preencher seu e-mail salvo neste campo, limpe-o e cole apenas o UUID técnico gerado no C6 Developers.'
  }),
  clientSecret: Object.freeze({
    whereToFind:
      'Gerado junto com o Client ID no Portal C6 Developers no momento em que a credencial OAuth2 da aplicação é criada (ou entregue no kit BaaS).',
    howToFill:
      'Cole a chave secreta alfanumérica (~32 caracteres) exatamente como fornecida pelo C6. Após salvar pela primeira vez, deixe em branco se não quiser trocá-la.',
    formatExample: 'Chave alfanumérica de ~32 caracteres (ex.: K9mP2x... — nunca a senha do app)',
    importantNote:
      'Não é a senha do aplicativo C6 Empresas, nem a senha de transação de 4/6 dígitos e nem a senha do seu e-mail.'
  }),
  mtlsPairOverview: Object.freeze({
    whereToFind:
      'Portal C6 Developers / C6 Empresas Web ➔ Integrações BaaS ➔ Certificados mTLS (gerados via CSR) ou no pacote .zip enviado pela equipe técnica BaaS do C6 Bank.',
    howToFill:
      'Envie sempre os 2 arquivos que formam o par criptográfico: primeiro o Certificado Público (.crt / .pem) assinado pelo C6 e ao lado a Chave Privada (.key / .pem) correspondente.',
    formatExample: 'certificado_c6.crt (público) + chave_privada_c6.key (privada)',
    importantNote:
      'Não confunda com o certificado digital e-CNPJ A1 (.pfx / .p12) usado pelo contador para emitir Nota Fiscal (NF-e/NFC-e): o mTLS do C6 usa um par .crt e .key próprio da API.'
  }),
  publicCertCrt: Object.freeze({
    whereToFind:
      'No pacote de certificados mTLS baixado no Portal C6 Developers após o C6 assinar seu certificado, ou no .zip técnico enviado pelo suporte BaaS C6.',
    howToFill:
      'Clique em "Selecionar arquivo .crt" e escolha o arquivo com extensão .crt, .pem ou .cer (ou cole o texto iniciado por -----BEGIN CERTIFICATE-----).',
    formatExample: '-----BEGIN CERTIFICATE----- ... -----END CERTIFICATE-----',
    importantNote:
      'Este é o arquivo público assinado pelo C6 Bank. Se você selecionar o arquivo .key por engano aqui, o sistema avisará na hora.'
  }),
  privateKeyRsa: Object.freeze({
    whereToFind:
      'Gerada no exato momento da criação do pedido de certificado (CSR) mTLS ou entregue junto com o .crt dentro do kit técnico .zip do C6 Bank.',
    howToFill:
      'Clique em "Selecionar arquivo .key" e escolha o arquivo com extensão .key ou .pem correspondente ao certificado ao lado.',
    formatExample: '-----BEGIN PRIVATE KEY----- ou -----BEGIN RSA PRIVATE KEY-----',
    importantNote:
      'Guardada com criptografia militar AES-256-GCM no servidor e jamais exposta no navegador após o envio.'
  }),
  cnpj: Object.freeze({
    whereToFind:
      'Cartão CNPJ ou cabeçalho do extrato da empresa titular da conta corrente C6 Bank PJ.',
    howToFill:
      'Digite os 14 dígitos numéricos do CNPJ (com ou sem pontuação). Este campo é opcional.',
    formatExample: '00000000000191 (14 dígitos numéricos)',
    importantNote:
      'Opcional porque o sistema já utiliza automaticamente o CNPJ do cadastro da loja ou extrai direto de dentro do certificado .crt.'
  }),
  accountId: Object.freeze({
    whereToFind:
      'App C6 Empresas ou Web Banking C6 ➔ toque no Perfil / Dados da Conta no topo da tela inicial.',
    howToFill:
      'Informe o número da conta corrente com dígito verificador caso queira fixar uma conta específica, ou deixe em branco.',
    formatExample: '1234567-8',
    importantNote:
      'Pode deixar em branco quando o seu Client ID acessa apenas 1 conta corrente PJ; preencha apenas se houver múltiplas contas/filiais no mesmo acesso BaaS.'
  }),
  paygoOptional: Object.freeze({
    whereToFind:
      'Portal Desenvolvedor PayGo / C6 Pay (paygodev.readme.io) — somente para empresas que contrataram credencial direta separada da API EDI PayGo.',
    howToFill:
      'Deixe totalmente em branco se sua C6 Pay já estiver integrada pela conta C6 acima (mTLS) ou se preferir importar arquivos EDI na 3ª aba. Preencha apenas se possuir token/login exclusivo do portal técnico PayGo.',
    formatExample: 'Bearer Token EDI ou Login + Senha do Portal Técnico PayGo',
    importantNote:
      'Em 95% das lojas C6 Bank, não é necessário preencher estes campos extras porque as liquidações PAYGO e vendas C6 Pay já vêm pelo mTLS ou pela 3ª aba.',
    subFields: Object.freeze({
      token: Object.freeze({
        label: 'Bearer Token EDI PayGo (Opcional)',
        whereToFind: 'Portal Técnico PayGo (paygodev.readme.io) ➔ Chaves de API / Token EDI.',
        howToFill: 'Cole o token Bearer de API caso a PayGo tenha emitido uma chave estática (sem a palavra Bearer).'
      }),
      email: Object.freeze({
        label: 'Login / Usuário Portal PayGo (Opcional)',
        whereToFind: 'E-mail técnico cadastrado especificamente no Portal de Conciliação EDI PayGo.',
        howToFill: 'Preencha somente se utilizar autenticação por usuário/senha na API EDI PayGo em vez de Token.'
      }),
      password: Object.freeze({
        label: 'Senha Portal PayGo (Opcional)',
        whereToFind: 'Senha correspondente ao usuário técnico do Portal EDI PayGo.',
        howToFill: 'Senha exclusiva da API EDI PayGo (não é a senha do C6 Bank nem do seu e-mail pessoal).'
      })
    })
  })
});
