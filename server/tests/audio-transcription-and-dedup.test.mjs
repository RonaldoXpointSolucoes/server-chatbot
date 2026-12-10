import test from 'node:test';
import assert from 'node:assert/strict';

import {
    resolveAudioMimeType,
    formatAudioTranscriptForAi,
    resolveMessageTextForAi,
    transcribeAudioWithGemini,
    transcribeAndPersistAudioMessage,
    EMPTY_AUDIO_PLACEHOLDER
} from '../src/automation-worker/audio-transcriber.js';

import {
    buildAssistantIdentityPrompt,
    buildAudioUnderstandingPrompt,
    detectDuplicateBotReply,
    ConversationTurnCoordinator
} from '../src/automation-worker/turn-coordinator.js';

import { AutomationWorker } from '../src/automation-worker/agent.js';
import { analyzeAndPersistImageMessage } from '../src/automation-worker/image-analyzer.js';

test('buildAssistantIdentityPrompt preserva o nome Luna para tenants B2B/software e proibe recusar audios', () => {
    const prompt = buildAssistantIdentityPrompt({
        domainCaps: { isExplicitNonFoodCategory: true },
        companyName: 'X-Point Soluções',
        nomeIa: 'X-Point Soluções',
        assistantName: 'Luna'
    });

    assert.match(prompt, /Luna/);
    assert.match(prompt, /X-Point Soluções/);
    assert.doesNotMatch(prompt, /Nunca.*se apresente como "Luna"/i);

    const foodPrompt = buildAssistantIdentityPrompt({
        domainCaps: { isExplicitNonFoodCategory: false },
        companyName: 'BurguerPlus',
        nomeIa: 'Luna',
        assistantName: 'Luna'
    });
    assert.match(foodPrompt, /Luna/);

    const audioPrompt = buildAudioUnderstandingPrompt();
    assert.match(audioPrompt, /\[Áudio do cliente transcrito\]/);
    assert.match(audioPrompt, /Não consigo ouvir áudios por aqui/i);
    assert.match(audioPrompt, /NUNCA diga/i);
});

test('audio-transcriber normaliza MIME types, formata transcricoes e resolve texto para o contexto da IA', () => {
    assert.equal(resolveAudioMimeType('audio/ogg; codecs=opus', ''), 'audio/ogg');
    assert.equal(resolveAudioMimeType('audio/opus', ''), 'audio/ogg');
    assert.equal(resolveAudioMimeType('', 'https://cdn.example.com/voice.webm'), 'audio/webm');
    assert.equal(resolveAudioMimeType('', 'https://cdn.example.com/clip.m4a'), 'audio/mp4');

    const transcript = 'Gostaria de saber mais sobre o sistema do totem de autoatendimento.';
    const formatted = formatAudioTranscriptForAi(transcript);
    assert.equal(formatted, `[Áudio do cliente transcrito]: "${transcript}"`);

    assert.equal(
        formatAudioTranscriptForAi(EMPTY_AUDIO_PLACEHOLDER),
        '[Áudio do cliente sem fala detectável]'
    );

    assert.equal(
        resolveMessageTextForAi({
            message_type: 'audio',
            text_content: '🎵 Áudio',
            transcription: transcript
        }),
        formatted
    );

    assert.equal(
        resolveMessageTextForAi({
            message_type: 'text',
            text_content: 'Boa tarde',
            transcription: null
        }),
        'Boa tarde'
    );
});

test('transcribeAudioWithGemini e transcribeAndPersistAudioMessage transcrevem, persistem e emitem message.update', async () => {
    const fakeBuffer = Buffer.from('fake-ogg-audio-bytes');
    let capturedMime = null;
    let capturedPromptText = null;

    const transcriptText = await transcribeAudioWithGemini({
        audioBuffer: fakeBuffer,
        mimeType: 'audio/ogg; codecs=opus',
        generateContentFn: async ({ contents, mimeType }) => {
            capturedMime = mimeType;
            capturedPromptText = contents?.[0]?.text || '';
            return 'Esse sistema emite nota fiscal e controla estoque?';
        }
    });

    assert.equal(capturedMime, 'audio/ogg');
    assert.match(capturedPromptText, /transcrição de áudios/i);
    assert.equal(transcriptText, 'Esse sistema emite nota fiscal e controla estoque?');

    // Simula persistência em Supabase + realtime emit
    let updatedPayload = null;
    let emittedEvent = null;

    const mockSupabase = {
        from(table) {
            assert.equal(table, 'messages');
            let mode = 'select';
            let payloadToUpdate = null;
            return {
                select() { return this; },
                update(payload) {
                    mode = 'update';
                    payloadToUpdate = payload;
                    return this;
                },
                eq() { return this; },
                async maybeSingle() {
                    if (mode === 'select') {
                        return { data: { id: 'msg-1', transcription: null, media_url: 'https://cdn/audio.ogg', media_metadata: { mime_type: 'audio/ogg' } }, error: null };
                    }
                    updatedPayload = payloadToUpdate;
                    return {
                        data: {
                            id: 'msg-1',
                            conversation_id: 'conv-1',
                            transcription: payloadToUpdate.transcription
                        },
                        error: null
                    };
                }
            };
        }
    };

    const mockRealtime = {
        async publishInboxEvent(tenantId, eventName, data) {
            emittedEvent = { tenantId, eventName, data };
        }
    };

    const res = await transcribeAndPersistAudioMessage({
        supabase: mockSupabase,
        realtime: mockRealtime,
        tenantId: 'tenant-xpoint',
        instanceId: 'inst-comercial',
        conversationId: 'conv-1',
        messageId: 'msg-1',
        whatsappMessageId: 'WA-AUDIO-1',
        mediaUrl: 'https://cdn/audio.ogg',
        audioBuffer: fakeBuffer,
        mimeType: 'audio/ogg; codecs=opus',
        messageType: 'audio',
        textMessage: '🎵 Áudio',
        resolveKeyFn: async () => 'AIzaFakeTestKey12345678901234567890',
        generateContentFn: async () => 'Esse sistema emite nota fiscal e controla estoque?'
    });

    assert.equal(res.reusedExisting, false);
    assert.equal(res.transcription, 'Esse sistema emite nota fiscal e controla estoque?');
    assert.equal(res.aiText, '[Áudio do cliente transcrito]: "Esse sistema emite nota fiscal e controla estoque?"');
    assert.deepEqual(updatedPayload, { transcription: 'Esse sistema emite nota fiscal e controla estoque?' });
    assert.equal(emittedEvent?.eventName, 'message.update');
    assert.equal(emittedEvent?.data?.message?.transcription, 'Esse sistema emite nota fiscal e controla estoque?');
});

test('ConversationTurnCoordinator serializa turnos concorrentes e aborta sleep pre-envio ao chegar nova mensagem', async () => {
    const coord = new ConversationTurnCoordinator();
    const order = [];

    const p1 = coord.runSerialized('conv-mutex', async () => {
        order.push('start-1');
        await new Promise(r => setTimeout(r, 40));
        order.push('end-1');
        return 'ok-1';
    });

    const p2 = coord.runSerialized('conv-mutex', async () => {
        order.push('start-2');
        order.push('end-2');
        return 'ok-2';
    });

    const results = await Promise.all([p1, p2]);
    assert.deepEqual(results, ['ok-1', 'ok-2']);
    assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2']);

    // Testa wakeup interruptível imediato
    const seq1 = coord.bumpInboundSeq('conv-sleep');
    const sleepPromise = coord.interruptibleSleep('conv-sleep', 5000, () => coord.getInboundSeq('conv-sleep') !== seq1);
    setTimeout(() => {
        coord.bumpInboundSeq('conv-sleep');
        coord.supersedePreDispatchWait('conv-sleep', 'new_inbound_message');
    }, 20);
    const waitRes = await sleepPromise;
    assert.equal(waitRes.superseded, true);
    assert.equal(waitRes.reason, 'new_inbound_message');
});

test('detectDuplicateBotReply bloqueia envio identico recente no cache ou historico DB', () => {
    const candidate = 'Boa noite, Bruno!\nTudo bem? Seja muito bem-vindo à X-Point Soluções!';
    const hitCache = detectDuplicateBotReply({
        candidateText: candidate,
        recentSentEntry: {
            normalizedText: 'boa noite, bruno! tudo bem? seja muito bem-vindo a x-point solucoes!',
            sentAt: Date.now() - 15000
        }
    });
    assert.equal(hitCache.duplicate, true);
    assert.equal(hitCache.reason, 'exact_recent_sent_cache');

    const missDifferent = detectDuplicateBotReply({
        candidateText: 'Nossos gabinetes custam a partir de R$ 1.890,00.',
        recentSentEntry: {
            normalizedText: 'boa noite, bruno! tudo bem? seja muito bem-vindo a x-point solucoes!',
            sentAt: Date.now() - 15000
        }
    });
    assert.equal(missDifferent.duplicate, false);
});

test('AutomationWorker consolida mensagens recebidas durante composicao pre-envio e impede saudacao duplicada', async () => {
    const worker = new AutomationWorker();
    const convId = 'conv-bruno-race';
    const sentMessages = [];
    const generatedPrompts = [];

    worker.checkCanSendAiResponse = async () => ({ allowed: true });
    worker.getConversationHistory = async () => [];

    worker.generateResponse = async ({ textMessage }) => {
        generatedPrompts.push(textMessage);
        return `Olá Bruno! Tudo bem? Sou a Luna da X-Point. Recebi: ${textMessage}`;
    };

    // Simula sendFinalResponse com composing sleep interruptível real sem gravar no Supabase real
    worker.sendFinalResponse = async (params, finalText, coordOpts = null) => {
        const convKey = coordOpts?.key || params.conversationId;
        const isSuperseded = () => Boolean(
            coordOpts?.job?.cancelled ||
            (coordOpts?.expectedSeq != null && worker.turnCoordinator.getInboundSeq(convKey) !== coordOpts.expectedSeq)
        );
        const waitRes = await worker.turnCoordinator.interruptibleSleep(convKey, 120, isSuperseded);
        if (waitRes.superseded || isSuperseded()) {
            return { sent: false, reason: 'superseded_by_new_inbound' };
        }
        if (coordOpts?.job) coordOpts.job.dispatched = true;
        sentMessages.push(finalText);
        worker.turnCoordinator.recordSentReply(convKey, finalText);
        return { sent: true, reason: null };
    };

    const baseParams = {
        tenantId: 'tenant-xpoint',
        instanceId: 'inst-comercial',
        conversationId: convId,
        contactId: 'contact-bruno',
        jid: '5541992132928@s.whatsapp.net',
        botId: 'bot-sdr',
        botSettings: { id: 'bot-sdr', name: 'Qualificador SDR' },
        sock: { user: { id: 'bot' }, sendPresenceUpdate: async () => {} },
        botDelay: 15
    };

    // 1. Cliente envia a primeira mensagem e o job inicia imediatamente
    await worker.processMessage({
        ...baseParams,
        whatsappMessageId: 'WA-MSG-1',
        textMessage: 'Olá, vim do Totem'
    });
    const job1 = worker.pendingJobs.get(convId);
    clearTimeout(job1.generationTimeout);
    const run1Promise = worker.triggerGeneration(convId, job1);

    // 2. Enquanto está na janela de digitação/composing (após geração), cliente manda a segunda mensagem!
    await new Promise(r => setTimeout(r, 35));
    await worker.processMessage({
        ...baseParams,
        whatsappMessageId: 'WA-MSG-2',
        textMessage: 'Boa tarde vi o vídeo sobre totens'
    });

    await run1Promise;

    // Aguardar o debounce consolidado disparar após 1.5s ou acelerar executando o timer pendente
    const activeConsolidatedJob = worker.pendingJobs.get(convId);
    assert.ok(activeConsolidatedJob, 'Consolidated job must still be pending for the merged turn');
    assert.equal(sentMessages.length, 0, 'First outdated greeting must be aborted BEFORE WhatsApp dispatch');
    assert.deepEqual(activeConsolidatedJob.textMessages, ['Olá, vim do Totem', 'Boa tarde vi o vídeo sobre totens']);

    clearTimeout(activeConsolidatedJob.generationTimeout);
    await worker.triggerGeneration(convId, activeConsolidatedJob);

    assert.equal(sentMessages.length, 1, 'Must send strictly ONE consolidated reply instead of two greetings');
    assert.match(generatedPrompts.at(-1), /Olá, vim do Totem/);
    assert.match(generatedPrompts.at(-1), /Boa tarde vi o vídeo sobre totens/);
});

test('AutomationWorker serializa resposta apos dispatched=true para que o turno 2 enxergue a saudacao do turno 1', async () => {
    const worker = new AutomationWorker();
    const convId = 'conv-bruno-sequential';
    const dbMessages = [];
    const seenHistoryCounts = [];

    worker.checkCanSendAiResponse = async () => ({ allowed: true });
    worker.getConversationHistory = async () => {
        seenHistoryCounts.push(dbMessages.length);
        return dbMessages.map(m => ({ role: m.role, parts: [{ text: m.text }] }));
    };

    worker.generateResponse = async ({ textMessage, history }) => {
        if (history.some(h => h.role === 'model')) {
            return `Resposta de continuidade sem boas-vindas para: ${textMessage}`;
        }
        return `Boa noite, Bruno! Aqui é a Luna da X-Point! (${textMessage})`;
    };

    worker.sendFinalResponse = async (params, finalText, coordOpts = null) => {
        if (coordOpts?.job) coordOpts.job.dispatched = true;
        // Simula latência de envio WhatsApp + INSERT no Supabase (70ms)
        await new Promise(r => setTimeout(r, 70));
        dbMessages.push({ role: 'user', text: params.textMessage });
        dbMessages.push({ role: 'model', text: finalText });
        return { sent: true, reason: null };
    };

    const baseParams = {
        tenantId: 'tenant-xpoint',
        instanceId: 'inst-comercial',
        conversationId: convId,
        contactId: 'contact-bruno',
        jid: '5541992132928@s.whatsapp.net',
        botId: 'bot-sdr',
        botSettings: { id: 'bot-sdr', name: 'Qualificador SDR' },
        sock: { user: { id: 'bot' }, sendPresenceUpdate: async () => {} },
        botDelay: 0
    };

    await worker.processMessage({
        ...baseParams,
        whatsappMessageId: 'WA-SEQ-1',
        textMessage: 'Olá, vim do Totem'
    });
    const job1 = worker.pendingJobs.get(convId);
    clearTimeout(job1.generationTimeout);

    // Dispara turno 1; logo em seguida (quando já está dispatching), chega WA-SEQ-2
    const p1 = worker.triggerGeneration(convId, job1);
    await new Promise(r => setTimeout(r, 20));
    await worker.processMessage({
        ...baseParams,
        whatsappMessageId: 'WA-SEQ-2',
        textMessage: 'Qual o valor do gabinete?'
    });
    const job2 = worker.pendingJobs.get(convId);
    assert.notEqual(job2, job1, 'Follow-up after dispatched=true must create a fresh queued job');
    clearTimeout(job2.generationTimeout);

    // Mesmo invocando triggerGeneration do job2 imediatamente, o mutex serializa após job1 gravar no banco!
    const p2 = worker.triggerGeneration(convId, job2);
    await Promise.all([p1, p2]);

    assert.equal(seenHistoryCounts[0], 0, 'Turn 1 sees empty history');
    assert.equal(seenHistoryCounts[1], 2, 'Turn 2 MUST wait for Turn 1 DB insert and see both user and model rows');
    assert.match(dbMessages[3].text, /^Resposta de continuidade sem boas-vindas/);

    // Garante também idempotência por whatsappMessageId
    await worker.processMessage({
        ...baseParams,
        whatsappMessageId: 'WA-SEQ-2',
        textMessage: 'Qual o valor do gabinete?'
    });
    assert.equal(worker.pendingJobs.size, 0, 'Duplicate whatsappMessageId must be ignored');
});

test('transcribeAndPersistAudioMessage e analyzeAndPersistImageMessage ignoram HTTP 400 permanente sem flood de warn e evitam retentativa no banco', async () => {
    const dbState = {
        id: 'msg-dead-audio-400',
        whatsapp_message_id: 'WA-DEAD-400',
        instance_id: 'inst-1',
        conversation_id: 'conv-1',
        media_url: 'https://cdn.example.com/chat_media/missing_400.ogg',
        transcription: null,
        media_metadata: { mime_type: 'audio/ogg; codecs=opus' }
    };

    const createMsgSupabaseMock = () => ({
        from() {
            const chain = {
                select() { return chain; },
                eq() { return chain; },
                limit() { return chain; },
                async maybeSingle() {
                    return { data: { ...dbState, media_metadata: { ...dbState.media_metadata } }, error: null };
                },
                update(patch) {
                    if (patch?.media_metadata) {
                        dbState.media_metadata = { ...patch.media_metadata };
                    }
                    return chain;
                },
                then(resolve, reject) {
                    return Promise.resolve({ data: { ...dbState }, error: null }).then(resolve, reject);
                }
            };
            return chain;
        }
    });

    let fetchCalls = 0;
    const warns = [];
    const infos = [];
    const logger = {
        warn: (...a) => warns.push(a.join(' ')),
        info: (...a) => infos.push(a.join(' '))
    };
    const deadFetchFn = async () => {
        fetchCalls++;
        return new Response('{"statusCode":"404","error":"not_found"}', { status: 400 });
    };

    const res1 = await transcribeAndPersistAudioMessage({
        supabase: createMsgSupabaseMock(),
        tenantId: 'tenant-1',
        instanceId: 'inst-1',
        conversationId: 'conv-1',
        messageId: dbState.id,
        mediaUrl: dbState.media_url,
        fetchFn: deadFetchFn,
        resolveKeyFn: async () => 'fake-key',
        logger
    });

    assert.equal(fetchCalls, 1);
    assert.equal(res1.transcription, null);
    assert.equal(res1.skippedUnavailable, true);
    assert.equal(warns.length, 0, 'HTTP 400 permanente de storage ausente nao deve gerar warn em DevLogger');
    assert.equal(infos.length, 1);
    assert.equal(dbState.media_metadata.transcription_unavailable_url, dbState.media_url);
    assert.equal(dbState.media_metadata.transcription_error_status, 400);

    // Segunda chamada com mesma mensagem ja marcada no banco NAO deve refazer fetch HTTP
    const res2 = await transcribeAndPersistAudioMessage({
        supabase: createMsgSupabaseMock(),
        tenantId: 'tenant-1',
        instanceId: 'inst-1',
        conversationId: 'conv-1',
        messageId: dbState.id,
        mediaUrl: dbState.media_url,
        fetchFn: deadFetchFn,
        resolveKeyFn: async () => 'fake-key',
        logger
    });
    assert.equal(fetchCalls, 1, 'Segunda tentativa nao deve refazer download de URL marcada como indisponivel');
    assert.equal(res2.skippedUnavailable, true);

    // Simula tambem imagem com HTTP 404 permanente
    let imgFetchCalls = 0;
    const imgDb = {
        id: 'msg-dead-img-404',
        media_url: 'https://cdn.example.com/chat_media/missing_404.jpg',
        media_metadata: { mime_type: 'image/jpeg' }
    };
    const imgSb = {
        from() {
            const chain = {
                select() { return chain; },
                eq() { return chain; },
                async maybeSingle() {
                    return { data: { ...imgDb, media_metadata: { ...imgDb.media_metadata } }, error: null };
                },
                update(patch) {
                    if (patch?.media_metadata) imgDb.media_metadata = { ...patch.media_metadata };
                    return chain;
                }
            };
            return chain;
        }
    };
    const imgWarns = [];
    const imgRes1 = await analyzeAndPersistImageMessage({
        supabase: imgSb,
        tenantId: 'tenant-1',
        instanceId: 'inst-1',
        conversationId: 'conv-1',
        messageId: imgDb.id,
        mediaUrl: imgDb.media_url,
        manualOverride: true,
        fetchFn: async () => {
            imgFetchCalls++;
            return new Response('Not Found', { status: 404 });
        },
        resolveKeyFn: async () => 'fake-key',
        logger: { warn: (...a) => imgWarns.push(a.join(' ')), info: () => {} }
    });
    assert.equal(imgFetchCalls, 1);
    assert.equal(imgRes1.skippedUnavailable, true);
    assert.equal(imgWarns.length, 0);
    assert.equal(imgDb.media_metadata.image_unavailable_url, imgDb.media_url);
});

test('transcribeAudioWithGemini faz fallback automatico para flash-lite em 503/timeout, aborta signal HTTP, aplica cooldown de modelo degradado e deduplica chamadas concorrentes', async () => {
    const audioMod = await import('../src/automation-worker/audio-transcriber.js');
    assert.equal(typeof audioMod.resetAudioTranscriberModelState, 'function');
    audioMod.resetAudioTranscriberModelState();

    const fakeBuffer = Buffer.from('ogg-voice-payload');
    const attemptedModels = [];
    const abortedModels = [];

    // Simula:
    // - gemini-3.8-flash -> 404 Not Found (endpoint v1beta legado)
    // - gemini-3.5-flash-lite -> 404 Not Found
    // - gemini-2.5-flash -> pendura além do timeout (deve receber signal.aborted = true!)
    // - gemini-2.5-flash-lite -> 503 Service Unavailable na 1a tentativa e sucesso no fallback/próximo modelo
    // - gemini-2.0-flash -> responde imediatamente com a transcrição limpa
    const fakeGenAiFactory = () => ({
        getGenerativeModel({ model }) {
            return {
                async generateContent(_contents, requestOptions = {}) {
                    attemptedModels.push(model);
                    if (model === 'gemini-3.8-flash' || model === 'gemini-3.5-flash-lite') {
                        throw new Error(`[404 Not Found] models/${model} is not found for API version v1beta`);
                    }
                    if (model === 'gemini-2.5-flash') {
                        return await new Promise((_resolve, reject) => {
                            if (requestOptions?.signal) {
                                requestOptions.signal.addEventListener('abort', () => {
                                    abortedModels.push(model);
                                    const abortErr = new Error('The operation was aborted');
                                    abortErr.name = 'AbortError';
                                    reject(abortErr);
                                }, { once: true });
                            }
                        });
                    }
                    if (model === 'gemini-2.5-flash-lite') {
                        throw new Error('[503 Service Unavailable] This model is currently experiencing high demand.');
                    }
                    return {
                        response: {
                            text: () => 'Quero pedir dois combos duplos para entrega.'
                        }
                    };
                }
            };
        }
    });

    const text1 = await transcribeAudioWithGemini({
        geminiKey: 'AIzaFakeKeyForFallbackTest1234567890',
        audioBuffer: fakeBuffer,
        mimeType: 'audio/ogg',
        timeoutMs: 60,
        retryDelayMs: 5,
        genAiFactory: fakeGenAiFactory
    });

    assert.equal(text1, 'Quero pedir dois combos duplos para entrega.');
    assert.ok(abortedModels.includes('gemini-2.5-flash'), 'Timeout deve abortar explicitamente o AbortSignal do generateContent');

    // Na chamada imediatamente seguinte, modelos 404 (cooldown longo) devem ser pulados direto,
    // e o modelo saudável (gemini-2.0-flash) deve ser priorizado ANTES dos modelos em cooldown de 503/timeout!
    attemptedModels.length = 0;
    const text2 = await transcribeAudioWithGemini({
        geminiKey: 'AIzaFakeKeyForFallbackTest1234567890',
        audioBuffer: fakeBuffer,
        mimeType: 'audio/ogg',
        timeoutMs: 60,
        retryDelayMs: 5,
        genAiFactory: fakeGenAiFactory
    });

    assert.equal(text2, 'Quero pedir dois combos duplos para entrega.');
    assert.equal(attemptedModels[0], 'gemini-2.0-flash', 'Modelo saudavel deve ser priorizado imediatamente enquanto os outros estao em cooldown de 404/503/timeout');
    assert.ok(!attemptedModels.includes('gemini-3.8-flash'), 'Modelo com 404 recente nao deve desperdiçar round-trip HTTP');

    // Testa deduplicação in-flight para o mesmo messageId em transcribeAndPersistAudioMessage
    let underlyingCalls = 0;
    const slowGenerateFn = async () => {
        underlyingCalls++;
        await new Promise(r => setTimeout(r, 50));
        return 'Áudio deduplicado com sucesso';
    };

    const [dupA, dupB, dupC] = await Promise.all([
        transcribeAndPersistAudioMessage({
            tenantId: 'tenant-dedup',
            messageId: 'msg-same-audio-99',
            mediaUrl: 'https://cdn.example.com/same-99.ogg',
            audioBuffer: fakeBuffer,
            mimeType: 'audio/ogg',
            generateContentFn: slowGenerateFn
        }),
        transcribeAndPersistAudioMessage({
            tenantId: 'tenant-dedup',
            messageId: 'msg-same-audio-99',
            mediaUrl: 'https://cdn.example.com/same-99.ogg',
            audioBuffer: fakeBuffer,
            mimeType: 'audio/ogg',
            generateContentFn: slowGenerateFn
        }),
        transcribeAndPersistAudioMessage({
            tenantId: 'tenant-dedup',
            messageId: 'msg-same-audio-99',
            mediaUrl: 'https://cdn.example.com/same-99.ogg',
            audioBuffer: fakeBuffer,
            mimeType: 'audio/ogg',
            generateContentFn: slowGenerateFn
        })
    ]);

    assert.equal(underlyingCalls, 1, 'Chamadas concorrentes para a mesma mensagem de áudio devem compartilhar uma única requisição Gemini');
    assert.equal(dupA.transcription, 'Áudio deduplicado com sucesso');
    assert.equal(dupB.transcription, 'Áudio deduplicado com sucesso');
    assert.equal(dupC.transcription, 'Áudio deduplicado com sucesso');

    audioMod.resetAudioTranscriberModelState();
});
