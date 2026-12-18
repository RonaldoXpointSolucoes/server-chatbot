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

function createDiagnosticMocks(overrides = {}) {
    const logs = [];
    const whatsappDispatches = [];
    const messageRows = overrides.messageRows || [];
    const systemLogRows = overrides.systemLogRows || [];
    const dbLatencyMs = Number(overrides.dbLatencyMs || 0);
    const nowFn = overrides.nowFn || (() => Date.parse('2026-12-05T14:00:00-03:00'));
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
            const gteFilters = [];
            const chain = {
                select() { return chain; },
                eq(col, val) { filters.push(['eq', col, val]); return chain; },
                ilike(col, val) { filters.push(['ilike', col, val]); return chain; },
                gte(col, val) { gteFilters.push([col, val]); return chain; },
                or() { return chain; },
                order() { return chain; },
                limit() { return chain; },
                async maybeSingle() {
                    if (dbLatencyMs > 0) {
                        await new Promise((r) => setTimeout(r, dbLatencyMs));
                    }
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
                },
                then(resolve, reject) {
                    if (table === 'messages') {
                        const matched = messageRows.filter((row) => {
                            const eqOk = filters.every(([op, col, val]) =>
                                op === 'eq'
                                    ? row[col] === val
                                    : String(row[col] || '').toLowerCase().includes(String(val || '').replace(/%/g, '').toLowerCase())
                            );
                            const gteOk = gteFilters.every(([col, val]) => String(row[col] || '') >= String(val || ''));
                            return eqOk && gteOk;
                        });
                        return Promise.resolve({ data: matched, error: null }).then(resolve, reject);
                    }
                    if (table === 'system_logs') {
                        const matched = systemLogRows.filter((row) => {
                            const eqOk = filters.every(([op, col, val]) =>
                                op === 'eq'
                                    ? row[col] === val
                                    : String(row[col] || '').toLowerCase().includes(String(val || '').replace(/%/g, '').toLowerCase())
                            );
                            const gteOk = gteFilters.every(([col, val]) => String(row[col] || '') >= String(val || ''));
                            return eqOk && gteOk;
                        });
                        return Promise.resolve({ data: matched, error: null }).then(resolve, reject);
                    }
                    return Promise.resolve({ data: [], error: null }).then(resolve, reject);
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
        nowFn,
        ...overrides.notifierOptions,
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

test('notifySupport enforces 08:00-20:00 BRT window without consuming daily client quota overnight', async () => {
    let fakeNowMs = Date.parse('2026-12-05T05:58:00-03:00');
    const { whatsappNotifier, whatsappDispatches } = createDiagnosticMocks({
        nowFn: () => fakeNowMs,
        notifierOptions: { cooldownMs: 1000 }
    });

    const sampleReport = {
        instanceDisplayName: 'jmrfood',
        instanceId: '',
        diagnosisCode: 'INVALID_APIKEY',
        diagnosisSummary: 'Chave incorreta',
        recommendation: 'Atualizar chave',
        clientIp: '168.228.200.121',
        sourceLabel: 'POST /message/sendText'
    };

    // 05:58 BRT e 07:59 BRT bloqueados
    const nightRes = await whatsappNotifier(sampleReport);
    assert.equal(nightRes.sent, false);
    assert.equal(nightRes.reason, 'outside_business_hours');

    fakeNowMs = Date.parse('2026-12-05T07:59:59-03:00');
    const preOpenRes = await whatsappNotifier(sampleReport);
    assert.equal(preOpenRes.sent, false);
    assert.equal(preOpenRes.reason, 'outside_business_hours');

    // 20:00 BRT bloqueado
    fakeNowMs = Date.parse('2026-12-05T20:00:00-03:00');
    const afterCloseRes = await whatsappNotifier(sampleReport);
    assert.equal(afterCloseRes.sent, false);
    assert.equal(afterCloseRes.reason, 'outside_business_hours');
    assert.equal(whatsappDispatches.length, 0);

    // 08:00 BRT e 19:59 BRT permitidos (e notificações da madrugada NÃO consumiram a cota diária!)
    fakeNowMs = Date.parse('2026-12-05T08:00:00-03:00');
    const res1 = await whatsappNotifier(sampleReport);
    assert.equal(res1.sent, true);

    fakeNowMs = Date.parse('2026-12-05T19:59:00-03:00');
    const res2 = await whatsappNotifier({ ...sampleReport, diagnosisCode: 'INSTANCE_DISCONNECTED' });
    assert.equal(res2.sent, true);
    assert.equal(whatsappDispatches.length, 2);
});

test('notifySupport caps alerts at 2 per client per BRT day across IPs/errors, isolates separate clients, and hydrates from DB after restart', async () => {
    let fakeNowMs = Date.parse('2026-12-05T09:00:00-03:00');
    const { whatsappNotifier, whatsappDispatches, supabase } = createDiagnosticMocks({
        nowFn: () => fakeNowMs,
        notifierOptions: { cooldownMs: 1000 }
    });

    const jmr = {
        instanceDisplayName: 'jmrfood',
        instanceId: '',
        diagnosisCode: 'INVALID_APIKEY',
        clientIp: '168.228.200.121'
    };

    // 1o alerta jmrfood
    const r1 = await whatsappNotifier(jmr);
    assert.equal(r1.sent, true);

    // 2o alerta jmrfood (mesmo com outro IP/codigo apos cooldown)
    fakeNowMs += 5000;
    const r2 = await whatsappNotifier({ ...jmr, clientIp: '10.0.0.5', diagnosisCode: 'CLIENT_UPLOAD_ABORTED' });
    assert.equal(r2.sent, true);

    // 3o alerta jmrfood no mesmo dia deve ser bloqueado (mesmo com bypassCooldown)
    fakeNowMs += 5000;
    const r3 = await whatsappNotifier({ ...jmr, bypassCooldown: true, clientIp: '10.0.0.99' });
    assert.equal(r3.sent, false);
    assert.equal(r3.reason, 'daily_client_limit_reached');

    // Outro cliente no mesmo dia ainda pode receber ate 2 alertas
    const otherRes = await whatsappNotifier({
        instanceDisplayName: 'hbipizza2',
        instanceId: INST_CLIENT,
        diagnosisCode: 'INVALID_JSON_PAYLOAD',
        clientIp: '187.10.20.30'
    });
    assert.equal(otherRes.sent, true);
    assert.equal(whatsappDispatches.length, 3);

    // Dia seguinte em BRT (08:05) reseta a cota do jmrfood
    fakeNowMs = Date.parse('2026-12-06T08:05:00-03:00');
    const nextDayRes = await whatsappNotifier(jmr);
    assert.equal(nextDayRes.sent, true);
    assert.equal(whatsappDispatches.length, 4);

    // Nova instância após restart do servidor respeita os 2 alertas já gravados no banco no mesmo dia
    const restartedMocks = createDiagnosticMocks({
        nowFn: () => Date.parse('2026-12-05T15:00:00-03:00'),
        messageRows: [
            {
                instance_id: RONALDO_INSTANCE_ID,
                direction: 'outbound',
                timestamp: '2026-12-05T11:30:00.000Z',
                text_content: '🚨 *ALERTA DE CONEXÃO API EXTERNA*\n📱 *Instância:* jmrfood\n🏷️ *Código:* INVALID_APIKEY'
            },
            {
                instance_id: RONALDO_INSTANCE_ID,
                direction: 'outbound',
                timestamp: '2026-12-05T13:45:00.000Z',
                text_content: '🚨 *ALERTA DE CONEXÃO API EXTERNA*\n📱 *Instância:* jmrfood\n🏷️ *Código:* CLIENT_UPLOAD_ABORTED'
            }
        ]
    });
    const blockedAfterRestart = await restartedMocks.whatsappNotifier(jmr);
    assert.equal(blockedAfterRestart.sent, false);
    assert.equal(blockedAfterRestart.reason, 'daily_client_limit_reached');
    assert.equal(restartedMocks.whatsappDispatches.length, 0);
    assert.ok(supabase);
});

test('API Gateway 401 INVALID_APIKEY nao duplica console.warn no Auth middleware e deduplica polling por instancia mesmo com rotacao de IP CGNAT', async (t) => {
    const { logs, supabase, persistSystemLog, whatsappNotifier } = createDiagnosticMocks();
    const audit = createExternalApiAudit({
        supabase,
        persistSystemLog,
        whatsappNotifier,
        logCooldownMs: 60 * 60 * 1000
    });

    const app = express();
    app.set('trust proxy', true);
    app.use(audit.auditMiddleware);
    app.use(express.json());
    app.use('/', createPublicRestRouter({ supabase, externalAudit: audit }));
    app.use(audit.handleExternalApiError);

    const { baseUrl } = await listen(t, app);
    const originalWarn = console.warn;
    const capturedWarns = [];
    console.warn = (...a) => capturedWarns.push(a.join(' '));
    try {
        // Dispara duas chamadas 401 para hbipizza2 simulando rotacao de IP CGNAT do cliente
        const res1 = await fetch(`${baseUrl}/message/sendText/${INST_CLIENT}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                apikey: 'sk_chave_errada_1',
                'x-forwarded-for': '189.37.64.51'
            },
            body: JSON.stringify({ number: '5511975960999', text: 'oi' })
        });
        assert.equal(res1.status, 401);
        await new Promise((r) => setTimeout(r, 40));

        const res2 = await fetch(`${baseUrl}/message/sendText/${INST_CLIENT}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                apikey: 'sk_chave_errada_1',
                'x-forwarded-for': '189.38.44.99'
            },
            body: JSON.stringify({ number: '5511975960999', text: 'oi 2' })
        });
        assert.equal(res2.status, 401);
        await new Promise((r) => setTimeout(r, 40));

        const authWarnSpam = capturedWarns.filter((w) => w.includes('[API Gateway] [Auth]'));
        assert.equal(authWarnSpam.length, 0, 'Middleware Auth nao deve emitir console.warn duplicado por requisicao 401');

        const clientFaultWarns = capturedWarns.filter((w) => w.includes('[ClientFault] [INVALID_APIKEY]'));
        assert.equal(clientFaultWarns.length, 1, 'Polling 401 repetido na mesma instancia deve emitir apenas 1 console.warn na janela mesmo mudando IP');

        const diagLogs = logs.filter((l) => l.table === 'system_logs' && l.payload?.diagnosis_code === 'INVALID_APIKEY');
        assert.equal(diagLogs.length, 1);
    } finally {
        console.warn = originalWarn;
    }
});

test('sushiamerica zombie ERP burst: 4 concurrent POST /message/sendText for non-existent instance emit 0 console.warn, 0 WhatsApp alerts, and at most 1 info system_log', async (t) => {
    const fakeNowMs = Date.parse('2026-12-15T19:27:41-03:00');
    const { logs, whatsappDispatches, supabase, persistSystemLog, whatsappNotifier } = createDiagnosticMocks({
        dbLatencyMs: 25,
        nowFn: () => fakeNowMs
    });
    const audit = createExternalApiAudit({
        supabase,
        persistSystemLog,
        whatsappNotifier,
        nowFn: () => fakeNowMs,
        logCooldownMs: 60 * 60 * 1000
    });

    const app = express();
    app.set('trust proxy', true);
    app.use(audit.auditMiddleware);
    app.use(express.json());
    app.use('/', createPublicRestRouter({ supabase, externalAudit: audit }));
    app.use(audit.handleExternalApiError);

    const { baseUrl } = await listen(t, app);
    const originalWarn = console.warn;
    const capturedWarns = [];
    console.warn = (...a) => capturedWarns.push(a.join(' '));
    try {
        const responses = await Promise.all(
            Array.from({ length: 4 }, (_, idx) =>
                fetch(`${baseUrl}/message/sendText`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'User-Agent': 'Embarcadero URI Client/1.0',
                        apikey: 'sk_sushiamerica_legacy_key_999',
                        'x-forwarded-for': '187.74.206.236'
                    },
                    body: JSON.stringify({
                        instance: 'sushiamerica',
                        number: '5511999999999',
                        text: `Pedido #${idx + 1}`
                    })
                })
            )
        );

        for (const res of responses) {
            assert.equal(res.status, 404);
            const body = await res.json();
            assert.equal(body.code, 'INSTANCE_NOT_FOUND');
        }
        await new Promise((r) => setTimeout(r, 80));

        const notFoundWarns = capturedWarns.filter((w) => w.includes('INSTANCE_NOT_FOUND') || w.includes('sushiamerica'));
        assert.equal(notFoundWarns.length, 0, 'INSTANCE_NOT_FOUND from zombie ERP must be info, never console.warn');

        const notFoundLogs = logs.filter((l) => l.table === 'system_logs' && l.payload?.diagnosis_code === 'INSTANCE_NOT_FOUND');
        assert.equal(notFoundLogs.length, 1, 'Concurrent burst of 4 requests must record exactly 1 system_log');
        assert.equal(notFoundLogs[0].level, 'info');
        assert.equal(notFoundLogs[0].payload.instance_name, 'sushiamerica');
        assert.equal(whatsappDispatches.length, 0, 'Non-existent instance must never waste support WhatsApp alerts');
    } finally {
        console.warn = originalWarn;
    }
});

test('cold-start container restart hydrates recent system_logs cooldown (including progressive backoff) and suppresses post-deploy loop', async (t) => {
    const deployNowMs = Date.parse('2026-12-15T22:27:41.917Z');
    const { logs, whatsappDispatches, supabase, persistSystemLog, whatsappNotifier } = createDiagnosticMocks({
        nowFn: () => deployNowMs,
        systemLogRows: [
            {
                type: 'External API Diagnostic',
                level: 'info',
                created_at: '2026-12-15T18:00:00.000Z',
                message: '[API Gateway] [ClientFault] [INSTANCE_NOT_FOUND] POST /message/sendText | Instância: sushiamerica | IP: 187.74.206.236 | Cliente: 1ms • Servidor: 120ms | Instância não encontrada no servidor.',
                payload: { diagnosis_code: 'INSTANCE_NOT_FOUND', instance_name: 'sushiamerica', client_ip: '187.74.206.236' }
            },
            {
                type: 'External API Diagnostic',
                level: 'info',
                created_at: '2026-12-15T21:14:26.894Z', // 1h13m before deploy (inside 4h streak-2 progressive window)
                message: '[API Gateway] [ClientFault] [INSTANCE_NOT_FOUND] POST /message/sendText | Instância: sushiamerica | IP: 187.74.206.236 | Cliente: 1ms • Servidor: 161ms | Instância não encontrada no servidor.',
                payload: { diagnosis_code: 'INSTANCE_NOT_FOUND', instance_name: 'sushiamerica', client_ip: '187.74.206.236' }
            },
            {
                type: 'External API Diagnostic',
                level: 'warn',
                created_at: '2026-12-15T22:12:00.000Z', // 15m before deploy (inside 1h base cooldown)
                message: `[API Gateway] [ClientFault] [INVALID_APIKEY] POST /message/sendText/${INST_CLIENT} | Instância: ${INST_CLIENT} | IP: 189.37.64.51 | Chave de API inválida para esta instância.`,
                payload: { diagnosis_code: 'INVALID_APIKEY', instance_id: INST_CLIENT, instance_name: 'hbipizza2' }
            }
        ]
    });

    const restartedAudit = createExternalApiAudit({
        supabase,
        persistSystemLog,
        whatsappNotifier,
        nowFn: () => deployNowMs,
        logCooldownMs: 60 * 60 * 1000
    });

    const app = express();
    app.use(restartedAudit.auditMiddleware);
    app.use(express.json());
    app.use('/', createPublicRestRouter({ supabase, externalAudit: restartedAudit }));
    app.use(restartedAudit.handleExternalApiError);

    const { baseUrl } = await listen(t, app);
    const originalWarn = console.warn;
    const capturedWarns = [];
    console.warn = (...a) => capturedWarns.push(a.join(' '));
    try {
        const r1 = await fetch(`${baseUrl}/message/sendText`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: 'sk_sushiamerica_old' },
            body: JSON.stringify({ instance: 'sushiamerica', number: '5511999999999', text: 'pos-deploy' })
        });
        assert.equal(r1.status, 404);

        const r2 = await fetch(`${baseUrl}/message/sendText/${INST_CLIENT}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: 'sk_wrong_after_deploy' },
            body: JSON.stringify({ number: '5511999999999', text: 'pos-deploy 2' })
        });
        assert.equal(r2.status, 401);

        await new Promise((r) => setTimeout(r, 80));

        assert.equal(logs.length, 0, 'Cold-start after deploy must hydrate recent system_logs and suppress duplicate emissions');
        assert.equal(capturedWarns.filter((w) => w.includes('[ClientFault]')).length, 0);
        assert.equal(whatsappDispatches.length, 0);
    } finally {
        console.warn = originalWarn;
    }
});

test('system-logger errorBuffer ignores external client polling faults while preserving genuine server warnings and errors', async () => {
    const { errorBuffer } = await import('../src/system-logger.js');
    const beforeIds = new Set(errorBuffer.map((e) => e.id));

    console.warn('[API Gateway] [ClientFault] [INSTANCE_NOT_FOUND] POST /message/sendText | Instância: sushiamerica | IP: 187.74.206.236 | Cliente: 1ms • Servidor: 161ms | Instância não encontrada no servidor.');
    console.warn('[API Gateway] [ClientFault] [INVALID_APIKEY] POST /message/sendText/711165fe | Instância: hbipizza2 | IP: 189.37.64.51 | Chave de API inválida.');
    console.warn('[SessionManager] Alerta interno legítimo de teste para errorBuffer');

    const added = errorBuffer.filter((e) => !beforeIds.has(e.id));
    assert.equal(
        added.some((e) => e.message.includes('[ClientFault]')),
        false,
        'External [ClientFault] polling messages must not pollute errorBuffer (/recent-errors)'
    );
    assert.equal(
        added.some((e) => e.message.includes('Alerta interno legítimo de teste para errorBuffer')),
        true,
        'Legitimate internal server warnings must still be captured in errorBuffer'
    );

    // Clean up test entry from shared in-memory errorBuffer
    for (let i = errorBuffer.length - 1; i >= 0; i--) {
        if (!beforeIds.has(errorBuffer[i].id)) {
            errorBuffer.splice(i, 1);
        }
    }
});

test('HTTP 422 WHATSAPP_NUMBER_NOT_REGISTERED across 5 restaurants never sends WhatsApp support alerts, records target_number as info, deduplicates ERP retries, and stays out of errorBuffer', async (t) => {
    const fakeNowMs = Date.parse('2026-12-18T12:30:00-03:00');
    const mocks = createDiagnosticMocks({ nowFn: () => fakeNowMs });
    const restaurantDefs = [
        { id: 'b6033a15-b5ae-402b-afc9-44ac5ca18e32', name: 'pontodeencontro', key: 'sk_ponto_123456', ip: '201.13.10.35', badPhone: '551133224455' },
        { id: 'cf291d46-236e-47ff-b364-532019d9ece4', name: 'Frigideirinha', key: 'sk_frigi_123456', ip: '201.69.238.95', badPhone: '551100000000' },
        { id: '195273f2-f5c2-4de8-96a7-1ba2aaef80a4', name: 'restaurantepesqueiro', key: 'sk_pesq_123456', ip: '45.164.2.206', badPhone: '551122334455' },
        { id: '759a9c56-6a8a-4d12-ac32-91ec569bd76c', name: 'rainhadocamarao', key: 'sk_rainha_123456', ip: '138.0.34.117', badPhone: '551332221111' },
        { id: '4d8df3aa-781d-48fd-a680-5e8f5f6b07ae', name: 'asiaexpress', key: 'sk_asia_123456', ip: '179.99.70.113', badPhone: '551144445555' }
    ];

    const sessionMap = new Map();
    for (const r of restaurantDefs) {
        mocks.instances.push({
            id: r.id,
            tenant_id: TENANT_CLIENT,
            display_name: r.name,
            phone_number: '5511999990000',
            status: 'connected',
            api_key: r.key
        });
        sessionMap.set(r.id, {
            sock: {
                user: { id: '5511999990000:1@s.whatsapp.net' },
                authState: { creds: { me: { id: '5511999990000:1@s.whatsapp.net' } } },
                sendMessage: async () => ({ key: { id: 'MSG_OK' }, messageTimestamp: 1700000000 })
            }
        });
    }

    const audit = createExternalApiAudit({
        supabase: mocks.supabase,
        persistSystemLog: mocks.persistSystemLog,
        whatsappNotifier: mocks.whatsappNotifier,
        nowFn: () => fakeNowMs,
        logCooldownMs: 60 * 60 * 1000
    });

    const app = express();
    app.set('trust proxy', true);
    app.use(audit.auditMiddleware);
    app.use(express.json());
    app.use(
        '/',
        createPublicRestRouter({
            supabase: mocks.supabase,
            sessionManager: { sessions: sessionMap },
            isInstanceAllowed: () => true,
            isSocketOpenFn: () => true,
            resolveAndValidateTargetJid: async (_sock, rawTarget) => ({
                jid: `${String(rawTarget).replace(/\D/g, '')}@s.whatsapp.net`,
                exists: false,
                isLid: false
            }),
            externalAudit: audit
        })
    );
    app.use(audit.handleExternalApiError);

    const { baseUrl } = await listen(t, app);
    const { errorBuffer } = await import('../src/system-logger.js');
    const beforeErrIds = new Set(errorBuffer.map((e) => e.id));

    for (const r of restaurantDefs) {
        // Simula 2 tentativas repetidas do ERP Gastrofood para o mesmo número sem WhatsApp
        for (let attempt = 0; attempt < 2; attempt++) {
            const res = await fetch(`${baseUrl}/message/sendText`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'User-Agent': 'Embarcadero URI Client/1.0',
                    apikey: r.key,
                    'x-forwarded-for': r.ip
                },
                body: JSON.stringify({
                    number: r.badPhone,
                    text: 'Seu pedido saiu para entrega!'
                })
            });
            assert.equal(res.status, 422);
            const body = await res.json();
            assert.equal(body.code, 'WHATSAPP_NUMBER_NOT_REGISTERED');
        }
    }

    await new Promise((r) => setTimeout(r, 80));

    // CRÍTICO: NENHUM alerta de WhatsApp deve ser enviado ao suporte para telefone de consumidor sem WhatsApp!
    assert.equal(
        mocks.whatsappDispatches.length,
        0,
        'WHATSAPP_NUMBER_NOT_REGISTERED is a recipient phone data issue and must NEVER bombard support WhatsApp'
    );

    const unregLogs = mocks.logs.filter((l) => l.table === 'system_logs' && l.payload?.diagnosis_code === 'WHATSAPP_NUMBER_NOT_REGISTERED');
    assert.equal(unregLogs.length, 5, 'Repeated ERP retries for same instance + badPhone must be deduplicated to 1 info log per badPhone');
    for (const logRow of unregLogs) {
        assert.equal(logRow.level, 'info');
        assert.equal(logRow.payload.is_client_isolated_issue, false);
        assert.ok(logRow.payload.target_number, 'Log payload must record target_number so trace_id reveals which phone failed');
    }

    const addedToErrorBuffer = errorBuffer.filter((e) => !beforeErrIds.has(e.id) && e.message.includes('WHATSAPP_NUMBER_NOT_REGISTERED'));
    assert.equal(addedToErrorBuffer.length, 0, 'WHATSAPP_NUMBER_NOT_REGISTERED must not pollute DevLogger errorBuffer');
});

test('systemic service/Meta outage across >=3 instances consolidates alerts into 1 single Systemic Service Alert instead of bombarding per-instance', async (t) => {
    let fakeNowMs = Date.parse('2026-12-18T14:15:00-03:00');
    const mocks = createDiagnosticMocks({
        nowFn: () => fakeNowMs,
        notifierOptions: { cooldownMs: 1000 }
    });

    const affected = [
        { id: 'b6033a15-b5ae-402b-afc9-44ac5ca18e32', name: 'pontodeencontro', key: 'sk_sys_1', ip: '201.13.10.35' },
        { id: 'cf291d46-236e-47ff-b364-532019d9ece4', name: 'Frigideirinha', key: 'sk_sys_2', ip: '201.69.238.95' },
        { id: '195273f2-f5c2-4de8-96a7-1ba2aaef80a4', name: 'restaurantepesqueiro', key: 'sk_sys_3', ip: '45.164.2.206' },
        { id: '759a9c56-6a8a-4d12-ac32-91ec569bd76c', name: 'rainhadocamarao', key: 'sk_sys_4', ip: '138.0.34.117' },
        { id: '4d8df3aa-781d-48fd-a680-5e8f5f6b07ae', name: 'asiaexpress', key: 'sk_sys_5', ip: '179.99.70.113' }
    ];

    for (const inst of affected) {
        mocks.instances.push({
            id: inst.id,
            tenant_id: TENANT_CLIENT,
            display_name: inst.name,
            phone_number: '5511999990000',
            status: 'connected',
            api_key: inst.key
        });
    }

    const audit = createExternalApiAudit({
        supabase: mocks.supabase,
        persistSystemLog: mocks.persistSystemLog,
        whatsappNotifier: mocks.whatsappNotifier,
        nowFn: () => fakeNowMs,
        systemicInstanceThreshold: 3,
        systemicWindowMs: 3 * 60 * 1000,
        systemicCooldownMs: 30 * 60 * 1000
    });

    // Simula queda técnica / indisponibilidade de sockets (503 WHATSAPP_SOCKET_UNAVAILABLE) batendo em 5 instâncias em 40 segundos
    for (const inst of affected) {
        const fakeReq = {
            method: 'POST',
            originalUrl: '/message/sendText',
            headers: { apikey: inst.key, 'x-forwarded-for': inst.ip, 'content-length': '120' },
            socket: { bytesRead: 120 },
            instanceData: { id: inst.id, tenant_id: TENANT_CLIENT, display_name: inst.name }
        };
        await audit.recordAndAlert({
            req: fakeReq,
            statusCode: 503,
            existingCode: 'WHATSAPP_SOCKET_UNAVAILABLE'
        });
        fakeNowMs += 8000;
    }

    // Em vez de 5 mensagens individuais (ou zero visibilidade de falha 503), envia EXATAMENTE 1 alerta sistêmico consolidado!
    assert.equal(mocks.whatsappDispatches.length, 1, 'Expected exactly 1 consolidated systemic service alert, suppressing per-instance spam');
    const systemicText = mocks.whatsappDispatches[0].body.text;
    assert.match(systemicText, /ALERTA SISTÊMICO DO SERVIÇO/i);
    assert.match(systemicText, /pontodeencontro/);
    assert.match(systemicText, /Frigideirinha/);
    assert.match(systemicText, /restaurantepesqueiro/);
    assert.match(systemicText, /`WHATSAPP_SOCKET_UNAVAILABLE`/);

    // Mesmo que durante os próximos minutos (dentro do cooldown de 30m) ocorram falhas isoladas ou mais 503s, o suporte NÃO é bombardeado
    for (const inst of affected) {
        const followUpReq = {
            method: 'POST',
            originalUrl: '/message/sendText',
            headers: { apikey: inst.key, 'x-forwarded-for': inst.ip },
            socket: { bytesRead: 50 },
            instanceData: { id: inst.id, tenant_id: TENANT_CLIENT, display_name: inst.name }
        };
        await audit.recordAndAlert({
            req: followUpReq,
            statusCode: 400,
            clientAborted: true
        });
    }
    assert.equal(mocks.whatsappDispatches.length, 1, 'Active systemic incident cooldown must suppress subsequent per-instance bombardment');
});
