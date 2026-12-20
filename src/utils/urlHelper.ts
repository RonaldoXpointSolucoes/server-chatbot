/**
 * Utilitário centralizado para detecção, validação e normalização de URLs/Links
 * para garantir compatibilidade com a API do WhatsApp (Baileys) e renderização visual.
 */

// Regex para captura de URLs: com http(s), com www., ou domínios comuns com caminho
export const URL_REGEX = /(https?:\/\/[^\s<>'"]+|www\.[a-zA-Z0-9-]+\.[^\s<>'"]+|(?:[a-zA-Z0-9-]+\.)+(?:com\.br|com|net\.br|net|org\.br|org|app|io|me|ai|co|link|site|store|tech|dev|br)\/[^\s<>'"]*)/gi;

// Regex para detecção e blindagem de payloads BCB Pix EMV (BRCode Copia e Cola — estático ou dinâmico)
// Também captura eventual prefixo acidental http(s):// antes de 000201 para sanitização automática.
export const PIX_EMV_REGEX = /(?:https?:\/\/)?000201[\x20-\x7E]{25,}?6304[0-9A-Fa-f]{4}(?![0-9A-Za-z])/gi;

const UUID_IN_URL_REGEX = /([0-9a-fA-F]{8})(?:-|%(?:2d|2D))([0-9a-fA-F]{4})(?:-|%(?:2d|2D))([0-9a-fA-F]{4})(?:-|%(?:2d|2D))([0-9a-fA-F]{4})(?:-|%(?:2d|2D))([0-9a-fA-F]{12})/g;

/**
 * Remove eventual prefixo acidental http:// ou https:// antes de um código Pix Copia e Cola (000201...6304XXXX),
 * preservando integralmente os campos TLV e o CRC16 do BRCode do Banco Central.
 */
export function sanitizePixEmvPayload(emv: string): string {
  if (!emv || typeof emv !== 'string') return emv || '';
  return emv.trim().replace(/^https?:\/\//i, '');
}

/**
 * Verifica se uma string contém um payload BCB Pix EMV (000201...6304XXXX).
 */
export function containsPixEmvPayload(text: string): boolean {
  if (!text || typeof text !== 'string') return false;
  return /(?:https?:\/\/)?000201[\x20-\x7E]{25,}?6304[0-9A-Fa-f]{4}(?![0-9A-Za-z])/i.test(text);
}

export interface ExtractedUrlInfo {
  original: string;
  normalized: string;
  hasHttps: boolean;
  hasProtectedGuid?: boolean;
}

/**
 * Protege GUIDs/UUIDs e sequências numéricas hifenizadas dentro do caminho de uma URL individual
 * substituindo os hifens internos por %2D (RFC 3986).
 * Impede que o detector nativo de Chave Pix Aleatória (EVP) ou de telefone do WhatsApp Mobile
 * separe a chave GUID do restante do link.
 */
export function protectGuidInUrl(url: string): string {
  if (!url || typeof url !== 'string') return url || '';

  let safeUrl = url.replace(/[\u200B-\u200D\uFEFF\u2060]/g, '');
  safeUrl = safeUrl.replace(UUID_IN_URL_REGEX, '$1%2D$2%2D$3%2D$4%2D$5');

  const schemeIdx = safeUrl.indexOf('://');
  const pathStartIdx = schemeIdx !== -1 ? safeUrl.indexOf('/', schemeIdx + 3) : safeUrl.indexOf('/');
  if (pathStartIdx !== -1) {
    const originPart = safeUrl.slice(0, pathStartIdx);
    const pathAndQueryPart = safeUrl.slice(pathStartIdx).replace(/(\d{4,5})-(\d{3,5})/g, '$1%2D$2');
    safeUrl = originPart + pathAndQueryPart;
  }

  return safeUrl;
}

/**
 * Normaliza todas as URLs encontradas em um texto, garantindo que iniciem com https://
 * e que chaves GUID dentro do link fiquem protegidas (%2D) contra quebra no WhatsApp Mobile.
 * Preserva pontuações de final de frase (ex: "acesse www.site.com." não inclui o ponto final na URL)
 */
export function normalizeUrlsInText(text: string): string {
  if (!text || typeof text !== 'string') return text || '';

  // Blinda códigos Pix EMV (000201...6304XXXX) para nunca prefixar https:// nem alterar GUIDs internos,
  // e remove qualquer https?:// acidental que tenha sido concatenado antes de 000201.
  const protectedEmvs: string[] = [];
  const maskedText = text.replace(PIX_EMV_REGEX, (emvMatch) => {
    const token = `\u0000__PIX_EMV_${protectedEmvs.length}__\u0000`;
    protectedEmvs.push(sanitizePixEmvPayload(emvMatch));
    return token;
  });

  const spacedText = maskedText.replace(/([^\s([<"'`:/a-zA-Z0-9._\u0000-])((?:https?:\/\/|www\.)[^\s<>'"\u0000]+)/gi, '$1 $2');

  const normalized = spacedText.replace(URL_REGEX, (matched) => {
    let cleanUrl = matched;
    let trailingPunct = '';
    
    // Separa pontuação final comum da língua natural (.,;:!?)
    const punctMatch = matched.match(/([.,;:!?]+)$/);
    if (punctMatch) {
      trailingPunct = punctMatch[1];
      cleanUrl = matched.slice(0, -trailingPunct.length);
    }

    if (!cleanUrl.startsWith('http://') && !cleanUrl.startsWith('https://')) {
      cleanUrl = 'https://' + cleanUrl;
    }

    cleanUrl = protectGuidInUrl(cleanUrl);

    return cleanUrl + trailingPunct;
  });

  if (protectedEmvs.length === 0) return normalized;
  return normalized.replace(/\u0000__PIX_EMV_(\d+)__\u0000/g, (_, idx) => protectedEmvs[Number(idx)] ?? '');
}

/**
 * Extrai todas as URLs de um texto com informações se já possuem https:// e GUID protegido
 * Ignora códigos BCB Pix EMV (000201...6304XXXX), que nunca devem ser tratados como URLs navegáveis.
 */
export function extractUrlsFromText(text: string): ExtractedUrlInfo[] {
  if (!text || typeof text !== 'string') return [];

  const textWithoutEmv = text.replace(PIX_EMV_REGEX, ' ');
  const matches = textWithoutEmv.match(URL_REGEX) || [];
  return matches.map((m) => {
    let cleanUrl = m;
    const punctMatch = m.match(/([.,;:!?]+)$/);
    if (punctMatch) {
      cleanUrl = m.slice(0, -punctMatch[1].length);
    }

    const hasHttps = cleanUrl.startsWith('https://');
    let normalized = cleanUrl;
    if (!normalized.startsWith('http://') && !normalized.startsWith('https://')) {
      normalized = 'https://' + normalized;
    }
    normalized = protectGuidInUrl(normalized);

    return {
      original: cleanUrl,
      normalized,
      hasHttps: hasHttps && cleanUrl === normalized,
      hasProtectedGuid: normalized.includes('%2D')
    };
  });
}

/**
 * Formata um texto dividindo em segmentos para renderização React (texto puro, variáveis, e URLs)
 */
export type FormattedTextSegment = 
  | { type: 'text'; content: string }
  | { type: 'variable'; content: string }
  | { type: 'url'; content: string; href: string };

function pushUrlAndTextSegments(chunk: string, segments: FormattedTextSegment[]) {
  if (!chunk) return;
  let match: RegExpExecArray | null;
  const regex = new RegExp(URL_REGEX.source, 'gi');
  let lastIdx = 0;

  while ((match = regex.exec(chunk)) !== null) {
    const matchIndex = match.index;
    const matchedString = match[0];

    if (matchIndex > lastIdx) {
      segments.push({
        type: 'text',
        content: chunk.slice(lastIdx, matchIndex)
      });
    }

    let cleanUrl = matchedString;
    let trailingPunct = '';
    const punctMatch = matchedString.match(/([.,;:!?]+)$/);
    if (punctMatch) {
      trailingPunct = punctMatch[1];
      cleanUrl = matchedString.slice(0, -trailingPunct.length);
    }

    let href = cleanUrl;
    if (!href.startsWith('http://') && !href.startsWith('https://')) {
      href = 'https://' + href;
    }

    segments.push({
      type: 'url',
      content: cleanUrl,
      href
    });

    if (trailingPunct) {
      segments.push({
        type: 'text',
        content: trailingPunct
      });
    }

    lastIdx = matchIndex + matchedString.length;
  }

  if (lastIdx < chunk.length) {
    segments.push({
      type: 'text',
      content: chunk.slice(lastIdx)
    });
  }
}

export function parseTextToSegments(text: string): FormattedTextSegment[] {
  if (!text) return [];

  // Primeiro divide por variáveis {{nome}} ou {nome}
  const variableParts = text.split(/(\{\{[^}]+\}\}|\{[^}]+\})/g);
  const segments: FormattedTextSegment[] = [];

  for (const part of variableParts) {
    if (!part) continue;

    const varMatch = part.match(/^\{\{?([^}]+)\}?\}$/);
    if (varMatch) {
      segments.push({
        type: 'variable',
        content: varMatch[1].trim()
      });
      continue;
    }

    // Protege códigos Pix EMV antes de procurar URLs para nunca transformar 000201... em link clicável quebrado
    const emvRegex = new RegExp(PIX_EMV_REGEX.source, 'gi');
    let emvMatch: RegExpExecArray | null;
    let lastEmvIdx = 0;

    while ((emvMatch = emvRegex.exec(part)) !== null) {
      if (emvMatch.index > lastEmvIdx) {
        pushUrlAndTextSegments(part.slice(lastEmvIdx, emvMatch.index), segments);
      }
      segments.push({
        type: 'text',
        content: sanitizePixEmvPayload(emvMatch[0])
      });
      lastEmvIdx = emvMatch.index + emvMatch[0].length;
    }

    if (lastEmvIdx < part.length) {
      pushUrlAndTextSegments(part.slice(lastEmvIdx), segments);
    }
  }

  return segments;
}
