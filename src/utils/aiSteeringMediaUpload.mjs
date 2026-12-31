export const AI_STEERING_STORAGE_BUCKET = 'chat_media';
export const MAX_AI_STEERING_ATTACHMENTS = 5;
export const INLINE_BASE64_MAX_BYTES = 15 * 1024 * 1024;

const EXT_TO_MIME = {
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  mp3: 'audio/mpeg',
  mpeg: 'audio/mpeg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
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
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov'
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
    if (ext === 'webm' && hint === 'video') return 'video/webm';
    return EXT_TO_MIME[ext];
  }

  if (hint === 'audio') return 'audio/webm';
  if (hint === 'image') return 'image/png';
  if (hint === 'video') return 'video/mp4';
  return 'application/octet-stream';
}

/**
 * Classifica com precisão um arquivo/anexo multimodal em `'audio' | 'image' | 'video' | 'document'`.
 */
export function inferSteeringMediaCategory(fileOrMeta = {}, mediaTypeHint = '') {
  const rawType = String(fileOrMeta?.type || fileOrMeta?.mimeType || '').trim();
  const rawName = String(fileOrMeta?.name || fileOrMeta?.fileName || '').trim();
  const hint = String(mediaTypeHint || fileOrMeta?.mediaType || '').trim().toLowerCase();

  if (hint === 'audio' || hint === 'image' || hint === 'video' || hint === 'document') {
    return hint;
  }

  const normalizedMime = normalizeSteeringMimeType(rawType, rawName);
  if (normalizedMime.startsWith('audio/')) return 'audio';
  if (normalizedMime.startsWith('image/')) return 'image';
  if (normalizedMime.startsWith('video/')) return 'video';

  const ext = extractExtension(rawName);
  if (['mp3', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'wav'].includes(ext)) return 'audio';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'].includes(ext)) return 'image';
  if (['mp4', 'mov', 'm4v', 'avi', 'mkv'].includes(ext)) return 'video';
  return 'document';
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
  maxInlineBase64Bytes = INLINE_BASE64_MAX_BYTES,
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

  // Tier 3: Fallback inline Base64 para arquivos <= 15MB (jamais bloqueia com window.alert!)
  const byteSize = Number(file.size || 0);
  if (Number.isFinite(byteSize) && byteSize > maxInlineBase64Bytes) {
    errors.push(
      `inline_base64: arquivo (${formatAttachmentSizeLabel(byteSize)}) excede o limite de ${formatAttachmentSizeLabel(maxInlineBase64Bytes)} para fallback inline`
    );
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

let shelfIdSeq = 0;
function nextSteeringShelfId(prefix = 'att') {
  shelfIdSeq += 1;
  return `${prefix}_${Date.now()}_${shelfIdSeq}`;
}

/**
 * Cria o estado inicial 100% desacoplado da prateleira multimodal de `Conversar com IA`:
 * - `voice`: Slot dedicado para o Áudio do Técnico (gravado ou anexado);
 * - `visuals`: Lista independente de Prints, Fotos, Vídeos (.mp4/.webm/.mov) e Documentos (.pdf/.docx/.xlsx).
 */
export function createDecoupledSteeringShelfState() {
  return {
    voice: null,
    visuals: []
  };
}

/**
 * Lista todos os anexos ativos da prateleira (Voz primeiro, seguida das Mídias Visuais/Documentos).
 */
export function listAllSteeringShelfItems(state = createDecoupledSteeringShelfState()) {
  const safeState = state && typeof state === 'object' ? state : createDecoupledSteeringShelfState();
  const list = [];
  if (safeState.voice) list.push(safeState.voice);
  if (Array.isArray(safeState.visuals)) {
    for (const item of safeState.visuals) {
      if (item) list.push(item);
    }
  }
  return list;
}

/**
 * Define ou substitui o Slot de Voz (`Áudio do Técnico`) revogando apenas o blob de voz anterior,
 * preservando 100% das imagens, prints, vídeos e documentos em `state.visuals`!
 */
export function setSteeringShelfVoiceTrack(
  state = createDecoupledSteeringShelfState(),
  audioFile,
  { urlApi = globalThis.URL, id = '' } = {}
) {
  const safeState = state && typeof state === 'object' ? state : createDecoupledSteeringShelfState();
  const visuals = Array.isArray(safeState.visuals) ? [...safeState.visuals] : [];
  if (!audioFile) return { voice: safeState.voice || null, visuals };

  const prevVoiceUrl = safeState.voice?.previewUrl || null;
  const previewUrl = createObjectPreviewUrl(audioFile, prevVoiceUrl, urlApi);
  const fileName = String(audioFile.name || `audio_crm_${Date.now()}.webm`).trim();
  const mimeType = normalizeSteeringMimeType(audioFile.type || '', fileName, 'audio');

  return {
    voice: {
      id: id || nextSteeringShelfId('voice'),
      file: audioFile,
      fileName,
      size: Number(audioFile.size || 0),
      mediaType: 'audio',
      mimeType,
      previewUrl,
      slot: 'voice'
    },
    visuals
  };
}

/**
 * Remove apenas o Slot de Voz (`Áudio do Técnico`), mantendo todos os prints, vídeos e documentos intactos.
 */
export function clearSteeringShelfVoiceTrack(
  state = createDecoupledSteeringShelfState(),
  { urlApi = globalThis.URL } = {}
) {
  const safeState = state && typeof state === 'object' ? state : createDecoupledSteeringShelfState();
  if (safeState.voice?.previewUrl) {
    revokeObjectPreviewUrl(safeState.voice.previewUrl, urlApi);
  }
  return {
    voice: null,
    visuals: Array.isArray(safeState.visuals) ? [...safeState.visuals] : []
  };
}

/**
 * Anexa múltiplos arquivos na grade visual/documental (ou roteia áudio para o Slot de Voz) sem sobrescrever
 * os anexos existentes, respeitando o limite máximo de `maxAttachments` (5 por orientação).
 */
export function appendSteeringShelfVisualFiles(
  state = createDecoupledSteeringShelfState(),
  files = [],
  {
    urlApi = globalThis.URL,
    maxAttachments = MAX_AI_STEERING_ATTACHMENTS,
    explicitMediaType = ''
  } = {}
) {
  let current = state && typeof state === 'object'
    ? {
        voice: state.voice || null,
        visuals: Array.isArray(state.visuals) ? [...state.visuals] : []
      }
    : createDecoupledSteeringShelfState();

  const incoming = Array.isArray(files) ? files.filter(Boolean) : Array.from(files || []).filter(Boolean);
  let addedCount = 0;
  let skippedOverflowCount = 0;

  for (let i = 0; i < incoming.length; i += 1) {
    const file = incoming[i];
    const detectedCategory = inferSteeringMediaCategory(file, explicitMediaType);

    if (detectedCategory === 'audio') {
      // Substituir voz existente não aumenta o total; se ainda não há voz, verifica limite total
      const currentTotal = (current.voice ? 1 : 0) + current.visuals.length;
      if (!current.voice && currentTotal >= maxAttachments) {
        skippedOverflowCount += 1;
        continue;
      }
      current = setSteeringShelfVoiceTrack(current, file, { urlApi });
      addedCount += 1;
      continue;
    }

    const currentTotal = (current.voice ? 1 : 0) + current.visuals.length;
    if (currentTotal >= maxAttachments) {
      skippedOverflowCount += 1;
      continue;
    }

    const rawName = String(file.name || '').trim();
    const defaultExt = detectedCategory === 'image' ? 'png' : detectedCategory === 'video' ? 'mp4' : 'pdf';
    const fileName = rawName || `anexo_${Date.now()}_${i + 1}.${defaultExt}`;
    const mimeType = normalizeSteeringMimeType(file.type || '', fileName, detectedCategory);
    const previewUrl = createObjectPreviewUrl(file, null, urlApi);

    current.visuals.push({
      id: nextSteeringShelfId('media'),
      file,
      fileName,
      size: Number(file.size || 0),
      mediaType: detectedCategory,
      mimeType,
      previewUrl,
      slot: 'visual'
    });
    addedCount += 1;
  }

  return {
    nextState: current,
    addedCount,
    skippedOverflowCount
  };
}

/**
 * Remove um único card da Grade de Mídias Visuais/Arquivos pelo seu `id`, preservando o áudio e os demais cards.
 */
export function removeSteeringShelfVisualItem(
  state = createDecoupledSteeringShelfState(),
  itemId,
  { urlApi = globalThis.URL } = {}
) {
  const safeState = state && typeof state === 'object' ? state : createDecoupledSteeringShelfState();
  const nextVisuals = [];
  for (const item of Array.isArray(safeState.visuals) ? safeState.visuals : []) {
    if (item && item.id === itemId) {
      revokeObjectPreviewUrl(item.previewUrl, urlApi);
    } else if (item) {
      nextVisuals.push(item);
    }
  }
  return {
    voice: safeState.voice || null,
    visuals: nextVisuals
  };
}

/**
 * Limpa toda a prateleira multimodal (voz + mídias visuais) revogando todos os Object URLs ativos.
 */
export function clearAllSteeringShelfItems(
  state = createDecoupledSteeringShelfState(),
  { urlApi = globalThis.URL } = {}
) {
  const safeState = state && typeof state === 'object' ? state : createDecoupledSteeringShelfState();
  if (safeState.voice?.previewUrl) {
    revokeObjectPreviewUrl(safeState.voice.previewUrl, urlApi);
  }
  if (Array.isArray(safeState.visuals)) {
    for (const item of safeState.visuals) {
      if (item?.previewUrl) {
        revokeObjectPreviewUrl(item.previewUrl, urlApi);
      }
    }
  }
  return createDecoupledSteeringShelfState();
}

/**
 * Executa upload multimodal em lote (até 5 anexos simultâneos: áudio + imagens/prints + vídeos + documentos)
 * no bucket `chat_media` (`supabase` -> `masterSupabase` -> fallback `inline_base64` <= 15MB),
 * retornando `attachments` completo para `POST /api/v1/crm-copilot/interact`,
 * `noteAttachmentsMetadata` limpo (sem Base64) para `contact_notes.media_metadata.attachments`,
 * e `primary` para retrocompatibilidade 100% com os campos singulares de `crm-copilot.js`.
 */
export async function uploadMultipleSteeringMediaFiles({
  items = [],
  chatId = '',
  tenantId = '',
  mode = 'ai_steering',
  primaryClient = null,
  fallbackClient = null,
  bucket = AI_STEERING_STORAGE_BUCKET,
  maxAttachments = MAX_AI_STEERING_ATTACHMENTS,
  maxInlineBase64Bytes = INLINE_BASE64_MAX_BYTES,
  nowMs = Date.now()
} = {}) {
  const rawList = Array.isArray(items) ? items.filter(Boolean).slice(0, maxAttachments) : [];
  if (rawList.length === 0) {
    return {
      ok: true,
      results: [],
      attachments: [],
      noteAttachmentsMetadata: [],
      primary: {
        mediaUrl: null,
        mediaBase64: null,
        mediaMimeType: null,
        mediaType: null,
        fileName: null,
        size: null
      },
      primaryPublicAttachment: null,
      failedItems: []
    };
  }

  const results = [];
  const attachments = [];
  const noteAttachmentsMetadata = [];
  const failedItems = [];

  for (let idx = 0; idx < rawList.length; idx += 1) {
    const entry = rawList[idx];
    const file = entry?.file && (typeof entry.file.arrayBuffer === 'function' || 'size' in entry.file)
      ? entry.file
      : entry;
    const explicitType = entry?.mediaType || '';
    const mediaType = inferSteeringMediaCategory(file, explicitType);
    const fileName = String(entry?.fileName || file?.name || `anexo_${nowMs}_${idx + 1}`).trim();
    const size = Number(entry?.size ?? file?.size ?? 0);

    // Offset determinístico de milissegundo + índice evita qualquer colisão quando vários prints `image.png` são colados juntos
    const itemNowMs = Number(nowMs) + idx;
    const uploadRes = await uploadAiSteeringOrNoteMedia({
      file,
      chatId,
      tenantId,
      mode,
      mediaTypeHint: mediaType,
      primaryClient,
      fallbackClient,
      bucket,
      maxInlineBase64Bytes,
      nowMs: itemNowMs
    });

    const enrichedRes = {
      ...uploadRes,
      mediaType,
      fileName,
      size
    };
    results.push(enrichedRes);

    if (uploadRes.ok) {
      attachments.push({
        mediaUrl: uploadRes.publicUrl || null,
        mediaBase64: uploadRes.mediaBase64 || null,
        mediaMimeType: uploadRes.mediaMimeType || null,
        mediaType,
        fileName,
        size,
        tier: uploadRes.tier
      });
      noteAttachmentsMetadata.push({
        mediaUrl: uploadRes.publicUrl || null,
        mediaMimeType: uploadRes.mediaMimeType || null,
        mediaType,
        fileName,
        size
      });
    } else {
      failedItems.push({
        fileName,
        errors: uploadRes.errors
      });
    }
  }

  const primaryItem = attachments.find((a) => a.mediaType === 'audio') || attachments[0] || null;
  const primaryPublicAttachment = attachments.find((a) => typeof a.mediaUrl === 'string' && /^https?:\/\//i.test(a.mediaUrl)) || null;

  return {
    ok: attachments.length > 0 && failedItems.length === 0,
    results,
    attachments,
    noteAttachmentsMetadata,
    primary: primaryItem
      ? {
          mediaUrl: primaryItem.mediaUrl,
          mediaBase64: primaryItem.mediaBase64,
          mediaMimeType: primaryItem.mediaMimeType,
          mediaType: primaryItem.mediaType,
          fileName: primaryItem.fileName,
          size: primaryItem.size
        }
      : {
          mediaUrl: null,
          mediaBase64: null,
          mediaMimeType: null,
          mediaType: null,
          fileName: null,
          size: null
        },
    primaryPublicAttachment,
    failedItems
  };
}

/**
 * Normaliza o relatório `knowledge_learning` retornado pelo Copiloto CRM (`POST /api/v1/crm-copilot/interact`)
 * para exibição no `MessageBubble.tsx`:
 * - Retorna `null` imediatamente quando `learned === false` (ou `is_learned === false`), evitando falso-positivo
 *   em orientações triviais ("diga bom dia"), consultas internas de CRM ou quando `autoLearnRag === false`;
 * - Suporta chaves `camelCase` e `snake_case`;
 * - Quebra `stepByStepPreview` delimitado por `' | '` em múltiplas linhas (`\n`) para exibir cada Passo em sua linha;
 * - Classifica `badgeKind` entre `'reusable_audio_approved'`, `'internal_audio_to_steps'` e `'text_steps_only'`.
 */
export function normalizeKnowledgeLearningForDisplay(rawKl) {
  if (!rawKl || typeof rawKl !== 'object') return null;

  const explicitLearned =
    typeof rawKl.learned === 'boolean'
      ? rawKl.learned
      : typeof rawKl.is_learned === 'boolean'
        ? rawKl.is_learned
        : null;

  if (explicitLearned === false) {
    return null;
  }

  const problemTitle = String(rawKl.problemTitle ?? rawKl.problem_title ?? '').trim();

  const rawProblemScore = rawKl.problemSolutionScore ?? rawKl.problem_solution_score;
  const problemScore =
    rawProblemScore !== null &&
    rawProblemScore !== undefined &&
    rawProblemScore !== '' &&
    Number.isFinite(Number(rawProblemScore))
      ? Math.max(0, Math.min(100, Math.round(Number(rawProblemScore))))
      : null;

  const rawAudioScore = rawKl.audioQualityScore ?? rawKl.audio_quality_score;
  const audioScore =
    rawAudioScore !== null &&
    rawAudioScore !== undefined &&
    rawAudioScore !== '' &&
    Number.isFinite(Number(rawAudioScore))
      ? Math.max(0, Math.min(100, Math.round(Number(rawAudioScore))))
      : null;

  const rawAudioApproved = rawKl.audioReusableApproved ?? rawKl.audio_reusable_approved;
  const audioApproved =
    typeof rawAudioApproved === 'boolean'
      ? rawAudioApproved
      : rawAudioApproved === 'true' || rawAudioApproved === 1;

  const audioReason = String(rawKl.audioStatusReason ?? rawKl.audio_status_reason ?? '').trim();

  const rawSteps = rawKl.stepByStepPreview ?? rawKl.step_by_step_preview ?? '';
  const stepsLines = (Array.isArray(rawSteps) ? rawSteps : String(rawSteps || '').split(/\r?\n/))
    .flatMap((line) => String(line || '').split(/\s*\|\s*/))
    .map((s) => s.trim())
    .filter(Boolean);
  const stepsText = stepsLines.join('\n');

  const inferredLearned =
    explicitLearned === true ||
    Boolean(problemTitle || stepsText || (problemScore !== null && problemScore > 0));

  if (!inferredLearned) {
    return null;
  }

  const isNoAudioAttachedReason =
    !audioReason ||
    /^(?:nenhum\s+[áa]udio\s+anexado|sem\s+[áa]udio|regra\s+registrada\s+diretamente\s+em\s+texto)/i.test(
      audioReason
    );

  const hasEvaluatedAudio =
    audioApproved ||
    (audioScore !== null && audioScore > 0) ||
    (audioScore !== null && !isNoAudioAttachedReason);

  const badgeKind = audioApproved
    ? 'reusable_audio_approved'
    : hasEvaluatedAudio
      ? 'internal_audio_to_steps'
      : 'text_steps_only';

  return {
    learned: true,
    problemTitle,
    problemScore,
    audioScore,
    audioApproved,
    audioReason,
    stepsText,
    badgeKind,
    badgeVariant: badgeKind
  };
}
