/**
 * Utilitário puro e unificado para normalização e variação de telefones brasileiros (+55)
 * em todos os DDDs (11 a 99) com suporte a 8 e 9 dígitos, DDI/CSP e detecção de fixo.
 */

const PRESERVE_JID_SUFFIXES = ['@g.us', '@lid', '@broadcast', '@newsletter'];

/**
 * Valida se um DDD pertence ao plano nacional brasileiro (11..99 sem dígito final zero).
 */
export function isValidBrDdd(dddNum) {
    return Number.isInteger(dddNum) && dddNum >= 11 && dddNum <= 99 && (dddNum % 10) !== 0;
}

/**
 * Verifica se o JID já deve ser preservado intacto (grupos, LIDs, listas, canais).
 */
export function isSpecialWhatsappJid(jid) {
    if (!jid || typeof jid !== 'string') return false;
    const lower = jid.trim().toLowerCase();
    return PRESERVE_JID_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/**
 * Normaliza dígitos de entrada removendo prefixos internacionais/operadora (0055, 055, 550, 0+CSP),
 * corrigindo 9 duplicado (com ou sem DDI 55) e adicionando DDI 55 quando omitido (inclusive DDD 55).
 */
export function normalizeBrDigits(rawInput) {
    if (rawInput === undefined || rawInput === null) return '';
    const rawStr = String(rawInput).trim();
    if (!rawStr) return '';

    // Remove @domínio e :deviceId (ex: 5511975960999:12@s.whatsapp.net -> 5511975960999)
    const userPart = rawStr.split('@')[0].split(':')[0];
    let clean = userPart.replace(/\D/g, '');
    if (!clean) return '';

    // 0055 + DDD + número (discagem internacional explícita)
    if (clean.startsWith('0055') && clean.length >= 14 && clean.length <= 16) {
        const candidateDdd = Number(clean.slice(4, 6));
        if (isValidBrDdd(candidateDdd)) {
            clean = clean.slice(2);
        }
    }

    // 055 + DDD + número
    if (clean.startsWith('055') && (clean.length === 13 || clean.length === 14)) {
        const candidateDdd = Number(clean.slice(3, 5));
        if (isValidBrDdd(candidateDdd)) {
            clean = clean.slice(1);
        }
    }

    // 550 + DDD + número (zero à esquerda mantido após DDI 55)
    if (clean.startsWith('550') && clean.length >= 13 && clean.length <= 15) {
        const candidateDdd = Number(clean.slice(3, 5));
        if (isValidBrDdd(candidateDdd)) {
            clean = '55' + clean.slice(3);
        }
    }

    // 0 + CSP(2) + DDD(2) + 8/9 dígitos (ex: 01534996688865, 02111975960999)
    if (!clean.startsWith('00') && /^0[1-9]\d/.test(clean) && (clean.length === 13 || clean.length === 14)) {
        const candidateDdd = Number(clean.slice(3, 5));
        if (isValidBrDdd(candidateDdd)) {
            clean = '55' + clean.slice(3);
        }
    }

    // 0 + DDD(2) + 8/9 dígitos (ex: 03496688865, 011975960999)
    if (!clean.startsWith('00') && clean.startsWith('0') && (clean.length === 11 || clean.length === 12)) {
        const candidateDdd = Number(clean.slice(1, 3));
        if (isValidBrDdd(candidateDdd)) {
            clean = clean.slice(1);
        }
    }

    // 9 duplicado COM DDI 55 (ex: 55349946928878 -> 5534946928878)
    if (clean.startsWith('55') && clean.length === 14) {
        const candidateDdd = Number(clean.slice(2, 4));
        if (isValidBrDdd(candidateDdd) && /^55\d{2}99\d{8}$/.test(clean)) {
            clean = clean.slice(0, 4) + clean.slice(5);
        }
    }

    // 9 duplicado SEM DDI 55 (ex: 349946928878 -> 5534946928878)
    if (!clean.startsWith('55') && clean.length === 12) {
        const candidateDdd = Number(clean.slice(0, 2));
        if (isValidBrDdd(candidateDdd) && /^\d{2}99\d{8}$/.test(clean)) {
            clean = '55' + clean.slice(0, 2) + clean.slice(3);
        }
    }

    // 10 ou 11 dígitos sem DDI 55 (inclui DDD 55 do RS: 55991234567 -> 5555991234567)
    if (clean.length === 10 || clean.length === 11) {
        const candidateDdd = Number(clean.slice(0, 2));
        if (isValidBrDdd(candidateDdd)) {
            clean = '55' + clean;
        }
    }

    return clean;
}

/**
 * Analisa um telefone/JID e retorna metadados brasileiros, candidatos 8/9 dígitos em ordem
 * regional prioritária e fallback seguro.
 */
export function parseBrPhone(rawInput) {
    if (!rawInput || typeof rawInput !== 'string') return null;
    if (isSpecialWhatsappJid(rawInput)) {
        return { preserveAsIs: true, clean: rawInput.trim(), isBrazilian: false, candidates: [] };
    }

    const clean = normalizeBrDigits(rawInput);
    if (!clean) return null;

    if (clean.startsWith('55') && (clean.length === 12 || clean.length === 13)) {
        const dddStr = clean.slice(2, 4);
        const ddd = Number(dddStr);
        if (isValidBrDdd(ddd)) {
            const numberPart = clean.slice(4);
            const firstDigit = numberPart.charAt(0);
            const isLandline = numberPart.length === 8 && ['2', '3', '4', '5'].includes(firstDigit);

            if (isLandline) {
                return {
                    preserveAsIs: false,
                    clean,
                    isBrazilian: true,
                    ddd,
                    numberPart,
                    isLandline: true,
                    hasEquivalent8And9: false,
                    phone8: clean,
                    phone9: clean,
                    candidates: [clean],
                    fallbackPhone: clean
                };
            }

            let phone8 = clean;
            let phone9 = clean;
            let hasEquivalent8And9 = false;

            if (numberPart.length === 9 && numberPart.startsWith('9')) {
                const subscriber8 = numberPart.slice(1);
                const subFirst = subscriber8.charAt(0);
                phone9 = clean;
                // Apenas prefixos móveis originais (6, 7, 8, 9) possuem equivalente válido com 8 dígitos.
                // Faixas 91xxx..95xxx já nasceram com 9 dígitos; remover o 9 colidiria com telefones fixos.
                if (['6', '7', '8', '9'].includes(subFirst)) {
                    phone8 = `55${dddStr}${subscriber8}`;
                    hasEquivalent8And9 = true;
                } else {
                    phone8 = clean;
                }
            } else if (numberPart.length === 8 && ['6', '7', '8', '9'].includes(firstDigit)) {
                phone8 = clean;
                phone9 = `55${dddStr}9${numberPart}`;
                hasEquivalent8And9 = true;
            }

            const candidates = hasEquivalent8And9
                ? (ddd >= 31 ? [phone8, phone9] : [phone9, phone8])
                : [clean];

            // Fallback offline/sem socket: para DDD >= 31 prioriza 8 dígitos (padrão dominante do WhatsApp fora SP/RJ/ES),
            // para DDD < 31 prioriza 9 dígitos (SP/RJ/ES), exceto faixas estritamente de 9 dígitos.
            const fallbackPhone = hasEquivalent8And9
                ? (ddd >= 31 ? phone8 : phone9)
                : clean;

            return {
                preserveAsIs: false,
                clean,
                isBrazilian: true,
                ddd,
                numberPart,
                isLandline: false,
                hasEquivalent8And9,
                phone8,
                phone9,
                candidates,
                fallbackPhone
            };
        }
    }

    return {
        preserveAsIs: false,
        clean,
        isBrazilian: false,
        ddd: null,
        numberPart: clean,
        isLandline: false,
        hasEquivalent8And9: false,
        phone8: clean,
        phone9: clean,
        candidates: [clean],
        fallbackPhone: clean
    };
}

/**
 * Gera todas as variações numéricas equivalentes de um telefone brasileiro (com/sem DDI 55, 8 e 9 dígitos)
 * para matching tolerante de instâncias e reconciliação de contatos.
 */
export function getBrPhoneVariants(rawInput) {
    if (!rawInput) return [];
    const rawDigits = String(rawInput).split('@')[0].split(':')[0].replace(/\D/g, '');
    const parsed = parseBrPhone(String(rawInput));
    const variants = new Set();
    if (rawDigits) variants.add(rawDigits);

    if (parsed && !parsed.preserveAsIs) {
        if (parsed.clean) variants.add(parsed.clean);
        for (const c of parsed.candidates || []) {
            if (c) variants.add(c);
        }
        if (parsed.isBrazilian) {
            for (const full of [parsed.clean, parsed.phone8, parsed.phone9]) {
                if (full && full.startsWith('55') && full.length >= 12) {
                    variants.add(full);
                    variants.add(full.slice(2));
                }
            }
        }
    }
    return Array.from(variants).filter(Boolean);
}

/**
 * Seleciona deterministicamente o melhor JID retornado por sock.onWhatsApp seguindo a ordem de prioridade
 * dos candidatos e priorizando @s.whatsapp.net sobre @lid quando ambos existirem.
 */
export function selectBestOnWhatsAppResult(results, preferredCandidates = []) {
    if (!Array.isArray(results) || results.length === 0) return null;
    const validResults = results.filter((r) => r && r.exists && r.jid);
    if (validResults.length === 0) return null;

    const getJidUserDigits = (jid) => String(jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
    const isStandardJid = (r) => String(r.jid || '').toLowerCase().endsWith('@s.whatsapp.net');

    for (const candidate of preferredCandidates) {
        const matches = validResults.filter((r) => getJidUserDigits(r.jid) === candidate);
        if (matches.length > 0) {
            const preferredStd = matches.find(isStandardJid);
            return (preferredStd || matches[0]).jid;
        }
    }

    const firstStd = validResults.find(isStandardJid);
    return (firstStd || validResults[0]).jid;
}
