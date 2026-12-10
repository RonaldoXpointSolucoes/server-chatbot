import test from 'node:test';
import assert from 'node:assert/strict';
import {
    createOutboundDedupGuard,
    normalizeClientMessageId,
    normalizeDedupRecipient,
    checkDatabaseOutboundDuplicate,
    isNonIdempotentMessageRestInsert
} from '../src/session-manager/outbound-dedup-guard.js';

const INST_ID = 'b00f4ecc-b9c5-488d-9b7c-90e2189a1f4d';
const FABIO_JID = '5511947666333@s.whatsapp.net';
const MSG_BODY = '*Arthur de Sousa Santana:*\n\nOlá Fábio tudo bem?';

test('normalizeClientMessageId aceita apenas UUIDs validos e normalizeDedupRecipient unifica 8/9 digitos BR', () => {
    const validUuid = '311f6029-f31b-4213-a5ea-abb36cad51d5';
    assert.equal(normalizeClientMessageId(validUuid.toUpperCase()), validUuid);
    assert.equal(normalizeClientMessageId('not-a-uuid'), null);
    assert.equal(normalizeClientMessageId(''), null);

    // 554198058070 (8 digitos) vs 5541998058070 (9 digitos) -> mesma chave canonica
    assert.equal(
        normalizeDedupRecipient('554198058070@s.whatsapp.net'),
        normalizeDedupRecipient('5541998058070@s.whatsapp.net')
    );
    // Grupos preservam o JID exato
    assert.equal(normalizeDedupRecipient('120363041234567890@g.us'), '120363041234567890@g.us');
});

test('isNonIdempotentMessageRestInsert bloqueia retry de POST sem on_conflict em wa_outgoing_messages e messages', () => {
    assert.equal(
        isNonIdempotentMessageRestInsert('https://proj.supabase.co/rest/v1/wa_outgoing_messages?select=*', 'POST'),
        true
    );
    assert.equal(
        isNonIdempotentMessageRestInsert('https://proj.supabase.co/rest/v1/messages', 'POST'),
        true
    );
    assert.equal(
        isNonIdempotentMessageRestInsert('https://proj.supabase.co/rest/v1/wa_outgoing_messages?on_conflict=id', 'POST'),
        false
    );
    assert.equal(
        isNonIdempotentMessageRestInsert('https://proj.supabase.co/rest/v1/wa_outgoing_messages?status=eq.pending', 'GET'),
        false
    );
    assert.equal(
        isNonIdempotentMessageRestInsert('https://proj.supabase.co/rest/v1/wa_outgoing_messages?id=eq.123', 'PATCH'),
        false
    );
});

test('createOutboundDedupGuard coalesca envios concorrentes com mesmo clientMessageId e bloqueia reenvio duplicado', async () => {
    let now = 1_700_000_000_000;
    const guard = createOutboundDedupGuard({ nowFn: () => now });
    const clientMsgId = '11111111-2222-4333-8444-555555555555';
    let sendCalls = 0;

    const executeSend = () => guard.runWithClientIdempotency(clientMsgId, async () => {
        sendCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        const res = { key: { id: '3EB01AE44F988565322F2A', remoteJid: FABIO_JID, fromMe: true } };
        guard.markSent({
            instanceId: INST_ID,
            chatJid: FABIO_JID,
            messageType: 'text',
            body: MSG_BODY,
            clientMessageId: clientMsgId,
            whatsappMessageId: res.key.id,
            result: res
        });
        return res;
    });

    const [r1, r2] = await Promise.all([executeSend(), executeSend()]);
    assert.equal(sendCalls, 1, 'Chamadas concorrentes com mesmo clientMessageId devem disparar Baileys apenas 1 vez');
    assert.equal(r1.result.key.id, '3EB01AE44F988565322F2A');
    assert.equal(r2.result.key.id, '3EB01AE44F988565322F2A');
    assert.equal(r2.deduplicated, true);

    // Nova tentativa 15s depois com o mesmo clientMessageId deve retornar o resultado ja enviado sem chamar sendFn
    now += 15_000;
    const dupCheck = guard.checkDuplicate({
        instanceId: INST_ID,
        chatJid: FABIO_JID,
        messageType: 'text',
        body: MSG_BODY,
        clientMessageId: clientMsgId
    });
    assert.equal(dupCheck.duplicate, true);
    assert.equal(dupCheck.reason, 'duplicate_client_message_id_ram');
    assert.equal(dupCheck.whatsappMessageId, '3EB01AE44F988565322F2A');
});

test('createOutboundDedupGuard bloqueia fallback sem clientMessageId dentro de 60s, mas permite 2 cliques distintos ou resposta apos inbound', () => {
    let now = 1_700_000_000_000;
    const guard = createOutboundDedupGuard({ nowFn: () => now });
    const click1Id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const click2Id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    guard.markSent({
        instanceId: INST_ID,
        chatJid: FABIO_JID,
        messageType: 'text',
        body: MSG_BODY,
        clientMessageId: click1Id,
        whatsappMessageId: '3EB0FIRSTSEND'
    });

    // 1. Fallback sem clientMessageId (ex: aba antiga ou retry cego 15s depois) -> BLOQUEADO
    now += 15_360;
    const unkeyedFallback = guard.checkDuplicate({
        instanceId: INST_ID,
        chatJid: FABIO_JID,
        messageType: 'text',
        body: MSG_BODY,
        clientMessageId: null
    });
    assert.equal(unkeyedFallback.duplicate, true);
    assert.equal(unkeyedFallback.whatsappMessageId, '3EB0FIRSTSEND');

    // 2. Segundo clique humano intencional com clientMessageId DIFERENTE -> PERMITIDO
    const secondDistinctClick = guard.checkDuplicate({
        instanceId: INST_ID,
        chatJid: FABIO_JID,
        messageType: 'text',
        body: MSG_BODY,
        clientMessageId: click2Id
    });
    assert.equal(secondDistinctClick.duplicate, false);

    // 3. Mesmo para abas sem clientMessageId, se o cliente respondeu no meio ("Opa"), libera novo envio igual
    guard.markSent({
        instanceId: INST_ID,
        chatJid: FABIO_JID,
        messageType: 'text',
        body: 'Ok',
        clientMessageId: null,
        whatsappMessageId: '3EB0OK1'
    });
    assert.equal(
        guard.checkDuplicate({ instanceId: INST_ID, chatJid: FABIO_JID, messageType: 'text', body: 'Ok', clientMessageId: null }).duplicate,
        true
    );
    guard.recordInboundActivity(INST_ID, FABIO_JID);
    assert.equal(
        guard.checkDuplicate({ instanceId: INST_ID, chatJid: FABIO_JID, messageType: 'text', body: 'Ok', clientMessageId: null }).duplicate,
        false
    );
});

test('checkDatabaseOutboundDuplicate reproduz cenario real Arthur->Fabio (4 linhas no outbox) e bloqueia linhas 2, 3 e 4', async () => {
    const sentRows = [
        {
            id: '311f6029-f31b-4213-a5ea-abb36cad51d5',
            instance_id: INST_ID,
            chat_jid: FABIO_JID,
            message_type: 'text',
            body: MSG_BODY,
            media_url: null,
            status: 'sent',
            sent_at: '2026-12-09T18:24:10.121+00:00',
            created_at: '2026-12-09T18:24:10.143+00:00',
            options: { messageId: '3EB01AE44F988565322F2A' }
        }
    ];

    const mockSupabase = {
        from(table) {
            const filters = [];
            const chain = {
                select() { return chain; },
                eq(col, val) { filters.push(['eq', col, val]); return chain; },
                gte(col, val) { filters.push(['gte', col, val]); return chain; },
                order() { return chain; },
                limit() { return chain; },
                then(resolve, reject) {
                    if (table !== 'wa_outgoing_messages') {
                        return Promise.resolve({ data: [], error: null }).then(resolve, reject);
                    }
                    const matched = sentRows.filter((row) =>
                        filters.every(([op, col, val]) => {
                            if (op === 'eq') return row[col] === val;
                            if (op === 'gte') return new Date(row[col]) >= new Date(val);
                            return true;
                        })
                    );
                    return Promise.resolve({ data: matched, error: null }).then(resolve, reject);
                }
            };
            return chain;
        }
    };

    // Linha 2 (15.3s depois, sem clientMessageId) deve ser bloqueada pelo QueueProcessor
    const dup2 = await checkDatabaseOutboundDuplicate({
        supabase: mockSupabase,
        instanceId: INST_ID,
        chatJid: FABIO_JID,
        messageType: 'text',
        body: MSG_BODY,
        mediaUrl: null,
        clientMessageId: null,
        currentOutboxId: '141225cb-3e49-4156-b694-23dc68661f31',
        nowMs: new Date('2026-12-09T18:24:26.700+00:00').getTime()
    });

    assert.equal(dup2.duplicate, true);
    assert.equal(dup2.whatsappMessageId, '3EB01AE44F988565322F2A');

    // Mas se a linha tiver um clientMessageId explicito DIFERENTE do enviado anteriormente, permite
    sentRows[0].options.clientMessageId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const distinctSend = await checkDatabaseOutboundDuplicate({
        supabase: mockSupabase,
        instanceId: INST_ID,
        chatJid: FABIO_JID,
        messageType: 'text',
        body: MSG_BODY,
        mediaUrl: null,
        clientMessageId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        currentOutboxId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        nowMs: new Date('2026-12-09T18:24:26.700+00:00').getTime()
    });
    assert.equal(distinctSend.duplicate, false);
});

test('Caso Samuel 13:06->13:07: bloqueia retry 57s depois tanto por mesmo clientMessageId quanto por flag isRetry=true mesmo com UUID novo, e calcula budget seguro do Fast-Path', async () => {
    const mod = await import('../src/session-manager/outbound-dedup-guard.js');
    assert.equal(typeof mod.resolveFastPathSendBudgetMs, 'function');

    // Budget de Fast-Path deve garantir folga ampla abaixo do timeout HTTP do cliente (25s), limitando o total <= 14s
    assert.equal(mod.resolveFastPathSendBudgetMs({ elapsedPreFlightMs: 1000 }), 9500);
    assert.equal(mod.resolveFastPathSendBudgetMs({ elapsedPreFlightMs: 9000 }), 5000);
    assert.equal(mod.resolveFastPathSendBudgetMs({ elapsedPreFlightMs: 13000 }), 3500);

    const SAMUEL_JID = '554198058070@s.whatsapp.net';
    const SAMUEL_BODY = '*Arthur de Sousa Santana:*\n\nCombinado então Samuel obrigado.';
    const FIRST_UUID = '77d30f79-9642-472b-b869-95f7286efd77';
    const RETRY_NEW_UUID = 'ab6d1935-6582-4c91-ba9e-3d3ca1be9337';

    let now = new Date('2026-12-10T16:06:05.467Z').getTime();
    const guard = createOutboundDedupGuard({ nowFn: () => now });

    guard.markSent({
        instanceId: INST_ID,
        chatJid: SAMUEL_JID,
        messageType: 'text',
        body: SAMUEL_BODY,
        clientMessageId: FIRST_UUID,
        whatsappMessageId: '3EB0C86DBA3F996966D1E0'
    });

    // Avança 56.035s (16:07:01.502Z)
    now = new Date('2026-12-10T16:07:01.502Z').getTime();

    // 1. Com o mesmo clientMessageId preservado -> BLOQUEADO na RAM
    const sameUuidRetry = guard.checkDuplicate({
        instanceId: INST_ID,
        chatJid: SAMUEL_JID,
        messageType: 'text',
        body: SAMUEL_BODY,
        clientMessageId: FIRST_UUID
    });
    assert.equal(sameUuidRetry.duplicate, true);
    assert.equal(sameUuidRetry.whatsappMessageId, '3EB0C86DBA3F996966D1E0');

    // 2. Com isRetry=true mesmo se o cliente tivesse gerado UUID diferente 56s depois -> BLOQUEADO na RAM (janela de retry de 180s)
    const explicitRetryDifferentUuid = guard.checkDuplicate({
        instanceId: INST_ID,
        chatJid: SAMUEL_JID,
        messageType: 'text',
        body: SAMUEL_BODY,
        clientMessageId: RETRY_NEW_UUID,
        isRetry: true
    });
    assert.equal(explicitRetryDifferentUuid.duplicate, true);
    assert.equal(explicitRetryDifferentUuid.whatsappMessageId, '3EB0C86DBA3F996966D1E0');

    // 3. Mesmo cenário no banco (wa_outgoing_messages) com isRetry=true 56s depois -> BLOQUEADO no DB
    const sentRows = [
        {
            id: FIRST_UUID,
            instance_id: INST_ID,
            chat_jid: SAMUEL_JID,
            message_type: 'text',
            body: SAMUEL_BODY,
            media_url: null,
            status: 'sent',
            sent_at: '2026-12-10T16:06:05.467+00:00',
            created_at: '2026-12-10T16:06:05.493+00:00',
            options: {
                messageId: '3EB0C86DBA3F996966D1E0',
                clientMessageId: FIRST_UUID
            }
        }
    ];
    const mockSupabase = {
        from() {
            const filters = [];
            const chain = {
                select() { return chain; },
                eq(col, val) { filters.push(['eq', col, val]); return chain; },
                gte(col, val) { filters.push(['gte', col, val]); return chain; },
                order() { return chain; },
                limit() { return chain; },
                then(resolve, reject) {
                    const matched = sentRows.filter((row) =>
                        filters.every(([op, col, val]) => {
                            if (op === 'eq') return row[col] === val;
                            if (op === 'gte') return new Date(row[col]) >= new Date(val);
                            return true;
                        })
                    );
                    return Promise.resolve({ data: matched, error: null }).then(resolve, reject);
                }
            };
            return chain;
        }
    };

    const dbRetryDup = await checkDatabaseOutboundDuplicate({
        supabase: mockSupabase,
        instanceId: INST_ID,
        chatJid: SAMUEL_JID,
        messageType: 'text',
        body: SAMUEL_BODY,
        mediaUrl: null,
        clientMessageId: RETRY_NEW_UUID,
        isRetry: true,
        nowMs: now
    });
    assert.equal(dbRetryDup.duplicate, true);
    assert.equal(dbRetryDup.whatsappMessageId, '3EB0C86DBA3F996966D1E0');
});
