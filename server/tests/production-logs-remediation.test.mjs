import test from 'node:test';
import assert from 'node:assert/strict';
import {
    analyzeDocumentWithGemini,
    normalizeGeminiGenerateContentRequest,
    resetDocumentAnalyzerModelState
} from '../src/automation-worker/document-analyzer.js';
import {
    buildCompactHybridFtsQuery
} from '../src/api-gateway/knowledge-curator.js';
import {
    buildInboxKnowledgeMigrationSql
} from '../src/db/inboxKnowledgeMigrationsSql.js';
import {
    computePollingFaultCooldownMs
} from '../src/api-gateway/external-api-audit.js';
import {
    formatBaileysPinoLogPayload
} from '../src/session-manager/index.js';

test('DocumentAnalyzer: envia payload compatível com SDK oficial @google/generative-ai ({ contents }) sem erro HTTP 400 Unknown name role/parts at contents[0].parts[0] e faz cache de 404', async () => {
    resetDocumentAnalyzerModelState();

    // Valida normalizador direto
    const sampleContents = [{ role: 'user', parts: [{ text: 'Analise o PDF' }] }];
    const normalized = normalizeGeminiGenerateContentRequest(sampleContents);
    assert.ok(!Array.isArray(normalized), 'Não pode passar Content[] cru como Array para model.generateContent()');
    assert.deepEqual(normalized, { contents: sampleContents });

    // Cria um PDF mínimo em memória (ou usa texto simples para testar o fluxo real do SDK GoogleGenerativeAI)
    const txtBuffer = Buffer.from('Comprovante PIX Banco C6 S.A. - Valor: R$ 184,90 - CNPJ: 50.304.377/0001-02', 'utf-8');

    const sdkRequests = [];
    const mockGenAiFactory = () => ({
        getGenerativeModel({ model }) {
            return {
                async generateContent(requestPayload) {
                    sdkRequests.push({ model, requestPayload });
                    // Reproduz exatamente a validação do SDK @google/generative-ai + endpoint Google v1beta:
                    // Se requestPayload for um Array cujos itens contêm { role, parts }, a API falha com 400 Bad Request!
                    if (Array.isArray(requestPayload) && requestPayload.some((item) => item && ('role' in item || 'parts' in item))) {
                        throw new Error(
                            '[GoogleGenerativeAI Error]: [400 Bad Request] Invalid JSON payload received. Unknown name "role" at \'contents[0].parts[0]\': Cannot find field.'
                        );
                    }
                    if (model === 'gemini-3.8-flash' || model === 'gemini-3.5-flash-lite') {
                        throw new Error(`[404 Not Found] models/${model} is not found for API version v1beta`);
                    }
                    return {
                        response: {
                            text: () => '1. TIPO DE DOCUMENTO: Comprovante PIX\n2. VALOR: R$ 184,90'
                        }
                    };
                }
            };
        }
    });

    const firstRes = await analyzeDocumentWithGemini({
        geminiKey: 'test-key',
        documentBuffer: txtBuffer,
        mimeType: 'text/plain',
        fileName: 'Comprovante-f5ce1880.txt',
        genAiFactory: mockGenAiFactory
    });

    assert.ok(firstRes);
    assert.equal(firstRes.modelUsed, 'gemini-2.5-flash');
    assert.ok(firstRes.analysis.includes('R$ 184,90'));
    for (const call of sdkRequests) {
        assert.ok(
            call.requestPayload && !Array.isArray(call.requestPayload) && Array.isArray(call.requestPayload.contents),
            'Toda chamada ao SDK deve enviar objeto { contents: [...] }'
        );
    }

    // Segunda chamada: gemini-3.8-flash está em cooldown de 404 e NÃO deve ser chamado novamente
    sdkRequests.length = 0;
    const secondRes = await analyzeDocumentWithGemini({
        geminiKey: 'test-key',
        documentBuffer: txtBuffer,
        mimeType: 'text/plain',
        fileName: 'E-Ticket_f9ae3f40.txt',
        genAiFactory: mockGenAiFactory
    });
    assert.ok(secondRes);
    assert.equal(secondRes.modelUsed, 'gemini-2.5-flash');
    assert.deepEqual(sdkRequests.map((r) => r.model), ['gemini-2.5-flash']);
});

test('HybridRAG: limita max_scan_tuples no HNSW, separa filtro vector_threshold do scan top-K e compacta query FTS para eliminar statement timeout em 111k+ chunks', () => {
    const sql = buildInboxKnowledgeMigrationSql();
    assert.match(sql, /hnsw\.max_scan_tuples/i, 'Deve limitar max_scan_tuples no HNSW para evitar full-graph walk em 111k+ chunks');
    assert.match(sql, /WHERE\s+v_raw\.v_sim\s*>\s*vector_threshold/i, 'Filtro vector_threshold deve ficar fora da subquery ORDER BY <=> LIMIT');

    const hugeMessage = Array.from({ length: 80 }, (_, idx) => `palavra Relevante${idx} pedido entrega cardapio totem`).join(' ');
    const compactFts = buildCompactHybridFtsQuery(hugeMessage);
    assert.ok(compactFts.length <= 200, 'Query FTS deve ser limitada a <= 200 caracteres');
    assert.ok(compactFts.split(/\s+/).length <= 12, 'Query FTS deve conter no máximo 12 termos relevantes');
});

test('ExternalApiAudit: aplica backoff progressivo (1x -> 4x -> 12x) para falhas repetitivas de polling externo (INVALID_APIKEY / INSTANCE_DISCONNECTED)', () => {
    const baseMs = 60 * 60 * 1000; // 1h
    assert.equal(computePollingFaultCooldownMs(baseMs, 1), 1 * baseMs);
    assert.equal(computePollingFaultCooldownMs(baseMs, 2), 4 * baseMs);
    assert.equal(computePollingFaultCooldownMs(baseMs, 3), 12 * baseMs);
    assert.equal(computePollingFaultCooldownMs(baseMs, 10), 24 * baseMs);
});

test('SessionManager Pino Formatter: serializa instâncias Error não-enumeráveis e rebaixa misses transitórios de chave Signal (skmsg / No session found) para warn', () => {
    const signalErr = new Error('No session found to decrypt message');
    const formattedDecryptMiss = formatBaileysPinoLogPayload({
        level: 50,
        msg: 'failed to decrypt message',
        instanceId: '759a9c56-6a8a-4d12-ac32-91ec569bd76c',
        messageType: 'skmsg',
        err: { type: 'Error', message: signalErr.message }
    });
    assert.equal(formattedDecryptMiss.level, 'warn', 'Miss transitório de SenderKey (skmsg) não deve gerar falso [ERROR]');

    const realTxError = new Error('TX_MUTEX_TIMEOUT:759a9c56');
    const formattedTxFail = formatBaileysPinoLogPayload({
        level: 50,
        msg: 'transaction failed, rolling back',
        instanceId: '759a9c56-6a8a-4d12-ac32-91ec569bd76c',
        error: realTxError
    });
    assert.equal(formattedTxFail.level, 'error');
    assert.ok(
        formattedTxFail.serializedContext.includes('TX_MUTEX_TIMEOUT:759a9c56'),
        'Nunca deve serializar Error como "error":{} vazio'
    );
});
