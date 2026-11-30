import test from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULT_DISPATCH_CACHE_TTL_MS,
    generateSafeMessageId,
    resolveOutboundClassification,
    registerDispatchCacheEntry,
    preRegisterOutboundMessage,
    registerPostSendResult,
    classifyNonHumanOutboundPacket,
    resolveAutomatedSenderFromDb
} from '../src/session-manager/outbound-dispatch-registry.js';
import { classifyOutboxMessage } from '../src/session-manager/outbox-classifier.js';
import {
    extractMessageContent,
    isRecentHumanOperatorMessage
} from '../src/event-processor/helpers.js';

function createMockEventProcessor() {
    return {
        botMessagesCache: new Map(),
        automationMessagesCache: new Map(),
        humanMessagesCache: new Map()
    };
}

function createMockSupabase({ messages = [], outbox = [] } = {}) {
    return {
        from(table) {
            const filters = [];
            let containsFilter = null;
            const exec = () => {
                const rows = table === 'messages' ? messages : (table === 'wa_outgoing_messages' ? outbox : []);
                return rows.filter((row) => {
                    const eqOk = filters.every(([col, val]) => row[col] === val);
                    if (!eqOk) return false;
                    if (containsFilter) {
                        const [col, obj] = containsFilter;
                        const target = row[col] || {};
                        return Object.entries(obj).every(([k, v]) => target[k] === v);
                    }
                    return true;
                });
            };
            const chain = {
                select: () => chain,
                eq: (col, val) => { filters.push([col, val]); return chain; },
                contains: (col, obj) => { containsFilter = [col, obj]; return chain; },
                limit: () => chain,
                maybeSingle: async () => ({ data: exec()[0] || null, error: null })
            };
            return chain;
        }
    };
}

test('classifyNonHumanOutboundPacket bloqueia auto-pause para AutoPin, protocolMessage, pollUpdate, keepInChat e pacotes de chave sem texto', () => {
    // 1. AutoPin do link de cardápio (incidente Burguer Plus 70be6e2e)
    const pinPacket = {
        key: { remoteJid: '5511999999999@s.whatsapp.net', fromMe: true, id: '3EB0PIN1' },
        message: { pinInChatMessage: { key: { id: '3EB0MENU' }, type: 1 } }
    };
    assert.deepEqual(classifyNonHumanOutboundPacket(pinPacket), {
        skipHumanPause: true,
        shouldSkipQueue: false,
        controlKind: 'pinInChatMessage'
    });

    // 2. protocolMessage interno do WhatsApp (incidente Churras Juarez 831846e6)
    const protocolPacket = {
        key: { remoteJid: '5511999999999@s.whatsapp.net', fromMe: true, id: '3EB0PROTO1' },
        message: { protocolMessage: { type: 9, ephemeralExpiration: 0 } }
    };
    assert.deepEqual(classifyNonHumanOutboundPacket(protocolPacket), {
        skipHumanPause: true,
        shouldSkipQueue: false,
        controlKind: 'protocolMessage'
    });

    // 3. pollUpdateMessage (voto/eco de enquete)
    const pollUpdatePacket = {
        key: { remoteJid: '5511999999999@s.whatsapp.net', fromMe: true, id: '3EB0POLL1' },
        message: { pollUpdateMessage: { pollCreationMessageKey: { id: '3EB0SRC' } } }
    };
    assert.deepEqual(classifyNonHumanOutboundPacket(pollUpdatePacket), {
        skipHumanPause: true,
        shouldSkipQueue: false,
        controlKind: 'pollUpdateMessage'
    });

    // 4. senderKeyDistributionMessage puro (sem texto/mídia) e keepInChatMessage
    const pureKeyPacket = {
        key: { remoteJid: '5511999999999@s.whatsapp.net', fromMe: true, id: '3EB0KEY1' },
        message: {
            senderKeyDistributionMessage: { groupId: '123@g.us' },
            messageContextInfo: { deviceListMetadataVersion: 2 }
        }
    };
    assert.deepEqual(classifyNonHumanOutboundPacket(pureKeyPacket), {
        skipHumanPause: true,
        shouldSkipQueue: true,
        controlKind: 'metadata_only_packet'
    });

    const keepPacket = {
        key: { remoteJid: '5511999999999@s.whatsapp.net', fromMe: true, id: '3EB0KEEP1' },
        message: { keepInChatMessage: { key: { id: 'X' }, keepType: 1 } }
    };
    assert.deepEqual(classifyNonHumanOutboundPacket(keepPacket), {
        skipHumanPause: true,
        shouldSkipQueue: true,
        controlKind: 'keepInChatMessage'
    });
});

test('classifyNonHumanOutboundPacket preserva intervenção humana real do aparelho/Web incluindo deviceSentMessage e texto + senderKey', () => {
    const humanDeviceText = {
        key: { remoteJid: '5511999999999@s.whatsapp.net', fromMe: true, id: '3EB0HUM1' },
        message: {
            deviceSentMessage: {
                destinationJid: '5511999999999@s.whatsapp.net',
                message: { conversation: 'Oi, aqui é o atendente falando pelo celular!' }
            }
        }
    };
    const unwrapped = extractMessageContent(humanDeviceText);
    assert.equal(unwrapped.conversation, 'Oi, aqui é o atendente falando pelo celular!');
    assert.deepEqual(classifyNonHumanOutboundPacket(humanDeviceText), {
        skipHumanPause: false,
        shouldSkipQueue: false,
        controlKind: null
    });

    const humanWithSenderKey = {
        key: { remoteJid: '5511999999999@s.whatsapp.net', fromMe: true, id: '3EB0HUM2' },
        message: {
            senderKeyDistributionMessage: { groupId: 'abc' },
            extendedTextMessage: { text: 'Posso ajudar em algo mais?' }
        }
    };
    assert.deepEqual(classifyNonHumanOutboundPacket(humanWithSenderKey), {
        skipHumanPause: false,
        shouldSkipQueue: false,
        controlKind: null
    });
});

test('preRegisterOutboundMessage elimina race condition registrando bot/Typebot/AutoPin no cache ANTES do await sendFn', async () => {
    const ep = createMockEventProcessor();
    const instanceId = 'inst-test-1';
    const sock = { user: { id: '5511991649959:1@s.whatsapp.net' } };

    // Caso 1: Bot IA
    const botPre = preRegisterOutboundMessage({
        sock,
        instanceId,
        options: { isBot: true, botName: 'Qualificador SDR', botId: 'bot-1' },
        content: { text: 'Olá, sou da X-Point!' },
        EventProcessor: ep
    });
    assert.ok(botPre.messageId);
    assert.equal(botPre.options.messageId, botPre.messageId);

    // Simula eco síncrono chegando antes do resolve do sendFn
    let seenBotDuringSend = null;
    await (async () => {
        seenBotDuringSend = ep.botMessagesCache.get(`${instanceId}_${botPre.messageId}`);
        return { key: { id: botPre.messageId, fromMe: true } };
    })();
    assert.deepEqual(seenBotDuringSend, { bot_name: 'Qualificador SDR', bot_id: 'bot-1' });

    // Caso 2: Typebot / Automação via Outbox (incidente Frigideirinha cf291d46)
    const outboxMeta = classifyOutboxMessage({ priority: 5, options: { isAutomation: true } });
    const flowPre = preRegisterOutboundMessage({
        sock,
        instanceId,
        options: { isAutomation: true },
        content: { text: '⭐*Segue seu pedido*⭐' },
        EventProcessor: ep,
        classification: outboxMeta
    });
    assert.equal(ep.automationMessagesCache.get(`${instanceId}_${flowPre.messageId}`), true);

    // Caso 3: Pacote de pin sem flag explícita continua classificado como automação/controle
    const pinPre = preRegisterOutboundMessage({
        sock,
        instanceId,
        options: {},
        content: { pin: { id: botPre.messageId, fromMe: true, remoteJid: '5511999999999@s.whatsapp.net' }, type: 1 },
        EventProcessor: ep
    });
    assert.equal(pinPre.classification.isAutomation, true);
    assert.equal(ep.automationMessagesCache.get(`${instanceId}_${pinPre.messageId}`), true);
    assert.equal(DEFAULT_DISPATCH_CACHE_TTL_MS, 300_000);
});

test('registerPostSendResult decora bot_name/bot_id e atualiza cache para result.key.id alternativo', () => {
    const ep = createMockEventProcessor();
    const fakeResult = { key: { id: 'SERVER_ASSIGNED_ID', fromMe: true } };
    const cls = registerPostSendResult({
        instanceId: 'inst-2',
        result: fakeResult,
        options: { isBot: true, botName: 'Luna', botId: 'luna-1' },
        content: { text: 'Resposta' },
        EventProcessor: ep
    });
    assert.equal(cls.senderType, 'bot');
    assert.equal(fakeResult.bot_name, 'Luna');
    assert.equal(fakeResult.bot_id, 'luna-1');
    assert.deepEqual(ep.botMessagesCache.get('inst-2_SERVER_ASSIGNED_ID'), {
        bot_name: 'Luna',
        bot_id: 'luna-1'
    });
});

test('resolveAutomatedSenderFromDb protege contra falso auto-pause em cache miss (restart/multi-worker)', async () => {
    const supabase = createMockSupabase({
        messages: [
            {
                instance_id: 'inst-1',
                whatsapp_message_id: 'MSG_BOT_DB',
                sender_type: 'bot',
                raw_payload: { bot_name: 'IA X-Point', bot_id: 'b-99' }
            }
        ],
        outbox: [
            {
                instance_id: 'inst-1',
                priority: 5,
                options: { messageId: 'MSG_OUTBOX_AUTO', isAutomation: true }
            }
        ]
    });

    const botFromDb = await resolveAutomatedSenderFromDb({
        supabase,
        instanceId: 'inst-1',
        messageId: 'MSG_BOT_DB'
    });
    assert.deepEqual(botFromDb, { senderType: 'bot', botName: 'IA X-Point', botId: 'b-99' });

    const autoFromOutbox = await resolveAutomatedSenderFromDb({
        supabase,
        instanceId: 'inst-1',
        messageId: 'MSG_OUTBOX_AUTO'
    });
    assert.deepEqual(autoFromOutbox, { senderType: 'automation', botName: null, botId: null });

    const trueHumanPhone = await resolveAutomatedSenderFromDb({
        supabase,
        instanceId: 'inst-1',
        messageId: 'MSG_TRUE_HUMAN_PHONE'
    });
    assert.deepEqual(trueHumanPhone, { senderType: null, botName: null, botId: null });
    assert.equal(
        isRecentHumanOperatorMessage({ senderType: 'human', isHistory: false, tsDate: new Date() }),
        true
    );
});

test('generateSafeMessageId gera IDs únicos compatíveis com Baileys mesmo sem userId', () => {
    const id1 = generateSafeMessageId({ user: { id: '5511991649959@s.whatsapp.net' } });
    const id2 = generateSafeMessageId(null);
    assert.equal(typeof id1, 'string');
    assert.ok(id1.length >= 16);
    assert.equal(typeof id2, 'string');
    assert.ok(id2.length >= 16);
    assert.notEqual(id1, id2);
});

test('EventProcessor.handleMessageUpsert NUNCA pausa bot em pinInChatMessage, protocolMessage, senderKey-only ou cache-miss já salvo no BD como bot, mas preserva deviceSentMessage humano', async (t) => {
    const { EventProcessor } = await import('../src/event-processor/index.js');
    const { supabase } = await import('../src/supabase.js');
    const { default: realtime } = await import('../src/realtime-publisher/index.js');
    const { default: AutomationWorker } = await import('../src/automation-worker/agent.js');

    const TENANT = '00000000-0000-0000-0000-000000000010';
    const INSTANCE = '00000000-0000-0000-0000-000000000020';
    const CLIENT_JID = '5511975960999@s.whatsapp.net';

    t.mock.method(realtime, 'publishInboxEvent', async () => ({ ok: true }));

    const humanPauses = [];
    t.mock.method(AutomationWorker, 'markHumanPause', (payload) => {
        humanPauses.push(payload);
    });

    const dbMessages = [
        {
            instance_id: INSTANCE,
            whatsapp_message_id: 'BOT_MSG_NO_CACHE',
            sender_type: 'bot',
            raw_payload: { bot_name: 'Qualificador', bot_id: 'bot-x' }
        }
    ];

    t.mock.method(supabase, 'from', (table) => {
        const filters = [];
        const chain = {
            select: () => chain,
            upsert: () => chain,
            insert: () => chain,
            update: () => chain,
            in: () => chain,
            neq: () => chain,
            eq: (c, v) => { filters.push([c, v]); return chain; },
            contains: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => {
                if (table === 'messages') {
                    const hit = dbMessages.find((r) => filters.every(([c, v]) => r[c] === v));
                    return { data: hit || null, error: null };
                }
                return { data: null, error: null };
            },
            single: async () => ({ data: null, error: null }),
            then: (resolve) => resolve({ data: [], error: null })
        };
        return chain;
    });

    const ep = new EventProcessor({ startBackgroundLoops: false });
    ep.resolveInstanceTenantId = async () => TENANT;
    ep.getTenantConfig = async () => ({ ignore_groups: true });
    ep.getInstanceConfig = async () => ({ enabled_groups: [] });
    ep.resolveLidToPhone = async (_inst, j) => j;
    ep.flushQueue = async () => {};

    const fakeSock = { user: { id: '5511991649959:1@s.whatsapp.net' } };
    const nowSec = Math.floor(Date.now() / 1000);

    await ep.handleMessageUpsert(TENANT, INSTANCE, fakeSock, {
        type: 'notify',
        messages: [
            {
                key: { id: 'PIN_LIVE_1', fromMe: true, remoteJid: CLIENT_JID },
                message: { pinInChatMessage: { key: { id: 'MENU_1', fromMe: true, remoteJid: CLIENT_JID }, type: 1 } },
                messageTimestamp: nowSec
            },
            {
                key: { id: 'PROTO_LIVE_1', fromMe: true, remoteJid: CLIENT_JID },
                message: { protocolMessage: { type: 9, ephemeralExpiration: 0 } },
                messageTimestamp: nowSec
            },
            {
                key: { id: 'KEYDIST_LIVE_1', fromMe: true, remoteJid: CLIENT_JID },
                message: { senderKeyDistributionMessage: { groupId: 'abc' }, messageContextInfo: { deviceListMetadataVersion: 2 } },
                messageTimestamp: nowSec
            },
            {
                key: { id: 'BOT_MSG_NO_CACHE', fromMe: true, remoteJid: CLIENT_JID },
                message: { conversation: 'Mensagem da IA pós-restart sem cache' },
                messageTimestamp: nowSec
            }
        ]
    });

    assert.equal(humanPauses.length, 0, 'Nenhum pacote de controle ou mensagem de bot recuperada via DB pode pausar o robô');
    assert.equal(ep.messageQueue.length, 1, 'Apenas a mensagem real do bot deve entrar na messageQueue');
    assert.equal(ep.messageQueue[0].senderType, 'bot');
    assert.equal(ep.messageQueue[0].isLiveHumanOutbound, false);

    // Agora envia uma mensagem humana genuína via deviceSentMessage do aparelho
    await ep.handleMessageUpsert(TENANT, INSTANCE, fakeSock, {
        type: 'notify',
        messages: [
            {
                key: { id: 'REAL_HUMAN_CELL_1', fromMe: true, remoteJid: CLIENT_JID },
                message: {
                    deviceSentMessage: {
                        destinationJid: CLIENT_JID,
                        message: { conversation: 'Oi, aqui é o atendente assumindo!' }
                    }
                },
                messageTimestamp: nowSec
            }
        ]
    });

    assert.ok(humanPauses.length >= 1, 'Mensagem humana genuína enviada pelo aparelho/Web DEVE pausar a IA imediatamente');
    assert.equal(ep.messageQueue[1].senderType, 'human');
    assert.equal(ep.messageQueue[1].isLiveHumanOutbound, true);
});

test('Isolamento multi-caixa: pausa humana na FoodNext com contato compartilhado NÃO pausa Comercial X-Point', async () => {
    const { pauseAiImmediatelyForHumanOperator } = await import('../src/automation-worker/human-pause.js');
    const { AutomationWorker } = await import('../src/automation-worker/agent.js');

    const TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
    const INST_FOODNEXT = 'cc4efe36-f391-4b3d-a24c-ddcd8a293cf6';
    const INST_COMERCIAL = 'f695a096-cb11-48aa-b603-27f0d41ae97d';
    const CONV_FOODNEXT = '11111111-1111-4111-8111-111111111111';
    const CONV_COMERCIAL = '53b2e284-cace-4e93-a636-8cd38617b2f9';
    const SHARED_CONTACT = '9a003825-b2ca-4973-a52b-f55b912e9dbe';
    const CLIENT_JID = '5511975960999@s.whatsapp.net';

    const convRows = [
        { id: CONV_FOODNEXT, tenant_id: TENANT_ID, instance_id: INST_FOODNEXT, contact_id: SHARED_CONTACT, status: 'bot', ai_paused: false, ai_paused_manually: false },
        { id: CONV_COMERCIAL, tenant_id: TENANT_ID, instance_id: INST_COMERCIAL, contact_id: SHARED_CONTACT, status: 'bot', ai_paused: false, ai_paused_manually: false }
    ];
    const convUpdates = [];
    const contactUpdates = [];

    const mockSb = {
        from(table) {
            const filters = [];
            const inFilters = [];
            let pendingUpdate = null;
            const matchRows = (rows) => rows.filter((r) => (
                filters.every(([c, v]) => r[c] === v) &&
                inFilters.every(([c, vals]) => Array.isArray(vals) && vals.includes(r[c]))
            ));
            const chain = {
                select: () => chain,
                update: (payload) => { pendingUpdate = payload; return chain; },
                eq: (c, v) => { filters.push([c, v]); return chain; },
                in: (c, vals) => { inFilters.push([c, vals]); return chain; },
                neq: () => chain,
                limit: () => chain,
                maybeSingle: async () => {
                    if (table === 'conversations') {
                        const hit = matchRows(convRows)[0] || null;
                        return { data: hit, error: null };
                    }
                    return { data: null, error: null };
                },
                then: (resolve) => {
                    if (table === 'conversations' && pendingUpdate) {
                        const hits = matchRows(convRows);
                        for (const row of hits) {
                            Object.assign(row, pendingUpdate);
                            convUpdates.push({ id: row.id, ...pendingUpdate });
                        }
                        return resolve({ data: hits, error: null });
                    }
                    if (table === 'conversations') {
                        return resolve({ data: matchRows(convRows), error: null });
                    }
                    if (table === 'contacts' && pendingUpdate) {
                        contactUpdates.push({ filters: [...filters], payload: pendingUpdate });
                        return resolve({ data: [], error: null });
                    }
                    return resolve({ data: [], error: null });
                }
            };
            return chain;
        }
    };

    const worker = new AutomationWorker();

    try {
        await pauseAiImmediatelyForHumanOperator({
            supabase: mockSb,
            AutomationWorker: worker,
            tenantId: TENANT_ID,
            instanceId: INST_FOODNEXT,
            conversationId: CONV_FOODNEXT,
            contactId: SHARED_CONTACT,
            jid: CLIENT_JID,
            phone: '5511975960999',
            reason: 'envio_operador_manual'
        });

        assert.ok(convUpdates.some((u) => u.id === CONV_FOODNEXT && u.ai_paused === true), 'Conversa FoodNext deve ser pausada');
        assert.equal(convUpdates.some((u) => u.id === CONV_COMERCIAL), false, 'Conversa Comercial X-Point NUNCA pode ser pausada');
        assert.equal(convRows.find((c) => c.id === CONV_COMERCIAL).ai_paused, false);
        assert.equal(contactUpdates.length, 0, 'Contato compartilhado multi-caixa NÃO pode receber bot_paused_until global');

        assert.equal(
            worker.isRecentlyHumanPaused({
                conversationId: CONV_FOODNEXT,
                instanceId: INST_FOODNEXT,
                contactId: SHARED_CONTACT,
                jid: CLIENT_JID,
                phone: '5511975960999'
            }),
            'envio_operador_manual'
        );
        assert.equal(
            worker.isRecentlyHumanPaused({
                conversationId: CONV_COMERCIAL,
                instanceId: INST_COMERCIAL,
                contactId: SHARED_CONTACT,
                jid: CLIENT_JID,
                phone: '5511975960999'
            }),
            null,
            'Lock de memória da FoodNext NÃO pode vazar para Comercial X-Point no mesmo contato'
        );
    } finally {
        worker.clearHumanPauseOverride({
            conversationId: CONV_FOODNEXT,
            instanceId: INST_FOODNEXT,
            contactId: SHARED_CONTACT,
            jid: CLIENT_JID,
            phone: '5511975960999'
        });
    }
});

test('Transferência humana agendada (pendingHandoffConvs) NÃO descarta a própria resposta no Double-Check e pausa apenas APÓS o envio', async (t) => {
    const { AutomationWorker } = await import('../src/automation-worker/agent.js');
    const { supabase } = await import('../src/supabase.js');
    const { default: realtime } = await import('../src/realtime-publisher/index.js');

    const TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
    const INST_ID = 'f695a096-cb11-48aa-b603-27f0d41ae97d';
    const CONV_ID = '53b2e284-cace-4e93-a636-8cd38617b2f9';
    const CONTACT_ID = '9a003825-b2ca-4973-a52b-f55b912e9dbe';
    const JID = '5511975960999@s.whatsapp.net';

    const convState = {
        id: CONV_ID,
        status: 'bot',
        ai_paused: false,
        ai_paused_manually: false,
        snoozed_until: null
    };
    const timelineEvents = [];
    const origSetTimeout = global.setTimeout;

    t.mock.method(global, 'setTimeout', (fn, ms, ...args) => {
        if (typeof ms === 'number' && ms >= 4000) {
            fn(...args);
            return 0;
        }
        return origSetTimeout(fn, ms, ...args);
    });
    t.mock.method(realtime, 'publishInboxEvent', async () => ({ ok: true }));
    t.mock.method(supabase, 'from', (table) => {
        let updatePayload = null;
        let insertPayload = null;
        const chain = {
            select: () => chain,
            eq: () => chain,
            neq: () => chain,
            in: () => chain,
            gte: () => chain,
            order: () => chain,
            limit: () => chain,
            update: (payload) => { updatePayload = payload; return chain; },
            insert: (payload) => { insertPayload = payload; return chain; },
            maybeSingle: async () => {
                if (table === 'conversations') return { data: { ...convState }, error: null };
                if (table === 'contacts') return { data: { id: CONTACT_ID, bot_status: 'active', bot_paused_until: null }, error: null };
                return { data: null, error: null };
            },
            single: async () => {
                if (table === 'messages' && insertPayload) {
                    return { data: { id: 'msg-db-1', ...insertPayload }, error: null };
                }
                return { data: null, error: null };
            },
            then: (resolve) => {
                if (table === 'conversations' && updatePayload) {
                    Object.assign(convState, updatePayload);
                    if (updatePayload.ai_paused === true) {
                        timelineEvents.push('conv_paused_after_send');
                    }
                    return resolve({ data: [{ ...convState }], error: null });
                }
                if (table === 'messages') {
                    return resolve({ data: [], error: null });
                }
                return resolve({ data: [], error: null });
            }
        };
        return chain;
    });

    const worker = new AutomationWorker();
    worker.pendingHandoffConvs.add(CONV_ID);

    const canSend = await worker.checkCanSendAiResponse(CONV_ID, CONTACT_ID, JID, supabase, INST_ID);
    assert.equal(canSend.allowed, true, 'Conversa com handoff pendente ainda deve permitir o envio da despedida da IA');

    const fakeSock = {
        ws: { isOpen: true, readyState: 1 },
        user: { id: '5511991649959:1@s.whatsapp.net' },
        sendPresenceUpdate: async () => {},
        sendMessage: async (_jid, content) => {
            timelineEvents.push(`sock_sent:${content.text}`);
            return { key: { id: 'BOT_HANDOFF_SENT_1', fromMe: true, remoteJid: JID } };
        }
    };

    await worker.sendFinalResponse({
        tenantId: TENANT_ID,
        instanceId: INST_ID,
        conversationId: CONV_ID,
        contactId: CONTACT_ID,
        jid: JID,
        botSettings: { id: 'bot-xp', name: 'IA X-Point' },
        sock: fakeSock,
        botDelay: 0
    }, 'Vou transferir você para um atendente humano agora!');

    assert.equal(timelineEvents[0]?.startsWith('sock_sent:'), true, 'Resposta da IA deve ser enviada antes da pausa');
    assert.equal(timelineEvents[1], 'conv_paused_after_send', 'Pausa deve ocorrer somente após o envio da resposta');
    assert.equal(convState.ai_paused, true);
    assert.equal(convState.status, 'open');
    assert.equal(worker.pendingHandoffConvs.has(CONV_ID), false);
});
