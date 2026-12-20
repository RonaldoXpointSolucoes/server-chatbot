/**
 * Builder centralizado de mensagens WhatsApp (Baileys) para o SaaS ChatBoot.
 *
 * Regras de Negócio:
 * - 'TUTORIAL': Vídeo MP4 + Caption (texto da resposta pronta) + gifPlayback: true em mensagem única.
 * - 'STANDARD': Mídia convencional (imagem, áudio PTT/música, vídeo normal, documento) ou texto puro.
 * - Suporte seguro a `<img src="...">` e Data URIs `data:<mime>;base64,...` (decodificados para `Buffer`
 *   em memória para impedir erros `ENAMETOOLONG` do `fs.open` do Baileys).
 */

const VIDEO_EXTENSIONS_RE = /\.(mp4|3gp|mov|webm|avi|m4v|mkv)$/i;
const HTML_IMG_SRC_RE = /<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/i;
const DATA_URI_BASE64_RE = /^data:([^;,]+)?(?:;[^;,=]+=[^;,]+)*;base64,([\s\S]+)$/i;

/**
 * Desempacota `<img src="...">` caso tenha sido passado em `mediaUrl` e detecta Data URIs `base64`.
 */
export function unwrapAndParseMediaInput(rawMediaUrl) {
    if (Buffer.isBuffer(rawMediaUrl)) {
        return { isBuffer: true, buffer: rawMediaUrl, url: null, inferredMime: null };
    }
    if (typeof rawMediaUrl !== 'string') {
        return { isBuffer: false, buffer: null, url: rawMediaUrl || null, inferredMime: null };
    }

    let cleaned = rawMediaUrl.trim();
    if (!cleaned) {
        return { isBuffer: false, buffer: null, url: null, inferredMime: null };
    }

    const imgMatch = cleaned.match(HTML_IMG_SRC_RE);
    if (imgMatch && imgMatch[1]) {
        cleaned = imgMatch[1].trim();
    }

    const dataMatch = cleaned.match(DATA_URI_BASE64_RE);
    if (dataMatch) {
        const inferredMime = String(dataMatch[1] || 'application/octet-stream').trim().toLowerCase();
        const b64 = String(dataMatch[2] || '').replace(/\s+/g, '');
        const buffer = Buffer.from(b64, 'base64');
        return {
            isBuffer: true,
            buffer,
            url: null,
            inferredMime
        };
    }

    return {
        isBuffer: false,
        buffer: null,
        url: cleaned,
        inferredMime: null
    };
}

function inferExtensionFromMime(mime = '') {
    const lower = String(mime || '').toLowerCase().split(';')[0].trim();
    switch (lower) {
        case 'image/png': return 'png';
        case 'image/webp': return 'webp';
        case 'image/gif': return 'gif';
        case 'image/jpeg':
        case 'image/jpg': return 'jpg';
        case 'video/mp4': return 'mp4';
        case 'video/webm': return 'webm';
        case 'video/3gpp': return '3gp';
        case 'audio/ogg': return 'ogg';
        case 'audio/mpeg':
        case 'audio/mp3': return 'mp3';
        case 'audio/wav': return 'wav';
        case 'audio/mp4':
        case 'audio/aac': return 'm4a';
        case 'application/pdf': return 'pdf';
        default: return 'bin';
    }
}

/**
 * Normaliza MIME types de vídeos vindos de iPhone (.MOV / video/quicktime) ou sem MIME
 * para garantir reprodução inline nativa no WhatsApp Android, iOS e Web.
 */
export function normalizeOutgoingVideoMime(mimetype, fileName = '') {
    const raw = String(mimetype || '').trim().toLowerCase();
    const lowerName = String(fileName || '').trim().toLowerCase();
    if (!raw || raw === 'application/octet-stream' || raw === 'video/quicktime' || !raw.startsWith('video/')) {
        if (raw === 'video/webm' || lowerName.endsWith('.webm')) return 'video/webm';
        if (raw === 'video/3gpp' || lowerName.endsWith('.3gp')) return 'video/3gpp';
        return 'video/mp4';
    }
    return raw;
}

/**
 * Define o timeout de envio no QueueProcessor por tipo de mensagem.
 * Vídeos móveis grandes (até 150MB) precisam de margem maior de upload ao CDN do WhatsApp.
 */
export function resolveOutboxSendTimeoutMs(msg = {}) {
    const msgType = String(msg?.message_type || 'text').toLowerCase();
    if (msgType === 'text') return 15000;
    const explicitType = String(msg?.options?.messageType || '').toLowerCase();
    const mime = String(msg?.options?.mimetype || '').toLowerCase();
    const rawUrl = String(msg?.media_url || '');
    const isVideo =
        msgType === 'video' ||
        explicitType === 'video' ||
        mime.startsWith('video/') ||
        /^data:video\//i.test(rawUrl) ||
        /\.(mp4|3gp|mov|webm|avi|m4v|mkv)(\?|$)/i.test(rawUrl);
    return isVideo ? 180000 : 60000;
}

export function buildWhatsAppMessage({
    messageType = 'text',
    text = '',
    caption = '',
    mediaUrl = null,
    mimetype = null,
    fileName = null,
    responseType = 'STANDARD',
    ptt = false,
    ptv = false,
    viewOnce = false,
    forceDocument = false
}) {
    const finalCaption = caption || text || '';
    const parsedMedia = unwrapAndParseMediaInput(mediaUrl);
    const hasMedia = parsedMedia.isBuffer || Boolean(parsedMedia.url);
    const effectiveMime = mimetype || parsedMedia.inferredMime || null;
    const mediaSource = parsedMedia.isBuffer ? parsedMedia.buffer : { url: parsedMedia.url };

    // ==========================================
    // 1. TIPO TUTORIAL (Vídeo + Caption + gifPlayback)
    // ==========================================
    if (responseType === 'TUTORIAL') {
        if (!hasMedia) {
            throw new Error('Resposta pronta do tipo TUTORIAL precisa possuir uma URL de vídeo válida.');
        }

        return {
            video: mediaSource,
            caption: finalCaption,
            mimetype: effectiveMime || 'video/mp4',
            gifPlayback: true
        };
    }

    // ==========================================
    // 2. MENSAGEM DE TEXTO SIMPLES
    // ==========================================
    if (!hasMedia) {
        return {
            text: finalCaption
        };
    }

    // ==========================================
    // 3. MÍDIA STANDARD (Convencional ou Data URI Buffer)
    // ==========================================
    let pathname = '';
    if (!parsedMedia.isBuffer && parsedMedia.url) {
        try {
            pathname = new URL(parsedMedia.url).pathname;
        } catch {
            pathname = parsedMedia.url || '';
        }
    }

    const lowerMime = String(effectiveMime || '').toLowerCase();
    const isImage =
        messageType === 'image' ||
        lowerMime.startsWith('image/') ||
        Boolean(pathname.match(/\.(jpeg|jpg|gif|png|webp)$/i));
    const isVideo =
        messageType === 'video' ||
        lowerMime.startsWith('video/') ||
        Boolean(pathname.match(VIDEO_EXTENSIONS_RE));
    const isAudio =
        messageType === 'audio' ||
        lowerMime.startsWith('audio/') ||
        Boolean(pathname.match(/\.(mp3|ogg|wav|m4a|aac)$/i)) ||
        (!parsedMedia.isBuffer && Boolean(parsedMedia.url && parsedMedia.url.includes('audio')));

    let cleanFileName = fileName || (pathname ? pathname.split('/').pop()?.split('?')[0] : '') || '';
    if (cleanFileName.includes('_')) {
        const parts = cleanFileName.split('_');
        if (parts.length > 1 && /^\d+$/.test(parts[0])) {
            cleanFileName = parts.slice(1).join('_');
        }
    }

    const getMimeTypeFromFileName = (fName) => {
        const ext = fName.split('.').pop()?.toLowerCase();
        switch (ext) {
            case 'pdf': return 'application/pdf';
            case 'doc': return 'application/msword';
            case 'docx': return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
            case 'xls': return 'application/vnd.ms-excel';
            case 'xlsx': return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            case 'ppt': return 'application/vnd.ms-powerpoint';
            case 'pptx': return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
            case 'txt': return 'text/plain';
            case 'csv': return 'text/csv';
            case 'zip': return 'application/zip';
            case 'rar': return 'application/x-rar-compressed';
            case 'png': return 'image/png';
            case 'jpg':
            case 'jpeg': return 'image/jpeg';
            case 'gif': return 'image/gif';
            case 'webp': return 'image/webp';
            case 'mp3': return 'audio/mpeg';
            case 'ogg': return 'audio/ogg';
            case 'wav': return 'audio/wav';
            case 'mp4':
            case 'mov':
            case 'm4v':
            case 'mkv':
            case 'avi':
                return 'video/mp4';
            case 'webm': return 'video/webm';
            case '3gp': return 'video/3gpp';
            default: return effectiveMime || 'application/octet-stream';
        }
    };

    const mediaPayload = {};

    if (forceDocument) {
        mediaPayload.document = mediaSource;
        if (isVideo) mediaPayload.mimetype = effectiveMime || 'video/mp4';
        else if (isImage) mediaPayload.mimetype = effectiveMime || 'image/jpeg';
        else if (isAudio) mediaPayload.mimetype = effectiveMime || 'audio/ogg';
        else mediaPayload.mimetype = effectiveMime || getMimeTypeFromFileName(cleanFileName);

        const inferredExt = inferExtensionFromMime(mediaPayload.mimetype);
        mediaPayload.fileName =
            cleanFileName ||
            (isVideo ? 'video.mp4' : isImage ? `image.${inferredExt === 'bin' ? 'jpg' : inferredExt}` : isAudio ? 'audio.ogg' : `documento.${inferredExt}`);
    } else if (isImage) {
        mediaPayload.image = mediaSource;
        mediaPayload.mimetype = effectiveMime || 'image/jpeg';
        if (viewOnce) mediaPayload.viewOnce = true;
    } else if (isVideo) {
        mediaPayload.video = mediaSource;
        mediaPayload.mimetype = normalizeOutgoingVideoMime(effectiveMime, cleanFileName);
        if (ptv) {
            mediaPayload.ptv = true;
        } else {
            mediaPayload.gifPlayback = false;
        }
        if (viewOnce) mediaPayload.viewOnce = true;
    } else if (isAudio) {
        mediaPayload.audio = mediaSource;
        mediaPayload.mimetype = effectiveMime || 'audio/ogg; codecs=opus';
        mediaPayload.ptt =
            ptt ||
            (!parsedMedia.isBuffer &&
                Boolean(parsedMedia.url && (parsedMedia.url.includes('ptt') || parsedMedia.url.includes('audio'))));
        if (viewOnce) mediaPayload.viewOnce = true;
    } else {
        mediaPayload.document = mediaSource;
        mediaPayload.mimetype = effectiveMime || getMimeTypeFromFileName(cleanFileName);
        const ext = inferExtensionFromMime(mediaPayload.mimetype);
        mediaPayload.fileName = cleanFileName || (ext !== 'bin' ? `documento.${ext}` : 'documento');
    }

    if (finalCaption && !ptv) {
        mediaPayload.caption = finalCaption;
    }

    return mediaPayload;
}
