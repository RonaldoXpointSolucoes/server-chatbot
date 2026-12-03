import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { createExternalApiAudit } from '../src/api-gateway/external-api-audit.js';
import { createPublicRestRouter } from '../src/api-gateway/public-rest.js';

const INST_DISCONNECTED = '3aaa0244-3f94-4649-ab74-1e6641d0c56f';
const TENANT_ID = '00000000-0000-0000-0000-000000000000';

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

function createMocks() {
    const logs = [];
    const instances = [
        {
            id: INST_DISCONNECTED,
            tenant_id: TENANT_ID,
            display_name: 'oliveirasaruja',
            phone_number: '5511920540782',
            status: 'disconnected',
            last_error: 'QR refs attempts ended',
            api_key: 'sk_inst_disconnected_123456'
        }
    ];

    const supabase = {
        from(table) {
            const filters = [];
            const chain = {
                select() { return chain; },
                eq(col, val) { filters.push(['eq', col, val]); return chain; },
                ilike(col, val) { filters.push(['ilike', col, val]); return chain; },
                or() { return chain; },
                limit() { return chain; },
                async maybeSingle() {
                    if (table !== 'whatsapp_instances') return { data: null, error: null };
                    const found = instances.find((row) =>
                        filters.every(([op, col, val]) =>
                            op === 'eq'
                                ? row[col] === val
                                : String(row[col] || '').toLowerCase() === String(val || '').toLowerCase()
                        )
                    );
                    return { data: found || null, error: null };
                },
                async single() {
                    return this.maybeSingle();
                }
            };
            return chain;
        }
    };

    const persistSystemLog = async (entry) => {
        logs.push(entry);
    };

    const sessionManager = {
        sessions: new Map(),
        async hasValidSavedCredentials() {
            return false;
        }
    };

    return { logs, supabase, persistSystemLog, sessionManager };
}

test('createExternalApiAudit deduplica flood repetitivo de polling INSTANCE_DISCONNECTED / INSTANCE_NOT_FOUND dentro do logCooldownMs', async (t) => {
    const { logs, supabase, persistSystemLog, sessionManager } = createMocks();
    const audit = createExternalApiAudit({
        supabase,
        persistSystemLog,
        sessionManager,
        logCooldownMs: 60000,
        whatsappNotifier: async () => ({ sent: false, reason: 'disabled' })
    });

    const app = express();
    app.use(audit.auditMiddleware);
    app.use(express.json());
    app.use('/', createPublicRestRouter({ supabase, sessionManager, externalAudit: audit, persistSystemLog }));
    app.use(audit.handleExternalApiError);

    const { baseUrl } = await listen(t, app);

    // 1. Primeira falha INSTANCE_DISCONNECTED registra log detalhado e devolve actionable_hint + reconnect_url
    const res1 = await fetch(`${baseUrl}/message/sendText/${INST_DISCONNECTED}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: 'sk_inst_disconnected_123456' },
        body: JSON.stringify({ number: '5511999999999', text: 'Olá pedido' })
    });
    assert.equal(res1.status, 400);
    const body1 = await res1.json();
    assert.equal(body1.code, 'INSTANCE_DISCONNECTED');
    assert.ok(body1.actionable_hint, 'INSTANCE_DISCONNECTED response must include actionable_hint');
    assert.match(String(body1.reconnect_url || ''), /reconecta-zap/i, 'INSTANCE_DISCONNECTED response must include reconnect_url');
    assert.ok(body1.trace_id, 'INSTANCE_DISCONNECTED response must include trace_id');

    // 2. Segunda e terceira tentativas idênticas de ERP logo em seguida não inundam system_logs
    for (let i = 0; i < 2; i++) {
        const resRepeat = await fetch(`${baseUrl}/message/sendText/${INST_DISCONNECTED}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: 'sk_inst_disconnected_123456' },
            body: JSON.stringify({ number: '5511999999999', text: `Tentativa ${i}` })
        });
        assert.equal(resRepeat.status, 400);
    }

    await new Promise((r) => setTimeout(r, 40));
    const disconnectedLogs = logs.filter((l) => l.payload?.diagnosis_code === 'INSTANCE_DISCONNECTED');
    assert.equal(disconnectedLogs.length, 1, 'Repeated INSTANCE_DISCONNECTED polling must log once per cooldown window');

    // 3. Mesmo comportamento para INSTANCE_NOT_FOUND repetitivo ("vanderleilanches")
    for (let i = 0; i < 3; i++) {
        const notFoundRes = await fetch(`${baseUrl}/message/sendText/vanderleilanches`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: 'sk_unknown_key_123' },
            body: JSON.stringify({ number: '5511999999999', text: 'Oi' })
        });
        assert.equal(notFoundRes.status, 404);
        const nfBody = await notFoundRes.json();
        assert.equal(nfBody.code, 'INSTANCE_NOT_FOUND');
    }

    await new Promise((r) => setTimeout(r, 40));
    const notFoundLogs = logs.filter((l) => l.payload?.diagnosis_code === 'INSTANCE_NOT_FOUND');
    assert.equal(notFoundLogs.length, 1, 'Repeated INSTANCE_NOT_FOUND polling must log once per cooldown window');
});
