import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import {
  extractCleanVoucherCode,
  simulateVoucherApplication,
  verifyGoogleSupabaseUser
} from '../src/voucher-engine/index.js';
import { createVoucherRouter } from '../src/api-gateway/vouchers.js';

async function startTestApp(router) {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/vouchers', router);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}/api/v1/vouchers`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test('extractCleanVoucherCode extrai código limpo de URL completa, query string ou código direto', () => {
  assert.equal(
    extractCleanVoucherCode('https://chat-boot-theta.vercel.app/voucher/BURGUE-470E4CFB'),
    'BURGUE-470E4CFB'
  );
  assert.equal(
    extractCleanVoucherCode('https://totem.xpointsolucoes.com.br/scan?code=TGA-9988AABB'),
    'TGA-9988AABB'
  );
  assert.equal(extractCleanVoucherCode('  burgue-470e4cfb  '), 'burgue-470e4cfb');
});

test('simulateVoucherApplication calcula consumo parcial, cobertura limitada ao saldo e bloqueios corretamente', () => {
  const voucher = {
    id: 'vch-1',
    public_token: 'BURGUE-50',
    status: 'CRIADO',
    valor: 50,
    valor_original: 50,
    valor_utilizado: 0,
    saldo_disponivel: 50,
    permite_uso_parcial: true,
    validade_fim: new Date(Date.now() + 86400000).toISOString()
  };

  // Compra menor que o saldo (R$ 32,00 em voucher de R$ 50,00 -> sobra R$ 18,00 no voucher)
  const partial = simulateVoucherApplication(voucher, 32);
  assert.equal(partial.canRedeem, true);
  assert.equal(partial.applicableAmount, 32);
  assert.equal(partial.remainingVoucherBalanceAfter, 18);
  assert.equal(partial.customerRemainingToPay, 0);

  // Compra maior que o saldo (R$ 68,00 em voucher de R$ 50,00 -> abate R$ 50,00 e cliente paga R$ 18,00)
  const capped = simulateVoucherApplication(voucher, 68);
  assert.equal(capped.canRedeem, true);
  assert.equal(capped.applicableAmount, 50);
  assert.equal(capped.remainingVoucherBalanceAfter, 0);
  assert.equal(capped.customerRemainingToPay, 18);

  // Voucher já resgatado bloqueia uso
  const redeemed = simulateVoucherApplication({ ...voucher, status: 'RESGATADO', saldo_disponivel: 0 }, 20);
  assert.equal(redeemed.canRedeem, false);
  assert.equal(redeemed.code, 'ALREADY_REDEEMED');
});

test('verifyGoogleSupabaseUser exige identidade Google real verificada e rejeita usuário de senha comum', async () => {
  const fakePasswordUserClient = {
    auth: {
      getUser: async () => ({
        data: {
          user: {
            id: 'usr-pwd-1',
            email: 'hacker@empresa.com',
            app_metadata: { provider: 'email', providers: ['email'] },
            identities: [{ provider: 'email' }]
          }
        },
        error: null
      })
    }
  };

  await assert.rejects(
    () => verifyGoogleSupabaseUser('jwt_email_only', fakePasswordUserClient),
    /Conta Google/i
  );

  const validGoogleClient = {
    auth: {
      getUser: async () => ({
        data: {
          user: {
            id: 'usr-google-1',
            email: 'RH.Parceira@Gmail.com',
            user_metadata: { full_name: 'Maria RH' },
            app_metadata: { provider: 'google', providers: ['google'] },
            identities: [
              {
                provider: 'google',
                id: 'google-sub-999',
                identity_data: { email: 'rh.parceira@gmail.com', email_verified: true, full_name: 'Maria RH' }
              }
            ]
          }
        },
        error: null
      })
    }
  };

  const verified = await verifyGoogleSupabaseUser('jwt_google_real', validGoogleClient);
  assert.equal(verified.googleEmail, 'rh.parceira@gmail.com');
  assert.equal(verified.googleUid, 'google-sub-999');
  assert.equal(verified.googleName, 'Maria RH');
});

test('API Externa GastroFood/Totem autentica chave vch_live_, valida saldo, debita parcial com idempotência e estorna', async () => {
  const tenantId = '9057ca36-0b29-4fe5-89fb-be5e13387030';
  const rawApiKey = 'vch_live_test_gastrofood_secret_key_123456';
  const keyHash = crypto.createHash('sha256').update(rawApiKey).digest('hex');

  const dbVoucher = {
    id: 'vch-ext-1',
    tenant_id: tenantId,
    empresa_id: 'emp-tga',
    public_token: 'BURGUE-ABC12345',
    qr_secret: 'secret-qr-test-123',
    valor: 50,
    valor_original: 50,
    valor_utilizado: 0,
    saldo_disponivel: 50,
    permite_uso_parcial: true,
    status: 'CRIADO',
    beneficiario_nome: 'João Colaborador',
    beneficiario_whatsapp: null,
    empresa_nome: 'TGA',
    empresa_razao_social: 'Terras Gonçalves',
    validade_fim: new Date(Date.now() + 7 * 86400000).toISOString()
  };

  const idempotencyStore = new Map();
  let linkedGoogleRecord = null;

  const mockSupabase = {
    auth: {
      getUser: async (token) => {
        if (token === 'valid_google_jwt') {
          return {
            data: {
              user: {
                id: 'supa-g-1',
                email: 'alex.tga@gmail.com',
                user_metadata: { full_name: 'Alex TGA' },
                app_metadata: { provider: 'google', providers: ['google'] },
                identities: [{ provider: 'google', id: 'g-uid-777', identity_data: { email_verified: true } }]
              }
            },
            error: null
          };
        }
        return { data: { user: null }, error: new Error('Invalid token') };
      }
    },
    from: (table) => {
      if (table === 'voucher_api_keys') {
        return {
          select: () => ({
            eq: (col, val) => ({
              eq: () => ({
                is: () => ({
                  maybeSingle: async () =>
                    col === 'key_hash' && val === keyHash
                      ? {
                          data: {
                            id: 'vak-1',
                            tenant_id: tenantId,
                            nome: 'GastroFood Delivery',
                            canais_permitidos: ['GASTROFOOD', 'TOTEM', 'API_EXTERNA'],
                            ativo: true,
                            revoked_at: null
                          },
                          error: null
                        }
                      : { data: null, error: null }
                })
              })
            })
          }),
          update: () => ({ eq: async () => ({ error: null }) })
        };
      }
      if (table === 'voucher_events') {
        return {
          select: () => ({
            eq: () => ({
              in: () => ({
                order: () => ({
                  limit: async () => ({ data: [], error: null })
                })
              })
            })
          })
        };
      }
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) })
      };
    },
    rpc: async (fnName, params) => {
      if (fnName === 'voucher_portal_complete_google_link') {
        linkedGoogleRecord = params;
        return {
          data: {
            success: true,
            requires_google_link: false,
            empresa: { id: 'emp-tga', google_email: params.p_google_email, google_vinculado: true }
          },
          error: null
        };
      }
      if (fnName === 'voucher_portal_google_login') {
        return {
          data: {
            success: true,
            portal_token: 'ptok_google_verified_123',
            requires_google_link: false,
            empresa: { id: 'emp-tga', google_email: params.p_google_email, google_vinculado: true }
          },
          error: null
        };
      }
      if (fnName === 'voucher_redeem_atomic') {
        if (params.p_idempotency_key && idempotencyStore.has(params.p_idempotency_key)) {
          return {
            data: { ...idempotencyStore.get(params.p_idempotency_key), idempotent_replay: true },
            error: null
          };
        }
        const before = dbVoucher.saldo_disponivel;
        const reqVal = params.p_valor_debitar ?? before;
        const debited = params.p_cap_at_available ? Math.min(before, reqVal) : reqVal;
        if (debited > before) {
          return { data: null, error: { message: 'Saldo insuficiente no voucher' } };
        }
        dbVoucher.valor_utilizado = Number((dbVoucher.valor_utilizado + debited).toFixed(2));
        dbVoucher.saldo_disponivel = Number((dbVoucher.valor_original - dbVoucher.valor_utilizado).toFixed(2));
        dbVoucher.status = dbVoucher.saldo_disponivel === 0 ? 'RESGATADO' : 'PARCIAL';

        const payload = {
          success: true,
          idempotent_replay: false,
          transaction_id: 'ev-tx-1001',
          ledger_hash: 'f'.repeat(64),
          debited_amount: debited,
          voucher_balance_before: before,
          voucher_balance_after: dbVoucher.saldo_disponivel,
          customer_remaining_to_pay: Math.max(0, Number((reqVal - debited).toFixed(2))),
          voucher: { ...dbVoucher }
        };
        if (params.p_idempotency_key) {
          idempotencyStore.set(params.p_idempotency_key, payload);
        }
        return { data: payload, error: null };
      }
      if (fnName === 'voucher_reverse_redemption_atomic') {
        dbVoucher.valor_utilizado = 0;
        dbVoucher.saldo_disponivel = 50;
        dbVoucher.status = 'CRIADO';
        return {
          data: {
            success: true,
            idempotent_replay: false,
            reversal_transaction_id: 'ev-rev-2002',
            ledger_hash: 'e'.repeat(64),
            refunded_amount: 32.5,
            voucher_balance_after: 50,
            voucher: { ...dbVoucher }
          },
          error: null
        };
      }
      return { data: null, error: null };
    }
  };

  const mockEngine = {
    loadVoucherGraphByTokenOrId: async (code) => {
      if (code.toUpperCase() === dbVoucher.public_token) {
        return {
          voucher: { ...dbVoucher },
          campanha: null,
          empresa: { id: 'emp-tga', nome_fantasia: 'TGA', ativo: true },
          colaborador: null
        };
      }
      throw new Error('Voucher não encontrado no sistema.');
    },
    validateCampaignRules: () => ({ valid: true }),
    verifyQrToken: () => ({ valid: true, payload: { vid: dbVoucher.id } }),
    resolveStoreProfile: async () => ({ id: tenantId, name: 'Burguer Plus' }),
    dispatchConsumptionReceiptWhatsApp: async () => ({ sent: false })
  };

  const router = createVoucherRouter({ supabaseClient: mockSupabase, engine: mockEngine });
  const srv = await startTestApp(router);

  try {
    // 1. Sem API Key -> 401
    const unauth = await fetch(`${srv.baseUrl}/external/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'BURGUE-ABC12345', orderAmount: 32.5 })
    });
    assert.equal(unauth.status, 401);

    // 2. Validação pré-checkout no GastroFood (R$ 32,50 em voucher de R$ 50,00)
    const valRes = await fetch(`${srv.baseUrl}/external/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-voucher-api-key': rawApiKey },
      body: JSON.stringify({ code: 'BURGUE-ABC12345', orderAmount: 32.5, channel: 'GASTROFOOD' })
    });
    assert.equal(valRes.status, 200);
    const valJson = await valRes.json();
    assert.equal(valJson.canRedeem, true);
    assert.equal(valJson.simulation.applicableAmount, 32.5);
    assert.equal(valJson.simulation.remainingVoucherBalanceAfter, 17.5);

    // 3. Consumo parcial de R$ 32,50 com Idempotency-Key
    const redRes1 = await fetch(`${srv.baseUrl}/external/redeem`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-voucher-api-key': rawApiKey,
        'Idempotency-Key': 'gf-ord-7788'
      },
      body: JSON.stringify({
        code: 'BURGUE-ABC12345',
        amount: 32.5,
        channel: 'GASTROFOOD',
        externalOrderId: 'GF-7788'
      })
    });
    assert.equal(redRes1.status, 200);
    const redJson1 = await redRes1.json();
    assert.equal(redJson1.debitedAmount, 32.5);
    assert.equal(redJson1.voucherBalanceAfter, 17.5);
    assert.equal(redJson1.voucher.status, 'PARCIAL');
    assert.equal(redJson1.idempotentReplay, false);

    // 4. Retry idêntico (oscilação de rede no GastroFood) NÃO debita duas vezes!
    const redRes2 = await fetch(`${srv.baseUrl}/external/redeem`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-voucher-api-key': rawApiKey,
        'Idempotency-Key': 'gf-ord-7788'
      },
      body: JSON.stringify({
        code: 'BURGUE-ABC12345',
        amount: 32.5,
        channel: 'GASTROFOOD',
        externalOrderId: 'GF-7788'
      })
    });
    const redJson2 = await redRes2.json();
    assert.equal(redJson2.idempotentReplay, true);
    assert.equal(redJson2.voucherBalanceAfter, 17.5);
    assert.equal(dbVoucher.saldo_disponivel, 17.5);

    // 5. Estorno de pedido cancelado devolve os R$ 32,50 ao voucher
    const revRes = await fetch(`${srv.baseUrl}/external/reverse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-voucher-api-key': rawApiKey },
      body: JSON.stringify({
        transactionId: 'ev-tx-1001',
        externalOrderId: 'GF-7788',
        reason: 'Pedido cancelado pelo cliente no GastroFood'
      })
    });
    assert.equal(revRes.status, 200);
    const revJson = await revRes.json();
    assert.equal(revJson.refundedAmount, 32.5);
    assert.equal(revJson.voucherBalanceAfter, 50);

    // 6. Vínculo Google 1º Acesso e Login Google server-verified
    const linkRes = await fetch(`${srv.baseUrl}/portal/auth/google-link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-portal-token': 'ptok_first_access_1' },
      body: JSON.stringify({ googleAccessToken: 'valid_google_jwt' })
    });
    assert.equal(linkRes.status, 200);
    assert.equal(linkedGoogleRecord.p_google_email, 'alex.tga@gmail.com');
    assert.equal(linkedGoogleRecord.p_google_uid, 'g-uid-777');

    const gLoginRes = await fetch(`${srv.baseUrl}/portal/auth/google-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ googleAccessToken: 'valid_google_jwt', tenantId })
    });
    assert.equal(gLoginRes.status, 200);
    const gLoginJson = await gLoginRes.json();
    assert.equal(gLoginJson.portal_token, 'ptok_google_verified_123');
  } finally {
    await srv.close();
  }
});
