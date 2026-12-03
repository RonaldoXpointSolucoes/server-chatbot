import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createAnalyzeLogsHandler } from '../src/api-gateway/analyze-logs-handler.js';

async function listen(t, app) {
    const server = http.createServer(app);
    server.keepAliveTimeout = 1;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await new Promise((resolve) => setTimeout(resolve, 25));
    });
    return { baseUrl: `http://127.0.0.1:${server.address().port}` };
}

test('POST /v1/ai/analyze-logs resolve tenant_id sem ReferenceError e suporta fallback de chave global sem apiKey/promptParts ReferenceError', async (t) => {
    const resolvedTenants = [];
    const attempts = [];

    const handler = createAnalyzeLogsHandler({
        resolveKeyFn: async (_sb, tid, rawKey) => {
            resolvedTenants.push({ tid, rawKey });
            return 'AIzaFakeTenantKey12345678901234567890';
        },
        decryptKeyFn: () => 'AIzaFakeGlobalServerKey123456789012345',
        generatePlanFn: async ({ apiKey, promptParts }) => {
            attempts.push({ apiKey, promptPartsLen: promptParts.length });
            if (apiKey.includes('TenantKey')) {
                throw new Error('401 UNAUTHENTICATED: invalid tenant key');
            }
            return {
                title: '[Correção] Falha resolvida pelo fallback global',
                category: 'Backend / API',
                priority: 3,
                tags: ['BACKEND', 'DEVLOGGER'],
                summary: 'Plano gerado após recuperação com chave global sem ReferenceError.',
                suggested_stage_label: 'Em Análise',
                technical_plan: '### Diagnóstico\nResolvido.'
            };
        }
    });

    const app = express();
    app.use(express.json());
    app.post('/v1/ai/analyze-logs', handler);
    const { baseUrl } = await listen(t, app);

    const res = await fetch(`${baseUrl}/v1/ai/analyze-logs`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-tenant-id': '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21'
        },
        body: JSON.stringify({
            consoleLogs: [{ type: 'error', source: 'Console (Frontend)', message: 'Sample log' }],
            serverErrors: [{ type: 'error', source: 'Servidor Node.js', message: 'Sample server err' }]
        })
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.isHeuristicFallback, undefined, 'Fallback global key must succeed cleanly without dropping to heuristic due to ReferenceError');
    assert.equal(resolvedTenants[0].tid, '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21');
    assert.equal(attempts.length, 2);
    assert.equal(attempts[1].promptPartsLen, 1);
    assert.equal(data.plan.suggested_stage_label, 'Em Análise');
});

test('POST /v1/ai/analyze-logs aciona sintese heuristica limpa mesmo quando chave Gemini e invalida ou ausente', async (t) => {
    const handler = createAnalyzeLogsHandler({
        resolveKeyFn: async () => '',
        decryptKeyFn: () => ''
    });

    const app = express();
    app.use(express.json());
    app.post('/v1/ai/analyze-logs', handler);
    const { baseUrl } = await listen(t, app);

    const res = await fetch(`${baseUrl}/v1/ai/analyze-logs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            tenantId: '8b1e427b-2321-4ea7-9d7e-90f7d5cbad21',
            consoleLogs: [{ message: 'HTTP Error 500 em GET' }]
        })
    });

    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.isHeuristicFallback, true);
    assert.ok(data.plan?.title);
    assert.equal(data.plan?.suggested_stage_label, 'Em Análise');
});
