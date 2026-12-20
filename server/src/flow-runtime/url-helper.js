/**
 * Utilitário backend para detecção, proteção de GUIDs, proteção de códigos Pix EMV (BRCode) e normalização de URLs/Links
 * em mensagens de fluxo, IA e WhatsApp API.
 * 1. Garante que qualquer link real enviado via WhatsApp API (Baileys) possua o prefixo https://
 *    para ser reconhecido como hiperlink clicável pelos clientes WhatsApp (Android, iOS, Web e Desktop).
 * 2. Protege payloads Pix EMV (000201...6304XXXX) contra mutação indevida de URL_REGEX (que antes prefixava https://
 *    na frente de 000201 por conta de domínios internos como br.gov.bcb.pix2577qrcode.c6pix.com/qrs2/v2/...),
 *    restaurando automaticamente o payload puro caso um https?:// acidental tenha sido colado antes de 000201.
 * 3. Protege chaves GUID/UUID (8-4-4-4-12) e sequências numéricas hifenizadas dentro de URLs (ex: links do iFood)
 *    codificando os hifens internos do GUID como %2D (padrão RFC 3986).
 */

import { getCachedPixPaymentLink } from '../pix/pix-link-cache.js';

export const URL_REGEX = /(https?:\/\/[^\s<>'"]+|www\.[a-zA-Z0-9-]+\.[^\s<>'"]+|(?:[a-zA-Z0-9-]+\.)+(?:com\.br|com|net\.br|net|org\.br|org|app|io|me|ai|co|link|site|store|tech|dev|br)\/[^\s<>'"]*)/gi;

export const PIX_EMV_SPAN_REGEX = /(?:https?:\/\/)?000201[\x20-\x7E]{25,}?6304[0-9A-Fa-f]{4}(?![0-9A-Za-z])/gi;

const UUID_IN_URL_REGEX = /([0-9a-fA-F]{8})(?:-|%(?:2d|2D))([0-9a-fA-F]{4})(?:-|%(?:2d|2D))([0-9a-fA-F]{4})(?:-|%(?:2d|2D))([0-9a-fA-F]{4})(?:-|%(?:2d|2D))([0-9a-fA-F]{12})/g;

/**
 * Mascara spans de código Pix EMV (`000201...6304XXXX`) no texto, removendo eventual prefixo acidental
 * `http://` ou `https://` imediatamente antes de `000201`, e devolve `{ maskedText, restore }`.
 *
 * @param {string} text
 * @returns {{ maskedText: string, emvSpans: string[], restore: (str: string) => string }}
 */
export function maskPixEmvSpans(text) {
    if (!text || typeof text !== 'string') {
        return { maskedText: text || '', emvSpans: [], restore: (s) => s };
    }

    const emvSpans = [];
    const maskedText = text.replace(PIX_EMV_SPAN_REGEX, (matched) => {
        const healed = matched.replace(/^https?:\/\//i, '');
        const idx = emvSpans.length;
        emvSpans.push(healed);
        return `\u0000PIXEMV${idx}\u0000`;
    });

    const restore = (input) => {
        if (!input || typeof input !== 'string' || emvSpans.length === 0) return input;
        return input.replace(/\u0000PIXEMV(\d+)\u0000/g, (_m, idxStr) => {
            const idx = Number(idxStr);
            return emvSpans[idx] !== undefined ? emvSpans[idx] : _m;
        });
    };

    return { maskedText, emvSpans, restore };
}

/**
 * Protege GUIDs/UUIDs e sequências numéricas hifenizadas dentro do caminho de uma URL individual
 * substituindo os hifens internos por %2D (RFC 3986).
 * Preserva 100% a compatibilidade com navegadores, servidores web e deep links (iOS Universal Links / Android App Links),
 * mas impede que o WhatsApp Mobile interprete o UUID como Chave Pix Aleatória ou número de telefone separado.
 *
 * @param {string} url
 * @returns {string}
 */
export function protectGuidInUrl(url) {
    if (!url || typeof url !== 'string') return url || '';

    // Remove caracteres invisíveis (zero-width) eventualmente colados junto ao link
    let safeUrl = url.replace(/[\u200B-\u200D\uFEFF\u2060]/g, '');

    // Codifica hifens internos de qualquer UUID/GUID (8-4-4-4-12) como %2D
    safeUrl = safeUrl.replace(UUID_IN_URL_REGEX, '$1%2D$2%2D$3%2D$4%2D$5');

    // Protege também sequências numéricas estilo telefone (\d{4,5}-\d{4}) apenas no path da URL (após o domínio)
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
 * e que chaves GUID dentro do link fiquem protegidas contra quebra no WhatsApp Mobile,
 * enquanto protege integralmente códigos Pix EMV (`000201...6304XXXX`) sem jamais prefixar `https://`.
 * Preserva pontuações finais de frase (.,;:!?) para não quebrar a sintaxe do link.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeUrlsInText(text) {
    if (!text || typeof text !== 'string') return text || '';

    const { maskedText, restore } = maskPixEmvSpans(text);

    // Garante espaço caso um emoji ou símbolo esteja colado imediatamente antes de http(s):// ou www. (sem quebrar https://www.)
    const spacedText = maskedText.replace(/([^\s([<"'`:/a-zA-Z0-9._\u0000-])((?:https?:\/\/|www\.)[^\s<>'"]+)/gi, '$1 $2');

    const normalized = spacedText.replace(URL_REGEX, (matched) => {
        if (matched.includes('\u0000PIXEMV')) return matched;

        let cleanUrl = matched;
        let trailingPunct = '';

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

    return restore(normalized);
}

/**
 * Extrai lista de URLs reais encontradas no texto (já normalizadas e com GUID protegido),
 * excluindo integralmente qualquer payload Pix EMV (`000201...6304XXXX`).
 *
 * @param {string} text
 * @returns {string[]}
 */
export function extractUrlsFromText(text) {
    if (!text || typeof text !== 'string') return [];

    const withoutEmv = text.replace(PIX_EMV_SPAN_REGEX, ' ');
    const normalized = normalizeUrlsInText(withoutEmv);
    const matches = normalized.match(URL_REGEX) || [];
    return matches.map(m => {
        let clean = m.replace(/[.,;:!?]+$/, '');
        if (!clean.startsWith('http://') && !clean.startsWith('https://')) {
            clean = 'https://' + clean;
        }
        return protectGuidInUrl(clean);
    });
}

/**
 * Formata um slug de URL (ex: "churrasjuarez-marmitex-e-almoco") em título legível
 */
function formatSlugTitle(slug) {
    if (!slug) return '';
    return decodeURIComponent(slug)
        .replace(/%2D/gi, '-')
        .split('-')
        .filter(Boolean)
        .map(w => w.length <= 2 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
        .join(' ')
        .replace(/\b(sp|rj|mg|pr|rs|sc|ba|df|go|pe|ce|es|mt|ms|pa|am|ma|pb|rn|al|se|pi|to|ro|ac|ap|rr)$/i, (m) => m.toUpperCase());
}

/**
 * Constrói metadados de Link Preview resilientes para ExtendedTextMessage da Baileys,
 * incluindo cartões ricos dedicados para links de checkout Pix em 1 clique (`/pix/:code`).
 *
 * @param {string} url
 * @param {object|undefined} existingInfo
 * @returns {object|undefined}
 */
export function ensureResilientUrlInfo(url, existingInfo = undefined) {
    if (!url || typeof url !== 'string') return undefined;

    // Nunca gera Link Preview para um payload Pix EMV caso chamado diretamente
    if (/^(?:https?:\/\/)?000201[\x20-\x7E]{25,}/i.test(url.trim())) {
        return undefined;
    }

    const safeUrl = protectGuidInUrl(url);

    // Rich WhatsApp Link Preview para página pública de pagamento Pix em 1 clique (/pix/:code)
    const pixMatch = safeUrl.match(/\/pix\/([A-Za-z0-9]{6,24})(?:[/?#]|$)/i);
    if (pixMatch) {
        const shortCode = pixMatch[1];
        const cached = getCachedPixPaymentLink(shortCode);

        let title = '💠 Pagamento Pix — Copiar em 1 Toque & QR Code';
        let description = 'Toque para copiar o código Pix em 1 clique, abrir seu banco ou ler o QR Code';

        if (cached) {
            const amountFmt = cached.amountFormatted ? String(cached.amountFormatted).trim() : '';
            const storeName = cached.storeName ? String(cached.storeName).trim() : '';
            const orderNumber = cached.orderNumber ? String(cached.orderNumber).replace(/^#/, '').trim() : '';

            if (amountFmt && storeName) {
                title = `💠 Pagamento Pix • ${amountFmt} — ${storeName}`;
            } else if (amountFmt) {
                title = `💠 Pagamento Pix • ${amountFmt}`;
            } else if (storeName) {
                title = `💠 Pagamento Pix — ${storeName}`;
            }

            if (orderNumber) {
                description = `Pedido #${orderNumber} • Toque para copiar o código Pix em 1 clique, abrir seu banco ou ler o QR Code`;
            }
        }

        return {
            ...(existingInfo || {}),
            'canonical-url': safeUrl,
            'matched-text': url,
            title,
            description
        };
    }

    const rawTitle = existingInfo?.title ? String(existingInfo.title).trim() : '';
    const isBlockedOrBrokenTitle =
        !rawTitle ||
        /^(just a moment|um momento|attention required|access denied|403 forbidden|cloudflare|\|\s*undefined\s*\||undefined)/i.test(rawTitle);

    if (existingInfo && !isBlockedOrBrokenTitle) {
        return {
            ...existingInfo,
            'canonical-url': safeUrl,
            'matched-text': url
        };
    }

    const ifoodMatch = safeUrl.match(/ifood\.com\.br\/delivery\/([^/?#]+)\/([^/?#]+)/i);
    if (ifoodMatch) {
        const cityTitle = formatSlugTitle(ifoodMatch[1]);
        const storeTitle = formatSlugTitle(ifoodMatch[2]);
        return {
            'canonical-url': safeUrl,
            'matched-text': url,
            title: `${storeTitle} | iFood Delivery`,
            description: cityTitle
                ? `Peça online em ${storeTitle} (${cityTitle}) pelo iFood.`
                : `Faça seu pedido online em ${storeTitle} pelo iFood.`
        };
    }

    const gastroMatch = safeUrl.match(/gastrofood\.com\.br\/loja\/([^/?#]+)/i);
    if (gastroMatch) {
        const storeTitle = formatSlugTitle(gastroMatch[1]);
        return {
            'canonical-url': safeUrl,
            'matched-text': url,
            title: `${storeTitle} | Cardápio Digital`,
            description: `Acesse nosso cardápio digital e faça seu pedido online.`
        };
    }

    try {
        const parsed = new URL(safeUrl.startsWith('http') ? safeUrl : `https://${safeUrl}`);
        return {
            'canonical-url': safeUrl,
            'matched-text': url,
            title: existingInfo?.title && !isBlockedOrBrokenTitle ? existingInfo.title : parsed.hostname.replace(/^www\./, ''),
            description: existingInfo?.description || safeUrl
        };
    } catch {
        return {
            'canonical-url': safeUrl,
            'matched-text': url,
            title: 'Abrir Link',
            description: safeUrl
        };
    }
}
