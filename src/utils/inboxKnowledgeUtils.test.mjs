import test from 'node:test';
import assert from 'node:assert/strict';
import {
    INBOX_ANALYSIS_STAGES,
    formatInboxCheckpointSummary,
    formatWeeklyScheduleSummary,
    normalizeRunStats,
    isActiveRunStatus,
    computeLiveRunTelemetry,
    formatElapsedSeconds
} from './inboxKnowledgeUtils.mjs';

test('INBOX_ANALYSIS_STAGES covers all 10 numbered pipeline layers', () => {
    assert.equal(INBOX_ANALYSIS_STAGES.length, 10);
    assert.equal(INBOX_ANALYSIS_STAGES[0].stage, 1);
    assert.equal(INBOX_ANALYSIS_STAGES[9].stage, 10);
});

test('formatInboxCheckpointSummary formats first-time run vs subsequent incremental watermark in pt-BR', () => {
    const first = formatInboxCheckpointSummary({
        lastKnowledgeAnalyzedAt: null,
        pendingEligibleCount: 1420
    });
    assert.equal(first.hasPreviousRun, false);
    assert.match(first.headline, /Primeira análise da caixa/i);
    assert.match(first.detail, /1\.420/);
    assert.equal(first.primaryButtonLabel, 'Iniciar 1ª Análise Profunda');

    const inc = formatInboxCheckpointSummary({
        lastKnowledgeAnalyzedAt: '2026-11-19T18:30:00.000Z',
        pendingEligibleCount: 37,
        timeZone: 'America/Sao_Paulo'
    });
    assert.equal(inc.hasPreviousRun, true);
    assert.match(inc.headline, /19\/11\/2026.*15:30/);
    assert.match(inc.detail, /37 novas mensagens/i);
    assert.equal(inc.primaryButtonLabel, 'Analisar Dados Novos e Implantar na Base');
});

test('normalizeRunStats fills safe zero defaults and tracks discarded noise', () => {
    const empty = normalizeRunStats(null);
    assert.equal(empty.rawMessagesRead, 0);
    assert.equal(empty.finalChunksCount, 0);

    const filled = normalizeRunStats({
        rawMessagesRead: 1200,
        keptAuthoredMessages: 300,
        droppedProtocolNoise: 45,
        droppedLowEntropyTurns: 180,
        maskedPiiCount: 19,
        mapBatchesTotal: 3,
        mapBatchesCompleted: 3,
        postLlmRejectedItems: 4,
        finalChunksCount: 14
    });
    assert.equal(filled.totalNoiseBlocked, 45 + 180 + 4);
    assert.equal(isActiveRunStatus('synthesizing'), true);
    assert.equal(isActiveRunStatus('scanning'), true);
    assert.equal(isActiveRunStatus('completed'), false);
    assert.equal(isActiveRunStatus('no_new_data'), false);
});

test('computeLiveRunTelemetry interpolates 84% stage progression and exposes sub-steps & stall detector', () => {
    assert.equal(formatElapsedSeconds(45), '45s');
    assert.equal(formatElapsedSeconds(125), '02m 05s');

    const t1 = computeLiveRunTelemetry({
        rawPct: 84,
        currentStage: 8,
        status: 'synthesizing',
        stepLabel: 'Camadas 8–9...',
        stageElapsedSec: 12,
        totalElapsedSec: 40,
        lastUpdatedAgoSec: 12
    });
    assert.equal(t1.displayPct, 88);
    assert.equal(t1.displayStage, 9);
    assert.equal(t1.subSteps.length, 3);
    assert.equal(t1.subSteps[0].state, 'done');
    assert.equal(t1.subSteps[1].state, 'active');
    assert.equal(t1.isStalledWarning, false);

    const t2 = computeLiveRunTelemetry({
        rawPct: 84,
        currentStage: 8,
        status: 'synthesizing',
        stepLabel: 'Camadas 8–9...',
        stageElapsedSec: 36,
        totalElapsedSec: 90,
        lastUpdatedAgoSec: 36
    });
    assert.equal(t2.displayPct, 96);
    assert.equal(t2.displayStage, 10);
    assert.equal(t2.isStalledWarning, true);

    const rag3Stats = normalizeRunStats({
        humanOverrideConversations: 4,
        multiAgentConsensusClusters: 6,
        supersededChunksRemoved: 3,
        duplicateChunksRemoved: 5,
        legacyDocsPurged: 2
    });
    assert.equal(rag3Stats.multiAgentConsensusClusters, 6);
    assert.equal(rag3Stats.totalAutoHealedAndDeduplicated, 10);

    const sched = formatWeeklyScheduleSummary({
        enabled: true,
        scope: 'inbox',
        intervalDays: 7,
        nextAutoSyncAt: '2099-12-24T15:00:00.000Z'
    });
    assert.equal(sched.enabled, true);
    assert.match(sched.statusText, /7 dias/i);
});
