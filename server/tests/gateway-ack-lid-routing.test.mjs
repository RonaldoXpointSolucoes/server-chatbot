import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import * as supabaseModule from '../src/supabase.js';
import {
    STATUS_PRIORITY,
    resolveStatusPriority,
    shouldAcceptStatusTransition
} from '../src/event-processor/helpers.js';
import { EventProcessor } from '../src/event-processor/index.js';
import { forwardInternalInstanceRequest, ALPHA_INSTANCES } from '../src/api-gateway/external-message-routing.js';
import instancesRouter from '../src/api-gateway/instances.js';
import sessionManager from '../src/session-manager/index.js';
import queueProcessor from '../src/session-manager/queue-processor.js';
import realtime from '../src/realtime-publisher/index.js';

const { supabase, resolveTargetJid, clearResolvedJidCache } = supabaseModule;

async function listen(t, app) {
    const server = http.createServer(app);
    server.keepAliveTimeout = 1;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    });
    return `http://127.0.0.1:${server.address().port}`;
}

test('resolveAndValidateTargetJid repara DDI duplicado 5555119247616 -> 55119247616 sem afetar DDD 55 (RS)', async () => {
    clearResolvedJidCache();
    assert.equal(typeof supabaseModule.resolveAndValidateTargetJid, 'function', 'resolveAndValidateTargetJid deve ser exportada');

    const queried = [];
    const sock = {
        async onWhatsApp(...nums) {
            queried.push(nums);
            const first = String(nums[0] || '').split('@')[0];
            if (first === '55119247616') {
                return [{ jid: '55119247616@s.whatsapp.net', exists: true }];
            }
            if (nums.includes('5555991234567')) {
                return [{ jid: '5555991234567@s.whatsapp.net', exists: true }];
            }
            if (nums.includes('5511987654321')) {
                return [{ jid: '5511987654321@s.whatsapp.net', exists: true }];
            }
            return [];
        }
    };

    const repaired13 = await supabaseModule.resolveAndValidateTargetJid(sock, '5555119247616', 'tenant-dup');
    assert.equal(repaired13.jid, '55119247616@s.whatsapp.net');
    assert.equal(repaired13.exists, true);
    assert.equal(repaired13.isLid, false);
    assert.equal(repaired13.repairedPhone, '55119247616');

    const repaired15 = await supabaseModule.resolveAndValidateTargetJid(sock, '555511987654321@s.whatsapp.net', 'tenant-dup');
    assert.equal(repaired15.jid, '5511987654321@s.whatsapp.net');
    assert.equal(repaired15.exists, true);
    assert.equal(repaired15.repairedPhone, '5511987654321');

    // DDD 55 legítimo (Santa Maria / RS) não deve perder o 55
    const rsValid = await supabaseModule.resolveAndValidateTargetJid(sock, '5555991234567', 'tenant-rs');
    assert.equal(rsValid.jid, '5555991234567@s.whatsapp.net');
    assert.equal(rsValid.exists, true);
});

test('resolveAndValidateTargetJid suporta @lid puro, traduz lid-mapping reverso quando existir e converte LID disfarçado de 14-16 dígitos', async () => {
    clearResolvedJidCache();
    assert.equal(typeof supabaseModule.resolveAndValidateTargetJid, 'function');

    // 1) @lid puro sem telefone reverso (privacidade da Meta / CTWA Ads) -> preserva @lid
    const sockNoReverse = {
        authState: {
            keys: {
                async get() {
                    return {};
                }
            }
        },
        async onWhatsApp() {
            throw new Error('Não deve chamar onWhatsApp para @lid puro sem telefone reverso');
        }
    };
    const pureLid = await supabaseModule.resolveAndValidateTargetJid(sockNoReverse, '37082898640992@lid', 'tenant-lid');
    assert.deepEqual(pureLid, {
        jid: '37082898640992@lid',
        exists: true,
        isLid: true
    });

    // 2) @lid com mapeamento reverso para telefone real BR -> resolve via onWhatsApp
    const sockWithReverse = {
        authState: {
            keys: {
                async get(type, ids) {
                    if (type === 'lid-mapping' && ids.includes('220173646700612_reverse')) {
                        return { '220173646700612_reverse': '5534996351858' };
                    }
                    return {};
                }
            }
        },
        async onWhatsApp(...nums) {
            assert.ok(nums.includes('553496351858'));
            return [{ jid: '553496351858@s.whatsapp.net', exists: true }];
        }
    };
    const translatedLid = await supabaseModule.resolveAndValidateTargetJid(sockWithReverse, '220173646700612@lid', 'tenant-lid');
    assert.equal(translatedLid.jid, '553496351858@s.whatsapp.net');
    assert.equal(translatedLid.exists, true);
    assert.equal(translatedLid.isLid, false);

    // 3) LID de 14-16 dígitos disfarçado de @s.whatsapp.net (ex: 94511158055023@s.whatsapp.net) -> detecta exists:false e converte para @lid
    clearResolvedJidCache();
    const sockDisguisedLid = {
        authState: {
            keys: {
                async get() {
                    return {};
                }
            }
        },
        async onWhatsApp() {
            return [{ jid: '94511158055023@s.whatsapp.net', exists: false }];
        }
    };
    const rescuedLid = await supabaseModule.resolveAndValidateTargetJid(
        sockDisguisedLid,
        '94511158055023@s.whatsapp.net',
        'tenant-disguised'
    );
    assert.deepEqual(rescuedLid, {
        jid: '94511158055023@lid',
        exists: true,
        isLid: true
    });
    // resolveTargetJid legado deve retornar string @lid igualmente
    const rescuedStr = await resolveTargetJid(sockDisguisedLid, '94511158055023@s.whatsapp.net', 'tenant-disguised');
    assert.equal(rescuedStr, '94511158055023@lid');
});

test('resolveAndValidateTargetJid resolve 8 vs 9 dígitos (DDD 34/38) e rejeita telefone fixo sem WhatsApp com fail-open em erro de rede', async () => {
    clearResolvedJidCache();
    assert.equal(typeof supabaseModule.resolveAndValidateTargetJid, 'function');

    // 1) DDD 38 gravado com 9º dígito mas conta real de 8 dígitos
    const sockDdd38 = {
        async onWhatsApp(...nums) {
            assert.deepEqual(nums, ['553899282853', '5538999282853']);
            return [{ jid: '553899282853@s.whatsapp.net', exists: true }];
        }
    };
    const res38 = await supabaseModule.resolveAndValidateTargetJid(sockDdd38, '5538999282853', 'tenant-38');
    assert.equal(res38.jid, '553899282853@s.whatsapp.net');
    assert.equal(res38.exists, true);
    assert.equal(res38.isLid, false);

    // 2) Telefone fixo sem conta WhatsApp -> exists: false e NÃO faz cache positivo
    let landlineCalls = 0;
    const sockLandlineNoWa = {
        async onWhatsApp(...nums) {
            landlineCalls++;
            assert.deepEqual(nums, ['551141351987']);
            return [{ jid: '551141351987@s.whatsapp.net', exists: false }];
        }
    };
    const fixedReject = await supabaseModule.resolveAndValidateTargetJid(sockLandlineNoWa, '551141351987', 'tenant-fixo');
    assert.equal(fixedReject.jid, '551141351987@s.whatsapp.net');
    assert.equal(fixedReject.exists, false);
    assert.equal(fixedReject.isLid, false);

    // Segunda chamada não deve ter sido cacheada como positiva (consulta novamente)
    await supabaseModule.resolveAndValidateTargetJid(sockLandlineNoWa, '551141351987', 'tenant-fixo');
    assert.equal(landlineCalls, 2);

    // 3) Erro de rede/timeout no onWhatsApp -> fail-open (exists: true)
    const sockNetworkErr = {
        async onWhatsApp() {
            throw new Error('TIMEOUT_ONWHATSAPP');
        }
    };
    const failOpen = await supabaseModule.resolveAndValidateTargetJid(sockNetworkErr, '551141351987', 'tenant-fixo');
    assert.equal(failOpen.jid, '551141351987@s.whatsapp.net');
    assert.equal(failOpen.exists, true);
});

test('STATUS_PRIORITY e shouldAcceptStatusTransition permitem NACK SERVER_ACK -> error/failed mas bloqueiam delivered/read -> error', () => {
    assert.ok(resolveStatusPriority('error') > resolveStatusPriority('SERVER_ACK'));
    assert.ok(resolveStatusPriority('failed') > resolveStatusPriority('SERVER_ACK'));
    assert.ok(resolveStatusPriority('delivered') > resolveStatusPriority('error'));

    assert.equal(shouldAcceptStatusTransition('pending', 'error'), true);
    assert.equal(shouldAcceptStatusTransition('sent', 'error'), true);
    assert.equal(shouldAcceptStatusTransition('SERVER_ACK', 'error'), true);
    assert.equal(shouldAcceptStatusTransition('SERVER_ACK', 'failed'), true);
    assert.equal(shouldAcceptStatusTransition('edited', 'delivered'), true);
    assert.equal(shouldAcceptStatusTransition('edited', 'read'), true);

    // Nunca rebaixa mensagem já entregue ou lida
    assert.equal(shouldAcceptStatusTransition('delivered', 'error'), false);
    assert.equal(shouldAcceptStatusTransition('DELIVERY_ACK', 'error'), false);
    assert.equal(shouldAcceptStatusTransition('read', 'error'), false);
    assert.equal(shouldAcceptStatusTransition('played', 'error'), false);
    assert.equal(shouldAcceptStatusTransition('error', 'SERVER_ACK'), false);
    assert.equal(STATUS_PRIORITY.server_ack, 2);
    assert.equal(STATUS_PRIORITY.delivered, 3);
});

test('EventProcessor: NACK 479 marca messages.status=error + broadcast Realtime, e NACK 463 reenvia mídia real para @lid sem texto literal "🎵 Áudio"', async (t) => {
    const origFrom = supabase.from;
    const origPublish = realtime.publishInboxEvent;

    const dbMessages = [
        {
            id: '11111111-1111-4111-8111-000000000479',
            tenant_id: 'tenant-nack',
            instance_id: 'inst-nack',
            direction: 'outbound',
            message_type: 'text',
            text_content: 'Olá cliente',
            status: 'SERVER_ACK',
            whatsapp_message_id: '3EB0MSG479',
            sender_type: 'human',
            raw_payload: { key: { id: '3EB0MSG479', fromMe: true } }
        },
        {
            id: '11111111-1111-4111-8111-000000000463',
            tenant_id: 'tenant-nack',
            instance_id: 'inst-nack',
            direction: 'outbound',
            message_type: 'audio',
            text_content: '🎵 Áudio',
            media_url: 'https://storage.test/chat_media/voice.ogg',
            media_metadata: { mime_type: 'audio/ogg; codecs=opus', is_voice_note: true },
            status: 'SERVER_ACK',
            whatsapp_message_id: '3EB0AUDIO463',
            sender_type: 'human',
            raw_payload: { key: { id: '3EB0AUDIO463', fromMe: true }, operator_name: 'Marcela' }
        },
        {
            id: '11111111-1111-4111-8111-000000000999',
            tenant_id: 'tenant-nack',
            instance_id: 'inst-nack',
            direction: 'outbound',
            message_type: 'text',
            text_content: 'Já entregue',
            status: 'delivered',
            whatsapp_message_id: '3EB0DELIVERED',
            sender_type: 'human',
            raw_payload: {}
        }
    ];

    const broadcasts = [];
    realtime.publishInboxEvent = async (tenantId, event, payload) => {
        broadcasts.push({ tenantId, event, payload });
    };

    supabase.from = (table) => {
        const q = { filters: [], updateData: null };
        const match = (row) => q.filters.every(([op, col, val]) => {
            if (op === 'eq') return row[col] === val;
            if (op === 'in') return Array.isArray(val) && val.includes(row[col]);
            return true;
        });
        const chain = {
            select() { return chain; },
            eq(c, v) { q.filters.push(['eq', c, v]); return chain; },
            in(c, v) { q.filters.push(['in', c, v]); return chain; },
            or() { return chain; },
            order() { return chain; },
            limit() { return chain; },
            update(data) {
                q.op = 'update';
                q.updateData = data;
                return chain;
            },
            async single() {
                if (table === 'whatsapp_instances') {
                    return { data: { settings: {}, tenant_id: 'tenant-nack' }, error: null };
                }
                if (q.op === 'update' && table === 'messages') {
                    for (const row of dbMessages) {
                        if (match(row)) Object.assign(row, q.updateData);
                    }
                }
                const found = table === 'messages' ? dbMessages.find(match) : null;
                return { data: found || null, error: null };
            },
            async maybeSingle() {
                if (q.op === 'update' && table === 'messages') {
                    for (const row of dbMessages) {
                        if (match(row)) Object.assign(row, q.updateData);
                    }
                }
                const found = table === 'messages' ? dbMessages.find(match) : null;
                return { data: found || null, error: null };
            },
            then(resolve, reject) {
                if (q.op === 'update' && table === 'messages') {
                    for (const row of dbMessages) {
                        if (match(row)) Object.assign(row, q.updateData);
                    }
                }
                const rows = table === 'messages' ? dbMessages.filter(match) : [];
                return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
            }
        };
        return chain;
    };

    t.after(() => {
        supabase.from = origFrom;
        realtime.publishInboxEvent = origPublish;
    });

    const ep = new EventProcessor({ startBackgroundLoops: false });
    assert.equal(ep.ack463RetryDelayMs ?? 2200, 2200, 'Delay padrão de retry 463 deve ser 2200ms');
    ep.ack463RetryDelayMs = 30; // acelera apenas o timer do teste unitário após validar default 2200ms

    const sentRetries = [];
    const onWaCalls = [];
    const fakeSock = {
        authState: {
            keys: {
                async get(type, ids) {
                    if (type === 'lid-mapping' && ids.includes('5511980672856')) {
                        return { '5511980672856': '37082898640992' };
                    }
                    return {};
                },
                async set() {}
            }
        },
        async onWhatsApp(...nums) {
            onWaCalls.push(nums);
            return [{ jid: '5511980672856@s.whatsapp.net', exists: true }];
        },
        async sendMessage(jid, content, opts) {
            sentRetries.push({ jid, content, opts });
            return { key: { id: '3EB0AUDIO463_RETRY1', remoteJid: jid, fromMe: true } };
        }
    };

    // 1) NACK 479 -> deve marcar status='error' imediatamente e emitir broadcast message.update
    await ep.handleMessagesUpdate('tenant-nack', 'inst-nack', fakeSock, [
        {
            key: { id: '3EB0MSG479', remoteJid: '5511980672856@s.whatsapp.net', fromMe: true },
            update: { status: 0, messageStubParameters: ['479'] }
        },
        // NACK tardio em mensagem já entregue NUNCA pode rebaixar delivered -> error
        {
            key: { id: '3EB0DELIVERED', remoteJid: '5511980672856@s.whatsapp.net', fromMe: true },
            update: { status: 0, messageStubParameters: ['479'] }
        }
    ]);

    assert.equal(dbMessages[0].status, 'error');
    assert.equal(dbMessages[0].raw_payload?.delivery_error_code, '479');
    assert.ok(String(dbMessages[0].raw_payload?.error_message || '').includes('479'));
    assert.equal(dbMessages[2].status, 'delivered', 'Mensagem já entregue nunca pode cair para error');
    assert.ok(broadcasts.some(b => b.event === 'message.update' && b.payload.whatsapp_message_id === '3EB0MSG479' && b.payload.status === 'error' && b.payload.errorMessage));

    // 2) NACK 463 em áudio -> aguarda delay, chama onWhatsApp(pnJid), envia payload real de áudio (NUNCA texto "🎵 Áudio") para @lid!
    await ep.handleMessagesUpdate('tenant-nack', 'inst-nack', fakeSock, [
        {
            key: { id: '3EB0AUDIO463', remoteJid: '5511980672856@s.whatsapp.net', fromMe: true },
            update: { status: 0, messageStubParameters: ['463'] }
        }
    ]);
    await new Promise((r) => setTimeout(r, 120));

    assert.equal(sentRetries.length, 1);
    assert.equal(sentRetries[0].jid, '37082898640992@lid', 'Retry 463 deve usar @lid quando lid-mapping existe');
    assert.equal(sentRetries[0].content.text, undefined, 'JAMAIS deve enviar "🎵 Áudio" como mensagem de texto');
    assert.ok(sentRetries[0].content.audio, 'Retry 463 de áudio deve reconstruir payload audio real');
    assert.ok(onWaCalls.length >= 1, 'Deve consultar onWhatsApp(pnJid) antes do retry');

    // 3) Se o retry tomar um segundo NACK 463, deve marcar imediatamente status = 'error' sem entrar em loop
    await ep.handleMessagesUpdate('tenant-nack', 'inst-nack', fakeSock, [
        {
            key: { id: '3EB0AUDIO463_RETRY1', remoteJid: '37082898640992@lid', fromMe: true },
            update: { status: 0, messageStubParameters: ['463'] }
        }
    ]);
    assert.equal(sentRetries.length, 1, 'Não deve fazer 2º retry 463');
    assert.equal(dbMessages[1].status, 'error', 'Segundo NACK 463 deve marcar mensagem como error');
});

test('forwardInternalInstanceRequest usa timeout padrão >= 14000ms (cobre Signal frio de 7-10s) e repassa HTTP 422 sem enfileirar no Outbox', async (t) => {
    const alphaInstanceId = Array.from(ALPHA_INSTANCES)[0];
    const origEnv = process.env.APP_ENV;
    process.env.APP_ENV = 'production';
    t.after(() => {
        if (origEnv === undefined) delete process.env.APP_ENV;
        else process.env.APP_ENV = origEnv;
    });

    const ownerApp = express();
    ownerApp.use(express.json());
    ownerApp.post('/api/v1/instances/:id/invoke', async (req, res) => {
        if (req.body?.simulateUnregistered) {
            return res.status(422).json({
                error: 'Este número de telefone não possui conta ativa no WhatsApp.',
                code: 'WHATSAPP_NUMBER_NOT_REGISTERED',
                existsOnWhatsApp: false
            });
        }
        res.status(200).json({ ok: true, key: { id: 'COLD_SIGNAL_OK' } });
    });
    const ownerUrl = await listen(t, ownerApp);

    let capturedStatus = null;
    let capturedPayload = null;
    const mockReq = {
        method: 'POST',
        originalUrl: `/api/v1/instances/${alphaInstanceId}/invoke`,
        headers: { apikey: 'test-key' },
        body: { simulateUnregistered: true }
    };
    const mockRes = {
        status(s) { capturedStatus = s; return this; },
        setHeader() { return this; },
        send(p) { capturedPayload = p; return this; }
    };

    const handled422 = await forwardInternalInstanceRequest(mockReq, mockRes, alphaInstanceId, {
        alphaUrl: ownerUrl,
        nodeId: 'production-worker'
    });
    assert.equal(handled422, true, 'HTTP 422 definitivo do nó proprietário deve ser repassado sem cair em fallback Outbox');
    assert.equal(capturedStatus, 422);
    assert.equal(JSON.parse(capturedPayload).code, 'WHATSAPP_NUMBER_NOT_REGISTERED');
});

test('QueueProcessor.markOutboxFailureInMessages propaga falha de wa_outgoing_messages para messages.status=error e publica message.update', async (t) => {
    assert.equal(typeof queueProcessor.markOutboxFailureInMessages, 'function');

    const origFrom = supabase.from;
    const origPublish = realtime.publishInboxEvent;

    const existingMessages = [
        {
            id: 'msg-edge-1',
            tenant_id: 'tenant-q',
            instance_id: 'inst-q',
            whatsapp_message_id: 'EDGE_aabbccdd11223344556677889900aabb',
            status: 'pending',
            raw_payload: {}
        }
    ];
    const events = [];
    realtime.publishInboxEvent = async (tenantId, event, payload) => {
        events.push({ tenantId, event, payload });
    };
    supabase.from = (table) => {
        const q = { filters: [] };
        const match = (r) => q.filters.every(([op, col, val]) => {
            if (op === 'eq') return r[col] === val;
            if (op === 'in') return Array.isArray(val) && val.includes(r[col]);
            return true;
        });
        const chain = {
            select() { return chain; },
            eq(c, v) { q.filters.push(['eq', c, v]); return chain; },
            in(c, v) { q.filters.push(['in', c, v]); return chain; },
            or() { return chain; },
            order() { return chain; },
            limit() { return chain; },
            update(data) {
                q.op = 'update';
                q.updateData = data;
                return chain;
            },
            upsert() { return chain; },
            async maybeSingle() {
                if (q.op === 'update' && table === 'messages') {
                    for (const row of existingMessages) {
                        if (match(row)) Object.assign(row, q.updateData);
                    }
                }
                return { data: table === 'messages' ? (existingMessages.find(match) || null) : null, error: null };
            },
            then(resolve, reject) {
                if (q.op === 'update' && table === 'messages') {
                    for (const row of existingMessages) {
                        if (match(row)) Object.assign(row, q.updateData);
                    }
                }
                return Promise.resolve({
                    data: table === 'messages' ? existingMessages.filter(match) : [],
                    error: null
                }).then(resolve, reject);
            }
        };
        return chain;
    };

    t.after(() => {
        supabase.from = origFrom;
        realtime.publishInboxEvent = origPublish;
    });

    await queueProcessor.markOutboxFailureInMessages(
        {
            id: 'aabbccdd-1122-3344-5566-77889900aabb',
            tenant_id: 'tenant-q',
            instance_id: 'inst-q',
            chat_jid: '5511999990000@s.whatsapp.net',
            message_type: 'text',
            body: 'Mensagem expirada',
            options: { clientMessageId: 'client-uuid-1' }
        },
        'Expirada por tempo limite de contingência (> 10min)'
    );

    assert.equal(existingMessages[0].status, 'error');
    assert.ok(events.some(e => e.event === 'message.update' && e.payload.status === 'error' && e.payload.errorMessage));
});

test('EventProcessor P0.1: preserva @lid puro em contacts.whatsapp_jid sem fabricar @s.whatsapp.net falso e cura contato LID disfarçado quando telefone real é descoberto', async (t) => {
    const origFrom = supabase.from;
    const origPublish = realtime.publishInboxEvent;

    const dbContacts = [
        {
            id: '22222222-2222-4222-8222-000000000208',
            tenant_id: 'tenant-lid-heal',
            instance_id: 'inst-lid-heal',
            phone: '94511158055023',
            name: 'Cliente Disfarçado',
            whatsapp_jid: '94511158055023@s.whatsapp.net'
        }
    ];
    const dbConversations = [];
    const dbMessages = [];

    realtime.publishInboxEvent = async () => {};
    supabase.from = (table) => {
        const q = { op: 'select', filters: [], payload: null };
        const match = (row) => q.filters.every(([op, col, val]) => {
            if (op === 'eq') return row[col] === val;
            if (op === 'neq') return row[col] !== val;
            if (op === 'in') return Array.isArray(val) && val.includes(row[col]);
            return true;
        });
        const getStore = () => {
            if (table === 'contacts') return dbContacts;
            if (table === 'conversations') return dbConversations;
            if (table === 'messages') return dbMessages;
            if (table === 'whatsapp_instances') return [{ id: 'inst-lid-heal', tenant_id: 'tenant-lid-heal', settings: {} }];
            return [];
        };
        const chain = {
            select() { return chain; },
            eq(c, v) { q.filters.push(['eq', c, v]); return chain; },
            neq(c, v) { q.filters.push(['neq', c, v]); return chain; },
            in(c, v) { q.filters.push(['in', c, v]); return chain; },
            or() { return chain; },
            not() { return chain; },
            filter() { return chain; },
            gte() { return chain; },
            order() { return chain; },
            limit() { return chain; },
            insert(payload) {
                q.op = 'insert';
                const rows = Array.isArray(payload) ? payload : [payload];
                const store = getStore();
                const saved = rows.map((r, i) => ({ id: r.id || `gen-${store.length + i + 1}`, ...r }));
                store.push(...saved);
                q.result = saved;
                return chain;
            },
            upsert(payload, opts = {}) {
                q.op = 'upsert';
                const rows = Array.isArray(payload) ? payload : [payload];
                const store = getStore();
                const saved = [];
                for (const r of rows) {
                    const idx = store.findIndex((existing) =>
                        opts.onConflict === 'id'
                            ? existing.id === r.id
                            : (existing.id === r.id || (existing.tenant_id === r.tenant_id && existing.phone === r.phone))
                    );
                    if (idx >= 0) {
                        store[idx] = { ...store[idx], ...r };
                        saved.push(store[idx]);
                    } else {
                        const created = { id: r.id || `gen-${store.length + 1}`, ...r };
                        store.push(created);
                        saved.push(created);
                    }
                }
                q.result = saved;
                return chain;
            },
            update(data) {
                q.op = 'update';
                const store = getStore();
                const updated = [];
                for (const row of store) {
                    if (match(row)) {
                        Object.assign(row, data);
                        updated.push(row);
                    }
                }
                q.result = updated;
                return chain;
            },
            async single() {
                const rows = q.result || getStore().filter(match);
                return { data: rows[0] || null, error: null };
            },
            async maybeSingle() {
                const rows = q.result || getStore().filter(match);
                return { data: rows[0] || null, error: null };
            },
            then(resolve, reject) {
                const rows = q.result || getStore().filter(match);
                return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
            }
        };
        return chain;
    };

    t.after(() => {
        supabase.from = origFrom;
        realtime.publishInboxEvent = origPublish;
    });

    const ep = new EventProcessor({ startBackgroundLoops: false });
    ep.resolveLidToPhone = async (_instId, jid) => {
        if (jid.startsWith('94511158055023')) return '5511980672856@s.whatsapp.net';
        return null; // 76609751105641@lid tem número oculto pela Meta
    };

    const fakeSock = { user: { id: '5511947758860:1@s.whatsapp.net' } };

    // 1) Cliente @lid puro com telefone oculto (CTWA Ads) -> deve manter whatsapp_jid = '76609751105641@lid'
    await ep.handleMessageUpsert('tenant-lid-heal', 'inst-lid-heal', fakeSock, {
        type: 'reconcile',
        messages: [
            {
                key: { id: '3EB0PURELID1', remoteJid: '76609751105641:4@lid', fromMe: false },
                pushName: 'Anúncio Meta',
                messageTimestamp: Math.floor(Date.now() / 1000) - 120,
                message: { conversation: 'Quero saber o preço' }
            },
            // 2) Cliente cujo contato antigo estava corrompido com LID 94511158055023@s.whatsapp.net e agora resolveu para 5511980672856
            {
                key: { id: '3EB0HEALLID1', remoteJid: '94511158055023:2@lid', fromMe: false },
                pushName: 'Paulo Real',
                messageTimestamp: Math.floor(Date.now() / 1000) - 120,
                message: { conversation: 'Oi, voltei!' }
            }
        ]
    });
    await ep.flushQueue();

    const pureLidContact = dbContacts.find(c => c.phone === '76609751105641');
    assert.ok(pureLidContact, 'Contato @lid puro deve ser criado');
    assert.equal(pureLidContact.whatsapp_jid, '76609751105641@lid', 'NUNCA deve fabricar 76609751105641@s.whatsapp.net');
    assert.equal(pureLidContact.metadata?.lid_jid, '76609751105641@lid');

    const healedContact = dbContacts.find(c => c.id === '22222222-2222-4222-8222-000000000208');
    assert.equal(healedContact.phone, '5511980672856', 'Deve curar phone do contato corrompido com LID');
    assert.equal(healedContact.whatsapp_jid, '5511980672856@s.whatsapp.net', 'Deve curar whatsapp_jid para o telefone real');
});

test('EventProcessor Categorias A e B (#46): ACK 3/4 vindo de @lid atualiza messages por (instance_id, whatsapp_message_id) e preserva/avança status em mensagens editadas', async (t) => {
    const origFrom = supabase.from;
    const origPublish = realtime.publishInboxEvent;

    const dbMessages = [
        {
            id: '33333333-3333-4333-8333-000000000001',
            tenant_id: 'tenant-ack',
            instance_id: 'inst-hbi',
            direction: 'outbound',
            status: 'SERVER_ACK',
            whatsapp_message_id: '3EB0HBILIDIMG1',
            text_content: '📸 Imagem / Foto',
            raw_payload: {}
        },
        {
            id: '33333333-3333-4333-8333-000000000002',
            tenant_id: 'tenant-ack',
            instance_id: 'inst-hbi',
            direction: 'outbound',
            status: 'SERVER_ACK',
            whatsapp_message_id: '3EB0EDITEDMSG1',
            text_content: 'Texto original',
            raw_payload: {}
        }
    ];

    realtime.publishInboxEvent = async () => {};
    supabase.from = (table) => {
        const q = { filters: [] };
        const match = (r) => q.filters.every(([op, col, val]) => {
            if (op === 'eq') return r[col] === val;
            if (op === 'in') return Array.isArray(val) && val.includes(r[col]);
            return true;
        });
        const chain = {
            select() { return chain; },
            eq(c, v) { q.filters.push(['eq', c, v]); return chain; },
            in(c, v) { q.filters.push(['in', c, v]); return chain; },
            update(data) {
                q.op = 'update';
                q.updateData = data;
                return chain;
            },
            upsert() { return chain; },
            async single() {
                if (table === 'whatsapp_instances') return { data: { settings: {}, tenant_id: 'tenant-ack' }, error: null };
                return { data: dbMessages.find(match) || null, error: null };
            },
            async maybeSingle() {
                if (q.op === 'update' && table === 'messages') {
                    for (const row of dbMessages) {
                        if (match(row)) Object.assign(row, q.updateData);
                    }
                }
                return { data: table === 'messages' ? (dbMessages.find(match) || null) : null, error: null };
            },
            then(resolve, reject) {
                if (q.op === 'update' && table === 'messages') {
                    for (const row of dbMessages) {
                        if (match(row)) Object.assign(row, q.updateData);
                    }
                }
                return Promise.resolve({ data: table === 'messages' ? dbMessages.filter(match) : [], error: null }).then(resolve, reject);
            }
        };
        return chain;
    };

    t.after(() => {
        supabase.from = origFrom;
        realtime.publishInboxEvent = origPublish;
    });

    const ep = new EventProcessor({ startBackgroundLoops: false });

    // Edição via protocolMessage (MESSAGE_EDIT = 14) não pode sobrescrever delivered para 'edited' nem impedir avanço para read
    dbMessages[1].status = 'delivered';
    await ep.handleMessageUpsert('tenant-ack', 'inst-hbi', { user: { id: '553496688865:1@s.whatsapp.net' } }, {
        type: 'notify',
        messages: [
            {
                key: { id: '3EB0EDITSTANZA99', remoteJid: '5515992719181@s.whatsapp.net', fromMe: true },
                messageTimestamp: Math.floor(Date.now() / 1000),
                message: {
                    protocolMessage: {
                        type: 14,
                        key: { id: '3EB0EDITEDMSG1', remoteJid: '5515992719181@s.whatsapp.net', fromMe: true },
                        editedMessage: { conversation: 'Texto corrigido ao vivo' }
                    }
                }
            }
        ]
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(dbMessages[1].text_content, 'Texto corrigido ao vivo');
    assert.equal(dbMessages[1].raw_payload?.is_edited, true);
    assert.equal(dbMessages[1].status, 'delivered', 'Edição nunca deve regredir mensagem já entregue para status=edited');

    // ACK 3 (delivered) vindo de @lid + ACK 4 (read) na mensagem editada
    await ep.handleMessagesUpdate('tenant-ack', 'inst-hbi', {}, [
        {
            key: { id: '3EB0HBILIDIMG1', remoteJid: '220173646700612:14@lid', fromMe: true },
            update: { status: 3 }
        },
        {
            key: { id: '3EB0EDITEDMSG1', remoteJid: '5515992719181@s.whatsapp.net', fromMe: true },
            update: { status: 4 }
        }
    ]);

    // Retrocede o timestamp na fila de status para permitir flush imediato (>400ms guard)
    for (const entry of ep.statusUpdateQueue.values()) {
        entry.timestamp -= 1000;
    }
    await ep.flushStatusQueue();

    assert.equal(dbMessages[0].status, 'delivered', 'ACK 3 via @lid deve atualizar messages.status para delivered');
    assert.equal(dbMessages[1].status, 'read', 'Mensagem com is_edited:true deve atualizar status normalmente para read');
});

test('API Gateway instances.js (/invoke, /send-media-url, /send-media): retorna HTTP 422 para número sem WhatsApp, resolve 8/9 dígitos e chama activeSock.sendMessage preservando quoted', async (t) => {
    clearResolvedJidCache();
    const origFrom = supabase.from;
    const origPublish = realtime.publishInboxEvent;
    const origStorage = supabase.storage;
    const INST_ID = '99999999-1111-4111-8111-999999999999';
    const TENANT_ID = '88888888-1111-4111-8111-888888888888';

    const sendMessageCalls = [];
    const originalSendCalls = [];
    const fakeSock = {
        user: { id: '5511947758860:1@s.whatsapp.net' },
        authState: { creds: { me: { id: '5511947758860:1@s.whatsapp.net' } }, keys: { async get() { return {}; } } },
        ws: { isOpen: true, readyState: 1 },
        async onWhatsApp(...nums) {
            if (nums.some(n => String(n).includes('551141351987'))) {
                return [{ jid: '551141351987@s.whatsapp.net', exists: false }];
            }
            if (nums.includes('553899282853')) {
                return [{ jid: '553899282853@s.whatsapp.net', exists: true }];
            }
            return [{ jid: `${String(nums[0]).split('@')[0]}@s.whatsapp.net`, exists: true }];
        },
        async sendMessage(jid, content, opts) {
            sendMessageCalls.push({ jid, content, opts });
            return { key: { id: `WA_SEQ_${sendMessageCalls.length}`, remoteJid: jid, fromMe: true }, message: content, messageTimestamp: Math.floor(Date.now() / 1000) };
        },
        async originalSendMessage(jid, content, opts) {
            originalSendCalls.push({ jid, content, opts });
            return { key: { id: `WA_ORIG_${originalSendCalls.length}`, remoteJid: jid, fromMe: true }, message: content, messageTimestamp: Math.floor(Date.now() / 1000) };
        }
    };

    sessionManager.sessions.set(INST_ID, { sock: fakeSock, tenantId: TENANT_ID });
    realtime.publishInboxEvent = async () => {};
    supabase.storage = {
        from() {
            return {
                async upload() { return { data: { path: 'ok' }, error: null }; },
                getPublicUrl() { return { data: { publicUrl: 'https://storage.test/chat_media/doc.pdf' } }; }
            };
        }
    };
    supabase.from = (table) => {
        const chain = {
            select() { return chain; },
            eq() { return chain; },
            in() { return chain; },
            or() { return chain; },
            order() { return chain; },
            limit() { return chain; },
            insert() { return chain; },
            upsert() { return chain; },
            update() { return chain; },
            async maybeSingle() {
                if (table === 'whatsapp_instances') {
                    return {
                        data: { id: INST_ID, tenant_id: TENANT_ID, api_key: 'inst-secret-key', status: 'connected', display_name: 'Financeiro' },
                        error: null
                    };
                }
                return { data: null, error: null };
            },
            async single() {
                return { data: { id: 'outbox-1', tenant_id: TENANT_ID, settings: {} }, error: null };
            },
            then(resolve, reject) {
                return Promise.resolve({ data: [], error: null }).then(resolve, reject);
            }
        };
        return chain;
    };

    t.after(() => {
        sessionManager.sessions.delete(INST_ID);
        supabase.from = origFrom;
        supabase.storage = origStorage;
        realtime.publishInboxEvent = origPublish;
    });

    const app = express();
    app.use(express.json());
    app.use('/api/v1', instancesRouter);
    const baseUrl = await listen(t, app);

    // Mini servidor HTTP local para servir um PDF no teste de /send-media-url
    const mediaSrv = express();
    mediaSrv.get('/boleto.pdf', (_req, res) => {
        res.setHeader('Content-Type', 'application/pdf');
        res.send(Buffer.from('%PDF-1.4 fake pdf'));
    });
    const mediaBase = await listen(t, mediaSrv);

    // 1) /invoke para telefone fixo sem WhatsApp -> HTTP 422 WHATSAPP_NUMBER_NOT_REGISTERED
    const r422Invoke = await fetch(`${baseUrl}/api/v1/instances/${INST_ID}/invoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: 'inst-secret-key', 'x-tenant-id': TENANT_ID },
        body: JSON.stringify({ method: 'sendMessage', args: ['551141351987@s.whatsapp.net', { text: 'Teste fixo' }] })
    });
    assert.equal(r422Invoke.status, 422);
    const body422 = await r422Invoke.json();
    assert.equal(body422.code, 'WHATSAPP_NUMBER_NOT_REGISTERED');
    assert.equal(body422.existsOnWhatsApp, false);

    // 2) /send-media-url para telefone fixo sem WhatsApp -> HTTP 422
    const r422MediaUrl = await fetch(`${baseUrl}/api/v1/instances/${INST_ID}/send-media-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: 'inst-secret-key', 'x-tenant-id': TENANT_ID },
        body: JSON.stringify({ jid: '551141351987', mediaUrl: `${mediaBase}/boleto.pdf`, messageType: 'document', fileName: 'boleto.pdf' })
    });
    assert.equal(r422MediaUrl.status, 422);

    // 3) /invoke com quoted e DDD 38 -> usa activeSock.sendMessage (NÃO originalSendMessage!) + resolve 8 dígitos + repassa quoted
    const quotedObj = { key: { id: 'MSG_CITADA_1', remoteJid: '553899282853@s.whatsapp.net', fromMe: false }, message: { conversation: 'Oi' } };
    const rOkInvoke = await fetch(`${baseUrl}/api/v1/instances/${INST_ID}/invoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: 'inst-secret-key', 'x-tenant-id': TENANT_ID },
        body: JSON.stringify({
            method: 'sendMessage',
            args: ['5538999282853@s.whatsapp.net', { text: 'Resposta citada' }, { quoted: quotedObj }]
        })
    });
    assert.equal(rOkInvoke.status, 200);
    assert.equal(originalSendCalls.length, 0, 'Não deve chamar originalSendMessage diretamente');
    assert.equal(sendMessageCalls.length, 1);
    assert.equal(sendMessageCalls[0].jid, '553899282853@s.whatsapp.net');
    assert.deepEqual(sendMessageCalls[0].opts?.quoted, quotedObj);

    // 4) /send-media-url e /send-media para DDD 38 (5538999282853) -> resolvem 553899282853@s.whatsapp.net e passam por activeSock.sendMessage
    const rOkMediaUrl = await fetch(`${baseUrl}/api/v1/instances/${INST_ID}/send-media-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: 'inst-secret-key', 'x-tenant-id': TENANT_ID },
        body: JSON.stringify({ jid: '5538999282853', mediaUrl: `${mediaBase}/boleto.pdf`, messageType: 'document', fileName: 'boleto.pdf' })
    });
    assert.equal(rOkMediaUrl.status, 200);
    assert.equal(sendMessageCalls.length, 2);
    assert.equal(sendMessageCalls[1].jid, '553899282853@s.whatsapp.net');

    const form = new FormData();
    form.append('jid', '5538999282853');
    form.append('messageType', 'document');
    form.append('caption', 'Segue PDF');
    form.append('media', new Blob([Buffer.from('%PDF-1.4 upload')], { type: 'application/pdf' }), 'fatura.pdf');
    const rOkSendMedia = await fetch(`${baseUrl}/api/v1/instances/${INST_ID}/send-media`, {
        method: 'POST',
        headers: { apikey: 'inst-secret-key', 'x-tenant-id': TENANT_ID },
        body: form
    });
    assert.equal(rOkSendMedia.status, 200);
    assert.equal(originalSendCalls.length, 0, '/send-media também deve usar activeSock.sendMessage');
    assert.equal(sendMessageCalls.length, 3);
    assert.equal(sendMessageCalls[2].jid, '553899282853@s.whatsapp.net');
});


