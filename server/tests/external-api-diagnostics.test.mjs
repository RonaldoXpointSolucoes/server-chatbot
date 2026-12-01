import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import express from 'express';
import {
    RONALDO_INSTANCE_ID,
    SUPORTE_XPOINT_NUMBER,
    classifyExternalFailure,
    formatSupportDiagnosticWhatsapp,
    isExternalPublicApiPath,
    createExternalApiAudit,
    createWhatsappSupportNotifier
} from '../src/api-gateway/external-api-audit.js';
import { createPublicRestRouter } from '../src/api-gateway/public-rest.js';

const INST_CLIENT = '711165fe-16c5-477e-b2e0-29048e336c73';
const TENANT_CLIENT = '11111111-1111-4111-8111-111111111111';

async function listen(t, app) {
    const server = http.createServer(app);
    server.keepAliveTimeout = 1;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        await new Promise((resolve) => setTimeout(resolve, 25));
    });
    return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

function createDiagnosticMocks() {
    const logs = [];
    const whatsappDispatches = [];
    const instances = [
        {
            id: INST_CLIENT,
            tenant_id: TENANT_CLIENT,
            display_name: 'hbipizza2',
            phone_number: '553496688865',
            status: 'connected',
            api_key: 'sk_inst_test_secret_value_123456'
        },
        {
            id: RONALDO_INSTANCE_ID,
            tenant_id: TENANT_CLIENT,
            display_name: 'Ronaldo-Web',
            phone_number: '5511975960999',
            status: 'connected',
            api_key: 'sk_ronaldo_secret_987654'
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
                },
                async insert(rows) {
                    const arr = Array.isArray(rows) ? rows : [rows];
                    for (const row of arr) logs.push({ table, ...row });
                    return { data: arr, error: null };
                }
            };
            return chain;
        }
    };

    const persistSystemLog = async (entry) => {
        logs.push({ table: 'system_logs', ...entry });
    };

    const whatsappNotifier = createWhatsappSupportNotifier({
        supabase,
        cooldownMs: 60000,
        fetchImpl: async (url, init) => {
            whatsappDispatches.push({ url, init, body: JSON.parse(init.body) });
            return new Response(JSON.stringify({ key: { id: 'WA_DIAG_1' }, status: 'PENDING' }), { status: 200 });
        }
    });

    return { logs, whatsappDispatches, instances, supabase, persistSystemLog, whatsappNotifier };
}

test('isExternalPublicApiPath targets external API endpoints only', () => {
    assert.equal(isExternalPublicApiPath('/message/sendText'), true);
    assert.equal(isExternalPublicApiPath('/message/sendMedia/123'), true);
    assert.equal(isExternalPublicApiPath('/api/v1/public/client-report'), true);
    assert.equal(isExternalPublicApiPath('/api/v1/crm/leads'), true);
    assert.equal(isExternalPublicApiPath('/api/v1/instances/123/status'), false);
    assert.equal(isExternalPublicApiPath('/health'), false);
});

test('classifyExternalFailure separates client network aborts and slow uploads with treated guidance', () => {
    const abortDiag = classifyExternalFailure({
        clientAborted: true,
        bytesReceived: 120,
        expectedBytes: 500,
        bodyTransferMs: 4100
    });
    assert.equal(abortDiag.code, 'CLIENT_UPLOAD_ABORTED');
    assert.equal(abortDiag.isClientIsolatedIssue, true);
    assert.match(abortDiag.clientMessage, /interrompida/i);
    assert.match(abortDiag.actionableHint, /timeout/i);

    const jsonErr = new SyntaxError('Unexpected token');
    jsonErr.type = 'entity.parse.failed';
    jsonErr.status = 400;
    const jsonDiag = classifyExternalFailure({ statusCode: 400, err: jsonErr });
    assert.equal(jsonDiag.code, 'INVALID_JSON_PAYLOAD');
    assert.match(jsonDiag.actionableHint, /application\/json/i);
});

test('formatSupportDiagnosticWhatsapp formats single-line indicators and strips any secret keys', () => {
    const text = formatSupportDiagnosticWhatsapp({
        instanceDisplayName: 'hbipizza2',
        instanceId: INST_CLIENT,
        diagnosisCode: 'NODE_UNREACHABLE_CLIENT_BLOCKED',
        diagnosisSummary: 'Estação do cliente não alcançou o servidor Node.',
        recommendation: 'Liberar domínio sslip.io ou DNS 1.1.1.1 no firewall.',
        clientIp: '187.10.20.30',
        timings: { clientTransferMs: 5200, serverProcessMs: 0 },
        sourceLabel: 'ReconectaZap Sonda',
        traceId: 'CZ-TRACE-1',
        rawExtra: 'leak=sk_inst_test_secret_value_123456'
    });
    assert.equal(text.includes('sk_inst_test_secret_value_123456'), false);
    assert.equal(text.includes('hbipizza2'), true);
    assert.equal(text.includes('187.10.20.30'), true);
    assert.equal(text.includes('NODE_UNREACHABLE_CLIENT_BLOCKED'), true);
});

test('edge middleware handles malformed JSON as HTTP 400 (not 500), logs diagnostic, and notifies Suporte via Ronaldo-Web', async (t) => {
    const { logs, whatsappDispatches, supabase, persistSystemLog, whatsappNotifier } = createDiagnosticMocks();
    const audit = createExternalApiAudit({ supabase, persistSystemLog, whatsappNotifier });

    const app = express();
    app.use(audit.auditMiddleware);
    app.use(express.json({ limit: '1mb' }));
    app.use('/', createPublicRestRouter({ supabase, externalAudit: audit }));
    app.use(audit.handleExternalApiError);

    const { baseUrl } = await listen(t, app);
    const res = await fetch(`${baseUrl}/message/sendText/${INST_CLIENT}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            apikey: 'sk_inst_test_secret_value_123456'
        },
        body: '{"number": "5511999999999", "text": broken_json}'
    });

    assert.equal(res.status, 400);
    assert.ok(res.headers.get('x-trace-id'));
    const body = await res.json();
    assert.equal(body.code, 'INVALID_JSON_PAYLOAD');
    assert.ok(body.actionable_hint);
    assert.equal(JSON.stringify(body).includes('sk_inst_test_secret_value_123456'), false);

    await new Promise((r) => setTimeout(r, 30));
    const sysLog = logs.find((l) => l.table === 'system_logs' && l.payload?.diagnosis_code === 'INVALID_JSON_PAYLOAD');
    assert.ok(sysLog);
    assert.equal(sysLog.payload.instance_id, INST_CLIENT);
    assert.equal(whatsappDispatches.length, 1);
    assert.ok(whatsappDispatches[0].url.includes(`/message/sendText/${RONALDO_INSTANCE_ID}`));
    assert.equal(whatsappDispatches[0].body.number, SUPORTE_XPOINT_NUMBER);
    assert.equal(whatsappDispatches[0].init.headers['x-diagnostic-alert'], '1');
});

test('edge middleware captures mid-upload client abort without leaking secrets and respects anti-spam cooldown', async (t) => {
    const { logs, whatsappDispatches, supabase, persistSystemLog, whatsappNotifier } = createDiagnosticMocks();
    const audit = createExternalApiAudit({ supabase, persistSystemLog, whatsappNotifier });

    const app = express();
    app.use(audit.auditMiddleware);
    app.use(express.json({ limit: '1mb' }));
    app.use('/', createPublicRestRouter({ supabase, externalAudit: audit }));
    app.use(audit.handleExternalApiError);

    const { baseUrl } = await listen(t, app);
    const url = new URL(baseUrl);

    const sendAbortedSocket = () => new Promise((resolve) => {
        const sock = net.createConnection({ host: url.hostname, port: Number(url.port) }, () => {
            sock.write(
                `POST /message/sendText/${INST_CLIENT} HTTP/1.1\r\n` +
                `Host: ${url.host}\r\n` +
                `Content-Type: application/json\r\n` +
                `apikey: sk_inst_test_secret_value_123456\r\n` +
                `Content-Length: 200\r\n\r\n` +
                `{"number":"5511975960999","text":"parcial`
            );
            setTimeout(() => {
                sock.destroy();
            }, 40);
        });
        sock.once('close', () => resolve());
        sock.once('error', () => resolve());
    });

    await sendAbortedSocket();
    await new Promise((r) => setTimeout(r, 80));

    const abortLog = logs.find((l) => l.table === 'system_logs' && l.payload?.diagnosis_code === 'CLIENT_UPLOAD_ABORTED');
    assert.ok(abortLog, 'Expected CLIENT_UPLOAD_ABORTED log in system_logs');
    assert.equal(abortLog.payload.instance_id, INST_CLIENT);
    assert.equal(whatsappDispatches.length, 1);

    // Repeat identical abort immediately: log is stored, WhatsApp alert is deduplicated by cooldown.
    await sendAbortedSocket();
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(whatsappDispatches.length, 1);
});

test('client-report validates api_key strictly, stores report, and notifies Suporte via Ronaldo-Web', async (t) => {
    const { logs, whatsappDispatches, supabase, persistSystemLog, whatsappNotifier } = createDiagnosticMocks();
    const audit = createExternalApiAudit({ supabase, persistSystemLog, whatsappNotifier });

    const app = express();
    app.use(audit.auditMiddleware);
    app.use(express.json());
    app.use('/', createPublicRestRouter({ supabase, externalAudit: audit }));

    const { baseUrl } = await listen(t, app);

    const badRes = await fetch(`${baseUrl}/api/v1/public/client-report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            instance_id: INST_CLIENT,
            api_key: 'wrong_key',
            diagnosis_code: 'NODE_UNREACHABLE_CLIENT_BLOCKED'
        })
    });
    assert.equal(badRes.status, 401);

    const okRes = await fetch(`${baseUrl}/api/v1/public/client-report`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            apikey: 'sk_inst_test_secret_value_123456'
        },
        body: JSON.stringify({
            instance_id: INST_CLIENT,
            source: 'powershell_station_probe',
            diagnosis_code: 'NODE_UNREACHABLE_CLIENT_BLOCKED',
            client_message: 'Timeout TCP na estação Windows do cliente',
            metrics: { clientTransferMs: 5020, dnsOk: true, tcpOk: false }
        })
    });
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.ok, true);
    assert.equal(body.notified_support, true);
    assert.ok(body.trace_id);
    assert.ok(body.recommended_action);

    const reportLog = logs.find((l) => l.table === 'system_logs' && l.type === 'External API Client Report');
    assert.ok(reportLog);
    assert.equal(reportLog.payload.instance_id, INST_CLIENT);
    assert.equal(whatsappDispatches.length, 1);
    assert.equal(whatsappDispatches[0].body.number, SUPORTE_XPOINT_NUMBER);
});

test('GET /api/v1/public/network-probe and POST /message/probe inspect headers and socket without sending WhatsApp', async (t) => {
    const { supabase } = createDiagnosticMocks();
    let sendCalls = 0;
    const sessionManager = {
        sessions: new Map([
            [INST_CLIENT, { sock: { authState: { creds: { me: { id: '553496688865:1@s.whatsapp.net' } } }, sendMessage: async () => { sendCalls++; } } }]
        ])
    };
    const app = express();
    app.use(express.json());
    app.use('/', createPublicRestRouter({
        supabase,
        sessionManager,
        isInstanceAllowed: () => true,
        isSocketOpenFn: () => true
    }));

    const { baseUrl } = await listen(t, app);

    const netRes = await fetch(`${baseUrl}/api/v1/public/network-probe`, {
        headers: { apikey: 'probe-header-check' }
    });
    assert.equal(netRes.status, 200);
    const netBody = await netRes.json();
    assert.equal(netBody.ok, true);
    assert.equal(netBody.headers_received.apikey, true);

    const dryRes = await fetch(`${baseUrl}/message/probe/${INST_CLIENT}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            apikey: 'sk_inst_test_secret_value_123456'
        },
        body: JSON.stringify({ number: '5511975960999', text: 'teste seco' })
    });
    assert.equal(dryRes.status, 200);
    const dryBody = await dryRes.json();
    assert.equal(dryBody.ok, true);
    assert.equal(dryBody.dry_run, true);
    assert.equal(dryBody.socket_ready, true);
    assert.equal(sendCalls, 0);
});
