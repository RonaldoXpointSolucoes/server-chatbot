/**
 * Parser puro deterministico para documentos contabeis e de Departamento Pessoal (DP):
 * - GFD (Guia do FGTS Digital - mensal e 13o)
 * - DARF (INSS 1082, IRRF 0561, mensal e 13o)
 * - Holerites / Demonstrativos de Pagamento (EC Contabil e padroes similares, mensal, adiantamento e 13o)
 *   com normalizacao de OCR espacado e deduplicacao automatica das 2 vias por pagina
 * - Ponto / Horas Extras / Vales / Ferias via CSV, matriz XLSX ou texto estruturado.
 *
 * IMPORTANTE: Opera estritamente sobre texto/paginas/linhas ja extraidos (sem importar pdf-parse).
 */

import { parseMoneyToCents, parseCashDateTime } from './cashFileParsers.mjs';

const PT_MONTHS = new Map([
  ['JANEIRO', '01'],
  ['FEVEREIRO', '02'],
  ['MARCO', '03'],
  ['ABRIL', '04'],
  ['MAIO', '05'],
  ['JUNHO', '06'],
  ['JULHO', '07'],
  ['AGOSTO', '08'],
  ['SETEMBRO', '09'],
  ['OUTUBRO', '10'],
  ['NOVEMBRO', '11'],
  ['DEZEMBRO', '12']
]);

function stripAccentsUpper(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

function sanitizeDigits(raw) {
  return String(raw || '').replace(/\D/g, '');
}

function parseLocaleNumber(val) {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  let str = String(val).trim().replace(/[^0-9.,-]/g, '');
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

/**
 * Normaliza textos vindos de OCR onde digitos e pontuacoes numericas ficam espacados
 * (ex.: "1 . 8 0 0 , 0 0" -> "1.800,00", "3 9 . 7 6 8 . 4 8 7 / 0 0 0 1 - 9 2" -> "39.768.487/0001-92"),
 * preservando colunas separadas por tab ou multiplos espacos e intervalos de datas ("01/12/2026 - 31/12/2026").
 */
export function normalizeSpacedOcrText(rawText) {
  const input = String(rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00A0/g, ' ');

  if (!input) return '';

  const collapseSegment = (seg) => {
    let out = seg;
    // Junta "1 3 º / 2 0 2 6" -> "13º/2026"
    out = out.replace(/(\d)\s+([º°])\s*\/\s*(\d)/g, '$1$2/$3');

    // Junta sequencias de digitos unicos espacados com separadores ., / (ex.: "1 . 8 0 0 , 0 0", "3 9 . 7 6 8 . 4 8 7 / 0 0 0 1")
    out = out.replace(
      /(?<![A-Za-zÀ-ú0-9])(\d(?:\s*[.,/]\s*\d|\s+\d){1,})(?![A-Za-zÀ-ú0-9])/g,
      (match) => {
        // Verifica se a sequencia contem pelo menos um par de digito espacado ou pontuacao espacada
        if (!/\s/.test(match)) return match;
        return match.replace(/\s+/g, '');
      }
    );

    // Junta espacos residuais ao redor de ponto/virgula dentro de numeros ("1 .800 , 00")
    out = out.replace(/(\d)\s*([.,])\s*(\d)/g, '$1$2$3');
    // Junta espacos em datas parciais ("08 / 12 / 2026")
    out = out.replace(/(\d{1,2})\s*\/\s*(\d{2})\s*\/\s*(\d{4})/g, '$1/$2/$3');
    out = out.replace(/(\d{1,2})\s*\/\s*(20\d{2})\b/g, '$1/$2');
    // Junta hifen de CNPJ ("0001 - 92") e digito verificador de guias ("1482885 - 2"), preservando "2026 - 31/12/2026"
    out = out.replace(/(\/\d{4})\s*-\s*(\d{2})(?![\d/])/g, '$1-$2');
    out = out.replace(/(\d{5,})\s*-\s*(\d{1,2})(?![\d/])/g, '$1-$2');
    return out;
  };

  return input
    .split('\n')
    .map((line) => {
      const parts = line.split(/(\t+| {2,})/);
      return parts.map((p, idx) => (idx % 2 === 1 ? p : collapseSegment(p))).join('');
    })
    .join('\n');
}

function normalizeCompetenceString(raw) {
  const s = stripAccentsUpper(raw);
  if (!s) return '';
  const numMatch = s.match(/\b(1[0-3]|0?[1-9])(?:[º°O])?\s*\/\s*(20\d{2})\b/);
  if (numMatch) {
    return `${numMatch[2]}-${String(Number(numMatch[1])).padStart(2, '0')}`;
  }
  for (const [mName, mNum] of PT_MONTHS.entries()) {
    const ptMatch = s.match(new RegExp(`\\b${mName}\\s*\\/\\s*(20\\d{2})\\b`));
    if (ptMatch) return `${ptMatch[1]}-${mNum}`;
  }
  const isoMatch = s.match(/\b(20\d{2})-(1[0-3]|0[1-9])\b/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}`;
  return '';
}

function extractLabelValue(lines, labelRegex) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!labelRegex.test(line)) continue;
    const sameLineMatch = line.match(/(-?[\d.]+,\d{2})\s*$/);
    if (sameLineMatch) return parseMoneyToCents(sameLineMatch[1]);
    if (i + 1 < lines.length) {
      const nextLine = lines[i + 1].trim();
      const nextMatch = nextLine.match(/^(-?[\d.]+,\d{2})$/);
      if (nextMatch) return parseMoneyToCents(nextMatch[1]);
    }
  }
  return 0;
}

function parseGfdFgtsDocument(normText) {
  const lines = normText.split('\n').map((l) => l.trim()).filter(Boolean);

  let cnpj = '';
  let companyName = '';
  let identifierCode = '';
  let dueDate = '';
  let totalCents = 0;
  let competence = '';
  let workersCount = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const upper = stripAccentsUpper(line);
    const next = lines[i + 1] || '';

    if (upper === 'CPF/CNPJ DO EMPREGADOR' && !cnpj) {
      cnpj = sanitizeDigits(next);
    } else if (upper.includes('NOME/RAZAO SOCIAL DO EMPREGADOR') && !companyName) {
      companyName = next;
    } else if (upper === 'IDENTIFICADOR' && !identifierCode) {
      identifierCode = next;
    } else if (upper === 'PAGAR ESTE DOCUMENTO ATE' && !dueDate) {
      dueDate = parseCashDateTime(next).dateStr;
    } else if (upper === 'VALOR A RECOLHER' && totalCents === 0) {
      totalCents = parseMoneyToCents(next);
    } else if (upper.startsWith('TOTAL DA GUIA:') && totalCents === 0) {
      const m = line.match(/([\d.]+,\d{2})/);
      if (m) totalCents = parseMoneyToCents(m[1]);
    }
  }

  // Linha de composicao: "3.075,49\t0,00\t3.075,49 0,00 0,00\t11/2026 12"
  let fgtsTotalCents = 0;
  let encargosCents = 0;
  let fgtsMensalCents = 0;
  let fgtsRescisorioCents = 0;
  let indenizacaoCents = 0;

  const compRowMatch = normText.match(
    /([\d.]+,\d{2})\s+([\d.]+,\d{2})\s+([\d.]+,\d{2})\s+([\d.]+,\d{2})\s+([\d.]+,\d{2})\s+(1[0-3]|0?[1-9])(?:[º°o])?\/(20\d{2})\s+(\d{1,4})\b/i
  );
  if (compRowMatch) {
    fgtsTotalCents = parseMoneyToCents(compRowMatch[1]);
    encargosCents = parseMoneyToCents(compRowMatch[2]);
    fgtsMensalCents = parseMoneyToCents(compRowMatch[3]);
    fgtsRescisorioCents = parseMoneyToCents(compRowMatch[4]);
    indenizacaoCents = parseMoneyToCents(compRowMatch[5]);
    competence = `${compRowMatch[7]}-${String(Number(compRowMatch[6])).padStart(2, '0')}`;
    workersCount = Number(compRowMatch[8]) || 0;
  } else {
    const tagMatch = normText.match(/\b\d{8,14}\s+(1[0-3]|0?[1-9])\/(20\d{2})\b/);
    if (tagMatch) {
      competence = `${tagMatch[2]}-${String(Number(tagMatch[1])).padStart(2, '0')}`;
    } else {
      competence = normalizeCompetenceString(normText);
    }
  }

  if (!cnpj) {
    const tagCnpj = normText.match(/\bTag\s+(\d{8,14})\s+\d{2}\/20\d{2}/i);
    if (tagCnpj) cnpj = tagCnpj[1];
  }

  const finalTotal = totalCents || fgtsTotalCents || fgtsMensalCents;
  const isThirteenth = competence.endsWith('-13') || /13[º°]\/20\d{2}/i.test(normText);

  return {
    ok: true,
    docType: 'gfd_fgts',
    competence,
    dueDate,
    cnpj,
    companyName,
    documentNumber: identifierCode,
    identifierCode,
    totalCents: finalTotal,
    workersCount,
    taxBreakdown: {
      fgtsTotalCents: finalTotal,
      fgtsMensalCents: fgtsMensalCents || finalTotal,
      fgtsRescisorioCents,
      indenizacaoCents,
      encargosCents,
      isThirteenth
    },
    payslips: [],
    events: [],
    warnings: []
  };
}

function parseDarfDocument(normText) {
  const lines = normText.split('\n').map((l) => l.trim()).filter(Boolean);

  let cnpj = '';
  let companyName = '';
  const cnpjLine = lines.find((l) => /\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}/.test(l));
  if (cnpjLine) {
    const m = cnpjLine.match(/(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})(?:\s+(.+))?/);
    if (m) {
      cnpj = sanitizeDigits(m[1]);
      if (m[2] && !/CNPJ/i.test(m[2])) companyName = m[2].trim();
    }
  }

  const docNumMatch = normText.match(/\b(\d{2}\.\d{2}\.\d{5}\.\d{7}-\d)\b/);
  const documentNumber = docNumMatch ? docNumMatch[1] : '';

  const recMatch = normText.match(/N[º°o]\s*Recibo\s*Declara[çc][ãa]o:\s*(\d+)/i);
  const identifierCode = recMatch ? recMatch[1] : documentNumber;

  let dueDate = '';
  const dueMatch =
    normText.match(/Pagar\s+este\s+documento\s+at[eé]\s*(\d{2}\/\d{2}\/\d{4})/i) ||
    normText.match(/Pagar\s+at[eé]:\s*(\d{2}\/\d{2}\/\d{4})/i) ||
    normText.match(/Vencimento:\s*(\d{2}\/\d{2}\/\d{4})/i);
  if (dueMatch) dueDate = parseCashDateTime(dueMatch[1]).dateStr;

  let totalCents = 0;
  const totalMatch =
    normText.match(/Valor\s+Total\s+do\s+Documento\s+([\d.]+,\d{2})/i) ||
    normText.match(/Valor:\s*([\d.]+,\d{2})/i) ||
    normText.match(/Totais\s+([\d.]+,\d{2})/i);
  if (totalMatch) totalCents = parseMoneyToCents(totalMatch[1]);

  const isThirteenth = /13[º°o]?\s*(?:SAL[AÁ]RIO|SAL\b)/i.test(normText);
  let competence = '';
  const paMonthMatch = normText.match(/PA:\s*(\d{2}\/20\d{2})/i);
  if (paMonthMatch) {
    competence = normalizeCompetenceString(paMonthMatch[1]);
  } else if (isThirteenth) {
    const yrMatch = normText.match(/PA:\s*(20\d{2})/i) || normText.match(/\b(20\d{2})\b/);
    if (yrMatch) competence = `${yrMatch[1]}-13`;
  }
  if (!competence) {
    competence = normalizeCompetenceString(normText);
  }

  const codes = [];
  let inssCents = 0;
  let inssWithheldCents = 0;
  let inssPatronalCents = 0;
  let irrfCents = 0;
  let otherTaxesCents = 0;

  for (const line of lines) {
    const cm = line.match(/^(\d{4})\s+(.+?)\s+([\d.]+,\d{2})(?:\s+([\d.]+,\d{2}))?\s*$/);
    if (!cm) continue;
    const code = cm[1];
    const description = cm[2].trim();
    const amountCents = parseMoneyToCents(cm[3]);
    const upperDesc = stripAccentsUpper(description);

    let category = 'outros';
    if (code === '1082' || code === '1099' || code === '1138' || code === '1141' || code === '1646' || upperDesc.includes('CONTR PREV') || upperDesc.includes('INSS')) {
      category = 'inss';
      inssCents += amountCents;
      if (code === '1138' || code === '1646' || upperDesc.includes('PATRONAL')) {
        inssPatronalCents += amountCents;
      } else {
        inssWithheldCents += amountCents;
      }
    } else if (code === '0561' || code === '0588' || code === '3208' || code === '3562' || upperDesc.includes('IRRF')) {
      category = 'irrf';
      irrfCents += amountCents;
    } else {
      otherTaxesCents += amountCents;
    }

    codes.push({ code, description, amountCents, category });
  }

  const computedSum = inssCents + irrfCents + otherTaxesCents;
  const finalTotal = totalCents || computedSum;

  return {
    ok: true,
    docType: 'darf',
    competence,
    dueDate,
    cnpj,
    companyName,
    documentNumber,
    identifierCode,
    totalCents: finalTotal,
    workersCount: 0,
    taxBreakdown: {
      inssCents,
      inssWithheldCents,
      inssPatronalCents,
      irrfCents,
      otherTaxesCents,
      isThirteenth,
      codes
    },
    payslips: [],
    events: [],
    warnings: []
  };
}

function classifyPayslipRubric(code, description) {
  const upper = stripAccentsUpper(description);
  // Codigos 0xx/1xx/2xx geralmente vencimentos; 3xx/4xx/5xx/9xx descontos
  const isDiscountCode = /^[3459]/.test(String(code || ''));
  const isExplicitEarning =
    upper.includes('SALARIO DECIMO') ||
    upper.includes('ADIANTAMENTO DE SALARIO') ||
    upper.includes('SALARIO BASE') ||
    upper.includes('SALARIO NORMAL') ||
    upper.includes('HORA EXTRA') ||
    upper.includes('HORAS EXTRAS') ||
    upper.includes('ADICIONAL') ||
    upper.includes('COMISSAO') ||
    upper.includes('GORJETA') ||
    upper.includes('GRATIFICACAO') ||
    upper.includes('DSR') ||
    (upper.includes('FERIAS') && !upper.includes('DESCONTO'));

  if (isExplicitEarning && !upper.includes('DESCONTO') && !upper.includes('RETENCAO')) {
    return 'earning';
  }
  if (
    isDiscountCode ||
    upper.includes('DESCONTO') ||
    upper.includes('RETENCAO') ||
    upper.includes('INSS') ||
    upper.includes('IRRF') ||
    upper.startsWith('IR ') ||
    upper.includes('VALE') ||
    upper.includes('FALTA') ||
    upper.includes('ATRASO') ||
    upper.includes('CONTRIBUICAO')
  ) {
    return 'discount';
  }
  return 'earning';
}

function parseSinglePayslipBlock(blockText, fallbackMeta) {
  const lines = blockText.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 4) return null;

  let cnpj = fallbackMeta.cnpj || '';
  const cnpjMatch = blockText.match(/(\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})/);
  if (cnpjMatch) cnpj = sanitizeDigits(cnpjMatch[1]);

  let companyName = fallbackMeta.companyName || '';
  for (const ln of lines.slice(0, 4)) {
    if (/LTDA|EIRELI|ME\b|EPP|S\/A|COMERCIO|HAMBURGUERIA/i.test(ln) && !/EC CONTABIL/i.test(ln)) {
      companyName = ln;
      break;
    }
  }

  let competence = fallbackMeta.competence || '';
  const compHeaderMatch = blockText.match(/\b(\d{2})\/(20\d{2})\b/);
  const periodMatch = blockText.match(/Periodo\s*:\s*\d{2}\/(\d{2})\/(20\d{2})/i);
  if (periodMatch) competence = `${periodMatch[2]}-${periodMatch[1]}`;
  else if (compHeaderMatch) competence = `${compHeaderMatch[2]}-${compHeaderMatch[1]}`;

  let employeeCode = '';
  let fullName = '';
  const empIdx = lines.findIndex((l) => /C[oó]digo\s+Nome\s+do\s+Funcion[aá]rio/i.test(l));
  if (empIdx !== -1 && empIdx + 1 < lines.length) {
    const empLine = lines[empIdx + 1];
    const em = empLine.match(/^(\d{1,6})\s+([A-ZÀ-Ú][A-ZÀ-Ú\s.'-]+)$/i);
    if (em) {
      employeeCode = em[1].trim();
      fullName = em[2].trim();
    }
  }
  if (!fullName) return null;

  let cbo = '';
  let roleTitle = '';
  let admissionDate = '';
  for (const line of lines) {
    const cm = line.match(/^(\d{6})\s+(.+?)\s+(\d{2}\/\d{2}\/\d{4})\s+\d+\s*$/);
    if (cm) {
      cbo = cm[1];
      roleTitle = cm[2].trim();
      admissionDate = parseCashDateTime(cm[3]).dateStr;
      break;
    }
  }

  const rubrics = [];
  let parsedEarningsCents = 0;
  let parsedDiscountsCents = 0;
  let inssWithheldCents = 0;
  let irrfWithheldCents = 0;
  let overtimeCents = 0;
  let advancePaidCents = 0;
  let advanceDiscountedCents = 0;
  let isThirteenth = false;
  let isAdvanceReceipt = false;

  for (const line of lines) {
    // Ex.: "005 Salário Décimo Terceiro 12,00 5.125,31" ou "011 Adiantamento de Salário 40,00 830,97"
    const rm = line.match(/^(\d{3,4})\s+(.+?)\s+(?:(\d+(?:,\d{2})?)\s+)?([\d.]+,\d{2})\s*$/);
    if (!rm) continue;
    const code = rm[1];
    // Ignora linha de CBO (6 digitos) ja tratada
    if (code.length > 4) continue;
    const description = rm[2].trim();
    const reference = rm[3] ? parseLocaleNumber(rm[3]) : 0;
    const amountCents = parseMoneyToCents(rm[4]);
    const kind = classifyPayslipRubric(code, description);
    const upperDesc = stripAccentsUpper(description);

    if (upperDesc.includes('DECIMO TERCEIRO') || upperDesc.includes('13O') || upperDesc.includes('13º')) {
      isThirteenth = true;
    }
    if (kind === 'earning' && upperDesc.includes('ADIANTAMENTO')) {
      isAdvanceReceipt = true;
      advancePaidCents += amountCents;
    }
    if (kind === 'discount' && upperDesc.includes('ADIANTAMENTO')) {
      advanceDiscountedCents += amountCents;
    }
    if (upperDesc.includes('INSS')) inssWithheldCents += amountCents;
    if (upperDesc.includes('IRRF') || upperDesc.includes('RETENCAO DE IR')) irrfWithheldCents += amountCents;
    if (upperDesc.includes('HORA EXTRA') || upperDesc.includes('HORAS EXTRAS')) overtimeCents += amountCents;

    if (kind === 'earning') parsedEarningsCents += amountCents;
    else parsedDiscountsCents += amountCents;

    rubrics.push({ code, description, reference, amountCents, kind });
  }

  let netCents = 0;
  const netMatch = blockText.match(/Valor\s+L[ií]quido\s+([\d.]+,\d{2})/i);
  if (netMatch) netCents = parseMoneyToCents(netMatch[1]);

  let earningsCents = parsedEarningsCents;
  let discountsCents = parsedDiscountsCents;

  const totHeaderIdx = lines.findIndex((l) => /Total\s+de\s+Vencimentos\s+Total\s+de\s+Descontos/i.test(l));
  if (totHeaderIdx !== -1 && totHeaderIdx + 1 < lines.length) {
    const numMatches = [...lines[totHeaderIdx + 1].matchAll(/([\d.]+,\d{2})/g)].map((m) => parseMoneyToCents(m[1]));
    if (numMatches.length >= 2) {
      const [valA, valB] = numMatches;
      if (netCents > 0) {
        if (Math.abs(valA - valB - netCents) <= 2) {
          earningsCents = valA;
          discountsCents = valB;
        } else if (Math.abs(valB - valA - netCents) <= 2) {
          // Layout EC Contabil frequentemente extrai Total de Descontos primeiro e Vencimentos depois
          earningsCents = valB;
          discountsCents = valA;
        } else if (parsedEarningsCents > 0) {
          const diffDirect = Math.abs(valA - parsedEarningsCents) + Math.abs(valB - parsedDiscountsCents);
          const diffSwapped = Math.abs(valB - parsedEarningsCents) + Math.abs(valA - parsedDiscountsCents);
          if (diffSwapped < diffDirect) {
            earningsCents = valB;
            discountsCents = valA;
          } else {
            earningsCents = valA;
            discountsCents = valB;
          }
        }
      }
    }
  }

  if (netCents === 0 && earningsCents >= discountsCents) {
    netCents = earningsCents - discountsCents;
  }

  const baseSalaryCents = extractLabelValue(lines, /^Sal[aá]rio\s+Base\b/i);
  const inssBaseCents = extractLabelValue(lines, /^Sal\.?\s*Contr\.?\s*INSS\b/i);
  const fgtsBaseCents = extractLabelValue(lines, /^Base\s+C[aá]lc\.?\s*FGTS\b/i);
  const fgtsCents = extractLabelValue(lines, /^F\.?G\.?T\.?S\.?\s+do\s+M[eê]s\b/i);
  const irrfBaseCents = extractLabelValue(lines, /^Base\s+C[aá]lc\.?\s*IRRF\b/i);

  const payrollSubtype = isThirteenth
    ? 'holerite_13'
    : isAdvanceReceipt && rubrics.every((r) => r.kind === 'discount' || /ADIANTAMENTO/i.test(r.description))
      ? 'holerite_adiantamento'
      : 'holerite_mensal';

  return {
    cnpj,
    companyName,
    competence,
    payrollSubtype,
    employeeCode,
    fullName,
    cbo,
    roleTitle,
    admissionDate,
    baseSalaryCents,
    earningsCents,
    discountsCents,
    netCents,
    fgtsCents,
    fgtsBaseCents,
    inssBaseCents,
    irrfBaseCents,
    inssWithheldCents,
    irrfWithheldCents,
    overtimeCents,
    advancePaidCents,
    advanceDiscountedCents,
    rubrics
  };
}

function splitPageIntoReceiptBlocks(pageText) {
  const markerRegex = /(?:Demonstrativo\s+de\s+Pagamento\s+de\s+Sal[aá]rio|Recibo\s+de\s+Pagamento)/gi;
  const indices = [];
  let match;
  while ((match = markerRegex.exec(pageText)) !== null) {
    indices.push(match.index);
    if (match[0].length === 0) markerRegex.lastIndex += 1;
  }
  if (indices.length <= 1) return [pageText];

  const blocks = [];
  for (let i = 0; i < indices.length; i++) {
    // Recua ate 2 linhas antes do marcador para incluir Razao Social e Endereco
    const startSearch = pageText.lastIndexOf('\n', Math.max(0, indices[i] - 1));
    let blockStart = indices[i];
    if (startSearch !== -1) {
      const prevLineStart = pageText.lastIndexOf('\n', Math.max(0, startSearch - 1));
      const twoLinesBack = prevLineStart !== -1 ? pageText.lastIndexOf('\n', Math.max(0, prevLineStart - 1)) : 0;
      blockStart = twoLinesBack >= 0 ? twoLinesBack + 1 : 0;
    }
    const nextStart = i + 1 < indices.length ? indices[i + 1] : pageText.length;
    blocks.push(pageText.slice(blockStart, nextStart));
  }
  return blocks;
}

function parseHoleritesDocument(normPages, normFullText) {
  const rawChunks = normPages.length > 0 ? normPages : [normFullText];
  const payslips = [];
  const seenKeys = new Set();
  let deduplicatedCopiesCount = 0;
  const fallbackMeta = { cnpj: '', companyName: '', competence: '' };

  for (const chunk of rawChunks) {
    const blocks = splitPageIntoReceiptBlocks(chunk);
    for (const block of blocks) {
      const parsed = parseSinglePayslipBlock(block, fallbackMeta);
      if (!parsed) continue;
      if (parsed.cnpj && !fallbackMeta.cnpj) fallbackMeta.cnpj = parsed.cnpj;
      if (parsed.companyName && !fallbackMeta.companyName) fallbackMeta.companyName = parsed.companyName;
      if (parsed.competence && !fallbackMeta.competence) fallbackMeta.competence = parsed.competence;

      const dedupKey = [
        parsed.competence,
        parsed.payrollSubtype,
        parsed.employeeCode,
        stripAccentsUpper(parsed.fullName),
        parsed.earningsCents,
        parsed.discountsCents,
        parsed.netCents
      ].join('|');

      if (seenKeys.has(dedupKey)) {
        deduplicatedCopiesCount += 1;
        continue;
      }
      seenKeys.add(dedupKey);
      payslips.push(parsed);
    }
  }

  const subtypeCounts = new Map();
  for (const p of payslips) {
    subtypeCounts.set(p.payrollSubtype, (subtypeCounts.get(p.payrollSubtype) || 0) + 1);
  }
  let dominantDocType = 'holerite_mensal';
  let bestCount = -1;
  for (const [st, cnt] of subtypeCounts.entries()) {
    if (cnt > bestCount) {
      bestCount = cnt;
      dominantDocType = st;
    }
  }

  const grossTotalCents = payslips.reduce((s, p) => s + p.earningsCents, 0);
  const discountsTotalCents = payslips.reduce((s, p) => s + p.discountsCents, 0);
  const netTotalCents = payslips.reduce((s, p) => s + p.netCents, 0);
  const fgtsTotalCents = payslips.reduce((s, p) => s + p.fgtsCents, 0);
  const inssWithheldTotalCents = payslips.reduce((s, p) => s + p.inssWithheldCents, 0);
  const irrfWithheldTotalCents = payslips.reduce((s, p) => s + p.irrfWithheldCents, 0);
  const overtimeTotalCents = payslips.reduce((s, p) => s + p.overtimeCents, 0);

  const events = [];
  for (const p of payslips) {
    for (const r of p.rubrics) {
      events.push({
        employeeCode: p.employeeCode,
        employeeName: p.fullName,
        competence: p.competence,
        eventType: dominantDocType,
        code: r.code,
        description: r.description,
        referenceHours: r.reference,
        earningsCents: r.kind === 'earning' ? r.amountCents : 0,
        discountsCents: r.kind === 'discount' ? r.amountCents : 0,
        netCents: r.kind === 'earning' ? r.amountCents : -r.amountCents
      });
    }
  }

  return {
    ok: payslips.length > 0,
    errorMessage: payslips.length === 0 ? 'Nenhum holerite valido encontrado no documento.' : undefined,
    docType: dominantDocType,
    competence: fallbackMeta.competence || normalizeCompetenceString(normFullText),
    dueDate: '',
    cnpj: fallbackMeta.cnpj,
    companyName: fallbackMeta.companyName,
    documentNumber: '',
    identifierCode: '',
    totalCents: grossTotalCents || netTotalCents,
    workersCount: payslips.length,
    taxBreakdown: {
      grossTotalCents,
      discountsTotalCents,
      netTotalCents,
      fgtsTotalCents,
      inssWithheldTotalCents,
      irrfWithheldTotalCents,
      overtimeTotalCents,
      deduplicatedCopiesCount,
      isThirteenth: dominantDocType === 'holerite_13'
    },
    payslips,
    events,
    warnings: []
  };
}

function parseTabularDpEvents({ matrix, rows, text, fileName }) {
  let effectiveMatrix = Array.isArray(matrix) && matrix.length > 0 ? matrix : null;

  if (!effectiveMatrix && Array.isArray(rows) && rows.length > 0) {
    const keys = Object.keys(rows[0]);
    effectiveMatrix = [keys, ...rows.map((r) => keys.map((k) => r[k]))];
  }

  if (!effectiveMatrix && text) {
    const lines = String(text)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length >= 2) {
      const sample = lines[0];
      const delim = sample.includes(';') ? ';' : sample.includes('\t') ? '\t' : ',';
      if (sample.includes(delim)) {
        effectiveMatrix = lines.map((l) => l.split(delim).map((c) => c.trim().replace(/^"|"$/g, '')));
      }
    }
  }

  if (!effectiveMatrix || effectiveMatrix.length < 2) {
    return null;
  }

  let headerIdx = -1;
  for (let i = 0; i < Math.min(10, effectiveMatrix.length); i++) {
    const rowUpper = (effectiveMatrix[i] || []).map((c) => stripAccentsUpper(c)).join('|');
    if (
      rowUpper.includes('FUNCIONARIO') ||
      rowUpper.includes('COLABORADOR') ||
      rowUpper.includes('EMPREGADO') ||
      rowUpper.includes('NOME')
    ) {
      headerIdx = i;
      break;
    }
  }
  if (headerIdx === -1) return null;

  const headers = (effectiveMatrix[headerIdx] || []).map((c) => stripAccentsUpper(c));
  const findHeader = (...terms) => headers.findIndex((h) => terms.some((t) => h.includes(t)));

  const colName = findHeader('FUNCIONARIO', 'COLABORADOR', 'EMPREGADO', 'NOME');
  const colCode = findHeader('CODIGO', 'MATRICULA', 'COD');
  const colDate = findHeader('DATA', 'COMPETENCIA', 'OCORRENCIA', 'INICIO');
  const colHours = findHeader('HORAS', 'EXTRA', 'HE', 'REFERENCIA');
  const colFaltas = findHeader('FALTA', 'ATRASO');
  const colValor = findHeader('VALOR', 'LIQUIDO', 'TOTAL', 'SALARIO', 'VALE', 'ADICIONAL');
  const colDesc = findHeader('DESCRICAO', 'EVENTO', 'TIPO', 'MOTIVO', 'OBSERVACAO');

  const fullHeaderUpper = headers.join(' ') + ' ' + stripAccentsUpper(fileName);
  let docType = 'ponto_horas';
  if (fullHeaderUpper.includes('FERIAS')) docType = 'ferias';
  else if (fullHeaderUpper.includes('VALE') || fullHeaderUpper.includes('ADIANTAMENTO')) docType = 'vales_dp';

  const events = [];
  const workerSet = new Set();
  let totalCents = 0;
  let competence = '';

  for (let i = headerIdx + 1; i < effectiveMatrix.length; i++) {
    const row = effectiveMatrix[i] || [];
    const empName = colName !== -1 ? String(row[colName] ?? '').trim() : '';
    if (!empName || /^total$/i.test(empName)) continue;

    const empCode = colCode !== -1 ? String(row[colCode] ?? '').trim() : '';
    const dateRaw = colDate !== -1 ? row[colDate] : '';
    const dt = parseCashDateTime(dateRaw);
    const rowComp = dt.dateStr ? dt.dateStr.slice(0, 7) : normalizeCompetenceString(String(dateRaw || ''));
    if (!competence && rowComp) competence = rowComp;

    const hours = colHours !== -1 ? parseLocaleNumber(row[colHours]) : 0;
    const faltas = colFaltas !== -1 ? parseLocaleNumber(row[colFaltas]) : 0;
    const amountCents = colValor !== -1 ? Math.abs(parseMoneyToCents(row[colValor])) : 0;
    const desc = colDesc !== -1 ? String(row[colDesc] ?? '').trim() : '';

    const isDiscount = docType === 'vales_dp' || faltas > 0 || /VALE|FALTA|DESCONTO/i.test(desc);
    workerSet.add(stripAccentsUpper(empName));
    totalCents += amountCents;

    events.push({
      employeeCode: empCode,
      employeeName: empName,
      competence: rowComp || competence,
      occurredOn: dt.dateStr || '',
      eventType: docType,
      description: desc || (docType === 'ferias' ? 'Ferias' : docType === 'vales_dp' ? 'Vale Colaborador' : 'Ponto / Horas'),
      referenceHours: hours || faltas,
      earningsCents: isDiscount ? 0 : amountCents,
      discountsCents: isDiscount ? amountCents : 0,
      netCents: isDiscount ? -amountCents : amountCents
    });
  }

  if (events.length === 0) return null;

  return {
    ok: true,
    docType,
    competence: competence || normalizeCompetenceString(text || fileName || ''),
    dueDate: '',
    cnpj: '',
    companyName: '',
    documentNumber: '',
    identifierCode: '',
    totalCents,
    workersCount: workerSet.size,
    taxBreakdown: {
      eventsCount: events.length,
      totalEarningsCents: events.reduce((s, e) => s + e.earningsCents, 0),
      totalDiscountsCents: events.reduce((s, e) => s + e.discountsCents, 0)
    },
    payslips: [],
    events,
    warnings: []
  };
}

/**
 * Faz o parsing completo de documentos contabeis/DP a partir de texto, paginas ou matriz tabular.
 */
export function parseAccountingDocument({ text = '', pages = [], rows = [], matrix = [], fileName = '' } = {}) {
  const normPages = Array.isArray(pages)
    ? pages
        .map((p) => normalizeSpacedOcrText(typeof p === 'string' ? p : p?.text || ''))
        .filter((s) => s.trim().length > 0)
    : [];
  const normFullText = normalizeSpacedOcrText(text || normPages.join('\n\n'));

  if (/GFD\s*-\s*Guia\s+do\s+FGTS\s+Digital|fgtsdigital\.sistema\.gov\.br|Composi[çc][ãa]o\s+do\s+Documento[\s\S]*FGTS\s+Mensal/i.test(normFullText)) {
    return parseGfdFgtsDocument(normFullText);
  }

  if (/Documento\s+de\s+Arrecada[çc][ãa]o\s+de\s+Receitas\s+Federais|Composi[çc][ãa]o\s+do\s+Documento\s+de\s+Arrecada[çc][ãa]o/i.test(normFullText)) {
    return parseDarfDocument(normFullText);
  }

  if (/Demonstrativo\s+de\s+Pagamento\s+de\s+Sal[aá]rio|Recibo\s+de\s+Pagamento|Folha\s+de\s+Pagamento/i.test(normFullText)) {
    return parseHoleritesDocument(normPages, normFullText);
  }

  const tabular = parseTabularDpEvents({ matrix, rows, text: normFullText, fileName });
  if (tabular) return tabular;

  return {
    ok: false,
    errorMessage: `Tipo de documento contabil/DP nao reconhecido${fileName ? ` (${fileName})` : ''}.`,
    docType: 'unknown',
    competence: normalizeCompetenceString(normFullText),
    dueDate: '',
    cnpj: '',
    companyName: '',
    documentNumber: '',
    identifierCode: '',
    totalCents: 0,
    workersCount: 0,
    taxBreakdown: {},
    payslips: [],
    events: [],
    warnings: []
  };
}
