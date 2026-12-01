import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readEngineResponse,
  connectionView,
  formatInstanceIdPreview,
  formatApiKeyPreview
} from './connection-state.mjs';
import {
  classifyClientProbeOutcome,
  runClientNetworkProbe,
  buildStationProbeCommand
} from './network-probe.mjs';
import { handleClientDiagnosticRequest } from '../api/client-diagnostic.js';

test('plain proxy 502 keeps the HTTP cause without exposing raw gateway HTML',async()=>{
  await assert.rejects(readEngineResponse(new Response('<html>Bad Gateway</html>',{status:502})),e=>e.status===502&&e.message.includes('HTTP 502')&&!e.message.includes('<html>'));
});
test('Baileys JSON errors retain the explicit server reason',async()=>{
  await assert.rejects(readEngineResponse(new Response(JSON.stringify({error:'Pareamento em andamento. Aguarde.'}),{status:409})),e=>e.status===409&&e.message==='Pareamento em andamento. Aguarde.');
});
test('valid Node status is unwrapped for the connection monitor',async()=>{
  assert.deepEqual(await readEngineResponse(new Response(JSON.stringify({data:{status:'connecting',diagnostic:{phase:'authenticating'}}}))),{status:'connecting',diagnostic:{phase:'authenticating'}});
});
test('a persisted QR from a stopped socket stays hidden while a new attempt starts',()=>{
  for(const phase of ['idle','starting']) assert.equal(connectionView({status:'connecting',qr_base64:'obsolete-runtime-qr',diagnostic:{phase,authenticated:false}}).qr,null);
});

test('live terminal or idle diagnostics outrank a persisted pending-sync marker', () => {
  for (const phase of ['idle', 'error', 'expired']) {
    const view = connectionView({ status: 'disconnected', pairing_code: 'CONNECTED_PENDING_SYNC', diagnostic: { phase, authenticated: false, retryAllowed: true } });
    assert.equal(view.authenticating, false);
    assert.equal(view.canStart, true);
    assert.equal(view.qr, null);
  }
});

test('connected state requires authentication even when legacy disconnected status lingers', () => {
  const view = connectionView({ status: 'connected', is_authenticated: true, diagnostic: { phase: 'connected', authenticated: true } });
  assert.equal(view.connected, true);
  assert.equal(view.step, 4);
  assert.equal(view.canStart, false);
});

test('instance credentials preview helpers mask API key and shorten UUID without altering full values', () => {
  assert.equal(formatInstanceIdPreview('711165fe-16c5-477e-b2e0-29048e336c73'), '711165fe...6c73');
  assert.equal(formatInstanceIdPreview('short-id'), 'short-id');
  assert.equal(formatApiKeyPreview('sk_inst_1234567890abcdef', false), 'sk_inst_...');
  assert.equal(formatApiKeyPreview('sk_inst_1234567890abcdef', true), 'sk_inst_1234567890abcdef');
  assert.equal(formatApiKeyPreview('', false), '');
});

test('classifyClientProbeOutcome differentiates blocked Node, slow network, stripped apikey, and healthy ERP config', () => {
  const blocked = classifyClientProbeOutcome({
    baselineOk: true,
    healthSamples: [{ ok: false, ms: 4500, error: 'Timeout (>4,5s)' }, { ok: false, ms: 4500, error: 'Timeout' }],
    instance: { id: 'inst-1', display_name: 'hbipizza2' }
  });
  assert.equal(blocked.diagnosisCode, 'NODE_UNREACHABLE_CLIENT_BLOCKED');

  const slow = classifyClientProbeOutcome({
    baselineOk: true,
    healthSamples: [{ ok: true, ms: 2400 }, { ok: false, ms: 4500 }, { ok: true, ms: 1900 }],
    instance: { id: 'inst-1' }
  });
  assert.equal(slow.diagnosisCode, 'CLIENT_CONNECTION_UNSTABLE_OR_SLOW');

  const proxy = classifyClientProbeOutcome({
    baselineOk: true,
    healthSamples: [{ ok: true, ms: 90 }],
    probeResult: { ok: false, httpStatus: 401, code: 'APIKEY_HEADER_MISSING' },
    instance: { id: 'inst-1' }
  });
  assert.equal(proxy.diagnosisCode, 'PROXY_STRIPPED_APIKEY_HEADER');

  const healthy = classifyClientProbeOutcome({
    baselineOk: true,
    healthSamples: [{ ok: true, ms: 80 }],
    probeResult: { ok: true, httpStatus: 200, headersReceived: { apikey: true }, socketReady: true },
    instance: { id: 'inst-1', display_name: 'hbipizza2' }
  });
  assert.equal(healthy.diagnosisCode, 'EXTERNAL_API_HEALTHY_CHECK_ERP');
});

test('runClientNetworkProbe falls back to Vercel relay when customer machine cannot reach Node', async () => {
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    if (url.includes('/manifest.webmanifest')) return new Response('{}', { status: 200 });
    if (url.includes('node.test')) throw new Error('DNS_PROBE_FINISHED_NXDOMAIN');
    if (url.includes('/api/client-diagnostic')) {
      return new Response(JSON.stringify({
        ok: true,
        trace_id: 'TRACE-RELAY-1',
        reported_via: 'vercel_relay_alpha',
        notified_support: true
      }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  const out = await runClientNetworkProbe({
    engineBaseUrl: 'https://node.test',
    fallbackRelayUrls: ['https://reconecta-zap.vercel.app/api/client-diagnostic'],
    baselineUrl: 'https://reconecta-zap.vercel.app/manifest.webmanifest',
    instance: { id: '711165fe-16c5-477e-b2e0-29048e336c73', display_name: 'hbipizza2', api_key: 'sk_inst_123456' },
    fetchImpl: fakeFetch
  });

  assert.equal(out.diagnosis.diagnosisCode, 'NODE_UNREACHABLE_CLIENT_BLOCKED');
  assert.equal(out.reportDelivery.delivered, true);
  assert.equal(out.reportDelivery.notifiedSupport, true);
  assert.equal(out.reportDelivery.via, 'vercel_relay_alpha');
  assert.ok(calls.some((c) => c.url.includes('/api/client-diagnostic')));
});

test('Vercel client-diagnostic handler validates credentials and relays Prod -> Alpha to notify Suporte via Ronaldo-Web', async () => {
  const forwardedUrls = [];
  const createRes = () => {
    const headers = {};
    let statusCode = 200;
    let payload = null;
    return {
      headers,
      get statusCode() { return statusCode; },
      get payload() { return payload; },
      setHeader(k, v) { headers[k] = v; },
      status(code) { statusCode = code; return this; },
      json(body) { payload = body; return this; },
      end() { return this; }
    };
  };

  const unauthRes = createRes();
  await handleClientDiagnosticRequest(
    { method: 'POST', headers: {}, body: { instanceId: '711165fe-16c5-477e-b2e0-29048e336c73' } },
    unauthRes
  );
  assert.equal(unauthRes.statusCode, 401);

  const okRes = createRes();
  await handleClientDiagnosticRequest(
    {
      method: 'POST',
      headers: { 'x-forwarded-for': '200.1.2.3', 'user-agent': 'ReconectaProbe' },
      body: {
        instanceId: '711165fe-16c5-477e-b2e0-29048e336c73',
        apiKey: 'sk_inst_secret_1234',
        diagnosisCode: 'NODE_UNREACHABLE_CLIENT_BLOCKED',
        clientMessage: 'Timeout na estação'
      }
    },
    okRes,
    {
      prodEngineUrl: 'https://prod.test',
      alphaEngineUrl: 'https://alpha.test',
      fetchImpl: async (url) => {
        forwardedUrls.push(url);
        if (url.startsWith('https://prod.test')) throw new Error('Prod temporarily unreachable');
        return new Response(JSON.stringify({
          ok: true,
          trace_id: 'TRACE-ALPHA-7',
          notified_support: true
        }), { status: 200 });
      }
    }
  );

  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.payload.reported_via, 'vercel_relay_alpha');
  assert.equal(okRes.payload.notified_support, true);
  assert.equal(forwardedUrls.length, 2);

  const psCmd = buildStationProbeCommand({
    engineBaseUrl: 'https://prod.test',
    fallbackRelayUrl: 'https://reconecta-zap.vercel.app/api/client-diagnostic',
    instance: { id: '711165fe-16c5-477e-b2e0-29048e336c73' },
    apiKey: 'SUA_CHAVE',
    platform: 'powershell'
  });
  assert.ok(psCmd.includes("$id='711165fe-16c5-477e-b2e0-29048e336c73'"));
  assert.ok(psCmd.includes('/message/probe/$id'));
  assert.ok(psCmd.includes('reconecta-zap.vercel.app/api/client-diagnostic'));
});
