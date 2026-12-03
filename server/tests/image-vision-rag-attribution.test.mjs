import test from 'node:test';
import assert from 'node:assert/strict';

import {
    EMPTY_IMAGE_PLACEHOLDER_PATTERNS,
    analyzeAndPersistImageMessage,
    analyzeImageWithGemini,
    buildImageUnderstandingPrompt,
    formatImageAnalysisForAi,
    isImagePlaceholderText,
    resolveImageMimeType
} from '../src/automation-worker/image-analyzer.js';

import {
    EMPTY_AUDIO_PLACEHOLDER,
    formatAudioTranscriptForAi,
    resolveMessageTextForAi,
    resolveSpeakerRoleFromMessageRow
} from '../src/automation-worker/audio-transcriber.js';

import {
    evaluateResponseAttribution,
    hasSessionGreetingAlreadySent,
    stripRedundantSessionGreeting
} from '../src/automation-worker/turn-coordinator.js';

import { AutoRagTrainer } from '../src/automation-worker/auto-rag-trainer.js';
import { isEligibleAuthoredMessage } from '../src/api-gateway/inbox-knowledge-analyzer.js';

test('image-analyzer: normalizes mime types, placeholders and formats speaker-aware Vision context', () => {
    assert.equal(EMPTY_IMAGE_PLACEHOLDER_PATTERNS.has('📸 imagem / foto'), true);
    assert.equal(isImagePlaceholderText('📸 Imagem / Foto'), true);
    assert.equal(isImagePlaceholderText('[foto]'), true);
    assert.equal(isImagePlaceholderText('Print do anúncio no ML'), false);

    assert.equal(resolveImageMimeType('image/jpg', ''), 'image/jpeg');
    assert.equal(resolveImageMimeType('', 'https://cdn.example.com/ad.png?v=1'), 'image/png');
    assert.equal(resolveImageMimeType('', 'https://cdn.example.com/pic.webp'), 'image/webp');

    const clientCtx = formatImageAnalysisForAi('Print Mercado Livre: Gabinete Para Totem R$ 1.400 - X-Design Techwood', {
        caption: '📸 Imagem / Foto',
        speakerRole: 'client'
    });
    assert.match(clientCtx, /\[Imagem enviada pelo Cliente — Análise Visual \(Gemini Vision\)\]:/);
    assert.doesNotMatch(clientCtx, /\[Legenda da imagem\]/);

    const humanWithCaption = formatImageAnalysisForAi('Foto da frente do gabinete branco', {
        caption: 'Segue o modelo em estoque',
        speakerRole: 'human'
    });
    assert.match(humanWithCaption, /\[Legenda da imagem\]: "Segue o modelo em estoque"/);
    assert.match(humanWithCaption, /\[Imagem enviada pelo Atendente — Análise Visual \(Gemini Vision\)\]:/);

    const prompt = buildImageUnderstandingPrompt();
    assert.match(prompt, /NUNCA responda perguntas genéricas ignorando a foto/);
});

test('image-analyzer: uses gemini-3.8-flash primary, falls back to 2.5-flash on transient error, and persists + publishes realtime', async () => {
    const calledModels = [];
    const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

    const visionResult = await analyzeImageWithGemini({
        geminiKey: 'fake-key',
        imageBuffer: pngBytes,
        mimeType: 'image/png',
        caption: 'Qual valor direto?',
        generateContentFn: async ({ modelName }) => {
            calledModels.push(modelName);
            if (modelName === 'gemini-3.8-flash') {
                throw new Error('503 Service Unavailable');
            }
            return 'Print do Mercado Livre: Gabinete Para Totem De Autoatendimentos por R$ 1.400 (X-Design Techwood).';
        }
    });

    assert.deepEqual(calledModels, ['gemini-3.8-flash', 'gemini-2.5-flash']);
    assert.equal(visionResult.modelUsed, 'gemini-2.5-flash');
    assert.match(visionResult.analysis, /Gabinete Para Totem De Autoatendimentos/);

    // Now test persistence + realtime emit AND reuse on second call
    const updates = [];
    const realtimeEvents = [];
    const mockSupabase = {
        from(table) {
            assert.equal(table, 'messages');
            return {
                update(payload) {
                    updates.push(payload);
                    return {
                        eq() { return this; },
                        select() {
                            return {
                                maybeSingle: async () => ({
                                    data: {
                                        id: 'msg-1',
                                        whatsapp_message_id: 'wa-msg-1',
                                        conversation_id: 'conv-1',
                                        media_metadata: payload.media_metadata
                                    },
                                    error: null
                                })
                            };
                        }
                    };
                },
                select() {
                    return {
                        eq() {
                            return {
                                maybeSingle: async () => ({
                                    data: {
                                        media_url: 'https://cdn.example.com/ml.png',
                                        text_content: '📸 Imagem / Foto',
                                        media_metadata: { mime_type: 'image/png' }
                                    },
                                    error: null
                                })
                            };
                        }
                    };
                }
            };
        }
    };
    const mockRealtime = {
        async publishInboxEvent(tenantId, eventName, payload) {
            realtimeEvents.push({ tenantId, eventName, payload });
        }
    };

    const persisted = await analyzeAndPersistImageMessage({
        supabase: mockSupabase,
        realtime: mockRealtime,
        tenantId: 'tenant-1',
        instanceId: 'inst-1',
        conversationId: 'conv-1',
        messageId: 'msg-1',
        whatsappMessageId: 'wa-msg-1',
        imageBuffer: pngBytes,
        mimeType: 'image/png',
        messageType: 'image',
        textMessage: '📸 Imagem / Foto',
        speakerRole: 'client',
        resolveKeyFn: async () => 'fake-key',
        generateContentFn: async ({ modelName }) => ({
            text: 'Anúncio ML R$ 1.400 — X-Design Techwood',
            modelUsed: modelName
        })
    });

    assert.equal(persisted.reusedExisting, false);
    assert.equal(persisted.mediaMetadata.image_analysis, 'Anúncio ML R$ 1.400 — X-Design Techwood');
    assert.equal(updates.length, 1);
    assert.equal(updates[0].media_metadata.image_analysis, 'Anúncio ML R$ 1.400 — X-Design Techwood');
    assert.equal(realtimeEvents.length, 1);
    assert.equal(realtimeEvents[0].eventName, 'message.update');
    assert.equal(realtimeEvents[0].payload.media_metadata.image_analysis, 'Anúncio ML R$ 1.400 — X-Design Techwood');

    // Second call with cached image_analysis in mediaMetadata must NOT call Gemini again
    let geminiCalled = false;
    const cached = await analyzeAndPersistImageMessage({
        supabase: mockSupabase,
        tenantId: 'tenant-1',
        messageId: 'msg-1',
        mediaUrl: 'https://cdn.example.com/ml.png',
        messageType: 'image',
        textMessage: '📸 Imagem / Foto',
        mediaMetadata: persisted.mediaMetadata,
        speakerRole: 'client',
        resolveKeyFn: async () => 'fake-key',
        generateContentFn: async () => {
            geminiCalled = true;
            return 'should not run';
        }
    });
    assert.equal(geminiCalled, false);
    assert.equal(cached.reusedExisting, true);
    assert.match(cached.aiText, /Anúncio ML R\$ 1\.400/);
});

test('audio-transcriber: formats speaker roles (client vs human vs bot) and resolves image+audio rows cleanly', () => {
    assert.equal(resolveSpeakerRoleFromMessageRow({ sender_type: 'human' }), 'human');
    assert.equal(resolveSpeakerRoleFromMessageRow({ direction: 'outbound', sender_type: 'agent' }), 'human');
    assert.equal(resolveSpeakerRoleFromMessageRow({ sender_type: 'bot' }), 'bot');
    assert.equal(resolveSpeakerRoleFromMessageRow({ sender_type: 'client' }), 'client');

    assert.equal(
        formatAudioTranscriptForAi('Você pode usar Windows para o totem funcionar mais fluido.', 'human'),
        '[Áudio do atendente transcrito]: "Você pode usar Windows para o totem funcionar mais fluido."'
    );
    assert.equal(
        formatAudioTranscriptForAi('Preciso colocar numa clínica médica para telemedicina.', 'client'),
        '[Áudio do cliente transcrito]: "Preciso colocar numa clínica médica para telemedicina."'
    );
    assert.equal(
        formatAudioTranscriptForAi(EMPTY_AUDIO_PLACEHOLDER, 'human'),
        '[Áudio do atendente sem fala detectável]'
    );

    const imgMsgAiText = resolveMessageTextForAi({
        sender_type: 'client',
        message_type: 'image',
        text_content: '📸 Imagem / Foto',
        media_metadata: {
            image_analysis: 'Print do anúncio Mercado Livre R$ 1.400'
        }
    });
    assert.match(imgMsgAiText, /\[Imagem enviada pelo Cliente — Análise Visual \(Gemini Vision\)\]: Print do anúncio Mercado Livre R\$ 1\.400/);
});

test('turn-coordinator: suppresses redundant session greetings and attributes RAG / IA + RAG / IA + Sistema / IA honestly', () => {
    assert.equal(hasSessionGreetingAlreadySent([{ sender_type: 'client', text_content: 'Bom dia' }]), false);
    assert.equal(hasSessionGreetingAlreadySent([{ sender_type: 'bot', text_content: 'Bom dia! Seja muito bem-vindo à X-Point!' }]), true);

    const dupReply = 'Bom dia!\nTudo bem por aí? 😊\n\nVi no seu print que esse é o nosso anúncio do Mercado Livre por R$ 1.400 com taxas.';
    const stripped = stripRedundantSessionGreeting(dupReply, { hasGreetingInCurrentSession: true });
    assert.equal(stripped, 'Vi no seu print que esse é o nosso anúncio do Mercado Livre por R$ 1.400 com taxas.');

    // Greeting allowed when not sent yet in this session
    assert.equal(stripRedundantSessionGreeting(dupReply, { hasGreetingInCurrentSession: false }), dupReply);

    // Pure RAG attribution
    const ragAttr = evaluateResponseAttribution({
        semanticMatches: [
            {
                document_name: 'Playbook Comercial X-Point',
                section: 'Mercado Livre vs PIX Direto',
                content: 'No Mercado Livre o gabinete sai a R$ 1.400 por conta das taxas e frete. Direto no WhatsApp via PIX fica R$ 990.',
                vector_similarity: 0.78,
                lexical_score: 0.12,
                metadata: { source: 'playbook' }
            }
        ],
        queryText: 'Por que está R$ 1.400 no Mercado Livre?',
        responseText: 'Esse é o nosso anúncio no Mercado Livre por R$ 1.400 devido às taxas do marketplace; comprando direto no PIX sai R$ 990.',
        usedImageVision: true,
        usedMemoryHistory: true
    });
    assert.equal(ragAttr.response_source, 'RAG');
    assert.equal(ragAttr.rag_sources.length, 1);
    assert.equal(ragAttr.rag_sources[0].document_name, 'Playbook Comercial X-Point');
    assert.equal(ragAttr.multimodal_context.used_image_vision, true);
    assert.equal(ragAttr.multimodal_context.used_memory_history, true);

    // System tool attribution
    const sysAttr = evaluateResponseAttribution({
        semanticMatches: [],
        queryText: 'Qual o frete para 40261065?',
        responseText: 'O PAC para Salvador sai R$ 186,01.',
        toolExecutionHistory: [{ toolName: 'calculate_shipping' }]
    });
    assert.equal(sysAttr.response_source, 'IA + Sistema');
    assert.deepEqual(sysAttr.tools_used, ['calculate_shipping']);

    // Weak RAG + tools => IA + RAG
    const hybridAttr = evaluateResponseAttribution({
        semanticMatches: [
            {
                document_name: 'Catálogo Oficial Totem Pro',
                section: 'Modelos',
                content: 'Gabinete de parede recomendado para clínicas.',
                vector_similarity: 0.45,
                lexical_score: 0.02
            }
        ],
        queryText: 'Tem gabinete de parede?',
        responseText: 'Temos o gabinete de parede disponível.',
        toolExecutionHistory: [{ toolName: 'fetch_live_catalog' }]
    });
    assert.equal(hybridAttr.response_source, 'IA + RAG');

    // Pure IA attribution when neither RAG chunks nor tools match
    const pureAiAttr = evaluateResponseAttribution({
        semanticMatches: [],
        queryText: 'Ok obrigado',
        responseText: 'Imagina, fico à disposição!',
        toolExecutionHistory: []
    });
    assert.equal(pureAiAttr.response_source, 'IA');
});

test('auto-rag-trainer & inbox-knowledge-analyzer: enrich outbound human audio + inbound images before RAG extraction', async () => {
    const trainer = new AutoRagTrainer();
    const insertedChunks = [];
    const docUpdates = [];
    let promptSeenByGemini = '';

    const sampleMsgs = [
        {
            id: 'm1',
            sender_type: 'client',
            direction: 'inbound',
            message_type: 'image',
            text_content: '📸 Imagem / Foto',
            media_url: 'https://cdn.example.com/ml.jpg',
            media_metadata: { mime_type: 'image/jpeg' },
            transcription: null,
            timestamp: '2026-12-03T10:39:23Z'
        },
        {
            id: 'm2',
            sender_type: 'human',
            direction: 'outbound',
            message_type: 'audio',
            text_content: '🎵 Áudio',
            media_url: 'https://cdn.example.com/human-audio.ogg',
            media_metadata: { mime_type: 'audio/ogg' },
            transcription: null,
            timestamp: '2026-12-03T10:56:21Z'
        }
    ];

    const mockSupabase = {
        from(table) {
            if (table === 'conversations') {
                return {
                    select() { return this; },
                    eq() { return this; },
                    maybeSingle: async () => ({ data: { instance_id: 'inst-comercial-xpoint' }, error: null })
                };
            }
            if (table === 'messages') {
                return {
                    select() { return this; },
                    eq() { return this; },
                    neq() { return this; },
                    order() { return this; },
                    limit: async () => ({ data: [...sampleMsgs].reverse(), error: null })
                };
            }
            if (table === 'knowledge_documents') {
                return {
                    select() { return this; },
                    eq() { return this; },
                    is() { return this; },
                    order() { return this; },
                    limit() { return this; },
                    maybeSingle: async () => ({
                        data: { id: 'doc-auto-1', metadata: { source: 'auto-rag-trainer' } },
                        error: null
                    }),
                    update(payload) {
                        docUpdates.push(payload);
                        return { eq: async () => ({ error: null }) };
                    }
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
            throw new Error(`Unexpected table: ${table}`);
        },
        rpc: async (fnName) => {
            if (fnName === 'match_knowledge_chunks') {
                return { data: [], error: null };
            }
            return { data: [], error: null };
        }
    };

    const result = await trainer.trainFromResolvedConversation('tenant-xpoint', 'conv-5571', {
        supabase: mockSupabase,
        resolveKeyFn: async () => 'fake-gemini-key',
        transcribeFn: async ({ speakerRole }) => {
            assert.equal(speakerRole, 'human');
            return { transcription: 'Para telemedicina em clínica recomendamos mini PC Windows ao invés de Android para evitar travamento.' };
        },
        analyzeImageFn: async ({ speakerRole }) => {
            assert.equal(speakerRole, 'client');
            return {
                analysis: 'Anúncio no Mercado Livre do Gabinete Para Totem por R$ 1.400 vendido pela X-Design Techwood',
                mediaMetadata: {
                    mime_type: 'image/jpeg',
                    image_analysis: 'Anúncio no Mercado Livre do Gabinete Para Totem por R$ 1.400 vendido pela X-Design Techwood'
                }
            };
        },
        generateContentFn: async ({ userPrompt }) => {
            promptSeenByGemini = userPrompt;
            return '1. Para consultas médicas e telemedicina em clínica, recomendar kit com mini PC Windows para máxima estabilidade em vez de Android.\n2. Quando o cliente enviar print de anúncio do Mercado Livre da X-Design Techwood, explicar a diferença de taxas em relação ao preço direto via PIX.';
        },
        embedFn: async () => Array.from({ length: 384 }, () => 0.05)
    });

    assert.match(promptSeenByGemini, /Cliente: \[Imagem enviada pelo Cliente — Análise Visual \(Gemini Vision\)\]: Anúncio no Mercado Livre/);
    assert.match(promptSeenByGemini, /Atendente Humano: \[Áudio do atendente transcrito\]: "Para telemedicina em clínica recomendamos mini PC Windows/);
    assert.equal(result.insertedCount, 2);
    assert.equal(insertedChunks.length, 2);
    assert.equal(insertedChunks[0].instance_id, 'inst-comercial-xpoint');
    assert.equal(docUpdates.length, 1);

    // Also verify inbox-knowledge-analyzer honors image_analysis and ignores bare placeholders
    const eligibleImg = isEligibleAuthoredMessage({
        sender_type: 'client',
        message_type: 'image',
        text_content: '📸 Imagem / Foto',
        media_metadata: { image_analysis: 'Print do Mercado Livre: Gabinete CNC R$ 1.400' }
    });
    assert.equal(eligibleImg.eligible, true);
    assert.match(eligibleImg.text, /\[Imagem analisada\]: Print do Mercado Livre/);

    const ineligibleImg = isEligibleAuthoredMessage({
        sender_type: 'client',
        message_type: 'image',
        text_content: '📸 Imagem / Foto',
        media_metadata: {}
    });
    assert.equal(ineligibleImg.eligible, false);
});
