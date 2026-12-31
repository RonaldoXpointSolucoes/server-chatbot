import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AI_STEERING_STORAGE_BUCKET,
  normalizeSteeringMimeType,
  sanitizeSteeringObjectSegment,
  buildSafeSteeringStoragePath,
  createObjectPreviewUrl,
  revokeObjectPreviewUrl,
  formatAttachmentSizeLabel,
  uploadAiSteeringOrNoteMedia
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
