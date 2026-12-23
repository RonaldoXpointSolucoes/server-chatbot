import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import {
  GASTROFOOD_STOREFRONT_FALLBACK_CPF,
  GASTROFOOD_STOREFRONT_FALLBACK_EMAIL,
  GLOBAL_ZERO_CPF_GUARDRAIL,
  isValidCpf,
  buildGastrofoodPixPayload,
  classifyGastrofoodPixError,
  computePixEmvCrc16,
  verifyPixEmvCrc16,
  sanitizePixEmvPayload,
  parsePixEmvMetadata,
  normalizeStaticPixKey,
  buildStaticPixBrCode
} from '../src/automation-worker/pix-payment-helper.js';

import {
  normalizeUrlsInText,
  extractUrlsFromText,
  ensureResilientUrlInfo
} from '../src/flow-runtime/url-helper.js';

import {
  createPixPaymentLink,
  getPublicPixChargeByCode,
  markPixPaymentLinksPaid,
  clearPixPaymentLinkCache,
  buildPixPaymentLinksMigrationSql
} from '../src/pix/pix-link-service.js';

import { createPixPublicRouter } from '../src/api-gateway/pix-public.js';
import { buildCustomerProfilePromptSection } from '../src/automation-worker/contact-profile-memory.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Maria Aparecida's exact C6 Bank Dynamic Pix EMV payload from incident #14453 (R$ 136,00)
const MARIA_C6_EMV =
  '00020101021226990014br.gov.bcb.pix2577qrcode.c6pix.com/qrs2/v2/02kRI98pxfnmS44Tq3MhfECCWE5AVWFoiXvEu92XfMl8dtkTIacd5204000053039865406136.005802BR5925LOCASERV MARKETING E SERV6015Taboao da Serra62070503***63041814';

test('Maria C6 EMV CRC16 proof & url-helper wire anti-corruption (no https:// injection, heals accidental https:// prefix)', () => {
  // 1. Original GastroFood C6 EMV has exact CRC16-CCITT = 1814
  assert.equal(computePixEmvCrc16(MARIA_C6_EMV.slice(0, -4)), '1814');
  assert.equal(verifyPixEmvCrc16(MARIA_C6_EMV), true);

  // 2. Historical bug proof: prepending https:// corrupts CRC16 to 1FE2 != 1814
  const corruptedOnWire = `https://${MARIA_C6_EMV}`;
  assert.equal(computePixEmvCrc16(corruptedOnWire.slice(0, -4)), '1FE2');
  assert.equal(verifyPixEmvCrc16(corruptedOnWire), false);

  // 3. normalizeUrlsInText preserves Maria's EMV 100% byte-for-byte
  const normalizedPure = normalizeUrlsInText(MARIA_C6_EMV);
  assert.equal(normalizedPure.startsWith('https://'), false);
  assert.equal(normalizedPure, MARIA_C6_EMV);
  assert.equal(verifyPixEmvCrc16(normalizedPure), true);

  // 4. Accidental https:// or http:// in front of 000201...63041814 is healed back to valid 000201...63041814
  assert.equal(normalizeUrlsInText(`https://${MARIA_C6_EMV}`), MARIA_C6_EMV);
  assert.equal(normalizeUrlsInText(`http://${MARIA_C6_EMV}`), MARIA_C6_EMV);

  // 5. Mixed message: real URLs get https:// while EMV stays 100% intact
  const mixedText = `Código Pix:\n${MARIA_C6_EMV}\nLink rápido: chat-boot-theta.vercel.app/pix/Ab3Kp9Qx7M.`;
  const normalizedMixed = normalizeUrlsInText(mixedText);
  assert.ok(normalizedMixed.includes(`\n${MARIA_C6_EMV}\n`));
  assert.ok(normalizedMixed.includes('https://chat-boot-theta.vercel.app/pix/Ab3Kp9Qx7M.'));

  // 6. extractUrlsFromText completely ignores EMV payloads (never generates fake c6pix.com link preview)
  assert.deepEqual(extractUrlsFromText(MARIA_C6_EMV), []);
  assert.deepEqual(extractUrlsFromText(`https://${MARIA_C6_EMV}`), []);
  assert.deepEqual(extractUrlsFromText(mixedText), ['https://chat-boot-theta.vercel.app/pix/Ab3Kp9Qx7M']);

  // 7. sanitizePixEmvPayload & parsePixEmvMetadata
  assert.equal(sanitizePixEmvPayload(`  \`\`\`\nhttps://${MARIA_C6_EMV}\n\`\`\`  `), MARIA_C6_EMV);
  assert.equal(sanitizePixEmvPayload(`${MARIA_C6_EMV.slice(0, -4)}FFFF`), '');

  const meta = parsePixEmvMetadata(MARIA_C6_EMV);
  assert.equal(meta.valid, true);
  assert.equal(meta.crcValid, true);
  assert.equal(meta.isDynamic, true);
  assert.equal(meta.pointOfInitiation, '12');
  assert.equal(meta.merchantName, 'LOCASERV MARKETING E SERV');
  assert.equal(meta.merchantCity, 'Taboao da Serra');
  assert.equal(meta.amount, 136);
  assert.equal(meta.txid, '***');
});

test('Zero-CPF buildGastrofoodPixPayload matches official GastroFood storefront fallback (28227828060)', () => {
  assert.equal(isValidCpf(GASTROFOOD_STOREFRONT_FALLBACK_CPF), true);
  assert.equal(GASTROFOOD_STOREFRONT_FALLBACK_CPF, '28227828060');

  const built = buildGastrofoodPixPayload({
    idPedido: 'CBDBC361-7BD1-4248-91EA-30C084D2F0F7',
    storeId: '6D0187D9-E905-4479-AB15-B908F0222607',
    transactionAmount: 136,
    contactInfo: {
      name: 'Maria Aparecida',
      phone: '5511981471016',
      document_number: null
    }
  });

  assert.equal(built.ready, true);
  assert.equal(built.precisa_cpf, false);
  assert.equal(built.usedFallbackDocument, true);
  assert.equal(built.cpfDigits, '28227828060');
  assert.equal(built.docType, 'CPF');
  assert.deepEqual(built.bodyObj, {
    APaymentData: {
      transaction_amount: 136,
      description: 'Pagamento Cardapio Digital',
      payment_method_id: 'pix',
      payer: {
        first_name: 'Maria',
        last_name: 'Aparecida',
        email: GASTROFOOD_STOREFRONT_FALLBACK_EMAIL,
        identification: {
          type: 'CPF',
          number: '28227828060'
        }
      }
    },
    AIdEstab: '6D0187D9-E905-4479-AB15-B908F0222607',
    AIdPedido: 'CBDBC361-7BD1-4248-91EA-30C084D2F0F7'
  });

  const classified = classifyGastrofoodPixError(400, '{"message":"payer.identification invalid"}');
  assert.equal(classified.precisa_cpf, false);
  assert.doesNotMatch(classified.erro, /peça o cpf|solicite o cpf/i);
});

test('buildStaticPixBrCode generates 100% BCB-compliant Static EMV with valid CRC16 for CNPJ, CPF, Phone, Email and EVP', () => {
  const cases = [
    {
      label: 'CNPJ (Burguer Plus / Locaserv)',
      pixKey: '59.075.836/0001-06',
      expectedType: 'CNPJ',
      expectedEmvKey: '59075836000106',
      expectedFormatted: '59.075.836/0001-06',
      expectedRawCopy: '59075836000106'
    },
    {
      label: 'CPF',
      pixKey: '529.982.247-25',
      expectedType: 'CPF',
      expectedEmvKey: '52998224725',
      expectedFormatted: '529.982.247-25',
      expectedRawCopy: '52998224725'
    },
    {
      label: 'Phone',
      pixKey: '(11) 97256-7384',
      expectedType: 'TELEFONE',
      expectedEmvKey: '+5511972567384',
      expectedFormatted: '(11) 97256-7384',
      expectedRawCopy: '11972567384'
    },
    {
      label: 'Email',
      pixKey: 'Financeiro@BurguerPlus.com.br',
      expectedType: 'EMAIL',
      expectedEmvKey: 'financeiro@burguerplus.com.br',
      expectedFormatted: 'financeiro@burguerplus.com.br',
      expectedRawCopy: 'financeiro@burguerplus.com.br'
    },
    {
      label: 'EVP (Random UUID)',
      pixKey: '123E4567-E89B-12D3-A456-426614174000',
      expectedType: 'ALEATORIA',
      expectedEmvKey: '123e4567-e89b-12d3-a456-426614174000',
      expectedFormatted: '123e4567-e89b-12d3-a456-426614174000',
      expectedRawCopy: '123e4567-e89b-12d3-a456-426614174000'
    }
  ];

  for (const c of cases) {
    const norm = normalizeStaticPixKey(c.pixKey);
    assert.equal(norm.valid, true, `Expected valid key for ${c.label}`);
    assert.equal(norm.keyType, c.expectedType);
    assert.equal(norm.key, c.expectedEmvKey);
    assert.equal(norm.formatted, c.expectedFormatted);
    assert.equal(norm.rawForCopy, c.expectedRawCopy);

    const brcode = buildStaticPixBrCode({
      pixKey: c.pixKey,
      amount: 136.0,
      merchantName: 'Locaserv Marketing e Serviços Ltda',
      merchantCity: 'Taboão da Serra'
    });

    assert.ok(brcode.startsWith('00020101021126'), `Static POI 010211 missing for ${c.label}`);
    assert.ok(brcode.includes('5204000053039865406136.005802BR'), `Amount/Country tags invalid for ${c.label}`);
    assert.ok(brcode.includes('5925LOCASERV MARKETING E SERV'), `NFD max-25 merchantName invalid for ${c.label}`);
    assert.ok(brcode.includes('6015TABOAO DA SERRA'), `NFD max-15 merchantCity invalid for ${c.label}`);
    assert.ok(brcode.includes('62070503***6304'), `Mandatory 62070503*** tag missing for ${c.label}`);
    assert.equal(verifyPixEmvCrc16(brcode), true, `CRC16 verification failed for ${c.label}`);

    // Also ensure url-helper never mutates static EMV
    assert.equal(normalizeUrlsInText(brcode), brcode);
    assert.deepEqual(extractUrlsFromText(brcode), []);

    const parsed = parsePixEmvMetadata(brcode);
    assert.equal(parsed.isDynamic, false);
    assert.equal(parsed.amount, 136);
    assert.equal(parsed.pixKey, c.expectedEmvKey);
  }
});

test('pix-link-service: 10-char Base62 shortCode, QR Data URL, NEVER leaks settings.cnpj, static fallback, rich WhatsApp preview & public HTTP endpoint', async () => {
  clearPixPaymentLinkCache();

  // 1. Dynamic EMV WITH settings.cnpj set (39768487000192) and NO chave_pix: MUST NEVER leak settings.cnpj!
  const noStaticKeyRes = await createPixPaymentLink({
    tenantId: '9057ca36-0b29-4fe5-89fb-be5e13387030',
    conversationId: '403a7d0e-0c89-4483-a9ef-16a5119e2baa',
    orderId: 'CBDBC361-7BD1-4248-91EA-30C084D2F0F7',
    orderNumber: '14453',
    amount: 136,
    dynamicEmvPayload: MARIA_C6_EMV,
    companyName: 'Burguer Plus',
    companySettings: {
      cnpj: '39768487000192', // MUST NEVER BE USED AS PIX KEY!
      corporateName: 'BURGUER PLUS HAMBURGUERIA LTDA'
    },
    storeWhatsapp: '5511943216659',
    env: {},
    supabaseClient: null
  });

  assert.equal(noStaticKeyRes.ok, true);
  assert.match(noStaticKeyRes.shortCode, /^[A-Za-z0-9]{10}$/);
  assert.equal(noStaticKeyRes.publicUrl, `https://chat-boot-theta.vercel.app/pix/${noStaticKeyRes.shortCode}`);
  assert.equal(noStaticKeyRes.charge.staticPixKey, null);
  assert.equal(noStaticKeyRes.charge.staticPixKeyRaw, null);
  assert.equal(noStaticKeyRes.charge.staticPixKeyType, null);
  assert.equal(noStaticKeyRes.charge.staticEmvPayload, null);
  assert.equal(noStaticKeyRes.charge.beneficiaryName, 'LOCASERV MARKETING E SERV');
  assert.equal(noStaticKeyRes.charge.pixMode, 'dynamic');
  assert.equal(noStaticKeyRes.charge.emvPayload, MARIA_C6_EMV);
  assert.equal(noStaticKeyRes.charge.emvCrcValid, true);
  assert.match(noStaticKeyRes.charge.qrDataUrl, /^data:image\/png;base64,[A-Za-z0-9+/=]+$/);

  // 2. Dynamic EMV + explicit chave_pix ('59.075.836/0001-06')
  const fullLinkRes = await createPixPaymentLink({
    tenantId: '9057ca36-0b29-4fe5-89fb-be5e13387030',
    conversationId: '403a7d0e-0c89-4483-a9ef-16a5119e2baa',
    orderId: 'ORDER-FULL-1',
    orderNumber: '#14453',
    amount: 136,
    dynamicEmvPayload: MARIA_C6_EMV,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    companyName: 'Burguer Plus',
    companySettings: {
      cnpj: '39768487000192',
      chave_pix: '59.075.836/0001-06'
    },
    storeWhatsapp: '(11) 94321-6659',
    env: { APP_PUBLIC_URL: 'https://chat-boot-theta.vercel.app/' },
    supabaseClient: null
  });

  assert.equal(fullLinkRes.ok, true);
  assert.match(fullLinkRes.shortCode, /^[A-Za-z0-9]{10}$/);
  assert.equal(fullLinkRes.publicUrl, `https://chat-boot-theta.vercel.app/pix/${fullLinkRes.shortCode}`);

  // 3. Rich WhatsApp Link Preview in ensureResilientUrlInfo (overrides generic SPA title + handles cache miss)
  const previewHit = ensureResilientUrlInfo(fullLinkRes.publicUrl, { title: 'ChatBoot Web App' });
  assert.equal(previewHit.title, '💠 Pagamento Pix • R$ 136,00 — Burguer Plus');
  assert.equal(
    previewHit.description,
    'Pedido #14453 • Toque para copiar o código Pix em 1 clique, abrir seu banco ou ler o QR Code'
  );

  const previewMiss = ensureResilientUrlInfo('https://chat-boot-theta.vercel.app/pix/Zz9Yx8Wv7U');
  assert.equal(previewMiss.title, '💠 Pagamento Pix — Copiar em 1 Toque & QR Code');
  assert.match(previewMiss.description, /Toque para copiar o código Pix em 1 clique/);

  // 4. Static Fallback Mode when dynamic gateway fails/is absent AND explicit chave_pix exists
  const staticOnlyRes = await createPixPaymentLink({
    tenantId: '9057ca36-0b29-4fe5-89fb-be5e13387030',
    conversationId: 'conv-static-fallback',
    orderId: 'ORDER-STATIC-2',
    orderNumber: '14499',
    amount: 89.5,
    dynamicEmvPayload: null,
    companyName: 'Burguer Plus',
    companySettings: {
      cnpj: '39768487000192',
      chave_pix: '59.075.836/0001-06',
      pix_titular: 'LOCASERV MARKETING E SERVICOS LTDA',
      cidade: 'Taboão da Serra'
    },
    storeWhatsapp: '5511943216659',
    supabaseClient: null
  });

  assert.equal(staticOnlyRes.ok, true);
  assert.equal(staticOnlyRes.charge.pixMode, 'static');
  assert.equal(staticOnlyRes.charge.amount, 89.5);
  assert.equal(staticOnlyRes.charge.amountFormatted, 'R$ 89,50');
  assert.equal(verifyPixEmvCrc16(staticOnlyRes.charge.emvPayload), true);
  assert.equal(staticOnlyRes.charge.emvPayload, staticOnlyRes.charge.staticEmvPayload);
  assert.match(staticOnlyRes.charge.qrDataUrl, /^data:image\/png;base64,/);

  // 5. Public Unauthenticated CORS-enabled HTTP endpoint GET /api/v1/pix/public/:code and /v1/pix/public/:code
  const app = express();
  const pixRouter = createPixPublicRouter({ supabaseClient: null });
  app.use('/api/v1/pix', pixRouter);
  app.use('/v1/pix', pixRouter);

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const httpRes = await fetch(`${base}/api/v1/pix/public/${fullLinkRes.shortCode}`);
    assert.equal(httpRes.status, 200);
    assert.equal(httpRes.headers.get('access-control-allow-origin'), '*');

    const body = await httpRes.json();
    const expectedContractKeys = [
      'shortCode',
      'status',
      'amount',
      'amountFormatted',
      'orderNumber',
      'storeName',
      'storeLogoUrl',
      'storeWhatsapp',
      'beneficiaryName',
      'pixMode',
      'emvPayload',
      'emvCrcValid',
      'qrDataUrl',
      'staticPixKey',
      'staticPixKeyRaw',
      'staticPixKeyType',
      'staticEmvPayload',
      'expiresAt',
      'createdAt'
    ];
    assert.deepEqual(Object.keys(body), expectedContractKeys);
    assert.equal(body.shortCode, fullLinkRes.shortCode);
    assert.equal(body.status, 'PENDING');
    assert.equal(body.amount, 136);
    assert.equal(body.amountFormatted, 'R$ 136,00');
    assert.equal(body.orderNumber, '14453');
    assert.equal(body.storeName, 'Burguer Plus');
    assert.equal(body.storeLogoUrl, null);
    assert.equal(body.storeWhatsapp, '5511943216659');
    assert.equal(body.beneficiaryName, 'LOCASERV MARKETING E SERV');
    assert.equal(body.pixMode, 'dynamic');
    assert.equal(body.emvPayload, MARIA_C6_EMV);
    assert.equal(body.emvCrcValid, true);
    assert.match(body.qrDataUrl, /^data:image\/png;base64,/);
    assert.equal(body.staticPixKey, '59.075.836/0001-06');
    assert.equal(body.staticPixKeyRaw, '59075836000106');
    assert.equal(body.staticPixKeyType, 'CNPJ');
    assert.equal(verifyPixEmvCrc16(body.staticEmvPayload), true);

    // Alias /v1/pix/public/:code also responds identically
    const aliasRes = await fetch(`${base}/v1/pix/public/${fullLinkRes.shortCode}`);
    assert.equal(aliasRes.status, 200);

    // Mark PAID when receipt is confirmed for conversation + order
    await markPixPaymentLinksPaid({
      conversationId: '403a7d0e-0c89-4483-a9ef-16a5119e2baa',
      orderId: 'ORDER-FULL-1',
      orderNumber: '14453',
      supabaseClient: null
    });
    const paidCharge = await getPublicPixChargeByCode(fullLinkRes.shortCode, { supabaseClient: null });
    assert.equal(paidCharge.status, 'PAID');

    // Unknown code returns 404
    const notFoundRes = await fetch(`${base}/api/v1/pix/public/NotFound99`);
    assert.equal(notFoundRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // 6. Boot migration SQL contains all required columns
  const ddl = buildPixPaymentLinksMigrationSql();
  for (const col of [
    'CREATE TABLE IF NOT EXISTS public.pix_payment_links',
    'short_code text PRIMARY KEY',
    'tenant_id uuid',
    'conversation_id uuid',
    'order_id text',
    'order_number text',
    'amount numeric(12,2)',
    'emv_payload text',
    'pix_mode text',
    'static_pix_key text',
    'static_pix_key_type text',
    'static_emv_payload text',
    'beneficiary_name text',
    'store_name text',
    'store_logo_url text',
    'store_whatsapp text',
    'status text DEFAULT \'PENDING\'',
    'expires_at timestamptz',
    'created_at timestamptz DEFAULT now()'
  ]) {
    assert.ok(ddl.includes(col), `Missing DDL column definition: ${col}`);
  }
});

test('Zero-CPF LGPD prompt & tool schema assertions across agent.js and contact-profile-memory.js', () => {
  const agentSource = fs.readFileSync(
    path.resolve(__dirname, '../src/automation-worker/agent.js'),
    'utf8'
  );
  const profileMemorySource = fs.readFileSync(
    path.resolve(__dirname, '../src/automation-worker/contact-profile-memory.js'),
    'utf8'
  );

  // 1. Global Zero-CPF guardrail exists and is injected into system prompt
  assert.ok(GLOBAL_ZERO_CPF_GUARDRAIL.includes('PRIVACIDADE & LGPD (REGRA INVIOLÁVEL — ZERO CPF)'));
  assert.ok(agentSource.includes('GLOBAL_ZERO_CPF_GUARDRAIL'));
  assert.ok(agentSource.includes('link_pagamento_pix'));
  assert.ok(agentSource.includes('qr_code_base64: _strippedB64'));

  // 2. No CPF solicitation instructions or cpf_pagador parameter remain in server prompts/tools
  const forbiddenPatterns = [
    /peça\s+(?:educadamente\s+|apenas\s+)?o\s+cpf/i,
    /solicite\s+o\s+cpf/i,
    /pedir\s+o\s+cpf/i,
    /cpf_pagador/i,
    /when\s+no\s+cpf.*ask/i
  ];
  for (const pat of forbiddenPatterns) {
    assert.doesNotMatch(agentSource, pat, `Forbidden CPF prompt pattern found in agent.js: ${pat}`);
    assert.doesNotMatch(profileMemorySource, pat, `Forbidden CPF prompt pattern found in contact-profile-memory.js: ${pat}`);
  }

  // 3. Criar_pedido_totem required array does NOT require cpf_cnpj
  const criarPedidoTotemMatch = agentSource.match(/name:\s*"Criar_pedido_totem"[\s\S]*?required:\s*\[([^\]]+)\]/);
  assert.ok(criarPedidoTotemMatch, 'Criar_pedido_totem tool declaration must exist');
  assert.doesNotMatch(criarPedidoTotemMatch[1], /cpf_cnpj|cpf/i);

  // 4. Trusted super-client PIX receipt prompt section has zero CPF solicitation examples
  const superClientPrompt = buildCustomerProfilePromptSection({
    customer_profile: {
      total_orders_count: 10,
      customer_tier: 'super_cliente',
      customer_tier_label: 'Super Cliente',
      trusted_pix_receipt: true
    }
  });
  assert.doesNotMatch(superClientPrompt, /cpf/i);
});
