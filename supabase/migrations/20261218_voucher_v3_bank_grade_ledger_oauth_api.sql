-- ============================================================================
-- X-POINT / CHATBOOT — VOUCHER MANAGEMENT v3: BANK-GRADE CORE LEDGER,
-- MANDATORY 1ST-ACCESS GOOGLE OAUTH BINDING, VIRTUAL CURRENCY PARTIAL/FULL
-- REDEMPTION & SCOPED EXTERNAL API KEYS (GASTROFOOD / TOTEM / PDV)
-- 100% Idempotent & backward-compatible with live production data.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- Temporarily drop immutability trigger during idempotent migration / backfill
DROP TRIGGER IF EXISTS trg_voucher_events_immutable ON public.voucher_events;
DROP TRIGGER IF EXISTS trg_voucher_events_hash_chain ON public.voucher_events;

-- ----------------------------------------------------------------------------
-- 1. SCHEMA EVOLUTION & FINANCIAL INVARIANTS
-- ----------------------------------------------------------------------------

-- 1.1 Partner Companies: Google OAuth 2-Stage Security & Non-Negative Balance
ALTER TABLE public.voucher_empresas_parceiras
  ADD COLUMN IF NOT EXISTS google_email text,
  ADD COLUMN IF NOT EXISTS google_uid text,
  ADD COLUMN IF NOT EXISTS google_nome text,
  ADD COLUMN IF NOT EXISTS google_linked_at timestamptz,
  ADD COLUMN IF NOT EXISTS exigir_vinculo_google boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS primeiro_acesso_concluido boolean NOT NULL DEFAULT false;

UPDATE public.voucher_empresas_parceiras
SET
  saldo_credito = GREATEST(ROUND(COALESCE(saldo_credito, saldo_global, 0.00), 2), 0.00),
  saldo_global = GREATEST(ROUND(COALESCE(saldo_credito, saldo_global, 0.00), 2), 0.00),
  credito_total_concedido = GREATEST(ROUND(COALESCE(credito_total_concedido, saldo_credito, saldo_global, 0.00), 2), 0.00);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_voucher_empresa_saldo_nonneg'
      AND conrelid = 'public.voucher_empresas_parceiras'::regclass
  ) THEN
    ALTER TABLE public.voucher_empresas_parceiras
      ADD CONSTRAINT chk_voucher_empresa_saldo_nonneg
      CHECK (COALESCE(saldo_credito, 0) >= 0 AND COALESCE(saldo_global, 0) >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_voucher_empresas_google_email
  ON public.voucher_empresas_parceiras (lower(trim(google_email)))
  WHERE google_email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_voucher_empresas_tenant_google_email
  ON public.voucher_empresas_parceiras (tenant_id, lower(trim(google_email)))
  WHERE COALESCE(trim(google_email), '') <> '';

-- 1.2 Partner Portal Sessions: Track Auth Method & Google Verification Gate
ALTER TABLE public.voucher_portal_sessions
  ADD COLUMN IF NOT EXISTS auth_method text NOT NULL DEFAULT 'PASSWORD',
  ADD COLUMN IF NOT EXISTS google_verified boolean NOT NULL DEFAULT false;

-- 1.3 Vouchers: Virtual Currency Balance (Original, Used, Available, Partial Mode)
ALTER TABLE public.vouchers
  ADD COLUMN IF NOT EXISTS valor_original numeric(10,2),
  ADD COLUMN IF NOT EXISTS valor_utilizado numeric(10,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS saldo_disponivel numeric(10,2),
  ADD COLUMN IF NOT EXISTS permite_uso_parcial boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS ultimo_canal_resgate text,
  ADD COLUMN IF NOT EXISTS ultimo_pedido_externo text;

UPDATE public.vouchers
SET
  valor = ROUND(GREATEST(COALESCE(valor, 0.01), 0.01), 2),
  valor_original = ROUND(GREATEST(COALESCE(valor_original, valor, 0.01), 0.01), 2),
  valor_utilizado = CASE
    WHEN upper(COALESCE(status, '')) IN ('RESGATADO', 'UTILIZADO')
      THEN ROUND(GREATEST(COALESCE(valor_original, valor, 0.01), 0.01), 2)
    WHEN upper(COALESCE(status, '')) = 'CANCELADO'
      THEN ROUND(LEAST(GREATEST(COALESCE(valor_utilizado, 0.00), 0.00), GREATEST(COALESCE(valor_original, valor, 0.01), 0.01)), 2)
    ELSE ROUND(LEAST(GREATEST(COALESCE(valor_utilizado, 0.00), 0.00), GREATEST(COALESCE(valor_original, valor, 0.01), 0.01)), 2)
  END
WHERE valor_original IS NULL OR saldo_disponivel IS NULL;

UPDATE public.vouchers
SET saldo_disponivel = CASE
  WHEN upper(COALESCE(status, '')) IN ('RESGATADO', 'UTILIZADO', 'CANCELADO')
    THEN 0.00
  ELSE ROUND(GREATEST(valor_original - COALESCE(valor_utilizado, 0.00), 0.00), 2)
END
WHERE saldo_disponivel IS NULL
   OR (upper(COALESCE(status, '')) IN ('RESGATADO', 'UTILIZADO', 'CANCELADO') AND saldo_disponivel <> 0)
   OR (upper(COALESCE(status, '')) NOT IN ('RESGATADO', 'UTILIZADO', 'CANCELADO') AND ROUND(COALESCE(valor_utilizado, 0) + COALESCE(saldo_disponivel, 0), 2) <> ROUND(valor_original, 2));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_vouchers_conservation_of_value'
      AND conrelid = 'public.vouchers'::regclass
  ) THEN
    ALTER TABLE public.vouchers
      ADD CONSTRAINT chk_vouchers_conservation_of_value
      CHECK (
        valor_original > 0
        AND valor_utilizado >= 0
        AND saldo_disponivel >= 0
        AND valor_utilizado <= valor_original
        AND (
          (upper(status) = 'CANCELADO' AND saldo_disponivel = 0)
          OR (upper(status) <> 'CANCELADO' AND ROUND(valor_utilizado + saldo_disponivel, 2) = ROUND(valor_original, 2))
        )
      );
  END IF;
END $$;

-- 1.4 Bank-Grade Append-Only Ledger (voucher_events)
CREATE SEQUENCE IF NOT EXISTS public.voucher_events_ledger_seq;

ALTER TABLE public.voucher_events
  ADD COLUMN IF NOT EXISTS ledger_seq bigint DEFAULT nextval('public.voucher_events_ledger_seq'),
  ADD COLUMN IF NOT EXISTS prev_hash text,
  ADD COLUMN IF NOT EXISTS natureza text NOT NULL DEFAULT 'NEUTRO',
  ADD COLUMN IF NOT EXISTS saldo_anterior numeric(10,2),
  ADD COLUMN IF NOT EXISTS saldo_posterior numeric(10,2),
  ADD COLUMN IF NOT EXISTS origem_canal text DEFAULT 'SISTEMA',
  ADD COLUMN IF NOT EXISTS referencia_externa text,
  ADD COLUMN IF NOT EXISTS idempotency_key text;

UPDATE public.voucher_events
SET tipo_operacao = COALESCE(NULLIF(trim(tipo_operacao), ''), 'WHATSAPP_ENVIADO')
WHERE COALESCE(trim(tipo_operacao), '') = '';

CREATE INDEX IF NOT EXISTS idx_voucher_events_tenant_seq
  ON public.voucher_events (tenant_id, ledger_seq DESC);

CREATE UNIQUE INDEX IF NOT EXISTS uq_voucher_events_tenant_idempotency
  ON public.voucher_events (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL AND trim(idempotency_key) <> '';

CREATE INDEX IF NOT EXISTS idx_voucher_events_external_ref
  ON public.voucher_events (tenant_id, referencia_externa)
  WHERE referencia_externa IS NOT NULL;

-- 1.5 Scoped External API Keys (GastroFood / Totem / PDV ERP)
CREATE TABLE IF NOT EXISTS public.voucher_api_keys (
  id text PRIMARY KEY,
  tenant_id uuid NOT NULL,
  nome text NOT NULL,
  key_prefix text NOT NULL,
  key_hash text NOT NULL UNIQUE,
  canais_permitidos text[] NOT NULL DEFAULT ARRAY['GASTROFOOD', 'TOTEM', 'PDV_RESTAURANTE', 'API_EXTERNA'],
  ativo boolean NOT NULL DEFAULT true,
  criado_por text,
  last_used_at timestamptz,
  last_used_ip text,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.voucher_api_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.voucher_api_keys FROM anon, authenticated;

CREATE INDEX IF NOT EXISTS idx_voucher_api_keys_tenant_ativo
  ON public.voucher_api_keys (tenant_id, ativo);

-- ----------------------------------------------------------------------------
-- 2. BACKFILL MISSING BASELINE PROVENANCE & SHA-256 HASH CHAIN
-- ----------------------------------------------------------------------------

-- Ensure every pre-existing partner company has complete ledger credit provenance matching its live balance + absorbed vouchers
DO $$
DECLARE
  v_emp RECORD;
  v_absorbed numeric(12,2);
  v_credits_logged numeric(12,2);
  v_debits_logged numeric(12,2);
  v_expected_total numeric(12,2);
  v_gap numeric(12,2);
  v_ev_id text;
BEGIN
  FOR v_emp IN SELECT * FROM public.voucher_empresas_parceiras LOOP
    SELECT COALESCE(SUM(
      CASE
        WHEN upper(status) = 'CANCELADO' THEN COALESCE(valor_utilizado, 0)
        ELSE COALESCE(valor_original, valor, 0)
      END
    ), 0.00)
    INTO v_absorbed
    FROM public.vouchers
    WHERE empresa_id = v_emp.id AND tenant_id = v_emp.tenant_id;

    SELECT COALESCE(SUM(COALESCE(valor, 0)), 0.00)
    INTO v_credits_logged
    FROM public.voucher_events
    WHERE tenant_id = v_emp.tenant_id::text
      AND empresa_id = v_emp.id
      AND tipo_operacao IN (
        'CREDITO_INICIAL',
        'CREDITO_ABERTURA_AUDITORIA',
        'RECARGA_CREDITO',
        'RECARGA_CORTESIA',
        'RENOVACAO_MENSAL',
        'COMPRA_CREDITO_APROVADA'
      );

    SELECT COALESCE(SUM(COALESCE(valor, 0)), 0.00)
    INTO v_debits_logged
    FROM public.voucher_events
    WHERE tenant_id = v_emp.tenant_id::text
      AND empresa_id = v_emp.id
      AND tipo_operacao IN ('AJUSTE_SALDO', 'AJUSTE_SALDO_DEBITO');

    v_expected_total := ROUND(COALESCE(v_emp.saldo_credito, 0) + v_absorbed, 2);
    v_gap := ROUND(v_expected_total - (v_credits_logged - v_debits_logged), 2);

    IF v_gap > 0.009 THEN
      v_ev_id := 'ev-base-' || substr(md5(v_emp.id || v_emp.tenant_id::text), 1, 10);
      IF NOT EXISTS (SELECT 1 FROM public.voucher_events WHERE id = v_ev_id) THEN
        INSERT INTO public.voucher_events (
          id, tenant_id, voucher_id, voucher_token, empresa_id, tipo_operacao,
          natureza, valor, saldo_anterior, saldo_posterior,
          beneficiario_nome, empresa_origem, status_anterior, status_novo,
          data_hora, usuario_responsavel, origem_canal, motivo, payload, created_at
        ) VALUES (
          v_ev_id,
          v_emp.tenant_id::text,
          NULL,
          NULL,
          v_emp.id,
          'CREDITO_ABERTURA_AUDITORIA',
          'CREDITO',
          v_gap,
          0.00,
          v_gap,
          COALESCE(v_emp.nome_fantasia, v_emp.razao_social),
          COALESCE(v_emp.nome_fantasia, v_emp.razao_social),
          'ABERTURA_LEDGER_V3',
          'SALDO_AUDITADO',
          COALESCE(v_emp.created_at, now()),
          'Auditoria Bancária v3',
          'SISTEMA',
          format('Lastro de abertura auditado da carteira corporativa: R$ %s', to_char(v_gap, 'FM999999990.00')),
          jsonb_build_object('baseline_audit', true, 'valor_lastreado', v_gap),
          COALESCE(v_emp.created_at, now())
        );
      END IF;
    END IF;
  END LOOP;
END $$;

-- Canonical SHA-256 hash computation helper for ledger rows
CREATE OR REPLACE FUNCTION public._voucher_compute_event_hash(
  p_prev_hash text,
  p_ledger_seq bigint,
  p_id text,
  p_tenant_id text,
  p_empresa_id text,
  p_voucher_id text,
  p_tipo_operacao text,
  p_valor numeric
)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions
AS $fn$
  SELECT encode(
    extensions.digest(
      concat_ws(
        '|',
        COALESCE(p_prev_hash, 'GENESIS'),
        COALESCE(p_ledger_seq::text, '0'),
        COALESCE(p_id, ''),
        COALESCE(p_tenant_id, ''),
        COALESCE(p_empresa_id, ''),
        COALESCE(p_voucher_id, ''),
        COALESCE(p_tipo_operacao, 'EVENTO'),
        to_char(ROUND(COALESCE(p_valor, 0), 2), 'FM9999999990.00')
      ),
      'sha256'
    ),
    'hex'
  );
$fn$;

-- Reassign sequential ledger_seq in chronological order and build clean SHA-256 hash chain on existing rows
DO $$
DECLARE
  v_t RECORD;
  v_ev RECORD;
  v_prev text;
  v_new_hash text;
  v_seq bigint := 0;
BEGIN
  SELECT COALESCE(MAX(ledger_seq), 0) INTO v_seq FROM public.voucher_events;

  -- Rebuild hash chain per tenant ordered by created_at ASC, id ASC if any row lacks 64-char sha256 hash
  IF EXISTS (
    SELECT 1 FROM public.voucher_events
    WHERE prev_hash IS NULL OR hash_transacao IS NULL OR length(COALESCE(hash_transacao, '')) <> 64
  ) THEN
    v_seq := 0;
    FOR v_ev IN
      SELECT id
      FROM public.voucher_events
      ORDER BY created_at ASC NULLS FIRST, id ASC
    LOOP
      v_seq := v_seq + 1;
      UPDATE public.voucher_events SET ledger_seq = v_seq WHERE id = v_ev.id;
    END LOOP;

    IF v_seq > 0 THEN
      PERFORM setval('public.voucher_events_ledger_seq', v_seq, true);
    END IF;

    FOR v_t IN SELECT DISTINCT tenant_id FROM public.voucher_events WHERE tenant_id IS NOT NULL LOOP
      v_prev := 'GENESIS';
      FOR v_ev IN
        SELECT *
        FROM public.voucher_events
        WHERE tenant_id = v_t.tenant_id
        ORDER BY ledger_seq ASC
      LOOP
        v_new_hash := public._voucher_compute_event_hash(
          v_prev,
          v_ev.ledger_seq,
          v_ev.id,
          v_ev.tenant_id,
          v_ev.empresa_id,
          v_ev.voucher_id,
          v_ev.tipo_operacao,
          v_ev.valor
        );
        UPDATE public.voucher_events
        SET
          prev_hash = v_prev,
          hash_transacao = v_new_hash,
          natureza = CASE
            WHEN natureza <> 'NEUTRO' THEN natureza
            WHEN tipo_operacao IN ('CREDITO_INICIAL', 'CREDITO_ABERTURA_AUDITORIA', 'RECARGA_CREDITO', 'RECARGA_CORTESIA', 'RENOVACAO_MENSAL', 'COMPRA_CREDITO_APROVADA', 'ESTORNADO_CANCELAMENTO', 'ESTORNO_CONSUMO_API') THEN 'CREDITO'
            WHEN tipo_operacao IN ('EMITIDO_PORTAL', 'EMITIDO_EMPRESA_PARCEIRA', 'REATIVACAO_COBRANCA', 'RESGATADO', 'CONSUMO_PARCIAL', 'AJUSTE_SALDO', 'AJUSTE_SALDO_DEBITO') THEN 'DEBITO'
            ELSE 'NEUTRO'
          END
        WHERE id = v_ev.id;
        v_prev := v_new_hash;
      END LOOP;
    END LOOP;
  END IF;
END $$;

-- Trigger 1: Automatic serialized SHA-256 hash chaining on every INSERT into voucher_events
CREATE OR REPLACE FUNCTION public._trg_fn_voucher_events_hash_chain()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_prev text;
BEGIN
  NEW.tenant_id := COALESCE(NULLIF(trim(NEW.tenant_id), ''), 'GLOBAL');
  NEW.tipo_operacao := COALESCE(NULLIF(trim(NEW.tipo_operacao), ''), 'EVENTO');
  NEW.valor := ROUND(COALESCE(NEW.valor, 0.00), 2);

  -- Serialize hash chain writes per tenant within transaction to prevent forks
  PERFORM pg_advisory_xact_lock(20261218, hashtext(NEW.tenant_id));

  NEW.ledger_seq := nextval('public.voucher_events_ledger_seq');

  SELECT e.hash_transacao INTO v_prev
  FROM public.voucher_events e
  WHERE e.tenant_id = NEW.tenant_id
  ORDER BY e.ledger_seq DESC
  LIMIT 1;

  NEW.prev_hash := COALESCE(v_prev, 'GENESIS');

  IF COALESCE(NEW.natureza, 'NEUTRO') = 'NEUTRO' THEN
    NEW.natureza := CASE
      WHEN NEW.tipo_operacao IN ('CREDITO_INICIAL', 'CREDITO_ABERTURA_AUDITORIA', 'RECARGA_CREDITO', 'RECARGA_CORTESIA', 'RENOVACAO_MENSAL', 'COMPRA_CREDITO_APROVADA', 'ESTORNADO_CANCELAMENTO', 'ESTORNO_CONSUMO_API') THEN 'CREDITO'
      WHEN NEW.tipo_operacao IN ('EMITIDO_PORTAL', 'EMITIDO_EMPRESA_PARCEIRA', 'REATIVACAO_COBRANCA', 'RESGATADO', 'CONSUMO_PARCIAL', 'AJUSTE_SALDO', 'AJUSTE_SALDO_DEBITO') THEN 'DEBITO'
      ELSE 'NEUTRO'
    END;
  END IF;

  NEW.hash_transacao := public._voucher_compute_event_hash(
    NEW.prev_hash,
    NEW.ledger_seq,
    NEW.id,
    NEW.tenant_id,
    NEW.empresa_id,
    NEW.voucher_id,
    NEW.tipo_operacao,
    NEW.valor
  );

  RETURN NEW;
END;
$fn$;

CREATE TRIGGER trg_voucher_events_hash_chain
  BEFORE INSERT ON public.voucher_events
  FOR EACH ROW
  EXECUTE FUNCTION public._trg_fn_voucher_events_hash_chain();

-- Trigger 2: Append-Only Immutability on voucher_events (zero UPDATE or DELETE allowed)
CREATE OR REPLACE FUNCTION public._trg_fn_voucher_events_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION 'Bloqueio Bancário Antifraude: o extrato/ledger (voucher_events) é imutável e não permite alteração ou exclusão de registros.';
END;
$fn$;

CREATE TRIGGER trg_voucher_events_immutable
  BEFORE UPDATE OR DELETE ON public.voucher_events
  FOR EACH ROW
  EXECUTE FUNCTION public._trg_fn_voucher_events_immutable();

-- ----------------------------------------------------------------------------
-- 3. LOCK DOWN DIRECT TABLE MUTATIONS (ZERO DEVTOOLS / POSTGREST BYPASS)
-- ----------------------------------------------------------------------------
-- All mutations MUST pass through atomic SECURITY DEFINER stored procedures or service_role backend!

REVOKE ALL ON public.voucher_empresas_parceiras FROM anon, authenticated;
REVOKE ALL ON public.voucher_campanhas FROM anon, authenticated;
REVOKE ALL ON public.voucher_colaboradores FROM anon, authenticated;
REVOKE ALL ON public.vouchers FROM anon, authenticated;
REVOKE ALL ON public.voucher_events FROM anon, authenticated;
REVOKE ALL ON public.voucher_portal_sessions FROM anon, authenticated;
REVOKE ALL ON public.voucher_credit_orders FROM anon, authenticated;
REVOKE ALL ON public.voucher_api_keys FROM anon, authenticated;

-- Grant strictly read-only SELECT (excluding sensitive secret columns) to authenticated tenant users
GRANT SELECT (
  id, tenant_id, razao_social, nome_fantasia, cnpj, contato_nome, contato_whatsapp,
  email_empresa, login_usuario, saldo_global, saldo_credito, credito_total_concedido,
  credito_inicio, credito_fim, ativo, limite_vouchers,
  credito_mensal_ativo, valor_credito_mensal, dia_renovacao_mensal, modo_renovacao_mensal,
  ultima_renovacao_competencia, permitir_compra_creditos, desconto_compra_percent,
  google_email, google_nome, google_linked_at, exigir_vinculo_google, primeiro_acesso_concluido,
  cep, logradouro, numero, complemento, bairro, municipio, uf,
  telefone_empresa, atividade_principal, natureza_juridica, data_abertura_cnpj, status_cnpj,
  created_at, updated_at
) ON public.voucher_empresas_parceiras TO authenticated;

GRANT SELECT ON public.voucher_campanhas TO authenticated;
GRANT SELECT ON public.voucher_colaboradores TO authenticated;
GRANT SELECT (
  id, tenant_id, empresa_id, campanha_id, campanha_nome, colaborador_id, public_token,
  valor, valor_original, valor_utilizado, saldo_disponivel, permite_uso_parcial,
  status, beneficiario_nome, beneficiario_whatsapp, empresa_nome, empresa_razao_social,
  observacoes, validade_fim, lock_until, mensagem_envio_status, mensagem_envio_erro,
  mensagem_enviada_em, data_cancelamento, data_resgate, atendente_id,
  ultimo_canal_resgate, ultimo_pedido_externo, created_at, updated_at
) ON public.vouchers TO authenticated;
GRANT SELECT ON public.voucher_events TO authenticated;
GRANT SELECT ON public.voucher_credit_orders TO authenticated;

-- Update RLS policies to FOR SELECT ONLY for authenticated
DROP POLICY IF EXISTS "voucher_empresas_tenant_auth" ON public.voucher_empresas_parceiras;
DROP POLICY IF EXISTS "voucher_campanhas_tenant_auth" ON public.voucher_campanhas;
DROP POLICY IF EXISTS "voucher_colaboradores_tenant_auth" ON public.voucher_colaboradores;
DROP POLICY IF EXISTS "vouchers_tenant_auth" ON public.vouchers;
DROP POLICY IF EXISTS "voucher_events_tenant_auth" ON public.voucher_events;
DROP POLICY IF EXISTS "voucher_credit_orders_tenant_auth" ON public.voucher_credit_orders;

CREATE POLICY "voucher_empresas_tenant_auth" ON public.voucher_empresas_parceiras
  FOR SELECT TO authenticated
  USING (public.voucher_user_has_tenant_access(tenant_id));

CREATE POLICY "voucher_campanhas_tenant_auth" ON public.voucher_campanhas
  FOR SELECT TO authenticated
  USING (public.voucher_user_has_tenant_access(tenant_id));

CREATE POLICY "voucher_colaboradores_tenant_auth" ON public.voucher_colaboradores
  FOR SELECT TO authenticated
  USING (public.voucher_user_has_tenant_access(tenant_id));

CREATE POLICY "vouchers_tenant_auth" ON public.vouchers
  FOR SELECT TO authenticated
  USING (public.voucher_user_has_tenant_access(tenant_id));

CREATE POLICY "voucher_events_tenant_auth" ON public.voucher_events
  FOR SELECT TO authenticated
  USING (public.voucher_user_has_tenant_access_text(tenant_id));

CREATE POLICY "voucher_credit_orders_tenant_auth" ON public.voucher_credit_orders
  FOR SELECT TO authenticated
  USING (public.voucher_user_has_tenant_access(tenant_id));

-- Update sanitizer helper to expose Google link metadata safely (never password/hashes)
CREATE OR REPLACE FUNCTION public.voucher_sanitize_partner(p_row public.voucher_empresas_parceiras)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $fn$
  SELECT (to_jsonb(p_row) - 'login_senha' - 'senha_hash' - 'google_uid') || jsonb_build_object(
    'tem_senha_configurada', (COALESCE(p_row.senha_hash, '') <> ''),
    'google_vinculado', (COALESCE(trim(p_row.google_email), '') <> '')
  );
$fn$;

-- ----------------------------------------------------------------------------
-- 4. PORTAL B2B 2-STAGE AUTHENTICATION (1ST ACCESS PASSWORD -> MANDATORY GOOGLE)
-- ----------------------------------------------------------------------------

-- Onboarding resolver: validates token even before Google link is completed (used ONLY by dashboard view & Google link completion)
CREATE OR REPLACE FUNCTION public._voucher_resolve_portal_session_raw(
  p_portal_token text,
  p_require_google_verified boolean DEFAULT true
)
RETURNS public.voucher_empresas_parceiras
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_hash text;
  v_sess public.voucher_portal_sessions%ROWTYPE;
  v_emp public.voucher_empresas_parceiras%ROWTYPE;
BEGIN
  IF COALESCE(trim(p_portal_token), '') = '' THEN
    RAISE EXCEPTION 'Sessão do Portal B2B não informada. Faça login novamente.';
  END IF;

  v_hash := encode(extensions.digest(trim(p_portal_token), 'sha256'), 'hex');

  SELECT * INTO v_sess
  FROM public.voucher_portal_sessions
  WHERE token_hash = v_hash
    AND expires_at > now();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sessão do Portal B2B expirada ou inválida. Faça login novamente.';
  END IF;

  SELECT * INTO v_emp
  FROM public.voucher_empresas_parceiras
  WHERE id = v_sess.empresa_id
    AND tenant_id = v_sess.tenant_id;

  IF NOT FOUND OR NOT COALESCE(v_emp.ativo, false) THEN
    RAISE EXCEPTION 'Conta parceira inativa ou removida. Contate o estabelecimento.';
  END IF;

  IF p_require_google_verified AND COALESCE(v_emp.exigir_vinculo_google, true) THEN
    IF COALESCE(trim(v_emp.google_email), '') = '' OR NOT COALESCE(v_sess.google_verified, false) THEN
      RAISE EXCEPTION 'Segurança Financeira Obrigatória: valide e vincule sua Conta Google oficial para liberar movimentações no portal.';
    END IF;
  END IF;

  UPDATE public.voucher_portal_sessions
  SET last_seen_at = now()
  WHERE token_hash = v_hash;

  RETURN v_emp;
END;
$fn$;

-- Strict resolver used by ALL financial / collaborator mutation RPCs in Portal B2B
CREATE OR REPLACE FUNCTION public.voucher_resolve_portal_session(p_portal_token text)
RETURNS public.voucher_empresas_parceiras
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
BEGIN
  RETURN public._voucher_resolve_portal_session_raw(p_portal_token, true);
END;
$fn$;

-- Updated Password Login: permits 1st-access onboarding when Google is not yet bound; requires Google login once bound!
CREATE OR REPLACE FUNCTION public.voucher_portal_login(
  p_usuario text,
  p_senha text,
  p_tenant_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_login text;
  v_digits text;
  v_rec public.voucher_empresas_parceiras%ROWTYPE;
  v_matches jsonb := '[]'::jsonb;
  v_matched_emp public.voucher_empresas_parceiras%ROWTYPE;
  v_match_count int := 0;
  v_store jsonb;
  v_raw_token text;
  v_hash text;
  v_exp timestamptz;
  v_requires_google boolean;
  v_masked_google text;
BEGIN
  v_login := lower(trim(COALESCE(p_usuario, '')));
  v_digits := regexp_replace(v_login, '\D', '', 'g');

  IF v_login = '' OR COALESCE(p_senha, '') = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Informe usuário e senha.');
  END IF;

  FOR v_rec IN
    SELECT e.*
    FROM public.voucher_empresas_parceiras e
    WHERE (p_tenant_id IS NULL OR e.tenant_id = p_tenant_id)
      AND (
        lower(trim(COALESCE(e.login_usuario, ''))) = v_login
        OR lower(trim(COALESCE(e.email_empresa, ''))) = v_login
        OR (v_digits <> '' AND length(v_digits) >= 8 AND regexp_replace(COALESCE(e.cnpj, ''), '\D', '', 'g') = v_digits)
      )
    ORDER BY e.updated_at DESC NULLS LAST, e.created_at DESC
  LOOP
    IF COALESCE(v_rec.senha_hash, '') <> '' THEN
      IF extensions.crypt(p_senha, v_rec.senha_hash) <> v_rec.senha_hash THEN
        CONTINUE;
      END IF;
    ELSIF COALESCE(v_rec.login_senha, '') <> '' AND v_rec.login_senha = p_senha THEN
      UPDATE public.voucher_empresas_parceiras
      SET senha_hash = extensions.crypt(p_senha, extensions.gen_salt('bf', 10)),
          login_senha = NULL
      WHERE id = v_rec.id;
    ELSE
      CONTINUE;
    END IF;

    IF NOT COALESCE(v_rec.ativo, false) THEN
      CONTINUE;
    END IF;

    v_match_count := v_match_count + 1;
    v_matched_emp := v_rec;
    v_store := public.voucher_get_store_profile(v_rec.tenant_id);
    v_matches := v_matches || jsonb_build_object(
      'empresa_id', v_rec.id,
      'tenant_id', v_rec.tenant_id,
      'razao_social', v_rec.razao_social,
      'nome_fantasia', v_rec.nome_fantasia,
      'store_name', COALESCE(v_store->>'name', 'Estabelecimento'),
      'google_vinculado', (COALESCE(trim(v_rec.google_email), '') <> '')
    );
  END LOOP;

  IF v_match_count = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Usuário ou senha incorretos, ou empresa parceira suspensa.');
  END IF;

  IF v_match_count > 1 AND p_tenant_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'status', 'MULTIPLE_STORES',
      'options', v_matches
    );
  END IF;

  -- If Google is ALREADY bound and required, block password-only entry and instruct 1-click Google Sign-In
  IF COALESCE(v_matched_emp.exigir_vinculo_google, true) AND COALESCE(trim(v_matched_emp.google_email), '') <> '' THEN
    v_masked_google := regexp_replace(v_matched_emp.google_email, '(^.{2})[^@]*(@.*$)', '\1***\2');
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GOOGLE_LOGIN_REQUIRED',
      'google_email_hint', v_masked_google,
      'tenant_id', v_matched_emp.tenant_id,
      'error', format('Esta conta corporativa já está protegida pelo Google (%s). Clique em "Entrar com Conta Google" para acessar com segurança.', v_masked_google)
    );
  END IF;

  PERFORM public._voucher_apply_renewal_for_partner(v_matched_emp.id, false);
  SELECT * INTO v_matched_emp FROM public.voucher_empresas_parceiras WHERE id = v_matched_emp.id;

  DELETE FROM public.voucher_portal_sessions
  WHERE empresa_id = v_matched_emp.id
    AND expires_at < now();

  v_requires_google := COALESCE(v_matched_emp.exigir_vinculo_google, true) AND COALESCE(trim(v_matched_emp.google_email), '') = '';

  v_raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_hash := encode(extensions.digest(v_raw_token, 'sha256'), 'hex');
  v_exp := CASE WHEN v_requires_google THEN now() + interval '2 hours' ELSE now() + interval '24 hours' END;

  INSERT INTO public.voucher_portal_sessions (token_hash, empresa_id, tenant_id, expires_at, auth_method, google_verified)
  VALUES (
    v_hash,
    v_matched_emp.id,
    v_matched_emp.tenant_id,
    v_exp,
    CASE WHEN v_requires_google THEN 'PASSWORD_FIRST_ACCESS' ELSE 'PASSWORD' END,
    NOT v_requires_google
  );

  RETURN jsonb_build_object(
    'success', true,
    'portal_token', v_raw_token,
    'expires_at', v_exp,
    'requires_google_link', v_requires_google,
    'empresa', public.voucher_sanitize_partner(v_matched_emp),
    'restaurante', public.voucher_get_store_profile(v_matched_emp.tenant_id)
  );
END;
$fn$;

-- Updated Portal Dashboard: returns requires_google_link status safely without exposing financial mutations until Google is verified
CREATE OR REPLACE FUNCTION public.voucher_portal_get_dashboard(p_portal_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_hash text;
  v_sess public.voucher_portal_sessions%ROWTYPE;
  v_emp public.voucher_empresas_parceiras%ROWTYPE;
  v_requires_google boolean;
BEGIN
  v_emp := public._voucher_resolve_portal_session_raw(p_portal_token, false);
  v_hash := encode(extensions.digest(trim(p_portal_token), 'sha256'), 'hex');
  SELECT * INTO v_sess FROM public.voucher_portal_sessions WHERE token_hash = v_hash;

  v_requires_google := COALESCE(v_emp.exigir_vinculo_google, true)
    AND (COALESCE(trim(v_emp.google_email), '') = '' OR NOT COALESCE(v_sess.google_verified, false));

  IF NOT v_requires_google THEN
    PERFORM public._voucher_apply_renewal_for_partner(v_emp.id, false);
    SELECT * INTO v_emp FROM public.voucher_empresas_parceiras WHERE id = v_emp.id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'requires_google_link', v_requires_google,
    'auth_method', COALESCE(v_sess.auth_method, 'PASSWORD'),
    'empresa', public.voucher_sanitize_partner(v_emp),
    'restaurante', public.voucher_get_store_profile(v_emp.tenant_id),
    'vouchers', CASE WHEN v_requires_google THEN '[]'::jsonb ELSE COALESCE((
      SELECT jsonb_agg(to_jsonb(v) - 'qr_secret' ORDER BY v.created_at DESC)
      FROM public.vouchers v
      WHERE v.empresa_id = v_emp.id AND v.tenant_id = v_emp.tenant_id
    ), '[]'::jsonb) END,
    'colaboradores', CASE WHEN v_requires_google THEN '[]'::jsonb ELSE COALESCE((
      SELECT jsonb_agg(to_jsonb(c) ORDER BY c.nome ASC)
      FROM public.voucher_colaboradores c
      WHERE c.empresa_id = v_emp.id AND c.tenant_id = v_emp.tenant_id
    ), '[]'::jsonb) END,
    'credit_orders', CASE WHEN v_requires_google THEN '[]'::jsonb ELSE COALESCE((
      SELECT jsonb_agg(to_jsonb(o) ORDER BY o.created_at DESC)
      FROM public.voucher_credit_orders o
      WHERE o.empresa_id = v_emp.id AND o.tenant_id = v_emp.tenant_id
    ), '[]'::jsonb) END,
    'events', CASE WHEN v_requires_google THEN '[]'::jsonb ELSE COALESCE((
      SELECT jsonb_agg(to_jsonb(ev) ORDER BY ev.ledger_seq DESC)
      FROM (
        SELECT *
        FROM public.voucher_events e
        WHERE e.tenant_id = v_emp.tenant_id::text
          AND (
            e.empresa_id = v_emp.id
            OR EXISTS (
              SELECT 1 FROM public.vouchers vx
              WHERE vx.id = e.voucher_id AND vx.empresa_id = v_emp.id
            )
          )
        ORDER BY e.ledger_seq DESC NULLS LAST
        LIMIT 120
      ) ev
    ), '[]'::jsonb) END
  );
END;
$fn$;

-- Server-only RPC (service_role ONLY): Completes mandatory 1st-access Google binding using verified Google OAuth identity
CREATE OR REPLACE FUNCTION public.voucher_portal_complete_google_link(
  p_portal_token text,
  p_google_uid text,
  p_google_email text,
  p_google_nome text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_emp public.voucher_empresas_parceiras%ROWTYPE;
  v_email_norm text;
  v_hash text;
  v_ev_id text;
BEGIN
  v_emp := public._voucher_resolve_portal_session_raw(p_portal_token, false);
  v_email_norm := lower(trim(COALESCE(p_google_email, '')));

  IF v_email_norm = '' OR position('@' in v_email_norm) = 0 THEN
    RAISE EXCEPTION 'E-mail Google verificado inválido.';
  END IF;

  IF COALESCE(trim(v_emp.google_email), '') <> '' AND lower(trim(v_emp.google_email)) <> v_email_norm THEN
    RAISE EXCEPTION 'Esta empresa já possui outra Conta Google vinculada (%). Solicite ao estabelecimento o reset de vínculo caso precise trocar.', v_emp.google_email;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.voucher_empresas_parceiras
    WHERE tenant_id = v_emp.tenant_id
      AND id <> v_emp.id
      AND lower(trim(COALESCE(google_email, ''))) = v_email_norm
  ) THEN
    RAISE EXCEPTION 'A conta Google "%" já está vinculada a outra empresa parceira neste estabelecimento.', v_email_norm;
  END IF;

  UPDATE public.voucher_empresas_parceiras
  SET
    google_email = v_email_norm,
    google_uid = NULLIF(trim(COALESCE(p_google_uid, '')), ''),
    google_nome = COALESCE(NULLIF(trim(COALESCE(p_google_nome, '')), ''), google_nome),
    google_linked_at = COALESCE(google_linked_at, now()),
    primeiro_acesso_concluido = true,
    updated_at = now()
  WHERE id = v_emp.id
  RETURNING * INTO v_emp;

  v_hash := encode(extensions.digest(trim(p_portal_token), 'sha256'), 'hex');
  UPDATE public.voucher_portal_sessions
  SET
    auth_method = 'GOOGLE',
    google_verified = true,
    expires_at = now() + interval '24 hours',
    last_seen_at = now()
  WHERE token_hash = v_hash;

  v_ev_id := 'ev-' || substr(md5(random()::text || clock_timestamp()::text || v_emp.id), 1, 10);
  INSERT INTO public.voucher_events (
    id, tenant_id, empresa_id, tipo_operacao, natureza, valor,
    beneficiario_nome, empresa_origem, status_anterior, status_novo,
    data_hora, usuario_responsavel, origem_canal, motivo, payload
  ) VALUES (
    v_ev_id,
    v_emp.tenant_id::text,
    v_emp.id,
    'VINCULO_GOOGLE_PORTAL',
    'NEUTRO',
    0.00,
    COALESCE(v_emp.contato_nome, v_emp.nome_fantasia, v_emp.razao_social),
    COALESCE(v_emp.nome_fantasia, v_emp.razao_social),
    'PRIMEIRO_ACESSO',
    'GOOGLE_VERIFICADO',
    now(),
    v_email_norm,
    'PORTAL_B2B',
    format('1º acesso validado e vinculado à Conta Google oficial: %s', v_email_norm),
    jsonb_build_object('google_email', v_email_norm, 'google_nome', p_google_nome)
  );

  RETURN jsonb_build_object(
    'success', true,
    'requires_google_link', false,
    'empresa', public.voucher_sanitize_partner(v_emp),
    'restaurante', public.voucher_get_store_profile(v_emp.tenant_id)
  );
END;
$fn$;

-- Server-only RPC (service_role ONLY): Direct 1-Click Google Login for linked (or pre-authorized matching email) Partner Companies
CREATE OR REPLACE FUNCTION public.voucher_portal_google_login(
  p_google_uid text,
  p_google_email text,
  p_google_nome text DEFAULT NULL,
  p_tenant_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_email_norm text;
  v_rec public.voucher_empresas_parceiras%ROWTYPE;
  v_matches jsonb := '[]'::jsonb;
  v_matched_emp public.voucher_empresas_parceiras%ROWTYPE;
  v_match_count int := 0;
  v_store jsonb;
  v_raw_token text;
  v_hash text;
  v_exp timestamptz;
  v_ev_id text;
BEGIN
  v_email_norm := lower(trim(COALESCE(p_google_email, '')));
  IF v_email_norm = '' OR position('@' in v_email_norm) = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Conta Google inválida ou sem e-mail verificado.');
  END IF;

  FOR v_rec IN
    SELECT e.*
    FROM public.voucher_empresas_parceiras e
    WHERE COALESCE(e.ativo, false) = true
      AND (p_tenant_id IS NULL OR e.tenant_id = p_tenant_id)
      AND (
        lower(trim(COALESCE(e.google_email, ''))) = v_email_norm
        OR (
          COALESCE(trim(e.google_email), '') = ''
          AND (
            lower(trim(COALESCE(e.email_empresa, ''))) = v_email_norm
            OR lower(trim(COALESCE(e.login_usuario, ''))) = v_email_norm
          )
        )
      )
    ORDER BY (lower(trim(COALESCE(e.google_email, ''))) = v_email_norm) DESC, e.updated_at DESC NULLS LAST
  LOOP
    v_match_count := v_match_count + 1;
    v_matched_emp := v_rec;
    v_store := public.voucher_get_store_profile(v_rec.tenant_id);
    v_matches := v_matches || jsonb_build_object(
      'empresa_id', v_rec.id,
      'tenant_id', v_rec.tenant_id,
      'razao_social', v_rec.razao_social,
      'nome_fantasia', v_rec.nome_fantasia,
      'store_name', COALESCE(v_store->>'name', 'Estabelecimento')
    );
  END LOOP;

  IF v_match_count = 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'GOOGLE_NOT_LINKED',
      'error', format('A conta Google "%s" ainda não está vinculada a nenhuma empresa parceira ativa. No seu 1º acesso, entre com o Usuário e Senha enviados pelo estabelecimento para vincular seu Google.', v_email_norm)
    );
  END IF;

  IF v_match_count > 1 AND p_tenant_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'status', 'MULTIPLE_STORES',
      'options', v_matches
    );
  END IF;

  -- Auto-complete binding if matched via admin-registered corporate email on 1st Google login
  IF COALESCE(trim(v_matched_emp.google_email), '') = '' THEN
    UPDATE public.voucher_empresas_parceiras
    SET
      google_email = v_email_norm,
      google_uid = NULLIF(trim(COALESCE(p_google_uid, '')), ''),
      google_nome = COALESCE(NULLIF(trim(COALESCE(p_google_nome, '')), ''), google_nome),
      google_linked_at = now(),
      primeiro_acesso_concluido = true,
      updated_at = now()
    WHERE id = v_matched_emp.id
    RETURNING * INTO v_matched_emp;

    v_ev_id := 'ev-' || substr(md5(random()::text || clock_timestamp()::text || v_matched_emp.id), 1, 10);
    INSERT INTO public.voucher_events (
      id, tenant_id, empresa_id, tipo_operacao, natureza, valor,
      beneficiario_nome, empresa_origem, status_anterior, status_novo,
      data_hora, usuario_responsavel, origem_canal, motivo, payload
    ) VALUES (
      v_ev_id,
      v_matched_emp.tenant_id::text,
      v_matched_emp.id,
      'VINCULO_GOOGLE_PORTAL',
      'NEUTRO',
      0.00,
      COALESCE(v_matched_emp.contato_nome, v_matched_emp.nome_fantasia, v_matched_emp.razao_social),
      COALESCE(v_matched_emp.nome_fantasia, v_matched_emp.razao_social),
      'EMAIL_PRE_AUTORIZADO',
      'GOOGLE_VERIFICADO',
      now(),
      v_email_norm,
      'PORTAL_B2B',
      format('Conta Google pré-autorizada vinculada automaticamente no login: %s', v_email_norm),
      jsonb_build_object('google_email', v_email_norm, 'google_nome', p_google_nome)
    );
  END IF;

  PERFORM public._voucher_apply_renewal_for_partner(v_matched_emp.id, false);
  SELECT * INTO v_matched_emp FROM public.voucher_empresas_parceiras WHERE id = v_matched_emp.id;

  DELETE FROM public.voucher_portal_sessions
  WHERE empresa_id = v_matched_emp.id
    AND expires_at < now();

  v_raw_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_hash := encode(extensions.digest(v_raw_token, 'sha256'), 'hex');
  v_exp := now() + interval '24 hours';

  INSERT INTO public.voucher_portal_sessions (token_hash, empresa_id, tenant_id, expires_at, auth_method, google_verified)
  VALUES (v_hash, v_matched_emp.id, v_matched_emp.tenant_id, v_exp, 'GOOGLE', true);

  RETURN jsonb_build_object(
    'success', true,
    'portal_token', v_raw_token,
    'expires_at', v_exp,
    'requires_google_link', false,
    'empresa', public.voucher_sanitize_partner(v_matched_emp),
    'restaurante', public.voucher_get_store_profile(v_matched_emp.tenant_id)
  );
END;
$fn$;

-- Authenticated Self-Service Wrappers (Cryptographically verified via PostgREST JWT + auth.identities provider = 'google')
CREATE OR REPLACE FUNCTION public.voucher_portal_complete_google_link_self(
  p_portal_token text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
DECLARE
  v_uid uuid;
  v_google_sub text;
  v_google_email text;
  v_google_name text;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sessão Google OAuth não autenticada.';
  END IF;

  SELECT
    COALESCE(NULLIF(trim(i.provider_id), ''), i.id::text, u.id::text),
    lower(trim(COALESCE(i.identity_data->>'email', u.email, ''))),
    COALESCE(
      NULLIF(trim(COALESCE(i.identity_data->>'full_name', '')), ''),
      NULLIF(trim(COALESCE(i.identity_data->>'name', '')), ''),
      NULLIF(trim(COALESCE(u.raw_user_meta_data->>'full_name', '')), ''),
      split_part(COALESCE(u.email, ''), '@', 1)
    )
  INTO v_google_sub, v_google_email, v_google_name
  FROM auth.users u
  JOIN auth.identities i ON i.user_id = u.id AND lower(i.provider) = 'google'
  WHERE u.id = v_uid
  LIMIT 1;

  IF NOT FOUND OR COALESCE(v_google_email, '') = '' THEN
    RAISE EXCEPTION 'Autenticação recusada: é obrigatório autenticar uma Conta Google oficial verificada.';
  END IF;

  RETURN public.voucher_portal_complete_google_link(
    p_portal_token,
    v_google_sub,
    v_google_email,
    v_google_name
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.voucher_portal_google_login_self(
  p_tenant_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
DECLARE
  v_uid uuid;
  v_google_sub text;
  v_google_email text;
  v_google_name text;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sessão Google OAuth não autenticada.');
  END IF;

  SELECT
    COALESCE(NULLIF(trim(i.provider_id), ''), i.id::text, u.id::text),
    lower(trim(COALESCE(i.identity_data->>'email', u.email, ''))),
    COALESCE(
      NULLIF(trim(COALESCE(i.identity_data->>'full_name', '')), ''),
      NULLIF(trim(COALESCE(i.identity_data->>'name', '')), ''),
      NULLIF(trim(COALESCE(u.raw_user_meta_data->>'full_name', '')), ''),
      split_part(COALESCE(u.email, ''), '@', 1)
    )
  INTO v_google_sub, v_google_email, v_google_name
  FROM auth.users u
  JOIN auth.identities i ON i.user_id = u.id AND lower(i.provider) = 'google'
  WHERE u.id = v_uid
  LIMIT 1;

  IF NOT FOUND OR COALESCE(v_google_email, '') = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Autenticação recusada: utilize uma Conta Google oficial verificada.');
  END IF;

  RETURN public.voucher_portal_google_login(
    v_google_sub,
    v_google_email,
    v_google_name,
    p_tenant_id
  );
END;
$fn$;

-- Merchant Admin RPC: Reset / Unlink Partner's Google Account (reopens 1st-access binding if RH employee changed)
CREATE OR REPLACE FUNCTION public.voucher_merchant_reset_partner_google(
  p_tenant_id uuid,
  p_empresa_id text,
  p_exigir_vinculo_google boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
DECLARE
  v_emp public.voucher_empresas_parceiras%ROWTYPE;
  v_old_google text;
  v_ev_id text;
BEGIN
  PERFORM public.voucher_assert_merchant_access(p_tenant_id);

  SELECT * INTO v_emp
  FROM public.voucher_empresas_parceiras
  WHERE id = p_empresa_id AND tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Empresa parceira não encontrada neste estabelecimento.';
  END IF;

  v_old_google := v_emp.google_email;

  UPDATE public.voucher_empresas_parceiras
  SET
    google_email = NULL,
    google_uid = NULL,
    google_nome = NULL,
    google_linked_at = NULL,
    primeiro_acesso_concluido = false,
    exigir_vinculo_google = COALESCE(p_exigir_vinculo_google, true),
    updated_at = now()
  WHERE id = v_emp.id
  RETURNING * INTO v_emp;

  DELETE FROM public.voucher_portal_sessions WHERE empresa_id = v_emp.id;

  v_ev_id := 'ev-' || substr(md5(random()::text || clock_timestamp()::text || v_emp.id), 1, 10);
  INSERT INTO public.voucher_events (
    id, tenant_id, empresa_id, tipo_operacao, natureza, valor,
    beneficiario_nome, empresa_origem, status_anterior, status_novo,
    data_hora, usuario_responsavel, origem_canal, motivo, payload
  ) VALUES (
    v_ev_id,
    p_tenant_id::text,
    v_emp.id,
    'RESET_VINCULO_GOOGLE',
    'NEUTRO',
    0.00,
    COALESCE(v_emp.nome_fantasia, v_emp.razao_social),
    COALESCE(v_emp.nome_fantasia, v_emp.razao_social),
    COALESCE(v_old_google, 'SEM_GOOGLE'),
    CASE WHEN COALESCE(p_exigir_vinculo_google, true) THEN 'AGUARDANDO_NOVO_GOOGLE' ELSE 'GOOGLE_OPCIONAL' END,
    now(),
    COALESCE(auth.email(), 'Admin Estabelecimento'),
    'ADMIN',
    format('Vínculo Google redefinido pelo estabelecimento (anterior: %s)', COALESCE(v_old_google, 'nenhum')),
    jsonb_build_object('previous_google_email', v_old_google, 'exigir_vinculo_google', COALESCE(p_exigir_vinculo_google, true))
  );

  RETURN jsonb_build_object(
    'success', true,
    'partner', public.voucher_sanitize_partner(v_emp)
  );
END;
$fn$;

-- ----------------------------------------------------------------------------
-- 5. UPGRADE EMISSION & CANCELLATION RPCs FOR PARTIAL BALANCE CONSERVATION
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.voucher_portal_issue_vouchers(
  p_portal_token text,
  p_items jsonb,
  p_validade_fim timestamptz,
  p_observacoes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_sess_emp public.voucher_empresas_parceiras%ROWTYPE;
  v_emp public.voucher_empresas_parceiras%ROWTYPE;
  v_store jsonb;
  v_prefix text;
  v_item jsonb;
  v_count int;
  v_existing_count int;
  v_total numeric(10,2) := 0;
  v_val numeric(10,2);
  v_saldo_atual numeric(10,2);
  v_saldo_novo numeric(10,2);
  v_running_bal numeric(10,2);
  v_vch_id text;
  v_token text;
  v_ev_id text;
  v_created jsonb := '[]'::jsonb;
  v_vch public.vouchers%ROWTYPE;
BEGIN
  v_sess_emp := public.voucher_resolve_portal_session(p_portal_token);

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'Lista de beneficiários inválida.';
  END IF;

  v_count := jsonb_array_length(p_items);
  IF v_count < 1 OR v_count > 200 THEN
    RAISE EXCEPTION 'Informe entre 1 e 200 vouchers por lote.';
  END IF;

  SELECT * INTO v_emp
  FROM public.voucher_empresas_parceiras
  WHERE id = v_sess_emp.id
  FOR UPDATE;

  IF NOT FOUND OR NOT COALESCE(v_emp.ativo, false) THEN
    RAISE EXCEPTION 'Empresa parceira suspensa ou inexistente.';
  END IF;

  IF v_emp.credito_fim IS NOT NULL AND v_emp.credito_fim < now() THEN
    RAISE EXCEPTION 'O prazo de vigência dos créditos desta empresa expirou em %.', to_char(v_emp.credito_fim AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY');
  END IF;

  IF p_validade_fim IS NULL OR p_validade_fim <= now() THEN
    RAISE EXCEPTION 'A data de validade dos vouchers deve ser futura.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_val := ROUND(COALESCE((v_item->>'valor')::numeric, 0), 2);
    IF v_val <= 0 THEN
      RAISE EXCEPTION 'Cada voucher deve possuir valor maior que R$ 0,00.';
    END IF;
    IF COALESCE(trim(v_item->>'beneficiario_nome'), '') = '' THEN
      RAISE EXCEPTION 'Todo voucher emitido deve informar o nome do colaborador/beneficiário.';
    END IF;
    v_total := ROUND(v_total + v_val, 2);
  END LOOP;

  v_saldo_atual := GREATEST(ROUND(COALESCE(v_emp.saldo_credito, v_emp.saldo_global, 0.00), 2), 0.00);
  IF v_saldo_atual < v_total THEN
    RAISE EXCEPTION 'Saldo insuficiente. Disponível: R$ %, necessário: R$ %.',
      to_char(v_saldo_atual, 'FM999999990.00'), to_char(v_total, 'FM999999990.00');
  END IF;

  IF COALESCE(v_emp.limite_vouchers, 0) > 0 THEN
    SELECT count(*)::int INTO v_existing_count
    FROM public.vouchers
    WHERE empresa_id = v_emp.id
      AND tenant_id = v_emp.tenant_id
      AND status <> 'CANCELADO';
    IF (v_existing_count + v_count) > v_emp.limite_vouchers THEN
      RAISE EXCEPTION 'Limite de % vouchers contratado seria excedido (atual: %, solicitados: %).',
        v_emp.limite_vouchers, v_existing_count, v_count;
    END IF;
  END IF;

  v_saldo_novo := ROUND(v_saldo_atual - v_total, 2);
  UPDATE public.voucher_empresas_parceiras
  SET
    saldo_credito = v_saldo_novo,
    saldo_global = v_saldo_novo,
    updated_at = now()
  WHERE id = v_emp.id;

  v_store := public.voucher_get_store_profile(v_emp.tenant_id);
  v_prefix := upper(regexp_replace(COALESCE(v_store->>'name', 'VCH'), '[^A-Za-z0-9]', '', 'g'));
  IF length(v_prefix) < 2 THEN v_prefix := 'VCH'; END IF;
  v_prefix := substr(v_prefix, 1, 6);

  v_running_bal := v_saldo_atual;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_val := ROUND((v_item->>'valor')::numeric, 2);
    v_vch_id := 'vch-' || substr(md5(random()::text || clock_timestamp()::text || v_emp.id), 1, 10);
    v_token := v_prefix || '-' || upper(substr(encode(extensions.gen_random_bytes(5), 'hex'), 1, 8));

    INSERT INTO public.vouchers (
      id, tenant_id, empresa_id, campanha_id, colaborador_id, public_token,
      valor, valor_original, valor_utilizado, saldo_disponivel, permite_uso_parcial,
      status, beneficiario_nome, beneficiario_whatsapp,
      empresa_nome, empresa_razao_social, observacoes, validade_fim,
      mensagem_envio_status, created_at, updated_at
    ) VALUES (
      v_vch_id,
      v_emp.tenant_id,
      v_emp.id,
      NULLIF(trim(COALESCE(v_item->>'campanha_id', '')), ''),
      NULLIF(trim(COALESCE(v_item->>'colaborador_id', '')), ''),
      v_token,
      v_val,
      v_val,
      0.00,
      v_val,
      COALESCE((v_item->>'permite_uso_parcial')::boolean, true),
      'CRIADO',
      trim(v_item->>'beneficiario_nome'),
      NULLIF(regexp_replace(COALESCE(v_item->>'beneficiario_whatsapp', ''), '\D', '', 'g'), ''),
      COALESCE(v_emp.nome_fantasia, v_emp.razao_social),
      v_emp.razao_social,
      COALESCE(NULLIF(trim(COALESCE(v_item->>'observacoes', '')), ''), NULLIF(trim(COALESCE(p_observacoes, '')), '')),
      p_validade_fim,
      CASE WHEN regexp_replace(COALESCE(v_item->>'beneficiario_whatsapp', ''), '\D', '', 'g') <> '' THEN 'PENDENTE' ELSE 'SEM_TELEFONE' END,
      now(),
      now()
    )
    RETURNING * INTO v_vch;

    v_ev_id := 'ev-' || substr(md5(random()::text || clock_timestamp()::text || v_vch_id), 1, 10);
    INSERT INTO public.voucher_events (
      id, tenant_id, voucher_id, voucher_token, tipo_operacao, natureza, valor,
      saldo_anterior, saldo_posterior, origem_canal,
      beneficiario_nome, empresa_origem, empresa_id, status_anterior, status_novo,
      data_hora, usuario_responsavel, motivo, payload
    ) VALUES (
      v_ev_id, v_emp.tenant_id::text, v_vch.id, v_vch.public_token, 'EMITIDO_PORTAL', 'DEBITO', v_vch.valor,
      v_running_bal, ROUND(v_running_bal - v_val, 2), 'PORTAL_B2B',
      v_vch.beneficiario_nome, COALESCE(v_emp.nome_fantasia, v_emp.razao_social), v_emp.id,
      NULL, 'CRIADO', now(), 'Portal B2B (' || COALESCE(v_emp.google_email, v_emp.login_usuario, v_emp.razao_social) || ')',
      COALESCE(v_vch.observacoes, 'Emissão pelo Portal B2B'),
      jsonb_build_object('saldo_anterior', v_running_bal, 'saldo_restante', ROUND(v_running_bal - v_val, 2))
    );

    v_running_bal := ROUND(v_running_bal - v_val, 2);
    v_created := v_created || (to_jsonb(v_vch) - 'qr_secret');
  END LOOP;

  SELECT * INTO v_emp FROM public.voucher_empresas_parceiras WHERE id = v_emp.id;

  RETURN jsonb_build_object(
    'success', true,
    'vouchers', v_created,
    'total_debitado', v_total,
    'saldo_novo', v_saldo_novo,
    'empresa', public.voucher_sanitize_partner(v_emp)
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.voucher_merchant_issue_vouchers(
  p_tenant_id uuid,
  p_empresa_id text DEFAULT NULL,
  p_campanha_id text DEFAULT NULL,
  p_items jsonb DEFAULT '[]'::jsonb,
  p_validade_fim timestamptz DEFAULT (now() + interval '30 days'),
  p_observacoes text DEFAULT NULL,
  p_usuario_responsavel text DEFAULT 'Painel Admin'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
DECLARE
  v_emp public.voucher_empresas_parceiras%ROWTYPE;
  v_cmp public.voucher_campanhas%ROWTYPE;
  v_store jsonb;
  v_prefix text;
  v_item jsonb;
  v_count int;
  v_total numeric(10,2) := 0;
  v_val numeric(10,2);
  v_saldo_atual numeric(10,2) := 0;
  v_saldo_novo numeric(10,2) := 0;
  v_running_bal numeric(10,2) := 0;
  v_vch_id text;
  v_token text;
  v_ev_id text;
  v_created jsonb := '[]'::jsonb;
  v_vch public.vouchers%ROWTYPE;
  v_emp_id_clean text;
  v_cmp_id_clean text;
  v_emp_nome_final text;
  v_emp_razao_final text;
BEGIN
  PERFORM public.voucher_assert_merchant_access(p_tenant_id);

  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'Lista de vouchers inválida.';
  END IF;
  v_count := jsonb_array_length(p_items);
  IF v_count < 1 OR v_count > 500 THEN
    RAISE EXCEPTION 'Informe entre 1 e 500 vouchers por emissão.';
  END IF;

  v_emp_id_clean := NULLIF(trim(COALESCE(p_empresa_id, '')), '');
  v_cmp_id_clean := NULLIF(trim(COALESCE(p_campanha_id, '')), '');

  IF v_cmp_id_clean IS NOT NULL THEN
    SELECT * INTO v_cmp FROM public.voucher_campanhas
    WHERE id = v_cmp_id_clean AND tenant_id = p_tenant_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Campanha não pertence a este estabelecimento.';
    END IF;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_val := ROUND(COALESCE((v_item->>'valor')::numeric, 0), 2);
    IF v_val <= 0 THEN RAISE EXCEPTION 'Valor de cada voucher deve ser maior que zero.'; END IF;
    v_total := ROUND(v_total + v_val, 2);
  END LOOP;

  v_store := public.voucher_get_store_profile(p_tenant_id);
  v_prefix := upper(regexp_replace(COALESCE(v_store->>'name', 'VCH'), '[^A-Za-z0-9]', '', 'g'));
  IF length(v_prefix) < 2 THEN v_prefix := 'VCH'; END IF;
  v_prefix := substr(v_prefix, 1, 6);

  IF v_emp_id_clean IS NOT NULL THEN
    SELECT * INTO v_emp FROM public.voucher_empresas_parceiras
    WHERE id = v_emp_id_clean AND tenant_id = p_tenant_id
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Empresa parceira não encontrada.'; END IF;
    IF NOT COALESCE(v_emp.ativo, false) THEN RAISE EXCEPTION 'Empresa parceira suspensa.'; END IF;

    v_saldo_atual := GREATEST(ROUND(COALESCE(v_emp.saldo_credito, v_emp.saldo_global, 0.00), 2), 0.00);
    IF v_saldo_atual < v_total THEN
      RAISE EXCEPTION 'Saldo da empresa insuficiente (disponível R$ %, necessário R$ %).',
        to_char(v_saldo_atual, 'FM999999990.00'), to_char(v_total, 'FM999999990.00');
    END IF;

    v_saldo_novo := ROUND(v_saldo_atual - v_total, 2);
    UPDATE public.voucher_empresas_parceiras
    SET saldo_credito = v_saldo_novo, saldo_global = v_saldo_novo, updated_at = now()
    WHERE id = v_emp.id;

    v_running_bal := v_saldo_atual;
    v_emp_nome_final := COALESCE(v_emp.nome_fantasia, v_emp.razao_social);
    v_emp_razao_final := v_emp.razao_social;
  ELSE
    v_emp_nome_final := COALESCE(v_store->>'name', 'Emissão Direta');
    v_emp_razao_final := COALESCE(v_store->>'company_name', v_store->>'name', 'Emissão Direta');
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_val := ROUND((v_item->>'valor')::numeric, 2);
    v_vch_id := 'vch-' || substr(md5(random()::text || clock_timestamp()::text || p_tenant_id::text), 1, 10);
    v_token := v_prefix || '-' || upper(substr(encode(extensions.gen_random_bytes(5), 'hex'), 1, 8));

    INSERT INTO public.vouchers (
      id, tenant_id, empresa_id, campanha_id, campanha_nome, colaborador_id, public_token,
      valor, valor_original, valor_utilizado, saldo_disponivel, permite_uso_parcial,
      status, beneficiario_nome, beneficiario_whatsapp,
      empresa_nome, empresa_razao_social, observacoes, validade_fim,
      mensagem_envio_status, created_at, updated_at
    ) VALUES (
      v_vch_id,
      p_tenant_id,
      v_emp_id_clean,
      v_cmp_id_clean,
      NULLIF(trim(COALESCE(v_cmp.nome, '')), ''),
      NULLIF(trim(COALESCE(v_item->>'colaborador_id', '')), ''),
      v_token,
      v_val,
      v_val,
      0.00,
      v_val,
      COALESCE((v_item->>'permite_uso_parcial')::boolean, true),
      'CRIADO',
      COALESCE(NULLIF(trim(COALESCE(v_item->>'beneficiario_nome', '')), ''), 'Beneficiário Direto'),
      NULLIF(regexp_replace(COALESCE(v_item->>'beneficiario_whatsapp', ''), '\D', '', 'g'), ''),
      v_emp_nome_final,
      v_emp_razao_final,
      COALESCE(NULLIF(trim(COALESCE(v_item->>'observacoes', '')), ''), NULLIF(trim(COALESCE(p_observacoes, '')), '')),
      COALESCE(p_validade_fim, now() + interval '30 days'),
      CASE WHEN regexp_replace(COALESCE(v_item->>'beneficiario_whatsapp', ''), '\D', '', 'g') <> '' THEN 'PENDENTE' ELSE 'SEM_TELEFONE' END,
      now(),
      now()
    )
    RETURNING * INTO v_vch;

    v_ev_id := 'ev-' || substr(md5(random()::text || clock_timestamp()::text || v_vch_id), 1, 10);
    INSERT INTO public.voucher_events (
      id, tenant_id, voucher_id, voucher_token, tipo_operacao, natureza, valor,
      saldo_anterior, saldo_posterior, origem_canal,
      beneficiario_nome, empresa_origem, empresa_id, status_anterior, status_novo,
      data_hora, usuario_responsavel, motivo, payload
    ) VALUES (
      v_ev_id, p_tenant_id::text, v_vch.id, v_vch.public_token,
      CASE WHEN v_emp_id_clean IS NOT NULL THEN 'EMITIDO_EMPRESA_PARCEIRA' ELSE 'EMITIDO_ADMIN' END,
      CASE WHEN v_emp_id_clean IS NOT NULL THEN 'DEBITO' ELSE 'NEUTRO' END,
      v_vch.valor,
      CASE WHEN v_emp_id_clean IS NOT NULL THEN v_running_bal ELSE NULL END,
      CASE WHEN v_emp_id_clean IS NOT NULL THEN ROUND(v_running_bal - v_val, 2) ELSE NULL END,
      'ADMIN',
      v_vch.beneficiario_nome, v_emp_nome_final, v_emp_id_clean,
      NULL, 'CRIADO', now(), COALESCE(NULLIF(trim(p_usuario_responsavel), ''), 'Admin'),
      COALESCE(v_vch.observacoes, 'Emissão no Painel de Vouchers'),
      CASE WHEN v_emp_id_clean IS NOT NULL THEN jsonb_build_object('saldo_anterior', v_running_bal, 'saldo_restante', ROUND(v_running_bal - v_val, 2)) ELSE '{}'::jsonb END
    );

    IF v_emp_id_clean IS NOT NULL THEN
      v_running_bal := ROUND(v_running_bal - v_val, 2);
    END IF;
    v_created := v_created || (to_jsonb(v_vch) - 'qr_secret');
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'vouchers', v_created,
    'total_emitido', v_total,
    'partner', CASE WHEN v_emp_id_clean IS NOT NULL THEN (
      SELECT public.voucher_sanitize_partner(e) FROM public.voucher_empresas_parceiras e WHERE e.id = v_emp_id_clean
    ) ELSE NULL END
  );
END;
$fn$;

-- Safe Cancel & Refund ONLY remaining unspent saldo_disponivel (never refunds already-eaten partial consumption!)
CREATE OR REPLACE FUNCTION public.voucher_portal_cancel_voucher(
  p_portal_token text,
  p_voucher_id text,
  p_motivo text DEFAULT 'Cancelado pelo Portal B2B'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $fn$
DECLARE
  v_sess_emp public.voucher_empresas_parceiras%ROWTYPE;
  v_emp public.voucher_empresas_parceiras%ROWTYPE;
  v_vch public.vouchers%ROWTYPE;
  v_estorno numeric(10,2);
  v_prev_status text;
  v_saldo_ant numeric(10,2);
  v_saldo_novo numeric(10,2);
  v_ev_id text;
BEGIN
  v_sess_emp := public.voucher_resolve_portal_session(p_portal_token);

  SELECT * INTO v_vch
  FROM public.vouchers
  WHERE id = p_voucher_id
    AND empresa_id = v_sess_emp.id
    AND tenant_id = v_sess_emp.tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Voucher não encontrado para esta empresa.';
  END IF;

  IF v_vch.status IN ('RESGATADO', 'UTILIZADO') OR COALESCE(v_vch.saldo_disponivel, 0) <= 0 THEN
    RAISE EXCEPTION 'Este voucher já foi integralmente utilizado e não possui saldo para estorno.';
  END IF;
  IF v_vch.status = 'CANCELADO' THEN
    RAISE EXCEPTION 'Este voucher já está cancelado.';
  END IF;

  v_prev_status := v_vch.status;
  v_estorno := ROUND(COALESCE(v_vch.saldo_disponivel, v_vch.valor_original - COALESCE(v_vch.valor_utilizado, 0), 0), 2);

  SELECT * INTO v_emp
  FROM public.voucher_empresas_parceiras
  WHERE id = v_sess_emp.id
  FOR UPDATE;

  v_saldo_ant := ROUND(COALESCE(v_emp.saldo_credito, v_emp.saldo_global, 0.00), 2);
  v_saldo_novo := ROUND(v_saldo_ant + v_estorno, 2);

  UPDATE public.vouchers
  SET
    status = 'CANCELADO',
    saldo_disponivel = 0.00,
    data_cancelamento = now(),
    lock_until = NULL,
    updated_at = now()
  WHERE id = v_vch.id
  RETURNING * INTO v_vch;

  UPDATE public.voucher_empresas_parceiras
  SET
    saldo_credito = v_saldo_novo,
    saldo_global = v_saldo_novo,
    updated_at = now()
  WHERE id = v_emp.id
  RETURNING * INTO v_emp;

  v_ev_id := 'ev-' || substr(md5(random()::text || clock_timestamp()::text || v_vch.id), 1, 10);
  INSERT INTO public.voucher_events (
    id, tenant_id, voucher_id, voucher_token, tipo_operacao, natureza, valor,
    saldo_anterior, saldo_posterior, origem_canal,
    beneficiario_nome, empresa_origem, empresa_id, status_anterior, status_novo,
    data_hora, usuario_responsavel, motivo, payload
  ) VALUES (
    v_ev_id, v_emp.tenant_id::text, v_vch.id, v_vch.public_token, 'ESTORNADO_CANCELAMENTO', 'CREDITO', v_estorno,
    v_saldo_ant, v_saldo_novo, 'PORTAL_B2B',
    v_vch.beneficiario_nome, COALESCE(v_emp.nome_fantasia, v_emp.razao_social), v_emp.id,
    v_prev_status, 'CANCELADO', now(), 'Portal B2B (' || COALESCE(v_emp.google_email, v_emp.login_usuario, '') || ')',
    COALESCE(NULLIF(trim(p_motivo), ''), 'Voucher cancelado e saldo residual estornado'),
    jsonb_build_object('saldo_anterior', v_saldo_ant, 'saldo_novo', v_saldo_novo, 'valor_estornado', v_estorno, 'valor_ja_consumido', v_vch.valor_utilizado)
  );

  RETURN jsonb_build_object(
    'success', true,
    'voucher', to_jsonb(v_vch) - 'qr_secret',
    'saldo_estornado', v_estorno,
    'saldo_novo', v_saldo_novo,
    'empresa', public.voucher_sanitize_partner(v_emp)
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.voucher_merchant_cancel_or_reactivate(
  p_tenant_id uuid,
  p_voucher_id text,
  p_acao text,
  p_motivo text DEFAULT NULL,
  p_usuario_responsavel text DEFAULT 'Admin'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
DECLARE
  v_vch public.vouchers%ROWTYPE;
  v_emp public.voucher_empresas_parceiras%ROWTYPE;
  v_saldo_ant numeric(10,2);
  v_saldo_novo numeric(10,2);
  v_delta numeric(10,2);
  v_prev_status text;
  v_next_status text;
  v_ev_id text;
  v_act text;
BEGIN
  PERFORM public.voucher_assert_merchant_access(p_tenant_id);
  v_act := upper(trim(COALESCE(p_acao, '')));

  SELECT * INTO v_vch
  FROM public.vouchers
  WHERE id = p_voucher_id AND tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Voucher não encontrado neste estabelecimento.'; END IF;

  IF v_act = 'CANCELAR' THEN
    IF v_vch.status IN ('RESGATADO', 'UTILIZADO') OR COALESCE(v_vch.saldo_disponivel, 0) <= 0 THEN
      RAISE EXCEPTION 'Não é possível cancelar um voucher já resgatado integralmente.';
    END IF;
    IF v_vch.status = 'CANCELADO' THEN
      RAISE EXCEPTION 'Este voucher já se encontra cancelado.';
    END IF;

    v_prev_status := v_vch.status;
    v_delta := ROUND(COALESCE(v_vch.saldo_disponivel, v_vch.valor_original - COALESCE(v_vch.valor_utilizado, 0), 0), 2);

    UPDATE public.vouchers
    SET status = 'CANCELADO', saldo_disponivel = 0.00, data_cancelamento = now(), lock_until = NULL, updated_at = now()
    WHERE id = v_vch.id
    RETURNING * INTO v_vch;

    IF COALESCE(v_vch.empresa_id, '') <> '' THEN
      SELECT * INTO v_emp FROM public.voucher_empresas_parceiras
      WHERE id = v_vch.empresa_id AND tenant_id = p_tenant_id FOR UPDATE;
      IF FOUND THEN
        v_saldo_ant := ROUND(COALESCE(v_emp.saldo_credito, v_emp.saldo_global, 0.00), 2);
        v_saldo_novo := ROUND(v_saldo_ant + v_delta, 2);
        UPDATE public.voucher_empresas_parceiras
        SET saldo_credito = v_saldo_novo, saldo_global = v_saldo_novo, updated_at = now()
        WHERE id = v_emp.id
        RETURNING * INTO v_emp;
      END IF;
    END IF;

    v_ev_id := 'ev-' || substr(md5(random()::text || clock_timestamp()::text || v_vch.id), 1, 10);
    INSERT INTO public.voucher_events (
      id, tenant_id, voucher_id, voucher_token, tipo_operacao, natureza, valor,
      saldo_anterior, saldo_posterior, origem_canal,
      beneficiario_nome, empresa_origem, empresa_id, status_anterior, status_novo,
      data_hora, usuario_responsavel, motivo, payload
    ) VALUES (
      v_ev_id, p_tenant_id::text, v_vch.id, v_vch.public_token,
      CASE WHEN v_emp.id IS NOT NULL THEN 'ESTORNADO_CANCELAMENTO' ELSE 'CANCELADO' END,
      CASE WHEN v_emp.id IS NOT NULL THEN 'CREDITO' ELSE 'NEUTRO' END,
      v_delta, v_saldo_ant, v_saldo_novo, 'ADMIN',
      v_vch.beneficiario_nome, v_vch.empresa_nome, v_vch.empresa_id,
      v_prev_status, 'CANCELADO', now(), COALESCE(NULLIF(trim(p_usuario_responsavel), ''), 'Admin'),
      COALESCE(NULLIF(trim(p_motivo), ''), 'Cancelado pela gestão'),
      CASE WHEN v_emp.id IS NOT NULL THEN jsonb_build_object('saldo_anterior', v_saldo_ant, 'saldo_novo', v_saldo_novo, 'valor_estornado', v_delta) ELSE '{}'::jsonb END
    );
  ELSIF v_act = 'REATIVAR' THEN
    IF v_vch.status <> 'CANCELADO' THEN
      RAISE EXCEPTION 'Somente vouchers cancelados podem ser reativados.';
    END IF;

    v_delta := ROUND(GREATEST(COALESCE(v_vch.valor_original, v_vch.valor) - COALESCE(v_vch.valor_utilizado, 0), 0), 2);
    IF v_delta <= 0 THEN
      RAISE EXCEPTION 'Este voucher não possui saldo remanescente para reativação.';
    END IF;

    IF COALESCE(v_vch.empresa_id, '') <> '' THEN
      SELECT * INTO v_emp FROM public.voucher_empresas_parceiras
      WHERE id = v_vch.empresa_id AND tenant_id = p_tenant_id FOR UPDATE;
      IF FOUND THEN
        v_saldo_ant := ROUND(COALESCE(v_emp.saldo_credito, v_emp.saldo_global, 0.00), 2);
        IF v_saldo_ant < v_delta THEN
          RAISE EXCEPTION 'Saldo insuficiente na empresa para reativar este voucher (disponível R$ %, necessário R$ %).',
            to_char(v_saldo_ant, 'FM999999990.00'), to_char(v_delta, 'FM999999990.00');
        END IF;
        v_saldo_novo := ROUND(v_saldo_ant - v_delta, 2);
        UPDATE public.voucher_empresas_parceiras
        SET saldo_credito = v_saldo_novo, saldo_global = v_saldo_novo, updated_at = now()
        WHERE id = v_emp.id
        RETURNING * INTO v_emp;
      END IF;
    END IF;

    v_next_status := CASE WHEN COALESCE(v_vch.valor_utilizado, 0) > 0 THEN 'PARCIAL' ELSE 'CRIADO' END;

    UPDATE public.vouchers
    SET status = v_next_status, saldo_disponivel = v_delta, data_cancelamento = NULL, lock_until = NULL, updated_at = now()
    WHERE id = v_vch.id
    RETURNING * INTO v_vch;

    v_ev_id := 'ev-' || substr(md5(random()::text || clock_timestamp()::text || v_vch.id), 1, 10);
    INSERT INTO public.voucher_events (
      id, tenant_id, voucher_id, voucher_token, tipo_operacao, natureza, valor,
      saldo_anterior, saldo_posterior, origem_canal,
      beneficiario_nome, empresa_origem, empresa_id, status_anterior, status_novo,
      data_hora, usuario_responsavel, motivo, payload
    ) VALUES (
      v_ev_id, p_tenant_id::text, v_vch.id, v_vch.public_token, 'REATIVACAO_COBRANCA',
      CASE WHEN v_emp.id IS NOT NULL THEN 'DEBITO' ELSE 'NEUTRO' END,
      v_delta, v_saldo_ant, v_saldo_novo, 'ADMIN',
      v_vch.beneficiario_nome, v_vch.empresa_nome, v_vch.empresa_id,
      'CANCELADO', v_next_status, now(), COALESCE(NULLIF(trim(p_usuario_responsavel), ''), 'Admin'),
      COALESCE(NULLIF(trim(p_motivo), ''), 'Voucher reativado pela gestão'),
      CASE WHEN v_emp.id IS NOT NULL THEN jsonb_build_object('saldo_anterior', v_saldo_ant, 'saldo_novo', v_saldo_novo) ELSE '{}'::jsonb END
    );
  ELSE
    RAISE EXCEPTION 'Ação inválida: %. Use CANCELAR ou REATIVAR.', p_acao;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'voucher', to_jsonb(v_vch) - 'qr_secret',
    'partner', CASE WHEN v_emp.id IS NOT NULL THEN public.voucher_sanitize_partner(v_emp) ELSE NULL END
  );
END;
$fn$;

-- ----------------------------------------------------------------------------
-- 6. ATOMIC VIRTUAL CURRENCY REDEMPTION & REVERSAL (CASHIER / GASTROFOOD / TOTEM)
-- ----------------------------------------------------------------------------

-- Update voucher_scanner_reserve to keep PARCIAL vouchers usable while saldo_disponivel > 0
CREATE OR REPLACE FUNCTION public.voucher_scanner_reserve(
  p_token text,
  p_tenant_id uuid DEFAULT NULL,
  p_atendente text DEFAULT 'Operador Caixa',
  p_terminal_pin text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
DECLARE
  v_clean text;
  v_vch public.vouchers%ROWTYPE;
BEGIN
  v_clean := trim(COALESCE(p_token, ''));
  IF v_clean = '' THEN
    RAISE EXCEPTION 'Token ou código do voucher não informado.';
  END IF;

  SELECT * INTO v_vch
  FROM public.vouchers
  WHERE upper(public_token) = upper(v_clean) OR id = v_clean
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Voucher não encontrado na base de dados desta rede.';
  END IF;

  IF p_tenant_id IS NOT NULL AND v_vch.tenant_id <> p_tenant_id THEN
    RAISE EXCEPTION 'Este voucher pertence a outro estabelecimento e não pode ser validado neste caixa.';
  END IF;

  PERFORM public._voucher_authorize_scanner(v_vch.tenant_id, p_terminal_pin);

  IF v_vch.status IN ('RESGATADO', 'UTILIZADO') OR COALESCE(v_vch.saldo_disponivel, 0) <= 0 THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'ALREADY_REDEEMED',
      'error', 'Voucher já utilizado integralmente (saldo R$ 0,00)!',
      'voucher', to_jsonb(v_vch) - 'qr_secret',
      'restaurante', public.voucher_get_store_profile(v_vch.tenant_id)
    );
  END IF;

  IF v_vch.status = 'CANCELADO' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'CANCELLED',
      'error', 'Voucher cancelado pela empresa ou administração.',
      'voucher', to_jsonb(v_vch) - 'qr_secret',
      'restaurante', public.voucher_get_store_profile(v_vch.tenant_id)
    );
  END IF;

  IF v_vch.validade_fim IS NOT NULL AND v_vch.validade_fim < now() THEN
    UPDATE public.vouchers SET status = 'EXPIRADO', updated_at = now() WHERE id = v_vch.id RETURNING * INTO v_vch;
    RETURN jsonb_build_object(
      'success', false,
      'code', 'EXPIRED',
      'error', 'Voucher com validade expirada.',
      'voucher', to_jsonb(v_vch) - 'qr_secret',
      'restaurante', public.voucher_get_store_profile(v_vch.tenant_id)
    );
  END IF;

  -- Check if sponsoring partner company was suspended
  IF COALESCE(v_vch.empresa_id, '') <> '' THEN
    IF EXISTS (
      SELECT 1 FROM public.voucher_empresas_parceiras
      WHERE id = v_vch.empresa_id AND tenant_id = v_vch.tenant_id AND COALESCE(ativo, false) = false
    ) THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'PARTNER_SUSPENDED',
        'error', 'A empresa parceira emissora deste voucher encontra-se suspensa.',
        'voucher', to_jsonb(v_vch) - 'qr_secret',
        'restaurante', public.voucher_get_store_profile(v_vch.tenant_id)
      );
    END IF;
  END IF;

  IF v_vch.status = 'RESERVADO' AND v_vch.lock_until IS NOT NULL AND v_vch.lock_until > now() THEN
    RETURN jsonb_build_object(
      'success', true,
      'reserved_now', false,
      'voucher', to_jsonb(v_vch) - 'qr_secret',
      'restaurante', public.voucher_get_store_profile(v_vch.tenant_id)
    );
  END IF;

  UPDATE public.vouchers
  SET
    status = CASE WHEN COALESCE(valor_utilizado, 0) > 0 THEN 'PARCIAL' ELSE 'RESERVADO' END,
    lock_until = now() + interval '5 minutes',
    updated_at = now()
  WHERE id = v_vch.id
  RETURNING * INTO v_vch;

  RETURN jsonb_build_object(
    'success', true,
    'reserved_now', true,
    'voucher', to_jsonb(v_vch) - 'qr_secret',
    'restaurante', public.voucher_get_store_profile(v_vch.tenant_id)
  );
END;
$fn$;

-- Universal Atomic Redemption RPC: supports full OR partial debit, order capping, idempotency & channels (Caixa / GastroFood / Totem)
CREATE OR REPLACE FUNCTION public.voucher_redeem_atomic(
  p_voucher_id_or_token text,
  p_tenant_id uuid,
  p_valor_debitar numeric DEFAULT NULL,
  p_cap_at_available boolean DEFAULT false,
  p_canal text DEFAULT 'TERMINAL_CAIXA',
  p_atendente text DEFAULT 'Operador Caixa',
  p_pedido_externo text DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_terminal_pin text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
DECLARE
  v_clean text;
  v_idem text;
  v_existing_ev public.voucher_events%ROWTYPE;
  v_vch public.vouchers%ROWTYPE;
  v_avail numeric(10,2);
  v_req numeric(10,2);
  v_debit numeric(10,2);
  v_order_remaining numeric(10,2) := 0.00;
  v_new_used numeric(10,2);
  v_new_avail numeric(10,2);
  v_prev_status text;
  v_new_status text;
  v_op_type text;
  v_ev_id text;
  v_ev_row public.voucher_events%ROWTYPE;
  v_canal_norm text;
  v_atend_norm text;
BEGIN
  v_clean := trim(COALESCE(p_voucher_id_or_token, ''));
  IF v_clean = '' THEN
    RAISE EXCEPTION 'Identificador ou código do voucher é obrigatório.';
  END IF;
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Estabelecimento (tenant_id) é obrigatório para baixa.';
  END IF;

  -- Authorize (service_role from External API Gateway passes automatically; anon/authenticated checks tenant or PIN)
  IF auth.role() <> 'service_role' THEN
    PERFORM public._voucher_authorize_scanner(p_tenant_id, p_terminal_pin);
  END IF;

  v_idem := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  IF v_idem IS NOT NULL THEN
    SELECT * INTO v_existing_ev
    FROM public.voucher_events
    WHERE tenant_id = p_tenant_id::text
      AND idempotency_key = v_idem
    LIMIT 1;

    IF FOUND THEN
      SELECT * INTO v_vch FROM public.vouchers WHERE id = v_existing_ev.voucher_id;
      RETURN jsonb_build_object(
        'success', true,
        'idempotent_replay', true,
        'transaction_id', v_existing_ev.id,
        'ledger_hash', v_existing_ev.hash_transacao,
        'debited_amount', v_existing_ev.valor,
        'voucher_balance_before', v_existing_ev.saldo_anterior,
        'voucher_balance_after', v_existing_ev.saldo_posterior,
        'customer_remaining_to_pay', COALESCE((v_existing_ev.payload->>'customer_remaining_to_pay')::numeric, 0.00),
        'voucher', to_jsonb(v_vch) - 'qr_secret',
        'restaurante', public.voucher_get_store_profile(p_tenant_id)
      );
    END IF;
  END IF;

  SELECT * INTO v_vch
  FROM public.vouchers
  WHERE (id = v_clean OR upper(public_token) = upper(v_clean))
    AND tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Voucher não encontrado neste estabelecimento.';
  END IF;

  IF v_vch.status = 'CANCELADO' THEN
    RAISE EXCEPTION 'Voucher cancelado não pode ser utilizado.';
  END IF;
  IF v_vch.validade_fim IS NOT NULL AND v_vch.validade_fim < now() THEN
    UPDATE public.vouchers SET status = 'EXPIRADO', lock_until = NULL, updated_at = now() WHERE id = v_vch.id;
    RAISE EXCEPTION 'Voucher expirado em %.', to_char(v_vch.validade_fim AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY');
  END IF;

  IF COALESCE(v_vch.empresa_id, '') <> '' THEN
    IF EXISTS (
      SELECT 1 FROM public.voucher_empresas_parceiras
      WHERE id = v_vch.empresa_id AND tenant_id = v_vch.tenant_id AND COALESCE(ativo, false) = false
    ) THEN
      RAISE EXCEPTION 'A empresa parceira emissora deste voucher está suspensa.';
    END IF;
  END IF;

  v_avail := ROUND(COALESCE(v_vch.saldo_disponivel, v_vch.valor_original - COALESCE(v_vch.valor_utilizado, 0), 0), 2);
  IF v_vch.status IN ('RESGATADO', 'UTILIZADO') OR v_avail <= 0 THEN
    RAISE EXCEPTION 'Bloqueio antifraude: este voucher já foi integralmente utilizado (saldo R$ 0,00)!';
  END IF;

  IF p_valor_debitar IS NULL THEN
    v_debit := v_avail;
  ELSE
    v_req := ROUND(p_valor_debitar, 2);
    IF v_req <= 0 THEN
      RAISE EXCEPTION 'O valor a descontar do voucher deve ser maior que R$ 0,00.';
    END IF;

    IF v_req > v_avail THEN
      IF COALESCE(p_cap_at_available, false) THEN
        v_debit := v_avail;
        v_order_remaining := ROUND(v_req - v_avail, 2);
      ELSE
        RAISE EXCEPTION 'Saldo insuficiente no voucher (disponível R$ %, solicitado R$ %).',
          to_char(v_avail, 'FM999999990.00'), to_char(v_req, 'FM999999990.00');
      END IF;
    ELSIF v_req < v_avail AND NOT COALESCE(v_vch.permite_uso_parcial, true) THEN
      RAISE EXCEPTION 'Este voucher exige utilização integral de R$ % em uma única compra.',
        to_char(v_avail, 'FM999999990.00');
    ELSE
      v_debit := v_req;
    END IF;
  END IF;

  v_prev_status := v_vch.status;
  v_new_used := ROUND(COALESCE(v_vch.valor_utilizado, 0) + v_debit, 2);
  v_new_avail := ROUND(v_vch.valor_original - v_new_used, 2);
  v_new_status := CASE WHEN v_new_avail <= 0 THEN 'RESGATADO' ELSE 'PARCIAL' END;
  v_op_type := CASE WHEN v_new_avail <= 0 AND v_debit = v_vch.valor_original THEN 'RESGATADO' ELSE 'CONSUMO_PARCIAL' END;
  v_canal_norm := upper(COALESCE(NULLIF(trim(p_canal), ''), 'TERMINAL_CAIXA'));
  v_atend_norm := COALESCE(NULLIF(trim(p_atendente), ''), v_canal_norm);

  UPDATE public.vouchers
  SET
    status = v_new_status,
    valor_utilizado = v_new_used,
    saldo_disponivel = v_new_avail,
    data_resgate = now(),
    atendente_id = v_atend_norm,
    ultimo_canal_resgate = v_canal_norm,
    ultimo_pedido_externo = COALESCE(NULLIF(trim(p_pedido_externo), ''), ultimo_pedido_externo),
    lock_until = NULL,
    updated_at = now()
  WHERE id = v_vch.id
  RETURNING * INTO v_vch;

  v_ev_id := 'ev-' || substr(md5(random()::text || clock_timestamp()::text || v_vch.id), 1, 10);
  INSERT INTO public.voucher_events (
    id, tenant_id, voucher_id, voucher_token, empresa_id, tipo_operacao, natureza, valor,
    saldo_anterior, saldo_posterior, origem_canal, referencia_externa, idempotency_key,
    beneficiario_nome, empresa_origem, status_anterior, status_novo,
    data_hora, usuario_responsavel, motivo, payload
  ) VALUES (
    v_ev_id,
    v_vch.tenant_id::text,
    v_vch.id,
    v_vch.public_token,
    v_vch.empresa_id,
    v_op_type,
    'DEBITO',
    v_debit,
    v_avail,
    v_new_avail,
    v_canal_norm,
    NULLIF(trim(COALESCE(p_pedido_externo, '')), ''),
    v_idem,
    v_vch.beneficiario_nome,
    v_vch.empresa_nome,
    v_prev_status,
    v_new_status,
    now(),
    v_atend_norm,
    format('Consumo em %s%s: -R$ %s (saldo voucher R$ %s)',
      v_canal_norm,
      CASE WHEN COALESCE(trim(p_pedido_externo), '') <> '' THEN ' [Pedido ' || trim(p_pedido_externo) || ']' ELSE '' END,
      to_char(v_debit, 'FM999999990.00'),
      to_char(v_new_avail, 'FM999999990.00')
    ),
    jsonb_build_object(
      'atendente', v_atend_norm,
      'canal', v_canal_norm,
      'pedido_externo', NULLIF(trim(COALESCE(p_pedido_externo, '')), ''),
      'requested_amount', COALESCE(p_valor_debitar, v_debit),
      'debited_amount', v_debit,
      'voucher_balance_before', v_avail,
      'voucher_balance_after', v_new_avail,
      'customer_remaining_to_pay', v_order_remaining
    )
  )
  RETURNING * INTO v_ev_row;

  RETURN jsonb_build_object(
    'success', true,
    'idempotent_replay', false,
    'transaction_id', v_ev_row.id,
    'ledger_hash', v_ev_row.hash_transacao,
    'debited_amount', v_debit,
    'voucher_balance_before', v_avail,
    'voucher_balance_after', v_new_avail,
    'customer_remaining_to_pay', v_order_remaining,
    'voucher', to_jsonb(v_vch) - 'qr_secret',
    'restaurante', public.voucher_get_store_profile(v_vch.tenant_id)
  );
END;
$fn$;

-- Keep backward-compatible 4-arg voucher_scanner_confirm delegating to voucher_redeem_atomic AND add optional amount overload
CREATE OR REPLACE FUNCTION public.voucher_scanner_confirm(
  p_voucher_id text,
  p_tenant_id uuid DEFAULT NULL,
  p_atendente text DEFAULT 'Operador Caixa',
  p_terminal_pin text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
DECLARE
  v_tid uuid;
BEGIN
  v_tid := p_tenant_id;
  IF v_tid IS NULL THEN
    SELECT tenant_id INTO v_tid FROM public.vouchers
    WHERE id = p_voucher_id OR upper(public_token) = upper(p_voucher_id)
    LIMIT 1;
  END IF;

  RETURN public.voucher_redeem_atomic(
    p_voucher_id,
    v_tid,
    NULL,
    false,
    'TERMINAL_CAIXA',
    p_atendente,
    NULL,
    NULL,
    p_terminal_pin
  );
END;
$fn$;

-- Atomic Reversal of an External API / POS Redemption (e.g., cancelled GastroFood / Totem order)
CREATE OR REPLACE FUNCTION public.voucher_reverse_redemption_atomic(
  p_tenant_id uuid,
  p_transaction_id text DEFAULT NULL,
  p_pedido_externo text DEFAULT NULL,
  p_voucher_token text DEFAULT NULL,
  p_motivo text DEFAULT 'Estorno de pedido cancelado',
  p_operador text DEFAULT 'API Externa',
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
DECLARE
  v_idem text;
  v_existing_rev public.voucher_events%ROWTYPE;
  v_orig_ev public.voucher_events%ROWTYPE;
  v_vch public.vouchers%ROWTYPE;
  v_avail_ant numeric(10,2);
  v_refund numeric(10,2);
  v_new_used numeric(10,2);
  v_new_avail numeric(10,2);
  v_prev_status text;
  v_new_status text;
  v_ev_id text;
  v_ev_row public.voucher_events%ROWTYPE;
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'tenant_id é obrigatório para estorno.';
  END IF;

  IF auth.role() <> 'service_role' THEN
    PERFORM public.voucher_assert_merchant_access(p_tenant_id);
  END IF;

  v_idem := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
  IF v_idem IS NOT NULL THEN
    SELECT * INTO v_existing_rev
    FROM public.voucher_events
    WHERE tenant_id = p_tenant_id::text AND idempotency_key = v_idem
    LIMIT 1;

    IF FOUND THEN
      SELECT * INTO v_vch FROM public.vouchers WHERE id = v_existing_rev.voucher_id;
      RETURN jsonb_build_object(
        'success', true,
        'idempotent_replay', true,
        'reversal_transaction_id', v_existing_rev.id,
        'ledger_hash', v_existing_rev.hash_transacao,
        'refunded_amount', v_existing_rev.valor,
        'voucher_balance_after', v_existing_rev.saldo_posterior,
        'voucher', to_jsonb(v_vch) - 'qr_secret'
      );
    END IF;
  END IF;

  SELECT * INTO v_orig_ev
  FROM public.voucher_events e
  WHERE e.tenant_id = p_tenant_id::text
    AND e.tipo_operacao IN ('RESGATADO', 'CONSUMO_PARCIAL')
    AND (
      (COALESCE(trim(p_transaction_id), '') <> '' AND e.id = trim(p_transaction_id))
      OR (
        COALESCE(trim(p_transaction_id), '') = ''
        AND COALESCE(trim(p_pedido_externo), '') <> ''
        AND e.referencia_externa = trim(p_pedido_externo)
        AND (COALESCE(trim(p_voucher_token), '') = '' OR upper(e.voucher_token) = upper(trim(p_voucher_token)))
      )
    )
  ORDER BY e.ledger_seq DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transação de consumo original não localizada para estorno.';
  END IF;

  -- Prevent double-reversal of the same original transaction
  IF EXISTS (
    SELECT 1 FROM public.voucher_events r
    WHERE r.tenant_id = p_tenant_id::text
      AND r.tipo_operacao = 'ESTORNO_CONSUMO_API'
      AND (r.payload->>'reversed_transaction_id') = v_orig_ev.id
  ) THEN
    RAISE EXCEPTION 'Esta transação (%s) já foi estornada anteriormente.', v_orig_ev.id;
  END IF;

  SELECT * INTO v_vch
  FROM public.vouchers
  WHERE id = v_orig_ev.voucher_id AND tenant_id = p_tenant_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Voucher vinculado à transação não encontrado.';
  END IF;
  IF v_vch.status = 'CANCELADO' THEN
    RAISE EXCEPTION 'O voucher já foi cancelado junto à empresa parceira.';
  END IF;

  v_avail_ant := ROUND(COALESCE(v_vch.saldo_disponivel, 0), 2);
  v_refund := ROUND(LEAST(v_orig_ev.valor, COALESCE(v_vch.valor_utilizado, 0)), 2);
  IF v_refund <= 0 THEN
    RAISE EXCEPTION 'Não há valor utilizado pendente para estorno neste voucher.';
  END IF;

  v_prev_status := v_vch.status;
  v_new_used := ROUND(GREATEST(v_vch.valor_utilizado - v_refund, 0), 2);
  v_new_avail := ROUND(v_vch.valor_original - v_new_used, 2);
  v_new_status := CASE WHEN v_new_used > 0 THEN 'PARCIAL' ELSE 'CRIADO' END;

  UPDATE public.vouchers
  SET
    status = v_new_status,
    valor_utilizado = v_new_used,
    saldo_disponivel = v_new_avail,
    data_resgate = CASE WHEN v_new_used > 0 THEN data_resgate ELSE NULL END,
    lock_until = NULL,
    updated_at = now()
  WHERE id = v_vch.id
  RETURNING * INTO v_vch;

  v_ev_id := 'ev-' || substr(md5(random()::text || clock_timestamp()::text || v_vch.id), 1, 10);
  INSERT INTO public.voucher_events (
    id, tenant_id, voucher_id, voucher_token, empresa_id, tipo_operacao, natureza, valor,
    saldo_anterior, saldo_posterior, origem_canal, referencia_externa, idempotency_key,
    beneficiario_nome, empresa_origem, status_anterior, status_novo,
    data_hora, usuario_responsavel, motivo, payload
  ) VALUES (
    v_ev_id,
    p_tenant_id::text,
    v_vch.id,
    v_vch.public_token,
    v_vch.empresa_id,
    'ESTORNO_CONSUMO_API',
    'CREDITO',
    v_refund,
    v_avail_ant,
    v_new_avail,
    COALESCE(v_orig_ev.origem_canal, 'API_EXTERNA'),
    COALESCE(NULLIF(trim(p_pedido_externo), ''), v_orig_ev.referencia_externa),
    v_idem,
    v_vch.beneficiario_nome,
    v_vch.empresa_nome,
    v_prev_status,
    v_new_status,
    now(),
    COALESCE(NULLIF(trim(p_operador), ''), 'API Externa'),
    COALESCE(NULLIF(trim(p_motivo), ''), format('Estorno da transação %s (+R$ %s devolvidos ao voucher)', v_orig_ev.id, to_char(v_refund, 'FM999999990.00'))),
    jsonb_build_object(
      'reversed_transaction_id', v_orig_ev.id,
      'refunded_amount', v_refund,
      'voucher_balance_before', v_avail_ant,
      'voucher_balance_after', v_new_avail
    )
  )
  RETURNING * INTO v_ev_row;

  RETURN jsonb_build_object(
    'success', true,
    'idempotent_replay', false,
    'reversal_transaction_id', v_ev_row.id,
    'ledger_hash', v_ev_row.hash_transacao,
    'refunded_amount', v_refund,
    'voucher_balance_after', v_new_avail,
    'voucher', to_jsonb(v_vch) - 'qr_secret'
  );
END;
$fn$;

-- ----------------------------------------------------------------------------
-- 7. SCOPED EXTERNAL API KEY MANAGEMENT & BANK INTEGRITY AUDITOR RPCs
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.voucher_merchant_list_api_keys(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
BEGIN
  PERFORM public.voucher_assert_merchant_access(p_tenant_id);

  RETURN jsonb_build_object(
    'success', true,
    'api_keys', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', k.id,
        'tenant_id', k.tenant_id,
        'nome', k.nome,
        'key_prefix', k.key_prefix,
        'canais_permitidos', k.canais_permitidos,
        'ativo', k.ativo,
        'criado_por', k.criado_por,
        'last_used_at', k.last_used_at,
        'revoked_at', k.revoked_at,
        'created_at', k.created_at
      ) ORDER BY k.ativo DESC, k.created_at DESC)
      FROM public.voucher_api_keys k
      WHERE k.tenant_id = p_tenant_id
    ), '[]'::jsonb)
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.voucher_merchant_create_api_key(
  p_tenant_id uuid,
  p_nome text,
  p_canais text[] DEFAULT ARRAY['GASTROFOOD', 'TOTEM', 'PDV_RESTAURANTE', 'API_EXTERNA']
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
DECLARE
  v_id text;
  v_raw_key text;
  v_prefix text;
  v_hash text;
  v_row public.voucher_api_keys%ROWTYPE;
BEGIN
  PERFORM public.voucher_assert_merchant_access(p_tenant_id);

  IF COALESCE(trim(p_nome), '') = '' THEN
    RAISE EXCEPTION 'Informe um nome identificador para a chave (ex: GastroFood Delivery, Totem Loja 1).';
  END IF;

  v_id := 'vak-' || substr(md5(random()::text || clock_timestamp()::text || p_tenant_id::text), 1, 10);
  v_raw_key := 'vch_live_' || encode(extensions.gen_random_bytes(24), 'hex');
  v_prefix := substr(v_raw_key, 1, 16) || '...' || right(v_raw_key, 4);
  v_hash := encode(extensions.digest(v_raw_key, 'sha256'), 'hex');

  INSERT INTO public.voucher_api_keys (
    id, tenant_id, nome, key_prefix, key_hash, canais_permitidos, ativo, criado_por, created_at
  ) VALUES (
    v_id,
    p_tenant_id,
    trim(p_nome),
    v_prefix,
    v_hash,
    COALESCE(p_canais, ARRAY['GASTROFOOD', 'TOTEM', 'PDV_RESTAURANTE', 'API_EXTERNA']),
    true,
    COALESCE(auth.email(), 'Admin'),
    now()
  )
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'success', true,
    'raw_api_key', v_raw_key,
    'api_key', jsonb_build_object(
      'id', v_row.id,
      'tenant_id', v_row.tenant_id,
      'nome', v_row.nome,
      'key_prefix', v_row.key_prefix,
      'canais_permitidos', v_row.canais_permitidos,
      'ativo', v_row.ativo,
      'created_at', v_row.created_at
    )
  );
END;
$fn$;

CREATE OR REPLACE FUNCTION public.voucher_merchant_revoke_api_key(
  p_tenant_id uuid,
  p_key_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
BEGIN
  PERFORM public.voucher_assert_merchant_access(p_tenant_id);

  UPDATE public.voucher_api_keys
  SET ativo = false, revoked_at = now()
  WHERE id = p_key_id AND tenant_id = p_tenant_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Chave de API não encontrada neste estabelecimento.';
  END IF;

  RETURN jsonb_build_object('success', true);
END;
$fn$;

-- Bank-Grade Cryptographic & Mathematical Ledger Integrity Auditor
CREATE OR REPLACE FUNCTION public.voucher_audit_ledger_integrity(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
DECLARE
  v_ev RECORD;
  v_prev text := 'GENESIS';
  v_expected_hash text;
  v_checked_events int := 0;
  v_broken_hashes int := 0;
  v_first_broken_id text := NULL;
  v_head_hash text := 'GENESIS';
  v_emp RECORD;
  v_absorbed numeric(12,2);
  v_credits numeric(12,2);
  v_debits_adj numeric(12,2);
  v_expected_bal numeric(12,2);
  v_partner_checks jsonb := '[]'::jsonb;
  v_partner_discrepancies int := 0;
  v_voucher_anomalies int := 0;
BEGIN
  IF auth.role() <> 'service_role' THEN
    PERFORM public.voucher_assert_merchant_access(p_tenant_id);
  END IF;

  -- 1. Verify full SHA-256 hash chain across every event of this tenant
  FOR v_ev IN
    SELECT *
    FROM public.voucher_events
    WHERE tenant_id = p_tenant_id::text
    ORDER BY ledger_seq ASC
  LOOP
    v_checked_events := v_checked_events + 1;
    v_expected_hash := public._voucher_compute_event_hash(
      v_prev,
      v_ev.ledger_seq,
      v_ev.id,
      v_ev.tenant_id,
      v_ev.empresa_id,
      v_ev.voucher_id,
      v_ev.tipo_operacao,
      v_ev.valor
    );

    IF COALESCE(v_ev.prev_hash, '') <> v_prev OR COALESCE(v_ev.hash_transacao, '') <> v_expected_hash THEN
      v_broken_hashes := v_broken_hashes + 1;
      IF v_first_broken_id IS NULL THEN
        v_first_broken_id := v_ev.id;
      END IF;
    END IF;

    v_prev := COALESCE(v_ev.hash_transacao, v_expected_hash);
    v_head_hash := v_prev;
  END LOOP;

  -- 2. Verify conservation of value on every voucher
  SELECT count(*)::int INTO v_voucher_anomalies
  FROM public.vouchers
  WHERE tenant_id = p_tenant_id
    AND (
      valor_original <= 0
      OR valor_utilizado < 0
      OR saldo_disponivel < 0
      OR (upper(status) <> 'CANCELADO' AND ROUND(valor_utilizado + saldo_disponivel, 2) <> ROUND(valor_original, 2))
      OR (upper(status) = 'CANCELADO' AND saldo_disponivel <> 0)
    );

  -- 3. Verify every partner company's wallet against ledger provenance & absorbed vouchers
  FOR v_emp IN
    SELECT * FROM public.voucher_empresas_parceiras WHERE tenant_id = p_tenant_id ORDER BY razao_social ASC
  LOOP
    SELECT COALESCE(SUM(
      CASE
        WHEN upper(status) = 'CANCELADO' THEN COALESCE(valor_utilizado, 0)
        ELSE COALESCE(valor_original, valor, 0)
      END
    ), 0.00)
    INTO v_absorbed
    FROM public.vouchers
    WHERE tenant_id = p_tenant_id AND empresa_id = v_emp.id;

    SELECT COALESCE(SUM(COALESCE(valor, 0)), 0.00)
    INTO v_credits
    FROM public.voucher_events
    WHERE tenant_id = p_tenant_id::text
      AND empresa_id = v_emp.id
      AND tipo_operacao IN (
        'CREDITO_INICIAL',
        'CREDITO_ABERTURA_AUDITORIA',
        'RECARGA_CREDITO',
        'RECARGA_CORTESIA',
        'RENOVACAO_MENSAL',
        'COMPRA_CREDITO_APROVADA'
      );

    SELECT COALESCE(SUM(COALESCE(valor, 0)), 0.00)
    INTO v_debits_adj
    FROM public.voucher_events
    WHERE tenant_id = p_tenant_id::text
      AND empresa_id = v_emp.id
      AND tipo_operacao IN ('AJUSTE_SALDO', 'AJUSTE_SALDO_DEBITO');

    v_expected_bal := ROUND((v_credits - v_debits_adj) - v_absorbed, 2);
    IF ABS(ROUND(COALESCE(v_emp.saldo_credito, 0), 2) - v_expected_bal) > 0.01 THEN
      v_partner_discrepancies := v_partner_discrepancies + 1;
    END IF;

    v_partner_checks := v_partner_checks || jsonb_build_object(
      'empresa_id', v_emp.id,
      'nome', COALESCE(v_emp.nome_fantasia, v_emp.razao_social),
      'creditos_entrantes', v_credits - v_debits_adj,
      'vouchers_absorvidos', v_absorbed,
      'saldo_esperado', v_expected_bal,
      'saldo_atual', ROUND(COALESCE(v_emp.saldo_credito, 0), 2),
      'integro', (ABS(ROUND(COALESCE(v_emp.saldo_credito, 0), 2) - v_expected_bal) <= 0.01)
    );
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'healthy', (v_broken_hashes = 0 AND v_partner_discrepancies = 0 AND v_voucher_anomalies = 0),
    'checked_events', v_checked_events,
    'broken_hashes', v_broken_hashes,
    'first_broken_event_id', v_first_broken_id,
    'head_hash', v_head_hash,
    'voucher_anomalies', v_voucher_anomalies,
    'partner_discrepancies', v_partner_discrepancies,
    'partners_audit', v_partner_checks,
    'audited_at', now()
  );
END;
$fn$;

-- Also include ledger_seq DESC order in merchant dashboard events
CREATE OR REPLACE FUNCTION public.voucher_merchant_get_dashboard(p_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $fn$
BEGIN
  PERFORM public.voucher_assert_merchant_access(p_tenant_id);
  PERFORM public.voucher_process_monthly_renewals(p_tenant_id, NULL, false);

  RETURN jsonb_build_object(
    'success', true,
    'tenant', public.voucher_get_store_profile(p_tenant_id),
    'partners', COALESCE((
      SELECT jsonb_agg(public.voucher_sanitize_partner(e) ORDER BY e.created_at DESC)
      FROM public.voucher_empresas_parceiras e
      WHERE e.tenant_id = p_tenant_id
    ), '[]'::jsonb),
    'campaigns', COALESCE((
      SELECT jsonb_agg(to_jsonb(c) ORDER BY c.created_at DESC)
      FROM public.voucher_campanhas c
      WHERE c.tenant_id = p_tenant_id
    ), '[]'::jsonb),
    'colaboradores', COALESCE((
      SELECT jsonb_agg(to_jsonb(col) ORDER BY col.nome ASC)
      FROM public.voucher_colaboradores col
      WHERE col.tenant_id = p_tenant_id
    ), '[]'::jsonb),
    'vouchers', COALESCE((
      SELECT jsonb_agg(to_jsonb(v) - 'qr_secret' ORDER BY v.created_at DESC)
      FROM public.vouchers v
      WHERE v.tenant_id = p_tenant_id
    ), '[]'::jsonb),
    'credit_orders', COALESCE((
      SELECT jsonb_agg(to_jsonb(o) ORDER BY o.created_at DESC)
      FROM public.voucher_credit_orders o
      WHERE o.tenant_id = p_tenant_id
    ), '[]'::jsonb),
    'events', COALESCE((
      SELECT jsonb_agg(to_jsonb(ev) ORDER BY ev.ledger_seq DESC)
      FROM (
        SELECT *
        FROM public.voucher_events e
        WHERE e.tenant_id = p_tenant_id::text
        ORDER BY e.ledger_seq DESC NULLS LAST
        LIMIT 350
      ) ev
    ), '[]'::jsonb),
    'instances', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', wi.id,
        'display_name', wi.display_name,
        'whatsapp_name', wi.whatsapp_name,
        'phone_number', wi.phone_number,
        'status', wi.status
      ) ORDER BY (wi.status = 'connected') DESC, wi.display_name ASC)
      FROM public.whatsapp_instances wi
      WHERE wi.tenant_id = p_tenant_id
    ), '[]'::jsonb)
  );
END;
$fn$;

-- ----------------------------------------------------------------------------
-- 8. STRICT EXECUTION GRANTS FOR NEW v3 FUNCTIONS
-- ----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public._voucher_resolve_portal_session_raw(text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._voucher_compute_event_hash(text, bigint, text, text, text, text, text, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.voucher_portal_complete_google_link(text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.voucher_portal_google_login(text, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.voucher_portal_complete_google_link_self(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.voucher_portal_google_login_self(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.voucher_reverse_redemption_atomic(uuid, text, text, text, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.voucher_merchant_reset_partner_google(uuid, text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.voucher_merchant_list_api_keys(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.voucher_merchant_create_api_key(uuid, text, text[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.voucher_merchant_revoke_api_key(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.voucher_audit_ledger_integrity(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.voucher_redeem_atomic(text, uuid, numeric, boolean, text, text, text, text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public._voucher_resolve_portal_session_raw(text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public._voucher_compute_event_hash(text, bigint, text, text, text, text, text, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.voucher_portal_complete_google_link(text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.voucher_portal_google_login(text, text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.voucher_portal_complete_google_link_self(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.voucher_portal_google_login_self(uuid) TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.voucher_redeem_atomic(text, uuid, numeric, boolean, text, text, text, text, text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.voucher_reverse_redemption_atomic(uuid, text, text, text, text, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.voucher_merchant_reset_partner_google(uuid, text, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.voucher_merchant_list_api_keys(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.voucher_merchant_create_api_key(uuid, text, text[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.voucher_merchant_revoke_api_key(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.voucher_audit_ledger_integrity(uuid) TO authenticated, service_role;

GRANT USAGE, SELECT ON SEQUENCE public.voucher_events_ledger_seq TO service_role;

NOTIFY pgrst, 'reload schema';
