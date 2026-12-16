import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { proto, encodeWAMessage, unpadRandomMax16 } from '@whiskeysockets/baileys';
import { MessageRetryManager } from '../../baileys-core/lib/Utils/message-retry-manager.js';
import * as dedupModule from '../src/session-manager/outbound-dedup-guard.js';
import * as sessionManagerModule from '../src/session-manager/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function makeBytes(length, seed = 1) {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
        out[i] = (seed * 31 + i * 17) & 0xff;
    }
    return out;
}

test('P0.3 (RED->GREEN): reviveRawProtoMessage restaura 100% dos bytes Uint8Array apos JSONB round-trip para imageMessage, documentMessage (PDF) e extendedTextMessage', () => {
    assert.equal(
        typeof sessionManagerModule.reviveRawProtoMessage,
        'function',
        'sessionManager deve exportar reviveRawProtoMessage para restaurar payloads JSONB antes de encodeWAMessage'
    );

    const imgMediaKey = makeBytes(32, 3);
    const imgSha256 = makeBytes(32, 5);
    const imgEncSha256 = makeBytes(32, 7);
    const imgThumb = makeBytes(48, 11);
    const msgSecret = makeBytes(32, 13);

    const imageMsg = {
        imageMessage: {
            url: 'https://mmg.whatsapp.net/v/t62.7118-24/123456_n.enc?ccb=11-4&oh=abc',
            mimetype: 'image/jpeg',
            caption: 'Foto do comprovante',
            fileSha256: imgSha256,
            fileLength: 184320,
            height: 1080,
            width: 1080,
            mediaKey: imgMediaKey,
            fileEncSha256: imgEncSha256,
            directPath: '/v/t62.7118-24/123456_n.enc',
            mediaKeyTimestamp: 1797432738,
            jpegThumbnail: imgThumb
        },
        messageContextInfo: {
            messageSecret: msgSecret
        }
    };

    const pdfMediaKey = makeBytes(32, 17);
    const pdfSha256 = makeBytes(32, 19);
    const pdfEncSha256 = makeBytes(32, 23);
    const pdfThumb = makeBytes(64, 29);

    const documentMsg = {
        documentMessage: {
            url: 'https://mmg.whatsapp.net/v/t62.7119-24/boleto.enc',
            mimetype: 'application/pdf',
            title: 'Boleto_XPoint.pdf',
            fileSha256: pdfSha256,
            fileLength: 245760,
            pageCount: 2,
            mediaKey: pdfMediaKey,
            fileName: 'Boleto_XPoint.pdf',
            fileEncSha256: pdfEncSha256,
            directPath: '/v/t62.7119-24/boleto.enc',
            mediaKeyTimestamp: 1797432800,
            jpegThumbnail: pdfThumb
        },
        messageContextInfo: {
            messageSecret: makeBytes(32, 31)
        }
    };

    const extThumb = makeBytes(40, 37);
    const extSecret = makeBytes(32, 41);
    const senderKeyHash = makeBytes(10, 43);
    const recipientKeyHash = makeBytes(10, 47);

    const extendedTextMsg = {
        extendedTextMessage: {
            text: 'Segue link oficial https://xpointsolucoes.com.br',
            matchedText: 'https://xpointsolucoes.com.br',
            description: 'X-Point Solucoes',
            title: 'Portal X-Point',
            jpegThumbnail: extThumb
        },
        messageContextInfo: {
            deviceListMetadata: {
                senderKeyHash,
                senderTimestamp: 1797432700,
                recipientKeyHash,
                recipientTimestamp: 1797432738
            },
            deviceListMetadataVersion: 2,
            messageSecret: extSecret
        }
    };

    for (const [label, original] of [
        ['imageMessage', imageMsg],
        ['documentMessage', documentMsg],
        ['extendedTextMessage', extendedTextMsg]
    ]) {
        const expectedEncoded = Buffer.from(proto.Message.encode(original).finish());

        // Cenario A: Objeto JS com Uint8Array serializado diretamente em JSONB ({"0": 12, "1": 45, ...})
        const simulatedJsonbNumericMap = JSON.parse(JSON.stringify(original));
        const corruptedWithoutRevive = Buffer.from(proto.Message.encode(simulatedJsonbNumericMap).finish());
        assert.ok(
            corruptedWithoutRevive.length < expectedEncoded.length,
            `[${label}] Sem reviveRawProtoMessage, JSONB numeric-map trunca campos bytes`
        );

        const revivedFromNumericMap = sessionManagerModule.reviveRawProtoMessage(simulatedJsonbNumericMap);
        const encodedFromNumericMap = Buffer.from(proto.Message.encode(revivedFromNumericMap).finish());
        const waUnpaddedFromNumericMap = Buffer.from(unpadRandomMax16(encodeWAMessage(revivedFromNumericMap)));

        assert.deepEqual(
            encodedFromNumericMap,
            expectedEncoded,
            `[${label}] WAProto.Message.encode apos JSONB numeric-map deve preservar 100% dos bytes originais`
        );
        assert.deepEqual(
            waUnpaddedFromNumericMap,
            expectedEncoded,
            `[${label}] encodeWAMessage (unpadded) apos JSONB numeric-map deve preservar 100% dos bytes originais`
        );

        // Cenario B: Instancia proto.Message.fromObject serializada via .toJSON() (base64 strings + enums/longs)
        const protoInst = proto.Message.fromObject(original);
        const simulatedJsonbFromToJson = JSON.parse(JSON.stringify(protoInst));
        const revivedFromToJson = sessionManagerModule.reviveRawProtoMessage(simulatedJsonbFromToJson);
        const encodedFromToJson = Buffer.from(proto.Message.encode(revivedFromToJson).finish());

        assert.deepEqual(
            encodedFromToJson,
            expectedEncoded,
            `[${label}] WAProto.Message.encode apos proto.toJSON() JSONB deve preservar 100% dos bytes originais`
        );
    }

    // Verifica explicitamente tipos Uint8Array e .length numerico valido nos campos criticos
    const revivedPdf = sessionManagerModule.reviveRawProtoMessage(JSON.parse(JSON.stringify(documentMsg)));
    assert.ok(revivedPdf.documentMessage.mediaKey instanceof Uint8Array);
    assert.equal(revivedPdf.documentMessage.mediaKey.length, 32);
    assert.deepEqual(Buffer.from(revivedPdf.documentMessage.mediaKey), Buffer.from(pdfMediaKey));
    assert.deepEqual(Buffer.from(revivedPdf.documentMessage.fileSha256), Buffer.from(pdfSha256));
    assert.deepEqual(Buffer.from(revivedPdf.documentMessage.fileEncSha256), Buffer.from(pdfEncSha256));
});

test('P0.3 (RED->GREEN): SessionManager indexa recentRawMessagesCache por instanceId:msgId (alem de jid:msgId) e getMessage acerta RAM para companion devices e @lid', async () => {
    const sm = sessionManagerModule.default;
    assert.equal(typeof sm.cacheRecentRawMessage, 'function', 'SessionManager deve expor cacheRecentRawMessage');
    assert.equal(typeof sm.getMessage, 'function', 'SessionManager deve expor getMessage');

    const instanceId = 'inst-iphone-prod';
    const msgId = '3EB0AFE0DF59E975EB300C';
    const sentPnJid = '5511980672856@s.whatsapp.net';
    const retryLidCompanionJid = '37082898640992:13@lid';

    const rawPdfJsonb = JSON.parse(JSON.stringify({
        documentMessage: {
            url: 'https://mmg.whatsapp.net/v/t62.7119-24/fatura.enc',
            mimetype: 'application/pdf',
            fileName: 'Fatura.pdf',
            mediaKey: makeBytes(32, 9),
            fileSha256: makeBytes(32, 10),
            fileEncSha256: makeBytes(32, 11)
        }
    }));

    sm.cacheRecentRawMessage(instanceId, msgId, sentPnJid, rawPdfJsonb);
    assert.ok(
        sm.recentRawMessagesCache.has(`${instanceId}:${msgId}`),
        'Deve indexar obrigatoriamente pela chave ${instanceId}:${msgId}'
    );

    const hitFromLidDevice = await sm.getMessage(instanceId, {
        remoteJid: retryLidCompanionJid,
        id: msgId,
        fromMe: true
    });

    assert.ok(hitFromLidDevice?.documentMessage, 'getMessage deve acertar o cache em RAM mesmo quando remoteJid vier como @lid:device');
    assert.ok(hitFromLidDevice.documentMessage.mediaKey instanceof Uint8Array);
    assert.equal(hitFromLidDevice.documentMessage.mediaKey.length, 32);
});

test('P0.3 (RED->GREEN): MessageRetryManager compilado resolve getRecentMessage cross-JID (@s.whatsapp.net -> :device@lid), sobrevive a multiplos retries (markRetrySuccess de 2+ devices) e nao apaga cache ao fechar socket', () => {
    const noopLogger = {
        level: 'silent',
        trace() {},
        debug() {},
        info() {},
        warn() {},
        error() {},
        child() { return noopLogger; }
    };

    const manager = new MessageRetryManager(noopLogger, 5);
    const msgId = '3EB0605E372F5C9279033B';
    const protoPayload = { conversation: 'Olá Paulo, tudo bem?' };

    // Enviado originalmente para PN JID
    manager.addRecentMessage('5511980672856@s.whatsapp.net', msgId, protoPayload);

    // Retry #1 vindo de companion device @lid (ex: WhatsApp Web / Mac)
    const retryHitDevice1 = manager.getRecentMessage('37082898640992:13@lid', msgId);
    assert.ok(retryHitDevice1, 'getRecentMessage deve encontrar pelo messageKeyIndex quando JID vier como @lid:device');
    assert.deepEqual(retryHitDevice1.message, protoPayload);

    manager.markRetrySuccess(msgId);

    // Retry #2 vindo de outro device do mesmo cliente (ex: Celular ou segundo companion :14)
    const retryHitDevice2 = manager.getRecentMessage('5511980672856:14@s.whatsapp.net', msgId);
    assert.ok(retryHitDevice2, 'markRetrySuccess NAO pode remover a mensagem no 1o retry (multi-device)');
    assert.deepEqual(retryHitDevice2.message, protoPayload);

    manager.markRetrySuccess(msgId);

    // Retry #3 ainda encontra em RAM
    const retryHitDevice3 = manager.getRecentMessage('37082898640992:0@lid', msgId);
    assert.ok(retryHitDevice3, 'Mensagem deve sobreviver a 2+ markRetrySuccess ate expirar por TTL/LRU');

    // Micro-reconexao 428/515: cancela apenas phoneRequests sem limpar recentMessagesMap
    let phoneCallbackFired = false;
    manager.schedulePhoneRequest(msgId, () => {
        phoneCallbackFired = true;
    }, 50);

    assert.equal(
        typeof manager.clearPendingPhoneRequests,
        'function',
        'MessageRetryManager deve expor clearPendingPhoneRequests para encerramento de WebSocket sem apagar recentMessagesMap'
    );
    manager.clearPendingPhoneRequests();
    assert.equal(phoneCallbackFired, false);
    assert.ok(
        manager.getRecentMessage('37082898640992:13@lid', msgId),
        'recentMessagesMap deve permanecer intacto apos clearPendingPhoneRequests()'
    );

    // Verifica no artefato compilado messages-send.js que registerSocketEndHandler nao chama messageRetryManager.clear()
    const compiledMessagesSendPath = path.resolve(__dirname, '../../baileys-core/lib/Socket/messages-send.js');
    const compiledSource = fs.readFileSync(compiledMessagesSendPath, 'utf8');
    const endHandlerMatch = compiledSource.match(/registerSocketEndHandler\(\(\)\s*=>\s*\{[\s\S]{0,400}\}\)/);
    assert.ok(endHandlerMatch, 'Deve localizar registerSocketEndHandler em messages-send.js compilado');
    assert.ok(
        !endHandlerMatch[0].includes('messageRetryManager.clear()'),
        'registerSocketEndHandler NAO pode chamar messageRetryManager.clear() em micro-reconexoes'
    );
});

test('P0.2/P1.2 (RED->GREEN): outboundDedupGuard.invalidate e invalidateOutboundDedup removem imediatamente por messageId e por clientMessageId apos NACK', async () => {
    assert.equal(
        typeof dedupModule.invalidateOutboundDedup,
        'function',
        'outbound-dedup-guard.js deve exportar invalidateOutboundDedup'
    );
    assert.equal(
        typeof dedupModule.outboundDedupGuard.invalidate,
        'function',
        'outboundDedupGuard deve possuir metodo .invalidate()'
    );

    let now = 1_797_432_738_000;
    const guard = dedupModule.createOutboundDedupGuard({ nowFn: () => now });
    assert.equal(typeof guard.invalidate, 'function');

    const instanceId = 'inst-iphone-01';
    const chatJid = '5511980672856@s.whatsapp.net';
    const clientMessageId = '12345678-1234-4123-8123-123456789abc';
    const waMsgId = '3EB0605E372F5C9279033B';
    const body = '*Marcela:*\n\nOlá Paulo!';

    guard.markSent({
        instanceId,
        chatJid,
        messageType: 'text',
        body,
        clientMessageId,
        result: { key: { id: waMsgId, remoteJid: chatJid, fromMe: true } }
    });

    // Antes do NACK: bloqueia tanto por clientMessageId quanto por fingerprint (isRetry: true)
    assert.equal(
        guard.checkDuplicate({ instanceId, chatJid, messageType: 'text', body, clientMessageId }).duplicate,
        true
    );
    assert.equal(
        guard.checkDuplicate({
            instanceId,
            chatJid,
            messageType: 'text',
            body,
            clientMessageId: '99999999-9999-4999-8999-999999999999',
            isRetry: true
        }).duplicate,
        true
    );

    // Chega NACK 463 referenciando apenas (instanceId, messageId)
    now += 1500;
    guard.invalidate({ instanceId, messageId: waMsgId });

    // Deve liberar imediatamente o reenvio tanto com mesmo clientMessageId quanto retry automatico/manual
    assert.equal(
        guard.checkDuplicate({ instanceId, chatJid, messageType: 'text', body, clientMessageId }).duplicate,
        false,
        'Apos invalidate({ instanceId, messageId }), o mesmo clientMessageId deve ser liberado'
    );
    assert.equal(
        guard.checkDuplicate({
            instanceId,
            chatJid,
            messageType: 'text',
            body,
            clientMessageId: '99999999-9999-4999-8999-999999999999',
            isRetry: true
        }).duplicate,
        false,
        'Apos invalidate({ instanceId, messageId }), o content fingerprint de retry deve ser liberado'
    );

    let retriedExecutions = 0;
    const retryRes = await guard.runWithClientIdempotency(clientMessageId, async () => {
        retriedExecutions += 1;
        return { key: { id: '3EB0A156B86228C3F5D881' } };
    });
    assert.equal(retriedExecutions, 1);
    assert.equal(retryRes.deduplicated, false);

    // Testa tambem invalidateOutboundDedup no singleton por clientMessageId
    const singletonClientId = 'abcdefab-cdef-4cde-8cde-abcdefabcdef';
    const singletonWaId = '3EB0SINGLETONNACK01';
    dedupModule.outboundDedupGuard.markSent({
        instanceId,
        chatJid,
        messageType: 'text',
        body: 'Teste singleton NACK',
        clientMessageId: singletonClientId,
        result: { messageId: singletonWaId }
    });
    assert.equal(
        dedupModule.outboundDedupGuard.checkDuplicate({
            instanceId,
            chatJid,
            messageType: 'text',
            body: 'Teste singleton NACK',
            clientMessageId: singletonClientId
        }).duplicate,
        true
    );

    dedupModule.invalidateOutboundDedup({ instanceId, clientMessageId: singletonClientId });

    assert.equal(
        dedupModule.outboundDedupGuard.checkDuplicate({
            instanceId,
            chatJid,
            messageType: 'text',
            body: 'Teste singleton NACK',
            clientMessageId: singletonClientId
        }).duplicate,
        false,
        'invalidateOutboundDedup por clientMessageId deve limpar idempotencyKey e contentKey no singleton'
    );
});

test('P0.2 (RED->GREEN): SessionManager nao silencia logs de NACK/retry receipt e executa Pre-Flight proativo de LID/tctoken sem abortar envio em timeout', async () => {
    assert.equal(
        typeof sessionManagerModule.shouldSuppressBaileysPinoLog,
        'function',
        'sessionManager deve exportar shouldSuppressBaileysPinoLog'
    );
    assert.equal(
        typeof sessionManagerModule.runProactiveLidPrivacyPreFlight,
        'function',
        'sessionManager deve exportar runProactiveLidPrivacyPreFlight'
    );

    // 1. Logs criticos de ACK error (463, 479, 475) e retry receipt JAMAIS podem ser suprimidos
    assert.equal(
        sessionManagerModule.shouldSuppressBaileysPinoLog({
            level: 40,
            msg: 'received error in ack',
            attrs: { class: 'message', error: '463', id: '3EB0605E372F5C9279033B', from: '5511980672856@s.whatsapp.net' }
        }),
        false
    );
    assert.equal(
        sessionManagerModule.shouldSuppressBaileysPinoLog({
            level: 40,
            msg: 'smax-invalid (479): stanza rejected by server',
            attrs: { class: 'message', error: '479', id: '3EB0479' }
        }),
        false
    );
    assert.equal(
        sessionManagerModule.shouldSuppressBaileysPinoLog({
            level: 40,
            msg: 'device could not display the message',
            attrs: { error: '475' }
        }),
        false
    );
    assert.equal(
        sessionManagerModule.shouldSuppressBaileysPinoLog({
            level: 30,
            msg: 'sent retry receipt',
            attrs: { id: '3EB0RETRY1' }
        }),
        false
    );
    // Ruido inofensivo continua filtrado
    assert.equal(
        sessionManagerModule.shouldSuppressBaileysPinoLog({
            level: 40,
            msg: 'no name present, ignoring presence update request...'
        }),
        true
    );

    // 2. Verifica fireInitQueries: true na configuracao do socket em server/src/session-manager/index.js
    const smSource = fs.readFileSync(path.resolve(__dirname, '../src/session-manager/index.js'), 'utf8');
    assert.match(smSource, /fireInitQueries:\s*true\b/, 'makeWASocket deve usar fireInitQueries: true para sincronizar AB props (14303/10518)');

    // 3. Pre-Flight Proativo reproduzindo caso real #46 (Caixa iPhone -> Paulo 5511980672856, LID 37082898640992, tctoken sem timestamp)
    const calls = [];
    let waitedMs = 0;
    let fakeNow = 1_797_432_738_000;
    const preFlightCache = new Map();

    const keyStoreData = {
        'lid-mapping': {
            '5511980672856': '37082898640992',
            '37082898640992_reverse': '5511980672856'
        },
        tctoken: {
            // Exatamente o bug real em producao: token sem timestamp!
            '37082898640992@lid': { token: Buffer.from([1, 2, 3, 4]) }
        },
        'device-list': {}
    };

    const mockKeys = {
        async get(type, ids) {
            const out = {};
            for (const id of ids) {
                if (keyStoreData[type]?.[id] !== undefined) {
                    out[id] = keyStoreData[type][id];
                }
            }
            return out;
        },
        async set(data) {
            for (const [type, entries] of Object.entries(data)) {
                keyStoreData[type] ||= {};
                Object.assign(keyStoreData[type], entries);
            }
        }
    };

    const mockSock = {
        authState: { keys: mockKeys },
        serverProps: { lidTrustedTokenIssueToLid: false },
        async onWhatsApp(jid) {
            calls.push(['onWhatsApp', jid]);
            return [{ jid, exists: true }];
        },
        async assertSessions(jids) {
            calls.push(['assertSessions', jids]);
            return true;
        },
        async issuePrivacyTokens(jids, ts) {
            calls.push(['issuePrivacyTokens', jids, ts]);
            return { tag: 'iq', attrs: { type: 'result' }, content: [] };
        }
    };

    await sessionManagerModule.runProactiveLidPrivacyPreFlight({
        instanceId: 'inst-iphone',
        targetJid: '5511980672856@s.whatsapp.net',
        content: { text: 'Olá Paulo!' },
        targetSock: mockSock,
        authKeys: mockKeys,
        preFlightCache,
        nowFn: () => fakeNow,
        waitMsFn: async (ms) => { waitedMs += ms; }
    });

    assert.ok(calls.some(([fn, arg]) => fn === 'onWhatsApp' && arg === '5511980672856@s.whatsapp.net'));
    assert.ok(calls.some(([fn]) => fn === 'assertSessions'));
    assert.ok(waitedMs >= 600, 'Deve aguardar 600ms quando novo tctoken foi negociado');

    // Segunda chamada 2 minutos depois para o mesmo destinatario -> bloqueada pelo cooldown de 15min (0 IQs)
    calls.length = 0;
    waitedMs = 0;
    fakeNow += 2 * 60 * 1000;
    await sessionManagerModule.runProactiveLidPrivacyPreFlight({
        instanceId: 'inst-iphone',
        targetJid: '5511980672856@s.whatsapp.net',
        content: { text: 'Segunda mensagem' },
        targetSock: mockSock,
        authKeys: mockKeys,
        preFlightCache,
        nowFn: () => fakeNow,
        waitMsFn: async (ms) => { waitedMs += ms; }
    });
    assert.equal(calls.length, 0, 'Cooldown de 15 minutos por instancia+destinatario deve evitar IQs repetidos');

    // Grupos e reacoes sao ignorados completamente
    await sessionManagerModule.runProactiveLidPrivacyPreFlight({
        instanceId: 'inst-iphone',
        targetJid: '120363025831001595@g.us',
        content: { text: 'Msg grupo' },
        targetSock: mockSock,
        authKeys: mockKeys,
        preFlightCache,
        nowFn: () => fakeNow,
        waitMsFn: async () => {}
    });
    assert.equal(calls.length, 0);

    // Falha ou timeout (>2500ms) no onWhatsApp NUNCA pode abortar o envio principal
    const hangingSock = {
        authState: { keys: mockKeys },
        onWhatsApp: () => new Promise(() => {}), // pendura eternamente
        assertSessions: async () => { throw new Error('network glitch'); }
    };
    const t0 = Date.now();
    await assert.doesNotReject(
        sessionManagerModule.runProactiveLidPrivacyPreFlight({
            instanceId: 'inst-timeout-test',
            targetJid: '5511980672856@s.whatsapp.net',
            content: { text: 'Nao pode travar' },
            targetSock: hangingSock,
            authKeys: mockKeys,
            preFlightCache: new Map(),
            timeoutMs: 80,
            waitMsFn: async () => {}
        })
    );
    assert.ok(Date.now() - t0 < 1500, 'Timeout defensivo deve liberar rapidamente sem lancar erro');
});
