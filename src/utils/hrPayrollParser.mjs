/**
 * Parser Puro Client-Side para Folha de Pagamento & Documentos Contábeis (`/rh/folha`):
 * - Suporta `.csv`, `.xlsx`/`.xls` (via `xlsx`), `.txt` e `.pdf` (extrator leve `DecompressionStream('deflate')`
 *   compatível com Browser & Node, sem `pdf-parse` e sem depender de `/server`).
 * - Detecta planilhas multi-colunas de Resumo Geral da Folha DP (`CPF`, `Código/Matrícula`,
 *   `Colaborador/Nome`, `Cargo`, `Salário Base`, `HE 50%`, `HE 100%`, `Adic. Noturno`, `DSR`,
 *   `INSS`, `IRRF`, `VT`, `VR/VA`, `Vales/Adiantamento`, `Faltas`, `Proventos/Bruto`,
 *   `Descontos`, `Líquido`, `FGTS`).
 * - Delega em modo read-only documentos de Holerites, GFD FGTS Digital e DARF (0561/1082)
 *   para `parseAccountingDocument` (`./cashAccountingPdfParser.mjs`), zero colisão com `cashErpService.ts`.
 * - Inclui `matchParsedEntriesToCollaborators(entries, collaborators)` com cascata determinística
 *   `CPF normalizado -> accountingCode -> nome normalizado sem acentos` e score de confiança (0..100).
 */

import * as XLSX from 'xlsx';
import {
  normalizeSpacedOcrText,
  parseAccountingDocument
} from './cashAccountingPdfParser.mjs';
import { parseCashDateTime, parseMoneyToCents } from './cashFileParsers.mjs';
import { normalizeEmployeeNameKey } from './cashCmoEngine.mjs';

const XLSXLib =
  XLSX?.read && XLSX?.utils
    ? XLSX
    : Reflect.get(XLSX, 'default') || XLSX;

const PT_MONTH_MAP = new Map([
  ['JANEIRO', '01'],
  ['JAN', '01'],
  ['FEVEREIRO', '02'],
  ['FEV', '02'],
  ['MARCO', '03'],
  ['MAR', '03'],
  ['ABRIL', '04'],
  ['ABR', '04'],
  ['MAIO', '05'],
  ['MAI', '05'],
  ['JUNHO', '06'],
  ['JUN', '06'],
  ['JULHO', '07'],
  ['JUL', '07'],
  ['AGOSTO', '08'],
  ['AGO', '08'],
  ['SETEMBRO', '09'],
  ['SET', '09'],
  ['OUTUBRO', '10'],
  ['OUT', '10'],
  ['NOVEMBRO', '11'],
  ['NOV', '11'],
  ['DEZEMBRO', '12'],
  ['DEZ', '12']
]);

// ============================================================================
// 1. Utilitários de Normalização
// ============================================================================

function stripAccentsUpper(raw) {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase();
}

function normalizeHeaderToken(raw) {
  return stripAccentsUpper(raw)
    .replace(/[_.\-/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCpfDigits(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 11) {
    if (/^(\d)\1{10}$/.test(digits)) return '';
    return digits;
  }
  // Planilhas Excel frequentemente removem zeros à esquerda de CPFs numéricos (ex.: 9 ou 10 dígitos)
  if (digits.length >= 9 && digits.length < 11 && String(raw ?? '').trim().match(/^\d+$/)) {
    const padded = digits.padStart(11, '0');
    if (!/^(\d)\1{10}$/.test(padded)) return padded;
  }
  return '';
}

function normalizeAccountingCode(raw) {
  const clean = String(raw ?? '').trim();
  if (!clean) return '';
  return clean.toUpperCase();
}

function normalizeNumericCodeStripZeros(raw) {
  const clean = normalizeAccountingCode(raw);
  if (!clean || !/^\d+$/.test(clean)) return clean;
  return String(Number.parseInt(clean, 10));
}

function parseLocaleDecimal(val) {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? Number(val.toFixed(2)) : 0;
  const s = String(val).trim();
  if (!s || s === '-') return 0;
  // Suporta formato HH:MM para horas (ex.: "12:30" -> 12.5)
  const hmMatch = s.match(/^(-?\d{1,4}):(\d{2})$/);
  if (hmMatch) {
    const h = Number(hmMatch[1]);
    const m = Number(hmMatch[2]);
    const sign = h < 0 ? -1 : 1;
    return Number((h + sign * (m / 60)).toFixed(2));
  }
  let clean = s.replace(/[^0-9.,-]/g, '');
  if (!clean || clean === '-') return 0;
  const lastComma = clean.lastIndexOf(',');
  const lastDot = clean.lastIndexOf('.');
  if (lastComma !== -1 && lastDot !== -1) {
    clean =
      lastComma > lastDot
        ? clean.replace(/\./g, '').replace(',', '.')
        : clean.replace(/,/g, '');
  } else if (lastComma !== -1) {
    clean = clean.replace(',', '.');
  }
  const n = Number.parseFloat(clean);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

export function detectCompetenceFromText(raw) {
  const s = stripAccentsUpper(raw);
  if (!s) return '';

  const isoMatch = s.match(/(?:^|[^0-9])(20\d{2})[-_/](1[0-3]|0[1-9])(?=$|[^0-9])/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}`;

  const slashMatch = s.match(/(?:^|[^0-9])(1[0-3]|0?[1-9])(?:[Oº°])?\s*[/\-_]\s*(20\d{2})(?=$|[^0-9])/);
  if (slashMatch) {
    return `${slashMatch[2]}-${String(Number(slashMatch[1])).padStart(2, '0')}`;
  }

  const tokenNormalized = s.replace(/[_./\\-]+/g, ' ');
  for (const [mName, mNum] of PT_MONTH_MAP.entries()) {
    const ptMatch = tokenNormalized.match(new RegExp(`\\b${mName}\\s+(20\\d{2})\\b`));
    if (ptMatch) return `${ptMatch[1]}-${mNum}`;
  }

  return '';
}

function decodeSmartTextBytes(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(u8);
  if (utf8.includes('\uFFFD')) {
    try {
      return new TextDecoder('windows-1252').decode(u8);
    } catch {
      return new TextDecoder('iso-8859-1').decode(u8);
    }
  }
  return utf8;
}

function parseDelimitedTextToMatrix(text) {
  const cleanText = String(text || '').replace(/^\uFEFF/, '');
  const nonEmptyLines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (nonEmptyLines.length < 2) return [];

  // Escolhe o delimitador mais consistente nas primeiras 5 linhas
  const candidates = [';', '\t', ',', '|'];
  let bestDelim = ';';
  let bestScore = 0;

  for (const delim of candidates) {
    const counts = nonEmptyLines
      .slice(0, 5)
      .map((line) => line.split(delim).length - 1);
    const maxCount = Math.max(...counts);
    if (maxCount >= 2) {
      const avg = counts.reduce((a, b) => a + b, 0) / counts.length;
      if (avg > bestScore) {
        bestScore = avg;
        bestDelim = delim;
      }
    }
  }

  if (bestScore < 2) return [];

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
    } else if (ch === bestDelim) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return rows;
}

// ============================================================================
// 2. Extrator Puro Client-Safe de Texto PDF (`DecompressionStream('deflate')`)
// ============================================================================

async function decompressBytesWithFormat(uint8, format) {
  if (typeof DecompressionStream === 'undefined') return null;
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  const writePromise = writer
    .write(uint8)
    .then(() => writer.close())
    .catch(() => {});

  const chunks = [];
  let totalLen = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        totalLen += value.byteLength;
      }
    }
  } catch {
    await writePromise;
    // Se já descomprimiu conteúdo útil antes de eventual byte residual de padding, aproveita
    if (totalLen === 0) return null;
  }
  await writePromise;

  if (totalLen === 0) return null;
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return merged;
}

async function inflatePdfStreamBytes(rawBytes) {
  // Remove eventual CR/LF final antes de `endstream`
  let trimmed = rawBytes;
  while (
    trimmed.byteLength > 2 &&
    (trimmed[trimmed.byteLength - 1] === 0x0a || trimmed[trimmed.byteLength - 1] === 0x0d)
  ) {
    trimmed = trimmed.subarray(0, trimmed.byteLength - 1);
  }

  for (const candidate of [trimmed, rawBytes]) {
    const zlibOut = await decompressBytesWithFormat(candidate, 'deflate');
    if (zlibOut && zlibOut.byteLength > 0) return zlibOut;
    const rawOut = await decompressBytesWithFormat(candidate, 'deflate-raw');
    if (rawOut && rawOut.byteLength > 0) return rawOut;
  }

  // Fallback Node.js `zlib` puro (ignorado pelo bundler browser via @vite-ignore)
  const proc = globalThis?.process;
  if (proc?.versions?.node) {
    try {
      const zlibSpec = `node:${'zlib'}`;
      const nodeZlib = await import(/* @vite-ignore */ zlibSpec);
      for (const candidate of [trimmed, rawBytes]) {
        try {
          const out = nodeZlib.inflateSync(candidate);
          if (out && out.byteLength > 0) return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
        } catch {
          try {
            const outRaw = nodeZlib.inflateRawSync(candidate);
            if (outRaw && outRaw.byteLength > 0) {
              return new Uint8Array(outRaw.buffer, outRaw.byteOffset, outRaw.byteLength);
            }
          } catch {
            // prossegue para proximo candidato
          }
        }
      }
    } catch {
      // ambiente sem node:zlib
    }
  }

  return null;
}

function parseToUnicodeCMap(streamLatin1, cmapTable) {
  if (!streamLatin1.includes('beginbfchar') && !streamLatin1.includes('beginbfrange')) {
    return;
  }

  const bfCharBlocks = streamLatin1.matchAll(/beginbfchar([\s\S]*?)endbfchar/g);
  for (const block of bfCharBlocks) {
    const pairs = block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g);
    for (const p of pairs) {
      const srcHex = p[1].toUpperCase();
      const dstHex = p[2];
      let str = '';
      for (let i = 0; i < dstHex.length; i += 4) {
        const code = Number.parseInt(dstHex.slice(i, i + 4), 16);
        if (Number.isFinite(code) && code > 0) str += String.fromCodePoint(code);
      }
      if (str) cmapTable.set(srcHex, str);
    }
  }

  const bfRangeBlocks = streamLatin1.matchAll(/beginbfrange([\s\S]*?)endbfrange/g);
  for (const block of bfRangeBlocks) {
    const ranges = block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g);
    for (const r of ranges) {
      const startCode = Number.parseInt(r[1], 16);
      const endCode = Number.parseInt(r[2], 16);
      const targetStart = Number.parseInt(r[3], 16);
      const keyLen = r[1].length;
      if (!Number.isFinite(startCode) || !Number.isFinite(endCode) || endCode - startCode > 512) {
        continue;
      }
      for (let c = startCode; c <= endCode; c += 1) {
        const hexKey = c.toString(16).toUpperCase().padStart(keyLen, '0');
        cmapTable.set(hexKey, String.fromCodePoint(targetStart + (c - startCode)));
      }
    }
  }
}

function decodePdfLiteralString(inner) {
  let out = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    i += 1;
    if (i >= inner.length) break;
    const esc = inner[i];
    if (esc === 'n') out += '\n';
    else if (esc === 'r') out += '\r';
    else if (esc === 't') out += '\t';
    else if (esc === 'b') out += '\b';
    else if (esc === 'f') out += '\f';
    else if (esc === '(' || esc === ')' || esc === '\\') out += esc;
    else if (esc === '\r') {
      if (inner[i + 1] === '\n') i += 1;
    } else if (esc === '\n') {
      // continuacao de linha PDF
    } else if (esc >= '0' && esc <= '7') {
      let oct = esc;
      if (inner[i + 1] >= '0' && inner[i + 1] <= '7') {
        oct += inner[i + 1];
        i += 1;
        if (inner[i + 1] >= '0' && inner[i + 1] <= '7') {
          oct += inner[i + 1];
          i += 1;
        }
      }
      out += String.fromCharCode(Number.parseInt(oct, 8));
    } else {
      out += esc;
    }
  }
  return out;
}

function decodePdfHexString(hexRaw, cmapTable) {
  const clean = hexRaw.replace(/\s+/g, '').toUpperCase();
  if (!clean) return '';

  if (cmapTable && cmapTable.size > 0) {
    // Tenta 4 hex (2 bytes) ou 2 hex (1 byte)
    const step = cmapTable.has(clean.slice(0, 4)) ? 4 : cmapTable.has(clean.slice(0, 2)) ? 2 : 0;
    if (step > 0) {
      let mapped = '';
      for (let i = 0; i < clean.length; i += step) {
        const chunk = clean.slice(i, i + step);
        if (cmapTable.has(chunk)) {
          mapped += cmapTable.get(chunk);
        } else {
          const code = Number.parseInt(chunk, 16);
          if (Number.isFinite(code) && code >= 32) mapped += String.fromCharCode(code);
        }
      }
      if (mapped) return mapped;
    }
  }

  // UTF-16BE com BOM FEFF
  if (clean.startsWith('FEFF') && clean.length % 4 === 0) {
    let u16 = '';
    for (let i = 4; i < clean.length; i += 4) {
      const code = Number.parseInt(clean.slice(i, i + 4), 16);
      if (Number.isFinite(code) && code > 0) u16 += String.fromCharCode(code);
    }
    return u16;
  }

  // Se cada par 00XX parecer UTF-16BE ASCII
  if (clean.length >= 4 && clean.length % 4 === 0 && /^(00[0-9A-F]{2})+$/i.test(clean)) {
    let u16 = '';
    for (let i = 0; i < clean.length; i += 4) {
      const code = Number.parseInt(clean.slice(i, i + 4), 16);
      if (Number.isFinite(code) && code > 0) u16 += String.fromCharCode(code);
    }
    return u16;
  }

  const padded = clean.length % 2 === 1 ? `${clean}0` : clean;
  let latin = '';
  for (let i = 0; i < padded.length; i += 2) {
    const code = Number.parseInt(padded.slice(i, i + 2), 16);
    if (Number.isFinite(code) && code > 0) latin += String.fromCharCode(code);
  }
  return latin;
}

function tokenizePdfTextBlock(btContent, cmapTable) {
  const tokens = [];
  let i = 0;
  const len = btContent.length;

  const readParenString = () => {
    i += 1; // pula '('
    let depth = 1;
    let raw = '';
    while (i < len && depth > 0) {
      const ch = btContent[i];
      if (ch === '\\') {
        raw += ch;
        i += 1;
        if (i < len) {
          raw += btContent[i];
          i += 1;
        }
        continue;
      }
      if (ch === '(') {
        depth += 1;
        raw += ch;
      } else if (ch === ')') {
        depth -= 1;
        if (depth > 0) raw += ch;
      } else {
        raw += ch;
      }
      i += 1;
    }
    return decodePdfLiteralString(raw);
  };

  const readHexString = () => {
    i += 1; // pula '<'
    let hex = '';
    while (i < len && btContent[i] !== '>') {
      hex += btContent[i];
      i += 1;
    }
    if (btContent[i] === '>') i += 1;
    return decodePdfHexString(hex, cmapTable);
  };

  while (i < len) {
    const ch = btContent[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '%') {
      while (i < len && btContent[i] !== '\n' && btContent[i] !== '\r') i += 1;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'str', value: readParenString() });
      continue;
    }
    if (ch === '<' && btContent[i + 1] !== '<') {
      tokens.push({ type: 'str', value: readHexString() });
      continue;
    }
    if (ch === '<' && btContent[i + 1] === '<') {
      i += 2;
      continue;
    }
    if (ch === '>' && btContent[i + 1] === '>') {
      i += 2;
      continue;
    }
    if (ch === '[') {
      i += 1;
      const items = [];
      while (i < len && btContent[i] !== ']') {
        const c2 = btContent[i];
        if (/\s/.test(c2)) {
          i += 1;
        } else if (c2 === '(') {
          items.push({ type: 'str', value: readParenString() });
        } else if (c2 === '<' && btContent[i + 1] !== '<') {
          items.push({ type: 'str', value: readHexString() });
        } else {
          let word = '';
          while (i < len && !/[\s()<>[\]/]/.test(btContent[i])) {
            word += btContent[i];
            i += 1;
          }
          const num = Number(word);
          if (Number.isFinite(num)) items.push({ type: 'num', value: num });
          else if (!word) i += 1;
        }
      }
      if (btContent[i] === ']') i += 1;
      tokens.push({ type: 'arr', items });
      continue;
    }
    if (ch === '/') {
      i += 1;
      let name = '';
      while (i < len && !/[\s()<>[\]/%]/.test(btContent[i])) {
        name += btContent[i];
        i += 1;
      }
      tokens.push({ type: 'name', value: name });
      continue;
    }

    let word = '';
    while (i < len && !/[\s()<>[\]/%]/.test(btContent[i])) {
      word += btContent[i];
      i += 1;
    }
    if (!word) {
      i += 1;
      continue;
    }
    const num = Number(word);
    if (Number.isFinite(num)) {
      tokens.push({ type: 'num', value: num });
    } else {
      tokens.push({ type: 'op', value: word });
    }
  }

  return tokens;
}

function extractTextFromPdfContentStream(contentStr, cmapTable) {
  const btBlocks = [...contentStr.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)];
  if (btBlocks.length === 0) return '';

  let out = '';
  let lastY = null;

  const pushNewline = () => {
    if (out.length > 0 && !out.endsWith('\n')) {
      out += '\n';
    }
  };

  const pushSpaceIfNeeded = () => {
    if (out.length > 0 && !/\s$/.test(out)) {
      out += ' ';
    }
  };

  for (const match of btBlocks) {
    const tokens = tokenizePdfTextBlock(match[1], cmapTable);
    const operandStack = [];

    for (const tok of tokens) {
      if (tok.type !== 'op') {
        operandStack.push(tok);
        continue;
      }

      const op = tok.value;
      if (op === 'Tm' && operandStack.length >= 6) {
        const yTok = operandStack[operandStack.length - 1];
        const xTok = operandStack[operandStack.length - 2];
        const nextY = yTok?.type === 'num' ? yTok.value : null;
        const nextX = xTok?.type === 'num' ? xTok.value : null;
        if (nextY !== null && lastY !== null && Math.abs(nextY - lastY) > 2) {
          pushNewline();
        } else if (nextX !== null && out.length > 0 && !out.endsWith('\n')) {
          pushSpaceIfNeeded();
        }
        if (nextY !== null) lastY = nextY;
      } else if ((op === 'Td' || op === 'TD') && operandStack.length >= 2) {
        const tyTok = operandStack[operandStack.length - 1];
        const txTok = operandStack[operandStack.length - 2];
        const ty = tyTok?.type === 'num' ? tyTok.value : 0;
        const tx = txTok?.type === 'num' ? txTok.value : 0;
        if (Math.abs(ty) > 1) {
          pushNewline();
          if (lastY !== null) lastY += ty;
        } else if (tx > 4) {
          pushSpaceIfNeeded();
        }
      } else if (op === 'T*') {
        pushNewline();
      } else if (op === 'Tj' && operandStack.length >= 1) {
        const strTok = operandStack[operandStack.length - 1];
        if (strTok?.type === 'str') out += strTok.value;
      } else if (op === "'" && operandStack.length >= 1) {
        pushNewline();
        const strTok = operandStack[operandStack.length - 1];
        if (strTok?.type === 'str') out += strTok.value;
      } else if (op === '"' && operandStack.length >= 1) {
        pushNewline();
        const strTok = operandStack[operandStack.length - 1];
        if (strTok?.type === 'str') out += strTok.value;
      } else if (op === 'TJ' && operandStack.length >= 1) {
        const arrTok = operandStack[operandStack.length - 1];
        if (arrTok?.type === 'arr') {
          for (const item of arrTok.items) {
            if (item.type === 'str') {
              out += item.value;
            } else if (item.type === 'num' && item.value <= -120) {
              pushSpaceIfNeeded();
            }
          }
        }
      }
      operandStack.length = 0;
    }

    pushNewline();
  }

  return normalizeSpacedOcrText(out).trim();
}

/**
 * Extrai texto de um buffer PDF digital no browser ou Node usando apenas `DecompressionStream('deflate')`
 * e interpretação determinística dos operadores `BT..ET` (`Tj`, `TJ`, `Td`, `TD`, `Tm`, `T*`) + `ToUnicode` CMap.
 */
export async function extractTextFromPdfBuffer(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || 0);
  const warnings = [];

  if (bytes.byteLength < 16) {
    return { text: '', pages: [], streamsDecoded: 0, usedFlate: false, warnings: ['Arquivo PDF vazio ou truncado.'] };
  }

  const rawLatin1 = new TextDecoder('iso-8859-1').decode(bytes);
  if (!rawLatin1.slice(0, 1024).includes('%PDF-')) {
    // Caso o arquivo tenha extensão .pdf mas seja texto puro
    const plain = decodeSmartTextBytes(bytes).trim();
    return {
      text: plain,
      pages: plain ? [plain] : [],
      streamsDecoded: 0,
      usedFlate: false,
      warnings: ['Cabeçalho %PDF- não encontrado; conteúdo lido como texto direto.']
    };
  }

  const decodedStreams = [];
  const cmapTable = new Map();
  let usedFlate = false;
  let searchPos = 0;

  while (searchPos < rawLatin1.length) {
    const streamKeywordIdx = rawLatin1.indexOf('stream', searchPos);
    if (streamKeywordIdx === -1) break;

    // Garante que não é "endstream"
    if (streamKeywordIdx >= 3 && rawLatin1.slice(streamKeywordIdx - 3, streamKeywordIdx) === 'end') {
      searchPos = streamKeywordIdx + 6;
      continue;
    }

    let dataStart = streamKeywordIdx + 6;
    if (rawLatin1[dataStart] === '\r' && rawLatin1[dataStart + 1] === '\n') {
      dataStart += 2;
    } else if (rawLatin1[dataStart] === '\n' || rawLatin1[dataStart] === '\r') {
      dataStart += 1;
    } else {
      searchPos = streamKeywordIdx + 6;
      continue;
    }

    const endStreamIdx = rawLatin1.indexOf('endstream', dataStart);
    if (endStreamIdx === -1) break;

    const dictWindowStart = Math.max(0, streamKeywordIdx - 512);
    const dictHeader = rawLatin1.slice(dictWindowStart, streamKeywordIdx);

    const isBinaryImage =
      /\/Subtype\s*\/Image\b/i.test(dictHeader) ||
      /\/DCTDecode\b|\/JPXDecode\b|\/CCITTFaxDecode\b|\/JBIG2Decode\b/i.test(dictHeader) ||
      /\/Type\s*\/XRef\b/i.test(dictHeader);

    if (!isBinaryImage) {
      const isFlate = /\/FlateDecode\b|\/Fl\b/i.test(dictHeader);
      const rawChunk = bytes.subarray(dataStart, endStreamIdx);

      let decodedText = '';
      if (isFlate) {
        usedFlate = true;
        const inflated = await inflatePdfStreamBytes(rawChunk);
        if (inflated && inflated.byteLength > 0) {
          decodedText = new TextDecoder('iso-8859-1').decode(inflated);
        }
      } else {
        decodedText = rawLatin1.slice(dataStart, endStreamIdx);
      }

      if (decodedText) {
        parseToUnicodeCMap(decodedText, cmapTable);
        decodedStreams.push(decodedText);
      }
    }

    searchPos = endStreamIdx + 9;
  }

  const pages = [];
  for (const streamStr of decodedStreams) {
    if (!/\bBT\b/.test(streamStr)) continue;
    const pageText = extractTextFromPdfContentStream(streamStr, cmapTable);
    if (pageText) pages.push(pageText);
  }

  const fullText = pages.join('\n\n').trim();
  if (!fullText) {
    warnings.push(
      'Nenhum fluxo de texto digital extraído do PDF (possível PDF escaneado por imagem). Cole o texto ou utilize planilha CSV/XLSX.'
    );
  }

  return {
    text: fullText,
    pages,
    streamsDecoded: decodedStreams.length,
    usedFlate,
    warnings
  };
}

// ============================================================================
// 3. Parser Flexível de Planilha Multi-Colunas DP ("Resumo Geral da Folha")
// ============================================================================

function classifyDpSpreadsheetColumns(headerRow) {
  const normHeaders = (headerRow || []).map((cell) => normalizeHeaderToken(cell));
  const usedCols = new Set();

  const claimCol = (predicate) => {
    for (let idx = 0; idx < normHeaders.length; idx += 1) {
      if (usedCols.has(idx)) continue;
      const h = normHeaders[idx];
      if (!h) continue;
      if (predicate(h)) {
        usedCols.add(idx);
        return idx;
      }
    }
    return -1;
  };

  const isHoursHeader = (h) =>
    /\b(QTD|QTDE|HORAS|HRS|HR)\b/.test(h) && !/\b(VALOR|VLR|R\$|REAIS|TOTAL)\b/.test(h);

  // 1. Identificação do colaborador (prioridade máxima)
  const cpf = claimCol((h) => /\bCPF\b/.test(h));
  const accountingCode = claimCol(
    (h) =>
      /\b(MATRICULA|ESOCIAL)\b/.test(h) ||
      h === 'COD' ||
      h === 'CODIGO' ||
      /\bCOD(IGO)?\s*(FUNC|COLAB|EMP)/.test(h) ||
      h === 'ID'
  );
  const collaboratorName = claimCol(
    (h) =>
      /\b(COLABORADOR|FUNCIONARIO|EMPREGADO|TRABALHADOR)\b/.test(h) ||
      h === 'NOME' ||
      /\bNOME\s*(COMPLETO|DO\s*FUNC|DO\s*COLAB)?\b/.test(h)
  );
  const cbo = claimCol((h) => /\bCBO\b/.test(h));
  const roleTitle = claimCol((h) => /\b(CARGO|FUNCAO|OCUPACAO)\b/.test(h));
  const competence = claimCol((h) => /\b(COMPETENCIA|MES\s*ANO|PERIODO|REFERENCIA)\b/.test(h));

  // 2. Bases de cálculo e encargos patronais (reivindica ANTES de INSS/IRRF/FGTS de desconto!)
  const inssBase = claimCol((h) => /\bBASE\b.*\bINSS\b|\bSAL\b.*\bCONTR\b.*\bINSS\b/.test(h));
  const inssPatronal = claimCol((h) => /\bINSS\b.*\b(PATRONAL|EMPRESA|CPP)\b|\bCPP\b/.test(h));
  const irrfBase = claimCol((h) => /\bBASE\b.*\b(IRRF|IR)\b/.test(h));
  const fgtsBase = claimCol((h) => /\bBASE\b.*\bFGTS\b/.test(h));

  // 3. Totais de Proventos, Descontos, Líquido e Salário Base (reivindica Bruto/Líquido antes de Salário genérico!)
  const grossEarnings = claimCol(
    (h) =>
      /\b(PROVENTOS|VENCIMENTOS)\b/.test(h) ||
      /\b(SALARIO|TOTAL|VALOR)\s*BRUTO\b/.test(h) ||
      h === 'BRUTO'
  );
  const net = claimCol(
    (h) =>
      /\bLIQUIDO\b/.test(h) ||
      /\bA\s*RECEBER\b/.test(h)
  );
  const totalDiscounts = claimCol(
    (h) =>
      h === 'DESCONTOS' ||
      /\bTOTAL\s*(DE\s*)?DESCONTOS\b/.test(h)
  );
  const baseSalary = claimCol(
    (h) =>
      /\bSAL(ARIO)?\s*(BASE|CONTRATUAL|NOMINAL|NORMAL|MENSAL)\b/.test(h) ||
      h === 'SALARIO' ||
      h === 'ORDENADO'
  );

  // 4. Horas Extras 50%, 100%, Adicional Noturno, DSR, Comissões e Benefícios
  const overtime50Hours = claimCol(
    (h) => /\b(HE|HORAS?\s*EXTRAS?|EXTRA)\b.*\b50\b/.test(h) && isHoursHeader(h)
  );
  const overtime50Value = claimCol(
    (h) => /\b(HE|HORAS?\s*EXTRAS?|EXTRA)\b.*\b50\b/.test(h)
  );

  const overtime100Hours = claimCol(
    (h) => /\b(HE|HORAS?\s*EXTRAS?|EXTRA)\b.*\b(100|DOM|FERIADO)\b/.test(h) && isHoursHeader(h)
  );
  const overtime100Value = claimCol(
    (h) => /\b(HE|HORAS?\s*EXTRAS?|EXTRA)\b.*\b(100|DOM|FERIADO)\b/.test(h)
  );

  const genericOvertimeHours = claimCol(
    (h) => /\b(HE|HORAS?\s*EXTRAS?)\b/.test(h) && !/\bDSR\b/.test(h) && isHoursHeader(h)
  );
  const genericOvertimeValue = claimCol(
    (h) => /\b(HE|HORAS?\s*EXTRAS?)\b/.test(h) && !/\bDSR\b/.test(h)
  );

  const nightHours = claimCol(
    (h) => /\bNOTURN[OA]S?\b/.test(h) && isHoursHeader(h)
  );
  const nightShiftValue = claimCol(
    (h) => /\b(ADIC(IONAL)?|AD)?\s*NOTURN[OA]\b/.test(h)
  );

  const dsr = claimCol((h) => /\b(DSR|RSR)\b/.test(h));
  const commissions = claimCol((h) => /\b(COMISSAO|COMISSOES|GORJETA|GORJETAS|GRATIFICACAO|PREMIO|BONUS)\b/.test(h));
  const vrVaBenefits = claimCol(
    (h) =>
      /\b(VR|VA|VALE\s*REFEICAO|VALE\s*ALIMENTACAO|CESTA\s*BASICA|AUXILIO\s*ALIMENTACAO|BENEFICIOS)\b/.test(h) &&
      !/\bDESC(ONTO)?\b/.test(h)
  );
  const workedHours = claimCol(
    (h) => /\bHORAS\s*(TRABALHADAS|TRAB|NORMAIS)\b|\bHRS\s*TRAB\b/.test(h)
  );

  // 5. Descontos individuais & FGTS
  const inssDiscount = claimCol((h) => /\bINSS\b/.test(h));
  const irrfDiscount = claimCol((h) => /\b(IRRF|IMPOSTO\s*DE\s*RENDA)\b|^IR$/.test(h));
  const vtDiscount = claimCol((h) => /\b(VT|VALE\s*TRANSPORTE)\b/.test(h));
  const advancesValesDiscount = claimCol((h) => /\b(VALES?|ADIANTAMENTO|ADIANT)\b/.test(h));
  const absencesDiscount = claimCol((h) => /\b(FALTAS?|ATRASOS?)\b/.test(h));
  const fgts = claimCol((h) => /\bFGTS\b/.test(h));

  // Conta quantas colunas financeiras estruturadas de folha foram reconhecidas
  const payrollIndicatorsCount = [
    baseSalary,
    grossEarnings,
    net,
    totalDiscounts,
    inssDiscount,
    irrfDiscount,
    fgts,
    overtime50Value,
    overtime100Value,
    nightShiftValue,
    dsr,
    vtDiscount,
    advancesValesDiscount
  ].filter((idx) => idx !== -1).length;

  return {
    isDpPayrollSummary: collaboratorName !== -1 && payrollIndicatorsCount >= 2,
    payrollIndicatorsCount,
    cols: {
      cpf,
      accountingCode,
      collaboratorName,
      cbo,
      roleTitle,
      competence,
      baseSalary,
      workedHours,
      overtime50Hours,
      overtime50Value,
      overtime100Hours,
      overtime100Value,
      genericOvertimeHours,
      genericOvertimeValue,
      nightHours,
      nightShiftValue,
      dsr,
      commissions,
      vrVaBenefits,
      grossEarnings,
      inssDiscount,
      inssPatronal,
      irrfDiscount,
      vtDiscount,
      advancesValesDiscount,
      absencesDiscount,
      totalDiscounts,
      net,
      fgts,
      inssBase,
      irrfBase,
      fgtsBase
    }
  };
}

/**
 * Interpreta uma matriz 2D (oriunda de `.csv` ou `.xlsx`/`.xls`) de Resumo Geral da Folha DP.
 * Retorna `null` caso a matriz não seja uma planilha multi-colunas de folha salarial.
 */
export function parseDpPayrollSpreadsheetMatrix(matrix, options = {}) {
  if (!Array.isArray(matrix) || matrix.length < 2) return null;

  let headerRowIdx = -1;
  let schema = null;
  let metadataBannerText = '';

  for (let i = 0; i < Math.min(15, matrix.length); i += 1) {
    const row = matrix[i];
    if (!Array.isArray(row)) continue;
    const candidate = classifyDpSpreadsheetColumns(row);
    if (candidate.isDpPayrollSummary) {
      headerRowIdx = i;
      schema = candidate.cols;
      break;
    }
    metadataBannerText += ` ${(row || []).join(' ')}`;
  }

  if (headerRowIdx === -1 || !schema) return null;

  const fallbackCompetence =
    String(options?.competence || '').trim() ||
    detectCompetenceFromText(metadataBannerText) ||
    detectCompetenceFromText(options?.fileName || '');

  const sourceFileName = options?.fileName ? String(options.fileName) : null;
  const entries = [];
  const warnings = [];
  let totalInssPatronalCents = 0;
  let detectedCompetence = fallbackCompetence;

  for (let r = headerRowIdx + 1; r < matrix.length; r += 1) {
    const row = matrix[r];
    if (!Array.isArray(row) || row.every((c) => c === null || c === undefined || String(c).trim() === '')) {
      continue;
    }

    const rawName = schema.collaboratorName !== -1 ? String(row[schema.collaboratorName] ?? '').trim() : '';
    const upperName = stripAccentsUpper(rawName);
    if (
      !rawName ||
      /^(TOTAL|TOTAIS|SUBTOTAL|RESUMO|CONSOLIDADO|FONTE|ASSINATURA)\b/.test(upperName)
    ) {
      continue;
    }

    const rowCompRaw = schema.competence !== -1 ? row[schema.competence] : '';
    const dtComp = rowCompRaw ? parseCashDateTime(rowCompRaw) : { dateStr: '' };
    const rowComp =
      (dtComp.dateStr ? dtComp.dateStr.slice(0, 7) : '') ||
      detectCompetenceFromText(String(rowCompRaw || '')) ||
      detectedCompetence;
    if (!detectedCompetence && rowComp) detectedCompetence = rowComp;

    const collaboratorCpf =
      schema.cpf !== -1 ? normalizeCpfDigits(row[schema.cpf]) || null : null;
    const accountingCode =
      schema.accountingCode !== -1 && String(row[schema.accountingCode] ?? '').trim() !== ''
        ? String(row[schema.accountingCode]).trim()
        : null;
    const roleTitle =
      schema.roleTitle !== -1 && String(row[schema.roleTitle] ?? '').trim() !== ''
        ? String(row[schema.roleTitle]).trim()
        : null;
    const cbo =
      schema.cbo !== -1 && String(row[schema.cbo] ?? '').trim() !== ''
        ? String(row[schema.cbo]).trim()
        : null;

    const moneyAt = (idx) => (idx !== -1 ? Math.abs(parseMoneyToCents(row[idx])) : 0);
    const decAt = (idx) => (idx !== -1 ? Math.max(0, parseLocaleDecimal(row[idx])) : 0);

    const baseSalaryCents = moneyAt(schema.baseSalary);
    const workedHours = decAt(schema.workedHours);
    const overtime50Hours = decAt(schema.overtime50Hours) || decAt(schema.genericOvertimeHours);
    const overtime100Hours = decAt(schema.overtime100Hours);
    const he50Cents = moneyAt(schema.overtime50Value);
    const he100Cents = moneyAt(schema.overtime100Value);
    const genericHeCents = moneyAt(schema.genericOvertimeValue);
    const overtimeCents = he50Cents + he100Cents + genericHeCents;

    const nightHours = decAt(schema.nightHours);
    const nightShiftCents = moneyAt(schema.nightShiftValue);
    const dsrCents = moneyAt(schema.dsr);
    const commissionsCents = moneyAt(schema.commissions);
    const benefitsEarningsCents = moneyAt(schema.vrVaBenefits);

    const inssDiscountCents = moneyAt(schema.inssDiscount);
    const rowInssPatronalCents = moneyAt(schema.inssPatronal);
    totalInssPatronalCents += rowInssPatronalCents;

    const irrfDiscountCents = moneyAt(schema.irrfDiscount);
    const vtDiscountCents = moneyAt(schema.vtDiscount);
    const advancesValesDiscountCents = moneyAt(schema.advancesValesDiscount);
    const absencesDiscountCents = moneyAt(schema.absencesDiscount);

    const sumComponentEarnings =
      baseSalaryCents +
      overtimeCents +
      nightShiftCents +
      dsrCents +
      commissionsCents +
      benefitsEarningsCents;

    const explicitGross = moneyAt(schema.grossEarnings);
    const grossEarningsCents = explicitGross > 0 ? explicitGross : sumComponentEarnings;

    const sumComponentDiscounts =
      inssDiscountCents +
      irrfDiscountCents +
      vtDiscountCents +
      advancesValesDiscountCents +
      absencesDiscountCents;

    const explicitDiscounts = moneyAt(schema.totalDiscounts);
    const totalDiscountsCents = explicitDiscounts > 0 ? explicitDiscounts : sumComponentDiscounts;

    const explicitNet = schema.net !== -1 ? parseMoneyToCents(row[schema.net]) : 0;
    const netCents =
      schema.net !== -1 && String(row[schema.net] ?? '').trim() !== ''
        ? Math.max(0, explicitNet)
        : Math.max(0, grossEarningsCents - totalDiscountsCents);

    const inssBaseCents = moneyAt(schema.inssBase) || grossEarningsCents;
    const irrfBaseCents = moneyAt(schema.irrfBase);
    const fgtsBaseCents = moneyAt(schema.fgtsBase) || grossEarningsCents;
    const explicitFgts = moneyAt(schema.fgts);
    const fgtsCents =
      explicitFgts > 0
        ? explicitFgts
        : schema.fgtsBase !== -1 && fgtsBaseCents > 0
          ? Math.round(fgtsBaseCents * 0.08)
          : 0;

    // Ignora linhas totalmente zeradas/vazias sem CPF/código
    if (
      grossEarningsCents === 0 &&
      netCents === 0 &&
      baseSalaryCents === 0 &&
      totalDiscountsCents === 0 &&
      !collaboratorCpf &&
      !accountingCode
    ) {
      continue;
    }

    const rubrics = [];
    const pushRubric = (code, description, reference, amountCents, kind) => {
      if (amountCents > 0) {
        rubrics.push({ code, description, reference, amountCents, kind });
      }
    };

    pushRubric('001', 'Salário Base', workedHours || 210, baseSalaryCents, 'earning');
    pushRubric('050', 'Horas Extras 50%', overtime50Hours, he50Cents || genericHeCents, 'earning');
    pushRubric('100', 'Horas Extras 100%', overtime100Hours, he100Cents, 'earning');
    pushRubric('020', 'Adicional Noturno', nightHours, nightShiftCents, 'earning');
    pushRubric('035', 'DSR Reflexo', 0, dsrCents, 'earning');
    pushRubric('040', 'Comissões / Gratificações', 0, commissionsCents, 'earning');
    pushRubric('080', 'VR / VA / Benefícios', 0, benefitsEarningsCents, 'earning');
    pushRubric('301', 'INSS Retido', 0, inssDiscountCents, 'discount');
    pushRubric('302', 'IRRF Retido', 0, irrfDiscountCents, 'discount');
    pushRubric('310', 'Vale Transporte (VT)', 0, vtDiscountCents, 'discount');
    pushRubric('320', 'Vales / Adiantamento Salarial', 0, advancesValesDiscountCents, 'discount');
    pushRubric('330', 'Faltas / Atrasos', 0, absencesDiscountCents, 'discount');
    pushRubric('900', 'FGTS do Mês', 0.08, fgtsCents, 'informative');

    entries.push({
      profileId: null,
      competence: rowComp || '',
      accountingCode,
      collaboratorName: rawName,
      collaboratorCpf,
      roleTitle,
      cbo,
      baseSalaryCents,
      workedHours,
      overtime50Hours,
      overtime100Hours,
      overtimeCents,
      nightHours,
      nightShiftCents,
      dsrCents,
      commissionsCents,
      benefitsEarningsCents,
      grossEarningsCents,
      inssDiscountCents,
      irrfDiscountCents,
      vtDiscountCents,
      advancesValesDiscountCents,
      absencesDiscountCents,
      totalDiscountsCents,
      netCents,
      fgtsCents,
      inssBaseCents,
      irrfBaseCents,
      fgtsBaseCents,
      paymentStatus: 'pending',
      paidAt: null,
      rubrics,
      sourceFileName,
      matchConfidence: 0,
      matchedBy: 'unmatched',
      metadata: {
        rowNumber: r + 1,
        ...(rowInssPatronalCents > 0 ? { inssPatronalCents: rowInssPatronalCents } : {})
      }
    });
  }

  if (entries.length === 0) return null;

  if (detectedCompetence) {
    for (const e of entries) {
      if (!e.competence) e.competence = detectedCompetence;
    }
  }

  const upperMeta = stripAccentsUpper(`${metadataBannerText} ${sourceFileName || ''}`);
  let payrollType = options?.payrollType || 'mensal';
  if (!options?.payrollType) {
    if (/\b13\b|\bDECIMO\s+TERCEIRO\b/.test(upperMeta)) {
      payrollType = /\b1[Aª]\s*PARC|\bPRIMEIRA\b|\bADIANT/.test(upperMeta) ? '13_primeira' : '13_segunda';
    } else if (/\bADIANTAMENTO\b/.test(upperMeta) && entries.every((e) => e.inssDiscountCents === 0)) {
      payrollType = 'adiantamento';
    } else if (/\bRESCIS/.test(upperMeta)) {
      payrollType = 'rescisao';
    }
  }

  return {
    entries,
    competence: detectedCompetence,
    payrollType,
    totalInssPatronalCents,
    warnings
  };
}

// ============================================================================
// 4. Conversão de Documentos `cashAccountingPdfParser` -> `HrPayrollEntry`
// ============================================================================

function convertParsedPayslipToPayrollEntry(payslip, sourceFileName, fallbackCompetence) {
  let overtime50Hours = 0;
  let overtime100Hours = 0;
  let overtimeCents = Number(payslip.overtimeCents || 0);
  let nightHours = 0;
  let nightShiftCents = 0;
  let dsrCents = 0;
  let commissionsCents = 0;
  let benefitsEarningsCents = 0;
  let vtDiscountCents = 0;
  let advancesValesDiscountCents = Number(payslip.advanceDiscountedCents || 0);
  let absencesDiscountCents = 0;
  let explicitSalaryRubricCents = 0;

  const rubrics = [];
  for (const r of Array.isArray(payslip.rubrics) ? payslip.rubrics : []) {
    const upper = stripAccentsUpper(r.description);
    const amt = Math.round(Number(r.amountCents || 0));
    const ref = Number(r.reference || 0);
    const kind = r.kind === 'discount' ? 'discount' : 'earning';

    rubrics.push({
      code: String(r.code || ''),
      description: String(r.description || ''),
      reference: ref,
      amountCents: amt,
      kind
    });

    if (kind === 'earning') {
      if (/\bSALARIO\s*(BASE|NORMAL|MENSAL)\b/.test(upper)) {
        explicitSalaryRubricCents += amt;
      } else if (/\b(HORA\s*EXTRA|HORAS\s*EXTRAS|\bHE\b)\b/.test(upper)) {
        if (/\b100\b/.test(upper)) overtime100Hours += ref;
        else overtime50Hours += ref;
      } else if (/\bNOTURN/.test(upper)) {
        nightShiftCents += amt;
        nightHours += ref;
      } else if (/\bDSR\b|\bRSR\b/.test(upper)) {
        dsrCents += amt;
      } else if (/\b(COMISS|GORJETA|GRATIFIC|PREMIO)\b/.test(upper)) {
        commissionsCents += amt;
      } else if (/\b(VALE\s*REFEICAO|VALE\s*ALIMENTACAO|CESTA|BENEFICIO)\b/.test(upper)) {
        benefitsEarningsCents += amt;
      }
    } else {
      if (/\b(VALE\s*TRANSPORTE|\bVT\b)\b/.test(upper)) {
        vtDiscountCents += amt;
      } else if (/\bVALE\b/.test(upper) && !/\bTRANSPORTE\b/.test(upper)) {
        // Evita somar duas vezes caso já contabilizado em advanceDiscountedCents por "ADIANTAMENTO"
        if (!upper.includes('ADIANTAMENTO')) advancesValesDiscountCents += amt;
      } else if (/\b(FALTA|ATRASO)\b/.test(upper)) {
        absencesDiscountCents += amt;
      }
    }
  }

  return {
    profileId: null,
    competence: payslip.competence || fallbackCompetence || '',
    accountingCode: payslip.employeeCode ? String(payslip.employeeCode) : null,
    collaboratorName: String(payslip.fullName || '').trim(),
    collaboratorCpf: null,
    roleTitle: payslip.roleTitle ? String(payslip.roleTitle) : null,
    cbo: payslip.cbo ? String(payslip.cbo) : null,
    baseSalaryCents: Number(payslip.baseSalaryCents || 0) || explicitSalaryRubricCents,
    workedHours: 0,
    overtime50Hours: Number(overtime50Hours.toFixed(2)),
    overtime100Hours: Number(overtime100Hours.toFixed(2)),
    overtimeCents,
    nightHours: Number(nightHours.toFixed(2)),
    nightShiftCents,
    dsrCents,
    commissionsCents,
    benefitsEarningsCents,
    grossEarningsCents: Number(payslip.earningsCents || 0),
    inssDiscountCents: Number(payslip.inssWithheldCents || 0),
    irrfDiscountCents: Number(payslip.irrfWithheldCents || 0),
    vtDiscountCents,
    advancesValesDiscountCents,
    absencesDiscountCents,
    totalDiscountsCents: Number(payslip.discountsCents || 0),
    netCents: Number(payslip.netCents || 0),
    fgtsCents: Number(payslip.fgtsCents || 0),
    inssBaseCents: Number(payslip.inssBaseCents || 0),
    irrfBaseCents: Number(payslip.irrfBaseCents || 0),
    fgtsBaseCents: Number(payslip.fgtsBaseCents || 0),
    paymentStatus: 'pending',
    paidAt: null,
    rubrics,
    sourceFileName: sourceFileName || null,
    matchConfidence: 0,
    matchedBy: 'unmatched',
    metadata: {
      payrollSubtype: payslip.payrollSubtype,
      ...(payslip.admissionDate ? { admissionDate: payslip.admissionDate } : {}),
      ...(payslip.cnpj ? { cnpj: payslip.cnpj } : {})
    }
  };
}

function aggregateDpEventsToPayrollEntries(events, sourceFileName, fallbackCompetence) {
  const byWorker = new Map();

  for (const ev of Array.isArray(events) ? events : []) {
    const rawName = String(ev?.employeeName || '').trim();
    if (!rawName) continue;
    const key = `${ev.employeeCode || ''}|${normalizeEmployeeNameKey(rawName)}`;
    if (!byWorker.has(key)) {
      byWorker.set(key, {
        profileId: null,
        competence: ev.competence || fallbackCompetence || '',
        accountingCode: ev.employeeCode ? String(ev.employeeCode) : null,
        collaboratorName: rawName,
        collaboratorCpf: null,
        roleTitle: null,
        cbo: null,
        baseSalaryCents: 0,
        workedHours: 0,
        overtime50Hours: 0,
        overtime100Hours: 0,
        overtimeCents: 0,
        nightHours: 0,
        nightShiftCents: 0,
        dsrCents: 0,
        commissionsCents: 0,
        benefitsEarningsCents: 0,
        grossEarningsCents: 0,
        inssDiscountCents: 0,
        irrfDiscountCents: 0,
        vtDiscountCents: 0,
        advancesValesDiscountCents: 0,
        absencesDiscountCents: 0,
        totalDiscountsCents: 0,
        netCents: 0,
        fgtsCents: 0,
        inssBaseCents: 0,
        irrfBaseCents: 0,
        fgtsBaseCents: 0,
        paymentStatus: 'pending',
        paidAt: null,
        rubrics: [],
        sourceFileName: sourceFileName || null,
        matchConfidence: 0,
        matchedBy: 'unmatched',
        metadata: { sourceEventType: ev.eventType || 'dp_event' }
      });
    }

    const entry = byWorker.get(key);
    const earn = Math.round(Number(ev.earningsCents || 0));
    const disc = Math.round(Number(ev.discountsCents || 0));
    const hrs = Number(ev.referenceHours || 0);
    const upperDesc = stripAccentsUpper(ev.description || '');

    entry.grossEarningsCents += earn;
    entry.totalDiscountsCents += disc;
    entry.netCents = Math.max(0, entry.grossEarningsCents - entry.totalDiscountsCents);

    if (ev.eventType === 'ponto_horas' && earn > 0) {
      entry.overtimeCents += earn;
      entry.overtime50Hours = Number((entry.overtime50Hours + hrs).toFixed(2));
    }
    if (ev.eventType === 'vales_dp' || upperDesc.includes('VALE')) {
      entry.advancesValesDiscountCents += disc || earn;
    }
    if (upperDesc.includes('FALTA')) {
      entry.absencesDiscountCents += disc;
    }

    entry.rubrics.push({
      code: String(ev.code || ev.eventType || 'DP'),
      description: String(ev.description || 'Evento DP'),
      reference: hrs,
      amountCents: earn || disc,
      kind: disc > 0 ? 'discount' : 'earning'
    });
  }

  return Array.from(byWorker.values());
}

// ============================================================================
// 5. Conciliação Determinística de Colaboradores (`matchParsedEntriesToCollaborators`)
// ============================================================================

function readCollabField(obj, camel, snake) {
  if (!obj || typeof obj !== 'object') return null;
  if (obj[camel] !== undefined && obj[camel] !== null) return obj[camel];
  if (snake && obj[snake] !== undefined && obj[snake] !== null) return obj[snake];
  return null;
}

/**
 * Vincula linhas da folha (`HrPayrollEntry[]`) ao cadastro de colaboradores (`users_profiles` / `HrCollaborator360`)
 * seguindo a cascata estrita:
 * 1. CPF normalizado (11 dígitos) -> confiança `100` (`matchedBy: 'cpf'`)
 * 2. Código Contábil / Matrícula eSocial (`accountingCode`) -> confiança `99` / `98` (`matchedBy: 'accounting_code'`)
 * 3. Nome completo normalizado sem acentos (`normalizeEmployeeNameKey`) -> confiança `95` (`matchedBy: 'exact_name'`)
 * 4. Prefixo / Primeiro+Último sobrenome / Primeiro nome único -> confiança `85`..`75` (`matchedBy: 'partial_name'`)
 */
export function matchParsedEntriesToCollaborators(entries = [], collaborators = []) {
  const safeEntries = Array.isArray(entries) ? entries : [];
  const indexedCollabs = (Array.isArray(collaborators) ? collaborators : [])
    .filter((c) => c && typeof c === 'object' && readCollabField(c, 'id', 'id'))
    .map((c) => {
      const id = String(readCollabField(c, 'id', 'id'));
      const name = String(readCollabField(c, 'name', 'full_name') || '').trim();
      const normName = normalizeEmployeeNameKey(name);
      const tokens = normName.split(' ').filter(Boolean);
      const cpf = normalizeCpfDigits(readCollabField(c, 'cpf', 'cpf'));
      const accCode = normalizeAccountingCode(
        readCollabField(c, 'accountingCode', 'accounting_code') ||
          readCollabField(c, 'esocialMatricula', 'esocial_matricula')
      );
      const accCodeNum = normalizeNumericCodeStripZeros(accCode);
      const roleTitle = readCollabField(c, 'cargoName', 'cargo_name') || readCollabField(c, 'roleTitle', 'role_title');

      return {
        id,
        name,
        normName,
        tokens,
        firstToken: tokens[0] || '',
        lastToken: tokens.length > 1 ? tokens[tokens.length - 1] : '',
        cpf,
        accCode,
        accCodeNum,
        roleTitle: roleTitle ? String(roleTitle) : null
      };
    });

  return safeEntries.map((entry) => {
    const entryCpf = normalizeCpfDigits(entry?.collaboratorCpf);
    const entryCode = normalizeAccountingCode(entry?.accountingCode);
    const entryCodeNum = normalizeNumericCodeStripZeros(entryCode);
    const entryNormName = normalizeEmployeeNameKey(entry?.collaboratorName || '');
    const entryTokens = entryNormName.split(' ').filter(Boolean);

    let matched = null;
    let matchedBy = 'unmatched';
    let matchConfidence = 0;

    // 1. Match exato por CPF (11 dígitos)
    if (entryCpf) {
      const byCpf = indexedCollabs.find((c) => c.cpf && c.cpf === entryCpf);
      if (byCpf) {
        matched = byCpf;
        matchedBy = 'cpf';
        matchConfidence = 100;
      }
    }

    // 2. Match por Código Contábil / Matrícula
    if (!matched && entryCode) {
      const exactCode = indexedCollabs.find((c) => c.accCode && c.accCode === entryCode);
      if (exactCode) {
        matched = exactCode;
        matchedBy = 'accounting_code';
        matchConfidence = 99;
      } else if (entryCodeNum) {
        const numMatches = indexedCollabs.filter((c) => c.accCodeNum && c.accCodeNum === entryCodeNum);
        if (numMatches.length === 1) {
          matched = numMatches[0];
          matchedBy = 'accounting_code';
          matchConfidence = 98;
        }
      }
    }

    // 3. Match exato por Nome Normalizado (sem acentos / caixa)
    if (!matched && entryNormName) {
      const exactNameMatches = indexedCollabs.filter((c) => c.normName && c.normName === entryNormName);
      if (exactNameMatches.length === 1) {
        matched = exactNameMatches[0];
        matchedBy = 'exact_name';
        matchConfidence = 95;
      } else if (exactNameMatches.length > 1) {
        matched = exactNameMatches[0];
        matchedBy = 'exact_name';
        matchConfidence = 90;
      }
    }

    // 4. Match parcial (nomes truncados em holerite PDF ou primeiro nome único no ChatBoot)
    if (!matched && entryTokens.length >= 1) {
      if (entryTokens.length >= 2) {
        const prefixMatches = indexedCollabs.filter(
          (c) =>
            c.tokens.length >= 2 &&
            (c.normName.startsWith(entryNormName) || entryNormName.startsWith(c.normName))
        );
        if (prefixMatches.length === 1) {
          matched = prefixMatches[0];
          matchedBy = 'partial_name';
          matchConfidence = 85;
        }
      }

      if (!matched && entryTokens.length >= 2) {
        const eFirst = entryTokens[0];
        const eLast = entryTokens[entryTokens.length - 1];
        const firstLastMatches = indexedCollabs.filter(
          (c) => c.tokens.length >= 2 && c.firstToken === eFirst && c.lastToken === eLast
        );
        if (firstLastMatches.length === 1) {
          matched = firstLastMatches[0];
          matchedBy = 'partial_name';
          matchConfidence = 82;
        }
      }

      if (!matched && entryTokens[0].length >= 3) {
        const firstTok = entryTokens[0];
        const firstTokenMatches = indexedCollabs.filter((c) => c.firstToken === firstTok);
        if (firstTokenMatches.length === 1) {
          const cand = firstTokenMatches[0];
          // Só aceita se um dos dois tiver apenas 1 nome (ex.: "Gabriel" no perfil vs "GABRIEL SILVA" na folha)
          if (cand.tokens.length === 1 || entryTokens.length === 1) {
            matched = cand;
            matchedBy = 'partial_name';
            matchConfidence = 75;
          }
        }
      }
    }

    if (!matched) {
      return {
        ...entry,
        profileId: null,
        collaboratorCpf: entryCpf || entry?.collaboratorCpf || null,
        matchConfidence: 0,
        matchedBy: 'unmatched'
      };
    }

    return {
      ...entry,
      profileId: matched.id,
      collaboratorCpf: entryCpf || matched.cpf || null,
      accountingCode: entry?.accountingCode || matched.accCode || null,
      roleTitle: entry?.roleTitle || matched.roleTitle || null,
      matchConfidence,
      matchedBy
    };
  });
}

// ============================================================================
// 6. Orquestrador de Arquivo Único e Lote Multi-Arquivos (`parsePayrollFileInput` / `parsePayrollBatch`)
// ============================================================================

function computeBatchTotals(entries, guides, extraPatronalCents = 0) {
  let matchedCount = 0;
  let unmatchedCount = 0;
  let totalGrossCents = 0;
  let totalOvertimeCents = 0;
  let totalNightShiftCents = 0;
  let totalDiscountsCents = 0;
  let totalNetCents = 0;
  let totalFgtsCents = 0;
  let totalInssEmployeeCents = 0;
  let totalIrrfCents = 0;

  for (const e of entries) {
    if (e.profileId) matchedCount += 1;
    else unmatchedCount += 1;

    totalGrossCents += Number(e.grossEarningsCents || 0);
    totalOvertimeCents += Number(e.overtimeCents || 0);
    totalNightShiftCents += Number(e.nightShiftCents || 0);
    totalDiscountsCents += Number(e.totalDiscountsCents || 0);
    totalNetCents += Number(e.netCents || 0);
    totalFgtsCents += Number(e.fgtsCents || 0);
    totalInssEmployeeCents += Number(e.inssDiscountCents || 0);
    totalIrrfCents += Number(e.irrfDiscountCents || 0);
  }

  let gfdFgtsCents = 0;
  let gfdDueDate = null;
  let darfTotalCents = 0;
  let darfDueDate = null;
  let guideInssPatronalCents = 0;

  for (const g of guides) {
    if (g.docType === 'gfd_fgts') {
      gfdFgtsCents += Number(g.totalCents || 0);
      if (g.dueDate && !gfdDueDate) gfdDueDate = g.dueDate;
    } else if (g.docType === 'darf') {
      darfTotalCents += Number(g.totalCents || 0);
      guideInssPatronalCents += Number(g.inssPatronalCents || 0);
      if (g.dueDate && !darfDueDate) darfDueDate = g.dueDate;
    }
  }

  return {
    collaboratorsCount: entries.length,
    matchedCount,
    unmatchedCount,
    totalGrossCents,
    totalOvertimeCents,
    totalNightShiftCents,
    totalDiscountsCents,
    totalNetCents,
    totalFgtsCents: totalFgtsCents || gfdFgtsCents,
    totalInssEmployeeCents,
    totalInssPatronalCents: guideInssPatronalCents || extraPatronalCents,
    totalIrrfCents,
    gfdFgtsCents,
    gfdDueDate,
    darfTotalCents,
    darfDueDate
  };
}

async function normalizeFileDescriptor(input) {
  // Suporta Browser `File` / `Blob` ou objeto descritor `{ fileName, buffer, text, pages, matrix, rows }`
  if (input && typeof input.arrayBuffer === 'function') {
    const ab = await input.arrayBuffer();
    return {
      fileName: String(input.name || 'arquivo_folha').trim(),
      sizeBytes: Number(input.size || ab.byteLength || 0),
      buffer: new Uint8Array(ab),
      text: '',
      pages: [],
      matrix: null,
      rows: null
    };
  }

  if (typeof input === 'string') {
    return {
      fileName: 'texto_colado.txt',
      sizeBytes: input.length,
      buffer: null,
      text: input,
      pages: [],
      matrix: null,
      rows: null
    };
  }

  const rawBuf = input?.buffer;
  const buffer =
    rawBuf instanceof Uint8Array
      ? rawBuf
      : rawBuf instanceof ArrayBuffer
        ? new Uint8Array(rawBuf)
        : ArrayBuffer.isView(rawBuf)
          ? new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength)
          : null;

  return {
    fileName: String(input?.fileName || input?.name || 'importacao_folha').trim(),
    sizeBytes: Number(input?.sizeBytes || buffer?.byteLength || 0),
    buffer,
    text: typeof input?.text === 'string' ? input.text : '',
    pages: Array.isArray(input?.pages) ? input.pages : [],
    matrix: Array.isArray(input?.matrix) ? input.matrix : null,
    rows: Array.isArray(input?.rows) ? input.rows : null,
    competence: input?.competence,
    payrollType: input?.payrollType
  };
}

/**
 * Faz o parsing client-side completo de um arquivo ou payload contábil (`.csv`, `.xlsx`, `.xls`, `.txt`, `.pdf`)
 * e opcionalmente concilia os lançamentos com `options.collaborators`.
 */
export async function parsePayrollFileInput(input, options = {}) {
  const desc = await normalizeFileDescriptor(input);
  const extMatch = desc.fileName.toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = extMatch ? extMatch[1] : '';
  const fallbackCompetence =
    String(options?.competence || desc.competence || '').trim() ||
    detectCompetenceFromText(desc.fileName);

  const warnings = [];
  const errors = [];
  const importedAt = new Date().toISOString();

  let matricesToTry = [];
  let extractedText = desc.text || '';
  let extractedPages = [...desc.pages];

  if (desc.matrix && desc.matrix.length > 0) {
    matricesToTry.push(desc.matrix);
  } else if (desc.rows && desc.rows.length > 0) {
    const keys = Object.keys(desc.rows[0]);
    matricesToTry.push([keys, ...desc.rows.map((r) => keys.map((k) => r[k]))]);
  }

  // 1. Planilhas binárias Excel (.xlsx / .xls)
  const looksLikeZipOrBiff =
    desc.buffer &&
    desc.buffer.byteLength >= 4 &&
    ((desc.buffer[0] === 0x50 && desc.buffer[1] === 0x4b) ||
      (desc.buffer[0] === 0xd0 && desc.buffer[1] === 0xcf));

  if (desc.buffer && (ext === 'xlsx' || ext === 'xls' || looksLikeZipOrBiff)) {
    try {
      const wb = XLSXLib.read(desc.buffer, { type: 'array', cellDates: false });
      for (const sheetName of wb.SheetNames || []) {
        const ws = wb.Sheets[sheetName];
        if (!ws) continue;
        const sheetMatrix = XLSXLib.utils.sheet_to_json(ws, {
          header: 1,
          defval: '',
          raw: true
        });
        if (Array.isArray(sheetMatrix) && sheetMatrix.length > 0) {
          matricesToTry.push(sheetMatrix);
        }
      }
    } catch (err) {
      errors.push(`Falha ao ler planilha Excel (${desc.fileName}): ${err?.message || String(err)}`);
    }
  } else if (desc.buffer && (ext === 'pdf' || new TextDecoder('iso-8859-1').decode(desc.buffer.subarray(0, 16)).includes('%PDF-'))) {
    // 2. Documento PDF digital client-side
    const pdfRes = await extractTextFromPdfBuffer(desc.buffer);
    if (pdfRes.text) extractedText = pdfRes.text;
    if (pdfRes.pages.length > 0) extractedPages = pdfRes.pages;
    if (pdfRes.warnings.length > 0) warnings.push(...pdfRes.warnings);
  } else if (desc.buffer && !extractedText) {
    // 3. CSV / TXT em buffer
    extractedText = decodeSmartTextBytes(desc.buffer);
  }

  if (extractedText && matricesToTry.length === 0 && (ext === 'csv' || ext === 'txt' || ext === '')) {
    const csvMatrix = parseDelimitedTextToMatrix(extractedText);
    if (csvMatrix.length >= 2) {
      matricesToTry.push(csvMatrix);
    }
  }

  // Tentativa A: Planilha multi-colunas de Resumo Geral da Folha DP
  const sheetEntries = [];
  let sheetCompetence = fallbackCompetence;
  let sheetPayrollType = options?.payrollType || desc.payrollType || 'mensal';
  let sheetPatronalCents = 0;

  for (const mat of matricesToTry) {
    const parsedSheet = parseDpPayrollSpreadsheetMatrix(mat, {
      fileName: desc.fileName,
      competence: fallbackCompetence,
      payrollType: options?.payrollType || desc.payrollType
    });
    if (parsedSheet && parsedSheet.entries.length > 0) {
      sheetEntries.push(...parsedSheet.entries);
      sheetPatronalCents += parsedSheet.totalInssPatronalCents;
      if (parsedSheet.competence && !sheetCompetence) sheetCompetence = parsedSheet.competence;
      if (!options?.payrollType && !desc.payrollType) sheetPayrollType = parsedSheet.payrollType;
      warnings.push(...parsedSheet.warnings);
    }
  }

  if (sheetEntries.length > 0) {
    const finalEntries = Array.isArray(options?.collaborators)
      ? matchParsedEntriesToCollaborators(sheetEntries, options.collaborators)
      : sheetEntries;
    const totals = computeBatchTotals(finalEntries, [], sheetPatronalCents);

    return {
      ok: true,
      competence: sheetCompetence || finalEntries[0]?.competence || '',
      payrollType: sheetPayrollType,
      detectedFormat: 'dp_summary_sheet',
      companyName: null,
      cnpj: null,
      entries: finalEntries,
      guides: [],
      totals,
      sourceFiles: [
        {
          fileName: desc.fileName,
          docType: 'dp_summary_sheet',
          sizeBytes: desc.sizeBytes,
          importedAt,
          entriesCount: finalEntries.length,
          totalCents: totals.totalGrossCents || totals.totalNetCents
        }
      ],
      warnings,
      errors
    };
  }

  // Tentativa B: Delegação read-only a `parseAccountingDocument` (Holerites, GFD FGTS, DARF 0561/1082, eventos DP)
  const accResult = parseAccountingDocument({
    text: extractedText,
    pages: extractedPages,
    matrix: matricesToTry[0] || [],
    rows: desc.rows || [],
    fileName: desc.fileName
  });

  if (accResult.ok) {
    const resolvedComp = accResult.competence || fallbackCompetence || '';
    const guides = [];
    let rawEntries = [];
    let detectedFormat = 'unknown';
    let payrollType = options?.payrollType || desc.payrollType || 'mensal';

    if (accResult.docType === 'gfd_fgts') {
      detectedFormat = 'gfd_fgts';
      const tb = accResult.taxBreakdown || {};
      if (tb.isThirteenth && !options?.payrollType) payrollType = '13_segunda';
      guides.push({
        docType: 'gfd_fgts',
        fileName: desc.fileName,
        competence: resolvedComp,
        dueDate: accResult.dueDate || null,
        cnpj: accResult.cnpj || null,
        companyName: accResult.companyName || null,
        identifierCode: accResult.identifierCode || accResult.documentNumber || null,
        totalCents: Number(accResult.totalCents || 0),
        fgtsCents: Number(tb.fgtsTotalCents ?? accResult.totalCents ?? 0),
        inssEmployeeCents: 0,
        inssPatronalCents: 0,
        irrfCents: 0,
        isThirteenth: Boolean(tb.isThirteenth),
        taxBreakdown: tb
      });
    } else if (accResult.docType === 'darf') {
      detectedFormat = 'darf';
      const tb = accResult.taxBreakdown || {};
      if (tb.isThirteenth && !options?.payrollType) payrollType = '13_segunda';
      guides.push({
        docType: 'darf',
        fileName: desc.fileName,
        competence: resolvedComp,
        dueDate: accResult.dueDate || null,
        cnpj: accResult.cnpj || null,
        companyName: accResult.companyName || null,
        identifierCode: accResult.identifierCode || accResult.documentNumber || null,
        totalCents: Number(accResult.totalCents || 0),
        fgtsCents: 0,
        inssEmployeeCents: Number(tb.inssWithheldCents || 0),
        inssPatronalCents: Number(tb.inssPatronalCents || 0),
        irrfCents: Number(tb.irrfCents || 0),
        isThirteenth: Boolean(tb.isThirteenth),
        taxBreakdown: tb
      });
    } else if (
      accResult.docType === 'holerite_mensal' ||
      accResult.docType === 'holerite_adiantamento' ||
      accResult.docType === 'holerite_13'
    ) {
      detectedFormat = 'holerite_pdf_or_text';
      if (!options?.payrollType && !desc.payrollType) {
        if (accResult.docType === 'holerite_adiantamento') {
          payrollType = 'adiantamento';
        } else if (accResult.docType === 'holerite_13') {
          const allZeroTaxes = accResult.payslips.every(
            (p) => Number(p.inssWithheldCents || 0) === 0 && Number(p.irrfWithheldCents || 0) === 0
          );
          payrollType = allZeroTaxes ? '13_primeira' : '13_segunda';
        }
      }
      rawEntries = accResult.payslips.map((p) =>
        convertParsedPayslipToPayrollEntry(p, desc.fileName, resolvedComp)
      );
    } else if (Array.isArray(accResult.events) && accResult.events.length > 0) {
      detectedFormat = 'dp_events_table';
      rawEntries = aggregateDpEventsToPayrollEntries(accResult.events, desc.fileName, resolvedComp);
    }

    const finalEntries =
      rawEntries.length > 0 && Array.isArray(options?.collaborators)
        ? matchParsedEntriesToCollaborators(rawEntries, options.collaborators)
        : rawEntries;

    const totals = computeBatchTotals(finalEntries, guides);

    return {
      ok: true,
      competence: resolvedComp,
      payrollType,
      detectedFormat,
      companyName: accResult.companyName || null,
      cnpj: accResult.cnpj || null,
      entries: finalEntries,
      guides,
      totals,
      sourceFiles: [
        {
          fileName: desc.fileName,
          docType: accResult.docType,
          sizeBytes: desc.sizeBytes,
          importedAt,
          entriesCount: finalEntries.length,
          totalCents: Number(accResult.totalCents || totals.totalGrossCents || 0)
        }
      ],
      warnings: [...warnings, ...(accResult.warnings || [])],
      errors
    };
  }

  errors.push(
    accResult.errorMessage ||
      `Não foi possível reconhecer o layout contábil do arquivo "${desc.fileName}".`
  );

  return {
    ok: false,
    competence: fallbackCompetence,
    payrollType: options?.payrollType || desc.payrollType || 'mensal',
    detectedFormat: 'unknown',
    companyName: null,
    cnpj: null,
    entries: [],
    guides: [],
    totals: computeBatchTotals([], []),
    sourceFiles: [],
    warnings,
    errors
  };
}

/**
 * Consolida múltiplos arquivos contábeis enviados em conjunto (ex.: Planilha Resumo da Folha `.xlsx`
 * + Guia GFD FGTS `.pdf` + DARF INSS/IRRF `.pdf`) em um único `ParsedPayrollImportBatch`.
 */
export async function parsePayrollBatch(inputs = [], options = {}) {
  const list = Array.isArray(inputs) ? inputs : [inputs];
  if (list.length === 0) {
    return {
      ok: false,
      competence: String(options?.competence || ''),
      payrollType: options?.payrollType || 'mensal',
      detectedFormat: 'unknown',
      companyName: null,
      cnpj: null,
      entries: [],
      guides: [],
      totals: computeBatchTotals([], []),
      sourceFiles: [],
      warnings: [],
      errors: ['Nenhum arquivo fornecido para importação da folha.']
    };
  }

  const results = [];
  for (const item of list) {
    const res = await parsePayrollFileInput(item, options);
    results.push(res);
  }

  const validResults = results.filter((r) => r.ok);
  const allEntries = validResults.flatMap((r) => r.entries);
  const allGuides = validResults.flatMap((r) => r.guides);
  const allSourceFiles = validResults.flatMap((r) => r.sourceFiles);
  const allWarnings = results.flatMap((r) => r.warnings);
  const allErrors = results.flatMap((r) => r.errors);

  const distinctFormats = Array.from(new Set(validResults.map((r) => r.detectedFormat)));
  const detectedFormat =
    validResults.length === 0
      ? 'unknown'
      : distinctFormats.length === 1
        ? distinctFormats[0]
        : 'mixed_batch';

  const competence =
    String(options?.competence || '').trim() ||
    validResults.find((r) => r.competence)?.competence ||
    results.find((r) => r.competence)?.competence ||
    '';

  const payrollType =
    options?.payrollType ||
    validResults.find((r) => r.entries.length > 0)?.payrollType ||
    validResults[0]?.payrollType ||
    'mensal';

  const companyName = validResults.find((r) => r.companyName)?.companyName || null;
  const cnpj = validResults.find((r) => r.cnpj)?.cnpj || null;
  const extraPatronal = validResults.reduce(
    (acc, r) => acc + Number(r.totals?.totalInssPatronalCents || 0),
    0
  );

  return {
    ok: validResults.length > 0,
    competence,
    payrollType,
    detectedFormat,
    companyName,
    cnpj,
    entries: allEntries,
    guides: allGuides,
    totals: computeBatchTotals(allEntries, allGuides, extraPatronal),
    sourceFiles: allSourceFiles,
    warnings: allWarnings,
    errors: allErrors
  };
}
