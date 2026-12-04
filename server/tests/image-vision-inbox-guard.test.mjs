import test from 'node:test';
import assert from 'node:assert/strict';

import {
    STANDALONE_TENANT_ID,
    resolveEffectiveInboxAiEnabled,
    resolveEffectiveConversationAiActive
} from '../src/automation-worker/domain-capabilities.js';
import {
    analyzeAndPersistImageMessage,
    isInboxAiEnabledForAutoVision,
    isConversationAiActiveForAutoVision
} from '../src/automation-worker/image-analyzer.js';
import { AutoRagTrainer } from '../src/automation-worker/auto-rag-trainer.js';
import { EventProcessor } from '../src/event-processor/index.js';
import AutomationWorker from '../src/automation-worker/agent.js';
import { supabase as globalSupabase } from '../src/supabase.js';

const TENANT_XPOINT = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
const INST_COMERCIAL = 'f695a096-cb11-48aa-b603-27f0d41ae97d';
const INST_RONALDO_WEB = '5c78d358-d449-41c4-b396-a04ab20a39e4';
const INST_SUPORTE = 'b00f4ecc-b9c5-488d-9b7c-90e2189a1f4d';
const CONV_COMERCIAL_ACTIVE = 'conv-comercial-active';
const CONV_BRUNO_TEMP_PAUSED = '44807672-553a-4e2b-8eb1-90bd8ccd04d7';
const CONV_DEFINITIVE_PAUSED = 'conv-definitive-paused';
const CONV_OPEN_HUMAN = 'conv-open-human';
const CONTACT_ACTIVE = 'contact-active-1';
const CONTACT_BRUNO = '6ffffedc-57b9-4b76-8a80-38e7bfd12ef5';
const CONTACT_DEF_PAUSED = 'contact-def-paused';
const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

function createMultiTableSupabaseMock({
    companyData = {
        global_ai_enabled: false,
        settings: {
            inbox_ai_overrides: {
                [INST_COMERCIAL]: true
            }
        }
    },
    instancesById = {
        [INST_COMERCIAL]: { id: INST_COMERCIAL, settings: { bot_active: true, chat_enabled: true } },
        [INST_RONALDO_WEB]: { id: INST_RONALDO_WEB, settings: { chat_enabled: true } },
        [INST_SUPORTE]: { id: INST_SUPORTE, settings: { bot_active: true, is_api_only: true, chat_enabled: true } }
    },
    conversationsById = {
        [CONV_COMERCIAL_ACTIVE]: {
            id: CONV_COMERCIAL_ACTIVE,
            instance_id: INST_COMERCIAL,
            contact_id: CONTACT_ACTIVE,
            status: 'bot',
            ai_paused: false,
            ai_paused_manually: false,
            snoozed_until: null
        },
        [CONV_BRUNO_TEMP_PAUSED]: {
            id: CONV_BRUNO_TEMP_PAUSED,
            instance_id: INST_COMERCIAL,
            contact_id: CONTACT_BRUNO,
            status: 'open',
            ai_paused: true,
            ai_paused_manually: true,
            snoozed_until: null
        },
        [CONV_DEFINITIVE_PAUSED]: {
            id: CONV_DEFINITIVE_PAUSED,
            instance_id: INST_COMERCIAL,
            contact_id: CONTACT_DEF_PAUSED,
            status: 'open',
            ai_paused: true,
            ai_paused_manually: true,
            snoozed_until: null
        },
        [CONV_OPEN_HUMAN]: {
            id: CONV_OPEN_HUMAN,
            instance_id: INST_COMERCIAL,
            contact_id: CONTACT_ACTIVE,
            status: 'open',
            ai_paused: false,
            ai_paused_manually: false,
            snoozed_until: null
        }
    },
    contactsById = {
        [CONTACT_ACTIVE]: {
            id: CONTACT_ACTIVE,
            phone: '5511999990001',
            bot_status: 'active',
            bot_paused_until: null
        },
        [CONTACT_BRUNO]: {
            id: CONTACT_BRUNO,
            phone: '5511941136192',
            bot_status: 'active',
            bot_paused_until: new Date(Date.now() + 20 * 60 * 1000).toISOString()
        },
        [CONTACT_DEF_PAUSED]: {
            id: CONTACT_DEF_PAUSED,
            phone: '5511999990002',
            bot_status: 'paused',
            bot_paused_until: null
        }
    },
    messagesById = {},
    updates = []
} = {}) {
    return {
        from(table) {
            if (table === 'companies') {
                return {
                    select() { return this; },
                    eq() { return this; },
                    async maybeSingle() { return { data: companyData, error: null }; },
                    async single() { return { data: companyData, error: null }; }
                };
            }
            if (table === 'whatsapp_instances') {
                let targetId = null;
                return {
                    select() { return this; },
                    eq(col, val) {
                        if (col === 'id') targetId = val;
                        return this;
                    },
                    async maybeSingle() {
                        return { data: instancesById[targetId] || null, error: null };
                    },
                    async single() {
                        return { data: instancesById[targetId] || null, error: null };
                    }
                };
            }
            if (table === 'conversations') {
                let targetId = null;
                return {
                    select() { return this; },
                    eq(col, val) {
                        if (col === 'id') targetId = val;
                        return this;
                    },
                    async maybeSingle() {
                        return { data: conversationsById[targetId] || null, error: null };
                    },
                    async single() {
                        return { data: conversationsById[targetId] || null, error: null };
                    }
                };
            }
            if (table === 'contacts') {
                let targetId = null;
                return {
                    select() { return this; },
                    eq(col, val) {
                        if (col === 'id') targetId = val;
                        return this;
                    },
                    async maybeSingle() {
                        return { data: contactsById[targetId] || null, error: null };
                    },
                    async single() {
                        return { data: contactsById[targetId] || null, error: null };
                    }
                };
            }
            if (table === 'messages') {
                let targetId = null;
                return {
                    select() { return this; },
                    eq(col, val) {
                        if (col === 'id' || col === 'whatsapp_message_id') targetId = val;
                        return this;
                    },
                    async maybeSingle() {
                        return { data: messagesById[targetId] || null, error: null };
                    },
                    update(payload) {
                        updates.push(payload);
                        return {
                            eq() { return this; },
                            select() {
                                return {
                                    async maybeSingle() {
                                        return {
                                            data: {
                                                id: 'msg-updated',
                                                conversation_id: CONV_COMERCIAL_ACTIVE,
                                                media_metadata: payload.media_metadata
                                            },
                                            error: null
                                        };
                                    }
                                };
                            }
                        };
                    }
                };
            }
            throw new Error(`Unexpected mock table: ${table}`);
        }
    };
}

test('resolveEffectiveInboxAiEnabled matches panel IA ON / IA OFF rules and fails closed', () => {
    const xpointCompany = {
        global_ai_enabled: false,
        settings: {
            inbox_ai_overrides: {
                [INST_COMERCIAL]: true
            }
        }
    };

    assert.equal(resolveEffectiveInboxAiEnabled({
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        companyData: xpointCompany,
        instanceConfig: { bot_active: true, chat_enabled: true }
    }), true);

    assert.equal(resolveEffectiveInboxAiEnabled({
        tenantId: TENANT_XPOINT,
        instanceId: INST_RONALDO_WEB,
        companyData: xpointCompany,
        instanceConfig: { chat_enabled: true }
    }), false);

    assert.equal(resolveEffectiveInboxAiEnabled({
        tenantId: TENANT_XPOINT,
        instanceId: INST_SUPORTE,
        companyData: xpointCompany
    }), false);

    const globalOnCompany = {
        global_ai_enabled: true,
        settings: {
            inbox_ai_overrides: {
                [INST_RONALDO_WEB]: false
            }
        }
    };
    assert.equal(resolveEffectiveInboxAiEnabled({
        tenantId: TENANT_XPOINT,
        instanceId: INST_RONALDO_WEB,
        companyData: globalOnCompany
    }), false);
    assert.equal(resolveEffectiveInboxAiEnabled({
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        companyData: globalOnCompany
    }), true);

    assert.equal(resolveEffectiveInboxAiEnabled({
        tenantId: STANDALONE_TENANT_ID,
        instanceId: INST_COMERCIAL,
        companyData: { global_ai_enabled: true, settings: {} }
    }), false);

    assert.equal(resolveEffectiveInboxAiEnabled({
        tenantId: TENANT_XPOINT,
        instanceId: null,
        companyData: { global_ai_enabled: true, settings: {} }
    }), false);
});

test('resolveEffectiveConversationAiActive enforces active conversation states (blocks temp pause, definitive pause, open human, snoozed, resolved, sandbox mismatch)', () => {
    const companyOn = {
        global_ai_enabled: false,
        settings: { inbox_ai_overrides: { [INST_COMERCIAL]: true } }
    };
    const instConfig = { bot_active: true, chat_enabled: true };
    const nowMs = Date.now();

    assert.deepEqual(resolveEffectiveConversationAiActive({
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        companyData: companyOn,
        instanceConfig: instConfig,
        conversationId: CONV_COMERCIAL_ACTIVE,
        conversationData: { status: 'bot', ai_paused: false, snoozed_until: null },
        contactData: { bot_status: 'active', bot_paused_until: null },
        nowMs
    }), { active: true, reason: 'conversation_ai_active' });

    // Bruno F. M. Preto: Pausa Temporária em caixa IA ON
    assert.equal(resolveEffectiveConversationAiActive({
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        companyData: companyOn,
        instanceConfig: instConfig,
        conversationId: CONV_BRUNO_TEMP_PAUSED,
        conversationData: { status: 'open', ai_paused: true, ai_paused_manually: true },
        contactData: { bot_status: 'active', bot_paused_until: new Date(nowMs + 15 * 60000).toISOString() },
        nowMs
    }).active, false);

    // Pausa Definitiva
    assert.equal(resolveEffectiveConversationAiActive({
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        companyData: companyOn,
        instanceConfig: instConfig,
        conversationId: CONV_DEFINITIVE_PAUSED,
        conversationData: { status: 'open', ai_paused: true, ai_paused_manually: true },
        contactData: { bot_status: 'paused', bot_paused_until: null },
        nowMs
    }).active, false);

    // Conversa aberta por operador humano (status open)
    assert.equal(resolveEffectiveConversationAiActive({
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        companyData: companyOn,
        instanceConfig: instConfig,
        conversationId: CONV_OPEN_HUMAN,
        conversationData: { status: 'open', ai_paused: false },
        contactData: { bot_status: 'active', bot_paused_until: null },
        nowMs
    }).active, false);

    // Adiada (snoozed) ou Resolvida
    assert.equal(resolveEffectiveConversationAiActive({
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        companyData: companyOn,
        instanceConfig: instConfig,
        conversationId: 'conv-snoozed',
        conversationData: { status: 'snoozed', ai_paused: false, snoozed_until: new Date(nowMs + 60000).toISOString() },
        nowMs
    }).active, false);

    assert.equal(resolveEffectiveConversationAiActive({
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        companyData: companyOn,
        instanceConfig: instConfig,
        conversationId: 'conv-resolved',
        conversationData: { status: 'resolved', ai_paused: false },
        nowMs
    }).active, false);

    // Sandbox ativo
    assert.equal(resolveEffectiveConversationAiActive({
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        companyData: companyOn,
        instanceConfig: { ...instConfig, bot_test_numbers: '5511975960999' },
        conversationId: CONV_COMERCIAL_ACTIVE,
        conversationData: { status: 'bot', ai_paused: false },
        phone: '5511941136192',
        nowMs
    }).active, false);

    assert.equal(resolveEffectiveConversationAiActive({
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        companyData: companyOn,
        instanceConfig: { ...instConfig, bot_test_numbers: '5511975960999' },
        conversationId: CONV_OPEN_HUMAN,
        conversationData: { status: 'open', ai_paused: false },
        phone: '5511975960999',
        nowMs
    }).active, true);
});

test('analyzeAndPersistImageMessage: skips Gemini Vision on IA OFF inbox OR paused/open conversation even on IA ON inbox', async () => {
    const updates = [];
    const mockSupabase = createMultiTableSupabaseMock({ updates });

    assert.equal(await isInboxAiEnabledForAutoVision({
        supabase: mockSupabase,
        tenantId: TENANT_XPOINT,
        instanceId: INST_RONALDO_WEB
    }), false);
    assert.equal(await isInboxAiEnabledForAutoVision({
        supabase: mockSupabase,
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL
    }), true);

    assert.equal(await isConversationAiActiveForAutoVision({
        supabase: mockSupabase,
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        conversationId: CONV_BRUNO_TEMP_PAUSED
    }), false);
    assert.equal(await isConversationAiActiveForAutoVision({
        supabase: mockSupabase,
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        conversationId: CONV_COMERCIAL_ACTIVE
    }), true);

    let brunoKeyCalls = 0;
    let brunoGeminiCalls = 0;
    const brunoPausedRes = await analyzeAndPersistImageMessage({
        supabase: mockSupabase,
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        conversationId: CONV_BRUNO_TEMP_PAUSED,
        contactId: CONTACT_BRUNO,
        messageId: 'msg-bruno-1',
        imageBuffer: PNG_BYTES,
        mimeType: 'image/png',
        messageType: 'image',
        textMessage: '📸 Imagem / Foto',
        resolveKeyFn: async () => {
            brunoKeyCalls++;
            return 'fake-key';
        },
        generateContentFn: async () => {
            brunoGeminiCalls++;
            return 'Should NOT read Bruno photo while AI paused!';
        }
    });
    assert.equal(brunoKeyCalls, 0);
    assert.equal(brunoGeminiCalls, 0);
    assert.equal(brunoPausedRes.analysis, null);
    assert.equal(updates.length, 0);

    let ronaldoGeminiCalls = 0;
    const ronaldoBlocked = await analyzeAndPersistImageMessage({
        supabase: mockSupabase,
        tenantId: TENANT_XPOINT,
        instanceId: INST_RONALDO_WEB,
        conversationId: 'conv-estevao',
        messageId: 'msg-doc-1',
        imageBuffer: PNG_BYTES,
        mimeType: 'image/png',
        messageType: 'image',
        resolveKeyFn: async () => 'fake-key',
        generateContentFn: async () => {
            ronaldoGeminiCalls++;
            return 'Should not read';
        }
    });
    assert.equal(ronaldoGeminiCalls, 0);
    assert.equal(ronaldoBlocked.analysis, null);

    let comercialActiveGeminiCalls = 0;
    const allowedRes = await analyzeAndPersistImageMessage({
        supabase: mockSupabase,
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        conversationId: CONV_COMERCIAL_ACTIVE,
        contactId: CONTACT_ACTIVE,
        messageId: 'msg-totem-1',
        imageBuffer: PNG_BYTES,
        mimeType: 'image/png',
        messageType: 'image',
        textMessage: '📸 Imagem / Foto',
        speakerRole: 'client',
        resolveKeyFn: async () => 'fake-key',
        generateContentFn: async ({ modelName }) => {
            comercialActiveGeminiCalls++;
            return { text: 'Print do configurador totem.xpointsolucoes.com.br', modelUsed: modelName };
        }
    });
    assert.equal(comercialActiveGeminiCalls, 1);
    assert.equal(updates.length, 1);
    assert.match(allowedRes.analysis, /totem\.xpointsolucoes\.com\.br/);

    let manualGeminiCalls = 0;
    const manualRes = await analyzeAndPersistImageMessage({
        supabase: mockSupabase,
        tenantId: TENANT_XPOINT,
        instanceId: INST_COMERCIAL,
        conversationId: CONV_BRUNO_TEMP_PAUSED,
        messageId: 'msg-bruno-manual',
        imageBuffer: PNG_BYTES,
        mimeType: 'image/png',
        messageType: 'image',
        manualOverride: true,
        resolveKeyFn: async () => 'fake-key',
        generateContentFn: async ({ modelName }) => {
            manualGeminiCalls++;
            return { text: 'Leitura manual sob demanda', modelUsed: modelName };
        }
    });
    assert.equal(manualGeminiCalls, 1);
    assert.equal(manualRes.analysis, 'Leitura manual sob demanda');
});

test('AutoRagTrainer._enrichConversationMedia skips image Vision when inbox is IA OFF or conversation AI is paused/human', async () => {
    const trainer = new AutoRagTrainer();
    const mockSupabase = createMultiTableSupabaseMock();

    let imageAnalyzeCalls = 0;
    let audioTranscribeCalls = 0;
    const makeMsgs = () => ([
        {
            id: 'img-1',
            sender_type: 'client',
            direction: 'inbound',
            message_type: 'image',
            media_url: 'https://cdn.example.com/croqui.jpg',
            media_metadata: { mime_type: 'image/jpeg' },
            text_content: '📸 Imagem / Foto'
        },
        {
            id: 'aud-1',
            sender_type: 'human',
            direction: 'outbound',
            message_type: 'audio',
            media_url: 'https://cdn.example.com/voice.ogg',
            media_metadata: { mime_type: 'audio/ogg' },
            text_content: '🎵 Áudio',
            transcription: null
        }
    ]);

    // 1. Caixa IA OFF
    const msgsOff = makeMsgs();
    await trainer._enrichConversationMedia({
        supabase: mockSupabase,
        realtime: null,
        tenantId: TENANT_XPOINT,
        conversationId: CONV_COMERCIAL_ACTIVE,
        instanceId: INST_RONALDO_WEB,
        messages: msgsOff,
        transcribeFn: async () => {
            audioTranscribeCalls++;
            return { transcription: 'Áudio transcrito normalmente' };
        },
        analyzeImageFn: async () => {
            imageAnalyzeCalls++;
            return { analysis: 'Should not run on IA OFF' };
        }
    });
    assert.equal(imageAnalyzeCalls, 0);
    assert.equal(audioTranscribeCalls, 1);

    // 2. Caixa IA ON (Comercial), mas conversa PAUSADA (Bruno F. M. Preto)
    const msgsPausedConv = makeMsgs();
    await trainer._enrichConversationMedia({
        supabase: mockSupabase,
        realtime: null,
        tenantId: TENANT_XPOINT,
        conversationId: CONV_BRUNO_TEMP_PAUSED,
        instanceId: INST_COMERCIAL,
        messages: msgsPausedConv,
        transcribeFn: async () => ({ transcription: 'ok' }),
        analyzeImageFn: async () => {
            imageAnalyzeCalls++;
            return { analysis: 'Should not run on paused conversation' };
        }
    });
    assert.equal(imageAnalyzeCalls, 0);

    // 3. Caixa IA ON + conversa ATIVA (status: bot, ai_paused: false)
    const msgsActive = [makeMsgs()[0]];
    await trainer._enrichConversationMedia({
        supabase: mockSupabase,
        realtime: null,
        tenantId: TENANT_XPOINT,
        conversationId: CONV_COMERCIAL_ACTIVE,
        instanceId: INST_COMERCIAL,
        messages: msgsActive,
        transcribeFn: async () => ({ transcription: '' }),
        analyzeImageFn: async () => {
            imageAnalyzeCalls++;
            return { analysis: 'Print carrinho IA ativa na conversa' };
        }
    });
    assert.equal(imageAnalyzeCalls, 1);
    assert.equal(msgsActive[0].media_metadata?.image_analysis, 'Print carrinho IA ativa na conversa');
});

test('EventProcessor._triggerMediaEnrichment skips Gemini Vision when conversation is paused or IA OFF', async () => {
    const originalFrom = globalSupabase.from;
    const processor = new EventProcessor({ startBackgroundLoops: false });
    EventProcessor.tenantAiConfigCache = new Map();
    EventProcessor.visionCompanyCache = new Map();
    EventProcessor._mediaEnrichInFlight = new Map();

    const originalFetch = globalThis.fetch;
    let outboundVisionFetchCalls = 0;

    try {
        const mockSupabase = createMultiTableSupabaseMock();
        globalSupabase.from = mockSupabase.from.bind(mockSupabase);
        globalThis.fetch = async (url) => {
            if (String(url).includes('generativelanguage.googleapis.com')) {
                outboundVisionFetchCalls++;
            }
            throw new Error(`Unexpected fetch in test: ${url}`);
        };

        // Caso 1: Bruno F. M. Preto em Pausa Temporária dentro da caixa Comercial IA ON
        const pausedItemMsg = {
            id: 'msg-bruno-img',
            whatsapp_message_id: 'wa-bruno-1',
            tenant_id: TENANT_XPOINT,
            instance_id: INST_COMERCIAL,
            conversation_id: CONV_BRUNO_TEMP_PAUSED,
            sender_type: 'client',
            direction: 'inbound',
            message_type: 'image',
            text_content: '📸 Imagem / Foto',
            media_url: 'https://cdn.example.com/bruno-doc.png',
            media_metadata: { mime_type: 'image/png' }
        };
        const pausedItemB = {
            tenantId: TENANT_XPOINT,
            instanceId: INST_COMERCIAL,
            conversationId: CONV_BRUNO_TEMP_PAUSED,
            contactId: CONTACT_BRUNO,
            phone: '5511941136192',
            convStatus: 'open',
            aiPaused: true,
            senderType: 'client',
            direction: 'inbound',
            msgType: 'image',
            textMessage: '📸 Imagem / Foto',
            mediaUrl: 'https://cdn.example.com/bruno-doc.png',
            mediaMetadata: { mime_type: 'image/png' },
            _imageBuffer: PNG_BYTES
        };

        const resPaused = await processor._triggerMediaEnrichment(pausedItemMsg, pausedItemB);
        assert.equal(outboundVisionFetchCalls, 0);
        assert.equal(resPaused?.analysis, null);
        assert.equal(pausedItemB.imageAnalysis, undefined);
    } finally {
        globalSupabase.from = originalFrom;
        globalThis.fetch = originalFetch;
    }
});

test('AutomationWorker._resolvePendingAudioItems skips image Vision when conversation AI is paused or inbox is IA OFF', async () => {
    const originalFrom = globalSupabase.from;
    const originalFetch = globalThis.fetch;
    let geminiCalls = 0;

    try {
        const mockSupabase = createMultiTableSupabaseMock();
        globalSupabase.from = mockSupabase.from.bind(mockSupabase);
        globalThis.fetch = async (url) => {
            if (String(url).includes('generativelanguage.googleapis.com')) {
                geminiCalls++;
            }
            throw new Error(`Unexpected fetch in test: ${url}`);
        };

        const jobPaused = {
            params: {
                tenantId: TENANT_XPOINT,
                instanceId: INST_COMERCIAL,
                conversationId: CONV_BRUNO_TEMP_PAUSED,
                contactId: CONTACT_BRUNO,
                phone: '5511941136192'
            },
            textMessages: ['📸 Imagem / Foto'],
            inboundItems: [
                {
                    messageId: 'msg-bruno-pending',
                    whatsappMessageId: 'wa-bruno-pending',
                    messageType: 'image',
                    mediaUrl: 'https://cdn.example.com/sketch.jpg',
                    rawText: '📸 Imagem / Foto',
                    mediaMetadata: { mime_type: 'image/jpeg' },
                    imageAnalysis: null
                }
            ]
        };

        await AutomationWorker._resolvePendingAudioItems(jobPaused);
        assert.equal(geminiCalls, 0);
        assert.equal(jobPaused.inboundItems[0].imageAnalysis, null);
        assert.equal(jobPaused.textMessages[0], '📸 Imagem / Foto');
    } finally {
        globalSupabase.from = originalFrom;
        globalThis.fetch = originalFetch;
    }
});
