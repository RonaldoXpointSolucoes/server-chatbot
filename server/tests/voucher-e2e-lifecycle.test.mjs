import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import express from 'express';
import { createClient } from '@supabase/supabase-js';
import { supabase as serviceSupabase } from '../src/supabase.js';
import voucherEngine from '../src/voucher-engine/index.js';
import { createVoucherRouter } from '../src/api-gateway/vouchers.js';

const require = createRequire(path.resolve(process.cwd(), 'server/package.json'));
const pg = require('pg');

async function connectPoolerPg() {
  const cs = process.env.DATABASE_URL;
  if (!cs) throw new Error('DATABASE_URL ausente.');
  const match = cs.match(/postgres(?:ql)?:\/\/([^:]+):([^@]+)@db\.([a-z0-9]+)\.supabase\.co:5432\/(.+)/);
  if (!match) {
    const direct = new pg.Client({ connectionString: cs, ssl: { rejectUnauthorized: false } });
    await direct.connect();
    return direct;
  }
  const [, user, pass, projectRef, dbName] = match;
  for (const host of ['aws-1-sa-east-1.pooler.supabase.com', 'aws-0-sa-east-1.pooler.supabase.com']) {
    try {
      const c = new pg.Client({
        connectionString: `postgresql://${user}.${projectRef}:${pass}@${host}:6543/${dbName}`,
        ssl: { rejectUnauthorized: false }
      });
      await c.connect();
      return c;
    } catch {}
  }
  throw new Error('Não foi possível conectar ao pooler PostgreSQL.');
}

async function startLiveRouterServer(customSupabaseAuthOverride = null) {
  // Proxy client que delega 100% do Postgres real ao serviceSupabase e intercepta apenas getUser de teste Google OAuth
  const proxySupabase = new Proxy(serviceSupabase, {
    get(target, prop) {
      if (prop === 'auth' && customSupabaseAuthOverride) {
        return customSupabaseAuthOverride;
      }
      return target[prop];
    }
  });

  const app = express();
  app.use(express.json());
  app.use('/api/v1/vouchers', createVoucherRouter({ supabaseClient: proxySupabase, engine: voucherEngine }));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}/api/v1/vouchers`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test('Ciclo E2E Real Bancário: Blindagem PostgREST + 1º Acesso Google OAuth + GastroFood/Totem Parcial + Estorno + Auditoria SHA-256', async () => {
  const SYNTHETIC_TENANT_ID = '00000000-0000-4000-8000-00000000e2e3';
  const pgClient = await connectPoolerPg();

  const mockGoogleAuth = {
    getUser: async (jwt) => {
      if (jwt === 'google_oauth_rh_verified_jwt') {
        return {
          data: {
            user: {
              id: '00000000-0000-4000-8000-000000009999',
              email: 'gestor.rh.e2e@gmail.com',
              user_metadata: { full_name: 'Gestor RH E2E' },
              app_metadata: { provider: 'google', providers: ['google'] },
              identities: [
                {
                  provider: 'google',
                  id: 'google-oauth-sub-e2e-9999',
                  identity_data: {
                    email: 'gestor.rh.e2e@gmail.com',
                    email_verified: true,
                    full_name: 'Gestor RH E2E'
                  }
                }
              ]
            }
          },
          error: null
        };
      }
      return serviceSupabase.auth.getUser(jwt);
    }
  };

  const srv = await startLiveRouterServer(mockGoogleAuth);

  // Cliente anon real (como qualquer usuário mal-intencionado abrindo DevTools no navegador)
  const supaUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY;
  const anonClient = createClient(supaUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  try {
    // Limpeza prévia caso tenha sobrado de execução interrompida
    await pgClient.query(`ALTER TABLE public.voucher_events DISABLE TRIGGER trg_voucher_events_immutable`);
    await pgClient.query(`DELETE FROM public.voucher_events WHERE tenant_id = $1`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`ALTER TABLE public.voucher_events ENABLE TRIGGER trg_voucher_events_immutable`);
    await pgClient.query(`DELETE FROM public.voucher_api_keys WHERE tenant_id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`DELETE FROM public.voucher_credit_orders WHERE tenant_id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`DELETE FROM public.vouchers WHERE tenant_id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`DELETE FROM public.voucher_colaboradores WHERE tenant_id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`DELETE FROM public.voucher_portal_sessions WHERE tenant_id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`DELETE FROM public.voucher_empresas_parceiras WHERE tenant_id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`DELETE FROM public.companies WHERE id = $1::uuid`, [SYNTHETIC_TENANT_ID]);

    // 1. Cria estabelecimento sintético isolado
    await pgClient.query(
      `INSERT INTO public.companies (id, name, email, settings)
       VALUES ($1::uuid, 'Restaurante E2E Bank Test', 'e2e-voucher-store@xpoint.local', '{"businessName":"Restaurante E2E","voucher_terminal_pin":"7744"}'::jsonb)`,
      [SYNTHETIC_TENANT_ID]
    );

    // Simula contexto JWT de SuperAdmin dentro de uma função auxiliar SQL ou chama RPCs autenticadas via claims de sessão Postgres
    const runAsMerchantAdmin = async (sqlText, params = []) => {
      await pgClient.query('BEGIN');
      try {
        await pgClient.query(`
          SELECT
            set_config('request.jwt.claim.role', 'authenticated', true),
            set_config('request.jwt.claim.email', 'ronaldo.xpointsolucoes@gmail.com', true),
            set_config('request.jwt.claims', '{"role":"authenticated","email":"ronaldo.xpointsolucoes@gmail.com","sub":"00000000-0000-4000-8000-000000000001"}', true)
        `);
        const res = await pgClient.query(sqlText, params);
        await pgClient.query('COMMIT');
        return res;
      } catch (e) {
        await pgClient.query('ROLLBACK');
        throw e;
      }
    };

    // 2. Restaurante cadastra Empresa Parceira com R$ 200,00 iniciais e 5% OFF na compra de créditos
    const savePartnerRes = await runAsMerchantAdmin(
      `SELECT public.voucher_merchant_save_partner(
        $1::uuid, NULL, 'Empresa Parceira E2E LTDA', 'Parceira E2E', '12.345.678/0001-99',
        'Gestor RH', '11999990000', 'contato@parceirae2e.com', 'rh.e2e@parceira.com', 'SenhaInicial123',
        200.00, now(), now() + interval '180 days', 100, true,
        false, 0, 1, 'RENOVAR_TETO', true, 5.00
      ) AS data`,
      [SYNTHETIC_TENANT_ID]
    );
    const partner = savePartnerRes.rows[0].data.partner;
    assert.equal(Number(partner.saldo_credito), 200);
    assert.equal(partner.google_vinculado, false);

    // 3. PROVA ANTIFRAUDE #1: Tentativa de adulterar saldo via PostgREST anon/cliente direto -> BLOQUEADO!
    const { error: tamperPartnerErr } = await anonClient
      .from('voucher_empresas_parceiras')
      .update({ saldo_credito: 999999 })
      .eq('id', partner.id);
    assert.ok(tamperPartnerErr, 'PostgREST anon jamais pode conseguir dar UPDATE em saldo_credito');

    // 4. PROVA ANTIFRAUDE #2: Tentativa de UPDATE ou DELETE direto no Ledger (mesmo com conexão privilegiada!) -> BLOQUEADO PELO TRIGGER!
    await assert.rejects(
      () =>
        pgClient.query(
          `UPDATE public.voucher_events SET valor = 99999 WHERE tenant_id = $1`,
          [SYNTHETIC_TENANT_ID]
        ),
      /imutável/i
    );
    await assert.rejects(
      () =>
        pgClient.query(`DELETE FROM public.voucher_events WHERE tenant_id = $1`, [SYNTHETIC_TENANT_ID]),
      /imutável/i
    );

    // 5. 1º ACESSO DA EMPRESA PARCEIRA COM USUÁRIO E SENHA -> Exige vínculo Google obrigatório!
    const { data: firstLogin, error: firstLoginErr } = await anonClient.rpc('voucher_portal_login', {
      p_usuario: 'rh.e2e@parceira.com',
      p_senha: 'SenhaInicial123',
      p_tenant_id: SYNTHETIC_TENANT_ID
    });
    assert.equal(firstLoginErr, null);
    assert.equal(firstLogin.success, true);
    assert.equal(firstLogin.requires_google_link, true);
    const firstAccessToken = firstLogin.portal_token;

    // 6. PROVA DE BLOQUEIO ANTES DO GOOGLE: Tentar emitir voucher antes de vincular Conta Google -> BLOQUEADO!
    const { error: prematureIssueErr } = await anonClient.rpc('voucher_portal_issue_vouchers', {
      p_portal_token: firstAccessToken,
      p_items: [{ beneficiario_nome: 'Invasor', valor: 50 }],
      p_validade_fim: new Date(Date.now() + 7 * 86400000).toISOString(),
      p_observacoes: 'Tentativa sem Google'
    });
    assert.ok(prematureIssueErr);
    assert.match(prematureIssueErr.message, /Conta Google/i);

    // 7. VINCULA CONTA GOOGLE OFICIAL EM 1 CLIQUE (Server-Verified)
    const linkHttp = await fetch(`${srv.baseUrl}/portal/auth/google-link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-portal-token': firstAccessToken },
      body: JSON.stringify({ googleAccessToken: 'google_oauth_rh_verified_jwt' })
    });
    assert.equal(linkHttp.status, 200);
    const linkData = await linkHttp.json();
    assert.equal(linkData.success, true);
    assert.equal(linkData.requires_google_link, false);
    assert.equal(linkData.empresa.google_email, 'gestor.rh.e2e@gmail.com');

    // 8. PROVA DE SEGURANÇA PÓS-VÍNCULO: Login apenas com senha inicial agora é BLOQUEADO (exige Google)!
    const { data: pwdAfterGoogle } = await anonClient.rpc('voucher_portal_login', {
      p_usuario: 'rh.e2e@parceira.com',
      p_senha: 'SenhaInicial123',
      p_tenant_id: SYNTHETIC_TENANT_ID
    });
    assert.equal(pwdAfterGoogle.success, false);
    assert.equal(pwdAfterGoogle.code, 'GOOGLE_LOGIN_REQUIRED');

    // 9. LOGIN EM 1 CLIQUE COM CONTA GOOGLE FUNCIONA DIRETAMENTE
    const gLoginHttp = await fetch(`${srv.baseUrl}/portal/auth/google-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        googleAccessToken: 'google_oauth_rh_verified_jwt',
        tenantId: SYNTHETIC_TENANT_ID
      })
    });
    assert.equal(gLoginHttp.status, 200);
    const gLoginData = await gLoginHttp.json();
    assert.equal(gLoginData.success, true);
    const verifiedPortalToken = gLoginData.portal_token;

    // 10. EMPRESA SOLICITA COMPRA DE R$ 100,00 EM CRÉDITOS (5% OFF -> Paga R$ 95,00) & RESTAURANTE APROVA
    const { data: orderReq, error: orderReqErr } = await anonClient.rpc('voucher_portal_request_credit_order', {
      p_portal_token: verifiedPortalToken,
      p_valor_credito: 100,
      p_forma_pagamento: 'PIX',
      p_observacoes: 'Recarga mensal E2E'
    });
    assert.equal(orderReqErr, null);
    assert.equal(Number(orderReq.order.valor_pago), 95);

    const approveOrderRes = await runAsMerchantAdmin(
      `SELECT public.voucher_merchant_decide_credit_order($1::uuid, $2::text, 'APROVAR', 'PIX confirmado', 'Caixa Admin') AS data`,
      [SYNTHETIC_TENANT_ID, orderReq.order.id]
    );
    assert.equal(Number(approveOrderRes.rows[0].data.partner.saldo_credito), 300);

    // 11. EMPRESA CADASTRA COLABORADOR E EMITE VOUCHER DE R$ 50,00 -> Saldo da Empresa cai para R$ 250,00
    const { data: colabRes, error: colabErr } = await anonClient.rpc('voucher_portal_save_colaborador', {
      p_portal_token: verifiedPortalToken,
      p_id: null,
      p_nome: 'Ana Colaboradora E2E',
      p_whatsapp: null,
      p_cpf: '111.222.333-44',
      p_email: 'ana@parceira.com',
      p_cargo: 'Engenheira',
      p_departamento: 'TI',
      p_ativo: true
    });
    assert.equal(colabErr, null);

    const { data: issueRes, error: issueErr } = await anonClient.rpc('voucher_portal_issue_vouchers', {
      p_portal_token: verifiedPortalToken,
      p_items: [
        {
          colaborador_id: colabRes.colaborador.id,
          beneficiario_nome: colabRes.colaborador.nome,
          valor: 50
        }
      ],
      p_validade_fim: new Date(Date.now() + 30 * 86400000).toISOString(),
      p_observacoes: 'Vale Refeição E2E'
    });
    assert.equal(issueErr, null);
    assert.equal(Number(issueRes.saldo_novo), 250);
    const issuedVoucher = issueRes.vouchers[0];
    assert.equal(Number(issuedVoucher.valor_original), 50);
    assert.equal(Number(issuedVoucher.saldo_disponivel), 50);

    // 12. RESTAURANTE GERA CHAVE DE API EXTERNA (vch_live_...) PARA GASTROFOOD E TOTEM
    const createKeyRes = await runAsMerchantAdmin(
      `SELECT public.voucher_merchant_create_api_key($1::uuid, 'GastroFood + Totem E2E', ARRAY['GASTROFOOD','TOTEM','PDV_RESTAURANTE']) AS data`,
      [SYNTHETIC_TENANT_ID]
    );
    const rawApiKey = createKeyRes.rows[0].data.raw_api_key;
    assert.ok(rawApiKey.startsWith('vch_live_'));

    // 13. GASTROFOOD VALIDA PRÉ-CHECKOUT DE R$ 32,00
    const gfValRes = await fetch(`${srv.baseUrl}/external/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-voucher-api-key': rawApiKey },
      body: JSON.stringify({
        code: issuedVoucher.public_token,
        orderAmount: 32.0,
        channel: 'GASTROFOOD'
      })
    });
    assert.equal(gfValRes.status, 200);
    const gfVal = await gfValRes.json();
    assert.equal(gfVal.canRedeem, true);
    assert.equal(gfVal.simulation.applicableAmount, 32);
    assert.equal(gfVal.simulation.remainingVoucherBalanceAfter, 18);

    // 14. GASTROFOOD CONSOME R$ 32,00 PARCIALMENTE + TESTA RETRY IDEMPOTENTE (ZERO COBRANÇA DUPLICADA)
    const gfRedeem1 = await fetch(`${srv.baseUrl}/external/redeem`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-voucher-api-key': rawApiKey,
        'Idempotency-Key': 'e2e-gf-order-5001'
      },
      body: JSON.stringify({
        code: issuedVoucher.public_token,
        amount: 32.0,
        channel: 'GASTROFOOD',
        externalOrderId: 'GF-5001',
        notifyWhatsApp: false
      })
    });
    assert.equal(gfRedeem1.status, 200);
    const gfRed1Json = await gfRedeem1.json();
    assert.equal(gfRed1Json.debitedAmount, 32);
    assert.equal(gfRed1Json.voucherBalanceAfter, 18);
    assert.equal(gfRed1Json.voucher.status, 'PARCIAL');

    // Retry idêntico com mesma Idempotency-Key
    const gfRedeem2 = await fetch(`${srv.baseUrl}/external/redeem`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-voucher-api-key': rawApiKey,
        'Idempotency-Key': 'e2e-gf-order-5001'
      },
      body: JSON.stringify({
        code: issuedVoucher.public_token,
        amount: 32.0,
        channel: 'GASTROFOOD',
        externalOrderId: 'GF-5001',
        notifyWhatsApp: false
      })
    });
    const gfRed2Json = await gfRedeem2.json();
    assert.equal(gfRed2Json.idempotentReplay, true);
    assert.equal(gfRed2Json.voucherBalanceAfter, 18);

    // 15. COLABORADOR ABRE CUPOM VIP PARCIAL -> QR DINÂMICO CONTINUA ATIVO PARA OS R$ 18,00 RESTANTES!
    const pubViewRes = await fetch(`${srv.baseUrl}/public/${issuedVoucher.public_token}`);
    assert.equal(pubViewRes.status, 200);
    const pubViewJson = await pubViewRes.json();
    assert.ok(pubViewJson.qrJwt, 'QR dinâmico de 30s deve permanecer ativo enquanto houver saldo parcial');
    assert.equal(pubViewJson.voucher.saldo_disponivel, 18);

    // 16. TOTEM DE AUTOATENDIMENTO LÊ O QR JWT DINÂMICO EM UM PEDIDO DE R$ 25,00 (capAtAvailableBalance: true)
    // -> Desconta os R$ 18,00 finais do voucher e informa R$ 7,00 a cobrar no PIX/Cartão!
    const totemRedeemRes = await fetch(`${srv.baseUrl}/external/redeem`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-voucher-api-key': rawApiKey,
        'Idempotency-Key': 'e2e-totem-order-9002'
      },
      body: JSON.stringify({
        code: pubViewJson.qrJwt,
        amount: 25.0,
        capAtAvailableBalance: true,
        channel: 'TOTEM',
        externalOrderId: 'TOTEM-9002',
        notifyWhatsApp: false
      })
    });
    assert.equal(totemRedeemRes.status, 200);
    const totemJson = await totemRedeemRes.json();
    assert.equal(totemJson.debitedAmount, 18);
    assert.equal(totemJson.voucherBalanceAfter, 0);
    assert.equal(totemJson.customerRemainingToPay, 7);
    assert.equal(totemJson.voucher.status, 'RESGATADO');

    // 17. TENTATIVA DE REUSO APÓS SALDO ZERADO -> BLOQUEADO!
    const doubleSpendRes = await fetch(`${srv.baseUrl}/external/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-voucher-api-key': rawApiKey },
      body: JSON.stringify({
        code: issuedVoucher.public_token,
        amount: 5.0,
        channel: 'TOTEM'
      })
    });
    assert.equal(doubleSpendRes.status, 400);

    // 18. PEDIDO TOTEM-9002 É CANCELADO -> ESTORNO ATÔMICO RESTAURA OS R$ 18,00 AO VOUCHER (status volta a PARCIAL)
    const revTotemRes = await fetch(`${srv.baseUrl}/external/reverse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-voucher-api-key': rawApiKey },
      body: JSON.stringify({
        externalOrderId: 'TOTEM-9002',
        reason: 'Pedido cancelado no Totem'
      })
    });
    assert.equal(revTotemRes.status, 200);
    const revTotemJson = await revTotemRes.json();
    assert.equal(revTotemJson.refundedAmount, 18);
    assert.equal(revTotemJson.voucherBalanceAfter, 18);
    assert.equal(revTotemJson.voucher.status, 'PARCIAL');

    // Tentar estornar a mesma transação duas vezes -> BLOQUEADO!
    const dupRevRes = await fetch(`${srv.baseUrl}/external/reverse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-voucher-api-key': rawApiKey },
      body: JSON.stringify({
        externalOrderId: 'TOTEM-9002',
        reason: 'Tentativa duplicada de estorno'
      })
    });
    assert.equal(dupRevRes.status, 400);

    // 19. EMPRESA PARCEIRA CANCELA O VOUCHER PARCIALMENTE USADO -> Estorna ESTRITAMENTE os R$ 18,00 não gastos!
    // Carteira da empresa: R$ 250,00 + R$ 18,00 = R$ 268,00 (R$ 300,00 entrantes - R$ 32,00 consumidos no GastroFood!)
    const { data: cancelPartialRes, error: cancelPartialErr } = await anonClient.rpc(
      'voucher_portal_cancel_voucher',
      {
        p_portal_token: verifiedPortalToken,
        p_voucher_id: issuedVoucher.id,
        p_motivo: 'Colaboradora desligada — estorno de saldo residual'
      }
    );
    assert.equal(cancelPartialErr, null);
    assert.equal(Number(cancelPartialRes.saldo_estornado), 18);
    assert.equal(Number(cancelPartialRes.saldo_novo), 268);

    // 20. AUDITORIA CRIPTOGRÁFICA BANCÁRIA COMPLETA (SHA-256 + Conservação de Valor + Lastro de Carteira)
    const auditQuery = await runAsMerchantAdmin(
      `SELECT public.voucher_audit_ledger_integrity($1::uuid) AS audit`,
      [SYNTHETIC_TENANT_ID]
    );
    const audit = auditQuery.rows[0].audit;
    assert.equal(audit.healthy, true);
    assert.equal(audit.broken_hashes, 0);
    assert.equal(audit.voucher_anomalies, 0);
    assert.equal(audit.partner_discrepancies, 0);
    assert.equal(audit.partners_audit[0].creditos_entrantes, 300);
    assert.equal(audit.partners_audit[0].vouchers_absorvidos, 32);
    assert.equal(audit.partners_audit[0].saldo_esperado, 268);
    assert.equal(audit.partners_audit[0].saldo_atual, 268);
    assert.equal(audit.partners_audit[0].integro, true);
  } finally {
    await srv.close();
    try {
      await pgClient.query(`ALTER TABLE public.voucher_events DISABLE TRIGGER trg_voucher_events_immutable`);
      await pgClient.query(`DELETE FROM public.voucher_events WHERE tenant_id = $1`, [SYNTHETIC_TENANT_ID]);
    } finally {
      await pgClient
        .query(`ALTER TABLE public.voucher_events ENABLE TRIGGER trg_voucher_events_immutable`)
        .catch(() => {});
    }
    await pgClient.query(`DELETE FROM public.voucher_api_keys WHERE tenant_id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`DELETE FROM public.voucher_credit_orders WHERE tenant_id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`DELETE FROM public.vouchers WHERE tenant_id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`DELETE FROM public.voucher_colaboradores WHERE tenant_id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`DELETE FROM public.voucher_portal_sessions WHERE tenant_id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`DELETE FROM public.voucher_empresas_parceiras WHERE tenant_id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.query(`DELETE FROM public.companies WHERE id = $1::uuid`, [SYNTHETIC_TENANT_ID]);
    await pgClient.end();
  }
});
