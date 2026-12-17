/**
 * Utilitários puros para rastreabilidade completa de lançamentos ("De onde veio esse valor?")
 * e resolução determinística do arquivo/linha exata no Visualizador de Relatórios Reais.
 */

import { formatPosTerminalDisplay, normalizePosTerminalCode } from './cashPosTerminalHelper.mjs';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function formatIsoDateFullBr(iso) {
  const s = String(iso || '').trim();
  if (!ISO_DATE_RE.test(s)) return s;
  const [y, m, d] = s.split('-');
  return `${d}/${m}/${y}`;
}

function formatIsoDateShortBr(iso) {
  const s = String(iso || '').trim();
  if (!ISO_DATE_RE.test(s)) return s;
  const [, m, d] = s.split('-');
  return `${d}/${m}`;
}

function formatCentsLocal(cents) {
  const v = Number(cents || 0) / 100;
  return `R$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function inferFileTypeFromSource(source, fileTypeHint = '') {
  const hint = String(fileTypeHint || '').trim();
  if (hint) return hint;
  const s = String(source || '').toLowerCase();
  if (s === 'c6pay') return 'adquirente_c6pay';
  if (s === 'rede') return 'adquirente_rede';
  if (s === 'ofx' || s === 'extrato_generico') return 'extrato_ofx';
  if (s === 'pdv') return 'pdv_vendas';
  return '';
}

function inferShortFileLabel(fileType, fileName = '', source = '') {
  const ft = inferFileTypeFromSource(source, fileType);
  if (ft === 'adquirente_c6pay') return 'C6 Pay Detalhado';
  if (ft === 'adquirente_rede') return 'Relatório Rede';
  if (ft === 'extrato_ofx' || ft === 'extrato_generico') return 'Extrato Bancário (OFX)';
  if (ft === 'pdv_vendas') return 'PDV Vendas';
  if (fileName) return fileName;
  return 'Relatório Importado';
}

function extractTerminalCodeFromItem(item) {
  const meta = item?.metadata || {};
  const fromMeta = normalizePosTerminalCode(meta.idPdc || meta.terminalCode || '');
  if (fromMeta) return fromMeta;
  const fromTerminalName = normalizePosTerminalCode(item?.terminalName || '');
  if (fromTerminalName && /^(?:\d{4,}|[A-Z0-9-]{4,})$/i.test(fromTerminalName)) {
    return fromTerminalName;
  }
  return '';
}

function extractUniqueDocRef(item) {
  const meta = item?.metadata || {};
  const src = String(item?.source || '').toLowerCase();
  const nsu = String(meta.nsu || '').trim();
  if (nsu && nsu !== '-') return `NSU ${nsu}`;
  const txId = String(meta.transactionId || '').trim();
  if (txId && txId !== '-') return `ID ${txId}`;
  const fitid = String(meta.fitid || '').trim();
  if (fitid && !/^(0+|n\/?a|none|-)$/i.test(fitid)) {
    return fitid.length > 18 ? `FITID ${fitid.slice(0, 14)}…` : `FITID ${fitid}`;
  }
  const ref = String(item?.referenceCode || '').trim();
  if (ref && ref !== '-') {
    if (src === 'pdv') return `Pedido #${ref}`;
    if (src === 'c6pay' || src === 'rede') return `NSU ${ref}`;
    return `Ref ${ref}`;
  }
  return '';
}

/**
 * Descreve a proveniência detalhada de um lançamento conciliado, sobra ou falta,
 * incluindo arquivo de origem, número da linha, NSU/FITID, PDC/POS e avisos de data.
 */
export function describeItemReportProvenance(item, sessionReferenceDate = '') {
  if (!item || typeof item !== 'object') {
    return {
      fileName: '',
      shortFileLabel: '',
      fileType: '',
      sourceFileId: '',
      rowNumber: null,
      rowBadgeText: '',
      uniqueDocRef: '',
      terminalCode: '',
      terminalNickname: '',
      terminalBadgeText: '',
      rawDateNotice: '',
      wrongPeriodFileWarning: '',
      financialDetailText: ''
    };
  }

  const meta = item.metadata || {};
  const fileType = inferFileTypeFromSource(item.source, meta.sourceFileType);
  const fileName = String(meta.sourceFileName || '').trim() || inferShortFileLabel(fileType, '', item.source);
  const shortFileLabel = inferShortFileLabel(fileType, fileName, item.source);
  const rowNumRaw = Number(meta.sourceRowIndex || 0);
  const rowNumber = Number.isFinite(rowNumRaw) && rowNumRaw > 0 ? Math.round(rowNumRaw) : null;
  const rowBadgeText = rowNumber ? `Linha #${rowNumber}` : '';
  const uniqueDocRef = extractUniqueDocRef(item);

  const src = String(item.source || '').toLowerCase();
  const acquirer = src === 'rede' ? 'rede' : 'c6pay';
  const terminalCode = src === 'c6pay' || src === 'rede' ? extractTerminalCodeFromItem(item) : '';
  const terminalNickname = String(meta.terminalNickname || '').trim();
  const terminalBadgeText = terminalCode
    ? formatPosTerminalDisplay({
        code: terminalCode,
        nickname: terminalNickname,
        acquirer
      })
    : '';

  const rawDateStr = String(meta.rawDateStr || '').trim();
  const rawTimeStr = String(meta.rawTimeStr || item.timeStr || '').trim();
  let rawDateNotice = '';
  if (rawDateStr && item.dateStr && rawDateStr !== item.dateStr) {
    const timeSuffix = rawTimeStr ? ` às ${rawTimeStr}` : '';
    rawDateNotice = `Data bruta na planilha: ${formatIsoDateShortBr(rawDateStr)}${timeSuffix} (ajuste de virada UTC 21h)`;
  }

  const origStart = String(meta.sourceOriginalPeriodStart || '').trim();
  const origEnd = String(meta.sourceOriginalPeriodEnd || '').trim();
  const refDate = String(sessionReferenceDate || '').trim();
  let wrongPeriodFileWarning = '';
  if (
    ISO_DATE_RE.test(origStart) &&
    ISO_DATE_RE.test(origEnd) &&
    origStart === origEnd &&
    ISO_DATE_RE.test(refDate) &&
    origStart !== refDate
  ) {
    wrongPeriodFileWarning = `Atenção: veio de relatório cujo período original é ${formatIsoDateFullBr(origStart)}`;
  }

  const parts = [];
  if (src === 'c6pay' || src === 'rede') {
    const gross = Number(item.amountCents || 0);
    const fee = Math.max(0, Number(item.feeCents || 0));
    const net = Number(item.netAmountCents ?? (gross - fee));
    parts.push(`Bruto ${formatCentsLocal(gross)}`);
    if (fee > 0) parts.push(`Taxa ${formatCentsLocal(fee)}`);
    if (net > 0 && (fee > 0 || net !== gross)) parts.push(`Líquido ${formatCentsLocal(net)}`);
    if (meta.statusRaw) parts.push(`Status: ${String(meta.statusRaw).trim()}`);
    if (meta.bandeira) parts.push(String(meta.bandeira).trim());
  } else {
    parts.push(`Valor ${formatCentsLocal(item.amountCents)}`);
    if (meta.formaPagto || meta.administradora) {
      parts.push([meta.formaPagto, meta.administradora].filter(Boolean).join(' • '));
    }
    if (meta.ofxClass) {
      parts.push(String(meta.ofxClass).replace(/_/g, ' '));
    }
  }

  return {
    fileName,
    shortFileLabel,
    fileType,
    sourceFileId: String(meta.sourceFileId || ''),
    rowNumber,
    rowBadgeText,
    uniqueDocRef,
    terminalCode,
    terminalNickname,
    terminalBadgeText,
    rawDateNotice,
    wrongPeriodFileWarning,
    financialDetailText: parts.filter(Boolean).join(' • ')
  };
}

function fileContainsMatchingRow(file, item) {
  const rows = Array.isArray(file?.parsed?.rows) ? file.parsed.rows : [];
  if (rows.length === 0) return 0;

  const meta = item?.metadata || {};
  const targetRowIdx = Number(meta.sourceRowIndex || 0);
  const targetAmt = Math.round(Number(item.amountCents || 0));
  const targetTime = String(meta.rawTimeStr || item.timeStr || '').trim();
  const targetRef = String(meta.nsu || meta.transactionId || meta.fitid || item.referenceCode || '').trim();

  let bestScore = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;
    const rAmt = Math.round(Number(r.amountCents ?? r.totalCents ?? 0));
    if (rAmt !== targetAmt) continue;

    let score = 10;
    const rRowIdx = Number(r.rowIndex ?? (i + 1));
    const rTime = String(r.timeStr || '').trim();
    const rRef = String(r.nsu || r.transactionId || r.fitid || r.refnum || r.numero || '').trim();

    if (targetRowIdx > 0 && rRowIdx === targetRowIdx) score += 40;
    if (targetRef && targetRef !== '-' && rRef === targetRef) score += 50;
    if (targetTime && rTime === targetTime) score += 25;

    if (score > bestScore) bestScore = score;
  }
  return bestScore;
}

/**
 * Localiza exatamente qual arquivo (inclusive distinguindo 2 arquivos de mesmo nome) e qual linha
 * devem ser destacados ao clicar em "Ver no Relatório".
 */
export function resolveRawReportInspectionTarget(files = [], item, sessionReferenceDate = '') {
  if (!Array.isArray(files) || files.length === 0 || !item) return null;

  const provenance = describeItemReportProvenance(item, sessionReferenceDate);
  const meta = item.metadata || {};
  const inspectable = files.filter((f) => f && f.parsed?.status === 'ok');
  if (inspectable.length === 0) return null;

  let chosen = null;
  if (provenance.sourceFileId) {
    chosen = inspectable.find((f) => f.id === provenance.sourceFileId) || null;
  }

  if (!chosen) {
    const expectedType = provenance.fileType;
    const candidates = expectedType
      ? inspectable.filter((f) => f.parsed?.fileType === expectedType)
      : inspectable;
    const pool = candidates.length > 0 ? candidates : inspectable;

    let bestScore = -1;
    for (const f of pool) {
      let score = fileContainsMatchingRow(f, item);
      if (provenance.fileName && f.fileName === provenance.fileName) {
        score += 5;
      }
      if (score > bestScore) {
        bestScore = score;
        chosen = f;
      }
    }

    if (bestScore <= 0 && provenance.fileName) {
      chosen = pool.find((f) => f.fileName === provenance.fileName) || pool[0] || null;
    }
  }

  if (!chosen) return null;

  return {
    fileId: chosen.id,
    fileName: chosen.fileName,
    sourceRowIndex: provenance.rowNumber,
    referenceCode: String(meta.nsu || meta.transactionId || meta.fitid || item.referenceCode || '').trim(),
    nsu: String(meta.nsu || '').trim(),
    idPdc: String(meta.idPdc || provenance.terminalCode || '').trim(),
    amountCents: Math.round(Number(item.amountCents || 0)),
    timeStr: String(meta.rawTimeStr || item.timeStr || '').trim(),
    dateStr: String(item.dateStr || '').trim(),
    rawDateStr: String(meta.rawDateStr || item.dateStr || '').trim(),
    description: String(item.description || '').trim(),
    provenance
  };
}
