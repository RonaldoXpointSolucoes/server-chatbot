export const INBOX_ANALYSIS_STAGES = [
    { stage: 1, title: 'Recorte de Autoria & Canal', desc: 'Filtra somente mensagens cliente/atendente humano (ignora bot e sistema)' },
    { stage: 2, title: 'Higiene de Protocolo', desc: 'Remove assinaturas *Nome:*, reações e mídias sem conteúdo' },
    { stage: 3, title: 'Entropia & Micro-Conversas', desc: 'Descarta cumprimentos fáticos e conversas vazias' },
    { stage: 4, title: 'Deduplicação & Recorrência', desc: 'Ranqueia padrões frequentes e recentes (até 10 lotes)' },
    { stage: 5, title: 'Escudo LGPD Corporativo', desc: 'Mascara CPFs/endereços de clientes preservando dados oficiais da loja' },
    { stage: 6, title: 'Extração Semântica Map', desc: 'Gemini 2.5 Flash destila tom de voz, regras, FAQs e vendas' },
    { stage: 7, title: 'Reescrita & Síntese Reduce', desc: 'Consolida contradições e reescreve em Markdown estratégico' },
    { stage: 8, title: 'Anti-Conflito ERP & RAG', desc: 'Protege cardápio ERP e evita duplicidade com documentos existentes' },
    { stage: 9, title: 'Auditoria Pós-LLM', desc: 'Segunda barreira determinística contra lixo residual e PII' },
    { stage: 10, title: 'Merge & Vetorização 384-d', desc: 'Grava na base isolada da caixa e avança checkpoint temporal' }
];

const ACTIVE_STATUS_SET = new Set(['queued', 'collecting', 'scanning', 'filtering', 'synthesizing', 'vectorizing']);

export function isActiveRunStatus(status) {
    return typeof status === 'string' && ACTIVE_STATUS_SET.has(status);
}

export function formatElapsedSeconds(totalSec = 0) {
    const safe = Math.max(0, Math.floor(Number(totalSec) || 0));
    const mins = Math.floor(safe / 60);
    const secs = safe % 60;
    if (mins === 0) return `${secs}s`;
    return `${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
}

/**
 * Calcula telemetria visual contínua (micro-progresso interpolado, estágio visual ativo,
 * checklist de sub-etapas das Camadas 8–10 e detector de lentidão/travamento).
 */
export function computeLiveRunTelemetry({
    rawPct = 0,
    currentStage = 1,
    status = 'queued',
    stepLabel = '',
    stageElapsedSec = 0,
    totalElapsedSec = 0,
    lastUpdatedAgoSec = 0
} = {}) {
    const basePct = Math.max(0, Math.min(100, Number(rawPct || 0)));
    const baseStage = Math.max(1, Math.min(10, Number(currentStage || 1)));
    const isRunning = isActiveRunStatus(status);

    if (!isRunning) {
        return {
            displayPct: status === 'completed' || status === 'no_new_data' ? 100 : basePct,
            displayStage: status === 'completed' || status === 'no_new_data' ? 10 : baseStage,
            displayStepLabel: stepLabel,
            subSteps: [],
            isStalledWarning: false,
            isHardStalled: false,
            activityPulseText: status === 'completed' ? 'Concluído' : 'Inativo'
        };
    }

    let displayPct = basePct;
    let displayStage = baseStage;
    let displayStepLabel = stepLabel || 'Processando pipeline RAG...';
    let subSteps = [];

    // Faixa crítica de 75% a 99% (Camadas 7, 8, 9 e 10: Síntese Reduce, Auditoria Anti-Conflito e Vetorização 384-d)
    if (basePct >= 84 && basePct < 99) {
        // Interpola suavemente de 84% até 97% conforme o tempo corre no estágio, avançando visualmente pelas camadas 8 -> 9 -> 10
        const extraPct = Math.min(13, Math.floor(stageElapsedSec / 3));
        displayPct = Math.max(basePct, Math.min(97, basePct + extraPct));

        if (displayPct >= 91) {
            displayStage = 10;
            if (basePct === 84) {
                displayStepLabel = 'Camada 10: Fatiando Playbook em blocos atômicos, gerando vetores semânticos (384-d) e gravando no Supabase...';
            }
        } else if (displayPct >= 87) {
            displayStage = Math.max(baseStage, 9);
            if (basePct === 84) {
                displayStepLabel = 'Camada 9: Auditando regras extraídas contra conflitos de cardápio ERP e blindagem LGPD pós-LLM...';
            }
        } else {
            displayStage = Math.max(baseStage, 8);
        }

        subSteps = [
            {
                id: 'stage8',
                label: 'Camada 8: Cruzamento de hashes e proteção anti-duplicidade com a base existente',
                state: displayPct >= 87 ? 'done' : 'active'
            },
            {
                id: 'stage9',
                label: 'Camada 9: Auditoria determinística pós-LLM e proteção de cardápio ERP',
                state: displayPct >= 91 ? 'done' : displayPct >= 87 ? 'active' : 'pending'
            },
            {
                id: 'stage10',
                label: 'Camada 10: Geração de embeddings vetoriais (384-d) e persistência dos chunks no Supabase',
                state: displayPct >= 98 ? 'done' : displayPct >= 91 ? 'active' : 'pending'
            }
        ];
    } else if (basePct >= 75 && basePct < 84) {
        const extraPct = Math.min(8, Math.floor(stageElapsedSec / 4));
        displayPct = Math.max(basePct, Math.min(83, basePct + extraPct));
    } else if (basePct >= 45 && basePct < 75) {
        const extraPct = Math.min(6, Math.floor(stageElapsedSec / 5));
        displayPct = Math.max(basePct, Math.min(74, basePct + extraPct));
    }

    const isStalledWarning = stageElapsedSec >= 35 || lastUpdatedAgoSec >= 45;
    const isHardStalled = lastUpdatedAgoSec >= 150 || stageElapsedSec >= 150;

    let activityPulseText = `Motor ativo • ${formatElapsedSeconds(totalElapsedSec)} decorridos`;
    if (basePct >= 84 && basePct < 99) {
        activityPulseText = `Indexando vetores 384-d • ${formatElapsedSeconds(totalElapsedSec)} decorridos`;
    }

    return {
        displayPct,
        displayStage,
        displayStepLabel,
        subSteps,
        isStalledWarning,
        isHardStalled,
        activityPulseText
    };
}

export function formatInboxCheckpointSummary({
    lastKnowledgeAnalyzedAt = null,
    pendingEligibleCount = 0,
    timeZone = 'America/Sao_Paulo'
} = {}) {
    const safePending = Math.max(0, Number(pendingEligibleCount || 0));
    const formattedPending = safePending.toLocaleString('pt-BR');

    if (!lastKnowledgeAnalyzedAt) {
        return {
            hasPreviousRun: false,
            headline: 'Primeira análise da caixa',
            detail: `Irá minerar todo o histórico humano/cliente disponível (${formattedPending} mensagens elegíveis no banco).`,
            primaryButtonLabel: 'Iniciar 1ª Análise Profunda'
        };
    }

    const dt = new Date(lastKnowledgeAnalyzedAt);
    const validDate = !Number.isNaN(dt.getTime());
    const formattedDate = validDate
        ? new Intl.DateTimeFormat('pt-BR', {
            timeZone,
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        }).format(dt).replace(', ', ' às ')
        : String(lastKnowledgeAnalyzedAt);

    return {
        hasPreviousRun: true,
        headline: `Última análise concluída em ${formattedDate}`,
        detail: safePending > 0
            ? `Próximas análises processarão apenas as ${formattedPending} novas mensagens cliente/atendente posteriores a essa data.`
            : 'Nenhuma mensagem nova cliente/atendente pendente desde a última execução.',
        primaryButtonLabel: 'Analisar Dados Novos e Implantar na Base'
    };
}

export function normalizeRunStats(raw = null) {
    const s = raw && typeof raw === 'object' ? raw : {};
    const droppedProtocolNoise = Number(s.droppedProtocolNoise || 0);
    const droppedLowEntropyTurns = Number(s.droppedLowEntropyTurns || 0);
    const postLlmRejectedItems = Number(s.postLlmRejectedItems || 0);

    return {
        rawMessagesRead: Number(s.rawMessagesRead || 0),
        keptAuthoredMessages: Number(s.keptAuthoredMessages || 0),
        droppedProtocolNoise,
        totalConversations: Number(s.totalConversations || 0),
        keptSubstantiveConversations: Number(s.keptSubstantiveConversations || 0),
        droppedLowEntropyTurns,
        droppedEmptyConversations: Number(s.droppedEmptyConversations || 0),
        deduplicatedPatternsCount: Number(s.deduplicatedPatternsCount || 0),
        selectedConversationsForLlm: Number(s.selectedConversationsForLlm || 0),
        maskedPiiCount: Number(s.maskedPiiCount || 0),
        mapBatchesTotal: Number(s.mapBatchesTotal || 0),
        mapBatchesCompleted: Number(s.mapBatchesCompleted || 0),
        mapExtractedFactsCount: Number(s.mapExtractedFactsCount || 0),
        deduplicatedAgainstExistingRag: Number(s.deduplicatedAgainstExistingRag || 0),
        postLlmRejectedItems,
        finalChunksCount: Number(s.finalChunksCount || 0),
        skippedDuplicateChunks: Number(s.skippedDuplicateChunks || 0),
        totalNoiseBlocked: droppedProtocolNoise + droppedLowEntropyTurns + postLlmRejectedItems
    };
}
