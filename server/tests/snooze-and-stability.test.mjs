import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { buildOutboxRowFromScheduled } from '../src/session-manager/outbox-classifier.js';
import { BoundedMap, BoundedSet } from '../src/utils/boundedCache.js';
import { createPublicRestRouter } from '../src/api-gateway/public-rest.js';

async function listen(t, app) {
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
        server.closeAllConnections();
        return new Promise((resolve) => server.close(resolve));
    });
    return `http://127.0.0.1:${server.address().port}`;
}

test('buildOutboxRowFromScheduled emite exclusivamente colunas reais de wa_outgoing_messages', () => {
    const nowIso = '2026-12-01T12:00:00.000Z';
    const textRow = buildOutboxRowFromScheduled({
        id: 'sched-1',
        tenant_id: 'tenant-1',
        chat_jid: '5511999990001@s.whatsapp.net',
        message_text: 'Oi Valmir!',
        media_url: null,
        media_type: null
    }, 'inst-1', nowIso);

    assert.equal(textRow.message_type, 'text');
    assert.equal(textRow.body, 'Oi Valmir!');
    assert.equal(textRow.media_url, null);
    assert.equal(textRow.response_type, 'STANDARD');
    assert.equal(textRow.options.scheduledMessageId, 'sched-1');
    assert.equal('content' in textRow, false);
    assert.equal('media_type' in textRow, false);
    assert.equal('max_attempts' in textRow, false);

    const mediaRow = buildOutboxRowFromScheduled({
        id: 'sched-2',
        tenant_id: 'tenant-1',
        contact_phone: '+55 (11) 98888-7777',
        message_text: 'Segue anexo',
        media_url: 'https://cdn.example.com/menu.pdf',
        media_type: 'document',
        media_name: 'cardapio.pdf'
    }, 'inst-2', nowIso);

    assert.equal(mediaRow.chat_jid, '5511988887777@s.whatsapp.net');
    assert.equal(mediaRow.message_type, 'media');
    assert.equal(mediaRow.body, 'Segue anexo');
    assert.equal(mediaRow.media_url, 'https://cdn.example.com/menu.pdf');
    assert.deepEqual(mediaRow.options, {
        scheduledMessageId: 'sched-2',
        messageType: 'document',
        fileName: 'cardapio.pdf'
    });
});

test('BoundedMap e BoundedSet respeitam teto máximo e promovem chaves atualizadas (LRU)', () => {
    const cache = new BoundedMap(2);
    assert.equal(cache instanceof Map, true);
    cache.set('a', 1);
    cache.set('b', 2);
    cache.set('a', 10); // promove 'a' para o fim
    cache.set('c', 3);  // deve evictar 'b', preservando 'a' e 'c'
    assert.equal(cache.has('b'), false);
    assert.equal(cache.get('a'), 10);
    assert.equal(cache.get('c'), 3);
    assert.equal(cache.size, 2);

    const keys = new BoundedSet(2);
    assert.equal(keys instanceof Set, true);
    keys.add('k1');
    keys.add('k2');
    keys.add('k1');
    keys.add('k3');
    assert.deepEqual(Array.from(keys), ['k1', 'k3']);
});

test('POST /api/v1/public/client-report captura exceções assíncronas e responde HTTP 500 JSON sem derrubar o worker', async (t) => {
    const instId = 'aaaa1111-1111-4111-8111-111111111111';
    const fakeSupabase = {
        from() {
            const chain = {
                select() { return chain; },
                eq() { return chain; },
                maybeSingle: async () => ({
                    data: {
                        id: instId,
                        tenant_id: '11111111-1111-4111-8111-111111111111',
                        display_name: 'HBI Pizza',
                        status: 'connected',
                        api_key: 'inst-secret'
                    },
                    error: null
                })
            };
            return chain;
        }
    };

    const app = express();
    app.use(express.json());
    app.use('/', createPublicRestRouter({
        supabase: fakeSupabase,
        sessionManager: { sessions: new Map() },
        isInstanceAllowed: () => true,
        nodeId: 'production-worker',
        externalAudit: {
            async persistClientReport() {
                throw new Error('Simulated DB outage in audit');
            },
            async logEvent() {},
            async inspectFailedRequest() {}
        }
    }));

    const base = await listen(t, app);
    const res = await fetch(`${base}/api/v1/public/client-report`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: 'inst-secret' },
        body: JSON.stringify({
            instance_id: instId,
            diagnosis_code: 'NODE_UNREACHABLE_CLIENT_BLOCKED',
            client_message: 'Timeout DNS'
        })
    });

    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.match(body.error, /Erro interno/);
});
