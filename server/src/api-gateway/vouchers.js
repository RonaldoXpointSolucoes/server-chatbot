import express from 'express';
import crypto from 'crypto';
import defaultVoucherEngine, {
  extractCleanVoucherCode,
  simulateVoucherApplication,
  verifyGoogleSupabaseUser
} from '../voucher-engine/index.js';
import { supabase as defaultSupabase } from '../supabase.js';

const SUPER_ADMIN_EMAILS = new Set([
  'ronaldo.xpointsolucoes@gmail.com',
  'xpointsolucoes@gmail.com'
]);

/**
 * Sanitiza o objeto voucher para respostas da API Externa e Frontend (nunca expõe qr_secret)
 */
function sanitizeVoucherOutput(voucher) {
  if (!voucher || typeof voucher !== 'object') return null;
  const { qr_secret, ...safe } = voucher;
  const valorOriginal = Number(Number(safe.valor_original ?? safe.valor ?? 0).toFixed(2));
  const valorUtilizado = Number(Number(safe.valor_utilizado ?? 0).toFixed(2));
  const statusUpper = String(safe.status || '').toUpperCase();
  const saldoDisponivel = Number(
    Math.max(
      0,
      Number(
        safe.saldo_disponivel !== undefined && safe.saldo_disponivel !== null
          ? safe.saldo_disponivel
          : statusUpper === 'RESGATADO' || statusUpper === 'UTILIZADO' || statusUpper === 'CANCELADO'
          ? 0
          : valorOriginal - valorUtilizado
      )
    ).toFixed(2)
  );
  return {
    ...safe,
    valor_original: valorOriginal,
    valor_utilizado: valorUtilizado,
    saldo_disponivel: saldoDisponivel,
    permite_uso_parcial: safe.permite_uso_parcial !== false
  };
}

/**
 * Decodifica input (URL, código público ou JWT dinâmico) e valida assinatura HMAC caso seja JWT de 30s.
 */
function parseAndPrepareVoucherLookup(rawCodeOrJwt) {
  const clean = extractCleanVoucherCode(rawCodeOrJwt);
  if (!clean) {
    throw Object.assign(new Error('Informe o código ou QR Code do voucher.'), { status: 400 });
  }

  const isJwt = !clean.includes('/') && clean.split('.').length === 3;
  let lookupKey = clean;

  if (isJwt) {
    try {
      const decoded = JSON.parse(Buffer.from(clean.split('.')[1], 'base64url').toString('utf8'));
      lookupKey = decoded.vid || decoded.pt || '';
      if (!lookupKey) throw new Error('Payload ausente');
    } catch (_) {
      throw Object.assign(new Error('QR Code dinâmico inválido ou corrompido.'), { status: 400 });
    }
  }

  return { clean, lookupKey, isJwt };
}

export function createVoucherRouter({
  supabaseClient = defaultSupabase,
  engine = defaultVoucherEngine
} = {}) {
  const router = express.Router();

  /**
   * Verifica se o usuário autenticado via Supabase JWT ou API Key pertence ao tenant alvo
   */
  async function verifyMerchantAccess(req, targetTenantId) {
    if (!targetTenantId) {
      throw Object.assign(new Error('tenantId é obrigatório.'), { status: 400 });
    }

    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (bearerToken && !bearerToken.startsWith('vch_live_')) {
      const { data, error } = await supabaseClient.auth.getUser(bearerToken);
      if (error || !data?.user) {
        throw Object.assign(new Error('Sessão expirada ou token inválido.'), { status: 401 });
      }

      const user = data.user;
      const userEmail = String(user.email || '').trim().toLowerCase();

      if (SUPER_ADMIN_EMAILS.has(userEmail)) {
        return { user, authMethod: 'jwt-superadmin', tenantId: targetTenantId };
      }

      const { data: comp } = await supabaseClient
        .from('companies')
        .select('id, email, economic_group_id, settings')
        .eq('id', targetTenantId)
        .maybeSingle();

      if (comp) {
        const allowedGoogle = Array.isArray(comp.settings?.allowed_google_emails)
          ? comp.settings.allowed_google_emails.map((e) => String(e).trim().toLowerCase())
          : [];
        if (
          comp.id === user.id ||
          (userEmail && String(comp.email || '').trim().toLowerCase() === userEmail) ||
          (userEmail && allowedGoogle.includes(userEmail))
        ) {
          return { user, authMethod: 'jwt-company', tenantId: targetTenantId };
        }

        if (comp.economic_group_id) {
          const { data: ownGroupComp } = await supabaseClient
            .from('companies')
            .select('id')
            .eq('economic_group_id', comp.economic_group_id)
            .or(`id.eq.${user.id},email.ilike.${userEmail || '__none__'}`)
            .limit(1)
            .maybeSingle();
          if (ownGroupComp) {
            return { user, authMethod: 'jwt-economic-group', tenantId: targetTenantId };
          }
        }
      }

      const { data: tuRows } = await supabaseClient
        .from('tenant_users')
        .select('tenant_id, allowed_companies, user_id, email')
        .or(`user_id.eq.${user.id},email.ilike.${userEmail || '__none__'}`);

      const hasTuAccess = (tuRows || []).some((tu) => {
        if (tu.tenant_id === targetTenantId) return true;
        return Array.isArray(tu.allowed_companies) && tu.allowed_companies.includes(targetTenantId);
      });

      if (hasTuAccess) {
        return { user, authMethod: 'jwt-tenant-user', tenantId: targetTenantId };
      }

      throw Object.assign(new Error('Você não tem permissão para operar neste estabelecimento.'), { status: 403 });
    }

    const apiKey = String(req.headers['x-api-key'] || '').trim();
    if (apiKey && !apiKey.startsWith('vch_live_')) {
      if (process.env.CHATBOOT_API_KEY && apiKey === process.env.CHATBOOT_API_KEY) {
        return { authMethod: 'server-api-key', tenantId: targetTenantId };
      }
      const { data: comp } = await supabaseClient
        .from('companies')
        .select('global_api_key')
        .eq('id', targetTenantId)
        .maybeSingle();
      if (comp?.global_api_key && apiKey === comp.global_api_key) {
        return { authMethod: 'tenant-api-key', tenantId: targetTenantId };
      }
    }

    throw Object.assign(new Error('Autenticação obrigatória para esta operação.'), { status: 401 });
  }

  /**
   * Autentica integrações externas (GastroFood, Totem de Autoatendimento, PDV ERP) via chave de escopo vch_live_...
   * ou via JWT/API-Key autenticada do estabelecimento (para testes no Sandbox oficial).
   */
  async function verifyExternalIntegrationAuth(req, requestedChannel = null) {
    const authHeader = String(req.headers.authorization || '').trim();
    const bearerCandidate = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const explicitVoucherKey = String(
      req.headers['x-voucher-api-key'] ||
        (bearerCandidate.startsWith('vch_live_') ? bearerCandidate : '') ||
        (String(req.headers['x-api-key'] || '').trim().startsWith('vch_live_')
          ? String(req.headers['x-api-key']).trim()
          : '')
    ).trim();

    if (explicitVoucherKey) {
      const keyHash = crypto.createHash('sha256').update(explicitVoucherKey).digest('hex');
      const { data: apiKeyRow, error } = await supabaseClient
        .from('voucher_api_keys')
        .select('id, tenant_id, nome, canais_permitidos, ativo, revoked_at')
        .eq('key_hash', keyHash)
        .eq('ativo', true)
        .is('revoked_at', null)
        .maybeSingle();

      if (error || !apiKeyRow) {
        throw Object.assign(new Error('Chave de API Externa (x-voucher-api-key) inválida ou revogada.'), {
          status: 401
        });
      }

      const normChannel = requestedChannel ? String(requestedChannel).trim().toUpperCase() : null;
      const allowedChannels = Array.isArray(apiKeyRow.canais_permitidos)
        ? apiKeyRow.canais_permitidos.map((c) => String(c).toUpperCase())
        : [];

      if (
        normChannel &&
        allowedChannels.length > 0 &&
        !allowedChannels.includes(normChannel) &&
        !allowedChannels.includes('API_EXTERNA')
      ) {
        throw Object.assign(
          new Error(`Esta chave de API ("${apiKeyRow.nome}") não possui permissão para o canal ${normChannel}.`),
          { status: 403 }
        );
      }

      const clientIp =
        String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || null;
      supabaseClient
        .from('voucher_api_keys')
        .update({ last_used_at: new Date().toISOString(), last_used_ip: clientIp })
        .eq('id', apiKeyRow.id)
        .then(() => {})
        .catch(() => {});

      return {
        tenantId: apiKeyRow.tenant_id,
        authMethod: 'voucher-scoped-api-key',
        apiKeyId: apiKeyRow.id,
        keyName: apiKeyRow.nome,
        allowedChannels
      };
    }

    const fallbackTenantId = String(
      req.headers['x-tenant-id'] || req.body?.tenantId || req.query?.tenantId || ''
    ).trim();

    if (fallbackTenantId && (req.headers.authorization || req.headers['x-api-key'])) {
      const merchant = await verifyMerchantAccess(req, fallbackTenantId);
      return {
        tenantId: fallbackTenantId,
        authMethod: merchant.authMethod,
        apiKeyId: null,
        keyName: merchant.user?.email || 'Painel Gestão (Sandbox)',
        allowedChannels: ['GASTROFOOD', 'TOTEM', 'PDV_RESTAURANTE', 'API_EXTERNA']
      };
    }

    throw Object.assign(
      new Error(
        'Credencial de integração ausente. Envie o header "x-voucher-api-key: vch_live_..." gerado em Voucher Gestão -> API GastroFood & Totem.'
      ),
      { status: 401 }
    );
  }

  /**
   * Valida sessão do Portal B2B via token opaco armazenado como SHA-256 em voucher_portal_sessions
   */
  async function verifyPortalSession(req) {
    const portalToken = String(req.headers['x-portal-token'] || req.body?.portalToken || '').trim();
    if (!portalToken) {
      throw Object.assign(new Error('Token de sessão do Portal B2B ausente.'), { status: 401 });
    }

    const tokenHash = crypto.createHash('sha256').update(portalToken).digest('hex');
    const { data: sess, error } = await supabaseClient
      .from('voucher_portal_sessions')
      .select('empresa_id, tenant_id, expires_at, google_verified')
      .eq('token_hash', tokenHash)
      .gt('expires_at', new Date().toISOString())
      .maybeSingle();

    if (error || !sess) {
      throw Object.assign(new Error('Sessão do Portal B2B inválida ou expirada.'), { status: 401 });
    }

    const { data: emp } = await supabaseClient
      .from('voucher_empresas_parceiras')
      .select('id, tenant_id, ativo, exigir_vinculo_google, google_email')
      .eq('id', sess.empresa_id)
      .eq('tenant_id', sess.tenant_id)
      .maybeSingle();

    if (!emp || emp.ativo === false) {
      throw Object.assign(new Error('Empresa parceira suspensa ou inativa.'), { status: 403 });
    }

    if (emp.exigir_vinculo_google !== false && (!emp.google_email || sess.google_verified === false)) {
      throw Object.assign(
        new Error('Valide e vincule sua Conta Google oficial antes de realizar operações no Portal B2B.'),
        { status: 403 }
      );
    }

    return sess;
  }

  /**
   * Verifica autorização para Terminal Caixa / Scanner (JWT do tenant OU PIN do caixa configurado na loja)
   */
  async function verifyScannerAuth(req, voucherTenantId, terminalPin) {
    if (req.headers.authorization || req.headers['x-api-key']) {
      return verifyMerchantAccess(req, voucherTenantId);
    }

    if (terminalPin) {
      const { data: comp } = await supabaseClient
        .from('companies')
        .select('settings')
        .eq('id', voucherTenantId)
        .maybeSingle();
      const cfgPin = String(comp?.settings?.voucher_terminal_pin || '').trim();
      if (cfgPin && cfgPin === String(terminalPin).trim()) {
        return { authMethod: 'terminal-pin' };
      }
    }

    throw Object.assign(
      new Error('Terminal Caixa não autorizado. Faça login no sistema ou informe o PIN da loja.'),
      { status: 401 }
    );
  }

  // ==========================================================================
  // A. PORTAL B2B — GOOGLE OAUTH 1-CLIQUE (VÍNCULO DE 1º ACESSO E LOGIN DIRETO)
  // ==========================================================================

  router.post('/portal/auth/google-link', async (req, res) => {
    try {
      const portalToken = String(req.headers['x-portal-token'] || req.body?.portalToken || '').trim();
      const googleAccessToken = String(req.body?.googleAccessToken || '').trim();

      if (!portalToken) {
        return res.status(401).json({ error: 'Sessão de 1º acesso do Portal B2B não informada.' });
      }
      if (!googleAccessToken) {
        return res.status(400).json({ error: 'Token da Conta Google não recebido.' });
      }

      const verifiedGoogle = await verifyGoogleSupabaseUser(googleAccessToken, supabaseClient);

      const { data, error } = await supabaseClient.rpc('voucher_portal_complete_google_link', {
        p_portal_token: portalToken,
        p_google_uid: verifiedGoogle.googleUid,
        p_google_email: verifiedGoogle.googleEmail,
        p_google_nome: verifiedGoogle.googleName
      });

      if (error) {
        return res.status(400).json({ error: error.message });
      }

      return res.json({
        success: true,
        googleEmail: verifiedGoogle.googleEmail,
        googleName: verifiedGoogle.googleName,
        ...data
      });
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }
  });

  router.post('/portal/auth/google-login', async (req, res) => {
    try {
      const googleAccessToken = String(req.body?.googleAccessToken || '').trim();
      const tenantId = req.body?.tenantId ? String(req.body.tenantId).trim() : null;

      if (!googleAccessToken) {
        return res.status(400).json({ error: 'Token da Conta Google não recebido.' });
      }

      const verifiedGoogle = await verifyGoogleSupabaseUser(googleAccessToken, supabaseClient);

      const { data, error } = await supabaseClient.rpc('voucher_portal_google_login', {
        p_google_uid: verifiedGoogle.googleUid,
        p_google_email: verifiedGoogle.googleEmail,
        p_google_nome: verifiedGoogle.googleName,
        p_tenant_id: tenantId || null
      });

      if (error) {
        return res.status(400).json({ error: error.message });
      }

      return res.json({
        googleEmail: verifiedGoogle.googleEmail,
        ...data
      });
    } catch (err) {
      return res.status(err.status || 400).json({ error: err.message });
    }
  });

  // ==========================================================================
  // B. API EXTERNA DE MOEDA VIRTUAL (GASTROFOOD / TOTEM / PDV RESTAURANTE)
  // ==========================================================================

  router.get('/external/status', async (req, res) => {
    try {
      const authCtx = await verifyExternalIntegrationAuth(req);
      const store = await engine.resolveStoreProfile(authCtx.tenantId);
      return res.json({
        success: true,
        status: 'online',
        tenantId: authCtx.tenantId,
        storeName: store?.name || 'Estabelecimento',
        integrationName: authCtx.keyName,
        allowedChannels: authCtx.allowedChannels,
        serverTime: new Date().toISOString()
      });
    } catch (err) {
      return res.status(err.status || 401).json({ error: err.message });
    }
  });

  async function handleExternalValidate(req, res) {
    try {
      const rawCode = req.params.code || req.body?.code || req.body?.token || req.query?.code;
      const rawOrderAmount =
        req.body?.orderAmount ?? req.body?.amount ?? req.query?.orderAmount ?? req.query?.amount ?? null;
      const channel = String(req.body?.channel || req.query?.channel || 'API_EXTERNA')
        .trim()
        .toUpperCase();

      const authCtx = await verifyExternalIntegrationAuth(req, channel);
      const { clean, lookupKey, isJwt } = parseAndPrepareVoucherLookup(rawCode);

      let graph;
      try {
        graph = await engine.loadVoucherGraphByTokenOrId(lookupKey);
      } catch (_) {
        return res.status(404).json({
          success: false,
          canRedeem: false,
          code: 'NOT_FOUND',
          error: 'Voucher não encontrado.'
        });
      }

      const { voucher, campanha, empresa } = graph;
      if (String(voucher.tenant_id) !== String(authCtx.tenantId)) {
        return res.status(403).json({
          success: false,
          canRedeem: false,
          code: 'WRONG_STORE',
          error: 'Este voucher pertence a outro estabelecimento e não é válido nesta loja.'
        });
      }

      if (isJwt) {
        if (!voucher.qr_secret) {
          return res.status(400).json({
            success: false,
            canRedeem: false,
            code: 'INVALID_QR_SECRET',
            error: 'Voucher sem chave criptográfica para QR dinâmico.'
          });
        }
        const qrCheck = engine.verifyQrToken(clean, voucher.qr_secret);
        if (!qrCheck.valid) {
          return res.status(400).json({
            success: false,
            canRedeem: false,
            code: 'QR_TOKEN_EXPIRED_OR_INVALID',
            error: qrCheck.reason
          });
        }
      }

      const campaignCheck = engine.validateCampaignRules(campanha);
      const partnerActive = empresa ? empresa.ativo !== false : true;
      const simulation = simulateVoucherApplication(voucher, rawOrderAmount, {
        campaignCheck,
        partnerActive
      });

      const store = await engine.resolveStoreProfile(authCtx.tenantId);

      return res.json({
        success: true,
        canRedeem: simulation.canRedeem,
        code: simulation.code,
        reason: simulation.reason,
        channel,
        simulation,
        voucher: sanitizeVoucherOutput(voucher),
        empresaParceira: empresa
          ? {
              id: empresa.id,
              nome: empresa.nome_fantasia || empresa.razao_social,
              ativo: partnerActive
            }
          : null,
        campanha: campanha
          ? {
              id: campanha.id,
              nome: campanha.nome,
              horarios_permitidos: campanha.horarios_permitidos
            }
          : null,
        restaurante: store
      });
    } catch (err) {
      return res.status(err.status || 400).json({
        success: false,
        canRedeem: false,
        error: err.message
      });
    }
  }

  router.post('/external/validate', handleExternalValidate);
  router.get('/external/validate/:code', handleExternalValidate);

  router.post('/external/redeem', async (req, res) => {
    try {
      const {
        code,
        token,
        amount = null,
        orderAmount = null,
        capAtAvailableBalance = false,
        channel = 'GASTROFOOD',
        externalOrderId = null,
        operatorName = null,
        idempotencyKey = null,
        notifyWhatsApp = true
      } = req.body || {};

      const normChannel = String(channel || 'GASTROFOOD').trim().toUpperCase();
      const authCtx = await verifyExternalIntegrationAuth(req, normChannel);

      const rawCode = code || token;
      const { clean, lookupKey, isJwt } = parseAndPrepareVoucherLookup(rawCode);

      const { voucher, campanha, empresa } = await engine.loadVoucherGraphByTokenOrId(lookupKey);
      if (String(voucher.tenant_id) !== String(authCtx.tenantId)) {
        return res.status(403).json({
          success: false,
          code: 'WRONG_STORE',
          error: 'Este voucher pertence a outro estabelecimento.'
        });
      }

      if (isJwt) {
        if (!voucher.qr_secret) {
          return res.status(400).json({ error: 'Voucher sem chave criptográfica de QR Code.' });
        }
        const qrCheck = engine.verifyQrToken(clean, voucher.qr_secret);
        if (!qrCheck.valid) {
          return res.status(400).json({ error: qrCheck.reason, code: 'QR_INVALID' });
        }
      }

      if (empresa && empresa.ativo === false) {
        return res.status(403).json({
          error: 'A empresa parceira emissora deste voucher encontra-se suspensa.',
          code: 'PARTNER_SUSPENDED'
        });
      }

      const campaignCheck = engine.validateCampaignRules(campanha);
      if (!campaignCheck.valid) {
        return res.status(400).json({ error: campaignCheck.reason, code: 'CAMPAIGN_RESTRICTED' });
      }

      const effectiveIdempotencyKey = String(
        req.headers['idempotency-key'] || idempotencyKey || ''
      ).trim() || null;

      const requestedValue = amount ?? orderAmount ?? null;
      const parsedAmount =
        requestedValue !== null && requestedValue !== undefined && String(requestedValue).trim() !== ''
          ? Number(Number(requestedValue).toFixed(2))
          : null;

      if (parsedAmount !== null && (Number.isNaN(parsedAmount) || parsedAmount <= 0)) {
        return res.status(400).json({ error: 'O valor a descontar (amount) deve ser maior que R$ 0,00.' });
      }

      const effectiveOperator =
        String(operatorName || '').trim() || `${normChannel} (${authCtx.keyName || 'API'})`;

      const { data: rpcRes, error: rpcErr } = await supabaseClient.rpc('voucher_redeem_atomic', {
        p_voucher_id_or_token: voucher.id,
        p_tenant_id: authCtx.tenantId,
        p_valor_debitar: parsedAmount,
        p_cap_at_available: Boolean(capAtAvailableBalance),
        p_canal: normChannel,
        p_atendente: effectiveOperator,
        p_pedido_externo: externalOrderId ? String(externalOrderId).trim() : null,
        p_idempotency_key: effectiveIdempotencyKey,
        p_terminal_pin: null
      });

      if (rpcErr) {
        return res.status(400).json({ success: false, error: rpcErr.message });
      }

      if (notifyWhatsApp !== false && !rpcRes?.idempotent_replay && rpcRes?.voucher) {
        engine
          .dispatchConsumptionReceiptWhatsApp(rpcRes.voucher, {
            debitedAmount: rpcRes.debited_amount,
            remainingBalance: rpcRes.voucher_balance_after,
            channel: normChannel,
            externalOrderId: externalOrderId || null,
            storeName: rpcRes?.restaurante?.name || null
          })
          .catch((err) => {
            console.warn('[Vouchers External API] Aviso envio recibo WhatsApp:', err.message);
          });
      }

      return res.json({
        success: true,
        idempotentReplay: Boolean(rpcRes.idempotent_replay),
        transactionId: rpcRes.transaction_id,
        ledgerHash: rpcRes.ledger_hash,
        channel: normChannel,
        externalOrderId: externalOrderId || null,
        debitedAmount: Number(rpcRes.debited_amount ?? 0),
        voucherBalanceBefore: Number(rpcRes.voucher_balance_before ?? 0),
        voucherBalanceAfter: Number(rpcRes.voucher_balance_after ?? 0),
        customerRemainingToPay: Number(rpcRes.customer_remaining_to_pay ?? 0),
        voucher: sanitizeVoucherOutput(rpcRes.voucher),
        restaurante: rpcRes.restaurante
      });
    } catch (err) {
      return res.status(err.status || 400).json({ success: false, error: err.message });
    }
  });

  router.post('/external/reverse', async (req, res) => {
    try {
      const {
        transactionId = null,
        externalOrderId = null,
        code = null,
        reason = 'Estorno solicitado via API Externa (pedido cancelado)',
        operatorName = null,
        idempotencyKey = null
      } = req.body || {};

      const authCtx = await verifyExternalIntegrationAuth(req);

      if (!transactionId && !externalOrderId) {
        return res.status(400).json({
          error: 'Informe transactionId ou externalOrderId para localizar a transação a ser estornada.'
        });
      }

      const effectiveIdempotencyKey = String(
        req.headers['idempotency-key'] || idempotencyKey || ''
      ).trim() || null;

      const cleanCode = code ? extractCleanVoucherCode(code) : null;

      const { data: rpcRes, error: rpcErr } = await supabaseClient.rpc(
        'voucher_reverse_redemption_atomic',
        {
          p_tenant_id: authCtx.tenantId,
          p_transaction_id: transactionId ? String(transactionId).trim() : null,
          p_pedido_externo: externalOrderId ? String(externalOrderId).trim() : null,
          p_voucher_token: cleanCode,
          p_motivo: reason,
          p_operador: String(operatorName || '').trim() || `Estorno (${authCtx.keyName || 'API Externa'})`,
          p_idempotency_key: effectiveIdempotencyKey
        }
      );

      if (rpcErr) {
        return res.status(400).json({ success: false, error: rpcErr.message });
      }

      return res.json({
        success: true,
        idempotentReplay: Boolean(rpcRes.idempotent_replay),
        reversalTransactionId: rpcRes.reversal_transaction_id,
        ledgerHash: rpcRes.ledger_hash,
        refundedAmount: Number(rpcRes.refunded_amount ?? 0),
        voucherBalanceAfter: Number(rpcRes.voucher_balance_after ?? 0),
        voucher: sanitizeVoucherOutput(rpcRes.voucher)
      });
    } catch (err) {
      return res.status(err.status || 400).json({ success: false, error: err.message });
    }
  });

  router.get('/external/ledger', async (req, res) => {
    try {
      const authCtx = await verifyExternalIntegrationAuth(req);
      const limit = Math.min(Math.max(Number(req.query?.limit) || 50, 1), 200);
      const externalOrderId = req.query?.externalOrderId ? String(req.query.externalOrderId).trim() : null;

      let query = supabaseClient
        .from('voucher_events')
        .select(
          'id, ledger_seq, voucher_id, voucher_token, empresa_id, tipo_operacao, natureza, valor, saldo_anterior, saldo_posterior, origem_canal, referencia_externa, beneficiario_nome, empresa_origem, status_anterior, status_novo, usuario_responsavel, motivo, prev_hash, hash_transacao, data_hora'
        )
        .eq('tenant_id', String(authCtx.tenantId))
        .in('tipo_operacao', ['RESGATADO', 'CONSUMO_PARCIAL', 'ESTORNO_CONSUMO_API']);

      if (externalOrderId) {
        query = query.eq('referencia_externa', externalOrderId);
      }

      const { data, error } = await query.order('ledger_seq', { ascending: false }).limit(limit);
      if (error) {
        return res.status(400).json({ error: error.message });
      }

      return res.json({
        success: true,
        count: (data || []).length,
        transactions: data || []
      });
    } catch (err) {
      return res.status(err.status || 401).json({ error: err.message });
    }
  });

  // ==========================================================================
  // C. ROTAS PÚBLICAS, TERMINAL CAIXA, PORTAL WHATSAPP & ADMINISTRAÇÃO
  // ==========================================================================

  // 1. Consulta pública de Voucher + QR Code dinâmico inicial (mantém QR ativo para CRIADO, VISUALIZADO, RESERVADO e PARCIAL)
  router.get('/public/:publicToken', async (req, res) => {
    try {
      const { publicToken } = req.params;
      const { data: pubRes, error: rpcErr } = await supabaseClient.rpc('voucher_get_public', {
        p_token: publicToken
      });

      if (rpcErr || !pubRes?.success || !pubRes.voucher) {
        return res.status(404).json({ error: pubRes?.error || 'Voucher não encontrado ou inválido.' });
      }

      const { data: secRow } = await supabaseClient
        .from('vouchers')
        .select('id, public_token, qr_secret, status, saldo_disponivel, valor_original, valor')
        .eq('id', pubRes.voucher.id)
        .single();

      let qrJwt = null;
      const saldoDisp = Number(secRow?.saldo_disponivel ?? secRow?.valor_original ?? secRow?.valor ?? 0);
      if (
        secRow &&
        !['RESGATADO', 'UTILIZADO', 'CANCELADO', 'EXPIRADO'].includes(secRow.status) &&
        saldoDisp > 0
      ) {
        let secret = secRow.qr_secret;
        if (!secret) {
          secret = crypto.randomBytes(32).toString('hex');
          await supabaseClient.from('vouchers').update({ qr_secret: secret }).eq('id', secRow.id);
        }
        qrJwt = engine.generateQrToken(secRow.id, secRow.public_token, secret, 30);
      }

      return res.json({
        success: true,
        voucher: sanitizeVoucherOutput(pubRes.voucher),
        campanha: pubRes.campanha,
        restaurante: pubRes.restaurante,
        qrJwt,
        expiresInSeconds: 30
      });
    } catch (err) {
      console.error('[Vouchers API] Erro ao consultar voucher público:', err);
      return res.status(500).json({ error: err.message });
    }
  });

  // 2. Renovação dinâmica do QR Code JWT (POST e GET alias usados pelo VoucherViewer)
  async function handleRenewQr(req, res) {
    try {
      const publicToken = String(req.params.publicToken || '').trim();
      const { data: voucher, error } = await supabaseClient
        .from('vouchers')
        .select('id, public_token, qr_secret, status, validade_fim, saldo_disponivel, valor_original, valor')
        .or(`public_token.ilike.${publicToken},id.eq.${publicToken}`)
        .limit(1)
        .maybeSingle();

      if (error || !voucher) {
        return res.status(404).json({ error: 'Voucher não encontrado.' });
      }

      const saldoDisp = Number(voucher.saldo_disponivel ?? voucher.valor_original ?? voucher.valor ?? 0);
      if (['RESGATADO', 'UTILIZADO', 'CANCELADO', 'EXPIRADO'].includes(voucher.status) || saldoDisp <= 0) {
        return res.status(400).json({ error: `Voucher está ${voucher.status}. QR dinâmico encerrado.` });
      }

      let secret = voucher.qr_secret;
      if (!secret) {
        secret = crypto.randomBytes(32).toString('hex');
        await supabaseClient.from('vouchers').update({ qr_secret: secret }).eq('id', voucher.id);
      }

      const qrJwt = engine.generateQrToken(voucher.id, voucher.public_token, secret, 30);
      return res.json({
        success: true,
        qrJwt,
        token: qrJwt,
        expiresInSeconds: 30
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  router.post('/public/:publicToken/token', handleRenewQr);
  router.get('/renew-qr/:publicToken', handleRenewQr);

  // 3. Passo 1 do Resgate: Reserva atômica com verificação HMAC (quando JWT) e autenticação do terminal
  router.post('/redeem/reserve', async (req, res) => {
    try {
      const { token, atendenteId = 'CAIXA_PRINCIPAL', tenantId = null, terminalPin = null } = req.body || {};
      if (!token) {
        return res.status(400).json({ error: 'Token do voucher ou QR Code é obrigatório.' });
      }

      const { clean, lookupKey } = parseAndPrepareVoucherLookup(token);
      const { voucher } = await engine.loadVoucherGraphByTokenOrId(lookupKey);
      await verifyScannerAuth(req, voucher.tenant_id, terminalPin);

      const result = await engine.reserveVoucher(clean, atendenteId, {
        expectedTenantId: tenantId || voucher.tenant_id,
        terminalPin: terminalPin || null
      });
      return res.json({
        ...result,
        voucher: sanitizeVoucherOutput(result.voucher)
      });
    } catch (err) {
      const status = err.status || 400;
      console.error('[Vouchers API] Falha na reserva do voucher:', err.message);
      return res.status(status).json({ error: err.message });
    }
  });

  // 4. Passo 2 do Resgate: Baixa Definitiva ou Consumo Parcial Atômico no Terminal Caixa
  router.post('/redeem/confirm', async (req, res) => {
    try {
      const {
        voucherId,
        token,
        publicToken,
        id,
        amount = null,
        capAtAvailableBalance = false,
        channel = 'TERMINAL_CAIXA',
        externalOrderId = null,
        idempotencyKey = null,
        atendenteId = 'CAIXA_PRINCIPAL',
        tenantId = null,
        terminalPin = null
      } = req.body || {};

      const effectiveVoucherId = voucherId || token || publicToken || id;
      if (!effectiveVoucherId) {
        return res.status(400).json({ error: 'voucherId, token ou id é obrigatório para confirmação da baixa.' });
      }

      const { clean, lookupKey } = parseAndPrepareVoucherLookup(effectiveVoucherId);
      const { voucher } = await engine.loadVoucherGraphByTokenOrId(lookupKey);
      await verifyScannerAuth(req, voucher.tenant_id, terminalPin);

      const effectiveIdempotencyKey =
        String(req.headers['idempotency-key'] || idempotencyKey || '').trim() || null;

      const result = await engine.confirmRedeem(clean, atendenteId, {
        expectedTenantId: tenantId || voucher.tenant_id,
        terminalPin: terminalPin || null,
        amount,
        capAtAvailableBalance,
        channel,
        externalOrderId,
        idempotencyKey: effectiveIdempotencyKey
      });
      return res.json({
        ...result,
        voucher: sanitizeVoucherOutput(result.voucher)
      });
    } catch (err) {
      const status = err.status || 400;
      console.error('[Vouchers API] Falha na confirmação do resgate:', err.message);
      return res.status(status).json({ error: err.message });
    }
  });

  // 5. Envio pelo Portal B2B (autenticado por x-portal-token com Google verificado, dispara pela instância da loja host)
  router.post('/portal/send-whatsapp', async (req, res) => {
    try {
      const portalSession = await verifyPortalSession(req);
      const { voucherId, voucherIds } = req.body || {};
      const ids = Array.isArray(voucherIds) ? voucherIds : voucherId ? [voucherId] : [];

      if (ids.length === 0 || ids.length > 100) {
        return res.status(400).json({ error: 'Informe entre 1 e 100 vouchers para envio.' });
      }

      const results = [];
      for (let i = 0; i < ids.length; i++) {
        try {
          const r = await engine.dispatchVoucherWhatsApp(ids[i], null, portalSession);
          results.push({ id: ids[i], success: true, ...r });
        } catch (e) {
          results.push({ id: ids[i], success: false, error: e.message });
        }
        if (i < ids.length - 1) {
          await new Promise((r) => setTimeout(r, 900));
        }
      }

      const sentCount = results.filter((r) => r.success).length;
      return res.json({
        success: sentCount > 0,
        sentCount,
        failedCount: results.length - sentCount,
        results
      });
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // 6. Disparo em lote pelo Painel Admin
  router.post('/batch/send-whatsapp', async (req, res) => {
    try {
      const { tenantId, voucherIds = [], instanceId = null } = req.body || {};
      await verifyMerchantAccess(req, tenantId);

      if (!Array.isArray(voucherIds) || voucherIds.length === 0 || voucherIds.length > 200) {
        return res.status(400).json({ error: 'Informe entre 1 e 200 voucherIds para disparo em lote.' });
      }

      const results = [];
      for (let i = 0; i < voucherIds.length; i++) {
        const vid = voucherIds[i];
        try {
          const { voucher } = await engine.loadVoucherGraphByTokenOrId(vid);
          if (voucher.tenant_id !== tenantId) {
            throw new Error('Voucher pertence a outra loja.');
          }
          const r = await engine.dispatchVoucherWhatsApp(voucher.id, instanceId, null);
          results.push({ id: vid, success: true, ...r });
        } catch (e) {
          results.push({ id: vid, success: false, error: e.message });
        }
        if (i < voucherIds.length - 1) {
          await new Promise((r) => setTimeout(r, 1000));
        }
      }

      const sentCount = results.filter((r) => r.success).length;
      return res.json({
        success: sentCount > 0,
        sentCount,
        failedCount: results.length - sentCount,
        results
      });
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // 7. Envio das credenciais do Portal B2B ao WhatsApp da empresa parceira
  router.post('/tenant/send-access-whatsapp', async (req, res) => {
    try {
      const { tenantId, empresaId, plainPassword = null, instanceId = null, portalUrl = null } = req.body || {};
      await verifyMerchantAccess(req, tenantId);

      if (!empresaId) {
        return res.status(400).json({ error: 'empresaId é obrigatório.' });
      }

      const result = await engine.dispatchPartnerAccessWhatsApp(
        tenantId,
        empresaId,
        plainPassword,
        instanceId,
        portalUrl
      );
      return res.json(result);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // 8. Geração em lote delegada à RPC atômica
  router.post('/generate-batch', async (req, res) => {
    try {
      const {
        tenantId,
        campanhaId = null,
        empresaId = null,
        quantidade = 1,
        valor = 50.0,
        validadeFim,
        observacoes = null,
        items = null
      } = req.body || {};

      await verifyMerchantAccess(req, tenantId);

      if (!validadeFim) {
        return res.status(400).json({ error: 'validadeFim é obrigatório.' });
      }

      const batchItems =
        Array.isArray(items) && items.length > 0
          ? items
          : Array.from({ length: Math.min(Math.max(Number(quantidade) || 1, 1), 200) }, (_, idx) => ({
              beneficiario_nome: `Beneficiário Lote #${idx + 1}`,
              valor: Number(valor)
            }));

      const { data, error } = await supabaseClient.rpc('voucher_merchant_issue_vouchers', {
        p_tenant_id: tenantId,
        p_empresa_id: empresaId || null,
        p_campanha_id: campanhaId || null,
        p_items: batchItems,
        p_validade_fim: validadeFim,
        p_observacoes: observacoes || 'Lote gerado via API Gateway',
        p_usuario_responsavel: 'API Gateway'
      });

      if (error) throw error;

      return res.json({
        success: true,
        totalGerados: data?.vouchers?.length || 0,
        vouchers: data?.vouchers || []
      });
    } catch (err) {
      console.error('[Vouchers API] Erro ao gerar lote:', err);
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  // 9. Disparo de WhatsApp unitário pelo Painel Admin (registrado após rotas fixas)
  router.post('/:id/send-whatsapp', async (req, res) => {
    try {
      const { id } = req.params;
      const { instanceId } = req.body || {};

      const { voucher } = await engine.loadVoucherGraphByTokenOrId(id);
      await verifyMerchantAccess(req, voucher.tenant_id);

      const result = await engine.dispatchVoucherWhatsApp(voucher.id, instanceId || null, null);
      return res.json(result);
    } catch (err) {
      console.error('[Vouchers API] Erro ao disparar WhatsApp:', err);
      return res.status(err.status || 500).json({ error: err.message });
    }
  });

  return router;
}

const router = createVoucherRouter();
export default router;
