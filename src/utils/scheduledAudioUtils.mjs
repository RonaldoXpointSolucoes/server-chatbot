/**
 * Utilitários de Sessão Estável, Gravação de Voz (WebM Opus -> RFC 7845 Ogg Opus / WAV)
 * e Composição de Mensagens Agendadas (Texto, Áudio PTT ou Texto + Áudio).
 */

/**
 * Calcula a chave determinística de sessão do modal de agendamento.
 * Enquanto o modal permanecer aberto no mesmo modo ('create' ou 'edit:<id>'),
 * re-renderizações do ChatDashboard NÃO devem resetar o texto digitado nem o áudio gravado.
 */
export function computeScheduleModalSessionKey({ isOpen, editingItemId = null } = {}) {
  if (!isOpen) return null;
  return editingItemId ? `edit:${String(editingItemId)}` : 'create';
}

export function shouldInitializeScheduleModalSession(prevSessionKey, nextSessionKey) {
  if (!nextSessionKey) return false;
  return prevSessionKey !== nextSessionKey;
}

export function formatAudioDurationMmSs(totalSeconds = 0) {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function isPttVoiceSchedule({ mediaType, mediaName, mediaUrl } = {}) {
  const type = String(mediaType || '').trim().toLowerCase();
  if (type === 'audio' || type === 'ptt') return true;
  const ref = `${mediaName || ''} ${mediaUrl || ''}`.toLowerCase();
  return /\bptt\b|scheduled_ptt|\.(ogg|opus|mp3|wav|m4a|aac)(\?|$)/i.test(ref);
}

export function formatScheduledItemPreview(item = {}) {
  const text = String(item?.message_text || '').trim();
  const hasMedia = Boolean(item?.media_type || item?.media_url);
  const mediaType = String(item?.media_type || '').trim().toLowerCase();

  if (mediaType === 'audio' || isPttVoiceSchedule({ mediaType, mediaName: item?.media_name, mediaUrl: item?.media_url })) {
    if (text) {
      return `🎙️ Áudio + “${text}”`;
    }
    return '🎙️ Mensagem de voz gravada (Áudio)';
  }

  if (hasMedia && !text) {
    const labelMap = {
      image: '🖼️ Imagem agendada',
      video: '🎬 Vídeo agendado',
      document: '📄 Documento agendado'
    };
    return labelMap[mediaType] || '📎 Anexo agendado';
  }

  if (hasMedia && text) {
    return `📎 Anexo + “${text}”`;
  }

  return `“${text}”`;
}

/**
 * Monta os payloads para `public.scheduled_messages`.
 * Como o protocolo nativo do WhatsApp (`AudioMessage` / `ptt: true`) NÃO exibe legenda (`caption`)
 * dentro de notas de voz, quando o operador agenda TEXTO + ÁUDIO simultaneamente na criação,
 * geramos 2 registros coordenados:
 *  1) Mensagem de texto no horário exato T
 *  2) Mensagem de voz PTT em T + 2s (entrega natural humana, compatível com browser e SnoozeManager 24/7).
 */
export function buildScheduledSubmissionPayloads({
  tenantId,
  instanceId = null,
  instanceName = null,
  conversationId,
  contactId,
  contactName,
  contactPhone,
  chatJid,
  messageText = '',
  media = null,
  scheduledAtIso,
  businessHoursOnly = true,
  createdBy = 'Operador',
  appointmentId = null,
  isEditing = false,
  nowIso = new Date().toISOString()
}) {
  const cleanText = String(messageText || '').trim();
  const hasMedia = Boolean(media && media.url);
  const mediaType = hasMedia ? String(media.type || 'document').trim().toLowerCase() : null;
  const isAudio = hasMedia && (mediaType === 'audio' || mediaType === 'ptt');

  const buildBase = (overrides = {}) => ({
    tenant_id: tenantId,
    instance_id: instanceId,
    instance_name: instanceName,
    conversation_id: conversationId,
    contact_id: contactId,
    contact_name: contactName,
    contact_phone: contactPhone,
    chat_jid: chatJid,
    message_text: '',
    media_url: null,
    media_type: null,
    media_name: null,
    scheduled_at: scheduledAtIso,
    business_hours_only: Boolean(businessHoursOnly),
    status: 'pending',
    created_by: createdBy,
    appointment_id: appointmentId,
    updated_at: nowIso,
    ...overrides
  });

  if (!isEditing && isAudio && cleanText.length > 0) {
    const baseMs = new Date(scheduledAtIso).getTime();
    const audioIso = Number.isFinite(baseMs)
      ? new Date(baseMs + 2000).toISOString()
      : scheduledAtIso;

    return [
      buildBase({
        message_text: cleanText,
        media_url: null,
        media_type: null,
        media_name: null,
        scheduled_at: scheduledAtIso
      }),
      buildBase({
        message_text: '',
        media_url: media.url,
        media_type: 'audio',
        media_name: media.name || `scheduled_ptt_audio_${Date.now()}.ogg`,
        scheduled_at: audioIso,
        appointment_id: null
      })
    ];
  }

  return [
    buildBase({
      message_text: cleanText,
      media_url: hasMedia ? media.url : null,
      media_type: isAudio ? 'audio' : mediaType,
      media_name: hasMedia ? (media.name || (isAudio ? `scheduled_ptt_audio_${Date.now()}.ogg` : 'anexo')) : null
    })
  ];
}

// ============================================================================
// RFC 3533 / RFC 7845 Ogg Opus Remuxer (Zero-Dependency Browser & Node)
// ============================================================================

const OGG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = (i << 24) >>> 0;
    for (let bit = 0; bit < 8; bit++) {
      r = (r & 0x80000000) !== 0 ? (((r << 1) ^ 0x04c11db7) >>> 0) : ((r << 1) >>> 0);
    }
    table[i] = r >>> 0;
  }
  return table;
})();

export function computeOggCrc32(pageBytes) {
  let crc = 0;
  for (let i = 0; i < pageBytes.length; i++) {
    const b = i >= 22 && i <= 25 ? 0 : pageBytes[i];
    crc = (((crc << 8) >>> 0) ^ OGG_CRC_TABLE[((crc >>> 24) ^ b) & 0xff]) >>> 0;
  }
  return crc >>> 0;
}

/**
 * Calcula a quantidade exata de amostras a 48 kHz em um pacote Opus conforme RFC 6716 Seção 3.1.
 */
export function opusPacketGetNumSamples(packet) {
  if (!packet || packet.length === 0) return 960;
  const toc = packet[0];
  const config = (toc >> 3) & 0x1f;
  let frameSamples = 960;

  if (config < 12) {
    // SILK NB / MB / WB: 10, 20, 40, 60 ms
    frameSamples = [480, 960, 1920, 2880][config & 3];
  } else if (config < 16) {
    // Hybrid SWB / FB: 10, 20 ms
    frameSamples = [480, 960][config & 1];
  } else {
    // CELT NB / WB / SWB / FB: 2.5, 5, 10, 20 ms
    frameSamples = [120, 240, 480, 960][config & 3];
  }

  const countCode = toc & 0x03;
  let frameCount = 1;
  if (countCode === 0) {
    frameCount = 1;
  } else if (countCode === 1 || countCode === 2) {
    frameCount = 2;
  } else if (packet.length >= 2) {
    frameCount = packet[1] & 0x3f;
  }

  return Math.max(120, frameSamples * Math.max(1, frameCount));
}

function buildOggPage({ headerType = 0, granulePosition = 0n, serialNumber = 0x43425054, pageSequence = 0, packets = [] }) {
  const segmentTable = [];
  let totalPayloadBytes = 0;

  for (const pkt of packets) {
    let remaining = pkt.length;
    totalPayloadBytes += remaining;
    while (remaining >= 255) {
      segmentTable.push(255);
      remaining -= 255;
    }
    segmentTable.push(remaining);
  }

  if (segmentTable.length > 255) {
    throw new Error(`Segment table overflow in Ogg page (${segmentTable.length} > 255)`);
  }

  const headerLen = 27 + segmentTable.length;
  const page = new Uint8Array(headerLen + totalPayloadBytes);
  const view = new DataView(page.buffer, page.byteOffset, page.byteLength);

  // "OggS"
  page[0] = 0x4f;
  page[1] = 0x67;
  page[2] = 0x67;
  page[3] = 0x53;
  page[4] = 0x00; // stream_structure_version = 0
  page[5] = headerType & 0xff;

  const gp = BigInt(granulePosition);
  const low32 = Number(gp & 0xffffffffn) >>> 0;
  const high32 = Number((gp >> 32n) & 0xffffffffn) >>> 0;
  view.setUint32(6, low32, true);
  view.setUint32(10, high32, true);
  view.setUint32(14, serialNumber >>> 0, true);
  view.setUint32(18, pageSequence >>> 0, true);
  view.setUint32(22, 0, true); // CRC placeholder
  page[26] = segmentTable.length;

  for (let i = 0; i < segmentTable.length; i++) {
    page[27 + i] = segmentTable[i];
  }

  let writePos = headerLen;
  for (const pkt of packets) {
    page.set(pkt, writePos);
    writePos += pkt.length;
  }

  const crc = computeOggCrc32(page);
  view.setUint32(22, crc, true);
  return page;
}

function buildCanonicalOpusHead({ channels = 1, preSkip = 312, inputSampleRate = 48000 } = {}) {
  const head = new Uint8Array(19);
  const view = new DataView(head.buffer);
  const magic = 'OpusHead';
  for (let i = 0; i < 8; i++) head[i] = magic.charCodeAt(i);
  head[8] = 1; // version 1
  head[9] = Math.max(1, Math.min(2, channels));
  view.setUint16(10, preSkip, true);
  view.setUint32(12, inputSampleRate >>> 0, true);
  view.setInt16(16, 0, true); // output gain 0
  head[18] = 0; // channel mapping family 0
  return head;
}

function buildOpusTags(vendor = 'ChatBoot-PTT') {
  const vendorBytes = new TextEncoder().encode(vendor);
  const tags = new Uint8Array(8 + 4 + vendorBytes.length + 4);
  const view = new DataView(tags.buffer);
  const magic = 'OpusTags';
  for (let i = 0; i < 8; i++) tags[i] = magic.charCodeAt(i);
  view.setUint32(8, vendorBytes.length, true);
  tags.set(vendorBytes, 12);
  view.setUint32(12 + vendorBytes.length, 0, true); // 0 user comments
  return tags;
}

function readEbmlId(bytes, offset) {
  if (offset >= bytes.length) return null;
  const first = bytes[offset];
  if (first === 0) return null;
  let width = 1;
  let mask = 0x80;
  while (width <= 4 && (first & mask) === 0) {
    width++;
    mask >>= 1;
  }
  if (width > 4 || offset + width > bytes.length) return null;
  let id = 0;
  for (let i = 0; i < width; i++) {
    id = (id * 256) + bytes[offset + i];
  }
  return { id, width };
}

function readEbmlVint(bytes, offset, keepMarker = false) {
  if (offset >= bytes.length) return null;
  const first = bytes[offset];
  if (first === 0) return null;
  let width = 1;
  let mask = 0x80;
  while (width <= 8 && (first & mask) === 0) {
    width++;
    mask >>= 1;
  }
  if (width > 8 || offset + width > bytes.length) return null;

  let value = keepMarker ? first : (first & (mask - 1));
  let allOnes = (first & (mask - 1)) === (mask - 1);
  for (let i = 1; i < width; i++) {
    const b = bytes[offset + i];
    if (b !== 0xff) allOnes = false;
    value = (value * 256) + b;
  }
  return { value, width, unknown: !keepMarker && allOnes };
}

function extractFramesFromMatroskaBlock(blockBytes, targetTrackNumber) {
  const trackVint = readEbmlVint(blockBytes, 0, false);
  if (!trackVint) return [];
  if (targetTrackNumber !== null && trackVint.value !== targetTrackNumber) {
    return [];
  }

  let pos = trackVint.width + 2; // skip relative int16 timestamp
  if (pos >= blockBytes.length) return [];
  const flags = blockBytes[pos++];
  const lacing = (flags >> 1) & 0x03;

  if (lacing === 0) {
    return pos <= blockBytes.length ? [blockBytes.subarray(pos)] : [];
  }

  if (pos >= blockBytes.length) return [];
  const numFrames = blockBytes[pos++] + 1;
  const frameSizes = [];

  if (lacing === 1) {
    // Xiph lacing
    let consumed = 0;
    for (let i = 0; i < numFrames - 1; i++) {
      let sz = 0;
      while (pos < blockBytes.length) {
        const b = blockBytes[pos++];
        sz += b;
        if (b < 255) break;
      }
      frameSizes.push(sz);
      consumed += sz;
    }
    const lastSize = Math.max(0, blockBytes.length - pos - consumed);
    frameSizes.push(lastSize);
  } else if (lacing === 3) {
    // Fixed-size lacing
    const remaining = blockBytes.length - pos;
    const each = Math.floor(remaining / numFrames);
    for (let i = 0; i < numFrames; i++) {
      frameSizes.push(i === numFrames - 1 ? remaining - each * (numFrames - 1) : each);
    }
  } else if (lacing === 2) {
    // EBML delta lacing
    const firstVint = readEbmlVint(blockBytes, pos, false);
    if (!firstVint) return [];
    pos += firstVint.width;
    let prevSize = firstVint.value;
    frameSizes.push(prevSize);
    let consumed = prevSize;

    for (let i = 1; i < numFrames - 1; i++) {
      const deltaVint = readEbmlVint(blockBytes, pos, false);
      if (!deltaVint) return [];
      pos += deltaVint.width;
      const bias = Math.pow(2, 7 * deltaVint.width - 1) - 1;
      const signedDelta = deltaVint.value - bias;
      prevSize = prevSize + signedDelta;
      frameSizes.push(prevSize);
      consumed += prevSize;
    }
    frameSizes.push(Math.max(0, blockBytes.length - pos - consumed));
  }

  const frames = [];
  for (const sz of frameSizes) {
    if (sz > 0 && pos + sz <= blockBytes.length) {
      frames.push(blockBytes.subarray(pos, pos + sz));
      pos += sz;
    }
  }
  return frames;
}

const EBML_MASTER_CONTAINERS = new Set([
  0x18538067, // Segment
  0x1654ae6b, // Tracks
  0xae,       // TrackEntry
  0xe1,       // Audio
  0x1f43b675, // Cluster
  0xa0        // BlockGroup
]);

/**
 * Converte sem perdas um container WebM Opus (`audio/webm;codecs=opus` emitido pelo MediaRecorder do Chrome/Edge)
 * em um arquivo nativo RFC 7845 Ogg Opus (`audio/ogg; codecs=opus`) compatível com WhatsApp PTT (iOS, Android e Web).
 */
export function remuxWebmOpusToOgg(webmInput) {
  const bytes = webmInput instanceof Uint8Array
    ? webmInput
    : new Uint8Array(webmInput);

  if (bytes.length >= 4 && bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
    // Já é um container Ogg nativo
    return bytes;
  }

  let opusTrackNumber = null;
  let currentTrackNumber = 1;
  let currentCodecId = '';
  let currentCodecPrivate = null;
  let opusHead = null;
  let channels = 1;
  let sampleRate = 48000;
  const opusPackets = [];

  let offset = 0;
  while (offset < bytes.length) {
    const idInfo = readEbmlId(bytes, offset);
    if (!idInfo) break;
    const sizeInfo = readEbmlVint(bytes, offset + idInfo.width, false);
    if (!sizeInfo) break;

    const contentStart = offset + idInfo.width + sizeInfo.width;
    const { id } = idInfo;

    if (EBML_MASTER_CONTAINERS.has(id)) {
      if (id === 0xae) {
        currentTrackNumber = 1;
        currentCodecId = '';
        currentCodecPrivate = null;
      }
      offset = contentStart;
      continue;
    }

    if (sizeInfo.unknown || contentStart + sizeInfo.value > bytes.length) {
      break;
    }

    const elemBytes = bytes.subarray(contentStart, contentStart + sizeInfo.value);

    if (id === 0xd7) {
      // TrackNumber
      let num = 0;
      for (let i = 0; i < elemBytes.length; i++) num = (num * 256) + elemBytes[i];
      currentTrackNumber = num || 1;
    } else if (id === 0x86) {
      // CodecID
      currentCodecId = new TextDecoder().decode(elemBytes).replace(/\0+$/g, '').trim();
      if (currentCodecId === 'A_OPUS') {
        opusTrackNumber = currentTrackNumber;
        if (currentCodecPrivate && currentCodecPrivate.length >= 19) {
          opusHead = new Uint8Array(currentCodecPrivate);
        }
      }
    } else if (id === 0x63a2) {
      // CodecPrivate (OpusHead)
      currentCodecPrivate = elemBytes;
      if ((currentCodecId === 'A_OPUS' || (elemBytes.length >= 8 && new TextDecoder().decode(elemBytes.subarray(0, 8)) === 'OpusHead'))) {
        opusTrackNumber = currentTrackNumber;
        opusHead = new Uint8Array(elemBytes);
      }
    } else if (id === 0x9f) {
      // Channels
      let ch = 0;
      for (let i = 0; i < elemBytes.length; i++) ch = (ch * 256) + elemBytes[i];
      if (ch >= 1 && ch <= 2) channels = ch;
    } else if (id === 0xb5) {
      // SamplingFrequency (float32 or float64)
      const dv = new DataView(elemBytes.buffer, elemBytes.byteOffset, elemBytes.byteLength);
      if (elemBytes.length === 4) sampleRate = Math.round(dv.getFloat32(0, false)) || 48000;
      else if (elemBytes.length === 8) sampleRate = Math.round(dv.getFloat64(0, false)) || 48000;
    } else if (id === 0xa3 || id === 0xa1) {
      // SimpleBlock or Block
      const frames = extractFramesFromMatroskaBlock(elemBytes, opusTrackNumber);
      for (const f of frames) {
        if (f.length > 0) opusPackets.push(f);
      }
    }

    offset = contentStart + sizeInfo.value;
  }

  if (opusPackets.length === 0) {
    throw new Error('Nenhum pacote de áudio Opus encontrado no container WebM.');
  }

  const finalOpusHead = opusHead && opusHead.length >= 19
    ? opusHead
    : buildCanonicalOpusHead({ channels, preSkip: 312, inputSampleRate: sampleRate });

  const preSkip = new DataView(finalOpusHead.buffer, finalOpusHead.byteOffset, finalOpusHead.byteLength).getUint16(10, true);
  const serialNumber = 0x43425054; // "CBPT"
  const pages = [];
  let pageSeq = 0;

  // Page 0: BOS OpusHead
  pages.push(
    buildOggPage({
      headerType: 0x02,
      granulePosition: 0n,
      serialNumber,
      pageSequence: pageSeq++,
      packets: [finalOpusHead]
    })
  );

  // Page 1: OpusTags
  pages.push(
    buildOggPage({
      headerType: 0x00,
      granulePosition: 0n,
      serialNumber,
      pageSequence: pageSeq++,
      packets: [buildOpusTags('ChatBoot-WhatsApp-PTT')]
    })
  );

  // Audio Data Pages (agrupa até ~25 pacotes / ~500ms por página Ogg respeitando limite de 255 segmentos)
  let cumulativeSamples = BigInt(preSkip);
  let batch = [];
  let batchSegments = 0;

  for (let i = 0; i < opusPackets.length; i++) {
    const pkt = opusPackets[i];
    const pktSegs = Math.floor(pkt.length / 255) + 1;
    if (pktSegs > 255) {
      // Pacote gigante (>64KB): divide ou emite isolado se couber; para voz 48kbps cada pacote tem ~120 bytes (1 seg)
      throw new Error('Pacote Opus excede tamanho de página Ogg simples.');
    }

    if (batch.length > 0 && (batch.length >= 25 || batchSegments + pktSegs > 240)) {
      pages.push(
        buildOggPage({
          headerType: 0x00,
          granulePosition: cumulativeSamples,
          serialNumber,
          pageSequence: pageSeq++,
          packets: batch
        })
      );
      batch = [];
      batchSegments = 0;
    }

    batch.push(pkt);
    batchSegments += pktSegs;
    cumulativeSamples += BigInt(opusPacketGetNumSamples(pkt));
  }

  if (batch.length > 0) {
    pages.push(
      buildOggPage({
        headerType: 0x04, // EOS
        granulePosition: cumulativeSamples,
        serialNumber,
        pageSequence: pageSeq++,
        packets: batch
      })
    );
  }

  let totalLength = 0;
  for (const p of pages) totalLength += p.length;
  const output = new Uint8Array(totalLength);
  let cursor = 0;
  for (const p of pages) {
    output.set(p, cursor);
    cursor += p.length;
  }

  return output;
}

/**
 * Codificador PCM 16-bit Mono RIFF WAVE de contingência universal (caso o navegador não grave em Opus).
 */
export function encodeMonoPcmToWav(float32Samples, sampleRate = 48000) {
  const numSamples = float32Samples.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (pos, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true);  // AudioFormat = 1 (PCM)
  view.setUint16(22, 1, true);  // NumChannels = 1 (Mono)
  view.setUint32(24, sampleRate >>> 0, true);
  view.setUint32(28, (sampleRate * 2) >>> 0, true); // ByteRate
  view.setUint16(32, 2, true);  // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, float32Samples[i] || 0));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}
