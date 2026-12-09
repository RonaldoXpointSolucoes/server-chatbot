import test from 'node:test';
import assert from 'node:assert/strict';
import {
    buildWhatsAppMessage,
    normalizeOutgoingVideoMime,
    resolveOutboxSendTimeoutMs
} from '../src/session-manager/message-builder.js';

test('buildWhatsAppMessage reconhece extensões móveis (.mov/.m4v/.mkv/.3gp) e normaliza video/quicktime para video/mp4', () => {
    const movMsg = buildWhatsAppMessage({
        messageType: 'media',
        mediaUrl: 'https://proj.supabase.co/storage/v1/object/public/chat_media/1796800000_IMG_1023.MOV',
        mimetype: 'video/quicktime',
        caption: 'Segue vídeo do celular'
    });

    assert.deepEqual(movMsg, {
        video: { url: 'https://proj.supabase.co/storage/v1/object/public/chat_media/1796800000_IMG_1023.MOV' },
        mimetype: 'video/mp4',
        gifPlayback: false,
        caption: 'Segue vídeo do celular'
    });

    const mkvNoMime = buildWhatsAppMessage({
        messageType: 'media',
        mediaUrl: 'https://proj.supabase.co/storage/v1/object/public/chat_media/1796800000_demo.mkv'
    });

    assert.equal(Boolean(mkvNoMime.video?.url), true);
    assert.equal(mkvNoMime.mimetype, 'video/mp4');
    assert.equal(normalizeOutgoingVideoMime('video/quicktime'), 'video/mp4');
    assert.equal(normalizeOutgoingVideoMime('application/octet-stream'), 'video/mp4');
    assert.equal(normalizeOutgoingVideoMime('video/mp4'), 'video/mp4');
});

test('resolveOutboxSendTimeoutMs amplia timeout de vídeos no QueueProcessor para 180s sem reciclar socket durante upload', () => {
    assert.equal(resolveOutboxSendTimeoutMs({ message_type: 'text' }), 15000);
    assert.equal(
        resolveOutboxSendTimeoutMs({
            message_type: 'media',
            media_url: 'https://proj.supabase.co/storage/v1/object/public/chat_media/video.mov',
            options: { messageType: 'video', mimetype: 'video/quicktime' }
        }),
        180000
    );
    assert.equal(
        resolveOutboxSendTimeoutMs({
            message_type: 'media',
            media_url: 'https://proj.supabase.co/storage/v1/object/public/chat_media/foto.jpg',
            options: { messageType: 'image', mimetype: 'image/jpeg' }
        }),
        60000
    );
});
