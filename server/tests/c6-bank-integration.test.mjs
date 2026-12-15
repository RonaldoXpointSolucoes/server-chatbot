import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import express from 'express';
import { createCashReconciliationRouter } from '../src/api-gateway/cash-reconciliation.js';
import {
  C6_BANK_CONFIG_RULE_PATTERN,
  clearC6TokenCache,
  inspectCertificatePair,
  encryptC6Credentials,
  decryptC6Credentials,
  authenticateC6Mtls,
  splitIsoDateRangeIntoChunks,
  buildC6VirtualOfxText,
  fetchC6BankReports
} from '../src/api-gateway/c6-bank-client.js';
import { PDV_API_CONFIG_RULE_PATTERN } from '../../src/utils/cashPdvApiHelper.mjs';
import { parseUploadedCashFile } from '../../src/utils/cashFileParsers.mjs';

/**
 * Codificadores ASN.1 DER minimalistas em memória para gerar certificados X.509 v3 efêmeros de teste
 * usando apenas `node:crypto` nativo (zero segredos reais ou chaves estáticas em disco/repositório).
 */
function derEncodeLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derWrap(tag, contentBuf) {
  const body = Buffer.isBuffer(contentBuf) ? contentBuf : Buffer.from(contentBuf);
  return Buffer.concat([Buffer.from([tag]), derEncodeLength(body.length), body]);
}

function derSequence(...items) {
  return derWrap(0x30, Buffer.concat(items));
}

function derSet(...items) {
  return derWrap(0x31, Buffer.concat(items));
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map(Number);
  const out = [40 * parts[0] + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    if (val === 0) {
      out.push(0);
      continue;
    }
    const stack = [];
    while (val > 0) {
      stack.unshift(val & 0x7f);
      val = Math.floor(val / 128);
    }
    for (let j = 0; j < stack.length - 1; j++) {
      stack[j] |= 0x80;
    }
    out.push(...stack);
  }
  return derWrap(0x06, Buffer.from(out));
}

function derInteger(bufOrNum) {
  let b =
    typeof bufOrNum === 'number'
      ? Buffer.from([bufOrNum])
      : Buffer.isBuffer(bufOrNum)
        ? bufOrNum
        : Buffer.from(bufOrNum);
  while (b.length > 1 && b[0] === 0x00 && (b[1] & 0x80) === 0) {
    b = b.subarray(1);
  }
  if (b[0] & 0x80) {
    b = Buffer.concat([Buffer.from([0x00]), b]);
  }
  return derWrap(0x02, b);
}

function derUtf8String(str) {
  return derWrap(0x0c, Buffer.from(String(str), 'utf8'));
}

function derPrintableString(str) {
  return derWrap(0x13, Buffer.from(String(str), 'ascii'));
}

function derUtcTime(dateObj) {
  const yy = String(dateObj.getUTCFullYear() % 100).padStart(2, '0');
  const mm = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dateObj.getUTCDate()).padStart(2, '0');
  const hh = String(dateObj.getUTCHours()).padStart(2, '0');
  const mi = String(dateObj.getUTCMinutes()).padStart(2, '0');
  const ss = String(dateObj.getUTCSeconds()).padStart(2, '0');
  return derWrap(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

function derBitString(buf) {
  return derWrap(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
}

function derOctetString(buf) {
  return derWrap(0x04, buf);
}

function buildDistinguishedName({ country = 'BR', org = 'Mock Bank Test', cn = 'localhost' }) {
  return derSequence(
    derSet(derSequence(derOid('2.5.4.6'), derPrintableString(country))),
    derSet(derSequence(derOid('2.5.4.10'), derUtf8String(org))),
    derSet(derSequence(derOid('2.5.4.3'), derUtf8String(cn)))
  );
}

function derToPem(label, derBuffer) {
  const b64 = derBuffer.toString('base64');
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

function generateThrowawayX509Certificate({
  subjectCn,
  issuerCn,
  issuerPrivateKey = null,
  isCa = false,
  includeLocalhostSan = false,
  notBeforeOffsetDays = -2,
  notAfterOffsetDays = 365
}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const signingKey = issuerPrivateKey || privateKey;

  const sha256WithRsaAlg = derSequence(derOid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00]));
  const serialBytes = crypto.randomBytes(16);
  serialBytes[0] &= 0x7f;

  const now = Date.now();
  const notBefore = new Date(now + notBeforeOffsetDays * 86400 * 1000);
  const notAfter = new Date(now + notAfterOffsetDays * 86400 * 1000);

  const issuerName = buildDistinguishedName({ org: 'Throwaway Test PKI', cn: issuerCn || subjectCn });
  const subjectName = buildDistinguishedName({ org: 'Throwaway Test PKI', cn: subjectCn });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });

  const extList = [
    derSequence(
      derOid('2.5.29.19'),
      derOctetString(isCa ? derSequence(Buffer.from([0x01, 0x01, 0xff])) : derSequence())
    )
  ];

  if (includeLocalhostSan) {
    const dnsLocalhost = derWrap(0x82, Buffer.from('localhost', 'ascii'));
    const ipLoopback = derWrap(0x87, Buffer.from([127, 0, 0, 1]));
    extList.push(derSequence(derOid('2.5.29.17'), derOctetString(derSequence(dnsLocalhost, ipLoopback))));
  }

  const tbs = derSequence(
    derWrap(0xa0, derInteger(2)),
    derInteger(serialBytes),
    sha256WithRsaAlg,
    issuerName,
    derSequence(derUtcTime(notBefore), derUtcTime(notAfter)),
    subjectName,
    spkiDer,
    derWrap(0xa3, derSequence(...extList))
  );

  const signature = crypto.sign('sha256', tbs, signingKey);
  const certDer = derSequence(tbs, sha256WithRsaAlg, derBitString(signature));
  const certPem = derToPem('CERTIFICATE', certDer);
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });

  return { certPem, keyPem, publicKey, privateKey };
}

function createFakeSupabase({
  companies = [],
  tenants = [],
  tenantUsers = [],
  authUsersByToken = {},
  rules = []
} = {}) {
  let seq = 1;
  const db = {
    companies: [...companies],
    tenants: [...tenants],
    tenant_users: [...tenantUsers],
    profiles: [],
    cash_reconciliation_rules: [...rules]
  };

  const matchFilters = (row, filters) =>
    filters.every((f) => {
      const val = row?.[f.col];
      if (f.op === 'eq') return val === f.val;
      if (f.op === 'neq') return val !== f.val;
      if (f.op === 'is') return val === f.val;
      if (f.op === 'in') return Array.isArray(f.val) && f.val.includes(val);
      return true;
    });

  const makeBuilder = (tableName) => {
    const state = {
      op: 'select',
      filters: [],
      orders: [],
      limitVal: null,
      payload: null,
      singleMode: null
    };

    const exec = async () => {
      const rows = db[tableName] || [];
      if (state.op === 'select') {
        let out = rows.filter((r) => matchFilters(r, state.filters));
        if (state.limitVal !== null) out = out.slice(0, state.limitVal);
        if (state.singleMode === 'single' || state.singleMode === 'maybeSingle') {
          return { data: out[0] || null, error: null };
        }
        return { data: out, error: null };
      }

      if (state.op === 'insert') {
        const arr = Array.isArray(state.payload) ? state.payload : [state.payload];
        const inserted = arr.map((item) => {
          const rec = {
            id: item.id || `${tableName}-${seq++}`,
            created_at: item.created_at || new Date().toISOString(),
            updated_at: item.updated_at || new Date().toISOString(),
            ...item
          };
          rows.push(rec);
          return rec;
        });
        if (state.singleMode === 'single' || state.singleMode === 'maybeSingle') {
          return { data: inserted[0] || null, error: null };
        }
        return { data: inserted, error: null };
      }

      if (state.op === 'update') {
        const updated = [];
        for (let i = 0; i < rows.length; i++) {
          if (matchFilters(rows[i], state.filters)) {
            rows[i] = { ...rows[i], ...state.payload, updated_at: new Date().toISOString() };
            updated.push(rows[i]);
          }
        }
        if (state.singleMode === 'single' || state.singleMode === 'maybeSingle') {
          return { data: updated[0] || null, error: null };
        }
        return { data: updated, error: null };
      }

      return { data: null, error: null };
    };

    const builder = {
      select() { return builder; },
      insert(payload) { state.op = 'insert'; state.payload = payload; return builder; },
      update(payload) { state.op = 'update'; state.payload = payload; return builder; },
      delete() { state.op = 'delete'; return builder; },
      eq(col, val) { state.filters.push({ op: 'eq', col, val }); return builder; },
      neq(col, val) { state.filters.push({ op: 'neq', col, val }); return builder; },
      is(col, val) { state.filters.push({ op: 'is', col, val }); return builder; },
      in(col, val) { state.filters.push({ op: 'in', col, val }); return builder; },
      or() { return builder; },
      order(col, opts = {}) { state.orders.push({ col, ascending: opts.ascending !== false }); return builder; },
      limit(n) { state.limitVal = n; return builder; },
      single() { state.singleMode = 'single'; return exec(); },
      maybeSingle() { state.singleMode = 'maybeSingle'; return exec(); },
      then(resolve, reject) { return exec().then(resolve, reject); }
    };
    return builder;
  };

  return {
    db,
    auth: {
      async getUser(jwt) {
        const user = authUsersByToken[jwt];
        return user
          ? { data: { user }, error: null }
          : { data: { user: null }, error: { message: 'Invalid JWT' } };
      }
    },
    from(tableName) {
      return makeBuilder(tableName);
    }
  };
}

test('AES-256-GCM encryptC6Credentials & decryptC6Credentials protege segredos com IV de 12 bytes e AuthTag de 16 bytes', () => {
  const testSecretKey = `unit_test_vault_key_${crypto.randomUUID()}`;
  const sensitivePayload = {
    environment: 'sandbox',
    clientId: '11111111-2222-3333-4444-555555555555',
    clientSecret: `mock_secret_${crypto.randomBytes(12).toString('hex')}`,
    certPem: '---MOCK-CERT---',
    keyPem: '---MOCK-KEY---',
    paygoConfig: { token: `mock_paygo_${crypto.randomBytes(8).toString('hex')}` }
  };

  const enc1 = encryptC6Credentials(sensitivePayload, testSecretKey);
  const enc2 = encryptC6Credentials(sensitivePayload, testSecretKey);

  assert.ok(enc1.startsWith('C6ENCv1:'));
  assert.notEqual(enc1, enc2, 'IV aleatório de 12 bytes deve produzir ciphertexts distintos a cada gravação');
  assert.equal(enc1.includes(sensitivePayload.clientSecret), false);
  assert.equal(enc1.includes(sensitivePayload.paygoConfig.token), false);

  const [ivB64, tagB64] = enc1.slice('C6ENCv1:'.length).split(':');
  assert.equal(Buffer.from(ivB64, 'base64').length, 12);
  assert.equal(Buffer.from(tagB64, 'base64').length, 16);

  const dec = decryptC6Credentials(enc1, testSecretKey);
  assert.deepEqual(dec, sensitivePayload);

  // Chave incorreta ou adulteração de AuthTag deve falhar imediatamente
  assert.throws(() => decryptC6Credentials(enc1, 'wrong-key-123'), /unable to authenticate|Unsupported state|autentica/i);

  const parts = enc1.split(':');
  const tamperedTag = Buffer.from(tagB64, 'base64');
  tamperedTag[0] ^= 0xff;
  const tamperedEnvelope = `${parts[0]}:${parts[1]}:${tamperedTag.toString('base64')}:${parts[3]}`;
  assert.throws(() => decryptC6Credentials(tamperedEnvelope, testSecretKey));
});

test('inspectCertificatePair valida par X.509 + chave privada, extrai CNPJ/ambiente e rejeita chaves trocadas sem erro BigInt', () => {
  const sandboxPair = generateThrowawayX509Certificate({
    subjectCn: 'LOJAEXEMPLO39768487000192-baas-api-sandbox.c6bank.info',
    issuerCn: 'baas-api-sandbox.c6bank.info Test Issuing CA'
  });

  const prodPair = generateThrowawayX509Certificate({
    subjectCn: 'LOJAPROD11222333000181-baas-api.c6bank.info',
    issuerCn: 'baas-api.c6bank.info Issuing CA'
  });

  const infoSandbox = inspectCertificatePair(sandboxPair.certPem, sandboxPair.keyPem);
  assert.equal(infoSandbox.detectedEnvironment, 'sandbox');
  assert.equal(infoSandbox.embeddedCnpj, '39768487000192');
  assert.equal(infoSandbox.modulusLength, 2048);
  assert.equal(infoSandbox.isExpired, false);
  assert.doesNotThrow(() => JSON.stringify(infoSandbox), 'Não pode conter BigInt que quebre JSON.stringify');

  const infoProd = inspectCertificatePair(prodPair.certPem, prodPair.keyPem);
  assert.equal(infoProd.detectedEnvironment, 'production');
  assert.equal(infoProd.embeddedCnpj, '11222333000181');

  // Certificado A com chave privada B -> erro explícito
  assert.throws(
    () => inspectCertificatePair(sandboxPair.certPem, prodPair.keyPem),
    /não pertencem ao mesmo par criptográfico/i
  );
});

test('splitIsoDateRangeIntoChunks e buildC6VirtualOfxText geram OFX Banco 336 válido para parseUploadedCashFile', async () => {
  const chunks = splitIsoDateRangeIntoChunks('2026-06-01', '2026-08-05', 28);
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks[0], { startDate: '2026-06-01', endDate: '2026-06-29' });
  assert.deepEqual(chunks[1], { startDate: '2026-06-30', endDate: '2026-07-28' });
  assert.deepEqual(chunks[2], { startDate: '2026-07-29', endDate: '2026-08-05' });

  const { virtualOfxText, detectedStatementChargebacks } = buildC6VirtualOfxText({
    startDate: '2026-07-01',
    endDate: '2026-07-02',
    accountId: '00012345-6',
    cnpj: '39768487000192',
    statementEntries: [
      {
        id: 'STMT_PIX_001',
        end_to_end_id: 'E33600000202607011830ABC',
        date: '2026-07-01',
        time: '18:30:10',
        type: 'CREDIT',
        amount: 89.9,
        title: 'PIX RECEBIDO DE JOAO SILVA'
      },
      {
        id: 'STMT_PAYGO_002',
        date: '2026-07-02',
        type: 'C',
        amount: '1450.55',
        description: 'LIQUIDACAO ADQUIRENCIA C6 PAY PAYGO CREDITO'
      },
      {
        id: 'STMT_CB_003',
        date: '2026-07-02',
        type: 'DEBIT',
        amount: 55.0,
        description: 'AJUSTE A DEBITO CHARGEBACK CARTAO'
      }
    ],
    pixItems: [
      // Duplicado por endToEndId com STMT_PIX_001 -> não deve duplicar no OFX!
      {
        endToEndId: 'E33600000202607011830ABC',
        txid: 'TX001',
        valor: '89.90',
        horario: '2026-07-01T21:30:10.000Z',
        pagador: { nome: 'JOAO SILVA' }
      },
      // Novo PIX + Devolução PIX ainda não listados no statement
      {
        endToEndId: 'E33600000202607012200XYZ',
        txid: 'TX002',
        valor: '120.00',
        horario: '2026-07-01T22:00:00.000Z',
        pagador: { nome: 'MARIA SOUZA' },
        devolucoes: [
          {
            id: 'DEV01',
            rtrId: 'D33600000202607020100RET',
            valor: '120.00',
            horario: { liquidacao: '2026-07-02T13:10:00.000Z' },
            status: 'DEVOLVIDO'
          }
        ]
      }
    ]
  });

  assert.ok(virtualOfxText.includes('<BANKID>336'));
  assert.ok(virtualOfxText.includes('<ORG>BANCO C6 S.A.'));
  assert.equal(detectedStatementChargebacks.length, 1);
  assert.equal(detectedStatementChargebacks[0].amountCents, 5500);

  const parsed = await parseUploadedCashFile({
    fileName: 'C6Bank_API_Extrato_2026-07-01_a_2026-07-02.ofx',
    textContent: virtualOfxText
  });

  assert.equal(parsed.status, 'ok');
  assert.equal(parsed.fileType, 'extrato_ofx');
  assert.equal(parsed.summary.bankKey, 'banco_336');
  assert.equal(parsed.summary.bankLabel, 'Banco C6');
  assert.equal(parsed.summary.acctLast4, '3456');
  // 3 do statement + 1 PIX novo + 1 Devolução PIX = 5 linhas (PIX duplicado ignorado)
  assert.equal(parsed.rows.length, 5);

  const paygoRow = parsed.rows.find((r) => r.fitid === 'STMT_PAYGO_002');
  assert.equal(paygoRow.amountCents, 145055);
  assert.equal(paygoRow.isCredit, true);
  assert.equal(paygoRow.ofxClass, 'liquidacao_maquininha');

  const devRow = parsed.rows.find((r) => r.fitid === 'D33600000202607020100RET');
  assert.equal(devRow.amountCents, -12000);
  assert.equal(devRow.isCredit, false);
  assert.equal(devRow.trnType, 'DEBIT');
});

test('Rotas Express /c6/config, /c6/test e /c6/sync: mTLS real local, isolamento multi-tenant, redação total de segredos e paginação <=29d', async (t) => {
  clearC6TokenCache();

  const prevC6Secret = process.env.C6_CREDENTIALS_SECRET;
  const prevViteGlobal = process.env.VITE_EVOLUTION_GLOBAL_API_KEY;
  process.env.C6_CREDENTIALS_SECRET = `test_c6_vault_${crypto.randomUUID()}`;
  process.env.VITE_EVOLUTION_GLOBAL_API_KEY = 'public_vite_key_must_never_authenticate';
  t.after(() => {
    clearC6TokenCache();
    if (prevC6Secret === undefined) delete process.env.C6_CREDENTIALS_SECRET;
    else process.env.C6_CREDENTIALS_SECRET = prevC6Secret;
    if (prevViteGlobal === undefined) delete process.env.VITE_EVOLUTION_GLOBAL_API_KEY;
    else process.env.VITE_EVOLUTION_GLOBAL_API_KEY = prevViteGlobal;
  });

  // 1. PKI efêmera em memória para servidor mTLS real (CA + Server + Client)
  const testCa = generateThrowawayX509Certificate({
    subjectCn: 'baas-api-sandbox.c6bank.info Ephemeral Root CA',
    isCa: true
  });
  const serverCert = generateThrowawayX509Certificate({
    subjectCn: 'localhost',
    issuerCn: 'baas-api-sandbox.c6bank.info Ephemeral Root CA',
    issuerPrivateKey: testCa.privateKey,
    includeLocalhostSan: true
  });
  const clientCert = generateThrowawayX509Certificate({
    subjectCn: 'BURGUERPLUS39768487000192-baas-api-sandbox.c6bank.info',
    issuerCn: 'baas-api-sandbox.c6bank.info Ephemeral Root CA',
    issuerPrivateKey: testCa.privateKey
  });

  const expectedClientId = crypto.randomUUID();
  const expectedClientSecret = `ephemeral_secret_${crypto.randomBytes(16).toString('hex')}`;
  const expectedPaygoToken = `ephemeral_paygo_${crypto.randomBytes(12).toString('hex')}`;
  const issuedAccessToken = `c6_opaque_token_${crypto.randomBytes(24).toString('hex')}`;

  let authCallsCount = 0;
  let statementWindowsSeen = [];
  let simulateC6PayForbidden = false;

  // 2. Mock HTTPS mTLS Upstream C6 BaaS (exige certificado cliente assinado pela CA!)
  const c6MtlsServer = https.createServer(
    {
      key: serverCert.keyPem,
      cert: serverCert.certPem,
      ca: testCa.certPem,
      requestCert: true,
      rejectUnauthorized: true
    },
    (req, res) => {
      if (!req.socket.authorized) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'mtls_client_cert_required' }));
        return;
      }

      const parsedUrl = new URL(req.url, 'https://localhost');

      if (req.method === 'POST' && parsedUrl.pathname === '/v1/auth') {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          authCallsCount += 1;
          const params = new URLSearchParams(body);
          if (
            params.get('grant_type') === 'client_credentials' &&
            params.get('client_id') === expectedClientId &&
            params.get('client_secret') === expectedClientSecret
          ) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                access_token: issuedAccessToken,
                expires_in: 600,
                token_type: 'Bearer',
                scope: 'statement.read balance.read pix.read cob.read receivable.read'
              })
            );
          } else {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid_client', error_description: 'Client credentials invalid' }));
          }
        });
        return;
      }

      if (req.headers['authorization'] !== `Bearer ${issuedAccessToken}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid_token' }));
        return;
      }

      if (req.method === 'GET' && parsedUrl.pathname === '/v1/statement') {
        const s = parsedUrl.searchParams.get('start_date') || '';
        const e = parsedUrl.searchParams.get('end_date') || '';
        const spanDays = Math.round((Date.parse(`${e}T12:00:00Z`) - Date.parse(`${s}T12:00:00Z`)) / 86400000);
        if (spanDays > 30) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'O intervalo entre as datas não pode exceder 30 dias.' }));
          return;
        }
        statementWindowsSeen.push({ s, e });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            page: 1,
            last_page: 1,
            entries: [
              {
                id: `ST_${s}_1`,
                date: s,
                time: '14:10:00',
                type: 'CREDIT',
                amount: 250.0,
                title: 'LIQUIDACAO C6 PAY PAYGO'
              }
            ]
          })
        );
        return;
      }

      if (req.method === 'GET' && parsedUrl.pathname === '/v2/pix/pix') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            parametros: { paginacao: { paginaAtual: 0, itensPorPagina: 100, quantidadeDePaginas: 1 } },
            pix: [
              {
                endToEndId: 'E33620260701PIX001',
                txid: 'PEDIDO123',
                valor: '75.50',
                horario: '2026-07-01T19:00:00.000Z',
                pagador: { nome: 'CLIENTE GASTROFOOD' },
                devolucoes: []
              }
            ]
          })
        );
        return;
      }

      if (
        req.method === 'GET' &&
        (parsedUrl.pathname === '/v1/c6pay/statement/transactions' ||
          parsedUrl.pathname === '/v1/c6pay/statement/receivables')
      ) {
        if (!parsedUrl.searchParams.get('page')) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'page parameter is mandatory' }));
          return;
        }
        if (simulateC6PayForbidden) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'access_denied' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (parsedUrl.pathname.endsWith('/transactions')) {
          res.end(
            JSON.stringify({
              page: 1,
              last_page: 1,
              items: 1,
              content: [
                {
                  id: 'C6PAY_TX_1',
                  transaction_date: '2026-07-01',
                  transaction_hour: '20:15:00',
                  payment_type: 'CREDIT',
                  brand_name: 'VISA',
                  gross_amount: 100.0,
                  mdr: 2.5,
                  net_amount: 97.5,
                  nsu: '123456',
                  authorization_code: 'AUT789',
                  terminal_id: 'POS01',
                  expected_date: '2026-07-02',
                  status: 'APROVADA'
                }
              ]
            })
          );
        } else {
          res.end(JSON.stringify({ page: 1, last_page: 0, items: 0, content: [] }));
        }
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
    }
  );

  // 3. Mock HTTP PayGo EDI V2 Server
  const paygoMockServer = http.createServer((req, res) => {
    if (req.headers['authorization'] !== `Bearer ${expectedPaygoToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized_paygo' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        'c6-pay': {
          sales: [
            {
              id: 'EDI_SALE_2',
              'authorization-code': '654321',
              tid: 'TID_EDI_2',
              nsu: '998877',
              'terminal-id': 'POS01',
              'brand-name': 'MASTER',
              'transaction-date': '2026-07-01',
              'transaction-hour': '21:10:00',
              'payment-type': 'DEBIT',
              'amount-signal': '+',
              'gross-amount': 152.5,
              'net-amount': 150.0,
              mdr: 2.5,
              'expected-date': '2026-07-02'
            }
          ],
          settlements: {
            sales: [],
            refunds: [],
            chargebacks: [
              {
                id: 'EDI_CB_1',
                'authorization-code': '111222',
                tid: 'TID_CB_1',
                nsu: '554433',
                'brand-name': 'VISA',
                'chargeback-solicitation-date': '2026-07-02',
                'payment-type': 'CREDIT',
                'amount-signal': '-',
                'gross-amount': 80.0,
                'net-amount': 78.0,
                mdr: 2.0,
                'settlement-date': '2026-07-03'
              }
            ],
            adjusts: []
          }
        },
        page: 1,
        'last-page': 1
      })
    );
  });

  await new Promise((resolve) => c6MtlsServer.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => paygoMockServer.listen(0, '127.0.0.1', resolve));

  const c6BaseUrl = `https://127.0.0.1:${c6MtlsServer.address().port}`;
  const paygoBaseUrl = `http://127.0.0.1:${paygoMockServer.address().port}`;

  // 4. Express App com fakeSupabase e injeção de CA efêmera
  const tenantA = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const tenantB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  const apiKeyA = 'xpt_cash_live_c6_tenant_a';
  const apiKeyB = 'xpt_cash_live_c6_tenant_b';

  const fakeSb = createFakeSupabase({
    companies: [
      { id: tenantA, name: 'Loja A', email: 'dono@lojaa.com', settings: { cnpj: '39.768.487/0001-92' } },
      { id: tenantB, name: 'Loja B', email: 'dono@lojab.com', settings: { cnpj: '11.222.333/0001-81' } }
    ],
    authUsersByToken: {
      jwt_user_a: { id: 'ua', email: 'dono@lojaa.com' },
      jwt_user_b: { id: 'ub', email: 'dono@lojab.com' }
    },
    rules: [
      {
        id: 'rule-pdv-a',
        tenant_id: tenantA,
        rule_type: 'engine_setting',
        pattern: PDV_API_CONFIG_RULE_PATTERN,
        target_value: JSON.stringify({ enabled: true, key: apiKeyA }),
        is_active: true
      },
      {
        id: 'rule-pdv-b',
        tenant_id: tenantB,
        rule_type: 'engine_setting',
        pattern: PDV_API_CONFIG_RULE_PATTERN,
        target_value: JSON.stringify({ enabled: true, key: apiKeyB }),
        is_active: true
      }
    ]
  });

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(
    '/api/v1/cash-reconciliation',
    createCashReconciliationRouter({
      supabaseClient: fakeSb,
      c6ClientOptions: {
        baseUrlOverride: c6BaseUrl,
        paygoBaseUrlOverride: paygoBaseUrl,
        ca: testCa.certPem,
        rejectUnauthorized: true
      }
    })
  );
  const appServer = http.createServer(app);
  appServer.keepAliveTimeout = 1;
  await new Promise((resolve) => appServer.listen(0, '127.0.0.1', resolve));

  t.after(async () => {
    appServer.closeAllConnections();
    c6MtlsServer.closeAllConnections();
    paygoMockServer.closeAllConnections();
    await Promise.all([
      new Promise((resolve) => appServer.close(resolve)),
      new Promise((resolve) => c6MtlsServer.close(resolve)),
      new Promise((resolve) => paygoMockServer.close(resolve))
    ]);
  });

  const baseUrl = `http://127.0.0.1:${appServer.address().port}/api/v1/cash-reconciliation/c6`;

  // 5. Testes de segurança e isolamento multi-tenant
  const unauthRes = await fetch(`${baseUrl}/config?tenantId=${tenantA}`);
  assert.equal(unauthRes.status, 401);

  const viteKeyRes = await fetch(`${baseUrl}/config?tenantId=${tenantA}`, {
    headers: { 'x-api-key': 'public_vite_key_must_never_authenticate' }
  });
  assert.equal(viteKeyRes.status, 401);

  const crossJwtRes = await fetch(`${baseUrl}/config?tenantId=${tenantA}`, {
    headers: { Authorization: 'Bearer jwt_user_b' }
  });
  assert.equal(crossJwtRes.status, 403);

  const crossKeyRes = await fetch(`${baseUrl}/config?tenantId=${tenantA}`, {
    headers: { 'x-api-key': apiKeyB }
  });
  assert.equal(crossKeyRes.status, 403);

  // 6. POST /c6/config grava criptografado e NUNCA vaza segredos
  const saveRes = await fetch(`${baseUrl}/config`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer jwt_user_a'
    },
    body: JSON.stringify({
      tenantId: tenantA,
      environment: 'sandbox',
      clientId: expectedClientId,
      clientSecret: expectedClientSecret,
      certPem: clientCert.certPem,
      keyPem: clientCert.keyPem,
      accountId: '00011122-3',
      paygoConfig: {
        environment: 'sandbox',
        token: expectedPaygoToken
      }
    })
  });
  assert.equal(saveRes.status, 200);
  const saveRawText = await saveRes.text();
  assert.equal(saveRawText.includes(expectedClientSecret), false, 'ClientSecret jamais pode aparecer na resposta');
  assert.equal(saveRawText.includes('PRIVATE KEY'), false, 'Chave privada jamais pode aparecer na resposta');
  assert.equal(saveRawText.includes('BEGIN CERTIFICATE'), false, 'PEM bruto não deve vazar na resposta');
  assert.equal(saveRawText.includes(expectedPaygoToken), false, 'Token PayGo jamais pode aparecer na resposta');

  const saveJson = JSON.parse(saveRawText);
  assert.equal(saveJson.ok, true);
  assert.equal(saveJson.config.configured, true);
  assert.equal(saveJson.config.hasClientSecret, true);
  assert.equal(saveJson.config.hasCertificate, true);
  assert.equal(saveJson.config.hasPaygoToken, true);
  assert.equal(saveJson.config.cnpj, '39768487000192');
  assert.equal(saveJson.config.certInfo.detectedEnvironment, 'sandbox');

  // Confirma que no banco cash_reconciliation_rules o valor está cifrado em AES-256-GCM
  const savedRule = fakeSb.db.cash_reconciliation_rules.find(
    (r) => r.tenant_id === tenantA && r.pattern === C6_BANK_CONFIG_RULE_PATTERN
  );
  assert.ok(savedRule);
  assert.ok(savedRule.target_value.startsWith('C6ENCv1:'));
  assert.equal(savedRule.target_value.includes(expectedClientSecret), false);
  assert.equal(savedRule.target_value.includes('PRIVATE KEY'), false);

  // 7. Partial update (altera accountId sem reenviar .crt / .key / clientSecret)
  const partialRes = await fetch(`${baseUrl}/config`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer jwt_user_a'
    },
    body: JSON.stringify({
      tenantId: tenantA,
      accountId: '99988877-6'
    })
  });
  assert.equal(partialRes.status, 200);
  const partialJson = await partialRes.json();
  assert.equal(partialJson.config.configured, true);
  assert.equal(partialJson.config.hasClientSecret, true);
  assert.equal(partialJson.config.hasCertificate, true);
  assert.equal(partialJson.config.accountId, '99988877-6');

  // GET /c6/config confirma leitura redigida e Tenant B continua desconfigurado
  const getARes = await fetch(`${baseUrl}/config?tenantId=${tenantA}`, {
    headers: { Authorization: 'Bearer jwt_user_a' }
  });
  assert.equal(getARes.status, 200);
  const getARaw = await getARes.text();
  assert.equal(getARaw.includes(expectedClientSecret), false);
  assert.equal(JSON.parse(getARaw).config.accountId, '99988877-6');

  const getBRes = await fetch(`${baseUrl}/config?tenantId=${tenantB}`, {
    headers: { Authorization: 'Bearer jwt_user_b' }
  });
  assert.equal(getBRes.status, 200);
  assert.equal((await getBRes.json()).config.configured, false);

  // 8. POST /c6/test executa os 6 passos de homologação usando as credenciais cifradas salvas
  const testRes = await fetch(`${baseUrl}/test`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer jwt_user_a'
    },
    body: JSON.stringify({ tenantId: tenantA })
  });
  assert.equal(testRes.status, 200);
  const testJson = await testRes.json();
  assert.equal(testJson.ok, true);
  assert.equal(testJson.steps.certCheck.ok, true);
  assert.equal(testJson.steps.mtlsHandshake.ok, true);
  assert.equal(testJson.steps.oauthToken.ok, true);
  assert.equal(testJson.steps.statementEndpoint.ok, true);
  assert.equal(testJson.steps.pixEndpoint.ok, true);
  assert.equal(testJson.steps.c6PayEndpoint.ok, true);

  // 9. POST /c6/sync para janela de 40 dias (>30d) fatia em 2 janelas, usa cache OAuth2 e consolida OFX + C6Pay + Chargebacks
  statementWindowsSeen = [];
  const authBeforeSync = authCallsCount;

  const sync1Res = await fetch(`${baseUrl}/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKeyA
    },
    body: JSON.stringify({
      tenantId: tenantA,
      startDate: '2026-07-01',
      endDate: '2026-08-09'
    })
  });
  assert.equal(sync1Res.status, 200);
  const sync1Json = await sync1Res.json();
  assert.equal(sync1Json.ok, true);
  assert.equal(statementWindowsSeen.length, 2, 'Janela de 40 dias deve ser fatiada em 2 requisições <= 29 dias');
  assert.equal(authCallsCount, authBeforeSync, 'Deve reaproveitar token OAuth2 em cache antes de expirar');
  assert.equal(sync1Json.files.length, 2, 'Deve retornar extrato_ofx + adquirente_c6pay');
  assert.equal(sync1Json.files[0].fileType, 'extrato_ofx');
  assert.equal(sync1Json.files[1].fileType, 'adquirente_c6pay');
  assert.ok(sync1Json.chargebacks.some((cb) => cb.id === 'EDI_CB_1' && cb.amountCents === 8000));

  // 10. Degradação graciosa: se escopo C6 Pay retornar 403, sync não quebra e entrega Extrato OFX normalmente
  simulateC6PayForbidden = true;
  const syncGracefulRes = await fetch(`${baseUrl}/sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer jwt_user_a'
    },
    body: JSON.stringify({
      tenantId: tenantA,
      startDate: '2026-07-01',
      endDate: '2026-07-02',
      paygoConfig: { clear: true }
    })
  });
  assert.equal(syncGracefulRes.status, 200);
  const syncGracefulJson = await syncGracefulRes.json();
  assert.equal(syncGracefulJson.ok, true);
  assert.equal(syncGracefulJson.moduleStatuses.statement.ok, true);
  assert.equal(syncGracefulJson.moduleStatuses.c6PayTransactions.ok, false);
  assert.equal(syncGracefulJson.moduleStatuses.c6PayTransactions.httpStatus, 403);
  assert.equal(syncGracefulJson.files[0].fileType, 'extrato_ofx');

  // 11. Chamada direta de authenticateC6Mtls e fetchC6BankReports (usada pelo homologador live)
  simulateC6PayForbidden = false;
  const directAuth = await authenticateC6Mtls({
    environment: 'sandbox',
    clientId: expectedClientId,
    clientSecret: expectedClientSecret,
    certPem: clientCert.certPem,
    keyPem: clientCert.keyPem,
    baseUrlOverride: c6BaseUrl,
    ca: testCa.certPem,
    rejectUnauthorized: true
  });
  assert.equal(directAuth.cached, true);
  assert.equal(directAuth.accessToken, issuedAccessToken);

  const directReports = await fetchC6BankReports({
    environment: 'sandbox',
    clientId: expectedClientId,
    clientSecret: expectedClientSecret,
    certPem: clientCert.certPem,
    keyPem: clientCert.keyPem,
    startDate: '2026-07-01',
    endDate: '2026-07-02',
    baseUrlOverride: c6BaseUrl,
    ca: testCa.certPem,
    rejectUnauthorized: true
  });
  assert.equal(directReports.ok, true);
  assert.equal(directReports.files.length, 2);
});
