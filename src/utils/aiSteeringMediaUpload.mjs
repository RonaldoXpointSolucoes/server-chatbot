export const AI_STEERING_STORAGE_BUCKET = 'chat_media';

const EXT_TO_MIME = {
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  mp3: 'audio/mpeg',
  mpeg: 'audio/mpeg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};

const MIME_TO_EXT = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'application/pdf': 'pdf',
  'video/mp4': 'mp4',
  'video/webm': 'webm'
};

/**
 * Extrai a extensão limpa em minúsculas de um nome de arquivo.
 */
function extractExtension(fileName = '') {
  const cleanName = String(fileName || '').trim();
  const lastDot = cleanName.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === cleanName.length - 1) return '';
  return cleanName
    .slice(lastDot + 1)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Normaliza o MIME type removendo parâmetros de codec (ex.: `audio/webm;codecs=opus` -> `audio/webm`)
 * e inferindo pela extensão quando `rawMime` estiver ausente ou genérico (`application/octet-stream`).
 */
export function normalizeSteeringMimeType(rawMime = '', fileName = '', mediaTypeHint = '') {
  const stripped = String(rawMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();

  const ext = extractExtension(fileName);
  const hint = String(mediaTypeHint || '').trim().toLowerCase();

  if (stripped && stripped !== 'application/octet-stream') {
    if (stripped === 'video/mp4' && (ext === 'm4a' || hint === 'audio')) {
      return 'audio/mp4';
    }
    if (stripped === 'video/webm' && hint === 'audio') {
      return 'audio/webm';
    }
    return stripped;
  }

  if (ext && EXT_TO_MIME[ext]) {
    if (ext === 'mp4' && hint === 'audio') return 'audio/mp4';
    return EXT_TO_MIME[ext];
  }

  if (hint === 'audio') return 'audio/webm';
  if (hint === 'image') return 'image/png';
  if (hint === 'video') return 'video/mp4';
  return 'application/octet-stream';
}

/**
 * Higieniza qualquer segmento de chave do Supabase Storage, eliminando `::`, `:`, `/`, `\`, espaços e símbolos inválidos.
 */
export function sanitizeSteeringObjectSegment(rawSegment = '') {
  const cleaned = String(rawSegment || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'unknown';
}

/**
 * Constrói um caminho seguro e determinístico dentro do bucket `chat_media` sem `::` nem caracteres frágeis.
 */
export function buildSafeSteeringStoragePath({
  tenantId = '',
  chatId = '',
  fileName = '',
  mimeType = '',
  mode = 'ai_steering',
  nowMs = Date.now()
} = {}) {
  const folderPrefix = mode === 'internal_note' ? 'crm_notes' : 'ai_steering';
  const safeTenant = sanitizeSteeringObjectSegment(tenantId || 'tenant');

  // Se chatId for composto `<instanceUuid>::<contactUuid>`, preserva ambos os identificadores de forma limpa sem `:`
  const rawChatStr = String(chatId || '').trim();
  const chatParts = rawChatStr.includes('::')
    ? rawChatStr.split('::').map((p) => sanitizeSteeringObjectSegment(p)).filter(Boolean)
    : [sanitizeSteeringObjectSegment(rawChatStr || 'chat')];
  const safeChatFolder = chatParts.join('__').slice(0, 120) || 'chat';

  const normalizedMime = normalizeSteeringMimeType(mimeType, fileName);
  const ext = extractExtension(fileName) || MIME_TO_EXT[normalizedMime] || 'bin';
  const rawBaseName = String(fileName || '')
    .replace(/\.[^.]+$/, '')
    .slice(0, 48);
  const safeBase = sanitizeSteeringObjectSegment(rawBaseName || `${folderPrefix}_media`);
  const ts = Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Math.floor(Number(nowMs)) : Date.now();

  return `${folderPrefix}/${safeTenant}/${safeChatFolder}/${ts}_${safeBase}.${ext}`;
}

/**
 * Revoga com segurança um Object URL `blob:` anterior para evitar vazamento de memória no navegador.
 */
export function revokeObjectPreviewUrl(previewUrl, urlApi = globalThis.URL) {
  if (!previewUrl || typeof previewUrl !== 'string') return;
  if (!previewUrl.startsWith('blob:')) return;
  if (urlApi && typeof urlApi.revokeObjectURL === 'function') {
    try {
      urlApi.revokeObjectURL(previewUrl);
    } catch {
      // Ignora falhas de revogação em ambientes sem suporte
    }
  }
}

/**
 * Gera um Object URL `blob:` real e reproduzível para preview inline de áudio, imagem ou vídeo,
 * revogando automaticamente qualquer `blob:` anterior.
 */
export function createObjectPreviewUrl(file, previousPreviewUrl = null, urlApi = globalThis.URL) {
  revokeObjectPreviewUrl(previousPreviewUrl, urlApi);
  if (!file) return null;
  if (urlApi && typeof urlApi.createObjectURL === 'function') {
    try {
      return urlApi.createObjectURL(file);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Formata o tamanho de um anexo em B, KB ou MB para exibição legível no preview inline.
 */
export function formatAttachmentSizeLabel(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Converte um `File` ou `Blob` em string Base64 pura (sem prefixo `data:`), compatível com Browser e Node.js.
 */
export async function blobToRawBase64(fileOrBlob) {
  if (!fileOrBlob) return '';
  if (typeof fileOrBlob.arrayBuffer === 'function') {
    const ab = await fileOrBlob.arrayBuffer();
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(ab).toString('base64');
    }
    const bytes = new Uint8Array(ab);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }

  if (typeof FileReader !== 'undefined') {
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const commaIdx = res.indexOf(',');
        resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
      };
      reader.onerror = () => reject(reader.error || new Error('Falha ao ler arquivo em Base64'));
      reader.readAsDataURL(fileOrBlob);
    });
  }

  return '';
}

async function tryUploadWithClient({ client, tierName, bucket, filePath, file, contentType }) {
  if (!client?.storage || typeof client.storage.from !== 'function') {
    return { ok: false, error: 'Cliente Supabase Storage indisponível' };
  }
  try {
    const storageBucket = client.storage.from(bucket);
    const { error } = await storageBucket.upload(filePath, file, {
      contentType,
      upsert: true,
      cacheControl: '3600'
    });
    if (error) {
      return { ok: false, error: error?.message || String(error) };
    }
    const pub = storageBucket.getPublicUrl(filePath);
    const publicUrl = pub?.data?.publicUrl ? String(pub.data.publicUrl).trim() : '';
    if (!publicUrl || !/^https?:\/\//i.test(publicUrl)) {
      return { ok: false, error: 'URL pública inválida retornada pelo Storage' };
    }
    return { ok: true, tier: tierName, publicUrl };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

/**
 * Pipeline resiliente em 3 camadas para upload de mídia em `Conversar com IA` (`ai_steering`) e `Anotação CRM` (`internal_note`):
 * 1) Tier 1: `primaryClient` (`supabase`) no bucket oficial `chat_media` com path sanitizado e `contentType` normalizado;
 * 2) Tier 2: `fallbackClient` (`masterSupabase`) caso `anon`/RLS/JWT falhe no Tier 1;
 * 3) Tier 3: Fallback inline Base64 (`mediaBase64` + `mediaMimeType`, mantendo `publicUrl: null` para não poluir `contact_notes.media_url`)
 *    para que o backend `POST /api/v1/crm-copilot/interact` SEMPRE transcreva o áudio/analise a imagem sem bloquear o operador!
 */
export async function uploadAiSteeringOrNoteMedia({
  file,
  chatId = '',
  tenantId = '',
  mode = 'ai_steering',
  mediaTypeHint = '',
  primaryClient = null,
  fallbackClient = null,
  bucket = AI_STEERING_STORAGE_BUCKET,
  nowMs = Date.now()
} = {}) {
  if (!file) {
    return {
      ok: false,
      tier: 'none',
      bucket,
      filePath: '',
      publicUrl: null,
      mediaBase64: null,
      mediaMimeType: null,
      errors: ['Arquivo não informado']
    };
  }

  const fileName = String(file.name || `media_${nowMs}`).trim();
  const contentType = normalizeSteeringMimeType(file.type || '', fileName, mediaTypeHint);
  const filePath = buildSafeSteeringStoragePath({
    tenantId,
    chatId,
    fileName,
    mimeType: contentType,
    mode,
    nowMs
  });

  const errors = [];

  if (primaryClient) {
    const t1 = await tryUploadWithClient({
      client: primaryClient,
      tierName: 'supabase',
      bucket,
      filePath,
      file,
      contentType
    });
    if (t1.ok) {
      return {
        ok: true,
        tier: 'supabase',
        bucket,
        filePath,
        publicUrl: t1.publicUrl,
        mediaBase64: null,
        mediaMimeType: contentType,
        errors
      };
    }
    errors.push(`supabase: ${t1.error}`);
  }

  if (fallbackClient && fallbackClient !== primaryClient) {
    const t2 = await tryUploadWithClient({
      client: fallbackClient,
      tierName: 'masterSupabase',
      bucket,
      filePath,
      file,
      contentType
    });
    if (t2.ok) {
      return {
        ok: true,
        tier: 'masterSupabase',
        bucket,
        filePath,
        publicUrl: t2.publicUrl,
        mediaBase64: null,
        mediaMimeType: contentType,
        errors
      };
    }
    errors.push(`masterSupabase: ${t2.error}`);
  }

  // Tier 3: Fallback inline Base64 (jamais bloqueia com window.alert!)
  try {
    const mediaBase64 = await blobToRawBase64(file);
    if (mediaBase64) {
      return {
        ok: true,
        tier: 'inline_base64',
        bucket,
        filePath,
        publicUrl: null,
        mediaBase64,
        mediaMimeType: contentType,
        errors
      };
    }
    errors.push('inline_base64: buffer vazio');
  } catch (b64Err) {
    errors.push(`inline_base64: ${b64Err?.message || String(b64Err)}`);
  }

  return {
    ok: false,
    tier: 'failed',
    bucket,
    filePath,
    publicUrl: null,
    mediaBase64: null,
    mediaMimeType: contentType,
    errors
  };
}
