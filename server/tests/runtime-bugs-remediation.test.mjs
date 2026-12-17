import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.NODE_TEST_CONTEXT = '1';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';

const { AutoRagTrainer } = await import('../src/automation-worker/auto-rag-trainer.js');
const { isInstanceDueForWeeklyRagSync, WeeklyInboxRagScheduler } = await import('../src/automation-worker/weekly-rag-sync-scheduler.js');
const { resolveLiveSessionFromManager } = await import('../src/voucher-engine/index.js');
const { resolveAndValidateTargetJid, clearResolvedJidCache } = await import('../src/supabase.js');
const { createPublicRestRouter } = await import('../src/api-gateway/public-rest.js');
const messagesSendMod = await import('../../baileys-core/lib/Socket/messages-send.js');

test('AutoRagTrainer: _executeTraining nunca lança ReferenceError contactData/conversationData mesmo sem mock de contacts', async () => {
    const trainer = new AutoRagTrainer();
    const insertedChunks = [];

    const mockSupabase = {
        from(table) {
            if (table === 'conversations') {
                return {
                    select() { return this; },
                    eq() { return this; },
                    maybeSingle: async () => ({
                        data: { instance_id: 'inst-1', contact_id: 'contact-99' },
                        error: null
                    })
                };
            }
            if (table === 'messages') {
                return {
                    select() { return this; },
                    eq() { return this; },
                    neq() { return this; },
                    order() { return this; },
                    limit: async () => ({
                        data: [
                            {
                                id: 'm2',
                                sender_type: 'human',
                                direction: 'outbound',
                                message_type: 'text',
                                text_content: 'O totem com gabinete em aço acompanha mini PC Windows 11 e tela touch.',
                                timestamp: '2026-12-17T12:05:00Z'
                            },
                            {
                                id: 'm1',
                                sender_type: 'client',
                                direction: 'inbound',
                                message_type: 'text',
                                text_content: 'Qual sistema operacional vem no totem de vocês?',
                                timestamp: '2026-12-17T12:00:00Z'
                            }
                        ],
                        error: null
                    })
                };
            }
            if (table === 'knowledge_documents') {
                return {
                    select() { return this; },
                    eq() { return this; },
                    is() { return this; },
                    order() { return this; },
                    limit() { return this; },
                    maybeSingle: async () => ({ data: { id: 'doc-1', metadata: {} }, error: null }),
                    update() { return { eq: async () => ({ error: null }) }; }
                };
            }
            if (table === 'knowledge_chunks') {
                return {
                    select() { return this; },
                    eq() { return this; },
                    order() { return this; },
                    range: async () => ({ data: [], error: null }),
                    insert: async (row) => {
                        insertedChunks.push(row);
                        return { error: null };
                    }
                };
            }
            // Simula ausência ou erro transitório na consulta de contacts sem abortar
            if (table === 'contacts') {
                return {
                    select() { return this; },
                    eq() { return this; },
                    maybeSingle: async () => ({ data: null, error: { message: 'table omitted' } })
                };
            }
            throw new Error(`Unexpected table ${table}`);
        },
        rpc: async () => ({ data: [], error: null })
    };

    const res = await trainer.trainFromResolvedConversation('tenant-1', 'conv-1', {
        supabase: mockSupabase,
        resolveKeyFn: async () => 'fake-key',
        generateContentFn: async () => 'O totem de autoatendimento com gabinete em aço acompanha mini PC Windows 11 e tela touchscreen.',
        embedFn: async () => Array.from({ length: 384 }, () => 0.04)
    });

    assert.equal(res.insertedCount, 1);
    assert.equal(insertedChunks.length, 1);
});

test('WeeklyInboxRagScheduler: rejeita tenant_id NIL UUID (00000000-0000-0000-0000-000000000000) como Comercial 2', async () => {
    const comercial2Orphan = {
        id: 'bb07376b-5186-4747-aadd-2736e06a0961',
        tenant_id: '00000000-0000-0000-0000-000000000000',
        display_name: 'Comercial 2',
        status: 'connected',
        auto_rag_sync_enabled: true
    };
    assert.equal(isInstanceDueForWeeklyRagSync(comercial2Orphan), false);

    let analyzerCalled = 0;
    const scheduler = new WeeklyInboxRagScheduler({
        supabase: {
            from() {
                return {
                    select: async () => ({ data: [comercial2Orphan], error: null })
                };
            }
        },
        startInboxDeepAnalysis: async () => {
            analyzerCalled++;
            return { ok: true };
        }
    });

    const summary = await scheduler.runWeeklySyncCycle('2026-12-17T22:00:00Z');
    assert.equal(summary.dueCount, 0);
    assert.equal(analyzerCalled, 0);
});

test('VoucherEngine resolveLiveSessionFromManager suporta SessionManager real (.sessions Map e .getSocket) sem sessionManager.getSession', () => {
    const fakeSock = {
        ws: { isOpen: true },
        user: { id: '5511999999999:1@s.whatsapp.net' },
        sendMessage: async () => ({ key: { id: 'MSG1' } })
    };
    const realShapeManager = {
        sessions: new Map([
            ['inst-1', { sock: fakeSock, tenantId: 'tenant-1', createdAt: 123 }]
        ]),
        getSocket(id) {
            return id === 'inst-1' ? fakeSock : null;
        }
    };

    const resolved = resolveLiveSessionFromManager(realShapeManager, 'inst-1');
    assert.ok(resolved);
    assert.equal(resolved.tenantId, 'tenant-1');
    assert.equal(resolved.status, 'connected');
    assert.equal(resolved.socket, fakeSock);
    assert.equal(resolved.sock, fakeSock);
    assert.equal(resolveLiveSessionFromManager(realShapeManager, 'missing'), null);
});

test('resolveAndValidateTargetJid e public-rest /message/sendText rejeitam 5500000000000 e número sem WhatsApp antes de sock.sendMessage ou Outbox', async (t) => {
    clearResolvedJidCache();

    let onWaCalls = 0;
    const mockSockNoCall = {
        user: { id: '5511994601441:4@s.whatsapp.net' },
        authState: { creds: { me: { id: '5511994601441:4@s.whatsapp.net' } } },
        ws: { isOpen: true },
        async onWhatsApp(jid) {
            onWaCalls++;
            if (String(jid).includes('5511991566588')) {
                return [{ jid, exists: false }];
            }
            return [{ jid, exists: true }];
        }
    };

    const placeholderRes = await resolveAndValidateTargetJid(mockSockNoCall, '5500000000000', 'tenant-1');
    assert.equal(placeholderRes.exists, false);
    assert.equal(onWaCalls, 0, 'Número fantasma DDD 00 / zeros não deve sequer disparar onWhatsApp');

    const zeroRes = await resolveAndValidateTargetJid(mockSockNoCall, '00000000000', 'tenant-1');
    assert.equal(zeroRes.exists, false);

    // Testa rota HTTP /message/sendText com número fantasma e número não registrado
    let sendMessageCalls = 0;
    let enqueueCalls = 0;

    const app = express();
    app.use(express.json());
    const instRow = {
        id: '9a0b2a5a-50c9-409a-b393-23dd6cd1cfe0',
        tenant_id: '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21',
        display_name: 'rocksticks',
        api_key: 'sk_test_123',
        status: 'connected'
    };

    const router = createPublicRestRouter({
        supabase: {
            from(table) {
                if (table === 'whatsapp_instances') {
                    return {
                        select() { return this; },
                        eq() { return this; },
                        ilike() { return this; },
                        maybeSingle: async () => ({ data: instRow, error: null }),
                        limit: async () => ({ data: [instRow], error: null })
                    };
                }
                return {
                    select() { return this; },
                    eq() { return this; },
                    limit() { return this; },
                    maybeSingle: async () => ({ data: null, error: null }),
                    insert: async () => ({ error: null }),
                    update() { return { eq: async () => ({ error: null }) }; }
                };
            }
        },
        sessionManager: {
            sessions: new Map([[instRow.id, {
                tenantId: instRow.tenant_id,
                sock: {
                    ...mockSockNoCall,
                    sendMessage: async () => {
                        sendMessageCalls++;
                        return { key: { id: 'BAD' } };
                    }
                }
            }]]),
            hasValidSavedCredentials: async () => true,
            enqueueMessage: async () => {
                enqueueCalls++;
                return { id: 'q1' };
            }
        },
        isInstanceAllowed: () => true,
        isSocketOpenFn: () => true
    });
    app.use('/', router);

    const server = app.listen(0);
    t.after(() => server.close());
    const port = server.address().port;

    const r1 = await fetch(`http://127.0.0.1:${port}/message/sendText/${instRow.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: 'sk_test_123' },
        body: JSON.stringify({ number: '00000000000', text: 'Olá teste' })
    });
    assert.equal(r1.status, 422);
    const b1 = await r1.json();
    assert.equal(b1.code, 'WHATSAPP_NUMBER_NOT_REGISTERED');

    const r2 = await fetch(`http://127.0.0.1:${port}/message/sendText/${instRow.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: 'sk_test_123' },
        body: JSON.stringify({ number: '5511991566588', text: 'Olá teste' })
    });
    assert.equal(r2.status, 422);
    const b2 = await r2.json();
    assert.equal(b2.code, 'WHATSAPP_NUMBER_NOT_REGISTERED');

    assert.equal(sendMessageCalls, 0, 'sock.sendMessage nunca deve ser chamado para número inexistente');
    assert.equal(enqueueCalls, 0, 'Outbox não deve receber número comprovadamente sem WhatsApp');
});

test('baileys-core: isola bad-request em lote no assertSessions e não força targetPrimaryJid sem device válido', async () => {
    assert.equal(
        typeof messagesSendMod.shouldEnsureTargetPrimaryDevice,
        'function',
        'shouldEnsureTargetPrimaryDevice deve ser exportada pelo baileys-core'
    );
    assert.equal(
        typeof messagesSendMod.executeAssertSessionsQueryWithIsolation,
        'function',
        'executeAssertSessionsQueryWithIsolation deve ser exportada pelo baileys-core'
    );

    // 1. Não força :0 para target sem nenhum device encontrado no USync (evita bad-request em conta inexistente)
    assert.equal(
        messagesSendMod.shouldEnsureTargetPrimaryDevice({
            devices: [{ user: '5511994601441', device: 0, jid: '5511994601441:0@s.whatsapp.net' }],
            targetUser: '5500000000000',
            targetPrimaryJid: '5500000000000:0@s.whatsapp.net',
            meId: '5511994601441:4@s.whatsapp.net',
            meLid: undefined,
            usedUsyncLookup: true
        }),
        false
    );

    // Quando o target tem ao menos 1 companion device retornado no USync, mas faltou :0, ainda garante :0
    assert.equal(
        messagesSendMod.shouldEnsureTargetPrimaryDevice({
            devices: [{ user: '5511975960999', device: 22, jid: '5511975960999:22@s.whatsapp.net' }],
            targetUser: '5511975960999',
            targetPrimaryJid: '5511975960999:0@s.whatsapp.net',
            meId: '5511947758860:1@s.whatsapp.net',
            meLid: undefined,
            usedUsyncLookup: true
        }),
        true
    );

    // 2. Isolamento de bad-request em lote: 1 JID inválido não pode abortar os outros JIDs válidos
    const queriedBatches = [];
    const parsedResults = [];
    const warnings = [];
    const didFetch = await messagesSendMod.executeAssertSessionsQueryWithIsolation({
        wireJids: ['valid-user@lid', '5500000000000:0@s.whatsapp.net'],
        force: false,
        logger: { warn: (...args) => warnings.push(args) },
        runQuery: async (batch) => {
            queriedBatches.push(batch);
            if (batch.includes('5500000000000:0@s.whatsapp.net')) {
                throw new Error('bad-request');
            }
            return { tag: 'iq', attrs: { type: 'result' }, content: batch };
        },
        injectSessions: async (res) => {
            parsedResults.push(res.content);
        }
    });

    assert.equal(didFetch, true);
    assert.deepEqual(parsedResults, [['valid-user@lid']]);
    assert.ok(queriedBatches.length >= 2);
});
