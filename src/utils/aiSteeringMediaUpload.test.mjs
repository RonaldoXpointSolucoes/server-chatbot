import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AI_STEERING_STORAGE_BUCKET,
  MAX_AI_STEERING_ATTACHMENTS,
  INLINE_BASE64_MAX_BYTES,
  normalizeSteeringMimeType,
  inferSteeringMediaCategory,
  sanitizeSteeringObjectSegment,
  buildSafeSteeringStoragePath,
  createObjectPreviewUrl,
  revokeObjectPreviewUrl,
  formatAttachmentSizeLabel,
  uploadAiSteeringOrNoteMedia,
  uploadMultipleSteeringMediaFiles,
  createDecoupledSteeringShelfState,
  setSteeringShelfVoiceTrack,
  appendSteeringShelfVisualFiles,
  removeSteeringShelfVisualItem,
  clearSteeringShelfVoiceTrack,
  listAllSteeringShelfItems,
  normalizeKnowledgeLearningForDisplay
} from './aiSteeringMediaUpload.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

test('AI_STEERING_STORAGE_BUCKET targets the real Supabase Storage bucket chat_media (with underscore)', () => {
  assert.equal(AI_STEERING_STORAGE_BUCKET, 'chat_media');
});

test('normalizeSteeringMimeType strips codec suffixes and infers MIME from file extension when needed', () => {
  assert.equal(
    normalizeSteeringMimeType('audio/webm;codecs=opus', 'audio_crm_17987330296.webm'),
    'audio/webm'
  );
  assert.equal(
    normalizeSteeringMimeType('audio/mp4; codecs="mp4a.40.2"', 'voice.m4a'),
    'audio/mp4'
  );
  assert.equal(normalizeSteeringMimeType('', 'audio_crm_123.webm'), 'audio/webm');
  assert.equal(normalizeSteeringMimeType('application/octet-stream', 'instrucao.ogg'), 'audio/ogg');
  assert.equal(normalizeSteeringMimeType('', 'print_tela.PNG'), 'image/png');
  assert.equal(normalizeSteeringMimeType('', 'cardapio.pdf'), 'application/pdf');
  assert.equal(normalizeSteeringMimeType('video/mp4; codecs="avc1.42E01E"', 'erro_tef.mp4'), 'video/mp4');
  assert.equal(normalizeSteeringMimeType('', 'gravacao_iphone.MOV'), 'video/quicktime');
  assert.equal(normalizeSteeringMimeType('application/octet-stream', 'tela_pdv.mov'), 'video/quicktime');
  assert.equal(normalizeSteeringMimeType('video/webm;codecs=vp9,opus', 'captura.webm'), 'video/webm');
});

test('inferSteeringMediaCategory classifies audio, image, video (.mp4/.webm/.mov) and documents accurately', () => {
  assert.equal(inferSteeringMediaCategory({ type: 'audio/webm;codecs=opus', name: 'voz.webm' }), 'audio');
  assert.equal(inferSteeringMediaCategory({ type: '', name: 'instrucao.m4a' }), 'audio');
  assert.equal(inferSteeringMediaCategory({ type: 'image/png', name: 'paste.png' }), 'image');
  assert.equal(inferSteeringMediaCategory({ type: 'video/mp4', name: 'demonstracao.mp4' }), 'video');
  assert.equal(inferSteeringMediaCategory({ type: '', name: 'iphone_capture.mov' }), 'video');
  assert.equal(inferSteeringMediaCategory({ type: 'video/webm', name: 'screen.webm' }), 'video');
  assert.equal(inferSteeringMediaCategory({ type: 'application/pdf', name: 'manual_paygo.pdf' }), 'document');
  assert.equal(inferSteeringMediaCategory({ type: '', name: 'planilha.xlsx' }), 'document');
});

test('Decoupled attachment shelf helpers: recording/replacing/removing audio NEVER overwrites attached images, videos or documents', () => {
  assert.equal(MAX_AI_STEERING_ATTACHMENTS, 5);
  const revoked = [];
  const mockUrlApi = {
    createObjectURL: (blob) => `blob:https://chat-boot.local/${blob.name || 'unnamed'}`,
    revokeObjectURL: (u) => revoked.push(u)
  };

  const makeFakeFile = (name, type, content = 'abc') => {
    const b = new Blob([Buffer.from(content)], { type });
    Object.defineProperty(b, 'name', { value: name });
    return b;
  };

  let shelf = createDecoupledSteeringShelfState();

  // 1. Técnico cola 2 prints (Ctrl+V sequencial) e anexa 1 vídeo .mov
  const print1 = makeFakeFile('print_erro_1.png', 'image/png');
  const print2 = makeFakeFile('print_erro_2.png', 'image/png');
  const video1 = makeFakeFile('passo_a_passo.mov', 'video/quicktime');

  const step1 = appendSteeringShelfVisualFiles(shelf, [print1], { urlApi: mockUrlApi });
  shelf = step1.nextState;
  assert.equal(step1.addedCount, 1);

  const step2 = appendSteeringShelfVisualFiles(shelf, [print2, video1], { urlApi: mockUrlApi });
  shelf = step2.nextState;
  assert.equal(step2.addedCount, 2);
  assert.equal(shelf.visuals.length, 3);
  assert.equal(shelf.voice, null);

  // 2. Técnico grava Áudio IA -> NÃO pode apagar nenhum dos 3 anexos visuais!
  const voice1 = makeFakeFile('audio_crm_1.webm', 'audio/webm');
  shelf = setSteeringShelfVoiceTrack(shelf, voice1, { urlApi: mockUrlApi });
  assert.ok(shelf.voice, 'Voice slot should hold recorded audio');
  assert.equal(shelf.voice.fileName, 'audio_crm_1.webm');
  assert.equal(shelf.voice.mediaType, 'audio');
  assert.equal(shelf.visuals.length, 3, 'All 3 visual attachments (2 prints + 1 video) MUST remain intact!');
  assert.deepEqual(
    shelf.visuals.map((v) => v.fileName),
    ['print_erro_1.png', 'print_erro_2.png', 'passo_a_passo.mov']
  );

  // 3. Técnico regrava o Áudio IA -> revoga blob do áudio antigo e mantém os 3 visuais intactos!
  const oldVoiceUrl = shelf.voice.previewUrl;
  const voice2 = makeFakeFile('audio_crm_2.webm', 'audio/webm');
  shelf = setSteeringShelfVoiceTrack(shelf, voice2, { urlApi: mockUrlApi });
  assert.equal(shelf.voice.fileName, 'audio_crm_2.webm');
  assert.ok(revoked.includes(oldVoiceUrl), 'Previous voice blob URL must be revoked on re-record');
  assert.equal(shelf.visuals.length, 3, 'Re-recording audio must keep all visual attachments intact');

  // 4. Técnico adiciona 1 PDF + tenta adicionar mais 2 prints (limite total = 5: 1 voz + 4 visuais)
  const pdf1 = makeFakeFile('manual_datadivas.pdf', 'application/pdf');
  const extraPrint = makeFakeFile('print_overflow.png', 'image/png');
  const step4 = appendSteeringShelfVisualFiles(shelf, [pdf1, extraPrint], { urlApi: mockUrlApi });
  shelf = step4.nextState;
  assert.equal(step4.addedCount, 1, 'Only 1 file fits before hitting max 5 total attachments');
  assert.equal(step4.skippedOverflowCount, 1, 'Overflow beyond 5 attachments must be counted and skipped');
  assert.equal(listAllSteeringShelfItems(shelf).length, 5);

  // 5. Remover 1 item visual individual não afeta o áudio nem os outros visuais
  const targetVisualId = shelf.visuals[1].id;
  const targetVisualUrl = shelf.visuals[1].previewUrl;
  shelf = removeSteeringShelfVisualItem(shelf, targetVisualId, { urlApi: mockUrlApi });
  assert.ok(revoked.includes(targetVisualUrl));
  assert.equal(shelf.visuals.length, 3);
  assert.equal(shelf.voice.fileName, 'audio_crm_2.webm');

  // 6. Remover o áudio mantém todos os visuais intactos
  shelf = clearSteeringShelfVoiceTrack(shelf, { urlApi: mockUrlApi });
  assert.equal(shelf.voice, null);
  assert.equal(shelf.visuals.length, 3);
});

test('uploadMultipleSteeringMediaFiles uploads batch of audio + image + video simultaneously and handles inline_base64 <= 15MB fallback cleanly', async () => {
  assert.equal(INLINE_BASE64_MAX_BYTES, 15 * 1024 * 1024);

  const uploadedPaths = [];
  const primaryClient = {
    storage: {
      from(bucket) {
        return {
          async upload(filePath, _file, opts) {
            // Simula sucesso para áudio e imagem, e falha de Storage apenas no vídeo para testar mix Storage + fallback inline
            if (filePath.endsWith('.mov')) {
              return { data: null, error: new Error('Temporary storage timeout on video') };
            }
            uploadedPaths.push({ bucket, filePath, contentType: opts?.contentType });
            return { data: { path: filePath }, error: null };
          },
          getPublicUrl(filePath) {
            return {
              data: {
                publicUrl: `https://yzbxsxabzncdzuxvlppt.supabase.co/storage/v1/object/public/${bucket}/${filePath}`
              }
            };
          }
        };
      }
    }
  };

  const makeFile = (name, type, text) => {
    const b = new Blob([Buffer.from(text)], { type });
    Object.defineProperty(b, 'name', { value: name });
    return b;
  };

  const audioFile = makeFile('audio_tecnico.webm', 'audio/webm;codecs=opus', 'escala-100-porcento-windows');
  const printFile = makeFile('print_escala.png', 'image/png', 'png-binary-data');
  const videoFile = makeFile('demo_escala.mov', '', 'quicktime-video-bytes');

  const batch = await uploadMultipleSteeringMediaFiles({
    items: [audioFile, printFile, videoFile],
    chatId: 'inst-sup::contact-123',
    tenantId: 'tenant-xpoint',
    mode: 'ai_steering',
    primaryClient,
    nowMs: 1798740000000
  });

  assert.equal(batch.ok, true);
  assert.equal(batch.attachments.length, 3);
  assert.equal(batch.failedItems.length, 0);

  // Item 0: Audio (Storage Tier 1)
  assert.equal(batch.attachments[0].mediaType, 'audio');
  assert.equal(batch.attachments[0].mediaMimeType, 'audio/webm');
  assert.ok(batch.attachments[0].mediaUrl.includes('/chat_media/ai_steering/'));
  assert.equal(batch.attachments[0].mediaBase64, null);

  // Item 1: Image (Storage Tier 1)
  assert.equal(batch.attachments[1].mediaType, 'image');
  assert.equal(batch.attachments[1].mediaMimeType, 'image/png');
  assert.ok(batch.attachments[1].mediaUrl.endsWith('.png'));

  // Item 2: Video .mov (Tier 3 inline_base64 fallback <= 15MB)
  assert.equal(batch.attachments[2].mediaType, 'video');
  assert.equal(batch.attachments[2].mediaMimeType, 'video/quicktime');
  assert.equal(batch.attachments[2].mediaUrl, null);
  assert.equal(batch.attachments[2].mediaBase64, Buffer.from('quicktime-video-bytes').toString('base64'));

  // noteAttachmentsMetadata never leaks base64 strings to contact_notes DB
  assert.equal(batch.noteAttachmentsMetadata.length, 3);
  for (const metaItem of batch.noteAttachmentsMetadata) {
    assert.equal('mediaBase64' in metaItem, false, 'noteAttachmentsMetadata must never contain raw base64');
  }

  // Backward-compatible primary fields point to primary item (audio)
  assert.equal(batch.primary.mediaType, 'audio');
  assert.equal(batch.primary.mediaUrl, batch.attachments[0].mediaUrl);
  assert.equal(uploadedPaths.length, 2);
  assert.notEqual(uploadedPaths[0].filePath, uploadedPaths[1].filePath);

  // Oversized file (> 15MB) when Storage is offline must fail inline_base64 cleanly instead of OOM
  const oversizedFakeFile = {
    name: 'video_gigante.mp4',
    type: 'video/mp4',
    size: 16 * 1024 * 1024,
    async arrayBuffer() {
      return new ArrayBuffer(8);
    }
  };
  const offlineRes = await uploadAiSteeringOrNoteMedia({
    file: oversizedFakeFile,
    chatId: 'inst::cid',
    tenantId: 't1',
    mode: 'ai_steering',
    primaryClient: null,
    fallbackClient: null
  });
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.mediaBase64, null);
});

test('buildSafeSteeringStoragePath sanitizes composite <instanceUuid>::<contactUuid> keys and eliminates colons', () => {
  const compositeChatId = 'cc4efe36-f391-4b3d-a24c-ddcd8a293cf6::01f5b7d9-a846-4a9b-92ab-33a8d748b3d7';
  const filePath = buildSafeSteeringStoragePath({
    tenantId: 'tenant-foodnext-01',
    chatId: compositeChatId,
    fileName: 'audio_crm_17987330296.webm',
    mode: 'ai_steering',
    nowMs: 1798733029600
  });

  assert.ok(!filePath.includes('::'), `Expected no '::' in storage path, got: ${filePath}`);
  assert.ok(!filePath.includes(':'), `Expected no ':' in storage path, got: ${filePath}`);
  assert.ok(!filePath.includes(' '), `Expected no spaces in storage path, got: ${filePath}`);
  assert.ok(filePath.startsWith('ai_steering/tenant-foodnext-01/'), `Unexpected prefix: ${filePath}`);
  assert.ok(filePath.endsWith('.webm'), `Expected .webm extension: ${filePath}`);
  assert.equal(sanitizeSteeringObjectSegment('inst::contact/with spaces?x=1'), 'inst_contact_with_spaces_x_1');
});

test('createObjectPreviewUrl creates playable blob URL for audio/image/video and revokes previous blob URL', () => {
  const revoked = [];
  const mockUrlApi = {
    createObjectURL: (blob) => `blob:https://chat-boot-theta.vercel.app/${blob.name || 'audio-1'}`,
    revokeObjectURL: (url) => revoked.push(url)
  };

  const fakeAudio = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/webm' });
  Object.defineProperty(fakeAudio, 'name', { value: 'audio_crm_1.webm' });

  const url1 = createObjectPreviewUrl(fakeAudio, null, mockUrlApi);
  assert.equal(url1, 'blob:https://chat-boot-theta.vercel.app/audio_crm_1.webm');
  assert.notEqual(url1, 'attached');
  assert.deepEqual(revoked, []);

  const url2 = createObjectPreviewUrl(fakeAudio, url1, mockUrlApi);
  assert.equal(url2, 'blob:https://chat-boot-theta.vercel.app/audio_crm_1.webm');
  assert.deepEqual(revoked, [url1]);

  // Non-blob URLs should never be passed to revokeObjectURL
  revokeObjectPreviewUrl('https://cdn.example.com/a.png', mockUrlApi);
  assert.deepEqual(revoked, [url1]);
});

test('formatAttachmentSizeLabel formats byte counts cleanly in B, KB and MB', () => {
  assert.equal(formatAttachmentSizeLabel(512), '512 B');
  assert.equal(formatAttachmentSizeLabel(15360), '15.0 KB');
  assert.equal(formatAttachmentSizeLabel(1572864), '1.5 MB');
});

test('uploadAiSteeringOrNoteMedia Tier 1: uploads to chat_media with normalized contentType and sanitized path', async () => {
  const calls = [];
  const primaryClient = {
    storage: {
      from(bucket) {
        return {
          async upload(filePath, _file, opts) {
            calls.push({ client: 'primary', bucket, filePath, opts });
            return { data: { path: filePath }, error: null };
          },
          getPublicUrl(filePath) {
            return {
              data: {
                publicUrl: `https://yzbxsxabzncdzuxvlppt.supabase.co/storage/v1/object/public/${bucket}/${filePath}`
              }
            };
          }
        };
      }
    }
  };

  const audioBlob = new Blob([Buffer.from('voz-do-operador')], { type: 'audio/webm;codecs=opus' });
  Object.defineProperty(audioBlob, 'name', { value: 'audio_crm_17987330296.webm' });

  const res = await uploadAiSteeringOrNoteMedia({
    file: audioBlob,
    chatId: 'inst-uuid::contact-uuid',
    tenantId: 'tenant-1',
    mode: 'ai_steering',
    primaryClient
  });

  assert.equal(res.ok, true);
  assert.equal(res.tier, 'supabase');
  assert.equal(res.bucket, 'chat_media');
  assert.equal(res.mediaMimeType, 'audio/webm');
  assert.equal(res.mediaBase64, null);
  assert.ok(res.publicUrl.includes('/storage/v1/object/public/chat_media/ai_steering/'));
  assert.ok(!res.filePath.includes('::'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].bucket, 'chat_media');
  assert.equal(calls[0].opts.contentType, 'audio/webm');
});

test('uploadAiSteeringOrNoteMedia Tier 2: falls back to masterSupabase when primary anon client fails RLS/JWT', async () => {
  const attempts = [];
  const primaryClient = {
    storage: {
      from(bucket) {
        return {
          async upload(filePath) {
            attempts.push({ tier: 'primary', bucket, filePath });
            return { data: null, error: new Error('new row violates row-level security policy') };
          },
          getPublicUrl(filePath) {
            return { data: { publicUrl: `https://supa.test/${bucket}/${filePath}` } };
          }
        };
      }
    }
  };

  const fallbackClient = {
    storage: {
      from(bucket) {
        return {
          async upload(filePath, _file, opts) {
            attempts.push({ tier: 'master', bucket, filePath, contentType: opts?.contentType });
            return { data: { path: filePath }, error: null };
          },
          getPublicUrl(filePath) {
            return {
              data: {
                publicUrl: `https://yzbxsxabzncdzuxvlppt.supabase.co/storage/v1/object/public/${bucket}/${filePath}`
              }
            };
          }
        };
      }
    }
  };

  const audioBlob = new Blob([Buffer.from('instrucao-emanuel')], { type: 'audio/webm;codecs=opus' });
  Object.defineProperty(audioBlob, 'name', { value: 'audio_crm_999.webm' });

  const res = await uploadAiSteeringOrNoteMedia({
    file: audioBlob,
    chatId: 'inst-1::contact-2',
    tenantId: 'tenant-1',
    mode: 'ai_steering',
    primaryClient,
    fallbackClient
  });

  assert.equal(res.ok, true);
  assert.equal(res.tier, 'masterSupabase');
  assert.equal(res.bucket, 'chat_media');
  assert.equal(res.mediaBase64, null);
  assert.ok(res.publicUrl.startsWith('https://yzbxsxabzncdzuxvlppt.supabase.co/storage/v1/object/public/chat_media/'));
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].tier, 'primary');
  assert.equal(attempts[1].tier, 'master');
  assert.equal(attempts[1].contentType, 'audio/webm');
});

test('uploadAiSteeringOrNoteMedia Tier 3: falls back to inline mediaBase64 with publicUrl=null when all Storage tiers fail (never throws blocking alert)', async () => {
  const failingStorage = {
    storage: {
      from() {
        return {
          async upload() {
            throw new Error('Failed to fetch (Storage offline)');
          },
          getPublicUrl() {
            return { data: { publicUrl: '' } };
          }
        };
      }
    }
  };

  const rawPayload = Buffer.from('fale-ao-emanuel-que-acabou-o-pure');
  const audioBlob = new Blob([rawPayload], { type: 'audio/webm;codecs=opus' });
  Object.defineProperty(audioBlob, 'name', { value: 'audio_crm_offline.webm' });

  const res = await uploadAiSteeringOrNoteMedia({
    file: audioBlob,
    chatId: 'inst-1::contact-2',
    tenantId: 'tenant-1',
    mode: 'ai_steering',
    primaryClient: failingStorage,
    fallbackClient: failingStorage
  });

  assert.equal(res.ok, true);
  assert.equal(res.tier, 'inline_base64');
  assert.equal(res.publicUrl, null, 'publicUrl must remain null so huge base64 strings never pollute contact_notes.media_url');
  assert.equal(res.mediaMimeType, 'audio/webm');
  assert.equal(res.mediaBase64, rawPayload.toString('base64'));
});

test('Source Audit — ChatDashboard, MainLayout, MessageBubble and index.css eliminate legacy chat-media typo, blocking alert, and dark-on-dark contrast defects', () => {
  const chatDashboardSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/pages/ChatDashboard.tsx'), 'utf8');
  const mainLayoutSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/components/MainLayout.tsx'), 'utf8');
  const messageBubbleSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/components/chat/MessageBubble.tsx'), 'utf8');
  const indexCssSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/index.css'), 'utf8');

  // 1. Storage bucket & alert checks
  assert.ok(
    !chatDashboardSrc.includes(".from('chat-media')"),
    "ChatDashboard.tsx must never reference the non-existent 'chat-media' bucket"
  );
  assert.ok(
    !chatDashboardSrc.includes("alert('Erro ao fazer upload da mídia anexada para a IA.')"),
    'ChatDashboard.tsx must never pop a blocking alert on AI steering media upload'
  );
  assert.ok(
    chatDashboardSrc.includes('uploadAiSteeringOrNoteMedia'),
    'ChatDashboard.tsx must use uploadAiSteeringOrNoteMedia multi-tier helper'
  );
  assert.ok(
    chatDashboardSrc.includes('mediaBase64'),
    'ChatDashboard.tsx must forward mediaBase64 fallback to /api/v1/crm-copilot/interact'
  );
  assert.ok(
    !chatDashboardSrc.includes("setNoteAttachedPreview('attached')") ||
      chatDashboardSrc.includes('createObjectPreviewUrl'),
    'ChatDashboard.tsx must generate real playable preview URLs via createObjectPreviewUrl'
  );

  // 2. Theme class synchronization check (<html class="dark"> <-> Zustand theme)
  assert.ok(
    mainLayoutSrc.includes("classList.toggle('dark'") || mainLayoutSrc.includes('classList.add(\'dark\')'),
    'MainLayout.tsx must synchronize document.documentElement.classList with Zustand theme'
  );
  assert.ok(
    chatDashboardSrc.includes("classList.toggle('dark'"),
    'ChatDashboard.tsx must synchronize document.documentElement.classList with Zustand theme'
  );
  assert.ok(
    indexCssSrc.includes('color-scheme: dark'),
    'src/index.css .dark rule must declare color-scheme: dark for native controls and options'
  );

  // 3. Dark mode contrast checks in Conversar com IA & MessageBubble
  assert.ok(
    !chatDashboardSrc.includes('dark:placeholder:text-violet-300/50'),
    'Conversar com IA textarea must not use low-contrast dark:placeholder:text-violet-300/50'
  );
  assert.ok(
    chatDashboardSrc.includes('dark:bg-[#192231]'),
    'Conversar com IA workspace must use crisp high-contrast dark surface dark:bg-[#192231]'
  );
  assert.ok(
    messageBubbleSrc.includes('ai-steering-card') && messageBubbleSrc.includes('dark:from-[#1b2436]'),
    'MessageBubble ai-steering-card must use high-contrast dark surface'
  );
});

test('Contract Audit — Decoupled Multi-Attachment Tray, Continuous RAG Toggle Pill, Audio Reuse Policy & RAG Quality Ranking Badge', () => {
  const chatDashboardSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/pages/ChatDashboard.tsx'), 'utf8');
  const messageBubbleSrc = fs.readFileSync(path.join(ROOT_DIR, 'src/components/chat/MessageBubble.tsx'), 'utf8');

  // 1. ChatDashboard decoupled multimodal shelf & continuous RAG toggle
  assert.ok(
    chatDashboardSrc.includes('uploadMultipleSteeringMediaFiles'),
    'ChatDashboard.tsx must batch-upload steering attachments via uploadMultipleSteeringMediaFiles'
  );
  assert.ok(
    chatDashboardSrc.includes('setSteeringShelfVoiceTrack') && chatDashboardSrc.includes('appendSteeringShelfVisualFiles'),
    'ChatDashboard.tsx must decouple voice recording slot from visual/document attachments'
  );
  assert.ok(
    chatDashboardSrc.includes('Alimentar Base RAG (Passo a Passo)'),
    'ChatDashboard.tsx must render the continuous RAG toggle pill ON by default'
  );
  assert.ok(
    chatDashboardSrc.includes('autoLearnRag') &&
      chatDashboardSrc.includes('audioReusePolicy') &&
      chatDashboardSrc.includes('attachments:'),
    'ChatDashboard.tsx must send autoLearnRag, audioReusePolicy and attachments in POST /api/v1/crm-copilot/interact'
  );
  assert.ok(
    chatDashboardSrc.includes('force_approve') && chatDashboardSrc.includes('text_only'),
    'ChatDashboard.tsx must expose force_approve and text_only audio reuse policy options on the voice slot'
  );
  assert.ok(
    chatDashboardSrc.includes('+ Print / Foto / Vídeo'),
    'ChatDashboard.tsx must render the + Print / Foto / Vídeo multi-file attachment button'
  );

  // 2. MessageBubble RAG curation ranking badge & multi-attachment rendering
  assert.ok(
    messageBubbleSrc.includes('knowledge_learning') &&
      messageBubbleSrc.includes('problemSolutionScore') &&
      messageBubbleSrc.includes('problem_solution_score'),
    'MessageBubble.tsx must support both camelCase and snake_case knowledge_learning keys'
  );
  assert.ok(
    messageBubbleSrc.includes('Ranking Problema × Solução:'),
    'MessageBubble.tsx must render Ranking Problema × Solução score pill'
  );
  assert.ok(
    messageBubbleSrc.includes('Áudio Aprovado p/ Reuso em Casos Idênticos') &&
      messageBubbleSrc.includes('Convertido em Passo a Passo no RAG (Áudio Interno)'),
    'MessageBubble.tsx must render both approved reusable audio and internal text-only RAG pills'
  );
  assert.ok(
    messageBubbleSrc.includes('mediaMetadata?.attachments') || messageBubbleSrc.includes('steeringAttachments'),
    'MessageBubble.tsx must render multiple attached media previews from mediaMetadata.attachments'
  );
  assert.ok(
    messageBubbleSrc.includes('normalizeKnowledgeLearningForDisplay'),
    'MessageBubble.tsx must normalize knowledge_learning via normalizeKnowledgeLearningForDisplay to suppress learned=false false-positives and split pipe-delimited steps'
  );
});

test('normalizeKnowledgeLearningForDisplay suppresses badge when learned===false and splits pipe-delimited stepByStepPreview cleanly', () => {
  // 1. learned === false (ex.: autoLearnRag=false ou bate-papo trivial "diga bom dia") -> NUNCA renderiza falso-positivo
  assert.equal(
    normalizeKnowledgeLearningForDisplay({
      learned: false,
      problemTitle: null,
      stepByStepPreview: null,
      problemSolutionScore: 0,
      audioQualityScore: null,
      audioReusableApproved: false,
      audioStatusReason: null
    }),
    null
  );

  assert.equal(
    normalizeKnowledgeLearningForDisplay({
      learned: false,
      problemTitle: null,
      stepByStepPreview: null,
      problemSolutionScore: 18,
      audioQualityScore: null,
      audioReusableApproved: false,
      audioStatusReason: 'Orientação pontual não indexável'
    }),
    null
  );

  // 2. learned === true com áudio interno direcionado à IA ("Ô Luna, avisa o Emanuel...") + passos separados por " | "
  const internalAudioKl = normalizeKnowledgeLearningForDisplay({
    learned: true,
    problemTitle: 'Queda de conexão TEF PayGo',
    stepByStepPreview: 'Passo 1: Verificar conexão local | Passo 2: Abrir chamado técnico junto à PayGo | Passo 3: Avisar retorno por e-mail',
    problemSolutionScore: 89,
    audioQualityScore: 62,
    audioReusableApproved: false,
    audioStatusReason: 'Áudio interno direcionado à IA (convertido em texto anonimizado)'
  });
  assert.ok(internalAudioKl);
  assert.equal(internalAudioKl.problemScore, 89);
  assert.equal(internalAudioKl.audioScore, 62);
  assert.equal(internalAudioKl.audioApproved, false);
  assert.equal(internalAudioKl.badgeKind, 'internal_audio_to_steps');
  assert.equal(
    internalAudioKl.stepsText,
    'Passo 1: Verificar conexão local\nPasso 2: Abrir chamado técnico junto à PayGo\nPasso 3: Avisar retorno por e-mail'
  );

  // 3. learned === true com áudio técnico genérico aprovado para reuso em clientes
  const approvedAudioKl = normalizeKnowledgeLearningForDisplay({
    learned: true,
    problem_title: 'Impressão pequena no DataDivas após troca de PC',
    step_by_step_preview: 'Passo 1: Abrir Configurações de Exibição do Windows | Passo 2: Ajustar escala para 100% | Passo 3: Reabrir o DataDivas',
    problem_solution_score: 95,
    audio_quality_score: 93,
    audio_reusable_approved: true,
    audio_status_reason: 'Áudio didático e genérico aprovado para reuso'
  });
  assert.ok(approvedAudioKl);
  assert.equal(approvedAudioKl.audioApproved, true);
  assert.equal(approvedAudioKl.badgeKind, 'reusable_audio_approved');
  assert.equal(approvedAudioKl.stepsText.split('\n').length, 3);

  // 4. learned === true apenas texto/print sem áudio enviado
  const textOnlyKl = normalizeKnowledgeLearningForDisplay({
    learned: true,
    problemTitle: 'Erro de escala no Windows',
    stepByStepPreview: 'Passo 1: Ajustar escala 100% | Passo 2: Reiniciar app',
    problemSolutionScore: 88,
    audioQualityScore: null,
    audioReusableApproved: false,
    audioStatusReason: null
  });
  assert.ok(textOnlyKl);
  assert.equal(textOnlyKl.badgeKind, 'text_steps_only');
  assert.equal(textOnlyKl.badgeVariant, 'text_steps_only');

  // 5. Caso real L&M (17:03h): nenhum áudio anexado pelo operador, mas backend preenche audioStatusReason informativo "Nenhum áudio anexado..."
  const lmNoAudioWithReasonKl = normalizeKnowledgeLearningForDisplay({
    learned: true,
    problemTitle: 'Erro HTTP 403 na emissão de NFC-e com ServidorDelivery',
    stepByStepPreview:
      'Passo 1: Identificar o número do pedido afetado e a falha de comunicação com a Sefaz (Erro HTTP 403). | Passo 2: Realizar a atualização do sistema PDV/ServidorDelivery. | Passo 3: Solicitar ao operador que realize um novo teste de emissão da NFC-e.',
    problemSolutionScore: 89,
    audioQualityScore: null,
    audioReusableApproved: false,
    audioStatusReason: 'Nenhum áudio anexado pelo operador (conhecimento salvo em texto estruturado).'
  });
  assert.ok(lmNoAudioWithReasonKl);
  assert.equal(lmNoAudioWithReasonKl.audioScore, null);
  assert.equal(lmNoAudioWithReasonKl.badgeKind, 'text_steps_only');
  assert.equal(lmNoAudioWithReasonKl.badgeVariant, 'text_steps_only');

  // 6. Regra registrada diretamente em texto na Base RAG (sem áudio) -> também text_steps_only
  const directTextRuleKl = normalizeKnowledgeLearningForDisplay({
    learned: true,
    problemTitle: 'Regra Operacional da Casa',
    stepByStepPreview: 'Passo 1: Aplicar procedimento padrão.',
    problemSolutionScore: 90,
    audioQualityScore: null,
    audioReusableApproved: false,
    audioStatusReason: 'Regra registrada diretamente em texto na Base RAG.'
  });
  assert.ok(directTextRuleKl);
  assert.equal(directTextRuleKl.badgeKind, 'text_steps_only');
  assert.equal(directTextRuleKl.badgeVariant, 'text_steps_only');
});
