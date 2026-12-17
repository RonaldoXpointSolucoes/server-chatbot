import test from 'node:test';
import assert from 'node:assert/strict';
import * as analyzer from '../src/api-gateway/inbox-knowledge-analyzer.js';
import * as curator from '../src/api-gateway/knowledge-curator.js';
import { sanitizeTotemRagChunksForPrompt } from '../src/automation-worker/totem-price-firewall.js';
import {
    isInstanceDueForWeeklyRagSync,
    computeNextWeeklyRagSyncIso,
    WeeklyInboxRagScheduler
} from '../src/automation-worker/weekly-rag-sync-scheduler.js';

const TENANT_ID = '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21';
const INBOX_COMERCIAL = 'f695a096-cb11-48aa-b603-27f0d41ae97d';
const INBOX_FINANCEIRO = '99999999-9999-4999-8999-999999999999';

test('RAG 3.0 Layer 1-4: prioritizes human authority, absorbs PDF document_analysis, includes subordinate AI context, and clusters multi-agent answers', () => {
    // 1. PDF document_analysis + operator signature extraction
    const pdfMsg = analyzer.isEligibleAuthoredMessage({
        sender_type: 'client',
        message_type: 'document',
        text_content: '8japcf_fichamonitor.pdf',
        media_metadata: {
            document_analysis: 'Monitor Touch 21.5 polegadas VESA 100x100mm bivolt'
        }
    });
    assert.equal(pdfMsg.eligible, true);
    assert.match(pdfMsg.text, /Monitor Touch 21\.5/i);
    assert.equal(pdfMsg.authority, 'client');

    // 2. Human vs subordinate AI context when includeAiContext=true
    const humanTurn = analyzer.isEligibleAuthoredMessage(
        {
            sender_type: 'human',
            message_type: 'text',
            text_content: '*Daniela:*\n\nPara usar apps da Play Store recomendamos Android; para sistemas ERP de PDV pesados como DataDivas recomendamos Windows.'
        },
        { includeAiContext: true }
    );
    assert.equal(humanTurn.eligible, true);
    assert.equal(humanTurn.authority, 'human_sovereign');
    assert.equal(humanTurn.operatorName, 'Daniela');

    const botTurnDefault = analyzer.isEligibleAuthoredMessage(
        {
            sender_type: 'bot',
            message_type: 'text',
            text_content: 'Nosso totem aceita tanto Windows quanto Android dependendo do seu sistema.'
        },
        { includeAiContext: false }
    );
    assert.equal(botTurnDefault.eligible, false, 'Default mode keeps strict backward compatibility');

    const botTurnWithCtx = analyzer.isEligibleAuthoredMessage(
        {
            sender_type: 'bot',
            message_type: 'text',
            text_content: 'Nosso totem aceita apenas Windows 10 Pro em todas as versões.'
        },
        { includeAiContext: true }
    );
    assert.equal(botTurnWithCtx.eligible, true);
    assert.equal(botTurnWithCtx.authority, 'ai_subordinate');

    // 3. Human override bonus + Multi-agent question clustering
    const grouped = analyzer.groupAndFilterConversations([
        // Conv 1: AI answered imperfectly, Human (Daniela) intervened and corrected!
        {
            conversation_id: 'conv-override',
            role: 'Cliente',
            authority: 'client',
            text: 'Qual impressora térmica serve nesse gabinete do totem?',
            timestamp: '2026-12-10T10:00:00.000Z'
        },
        {
            conversation_id: 'conv-override',
            role: 'Agente IA (Contexto Subordinado)',
            authority: 'ai_subordinate',
            text: 'Qualquer impressora térmica do mercado serve perfeitamente no totem.',
            timestamp: '2026-12-10T10:00:05.000Z'
        },
        {
            conversation_id: 'conv-override',
            role: 'Atendente Humano',
            authority: 'human_sovereign',
            operatorName: 'Daniela',
            text: 'Corrigindo: os modelos homologados padrão são Epson TM-T20X e TecToy Q4. A Bematech MP-4200 HS não cabe no recorte padrão.',
            timestamp: '2026-12-10T10:02:00.000Z'
        },
        // Conv 2: Another human agent (Ronaldo) answers the SAME printer compatibility question with extra context (custom CNC cut)
        {
            conversation_id: 'conv-ronaldo',
            role: 'Cliente',
            authority: 'client',
            text: 'Qual impressora térmica cabe e serve no gabinete do totem?',
            timestamp: '2026-12-12T14:00:00.000Z'
        },
        {
            conversation_id: 'conv-ronaldo',
            role: 'Atendente Humano',
            authority: 'human_sovereign',
            operatorName: 'Ronaldo',
            text: 'De fábrica o corte CNC já vai pronto para Epson TM-T20X, TecToy Q4 e Elgin i9. Se você tiver outra impressora quadrada compacta, fazemos o ajuste CNC sob medida enviando as dimensões antes da usinagem.',
            timestamp: '2026-12-12T14:03:00.000Z'
        }
    ]);

    assert.equal(grouped.conversations.length, 2);
    const overrideConv = grouped.conversations.find((c) => c.conversationId === 'conv-override');
    assert.equal(overrideConv.hasHumanOverride, true);

    const clusters = analyzer.buildMultiAgentQuestionClusters(grouped.conversations);
    assert.ok(clusters.length >= 1, 'Should cluster same question answered by multiple human agents');
    assert.equal(clusters[0].answers.length, 2);
});

test('RAG 3.0 Self-Healing Reconciler: supersedes contradicted/redundant auto-rag-trainer chunks and purges legacy processed bloat without touching other inboxes', async () => {
    const docs = [
        {
            id: 'doc-playbook',
            tenant_id: TENANT_ID,
            instance_id: INBOX_COMERCIAL,
            name: 'Playbook & Conhecimento — Caixa Comercial X-Point',
            status: 'ready',
            metadata: { source: 'inbox_deep_analyzer', chunks_total: 2 }
        },
        {
            id: 'doc-auto-comercial',
            tenant_id: TENANT_ID,
            instance_id: INBOX_COMERCIAL,
            name: 'Auto-Aprendizado Dinâmico (Conversas)',
            status: 'ready',
            metadata: { source: 'auto-rag-trainer', chunks_total: 2 }
        },
        {
            id: 'doc-legacy-processed',
            tenant_id: TENANT_ID,
            instance_id: null,
            name: 'Auto-Aprendizado Dinâmico (Conversas)',
            status: 'processed',
            metadata: { source: 'auto-rag-trainer', chunks_total: 0 }
        },
        {
            id: 'doc-fin',
            tenant_id: TENANT_ID,
            instance_id: INBOX_FINANCEIRO,
            name: 'Auto-Aprendizado Dinâmico (Conversas)',
            status: 'ready',
            metadata: { source: 'auto-rag-trainer', chunks_total: 1 }
        }
    ];

    const vecPrinter = [0.9, 0.1, 0, ...new Array(381).fill(0)];
    const vecDistinct = [0, 0.95, 0.05, ...new Array(381).fill(0)];

    let chunks = [
        {
            id: 'chk-pb-1',
            document_id: 'doc-playbook',
            tenant_id: TENANT_ID,
            instance_id: INBOX_COMERCIAL,
            content: '[Playbook] As impressoras homologadas no corte CNC padrão são Epson TM-T20X, TecToy Q4 e Elgin i9; Bematech MP-4200 HS não é compatível.',
            embedding: vecPrinter,
            metadata: { source: 'inbox_deep_analyzer' }
        },
        {
            id: 'chk-auto-outdated',
            document_id: 'doc-auto-comercial',
            tenant_id: TENANT_ID,
            instance_id: INBOX_COMERCIAL,
            content: '[Auto] Qualquer impressora Bematech MP-4200 HS cabe normalmente no gabinete padrão sem ajustes.',
            embedding: vecPrinter, // High vector similarity on same topic + contradicted!
            metadata: { source: 'auto-rag-trainer' }
        },
        {
            id: 'chk-auto-valid',
            document_id: 'doc-auto-comercial',
            tenant_id: TENANT_ID,
            instance_id: INBOX_COMERCIAL,
            content: '[Auto] Oferecemos suporte remoto via AnyDesk para calibração inicial do touch screen após a entrega.',
            embedding: vecDistinct,
            metadata: { source: 'auto-rag-trainer' }
        },
        {
            id: 'chk-fin-untouched',
            document_id: 'doc-fin',
            tenant_id: TENANT_ID,
            instance_id: INBOX_FINANCEIRO,
            content: '[Auto] Qualquer impressora Bematech MP-4200 HS cabe normalmente no gabinete padrão sem ajustes.',
            embedding: vecPrinter,
            metadata: { source: 'auto-rag-trainer' }
        }
    ];

    const deletedChunkIds = [];
    const deletedDocIds = [];

    const mockSupabase = {
        from(table) {
            const filters = [];
            let op = 'select';
            let payload = null;
            const matchRow = (r) =>
                filters.every(([k, col, val]) => {
                    if (k === 'eq') return r[col] === val;
                    if (k === 'in') return Array.isArray(val) && val.includes(r[col]);
                    if (k === 'is') return r[col] === val;
                    return true;
                });
            const builder = {
                select() { return builder; },
                delete() { op = 'delete'; return builder; },
                update(p) { op = 'update'; payload = p; return builder; },
                eq(c, v) { filters.push(['eq', c, v]); return builder; },
                in(c, v) { filters.push(['in', c, v]); return builder; },
                is(c, v) { filters.push(['is', c, v]); return builder; },
                or() { return builder; },
                order() { return builder; },
                limit() { return builder; },
                range(a, b) {
                    const src = table === 'knowledge_documents' ? docs : chunks;
                    return Promise.resolve({ data: src.filter(matchRow).slice(a, b + 1), error: null });
                },
                then(res, rej) {
                    const src = table === 'knowledge_documents' ? docs : chunks;
                    if (op === 'delete') {
                        const toRemove = src.filter(matchRow);
                        if (table === 'knowledge_chunks') {
                            deletedChunkIds.push(...toRemove.map((x) => x.id));
                            chunks = chunks.filter((x) => !toRemove.includes(x));
                        } else if (table === 'knowledge_documents') {
                            deletedDocIds.push(...toRemove.map((x) => x.id));
                        }
                        return Promise.resolve({ data: [], error: null }).then(res, rej);
                    }
                    if (op === 'update') {
                        for (const item of src.filter(matchRow)) Object.assign(item, payload);
                        return Promise.resolve({ data: [], error: null }).then(res, rej);
                    }
                    return Promise.resolve({ data: src.filter(matchRow), error: null }).then(res, rej);
                }
            };
            return builder;
        }
    };

    const summary = await curator.reconcileAndDeduplicateInboxRag({
        supabase: mockSupabase,
        tenantId: TENANT_ID,
        instanceId: INBOX_COMERCIAL,
        authoritativeDocId: 'doc-playbook',
        supersededFacts: [
            {
                wrong_or_outdated: 'Bematech MP-4200 HS cabe normalmente no gabinete padrão',
                corrected_truth: 'Bematech MP-4200 HS não é compatível com o gabinete padrão'
            }
        ]
    });

    assert.equal(deletedChunkIds.includes('chk-auto-outdated'), true, 'Outdated/contradicted auto-rag chunk in Comercial must be purged');
    assert.equal(deletedChunkIds.includes('chk-auto-valid'), false, 'Distinct valid auto-rag chunk must be kept');
    assert.equal(deletedChunkIds.includes('chk-fin-untouched'), false, 'Other inbox chunks must never be touched');
    assert.equal(deletedDocIds.includes('doc-legacy-processed'), true, 'Legacy status=processed zombie doc must be cleaned');
    assert.ok(summary.supersededChunksRemoved >= 1);
});

test('Commercial Totem RAG sanitizer preserves technical Playbook chunks while neutralizing static historical R$ prices and stage-1 check-price links', () => {
    const sanitized = sanitizeTotemRagChunksForPrompt([
        {
            id: 'pb-tech-1',
            content: 'Modelos de impressora compatíveis: TECTOY Q4 e EPSON TM-T20X. Para adaptação fora do padrão havia taxa antiga de R$ 150,00. Veja em https://totem.xpointsolucoes.com.br/monte-seu-totem?modelo=cabinet-wall&etapa=1&cor=color-white',
            metadata: { source: 'inbox_deep_analyzer' }
        },
        {
            id: 'cat-live-1',
            content: 'Gabinete Parede Branco TX oficial: R$ 1.190,00 no PIX.',
            metadata: { source: 'totem_pro_catalog_sync', canonical: true }
        }
    ]);

    assert.equal(sanitized.length, 2, 'Technical playbook chunk must NOT be dropped');
    assert.match(sanitized[0].content, /TECTOY Q4/i);
    assert.doesNotMatch(sanitized[0].content, /R\$\s*150,00/i, 'Historical static R$ in non-canonical chunk must be neutralized so PriceFirewall never trips');
    assert.doesNotMatch(sanitized[0].content, /etapa=1/i, 'Generic stage-1 configurator URL must be normalized');
    assert.match(sanitized[1].content, /R\$\s*1\.190,00/, 'Canonical live-synced catalog chunk keeps exact live price');
});

test('WeeklyInboxRagScheduler detects due 7-day inboxes, runs sequential sync, and schedules next_auto_rag_sync_at (+7 days)', async () => {
    const nowIso = '2026-12-17T15:00:00.000Z';
    const nowMs = Date.parse(nowIso);

    // Comercial X-Point last analyzed on 2026-11-29 (> 7 days ago) -> DUE!
    assert.equal(
        isInstanceDueForWeeklyRagSync(
            {
                id: INBOX_COMERCIAL,
                tenant_id: TENANT_ID,
                display_name: 'Comercial X-Point',
                status: 'connected',
                auto_rag_sync_enabled: true,
                last_knowledge_analyzed_at: '2026-11-29T23:59:45.491Z',
                next_auto_rag_sync_at: null
            },
            nowMs
        ),
        true
    );

    // Recently synced 2 days ago -> NOT DUE
    assert.equal(
        isInstanceDueForWeeklyRagSync(
            {
                id: INBOX_COMERCIAL,
                tenant_id: TENANT_ID,
                display_name: 'Comercial X-Point',
                status: 'connected',
                auto_rag_sync_enabled: true,
                last_knowledge_analyzed_at: '2026-12-15T15:00:00.000Z',
                next_auto_rag_sync_at: computeNextWeeklyRagSyncIso('2026-12-15T15:00:00.000Z', 7)
            },
            nowMs
        ),
        false
    );

    // Disabled inbox -> NOT DUE
    assert.equal(
        isInstanceDueForWeeklyRagSync(
            {
                id: INBOX_COMERCIAL,
                tenant_id: TENANT_ID,
                display_name: 'Comercial X-Point',
                status: 'connected',
                auto_rag_sync_enabled: false,
                last_knowledge_analyzed_at: '2026-11-01T00:00:00.000Z'
            },
            nowMs
        ),
        false
    );

    const triggered = [];
    const instanceUpdates = [];
    const mockDb = {
        from(table) {
            let op = 'select';
            let payload = null;
            const b = {
                select() { return b; },
                update(p) { op = 'update'; payload = p; return b; },
                eq() { return b; },
                in() { return b; },
                then(res, rej) {
                    if (table === 'whatsapp_instances' && op === 'select') {
                        return Promise.resolve({
                            data: [
                                {
                                    id: INBOX_COMERCIAL,
                                    tenant_id: TENANT_ID,
                                    display_name: 'Comercial X-Point',
                                    status: 'connected',
                                    auto_rag_sync_enabled: true,
                                    auto_rag_sync_scope: 'inbox',
                                    auto_rag_sync_interval_days: 7,
                                    last_knowledge_analyzed_at: '2026-11-29T23:59:45.491Z',
                                    last_knowledge_document_id: 'doc-playbook'
                                }
                            ],
                            error: null
                        }).then(res, rej);
                    }
                    if (table === 'whatsapp_instances' && op === 'update') {
                        instanceUpdates.push(payload);
                        return Promise.resolve({ data: [], error: null }).then(res, rej);
                    }
                    return Promise.resolve({ data: [], error: null }).then(res, rej);
                }
            };
            return b;
        }
    };

    const scheduler = new WeeklyInboxRagScheduler({
        supabase: mockDb,
        startInboxDeepAnalysis: async (args) => {
            triggered.push(args);
            return { ok: true, run: { id: 'run-weekly-1' }, completionPromise: Promise.resolve() };
        }
    });

    const cycleRes = await scheduler.runWeeklySyncCycle(nowIso);
    assert.equal(cycleRes.syncedCount, 1);
    assert.equal(triggered.length, 1);
    assert.equal(triggered[0].instanceId, INBOX_COMERCIAL);
    assert.equal(triggered[0].mode, 'incremental');
    assert.equal(triggered[0].targetScope, 'inbox');
    assert.equal(instanceUpdates.length, 1);
    assert.equal(instanceUpdates[0].next_auto_rag_sync_at, '2026-12-24T15:00:00.000Z');
});
