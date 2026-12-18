/**
 * Motor Puro & Read-Only de Conciliação de Recebimentos Bancários (OFX × Vendas PDV × Adquirentes)
 * e Detecção de Retenções, Atrasos D+1 e Chargebacks / Estornos.
 *
 * Responsabilidades:
 * 1. Cálculo de data esperada de liquidação bancária (`D+0` PIX Conta vs `D+1 útil` Cartões / Maquininhas,
 *    rolando fins de semana e feriados nacionais fixos para o próximo dia útil).
 * 2. Concatenação e deduplicação determinística por `FITID` / assinatura canônica de múltiplos extratos OFX
 *    e planilhas bancárias genéricas (sessões salvas + uploads extras de 7, 15, 30 ou 90 dias).
 * 3. Cruzamento de vendas digitais do PDV com relatórios C6 Pay e Rede (enriquecendo MDR, líquido esperado,
 *    NSU e bandeira), formação de lotes diários e lotes consolidados de fim de semana (Sex+Sáb+Dom -> Seg),
 *    pareamento com liquidações bancárias (incluindo múltiplas linhas Débito + Crédito no mesmo dia),
 *    detecção de faltas parciais (`partial_shortage`) com apontamento de vendas suspeitas e radar de chargebacks.
 */

import { addDaysIso, identifyBankInstitution } from './cashFileParsers.mjs';
import { OPERATIONAL_DAY_CUTOFF_SEC, normalizeAsciiUpper, normalizePdvPayment } from './cashFormulaRules.mjs';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const BATCH_SETTLEMENT_TOLERANCE_CENTS = 15;
export const SINGLE_SUSPECT_TOLERANCE_CENTS = 150;
export const PAIR_SUSPECT_TOLERANCE_CENTS = 50;
export const MADRUGADA_CUTOFF_SEC = OPERATIONAL_DAY_CUTOFF_SEC; // 00:00:00 até 04:59:59 (< 05:00 = dia anterior)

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

const REVERSAL_DEBIT_MEMO_RE =
  /(CHARGEBACK|ESTORNO|DEVOLUCAO|CONTESTAC|CANCELAMENTO|AJUSTE\s+A\s+DEBITO|REVERSAO)/;

const ACQUIRER_SETTLEMENT_MEMO_RE =
  /(PAYGO|C6PAY|C6\s+PAY|REDE\s|(?:\bREDE\b)|REDECARD|CIELO|STONE|GETNET|PAGSEGURO|ANTECIP|CART\.\s*DEBIT|CART\.\s*CRED|CART\s+DEBIT|CART\s+CRED|LIQUIDACAO)/;

const DIRECT_CUSTOMER_PIX_PREFIX_RE =
  /^(?:PIX\s+(?:QR\s+CODE\s+)?RECEBIDO\s+DE|TRANSFERENCIA\s+PIX\s+RECEBIDA\s+DE|CREDITO\s+PIX\s+DE)\b/;

const CHANNEL_LABELS = Object.freeze({
  pix_conta: 'PIX Conta',
  c6pay: 'C6 Pay',
  rede: 'Rede',
  pix_maquininha: 'PIX Maquininha',
  cartao_outros: 'Outros Cartões',
  cartao: 'Cartão'
});

const ACQUIRER_LABELS = Object.freeze({
  c6pay: 'C6 Pay',
  rede: 'Rede',
  pix_maquininha: 'PIX Maquininha',
  cartao_outros: 'Outros Cartões'
});

const STATUS_LABELS = Object.freeze({
  settled: 'Liquidado no Banco',
  settled_consolidated: 'Liquidado (Lote Fim de Semana)',
  partial_shortage: 'Pago c/ Diferença (Falta no Lote)',
  awaiting_ofx: 'Falta Extrato OFX da Data',
  in_transit: 'Em Trânsito (No Prazo D+1)',
  overdue_unpaid: 'Em Atraso / Não Entrou no Banco',
  chargeback: 'Chargeback / Estorno'
});

function formatDateBrShort(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}` : String(isoDate || '');
}

function formatBrlFromCents(cents) {
  const num = Math.round(Number(cents || 0));
  const abs = Math.abs(num);
  const sign = num < 0 ? '-' : '';
  const intPart = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const decPart = String(abs % 100).padStart(2, '0');
  return `${sign}R$ ${intPart},${decPart}`;
}

function parseTimeToSeconds(timeStr, fallbackSec = null) {
  const raw = String(timeStr || '').trim();
  const m = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    const hh = Number(m[1]) || 0;
    const mm = Number(m[2]) || 0;
    const ss = Number(m[3] || 0);
    return hh * 3600 + mm * 60 + ss;
  }
  if (typeof fallbackSec === 'number' && Number.isFinite(fallbackSec) && fallbackSec >= 0) {
    return Math.round(fallbackSec);
  }
  return null;
}

function daysBetweenIso(startIso, endIso) {
  if (!ISO_DATE_RE.test(String(startIso || '')) || !ISO_DATE_RE.test(String(endIso || ''))) {
    return Number.POSITIVE_INFINITY;
  }
  const tStart = Date.parse(`${startIso}T12:00:00Z`);
  const tEnd = Date.parse(`${endIso}T12:00:00Z`);
  if (!Number.isFinite(tStart) || !Number.isFinite(tEnd)) return Number.POSITIVE_INFINITY;
  return Math.round((tEnd - tStart) / 86400000);
}

/**
 * Verifica se uma data ISO (`YYYY-MM-DD`) é dia útil bancário no Brasil
 * (segunda a sexta, exceto feriados nacionais fixos).
 */
export function isBusinessDayIso(dateIso) {
  const clean = String(dateIso || '').trim();
  if (!ISO_DATE_RE.test(clean)) return false;
  const dt = new Date(`${clean}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return false;
  const dow = dt.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const mmdd = clean.slice(5, 10);
  if (FIXED_BR_HOLIDAYS_SET.has(mmdd)) return false;
  return true;
}

/**
 * Calcula a data esperada de liquidação no banco para uma venda digital:
 * - `'pix_conta'`: `D+0` (própria data da venda).
 * - Demais canais (`'c6pay' | 'rede' | 'pix_maquininha' | 'cartao_outros' | 'cartao'`):
 *   próximo dia útil bancário (`D+1 útil`), rolando Sex/Sáb/Dom e feriados fixos para o próximo dia útil.
 */
export function resolveExpectedSettlementDate(saleDateIso, channel) {
  const cleanDate = String(saleDateIso || '').trim();
  if (!ISO_DATE_RE.test(cleanDate)) return '';

  const cleanChannel = String(channel || '').trim().toLowerCase();
  if (cleanChannel === 'pix_conta') {
    return cleanDate;
  }

  let candidate = addDaysIso(cleanDate, 1);
  let safety = 0;
  while (candidate && !isBusinessDayIso(candidate) && safety < 15) {
    candidate = addDaysIso(candidate, 1);
    safety += 1;
  }
  return candidate;
}

function inferAcquirerHintFromMemo(memoUpper, rawMemoUpper = '') {
  if (/(PAYGO|C6PAY|C6\s+PAY)/.test(memoUpper)) {
    return 'c6pay';
  }
  if (rawMemoUpper.includes('REDE ') || /(\bREDE\b|REDECARD)/.test(memoUpper)) {
    return 'rede';
  }
  if (/(CIELO|STONE|GETNET|PAGSEGURO|ANTECIP|CART\.?\s*DEBIT|CART\.?\s*CRED|LIQUIDACAO)/.test(memoUpper)) {
    return 'other';
  }
  return null;
}

function classifyOfxSettlementEntry(row, isDebit, memoUpper, rawMemoUpper) {
  if (isDebit) {
    if (REVERSAL_DEBIT_MEMO_RE.test(memoUpper)) {
      return {
        entryKind: 'chargeback_or_reversal',
        acquirerHint: inferAcquirerHintFromMemo(memoUpper, rawMemoUpper)
      };
    }
    return { entryKind: 'other_debit', acquirerHint: null };
  }

  const isDirectCustomerPix = DIRECT_CUSTOMER_PIX_PREFIX_RE.test(memoUpper);
  const matchesAcquirerSettlement =
    !isDirectCustomerPix &&
    (row?.ofxClass === 'liquidacao_maquininha' ||
      rawMemoUpper.includes('REDE ') ||
      ACQUIRER_SETTLEMENT_MEMO_RE.test(memoUpper));

  if (matchesAcquirerSettlement) {
    const hint = inferAcquirerHintFromMemo(memoUpper, rawMemoUpper) || 'other';
    return { entryKind: 'acquirer_settlement', acquirerHint: hint };
  }

  const refTrim = String(row?.refnum || '').trim();
  if (row?.ofxClass === 'pix_cliente' || memoUpper.includes('PIX') || UUID_RE.test(refTrim)) {
    return { entryKind: 'pix_credit', acquirerHint: null };
  }

  return { entryKind: 'other_credit', acquirerHint: null };
}

function resolveBankMetaForFileAndRow(file, row) {
  const sum = file?.summary && typeof file.summary === 'object' ? file.summary : {};
  const rowBankKey = String(row?.bankKey || '').trim();
  const sumBankKey = String(sum?.bankKey || '').trim();
  const rowBankLabel = String(row?.bankLabel || '').trim();
  const sumBankLabel = String(sum?.bankLabel || '').trim();
  const rowAcctLast4 = String(row?.acctLast4 || '').trim();
  const sumAcctLast4 = String(sum?.acctLast4 || '').trim();

  if (rowBankKey && rowBankLabel) {
    return {
      bankKey: rowBankKey,
      bankLabel: rowBankLabel,
      acctLast4: rowAcctLast4 || sumAcctLast4
    };
  }
  if (sumBankKey && sumBankLabel) {
    return {
      bankKey: sumBankKey,
      bankLabel: sumBankLabel,
      acctLast4: rowAcctLast4 || sumAcctLast4
    };
  }

  const identified = identifyBankInstitution({
    bankName: String(row?.bankName || sum?.bankName || rowBankLabel || sumBankLabel || ''),
    bankId: String(row?.bankId || sum?.bankId || sum?.bankCode || ''),
    acctId: String(row?.acctId || sum?.acctId || rowAcctLast4 || sumAcctLast4 || ''),
    fileName: String(file?.fileName || '')
  });

  return {
    bankKey: rowBankKey || sumBankKey || identified.bankKey || 'banco_ofx',
    bankLabel: rowBankLabel || sumBankLabel || identified.bankLabel || 'Banco OFX',
    acctLast4: rowAcctLast4 || sumAcctLast4 || identified.acctLast4 || ''
  };
}

function extractFilesFromSessionSnapshot(snap) {
  if (!snap || typeof snap !== 'object') return [];
  if (Array.isArray(snap.parsedFilesSnapshot)) return snap.parsedFilesSnapshot;
  if (Array.isArray(snap.reconciled_summary?.parsedFilesSnapshot)) {
    return snap.reconciled_summary.parsedFilesSnapshot;
  }
  return [];
}

/**
 * Concatena e deduplica de forma determinística todos os extratos `extrato_ofx` e `extrato_generico`
 * vindos das sessões salvas e dos arquivos OFX complementares enviados na tela de Recebimentos.
 */
export function deduplicateAndConcatenateOfxPool({
  sessionSnapshots = [],
  extraOfxFiles = []
} = {}) {
  const fileDescriptors = [];

  for (const snap of Array.isArray(sessionSnapshots) ? sessionSnapshots : []) {
    const sessionId = String(snap?.sessionId || snap?.id || '');
    const referenceDate = String(snap?.referenceDate || snap?.reference_date || '');
    const files = extractFilesFromSessionSnapshot(snap);
    files.forEach((file, fIdx) => {
      if (!file || (file.fileType !== 'extrato_ofx' && file.fileType !== 'extrato_generico')) return;
      fileDescriptors.push({
        sourceOrigin: 'session_snapshot',
        sourceSessionId: sessionId || undefined,
        sourceId: `session:${sessionId || referenceDate}:${fIdx}:${file.fileName || 'ofx'}`,
        sourceFileName: String(file.fileName || `extrato_${referenceDate || 'sessao'}.ofx`),
        file
      });
    });
  }

  (Array.isArray(extraOfxFiles) ? extraOfxFiles : []).forEach((file, fIdx) => {
    if (!file) return;
    if (file.fileType && file.fileType !== 'extrato_ofx' && file.fileType !== 'extrato_generico') {
      return;
    }
    fileDescriptors.push({
      sourceOrigin: 'extra_upload',
      sourceSessionId: undefined,
      sourceId: `extra:${file.id || fIdx}:${file.fileName || 'ofx'}`,
      sourceFileName: String(file.fileName || `extrato_extra_${fIdx + 1}.ofx`),
      file
    });
  });

  const txByKey = new Map();
  const coverageMap = new Map();
  let duplicateCount = 0;
  let totalRawRows = 0;

  const ensureCoverageBucket = (bankKey, bankLabel, acctLast4) => {
    const covKey = `${bankKey}|${acctLast4 || ''}`;
    let bucket = coverageMap.get(covKey);
    if (!bucket) {
      bucket = {
        bankKey,
        bankLabel,
        acctLast4: acctLast4 || '',
        minDate: '',
        maxDate: '',
        creditsCount: 0,
        debitsCount: 0,
        creditsCents: 0,
        debitsCents: 0,
        _sourceIds: new Set()
      };
      coverageMap.set(covKey, bucket);
    } else if (
      (!bucket.bankLabel || bucket.bankLabel === 'Banco OFX') &&
      bankLabel &&
      bankLabel !== 'Banco OFX'
    ) {
      bucket.bankLabel = bankLabel;
    }
    return bucket;
  };

  const expandBucketDates = (bucket, dateCandidate) => {
    const d = String(dateCandidate || '').trim();
    if (!ISO_DATE_RE.test(d)) return;
    if (!bucket.minDate || d < bucket.minDate) bucket.minDate = d;
    if (!bucket.maxDate || d > bucket.maxDate) bucket.maxDate = d;
  };

  for (const desc of fileDescriptors) {
    const { file, sourceOrigin, sourceSessionId, sourceId, sourceFileName } = desc;
    const rows = Array.isArray(file?.rows) ? file.rows : [];
    const fileLevelBank = resolveBankMetaForFileAndRow(file, null);
    const fileBucket = ensureCoverageBucket(
      fileLevelBank.bankKey,
      fileLevelBank.bankLabel,
      fileLevelBank.acctLast4
    );
    fileBucket._sourceIds.add(sourceId);
    expandBucketDates(fileBucket, file?.periodStart);
    expandBucketDates(fileBucket, file?.periodEnd);

    const perFileNoFitidOccurrences = new Map();

    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const dateStr = String(row.dateStr || '').trim();
      if (!ISO_DATE_RE.test(dateStr)) continue;

      const rawAmount = Math.round(Number(row.amountCents || 0));
      if (!Number.isFinite(rawAmount) || rawAmount === 0) continue;
      totalRawRows += 1;

      const trnTypeRaw = String(row.trnType || '').trim().toUpperCase();
      const isDebit = rawAmount < 0 || trnTypeRaw === 'DEBIT' || row.isCredit === false;
      const signedAmountCents = isDebit ? -Math.abs(rawAmount) : Math.abs(rawAmount);
      const trnType = trnTypeRaw || (isDebit ? 'DEBIT' : 'CREDIT');

      const bankMeta = resolveBankMetaForFileAndRow(file, row);
      const bucket = ensureCoverageBucket(bankMeta.bankKey, bankMeta.bankLabel, bankMeta.acctLast4);
      bucket._sourceIds.add(sourceId);
      expandBucketDates(bucket, dateStr);

      const timeStr = String(row.timeStr || '').trim();
      const memo = String(row.memo || row.description || '').trim();
      const rawMemoUpper = String(memo || '').toUpperCase();
      const normalizedMemo = normalizeAsciiUpper(memo);
      const fitid = String(row.fitid ?? '').trim();
      const refnum = String(row.refnum ?? '').trim();

      let txKey;
      if (fitid) {
        txKey = `${bankMeta.bankKey}|${fitid}`;
      } else {
        const baseKey = `${bankMeta.bankKey}|${dateStr}|${timeStr}|${signedAmountCents}|${normalizedMemo}`;
        const occ = (perFileNoFitidOccurrences.get(baseKey) || 0) + 1;
        perFileNoFitidOccurrences.set(baseKey, occ);
        txKey = occ === 1 ? baseKey : `${baseKey}|#${occ}`;
      }

      if (txByKey.has(txKey)) {
        duplicateCount += 1;
        continue;
      }

      const { entryKind, acquirerHint } = classifyOfxSettlementEntry(
        row,
        isDebit,
        normalizedMemo,
        rawMemoUpper
      );

      const entry = {
        txKey,
        sourceOrigin,
        sourceFileName,
        ...(sourceSessionId ? { sourceSessionId } : {}),
        bankKey: bankMeta.bankKey,
        bankLabel: bankMeta.bankLabel,
        acctLast4: bankMeta.acctLast4,
        dateStr,
        timeStr,
        trnType,
        isCredit: !isDebit,
        memo,
        fitid,
        refnum,
        amountCents: signedAmountCents,
        entryKind,
        acquirerHint,
        linkedTargetKey: null,
        linkedLabel: null
      };

      txByKey.set(txKey, entry);

      if (signedAmountCents < 0) {
        bucket.debitsCount += 1;
        bucket.debitsCents += Math.abs(signedAmountCents);
      } else {
        bucket.creditsCount += 1;
        bucket.creditsCents += signedAmountCents;
      }
    }
  }

  const entries = Array.from(txByKey.values()).sort((a, b) => {
    if (a.dateStr !== b.dateStr) return b.dateStr.localeCompare(a.dateStr);
    if (a.timeStr !== b.timeStr) return b.timeStr.localeCompare(a.timeStr);
    return a.txKey.localeCompare(b.txKey);
  });

  const banksCoverage = Array.from(coverageMap.values())
    .filter((b) => b.creditsCount > 0 || b.debitsCount > 0 || Boolean(b.minDate || b.maxDate))
    .map(({ _sourceIds, ...rest }) => ({
      ...rest,
      sourceFilesCount: _sourceIds.size
    }))
    .sort((a, b) => a.bankLabel.localeCompare(b.bankLabel) || a.acctLast4.localeCompare(b.acctLast4));

  return {
    entries,
    ofxTimeline: entries,
    banksCoverage,
    duplicateCount,
    totalRawRows
  };
}

function deduplicateCanonicalSessions(sessionSnapshots = []) {
  const byKey = new Map();

  for (const raw of Array.isArray(sessionSnapshots) ? sessionSnapshots : []) {
    if (!raw || typeof raw !== 'object') continue;
    const referenceDate = String(raw.referenceDate || raw.reference_date || '').trim();
    if (!ISO_DATE_RE.test(referenceDate)) continue;
    const shiftLabel = String(raw.shiftLabel || raw.shift_label || 'Diário').trim() || 'Diário';
    const sessionId = String(raw.sessionId || raw.id || '').trim();
    const closedAt = raw.closedAt ?? raw.closed_at ?? null;
    const status = String(raw.status || '').trim();
    const updatedAt = String(raw.updatedAt || raw.updated_at || raw.created_at || '').trim();
    const operatorName = String(raw.operatorName || raw.operator_name || '').trim();
    const storeName = String(raw.storeName || raw.store_name || '').trim();
    const parsedFilesSnapshot = extractFilesFromSessionSnapshot(raw);

    const candidate = {
      sessionId,
      referenceDate,
      shiftLabel,
      storeName,
      operatorName,
      status,
      closedAt,
      updatedAt,
      parsedFilesSnapshot,
      isClosed: Boolean(closedAt) || status === 'closed'
    };

    const dedupKey = `${referenceDate}|${shiftLabel}`;
    const existing = byKey.get(dedupKey);
    if (!existing) {
      byKey.set(dedupKey, candidate);
      continue;
    }

    const candHasFiles = candidate.parsedFilesSnapshot.length > 0;
    const existHasFiles = existing.parsedFilesSnapshot.length > 0;
    if (candHasFiles !== existHasFiles) {
      if (candHasFiles) byKey.set(dedupKey, candidate);
      continue;
    }

    if (candidate.isClosed !== existing.isClosed) {
      if (candidate.isClosed) byKey.set(dedupKey, candidate);
      continue;
    }

    if (candidate.updatedAt > existing.updatedAt) {
      byKey.set(dedupKey, candidate);
    }
  }

  return Array.from(byKey.values()).sort(
    (a, b) =>
      a.referenceDate.localeCompare(b.referenceDate) ||
      a.shiftLabel.localeCompare(b.shiftLabel) ||
      a.sessionId.localeCompare(b.sessionId)
  );
}

function inferCardChannelFromAdmin(formaPagto, administradora) {
  const combined = normalizeAsciiUpper(`${formaPagto || ''} ${administradora || ''}`);
  if (combined.includes('C6') || combined.includes('PAYGO')) return 'c6pay';
  if (combined.includes('REDE')) return 'rede';
  return 'cartao_outros';
}

function inferBandeiraFromAdmin(administradora) {
  const upper = normalizeAsciiUpper(administradora);
  if (upper.includes('MASTER')) return 'Mastercard';
  if (upper.includes('VISA')) return 'Visa';
  if (upper.includes('ELO')) return 'Elo';
  if (upper.includes('AMEX') || upper.includes('AMERICAN')) return 'Amex';
  if (upper.includes('HIPER')) return 'Hipercard';
  if (upper.includes('ALELO')) return 'Alelo';
  if (upper.includes('SODEXO') || upper.includes('PLUXEE')) return 'Pluxee/Sodexo';
  if (upper.includes('TICKET')) return 'Ticket';
  if (upper.includes('VR')) return 'VR';
  return '';
}

function computeTimeProximitySec(pdvRow, acqRow) {
  const pdvSec = parseTimeToSeconds(pdvRow?.timeStr, pdvRow?.secondsOfDay);
  const acqSec = parseTimeToSeconds(acqRow?.timeStr, acqRow?.secondsOfDay);
  if (pdvSec === null || acqSec === null) return 1800; // neutro (30 min) quando sem horário
  let diff = Math.abs(pdvSec - acqSec);
  // Ajuste de relógio 12h AM/PM ocasional em planilhas da Rede
  if (acqRow?.source === 'rede' && acqSec < 12 * 3600 && pdvSec >= 12 * 3600) {
    diff = Math.min(diff, Math.abs(pdvSec - (acqSec + 12 * 3600)));
  }
  return diff;
}

function filterSessionRowsByCompetenceDate(rows, referenceDate) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  if (!ISO_DATE_RE.test(referenceDate)) return rows;

  const nextDay = addDaysIso(referenceDate, 1);
  const datedRows = rows.filter((r) => ISO_DATE_RE.test(String(r?.dateStr || '')));
  if (datedRows.length === 0) return rows;

  const inCompetence = rows.filter((r) => {
    const d = String(r?.dateStr || '').trim();
    if (!ISO_DATE_RE.test(d)) return true;
    if (d === referenceDate) return true;
    if (d === nextDay) {
      const sec = parseTimeToSeconds(r?.timeStr, r?.secondsOfDay);
      return sec !== null && sec < MADRUGADA_CUTOFF_SEC;
    }
    return false;
  });

  return inCompetence;
}

function extractSalesAndNonBankFromSessions(canonicalSessions) {
  const nonBankSummary = {
    cashSalesCents: 0,
    cashSalesCount: 0,
    pendingSalesCents: 0,
    pendingSalesCount: 0
  };

  const saleItems = [];
  const seenAcquirerOnlyFingerprints = new Set();

  for (const session of canonicalSessions) {
    const { sessionId, referenceDate, shiftLabel, operatorName: sessionOperator, parsedFilesSnapshot } = session;
    const sessionScope = sessionId || `${referenceDate}_${shiftLabel}`;

    const pdvFiles = parsedFilesSnapshot.filter((f) => f && f.fileType === 'pdv_vendas');
    const c6Files = parsedFilesSnapshot.filter((f) => f && f.fileType === 'adquirente_c6pay');
    const redeFiles = parsedFilesSnapshot.filter((f) => f && f.fileType === 'adquirente_rede');

    const rawPdvRows = pdvFiles.flatMap((f) => (Array.isArray(f.rows) ? f.rows : []));
    const pdvRows = filterSessionRowsByCompetenceDate(rawPdvRows, referenceDate);

    const rawAcqRows = [
      ...c6Files.flatMap((f) =>
        (Array.isArray(f.rows) ? f.rows : []).map((r) => ({ ...r, _source: 'c6pay' }))
      ),
      ...redeFiles.flatMap((f) =>
        (Array.isArray(f.rows) ? f.rows : []).map((r) => ({ ...r, _source: 'rede' }))
      )
    ].filter((r) => r && r.isApproved !== false && Math.round(Number(r.amountCents || 0)) > 0);

    const acqRowsForSession = filterSessionRowsByCompetenceDate(rawAcqRows, referenceDate).map(
      (r, idx) => ({
        ...r,
        source: r.source || r._source,
        _acqIdx: idx,
        amountCents: Math.round(Number(r.amountCents || 0)),
        feeCents: Math.max(0, Math.round(Number(r.feeCents || 0))),
        netCents:
          r.netCents !== undefined && r.netCents !== null
            ? Math.round(Number(r.netCents))
            : Math.max(0, Math.round(Number(r.amountCents || 0)) - Math.max(0, Math.round(Number(r.feeCents || 0))))
      })
    );

    if (rawPdvRows.length > 0) {
      const digitalPdvList = [];

      pdvRows.forEach((row, idx) => {
        if (!row || typeof row !== 'object') return;
        const grossCents = Math.round(Number(row.amountCents || 0));
        if (grossCents <= 0) return;

        const norm = row.category
          ? { category: String(row.category).toLowerCase(), subType: String(row.subType || '').toLowerCase() }
          : normalizePdvPayment(row.formaPagto, row.administradora);

        if (norm.category === 'dinheiro') {
          nonBankSummary.cashSalesCents += grossCents;
          nonBankSummary.cashSalesCount += 1;
          return;
        }
        if (norm.category === 'pendente') {
          nonBankSummary.pendingSalesCents += grossCents;
          nonBankSummary.pendingSalesCount += 1;
          return;
        }
        if (norm.category !== 'pix' && norm.category !== 'cartao') {
          return;
        }

        digitalPdvList.push({
          row,
          pdvSeq: idx,
          grossCents,
          category: norm.category,
          subType: norm.subType
        });
      });

      // Pareamento ótimo PDV <-> Adquirente (C6 Pay / Rede) por valor exato, categoria, afinidade e proximidade de horário
      const candidatePairs = [];
      for (const pdvEntry of digitalPdvList) {
        const adminUpper = normalizeAsciiUpper(
          `${pdvEntry.row.formaPagto || ''} ${pdvEntry.row.administradora || ''}`
        );
        const hintsC6 = adminUpper.includes('C6') || adminUpper.includes('PAYGO');
        const hintsRede = adminUpper.includes('REDE');
        const hintsDebit = adminUpper.includes('DEBIT') || pdvEntry.subType === 'debito';
        const hintsCredit = adminUpper.includes('CREDIT') || pdvEntry.subType === 'credito';

        for (const acq of acqRowsForSession) {
          if (acq.amountCents !== pdvEntry.grossCents) continue;
          const acqCat = acq.category === 'pix' ? 'pix' : 'cartao';
          const sameCategory = pdvEntry.category === acqCat;
          const dtSec = computeTimeProximitySec(pdvEntry.row, acq);

          // Cross-category (operador digitou Cartão no PDV mas passou PIX na maquininha ou vice-versa) só com proximidade <= 15 min
          if (!sameCategory && dtSec > 15 * 60) continue;

          let penalty = sameCategory ? 0 : 500000;
          if (hintsC6 && acq.source !== 'c6pay') penalty += 20000;
          if (hintsRede && acq.source !== 'rede') penalty += 20000;
          if (sameCategory && pdvEntry.category === 'cartao') {
            if (hintsDebit && acq.subType && acq.subType !== 'debito') penalty += 5000;
            if (hintsCredit && acq.subType && acq.subType !== 'credito') penalty += 5000;
          }

          candidatePairs.push({
            pdvSeq: pdvEntry.pdvSeq,
            acqIdx: acq._acqIdx,
            score: penalty + dtSec
          });
        }
      }

      candidatePairs.sort((a, b) => a.score - b.score || a.pdvSeq - b.pdvSeq || a.acqIdx - b.acqIdx);
      const matchedAcqByPdvSeq = new Map();
      const usedAcqIndices = new Set();

      for (const pair of candidatePairs) {
        if (matchedAcqByPdvSeq.has(pair.pdvSeq) || usedAcqIndices.has(pair.acqIdx)) continue;
        const acqObj = acqRowsForSession.find((a) => a._acqIdx === pair.acqIdx);
        if (!acqObj) continue;
        matchedAcqByPdvSeq.set(pair.pdvSeq, acqObj);
        usedAcqIndices.add(pair.acqIdx);
      }

      for (const pdvEntry of digitalPdvList) {
        const { row, pdvSeq, grossCents, category } = pdvEntry;
        const matchedAcq = matchedAcqByPdvSeq.get(pdvSeq) || null;
        const orderNumber = String(row.numero || row.orderNumber || '').trim();
        const moduleName = String(row.modulo || row.module || '').trim() || 'PDV';
        const formaPagto = String(row.formaPagto || '').trim();
        const administradora = String(row.administradora || '').trim();
        const operatorName = String(row.operador || sessionOperator || '').trim();
        const timeStr = String(row.timeStr || '').trim();
        const rowTag = row.rowIndex !== undefined && row.rowIndex !== null ? row.rowIndex : pdvSeq + 1;
        const saleId = `sale:${sessionScope}:${rowTag}:${orderNumber || 's_num'}:${grossCents}`;

        let channel;
        let mdrFeeCents = 0;
        let expectedNetCents = grossCents;
        let bandeira = inferBandeiraFromAdmin(administradora);
        let nsu = '';
        let acquirerSource = null;

        if (matchedAcq) {
          acquirerSource = matchedAcq.source;
          mdrFeeCents = matchedAcq.feeCents;
          expectedNetCents = matchedAcq.netCents;
          bandeira = String(matchedAcq.bandeira || '').trim() || bandeira;
          nsu = String(matchedAcq.nsu || matchedAcq.transactionId || matchedAcq.idPdc || '').trim();

          if (category === 'pix' && matchedAcq.category === 'pix') {
            channel = 'pix_maquininha';
            if (!bandeira) bandeira = 'PIX';
          } else if (matchedAcq.category === 'pix' && category === 'cartao') {
            channel = 'pix_maquininha';
            if (!bandeira) bandeira = 'PIX';
          } else {
            channel = matchedAcq.source === 'rede' ? 'rede' : 'c6pay';
          }
        } else if (category === 'cartao') {
          channel = inferCardChannelFromAdmin(formaPagto, administradora);
          acquirerSource = channel === 'c6pay' || channel === 'rede' ? channel : null;
          mdrFeeCents = 0;
          expectedNetCents = grossCents;
        } else {
          channel = 'pix_conta';
          mdrFeeCents = 0;
          expectedNetCents = grossCents;
          if (!bandeira) bandeira = 'PIX';
        }

        const expectedSettlementDate = resolveExpectedSettlementDate(referenceDate, channel);
        const descParts = [
          orderNumber ? `Pedido #${orderNumber}` : 'Venda PDV',
          moduleName,
          administradora || formaPagto
        ].filter(Boolean);

        saleItems.push({
          saleId,
          sessionId,
          referenceDate,
          timeStr,
          orderNumber,
          module: moduleName,
          description: descParts.join(' • '),
          operatorName,
          formaPagto,
          administradora,
          channel,
          channelLabel: CHANNEL_LABELS[channel] || channel,
          bandeira,
          nsu,
          grossCents,
          mdrFeeCents,
          expectedNetCents,
          expectedSettlementDate,
          settlementStatus: 'awaiting_ofx',
          settlementStatusLabel: STATUS_LABELS.awaiting_ofx,
          settledDate: null,
          settledBankCents: 0,
          bankProofText: '',
          bankTxKey: null,
          batchKey: null,
          isSuspectShortageMatch: false,
          manualResolution: null,
          _acquirerSource: acquirerSource
        });
      }
    } else if (rawAcqRows.length > 0) {
      // Sessão possui apenas relatórios de maquininha (C6 Pay / Rede) sem planilha pdv_vendas
      const sourceRows = acqRowsForSession.length > 0 ? acqRowsForSession : rawAcqRows.map((r, idx) => ({
        ...r,
        source: r.source || r._source,
        _acqIdx: idx,
        amountCents: Math.round(Number(r.amountCents || 0)),
        feeCents: Math.max(0, Math.round(Number(r.feeCents || 0))),
        netCents:
          r.netCents !== undefined && r.netCents !== null
            ? Math.round(Number(r.netCents))
            : Math.max(0, Math.round(Number(r.amountCents || 0)) - Math.max(0, Math.round(Number(r.feeCents || 0))))
      }));

      sourceRows.forEach((acq, idx) => {
        const saleDate = ISO_DATE_RE.test(String(acq.dateStr || '')) && acqRowsForSession.length === 0
          ? String(acq.dateStr)
          : referenceDate;
        const nsu = String(acq.nsu || acq.transactionId || acq.idPdc || '').trim();
        const fp = `${acq.source}|${saleDate}|${acq.timeStr || ''}|${acq.amountCents}|${nsu || idx}`;
        if (seenAcquirerOnlyFingerprints.has(fp)) return;
        seenAcquirerOnlyFingerprints.add(fp);

        const isPix = acq.category === 'pix';
        const channel = isPix ? 'pix_maquininha' : (acq.source === 'rede' ? 'rede' : 'c6pay');
        const bandeira = String(acq.bandeira || (isPix ? 'PIX' : '')).trim();
        const rowTag = acq.rowIndex !== undefined && acq.rowIndex !== null ? acq.rowIndex : idx + 1;
        const saleId = `sale:${sessionScope}:acq_${acq.source}_${rowTag}:${nsu || 's_nsu'}:${acq.amountCents}`;
        const expectedSettlementDate = resolveExpectedSettlementDate(saleDate, channel);
        const acqLabel = ACQUIRER_LABELS[acq.source] || acq.source.toUpperCase();

        saleItems.push({
          saleId,
          sessionId,
          referenceDate: saleDate,
          timeStr: String(acq.timeStr || '').trim(),
          orderNumber: nsu,
          module: 'MAQUININHA',
          description: `${acqLabel}${bandeira ? ` • ${bandeira}` : ''}${nsu ? ` • NSU ${nsu}` : ''}`,
          operatorName: sessionOperator,
          formaPagto: isPix ? 'PIX' : 'CARTÃO',
          administradora: acqLabel,
          channel,
          channelLabel: CHANNEL_LABELS[channel] || channel,
          bandeira,
          nsu,
          grossCents: acq.amountCents,
          mdrFeeCents: acq.feeCents,
          expectedNetCents: acq.netCents,
          expectedSettlementDate,
          settlementStatus: 'awaiting_ofx',
          settlementStatusLabel: STATUS_LABELS.awaiting_ofx,
          settledDate: null,
          settledBankCents: 0,
          bankProofText: '',
          bankTxKey: null,
          batchKey: null,
          isSuspectShortageMatch: false,
          manualResolution: null,
          _acquirerSource: acq.source
        });
      });
    }
  }

  return { saleItems, nonBankSummary };
}

function findMatchingSubsetForExpectedNet(entries, expectedNetCents, toleranceCents) {
  const total = entries.reduce((s, e) => s + e.amountCents, 0);
  if (Math.abs(total - expectedNetCents) <= toleranceCents) {
    return entries;
  }
  if (total < expectedNetCents - toleranceCents || entries.length <= 1 || entries.length > 10) {
    return entries;
  }

  // Caso mais de um crédito da adquirente caia no mesmo dia (ex.: lote D+1 Débito + D+1 Crédito + antecipação avulsa),
  // verifica se existe subconjunto exato dentro da tolerância antes de reportar sobra irreal.
  let bestSubset = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  const n = entries.length;
  const maxMask = 1 << n;

  for (let mask = 1; mask < maxMask; mask++) {
    let sum = 0;
    const subset = [];
    for (let bit = 0; bit < n; bit++) {
      if (mask & (1 << bit)) {
        sum += entries[bit].amountCents;
        subset.push(entries[bit]);
      }
    }
    const diff = Math.abs(sum - expectedNetCents);
    if (diff <= toleranceCents && diff < bestDiff) {
      bestDiff = diff;
      bestSubset = subset;
    }
  }

  return bestSubset || entries;
}

function pinpointSuspectSalesForShortage(batchSales, shortageCents) {
  if (!Array.isArray(batchSales) || batchSales.length === 0 || shortageCents <= 0) {
    return [];
  }

  const suspectIds = new Set();

  for (const sale of batchSales) {
    const diffNet = Math.abs(sale.expectedNetCents - shortageCents);
    const diffGross = Math.abs(sale.grossCents - shortageCents);
    if (diffNet <= SINGLE_SUSPECT_TOLERANCE_CENTS || diffGross <= SINGLE_SUSPECT_TOLERANCE_CENTS) {
      suspectIds.add(sale.saleId);
    }
  }

  for (let i = 0; i < batchSales.length; i++) {
    const a = batchSales[i];
    if (
      Math.abs(a.expectedNetCents - shortageCents) <= PAIR_SUSPECT_TOLERANCE_CENTS ||
      Math.abs(a.grossCents - shortageCents) <= PAIR_SUSPECT_TOLERANCE_CENTS
    ) {
      continue;
    }
    for (let j = i + 1; j < batchSales.length; j++) {
      const b = batchSales[j];
      if (
        Math.abs(b.expectedNetCents - shortageCents) <= PAIR_SUSPECT_TOLERANCE_CENTS ||
        Math.abs(b.grossCents - shortageCents) <= PAIR_SUSPECT_TOLERANCE_CENTS
      ) {
        continue;
      }
      const netSum = a.expectedNetCents + b.expectedNetCents;
      const grossSum = a.grossCents + b.grossCents;
      if (
        Math.abs(netSum - shortageCents) <= PAIR_SUSPECT_TOLERANCE_CENTS ||
        Math.abs(grossSum - shortageCents) <= PAIR_SUSPECT_TOLERANCE_CENTS
      ) {
        suspectIds.add(a.saleId);
        suspectIds.add(b.saleId);
      }
    }
  }

  return batchSales.filter((s) => suspectIds.has(s.saleId)).map((s) => s.saleId);
}

function checkBankCoverageForSettlement({ acquirer, targetDateIso, banksCoverage, ofxTimeline }) {
  if (!ISO_DATE_RE.test(String(targetDateIso || '')) || banksCoverage.length === 0) {
    return false;
  }

  const coversDate = (b) =>
    ISO_DATE_RE.test(b.minDate) &&
    ISO_DATE_RE.test(b.maxDate) &&
    b.minDate <= targetDateIso &&
    b.maxDate >= targetDateIso;

  if (acquirer === 'c6pay') {
    const c6Banks = banksCoverage.filter((b) => b.bankKey === 'banco_336');
    if (c6Banks.length > 0) {
      return c6Banks.some(coversDate);
    }
    return banksCoverage.some(coversDate);
  }

  if (acquirer === 'rede') {
    const redeDomicileKeys = new Set(
      ofxTimeline
        .filter((e) => e.entryKind === 'acquirer_settlement' && e.acquirerHint === 'rede')
        .map((e) => e.bankKey)
    );
    if (redeDomicileKeys.size > 0) {
      return banksCoverage.some((b) => redeDomicileKeys.has(b.bankKey) && coversDate(b));
    }
    // Se apenas o OFX do C6 Bank (banco_336) foi enviado e não há nenhum crédito da Rede nele,
    // a Rede pode liquidar em outro banco domicílio (ex.: Itaú/Santander) cujo OFX ainda não foi enviado.
    const nonC6Banks = banksCoverage.filter((b) => b.bankKey !== 'banco_336');
    if (nonC6Banks.length > 0) {
      return nonC6Banks.some(coversDate);
    }
    return false;
  }

  return banksCoverage.some(coversDate);
}

/**
 * Executa a conciliação completa e 100% read-only entre vendas salvas no PDV/Adquirentes
 * e o pool concatenado de extratos bancários OFX.
 */
export function buildBankSettlementReconciliation({
  sessionSnapshots = [],
  extraOfxFiles = [],
  manualSettlementMap = {},
  todayIso = ''
} = {}) {
  const safeManualMap =
    manualSettlementMap && typeof manualSettlementMap === 'object' ? manualSettlementMap : {};
  const cleanTodayIso = ISO_DATE_RE.test(String(todayIso || '').trim())
    ? String(todayIso).trim()
    : '';

  // 1. Deduplicação canônica de sessões por (referenceDate + shiftLabel), sem mutar entradas
  const canonicalSessions = deduplicateCanonicalSessions(sessionSnapshots);

  // 2. Pool OFX concatenado e deduplicado por FITID / assinatura determinística
  const ofxPoolResult = deduplicateAndConcatenateOfxPool({
    sessionSnapshots: canonicalSessions,
    extraOfxFiles
  });
  const ofxTimeline = ofxPoolResult.entries.map((e) => ({ ...e }));
  const ofxByTxKey = new Map(ofxTimeline.map((e) => [e.txKey, e]));
  const banksCoverage = ofxPoolResult.banksCoverage;

  // 3. Extração de vendas digitais (PDV + C6 Pay + Rede) e resumo físico (Dinheiro / Pendente)
  const { saleItems: rawSaleItems, nonBankSummary } =
    extractSalesAndNonBankFromSessions(canonicalSessions);

  const consumedOfxTxKeys = new Set();
  const pixCredits = ofxTimeline.filter((e) => e.entryKind === 'pix_credit' && e.amountCents > 0);

  const linkSaleToPixOfx = (sale, ofxEntry, isMadrugadaDelay = false) => {
    consumedOfxTxKeys.add(ofxEntry.txKey);
    ofxEntry.linkedTargetKey = sale.saleId;
    ofxEntry.linkedLabel = sale.orderNumber
      ? `PIX Pedido #${sale.orderNumber} (${formatDateBrShort(sale.referenceDate)})`
      : `Venda PIX (${formatDateBrShort(sale.referenceDate)})`;

    sale.settlementStatus = 'settled';
    sale.settlementStatusLabel = STATUS_LABELS.settled;
    sale.settledDate = ofxEntry.dateStr;
    sale.settledBankCents = ofxEntry.amountCents;
    sale.bankTxKey = ofxEntry.txKey;
    sale.bankProofText = `${ofxEntry.bankLabel} • ${formatDateBrShort(ofxEntry.dateStr)}${
      ofxEntry.timeStr ? ` ${ofxEntry.timeStr.slice(0, 5)}` : ''
    }${isMadrugadaDelay ? ' (Madrugada D+1)' : ''}${ofxEntry.fitid ? ` • FITID ${ofxEntry.fitid}` : ''}`;
  };

  const matchPixSales1To1 = (targetSales) => {
    // Passe 1: mesmo dia (D+0) com menor distância de horário
    const sameDayCandidates = [];
    for (const sale of targetSales) {
      if (sale.bankTxKey) continue;
      const targetAmt = sale.channel === 'pix_conta' ? sale.grossCents : sale.expectedNetCents;
      const saleSec = parseTimeToSeconds(sale.timeStr);
      for (const ofx of pixCredits) {
        if (consumedOfxTxKeys.has(ofx.txKey)) continue;
        if (ofx.dateStr !== sale.referenceDate) continue;
        if (ofx.amountCents !== targetAmt && ofx.amountCents !== sale.grossCents) continue;
        const ofxSec = parseTimeToSeconds(ofx.timeStr);
        const dtSec = saleSec !== null && ofxSec !== null ? Math.abs(saleSec - ofxSec) : 1800;
        sameDayCandidates.push({ sale, ofx, dtSec });
      }
    }
    sameDayCandidates.sort((a, b) => a.dtSec - b.dtSec || a.sale.saleId.localeCompare(b.sale.saleId));
    for (const cand of sameDayCandidates) {
      if (cand.sale.bankTxKey || consumedOfxTxKeys.has(cand.ofx.txKey)) continue;
      linkSaleToPixOfx(cand.sale, cand.ofx, false);
    }

    // Passe 2: atraso bancário na madrugada operacional (D+1 entre 00:00 e 04:59; >= 05:00 pertence a D+1)
    const madrugadaCandidates = [];
    for (const sale of targetSales) {
      if (sale.bankTxKey) continue;
      const nextDay = addDaysIso(sale.referenceDate, 1);
      const targetAmt = sale.channel === 'pix_conta' ? sale.grossCents : sale.expectedNetCents;
      for (const ofx of pixCredits) {
        if (consumedOfxTxKeys.has(ofx.txKey)) continue;
        if (ofx.dateStr !== nextDay || !ofx.timeStr) continue;
        const ofxSec = parseTimeToSeconds(ofx.timeStr);
        if (ofxSec === null || ofxSec >= MADRUGADA_CUTOFF_SEC) continue;
        if (ofx.amountCents !== targetAmt && ofx.amountCents !== sale.grossCents) continue;
        madrugadaCandidates.push({ sale, ofx, ofxSec });
      }
    }
    madrugadaCandidates.sort(
      (a, b) => a.ofxSec - b.ofxSec || a.sale.saleId.localeCompare(b.sale.saleId)
    );
    for (const cand of madrugadaCandidates) {
      if (cand.sale.bankTxKey || consumedOfxTxKeys.has(cand.ofx.txKey)) continue;
      linkSaleToPixOfx(cand.sale, cand.ofx, true);
    }
  };

  // 4. Pareamento 1:1 de PIX Conta no OFX (D+0 ou madrugada D+1 < 05:00)
  const pixContaSales = rawSaleItems.filter((s) => s.channel === 'pix_conta');
  matchPixSales1To1(pixContaSales);

  // PIX Maquininha (ex.: PIX QR Code C6 Pay que cai direto como PIX individual D+0 no OFX do C6 em vez do lote PAYGO)
  const pixMaquininhaSales = rawSaleItems.filter((s) => s.channel === 'pix_maquininha');
  matchPixSales1To1(pixMaquininhaSales);

  // Define status inicial das vendas PIX Conta não localizadas no OFX
  for (const sale of pixContaSales) {
    if (sale.bankTxKey) continue;
    if (cleanTodayIso && sale.expectedSettlementDate > cleanTodayIso) {
      sale.settlementStatus = 'in_transit';
      sale.settlementStatusLabel = STATUS_LABELS.in_transit;
      sale.bankProofText = `Aguardando liquidação em ${formatDateBrShort(sale.expectedSettlementDate)}`;
    } else if (
      !checkBankCoverageForSettlement({
        acquirer: 'pix_conta',
        targetDateIso: sale.expectedSettlementDate,
        banksCoverage,
        ofxTimeline
      })
    ) {
      sale.settlementStatus = 'awaiting_ofx';
      sale.settlementStatusLabel = STATUS_LABELS.awaiting_ofx;
      sale.bankProofText = `Envie o extrato OFX de ${formatDateBrShort(sale.expectedSettlementDate)}`;
    } else {
      sale.settlementStatus = 'overdue_unpaid';
      sale.settlementStatusLabel = STATUS_LABELS.overdue_unpaid;
      sale.bankProofText = `PIX não localizado no OFX de ${formatDateBrShort(sale.expectedSettlementDate)}`;
    }
  }

  // 5. Agrupamento das vendas D+1 em lotes diários / lotes consolidados de fim de semana por (acquirer, expectedSettlementDate)
  const batchedSales = rawSaleItems.filter(
    (s) => s.channel !== 'pix_conta' && !(s.channel === 'pix_maquininha' && s.bankTxKey)
  );

  const batchGroups = new Map();
  for (const sale of batchedSales) {
    const acquirer =
      sale.channel === 'c6pay'
        ? 'c6pay'
        : sale.channel === 'rede'
          ? 'rede'
          : sale.channel === 'pix_maquininha'
            ? sale._acquirerSource || 'pix_maquininha'
            : 'cartao_outros';

    const batchKey = `batch:${acquirer}:${sale.expectedSettlementDate}`;
    sale.batchKey = batchKey;

    let group = batchGroups.get(batchKey);
    if (!group) {
      group = {
        batchKey,
        acquirer,
        acquirerLabel: ACQUIRER_LABELS[acquirer] || acquirer,
        expectedSettlementDate: sale.expectedSettlementDate,
        sales: []
      };
      batchGroups.set(batchKey, group);
    }
    group.sales.push(sale);
  }

  const acquirerSettlementPool = ofxTimeline.filter(
    (e) => e.entryKind === 'acquirer_settlement' && e.amountCents > 0
  );

  const isHintCompatible = (batchAcquirer, ofxHint, allowGenericOther = false) => {
    if (batchAcquirer === 'c6pay') {
      return ofxHint === 'c6pay' || (allowGenericOther && ofxHint === 'other');
    }
    if (batchAcquirer === 'rede') {
      return ofxHint === 'rede' || (allowGenericOther && ofxHint === 'other');
    }
    if (batchAcquirer === 'cartao_outros') {
      return ofxHint === 'other';
    }
    return ofxHint === batchAcquirer || (allowGenericOther && ofxHint === 'other');
  };

  const orderedGroups = Array.from(batchGroups.values()).sort(
    (a, b) =>
      a.expectedSettlementDate.localeCompare(b.expectedSettlementDate) ||
      a.acquirer.localeCompare(b.acquirer)
  );

  const matchedOfxByBatchKey = new Map();

  // Passo 5A: Pareamento prioritário na data exata `expectedSettlementDate` com `acquirerHint` estrito
  for (const grp of orderedGroups) {
    const exactDayEntries = acquirerSettlementPool.filter(
      (e) =>
        !consumedOfxTxKeys.has(e.txKey) &&
        e.dateStr === grp.expectedSettlementDate &&
        isHintCompatible(grp.acquirer, e.acquirerHint, false)
    );
    if (exactDayEntries.length === 0) continue;

    const expectedNet = grp.sales.reduce((s, it) => s + it.expectedNetCents, 0);
    const chosen = findMatchingSubsetForExpectedNet(
      exactDayEntries,
      expectedNet,
      BATCH_SETTLEMENT_TOLERANCE_CENTS
    );
    chosen.forEach((e) => consumedOfxTxKeys.add(e.txKey));
    matchedOfxByBatchKey.set(grp.batchKey, chosen);
  }

  // Passo 5B: Pareamento de contingência na janela [minSaleDate, expectedSettlementDate + 3 dias]
  for (const grp of orderedGroups) {
    if (matchedOfxByBatchKey.has(grp.batchKey)) continue;
    const saleDates = Array.from(new Set(grp.sales.map((s) => s.referenceDate))).sort();
    const minSaleDate = saleDates[0] || grp.expectedSettlementDate;
    const maxSaleDate = saleDates[saleDates.length - 1] || grp.expectedSettlementDate;
    const maxWindowDate = addDaysIso(grp.expectedSettlementDate, 3);
    const expectedNet = grp.sales.reduce((s, it) => s + it.expectedNetCents, 0);

    for (const allowGenericOther of [false, true]) {
      const windowEntries = acquirerSettlementPool.filter(
        (e) =>
          !consumedOfxTxKeys.has(e.txKey) &&
          e.dateStr >= minSaleDate &&
          e.dateStr <= maxWindowDate &&
          isHintCompatible(grp.acquirer, e.acquirerHint, allowGenericOther)
      );
      if (windowEntries.length === 0) continue;

      const byDate = new Map();
      for (const e of windowEntries) {
        if (!byDate.has(e.dateStr)) byDate.set(e.dateStr, []);
        byDate.get(e.dateStr).push(e);
      }

      let bestDateEntries = null;
      let bestScore = Number.POSITIVE_INFINITY;

      for (const [candDate, dayList] of byDate.entries()) {
        const chosen = findMatchingSubsetForExpectedNet(
          dayList,
          expectedNet,
          BATCH_SETTLEMENT_TOLERANCE_CENTS
        );
        const sum = chosen.reduce((s, e) => s + e.amountCents, 0);
        const absDiff = Math.abs(sum - expectedNet);

        // Na própria data da venda (D+0), só aceita antecipação se bater dentro da tolerância,
        // evitando consumir liquidação D+1 de um dia anterior fora do filtro!
        if (candDate <= maxSaleDate && candDate < grp.expectedSettlementDate) {
          if (absDiff > BATCH_SETTLEMENT_TOLERANCE_CENTS) continue;
        }

        const datePenalty = Math.abs(daysBetweenIso(grp.expectedSettlementDate, candDate)) * 1000;
        const score = absDiff + datePenalty;
        if (score < bestScore) {
          bestScore = score;
          bestDateEntries = chosen;
        }
      }

      if (bestDateEntries && bestDateEntries.length > 0) {
        bestDateEntries.forEach((e) => consumedOfxTxKeys.add(e.txKey));
        matchedOfxByBatchKey.set(grp.batchKey, bestDateEntries);
        break;
      }
    }
  }

  // 6. Construção dos lotes diários (`dailyBatches`), propagação para `saleItems` e aplicação de `manualSettlementMap`
  const dailyBatches = [];
  const saleById = new Map(rawSaleItems.map((s) => [s.saleId, s]));

  for (const grp of orderedGroups) {
    const saleDates = Array.from(new Set(grp.sales.map((s) => s.referenceDate))).sort();
    const isWeekendConsolidated = saleDates.length > 1;
    const salesCount = grp.sales.length;
    const grossCents = grp.sales.reduce((s, it) => s + it.grossCents, 0);
    const mdrFeeCents = grp.sales.reduce((s, it) => s + it.mdrFeeCents, 0);
    const expectedNetCents = grp.sales.reduce((s, it) => s + it.expectedNetCents, 0);

    const matchedEntries = matchedOfxByBatchKey.get(grp.batchKey) || [];
    const observedBankCents = matchedEntries.reduce((s, e) => s + e.amountCents, 0);
    const diffCents = observedBankCents - expectedNetCents;

    for (const ofxEntry of matchedEntries) {
      ofxEntry.linkedTargetKey = grp.batchKey;
      ofxEntry.linkedLabel = `Lote ${grp.acquirerLabel} (${saleDates.map(formatDateBrShort).join('+')})`;
    }

    const matchedOfxItems = matchedEntries.map((e) => ({ ...e }));

    let status;
    let shortageCents = 0;
    let suspectSaleIds = [];

    if (observedBankCents > 0) {
      if (observedBankCents >= expectedNetCents - BATCH_SETTLEMENT_TOLERANCE_CENTS) {
        status = isWeekendConsolidated ? 'settled_consolidated' : 'settled';
        shortageCents = 0;
      } else {
        status = 'partial_shortage';
        shortageCents = expectedNetCents - observedBankCents;
        suspectSaleIds = pinpointSuspectSalesForShortage(grp.sales, shortageCents);
      }
    } else if (cleanTodayIso && grp.expectedSettlementDate > cleanTodayIso) {
      status = 'in_transit';
    } else if (
      !checkBankCoverageForSettlement({
        acquirer: grp.acquirer,
        targetDateIso: grp.expectedSettlementDate,
        banksCoverage,
        ofxTimeline
      })
    ) {
      status = 'awaiting_ofx';
    } else {
      status = 'overdue_unpaid';
    }

    const batchManual = safeManualMap[grp.batchKey]
      ? { ...safeManualMap[grp.batchKey] }
      : null;

    if (batchManual) {
      if (batchManual.status === 'settled_manual') {
        status = isWeekendConsolidated ? 'settled_consolidated' : 'settled';
        shortageCents = 0;
        suspectSaleIds = [];
        if (batchManual.linkedBankTxKey && ofxByTxKey.has(batchManual.linkedBankTxKey)) {
          const linkedOfx = ofxByTxKey.get(batchManual.linkedBankTxKey);
          if (!linkedOfx.linkedTargetKey) {
            linkedOfx.linkedTargetKey = grp.batchKey;
            linkedOfx.linkedLabel = `Lote ${grp.acquirerLabel} (Vínculo Manual)`;
          }
        }
      } else if (batchManual.status === 'chargeback') {
        status = 'chargeback';
        shortageCents = Math.max(0, expectedNetCents - observedBankCents);
      }
    }

    const statusLabel =
      batchManual?.status === 'settled_manual'
        ? 'Quitado Manualmente'
        : STATUS_LABELS[status] || status;

    const settledOfxDate = matchedEntries[0]?.dateStr || null;
    const primaryTxKey = matchedEntries[0]?.txKey || batchManual?.linkedBankTxKey || null;
    const suspectSet = new Set(suspectSaleIds);

    const proofSummary =
      batchManual?.status === 'settled_manual'
        ? batchManual.note
          ? `Quitado manual: ${batchManual.note}`
          : 'Confirmado manualmente como liquidado'
        : batchManual?.status === 'chargeback'
          ? batchManual.note
            ? `Chargeback: ${batchManual.note}`
            : 'Lote marcado como chargeback'
          : matchedEntries.length > 0
            ? `${matchedEntries[0].bankLabel} • ${matchedEntries.length > 1 ? `${matchedEntries.length} créditos (${formatBrlFromCents(observedBankCents)})` : `${matchedEntries[0].memo || grp.acquirerLabel} (${formatBrlFromCents(observedBankCents)})`} em ${formatDateBrShort(settledOfxDate)}`
            : status === 'in_transit'
              ? `Previsto para ${formatDateBrShort(grp.expectedSettlementDate)} (D+1 útil)`
              : status === 'awaiting_ofx'
                ? `Envie o OFX cobrindo ${formatDateBrShort(grp.expectedSettlementDate)}`
                : `Ausente no OFX de ${formatDateBrShort(grp.expectedSettlementDate)}`;

    for (const sale of grp.sales) {
      sale.settlementStatus = status;
      sale.settlementStatusLabel = statusLabel;
      sale.isSuspectShortageMatch = status === 'partial_shortage' && suspectSet.has(sale.saleId);
      sale.bankTxKey = primaryTxKey;
      sale.bankProofText = proofSummary;

      if (status === 'settled' || status === 'settled_consolidated') {
        sale.settledDate = batchManual?.settledDate || settledOfxDate || grp.expectedSettlementDate;
        sale.settledBankCents = sale.expectedNetCents;
      } else if (status === 'partial_shortage') {
        sale.settledDate = settledOfxDate;
        sale.settledBankCents = sale.isSuspectShortageMatch ? 0 : sale.expectedNetCents;
      } else {
        sale.settledDate = null;
        sale.settledBankCents = 0;
      }
    }

    dailyBatches.push({
      batchKey: grp.batchKey,
      acquirer: grp.acquirer,
      acquirerLabel: grp.acquirerLabel,
      saleDates,
      expectedSettlementDate: grp.expectedSettlementDate,
      isWeekendConsolidated,
      salesCount,
      grossCents,
      mdrFeeCents,
      expectedNetCents,
      observedBankCents,
      diffCents,
      shortageCents,
      status,
      statusLabel,
      matchedOfxItems,
      saleIds: grp.sales.map((s) => s.saleId),
      suspectSaleIds,
      manualResolution: batchManual
    });
  }

  // 7. Aplicação de overrides manuais individuais por venda (`manualSettlementMap[saleId]`)
  for (const sale of rawSaleItems) {
    const saleManual = safeManualMap[sale.saleId] ? { ...safeManualMap[sale.saleId] } : null;
    if (!saleManual) continue;
    sale.manualResolution = saleManual;

    if (saleManual.status === 'settled_manual') {
      sale.settlementStatus = 'settled';
      sale.settlementStatusLabel = 'Quitado Manualmente';
      sale.settledDate =
        saleManual.settledDate || sale.settledDate || sale.expectedSettlementDate;
      sale.settledBankCents =
        saleManual.settledAmountCents !== undefined && saleManual.settledAmountCents !== null
          ? Math.round(Number(saleManual.settledAmountCents))
          : sale.expectedNetCents;
      sale.isSuspectShortageMatch = false;
      if (saleManual.linkedBankTxKey) {
        sale.bankTxKey = saleManual.linkedBankTxKey;
        if (ofxByTxKey.has(saleManual.linkedBankTxKey)) {
          const linkedOfx = ofxByTxKey.get(saleManual.linkedBankTxKey);
          if (!linkedOfx.linkedTargetKey) {
            linkedOfx.linkedTargetKey = sale.saleId;
            linkedOfx.linkedLabel = `Venda ${sale.orderNumber ? `#${sale.orderNumber}` : sale.saleId} (Manual)`;
          }
        }
      }
      sale.bankProofText = saleManual.note
        ? `Quitado manual: ${saleManual.note}`
        : 'Confirmado manualmente como pago';
    } else if (saleManual.status === 'chargeback') {
      sale.settlementStatus = 'chargeback';
      sale.settlementStatusLabel = STATUS_LABELS.chargeback;
      sale.settledDate = null;
      sale.settledBankCents = 0;
      if (saleManual.linkedBankTxKey) {
        sale.bankTxKey = saleManual.linkedBankTxKey;
      }
      sale.bankProofText = saleManual.note
        ? `Chargeback confirmado: ${saleManual.note}`
        : 'Chargeback / estorno confirmado';
    }
  }

  // Se uma venda suspeita dentro de um lote `partial_shortage` foi confirmada como `chargeback`,
  // recalcula se as demais vendas inocentes daquele lote ficaram integralmente pagas pelo depósito parcial!
  for (const batch of dailyBatches) {
    if (batch.status !== 'partial_shortage') continue;
    const batchSales = batch.saleIds.map((id) => saleById.get(id)).filter(Boolean);
    const confirmedChargebackNet = batchSales
      .filter((s) => s.settlementStatus === 'chargeback')
      .reduce((acc, s) => acc + s.expectedNetCents, 0);

    if (confirmedChargebackNet > 0) {
      const remainingExpectedNet = batch.expectedNetCents - confirmedChargebackNet;
      if (batch.observedBankCents >= remainingExpectedNet - BATCH_SETTLEMENT_TOLERANCE_CENTS) {
        for (const s of batchSales) {
          if (s.settlementStatus === 'chargeback' || s.manualResolution) continue;
          s.settlementStatus = batch.isWeekendConsolidated ? 'settled_consolidated' : 'settled';
          s.settlementStatusLabel = STATUS_LABELS[s.settlementStatus];
          s.settledBankCents = s.expectedNetCents;
          s.isSuspectShortageMatch = false;
        }
      }
    }
  }

  // 8. Radar de Chargebacks & Estornos (`chargebackAlerts`):
  //    (a) 'ofx_reversal_debit', (b) 'batch_shortage', (c) 'manual_chargeback'
  const chargebackAlerts = [];
  const confirmedChargebackSaleIds = new Set(
    rawSaleItems.filter((s) => s.settlementStatus === 'chargeback').map((s) => s.saleId)
  );
  const confirmedChargebackLinkedTxKeys = new Set(
    rawSaleItems
      .filter((s) => s.settlementStatus === 'chargeback' && s.bankTxKey)
      .map((s) => s.bankTxKey)
  );

  // (a) Débitos de estorno / devolução PIX / chargeback detectados diretamente no OFX
  const reversalEntries = ofxTimeline.filter((e) => e.entryKind === 'chargeback_or_reversal');
  for (const rev of reversalEntries) {
    const absCents = Math.abs(rev.amountCents);
    const alertId = `alert:ofx_rev:${rev.txKey}`;
    const minPriorDate = addDaysIso(rev.dateStr, -45);
    const memoUpper = normalizeAsciiUpper(rev.memo);
    const hintsPix = memoUpper.includes('PIX');

    const matchingCandidates = rawSaleItems
      .filter((sale) => {
        if (sale.referenceDate < minPriorDate || sale.referenceDate > rev.dateStr) return false;
        const grossMatch = Math.abs(sale.grossCents - absCents) <= 5;
        const netMatch = Math.abs(sale.expectedNetCents - absCents) <= BATCH_SETTLEMENT_TOLERANCE_CENTS;
        return grossMatch || netMatch;
      })
      .map((sale) => {
        let score = daysBetweenIso(sale.referenceDate, rev.dateStr) * 10;
        const isSalePix = sale.channel === 'pix_conta' || sale.channel === 'pix_maquininha';
        if (hintsPix && !isSalePix) score += 5000;
        if (!hintsPix && rev.acquirerHint && sale.channel !== rev.acquirerHint) score += 2000;
        score += Math.min(
          Math.abs(sale.grossCents - absCents),
          Math.abs(sale.expectedNetCents - absCents)
        );
        return { sale, score };
      })
      .sort((a, b) => a.score - b.score || a.sale.saleId.localeCompare(b.sale.saleId));

    const candidateSaleIds = matchingCandidates.map((c) => c.sale.saleId);
    const matchedSaleId = candidateSaleIds.length > 0 ? candidateSaleIds[0] : null;
    const matchedSale = matchedSaleId ? saleById.get(matchedSaleId) : null;

    rev.linkedTargetKey = matchedSaleId || alertId;
    rev.linkedLabel = matchedSale
      ? `Estorno compatível c/ ${matchedSale.orderNumber ? `Pedido #${matchedSale.orderNumber}` : formatDateBrShort(matchedSale.referenceDate)}`
      : 'Débito de Estorno / Chargeback';

    const alertManual = safeManualMap[alertId] || null;
    const alreadyCoveredByConfirmedSale =
      confirmedChargebackLinkedTxKeys.has(rev.txKey) ||
      (matchedSaleId !== null && confirmedChargebackSaleIds.has(matchedSaleId));

    const isResolved = Boolean(
      alertManual?.status === 'ignored' ||
        alertManual?.status === 'settled_manual' ||
        alreadyCoveredByConfirmedSale
    );

    chargebackAlerts.push({
      alertId,
      kind: 'ofx_reversal_debit',
      severity: absCents >= 5000 ? 'critical' : 'warning',
      dateStr: rev.dateStr,
      amountCents: absCents,
      title: `Estorno / Chargeback no Extrato (${rev.bankLabel})`,
      detail: matchedSale
        ? `Débito "${rev.memo}" de ${formatBrlFromCents(absCents)} em ${formatDateBrShort(rev.dateStr)} coincide com venda de ${formatDateBrShort(matchedSale.referenceDate)} (${matchedSale.description}).`
        : `Débito "${rev.memo}" de ${formatBrlFromCents(absCents)} lançado em ${formatDateBrShort(rev.dateStr)} no ${rev.bankLabel}.`,
      bankLabel: rev.bankLabel,
      ofxTxKey: rev.txKey,
      ofxMemo: rev.memo || '',
      batchKey: matchedSale?.batchKey || null,
      matchedSaleId,
      candidateSaleIds,
      isResolved,
      manualResolution: alertManual ? { ...alertManual } : null
    });
  }

  // (b) Diferenças / retenções em lotes parciais (`batch_shortage`)
  for (const batch of dailyBatches) {
    if (batch.status !== 'partial_shortage' || batch.shortageCents <= 0) continue;
    const alertId = `alert:shortage:${batch.batchKey}`;
    const batchSales = batch.saleIds.map((id) => saleById.get(id)).filter(Boolean);
    const explainedBySaleChargebacks = batchSales
      .filter((s) => s.settlementStatus === 'chargeback')
      .reduce((acc, s) => acc + s.expectedNetCents, 0);
    const unexplainedShortageCents = Math.max(0, batch.shortageCents - explainedBySaleChargebacks);

    const alertManual = safeManualMap[alertId] || null;
    const batchManual = safeManualMap[batch.batchKey] || null;
    const isResolved = Boolean(
      alertManual?.status === 'ignored' ||
        alertManual?.status === 'settled_manual' ||
        batchManual?.status === 'ignored' ||
        unexplainedShortageCents <= BATCH_SETTLEMENT_TOLERANCE_CENTS
    );

    const matchedSaleId = batch.suspectSaleIds.length === 1 ? batch.suspectSaleIds[0] : null;
    const primaryOfx = batch.matchedOfxItems[0] || null;

    chargebackAlerts.push({
      alertId,
      kind: 'batch_shortage',
      severity: batch.shortageCents >= 5000 ? 'critical' : 'warning',
      dateStr: batch.expectedSettlementDate,
      amountCents: unexplainedShortageCents > 0 ? unexplainedShortageCents : batch.shortageCents,
      title: `Retenção / Falta de ${formatBrlFromCents(batch.shortageCents)} no Lote ${batch.acquirerLabel}`,
      detail: `Esperado líquido ${formatBrlFromCents(batch.expectedNetCents)} referente a ${batch.saleDates.map(formatDateBrShort).join(' + ')}, porém o banco depositou ${formatBrlFromCents(batch.observedBankCents)} em ${formatDateBrShort(batch.expectedSettlementDate)}${
        batch.suspectSaleIds.length > 0
          ? ` (${batch.suspectSaleIds.length} venda(s) com valor compatível com a diferença).`
          : '.'
      }`,
      bankLabel: primaryOfx?.bankLabel || batch.acquirerLabel,
      ofxTxKey: primaryOfx?.txKey || null,
      ofxMemo: batch.matchedOfxItems.map((i) => i.memo).filter(Boolean).join(' + ') || '',
      batchKey: batch.batchKey,
      matchedSaleId,
      candidateSaleIds: [...batch.suspectSaleIds],
      isResolved,
      manualResolution: alertManual ? { ...alertManual } : batchManual ? { ...batchManual } : null
    });
  }

  // (c) Chargebacks confirmados manualmente em vendas ou lotes (`manual_chargeback`)
  for (const batch of dailyBatches) {
    if (batch.manualResolution?.status !== 'chargeback') continue;
    const alertId = `alert:manual_cb:${batch.batchKey}`;
    const alertManual = safeManualMap[alertId] || null;
    const lossCents =
      batch.shortageCents > 0 ? batch.shortageCents : batch.expectedNetCents;

    chargebackAlerts.push({
      alertId,
      kind: 'manual_chargeback',
      severity: 'critical',
      dateStr: batch.expectedSettlementDate,
      amountCents: lossCents,
      title: `Chargeback Confirmado • Lote ${batch.acquirerLabel}`,
      detail:
        batch.manualResolution.note ||
        `Lote ${batch.acquirerLabel} (${batch.saleDates.map(formatDateBrShort).join(' + ')}) marcado como chargeback.`,
      bankLabel: batch.acquirerLabel,
      ofxTxKey: batch.manualResolution.linkedBankTxKey || null,
      ofxMemo: '',
      batchKey: batch.batchKey,
      matchedSaleId: null,
      candidateSaleIds: [...batch.saleIds],
      isResolved: Boolean(alertManual?.status === 'ignored'),
      manualResolution: alertManual ? { ...alertManual } : { ...batch.manualResolution }
    });
  }

  for (const sale of rawSaleItems) {
    if (sale.manualResolution?.status !== 'chargeback') continue;
    const alertId = `alert:manual_cb:${sale.saleId}`;
    const alertManual = safeManualMap[alertId] || null;

    chargebackAlerts.push({
      alertId,
      kind: 'manual_chargeback',
      severity: 'critical',
      dateStr: sale.referenceDate,
      amountCents: sale.expectedNetCents,
      title: `Chargeback Confirmado • ${sale.orderNumber ? `Pedido #${sale.orderNumber}` : sale.channelLabel}`,
      detail:
        sale.manualResolution.note ||
        `Venda de ${formatBrlFromCents(sale.grossCents)} (${sale.channelLabel}) em ${formatDateBrShort(sale.referenceDate)} marcada como chargeback.`,
      bankLabel: sale.channelLabel,
      ofxTxKey: sale.manualResolution.linkedBankTxKey || sale.bankTxKey || null,
      ofxMemo: '',
      batchKey: sale.batchKey,
      matchedSaleId: sale.saleId,
      candidateSaleIds: [sale.saleId],
      isResolved: Boolean(alertManual?.status === 'ignored'),
      manualResolution: alertManual ? { ...alertManual } : { ...sale.manualResolution }
    });
  }

  // 9. Ordenação final limpa e cálculo exato dos KPIs executivos
  const saleItems = rawSaleItems
    .map(({ _acquirerSource, ...cleanSale }) => cleanSale)
    .sort(
      (a, b) =>
        b.referenceDate.localeCompare(a.referenceDate) ||
        b.timeStr.localeCompare(a.timeStr) ||
        a.saleId.localeCompare(b.saleId)
    );

  dailyBatches.sort(
    (a, b) =>
      b.expectedSettlementDate.localeCompare(a.expectedSettlementDate) ||
      a.acquirer.localeCompare(b.acquirer)
  );

  chargebackAlerts.sort(
    (a, b) =>
      Number(a.isResolved) - Number(b.isResolved) ||
      b.dateStr.localeCompare(a.dateStr) ||
      b.amountCents - a.amountCents
  );

  const totalSalesCount = saleItems.length;
  const digitalGrossCents = saleItems.reduce((s, it) => s + it.grossCents, 0);
  const digitalMdrFeeCents = saleItems.reduce((s, it) => s + it.mdrFeeCents, 0);
  const expectedNetCents = saleItems.reduce((s, it) => s + it.expectedNetCents, 0);

  // Soma do valor efetivamente comprovado no banco (PIX 1:1 liquidados + lotes liquidados/parciais + quitações manuais)
  let confirmedBankCents = 0;

  // Vendas fora de lote (PIX Conta ou PIX Maquininha D+0)
  for (const s of saleItems) {
    if (s.batchKey) continue;
    if (s.settlementStatus === 'settled' || s.settlementStatus === 'settled_consolidated') {
      confirmedBankCents += s.settledBankCents > 0 ? s.settledBankCents : s.expectedNetCents;
    }
  }

  // Lotes D+1 (usa o valor real depositado no banco ou overrides manuais das vendas/lote)
  for (const batch of dailyBatches) {
    const bSales = batch.saleIds.map((id) => saleById.get(id)).filter(Boolean);
    if (batch.status === 'settled' || batch.status === 'settled_consolidated') {
      if (batch.manualResolution?.status === 'settled_manual') {
        confirmedBankCents +=
          batch.manualResolution.settledAmountCents !== undefined &&
          batch.manualResolution.settledAmountCents !== null
            ? Math.round(Number(batch.manualResolution.settledAmountCents))
            : batch.observedBankCents > 0
              ? batch.observedBankCents
              : batch.expectedNetCents;
      } else {
        confirmedBankCents += batch.observedBankCents;
      }
    } else if (batch.status === 'partial_shortage') {
      const manualSettledExtra = bSales
        .filter((s) => s.manualResolution?.status === 'settled_manual')
        .reduce((acc, s) => acc + (s.settledBankCents ?? s.expectedNetCents), 0);
      confirmedBankCents += Math.min(batch.expectedNetCents, batch.observedBankCents + manualSettledExtra);
    } else {
      // Lote não pago (awaiting_ofx / in_transit / overdue_unpaid / chargeback), mas pode ter vendas quitadas individualmente
      const indivSettled = bSales
        .filter((s) => s.settlementStatus === 'settled')
        .reduce((acc, s) => acc + (s.settledBankCents ?? s.expectedNetCents), 0);
      confirmedBankCents += indivSettled;
    }
  }

  const settledPct =
    expectedNetCents > 0
      ? Math.min(100, Math.round((confirmedBankCents / expectedNetCents) * 1000) / 10)
      : 0;

  let inTransitNetCents = 0;
  let inTransitCount = 0;
  let awaitingOfxNetCents = 0;
  let awaitingOfxCount = 0;
  let overdueUnpaidNetCents = 0;
  let overdueUnpaidCount = 0;
  let chargebackSalesNetCents = 0;

  for (const s of saleItems) {
    if (s.settlementStatus === 'in_transit') {
      inTransitNetCents += s.expectedNetCents;
      inTransitCount += 1;
    } else if (s.settlementStatus === 'awaiting_ofx') {
      awaitingOfxNetCents += s.expectedNetCents;
      awaitingOfxCount += 1;
    } else if (s.settlementStatus === 'overdue_unpaid') {
      overdueUnpaidNetCents += s.expectedNetCents;
      overdueUnpaidCount += 1;
    } else if (s.settlementStatus === 'chargeback') {
      chargebackSalesNetCents += s.expectedNetCents;
    }
  }

  const activeBatchShortageCents = chargebackAlerts
    .filter((a) => !a.isResolved && a.kind === 'batch_shortage')
    .reduce((acc, a) => acc + a.amountCents, 0);

  const activeUnlinkedOfxReversalCents = chargebackAlerts
    .filter((a) => !a.isResolved && a.kind === 'ofx_reversal_debit')
    .reduce((acc, a) => acc + a.amountCents, 0);

  const shortageAndChargebackCents =
    chargebackSalesNetCents + activeBatchShortageCents + activeUnlinkedOfxReversalCents;

  const chargebackAlertsCount = chargebackAlerts.filter((a) => !a.isResolved).length;

  const kpis = {
    totalSalesCount,
    digitalGrossCents,
    digitalMdrFeeCents,
    expectedNetCents,
    confirmedBankCents,
    settledPct,
    inTransitNetCents,
    inTransitCount,
    awaitingOfxNetCents,
    awaitingOfxCount,
    overdueUnpaidNetCents,
    overdueUnpaidCount,
    shortageAndChargebackCents,
    chargebackAlertsCount
  };

  return {
    kpis,
    nonBankSummary,
    banksCoverage,
    dailyBatches,
    saleItems,
    chargebackAlerts,
    ofxTimeline
  };
}
