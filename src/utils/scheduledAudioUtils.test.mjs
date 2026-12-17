import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  computeScheduleModalSessionKey,
  shouldInitializeScheduleModalSession,
  opusPacketGetNumSamples,
  computeOggCrc32,
  remuxWebmOpusToOgg,
  encodeMonoPcmToWav,
  isPttVoiceSchedule,
  formatScheduledItemPreview,
  formatAudioDurationMmSs,
  buildScheduledSubmissionPayloads
} from './scheduledAudioUtils.mjs';

const require = createRequire(import.meta.url);

test('modal session guard prevents parent re-renders from wiping typed text while modal is open', () => {
  // Modal closed
  const closedKey = computeScheduleModalSessionKey({ isOpen: false, editingItemId: null });
  assert.equal(closedKey, null);
  assert.equal(shouldInitializeScheduleModalSession(null, closedKey), false);

  // Modal opens in create mode -> MUST initialize once
  const openCreateKey = computeScheduleModalSessionKey({ isOpen: true, editingItemId: null });
  assert.equal(openCreateKey, 'create');
  assert.equal(shouldInitializeScheduleModalSession(closedKey, openCreateKey), true);

  // Parent (ChatDashboard) re-renders 20 times with new inline initialContact object while user types -> MUST NOT re-initialize!
  for (let i = 0; i < 20; i++) {
    const nextKey = computeScheduleModalSessionKey({ isOpen: true, editingItemId: null });
    assert.equal(shouldInitializeScheduleModalSession(openCreateKey, nextKey), false);
  }

  // User switches directly to editing a scheduled message while open -> MUST initialize edit item
  const editKey1 = computeScheduleModalSessionKey({ isOpen: true, editingItemId: 'sched-111' });
  assert.equal(editKey1, 'edit:sched-111');
  assert.equal(shouldInitializeScheduleModalSession(openCreateKey, editKey1), true);
  assert.equal(shouldInitializeScheduleModalSession(editKey1, editKey1), false);

  // User switches to editing another scheduled message -> MUST initialize new edit item
  const editKey2 = computeScheduleModalSessionKey({ isOpen: true, editingItemId: 'sched-222' });
  assert.equal(shouldInitializeScheduleModalSession(editKey1, editKey2), true);

  // Modal closes and reopens -> MUST initialize fresh
  const afterClose = computeScheduleModalSessionKey({ isOpen: false, editingItemId: null });
  assert.equal(afterClose, null);
  assert.equal(shouldInitializeScheduleModalSession(afterClose, 'create'), true);
});

test('opusPacketGetNumSamples decodes RFC 6716 TOC durations at 48kHz', () => {
  // Config 31 (CELT FB 20ms -> 960 samples), mono, code 0 (1 frame): (31 << 3) = 0xf8
  assert.equal(opusPacketGetNumSamples(new Uint8Array([0xf8, 0x11, 0x22])), 960);
  // Config 31 (20ms), code 1 (2 frames -> 1920 samples): 0xf9
  assert.equal(opusPacketGetNumSamples(new Uint8Array([0xf9, 0x11, 0x22])), 1920);
  // Config 11 (SILK WB 60ms -> 2880 samples), code 0 (1 frame): (11 << 3) = 0x58
  assert.equal(opusPacketGetNumSamples(new Uint8Array([0x58, 0xaa])), 2880);
  // Config 15 (Hybrid FB 20ms -> 960 samples), code 0 (1 frame): (15 << 3) = 0x78
  assert.equal(opusPacketGetNumSamples(new Uint8Array([0x78, 0xaa])), 960);
});

test('remuxWebmOpusToOgg converts real ffmpeg-generated WebM Opus into valid RFC 7845 Ogg Opus verified by ffprobe', (t) => {
  let ffmpegPath = null;
  let ffprobePath = null;
  try {
    ffmpegPath = require('../server/node_modules/@ffmpeg-installer/ffmpeg').path;
    ffprobePath = require('../server/node_modules/@ffprobe-installer/ffprobe').path;
  } catch {
    try {
      ffmpegPath = require('../../server/node_modules/@ffmpeg-installer/ffmpeg').path;
      ffprobePath = require('../../server/node_modules/@ffprobe-installer/ffprobe').path;
    } catch {
      // Fallback if not present
    }
  }

  assert.ok(ffmpegPath && fs.existsSync(ffmpegPath), 'ffmpeg binary must exist in server/node_modules');
  assert.ok(ffprobePath && fs.existsSync(ffprobePath), 'ffprobe binary must exist in server/node_modules');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chatboot-sched-opus-'));
  const webmFile = path.join(tmpDir, 'sample.webm');
  const oggFile = path.join(tmpDir, 'remuxed.ogg');

  try {
    // Generate a real 1.2s 440Hz WebM Opus audio (exact same codec Chrome MediaRecorder outputs)
    const gen = spawnSync(
      ffmpegPath,
      [
        '-y',
        '-f', 'lavfi',
        '-i', 'sine=frequency=440:duration=1.2:sample_rate=48000',
        '-c:a', 'libopus',
        '-b:a', '48k',
        '-ac', '1',
        '-f', 'webm',
        webmFile
      ],
      { encoding: 'utf8' }
    );
    assert.equal(gen.status, 0, `ffmpeg webm generation failed: ${gen.stderr}`);

    const webmBytes = new Uint8Array(fs.readFileSync(webmFile));
    const oggBytes = remuxWebmOpusToOgg(webmBytes);
    assert.ok(oggBytes instanceof Uint8Array && oggBytes.byteLength > 200, 'Expected non-empty Ogg Uint8Array');
    assert.equal(Buffer.from(oggBytes.slice(0, 4)).toString('ascii'), 'OggS');

    fs.writeFileSync(oggFile, Buffer.from(oggBytes));

    // Validate Ogg CRC & Opus stream integrity with ffprobe AND full decode with ffmpeg -v error!
    const probe = spawnSync(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'stream=codec_name,sample_rate,channels', '-of', 'json', oggFile],
      { encoding: 'utf8' }
    );
    assert.equal(probe.status, 0, `ffprobe rejected remuxed Ogg: ${probe.stderr}`);
    const parsed = JSON.parse(probe.stdout);
    assert.equal(parsed.streams?.[0]?.codec_name, 'opus');
    assert.equal(Number(parsed.streams?.[0]?.sample_rate), 48000);
    assert.equal(Number(parsed.streams?.[0]?.channels), 1);

    const decodeCheck = spawnSync(
      ffmpegPath,
      ['-v', 'error', '-i', oggFile, '-f', 'null', '-'],
      { encoding: 'utf8' }
    );
    assert.equal(decodeCheck.status, 0, `ffmpeg decode reported errors: ${decodeCheck.stderr}`);
    assert.equal(decodeCheck.stderr.trim(), '', `Unexpected Ogg/Opus CRC or bitstream warnings: ${decodeCheck.stderr}`);

    // Also test Chrome MediaRecorder streaming WebM (-live 1 produces unknown-length Segment & Cluster VINTs!)
    const liveWebmFile = path.join(tmpDir, 'live_stream.webm');
    const liveOggFile = path.join(tmpDir, 'live_remuxed.ogg');
    const genLive = spawnSync(
      ffmpegPath,
      [
        '-y',
        '-f', 'lavfi',
        '-i', 'sine=frequency=523:duration=0.8:sample_rate=48000',
        '-c:a', 'libopus',
        '-b:a', '48k',
        '-ac', '1',
        '-live', '1',
        '-f', 'webm',
        liveWebmFile
      ],
      { encoding: 'utf8' }
    );
    if (genLive.status === 0 && fs.existsSync(liveWebmFile)) {
      const liveOggBytes = remuxWebmOpusToOgg(new Uint8Array(fs.readFileSync(liveWebmFile)));
      fs.writeFileSync(liveOggFile, Buffer.from(liveOggBytes));
      const liveDecode = spawnSync(ffmpegPath, ['-v', 'error', '-i', liveOggFile, '-f', 'null', '-'], { encoding: 'utf8' });
      assert.equal(liveDecode.status, 0);
      assert.equal(liveDecode.stderr.trim(), '');
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('encodeMonoPcmToWav builds valid RIFF WAVE 16-bit PCM fallback buffer', () => {
  const samples = new Float32Array(8000);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = Math.sin((2 * Math.PI * 440 * i) / 8000) * 0.5;
  }
  const wav = encodeMonoPcmToWav(samples, 8000);
  assert.equal(Buffer.from(wav.slice(0, 4)).toString('ascii'), 'RIFF');
  assert.equal(Buffer.from(wav.slice(8, 12)).toString('ascii'), 'WAVE');
  assert.equal(wav.byteLength, 44 + 8000 * 2);
});

test('buildScheduledSubmissionPayloads supports text-only, audio-only, and text+audio scheduling cleanly', () => {
  const baseParams = {
    tenantId: 'tenant-1',
    instanceId: 'inst-1',
    instanceName: 'FoodNext',
    conversationId: 'conv-1',
    contactId: 'contact-1',
    contactName: 'Valmir Teixeira',
    contactPhone: '5511973933247',
    chatJid: '5511973933247@s.whatsapp.net',
    scheduledAtIso: '2026-12-17T11:30:00.000Z',
    businessHoursOnly: true,
    createdBy: 'ronaldo@xpoint.com',
    appointmentId: 'appt-1',
    nowIso: '2026-12-16T23:55:00.000Z'
  };

  // 1. Text Only
  const textRows = buildScheduledSubmissionPayloads({
    ...baseParams,
    messageText: '  Bom dia Valmir, tudo bem?  ',
    media: null,
    isEditing: false
  });
  assert.equal(textRows.length, 1);
  assert.equal(textRows[0].message_text, 'Bom dia Valmir, tudo bem?');
  assert.equal(textRows[0].media_url, null);

  // 2. Audio Only (PTT voice note without text!)
  const audioRows = buildScheduledSubmissionPayloads({
    ...baseParams,
    messageText: '   ',
    media: {
      url: 'https://cdn.example.com/chat_media/t1/scheduled_ptt_audio_123.ogg',
      type: 'audio',
      name: 'scheduled_ptt_audio_123.ogg'
    },
    isEditing: false
  });
  assert.equal(audioRows.length, 1);
  assert.equal(audioRows[0].message_text, '');
  assert.equal(audioRows[0].media_type, 'audio');
  assert.equal(isPttVoiceSchedule({
    mediaType: audioRows[0].media_type,
    mediaName: audioRows[0].media_name,
    mediaUrl: audioRows[0].media_url
  }), true);

  // 3. Text + Audio Together (creates 2 rows: Text at T and Audio PTT at T+2s so WhatsApp never drops captionless audio text!)
  const comboRows = buildScheduledSubmissionPayloads({
    ...baseParams,
    messageText: 'Segue abaixo meu áudio explicando a proposta:',
    media: {
      url: 'https://cdn.example.com/chat_media/t1/scheduled_ptt_audio_456.ogg',
      type: 'audio',
      name: 'scheduled_ptt_audio_456.ogg'
    },
    isEditing: false
  });
  assert.equal(comboRows.length, 2);
  assert.equal(comboRows[0].message_text, 'Segue abaixo meu áudio explicando a proposta:');
  assert.equal(comboRows[0].media_url, null);
  assert.equal(comboRows[0].scheduled_at, '2026-12-17T11:30:00.000Z');

  assert.equal(comboRows[1].message_text, '');
  assert.equal(comboRows[1].media_type, 'audio');
  assert.equal(comboRows[1].scheduled_at, '2026-12-17T11:30:02.000Z');
});

test('formatScheduledItemPreview and formatAudioDurationMmSs format audio and text items cleanly', () => {
  assert.equal(formatAudioDurationMmSs(0), '00:00');
  assert.equal(formatAudioDurationMmSs(65), '01:05');

  assert.equal(
    formatScheduledItemPreview({ message_text: '', media_type: 'audio', media_name: 'scheduled_ptt_audio_15s.ogg' }),
    '🎙️ Mensagem de voz gravada (Áudio)'
  );
  assert.equal(
    formatScheduledItemPreview({ message_text: 'Olá Valmir!', media_type: 'audio' }),
    '🎙️ Áudio + “Olá Valmir!”'
  );
  assert.equal(
    formatScheduledItemPreview({ message_text: 'Olá Valmir!', media_type: null }),
    '“Olá Valmir!”'
  );
});
