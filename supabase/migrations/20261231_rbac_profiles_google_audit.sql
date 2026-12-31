-- ============================================================================
-- Migration: 20261231_rbac_profiles_google_audit.sql
-- Purpose:
--   0. Secret redaction helper + operation_logs trigger + one-time scrub of legacy secrets
--   1. public.rbac_profiles (4 built-in system profiles + 1 clone preset + per-tenant custom profiles)
--   2. Additive columns, backfills & hardened RLS on public.tenant_users (blocking anon cross-tenant dumps)
--   3. public.tenant_security_audit_logs (immutable append-only audit trail + log_tenant_security_event RPC)
--   4. Upgraded public.check_login + public.resolve_google_or_user_session + public.record_tenant_user_heartbeat
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Secret Redaction Helper & One-Time Historical Scrub on operation_logs
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.redact_security_snapshot(p_data jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_data IS NULL OR jsonb_typeof(p_data) <> 'object' THEN p_data
    ELSE (
      p_data
      - 'password'
      - 'encrypted_password'
      - 'evolution_api_key'
      - 'global_api_key'
    ) || (
      CASE WHEN p_data ? 'password' AND COALESCE(p_data->>'password', '') <> ''
           THEN jsonb_build_object('has_password', true)
           ELSE '{}'::jsonb
      END
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_redact_operation_logs()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF lower(COALESCE(NEW.table_name, '')) IN ('tenant_users', 'companies', 'face_auth') THEN
    NEW.before_state := public.redact_security_snapshot(NEW.before_state);
    NEW.after_state  := public.redact_security_snapshot(NEW.after_state);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_redact_operation_logs_secrets ON public.operation_logs;
CREATE TRIGGER trg_redact_operation_logs_secrets
  BEFORE INSERT OR UPDATE ON public.operation_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_redact_operation_logs();

-- One-time scrub of existing operation_logs rows so old plaintext passwords/keys are permanently redacted
UPDATE public.operation_logs
SET before_state = public.redact_security_snapshot(before_state),
    after_state  = public.redact_security_snapshot(after_state)
WHERE lower(COALESCE(table_name, '')) IN ('tenant_users', 'companies', 'face_auth')
  AND (
    (
      before_state IS NOT NULL
      AND jsonb_typeof(before_state) = 'object'
      AND (
        before_state ? 'password'
        OR before_state ? 'encrypted_password'
        OR before_state ? 'evolution_api_key'
        OR before_state ? 'global_api_key'
      )
    )
    OR (
      after_state IS NOT NULL
      AND jsonb_typeof(after_state) = 'object'
      AND (
        after_state ? 'password'
        OR after_state ? 'encrypted_password'
        OR after_state ? 'evolution_api_key'
        OR after_state ? 'global_api_key'
      )
    )
  );

-- Harden sync_to_auth_users so empty/case-insensitive emails and Google-only users (password IS NULL) never fail
CREATE OR REPLACE FUNCTION public.sync_to_auth_users()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
  v_user_id uuid;
  v_encrypted_password text;
  v_name text;
  v_email text := lower(trim(COALESCE(NEW.email, '')));
BEGIN
  IF v_email = '' THEN
    RETURN NEW;
  END IF;

  IF NEW.password IS NOT NULL AND trim(NEW.password) <> '' THEN
    v_encrypted_password := crypt(NEW.password, gen_salt('bf'));
  ELSE
    v_encrypted_password := NULL;
  END IF;

  IF TG_TABLE_NAME = 'tenant_users' THEN
    v_name := NEW.full_name;
  ELSIF TG_TABLE_NAME = 'companies' THEN
    v_name := NEW.name;
  ELSE
    v_name := '';
  END IF;

  SELECT id INTO v_user_id
  FROM auth.users
  WHERE lower(trim(COALESCE(email, ''))) = v_email
  LIMIT 1;

  IF v_user_id IS NOT NULL THEN
    UPDATE auth.users
    SET encrypted_password = COALESCE(v_encrypted_password, encrypted_password),
        raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('full_name', COALESCE(v_name, '')),
        updated_at = NOW()
    WHERE id = v_user_id;
  ELSE
    v_user_id := gen_random_uuid();

    INSERT INTO auth.users (
      instance_id, id, aud, role, email, encrypted_password,
      email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
      created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token
    ) VALUES (
      '00000000-0000-0000-0000-000000000000', v_user_id, 'authenticated', 'authenticated', v_email, v_encrypted_password,
      NOW(), '{"provider":"email","providers":["email"]}', jsonb_build_object('full_name', COALESCE(v_name, '')),
      NOW(), NOW(), '', '', '', ''
    );
  END IF;

  RETURN NEW;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 1. Table: public.rbac_profiles
--    - System profiles: is_system = true, tenant_id IS NULL (shared read-only)
--    - Custom profiles: is_system = false, tenant_id IS NOT NULL (strictly per-tenant)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rbac_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES public.tenants(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#3b82f6',
  icon TEXT NOT NULL DEFAULT 'shield',
  base_legacy_role TEXT NOT NULL DEFAULT 'agent'
    CHECK (base_legacy_role IN ('admin', 'company_admin', 'manager', 'agent', 'operator')),
  is_system BOOLEAN NOT NULL DEFAULT false,
  is_template BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by_email TEXT,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT rbac_profiles_scope_check CHECK (
    (is_system = true AND tenant_id IS NULL) OR
    (is_system = false AND tenant_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_rbac_profiles_system_slug
  ON public.rbac_profiles (lower(slug))
  WHERE tenant_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_rbac_profiles_tenant_slug
  ON public.rbac_profiles (tenant_id, lower(slug))
  WHERE tenant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_rbac_profiles_tenant_lookup
  ON public.rbac_profiles (tenant_id, is_system DESC, name ASC);

CREATE OR REPLACE FUNCTION public.trg_fn_protect_system_rbac_profiles()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF (TG_OP = 'DELETE' AND OLD.is_system = true) THEN
    RAISE EXCEPTION 'Perfis padrão do sistema não podem ser excluídos.';
  END IF;
  IF (TG_OP = 'UPDATE' AND OLD.is_system = true AND COALESCE(current_setting('app.allow_system_rbac_seed', true), '') <> 'on') THEN
    RAISE EXCEPTION 'Perfis padrão do sistema são imutáveis. Duplique o perfil para personalizá-lo na sua empresa.';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_system_rbac_profiles ON public.rbac_profiles;
CREATE TRIGGER trg_protect_system_rbac_profiles
  BEFORE UPDATE OR DELETE ON public.rbac_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_protect_system_rbac_profiles();

-- Seed 4 System Profiles + 1 Clone Preset Template (100% aligned with src/utils/rbacEngine.mjs)
SET LOCAL app.allow_system_rbac_seed = 'on';

INSERT INTO public.rbac_profiles (
  id, tenant_id, slug, name, description, color, icon, base_legacy_role, is_system, is_template, permissions
) VALUES
  (
    '00000000-0000-4000-a000-000000000001', NULL, 'system_admin',
    'Administrador da Empresa',
    'Acesso completo a todos os módulos operacionais, financeiros, RH/folha, usuários e configurações da empresa.',
    '#10b981', 'shield-check', 'admin', true, false,
    '{
      "chat": {"view": true, "create_edit": true, "delete_manage": true, "view_all_conversations": true, "control_ai": true},
      "contacts": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": true},
      "crm": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": true},
      "checklists": {"view": true, "create_edit": true, "delete_manage": true},
      "hr": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": true},
      "cash_bi": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": true},
      "vouchers": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": true},
      "automation_ai": {"view": true, "create_edit": true, "delete_manage": true},
      "instances": {"view": true, "create_edit": true, "delete_manage": true},
      "users_rbac": {"view": true, "create_edit": true, "delete_manage": true},
      "audit_logs": {"view": true, "delete_manage": true, "export_sensitive": true}
    }'::jsonb
  ),
  (
    '00000000-0000-4000-a000-000000000002', NULL, 'system_manager',
    'Gestor / Gerente Operacional',
    'Gestão completa de Atendimento, Contatos, CRM, Checklists, Quadro & Escala 5x2, Vouchers, Automações e visualização de Logs (sem acesso à Folha/Salários ou exclusão crítica de RBAC).',
    '#3b82f6', 'briefcase', 'company_admin', true, false,
    '{
      "chat": {"view": true, "create_edit": true, "delete_manage": true, "view_all_conversations": true, "control_ai": true},
      "contacts": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": true},
      "crm": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": true},
      "checklists": {"view": true, "create_edit": true, "delete_manage": true},
      "hr": {"view": true, "create_edit": true, "delete_manage": false, "export_sensitive": false},
      "cash_bi": {"view": false, "create_edit": false, "delete_manage": false, "export_sensitive": false},
      "vouchers": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": true},
      "automation_ai": {"view": true, "create_edit": true, "delete_manage": false},
      "instances": {"view": true, "create_edit": true, "delete_manage": false},
      "users_rbac": {"view": true, "create_edit": true, "delete_manage": false},
      "audit_logs": {"view": true, "delete_manage": false, "export_sensitive": false}
    }'::jsonb
  ),
  (
    '00000000-0000-4000-a000-000000000003', NULL, 'system_finance_hr',
    'Financeiro & RH / DP',
    'Acesso total à Conferência de Caixa & BI Financeiro, RH 360º completo (incluindo Salários, Folha Contábil, 13º e Rescisão TRCT), Vouchers, Contatos e Auditoria.',
    '#f59e0b', 'receipt', 'agent', true, false,
    '{
      "chat": {"view": false, "create_edit": false, "delete_manage": false, "view_all_conversations": false, "control_ai": false},
      "contacts": {"view": true, "create_edit": false, "delete_manage": false, "export_sensitive": false},
      "crm": {"view": false, "create_edit": false, "delete_manage": false, "export_sensitive": false},
      "checklists": {"view": false, "create_edit": false, "delete_manage": false},
      "hr": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": true},
      "cash_bi": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": true},
      "vouchers": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": true},
      "automation_ai": {"view": false, "create_edit": false, "delete_manage": false},
      "instances": {"view": false, "create_edit": false, "delete_manage": false},
      "users_rbac": {"view": false, "create_edit": false, "delete_manage": false},
      "audit_logs": {"view": true, "delete_manage": false, "export_sensitive": true}
    }'::jsonb
  ),
  (
    '00000000-0000-4000-a000-000000000004', NULL, 'system_agent',
    'Atendente / Operador',
    'Atendimento nas caixas liberadas, cadastro/edição de Contatos e CRM, e leitura de Checklists. Bloqueio estrito de Caixa/BI, RH/Folha, Instâncias, Usuários e Logs.',
    '#64748b', 'headset', 'agent', true, false,
    '{
      "chat": {"view": true, "create_edit": true, "delete_manage": false, "view_all_conversations": false, "control_ai": false},
      "contacts": {"view": true, "create_edit": true, "delete_manage": false, "export_sensitive": false},
      "crm": {"view": true, "create_edit": true, "delete_manage": false, "export_sensitive": false},
      "checklists": {"view": true, "create_edit": false, "delete_manage": false},
      "hr": {"view": false, "create_edit": false, "delete_manage": false, "export_sensitive": false},
      "cash_bi": {"view": false, "create_edit": false, "delete_manage": false, "export_sensitive": false},
      "vouchers": {"view": false, "create_edit": false, "delete_manage": false, "export_sensitive": false},
      "automation_ai": {"view": false, "create_edit": false, "delete_manage": false},
      "instances": {"view": false, "create_edit": false, "delete_manage": false},
      "users_rbac": {"view": false, "create_edit": false, "delete_manage": false},
      "audit_logs": {"view": false, "delete_manage": false, "export_sensitive": false}
    }'::jsonb
  ),
  (
    '00000000-0000-4000-a000-000000000005', NULL, 'supervisor_atendimento',
    'Supervisor de Atendimento',
    'Modelo pronto para clonagem: visão de todas as conversas das caixas, controle do Robô I.A., CRM, Contatos, leitura de Caixas de Entrada e Logs de Operações.',
    '#6366f1', 'user-check', 'agent', true, true,
    '{
      "chat": {"view": true, "create_edit": true, "delete_manage": true, "view_all_conversations": true, "control_ai": true},
      "contacts": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": false},
      "crm": {"view": true, "create_edit": true, "delete_manage": true, "export_sensitive": false},
      "checklists": {"view": true, "create_edit": true, "delete_manage": false},
      "hr": {"view": false, "create_edit": false, "delete_manage": false, "export_sensitive": false},
      "cash_bi": {"view": false, "create_edit": false, "delete_manage": false, "export_sensitive": false},
      "vouchers": {"view": true, "create_edit": true, "delete_manage": false, "export_sensitive": false},
      "automation_ai": {"view": true, "create_edit": true, "delete_manage": false},
      "instances": {"view": true, "create_edit": false, "delete_manage": false},
      "users_rbac": {"view": false, "create_edit": false, "delete_manage": false},
      "audit_logs": {"view": true, "delete_manage": false, "export_sensitive": false}
    }'::jsonb
  )
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  color = EXCLUDED.color,
  icon = EXCLUDED.icon,
  base_legacy_role = EXCLUDED.base_legacy_role,
  is_template = EXCLUDED.is_template,
  permissions = EXCLUDED.permissions,
  updated_at = now();

-- ----------------------------------------------------------------------------
-- 2. Additive Columns, Backfills & Hardened RLS on public.tenant_users
-- ----------------------------------------------------------------------------
ALTER TABLE public.tenant_users
  ADD COLUMN IF NOT EXISTS rbac_profile_id UUID REFERENCES public.rbac_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS custom_permissions_override JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deactivated_reason TEXT,
  ADD COLUMN IF NOT EXISTS google_email TEXT,
  ADD COLUMN IF NOT EXISTS google_sub TEXT,
  ADD COLUMN IF NOT EXISTS google_avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS google_linked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS auth_methods TEXT[] NOT NULL DEFAULT ARRAY['password']::TEXT[],
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_login_method TEXT,
  ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_active_route TEXT,
  ADD COLUMN IF NOT EXISTS last_user_agent TEXT,
  ADD COLUMN IF NOT EXISTS login_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS collaborator_profile_id UUID REFERENCES public.users_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_tenant_users_tenant_active
  ON public.tenant_users (tenant_id, is_active);

CREATE INDEX IF NOT EXISTS idx_tenant_users_lower_email
  ON public.tenant_users (lower(email));

CREATE INDEX IF NOT EXISTS idx_tenant_users_lower_google_email
  ON public.tenant_users (lower(google_email))
  WHERE google_email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tenant_users_rbac_profile
  ON public.tenant_users (rbac_profile_id);

CREATE INDEX IF NOT EXISTS idx_tenant_users_collaborator_profile
  ON public.tenant_users (collaborator_profile_id)
  WHERE collaborator_profile_id IS NOT NULL;

-- Backfill 2a: Map legacy roles to system RBAC profiles without altering existing role column
UPDATE public.tenant_users
SET rbac_profile_id = CASE
  WHEN lower(COALESCE(role, 'agent')) IN ('admin', 'company_admin', 'owner')
    THEN '00000000-0000-4000-a000-000000000001'::uuid
  WHEN lower(COALESCE(role, 'agent')) IN ('manager', 'gestor', 'gerente')
    THEN '00000000-0000-4000-a000-000000000002'::uuid
  WHEN lower(COALESCE(role, 'agent')) IN ('finance_hr', 'financeiro', 'rh')
    THEN '00000000-0000-4000-a000-000000000003'::uuid
  ELSE '00000000-0000-4000-a000-000000000004'::uuid
END
WHERE rbac_profile_id IS NULL;

-- Backfill 2b: Promote settings->>'google_email' into google_email column where present
UPDATE public.tenant_users
SET google_email = lower(trim(settings->>'google_email')),
    google_linked_at = COALESCE(google_linked_at, created_at, now())
WHERE google_email IS NULL
  AND COALESCE(trim(settings->>'google_email'), '') <> '';

-- Backfill 2c: Compute accurate auth_methods array
UPDATE public.tenant_users
SET auth_methods = CASE
  WHEN COALESCE(length(trim(password)), 0) > 0 AND COALESCE(length(trim(google_email)), 0) > 0
    THEN ARRAY['password', 'google']::text[]
  WHEN COALESCE(length(trim(google_email)), 0) > 0
    THEN ARRAY['google']::text[]
  WHEN COALESCE(length(trim(password)), 0) > 0
    THEN ARRAY['password']::text[]
  ELSE ARRAY[]::text[]
END;

-- Backfill 2d: Fix empty allowed_companies (e.g. Karina & Leonardo in Burguer Plus) so primary tenant_id is always included
UPDATE public.tenant_users
SET allowed_companies = jsonb_build_array(tenant_id::text)
WHERE allowed_companies IS NULL
   OR jsonb_typeof(allowed_companies) <> 'array'
   OR jsonb_array_length(allowed_companies) = 0;

-- Backfill 2e: Link tenant_users to HR 360º users_profiles strictly within the same tenant_id
UPDATE public.tenant_users tu
SET collaborator_profile_id = up.id
FROM public.users_profiles up
WHERE tu.collaborator_profile_id IS NULL
  AND up.tenant_id = tu.tenant_id
  AND (
    up.id = tu.user_id
    OR (COALESCE(trim(tu.email), '') <> '' AND lower(trim(up.email)) = lower(trim(tu.email)))
  );

-- Backfill 2f: Seed last_login_at from auth.users where available
UPDATE public.tenant_users tu
SET last_login_at = au.last_sign_in_at
FROM auth.users au
WHERE tu.last_login_at IS NULL
  AND au.last_sign_in_at IS NOT NULL
  AND COALESCE(trim(tu.email), '') <> ''
  AND lower(trim(COALESCE(au.email, ''))) = lower(trim(COALESCE(tu.email, '')));

-- Upgrade voucher_user_has_tenant_access so google_email & is_active are respected across RLS policies
CREATE OR REPLACE FUNCTION public.voucher_user_has_tenant_access(p_tenant_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
  v_uid uuid;
  v_email text;
BEGIN
  IF p_tenant_id IS NULL THEN
    RETURN false;
  END IF;

  IF auth.role() = 'service_role' THEN
    RETURN true;
  END IF;

  IF COALESCE(auth.role(), '') = '' AND session_user IN ('postgres', 'supabase_admin') THEN
    RETURN true;
  END IF;

  IF auth.role() <> 'authenticated' THEN
    RETURN false;
  END IF;

  v_uid := auth.uid();
  v_email := lower(trim(COALESCE(auth.email(), '')));

  IF v_email IN ('ronaldo.xpointsolucoes@gmail.com', 'xpointsolucoes@gmail.com') THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.companies c
    WHERE c.id = p_tenant_id
      AND (
        c.id = v_uid
        OR (v_email <> '' AND lower(trim(COALESCE(c.email, ''))) = v_email)
        OR (v_email <> '' AND lower(trim(COALESCE(c.settings->>'google_email', ''))) = v_email)
        OR (
          v_email <> ''
          AND c.settings IS NOT NULL
          AND jsonb_typeof(c.settings->'allowed_google_emails') = 'array'
          AND EXISTS (
            SELECT 1
            FROM jsonb_array_elements_text(c.settings->'allowed_google_emails') AS em(val)
            WHERE lower(trim(em.val)) = v_email
          )
        )
      )
  ) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.companies c_target
    JOIN public.companies c_own ON c_own.economic_group_id = c_target.economic_group_id
    WHERE c_target.id = p_tenant_id
      AND c_target.economic_group_id IS NOT NULL
      AND (
        c_own.id = v_uid
        OR (v_email <> '' AND lower(trim(COALESCE(c_own.email, ''))) = v_email)
      )
  ) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.tenant_users tu
    WHERE COALESCE(tu.is_active, true) = true
      AND (
        tu.user_id = v_uid
        OR (v_email <> '' AND lower(trim(COALESCE(tu.email, ''))) = v_email)
        OR (v_email <> '' AND lower(trim(COALESCE(tu.google_email, ''))) = v_email)
      )
      AND (
        tu.tenant_id = p_tenant_id
        OR (
          tu.allowed_companies IS NOT NULL
          AND jsonb_typeof(tu.allowed_companies) = 'array'
          AND (
            tu.allowed_companies @> to_jsonb(p_tenant_id::text)
            OR tu.allowed_companies @> to_jsonb(p_tenant_id)
          )
        )
      )
  ) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$function$;

-- Enable & configure RLS on public.rbac_profiles
ALTER TABLE public.rbac_profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rbac_profiles_select_policy ON public.rbac_profiles;
CREATE POLICY rbac_profiles_select_policy
  ON public.rbac_profiles
  FOR SELECT
  USING (
    is_system = true
    OR auth.role() = 'service_role'
    OR public.voucher_user_has_tenant_access(tenant_id)
  );

DROP POLICY IF EXISTS rbac_profiles_write_tenant_policy ON public.rbac_profiles;
CREATE POLICY rbac_profiles_write_tenant_policy
  ON public.rbac_profiles
  FOR ALL
  TO authenticated, service_role
  USING (
    is_system = false
    AND tenant_id IS NOT NULL
    AND (auth.role() = 'service_role' OR public.voucher_user_has_tenant_access(tenant_id))
  )
  WITH CHECK (
    is_system = false
    AND tenant_id IS NOT NULL
    AND (auth.role() = 'service_role' OR public.voucher_user_has_tenant_access(tenant_id))
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.rbac_profiles TO authenticated, service_role;
GRANT SELECT ON TABLE public.rbac_profiles TO anon;

-- Harden public.tenant_users RLS against anon cross-tenant dumps
ALTER TABLE public.tenant_users ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow all on tenant_users" ON public.tenant_users;
DROP POLICY IF EXISTS tenant_users_authenticated_access ON public.tenant_users;

REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLE public.tenant_users FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tenant_users TO authenticated, service_role;

CREATE POLICY tenant_users_authenticated_access
  ON public.tenant_users
  FOR ALL
  TO authenticated, service_role
  USING (
    auth.role() = 'service_role'
    OR public.voucher_user_has_tenant_access(tenant_id)
    OR (
      COALESCE(trim(auth.email()), '') <> ''
      AND (
        lower(trim(COALESCE(email, ''))) = lower(trim(COALESCE(auth.email(), '')))
        OR lower(trim(COALESCE(google_email, ''))) = lower(trim(COALESCE(auth.email(), '')))
      )
    )
  )
  WITH CHECK (
    auth.role() = 'service_role'
    OR public.voucher_user_has_tenant_access(tenant_id)
    OR (
      COALESCE(trim(auth.email()), '') <> ''
      AND (
        lower(trim(COALESCE(email, ''))) = lower(trim(COALESCE(auth.email(), '')))
        OR lower(trim(COALESCE(google_email, ''))) = lower(trim(COALESCE(auth.email(), '')))
      )
    )
  );

-- Additive RLS policy on companies so active Google-linked or email-matched tenant_users (even with drifted user_id) can read authorized companies
DROP POLICY IF EXISTS companies_active_tenant_user_email_access ON public.companies;
CREATE POLICY companies_active_tenant_user_email_access
  ON public.companies
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.tenant_users tu
      WHERE COALESCE(tu.is_active, true) = true
        AND (
          tu.user_id = auth.uid()
          OR (
            COALESCE(trim(auth.email()), '') <> ''
            AND (
              lower(trim(COALESCE(tu.email, ''))) = lower(trim(COALESCE(auth.email(), '')))
              OR lower(trim(COALESCE(tu.google_email, ''))) = lower(trim(COALESCE(auth.email(), '')))
            )
          )
        )
        AND (
          tu.tenant_id = companies.id
          OR (
            tu.allowed_companies IS NOT NULL
            AND jsonb_typeof(tu.allowed_companies) = 'array'
            AND tu.allowed_companies @> to_jsonb(companies.id::text)
          )
        )
    )
  );

-- ----------------------------------------------------------------------------
-- 3. Table: public.tenant_security_audit_logs (Immutable Per-Tenant Traceability)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tenant_security_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  event_category TEXT NOT NULL
    CHECK (event_category IN (
      'auth', 'session', 'user_lifecycle', 'rbac_profile',
      'permission_change', 'workspace_switch', 'sensitive_access', 'operation_undo'
    )),
  event_action TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'info'
    CHECK (severity IN ('info', 'warning', 'critical')),
  actor_tenant_user_id UUID,
  actor_auth_user_id UUID,
  actor_name TEXT NOT NULL DEFAULT 'Sistema',
  actor_email TEXT,
  actor_role TEXT,
  actor_profile_name TEXT,
  target_entity_type TEXT NOT NULL DEFAULT 'tenant_user',
  target_entity_id TEXT,
  target_label TEXT,
  summary_pt_br TEXT NOT NULL,
  changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  before_snapshot JSONB,
  after_snapshot JSONB,
  auth_method TEXT,
  route_path TEXT,
  ip_address TEXT,
  user_agent TEXT,
  operation_log_id UUID,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tenant_sec_audit_tenant_created
  ON public.tenant_security_audit_logs (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tenant_sec_audit_tenant_category
  ON public.tenant_security_audit_logs (tenant_id, event_category, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tenant_sec_audit_target
  ON public.tenant_security_audit_logs (tenant_id, target_entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tenant_sec_audit_actor_email
  ON public.tenant_security_audit_logs (tenant_id, lower(actor_email), created_at DESC);

CREATE OR REPLACE FUNCTION public.trg_fn_guard_tenant_security_audit_logs()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    RAISE EXCEPTION 'Logs de auditoria de segurança são imutáveis e não podem ser alterados ou removidos.';
  END IF;
  NEW.before_snapshot := public.redact_security_snapshot(NEW.before_snapshot);
  NEW.after_snapshot  := public.redact_security_snapshot(NEW.after_snapshot);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_tenant_security_audit_logs ON public.tenant_security_audit_logs;
CREATE TRIGGER trg_guard_tenant_security_audit_logs
  BEFORE INSERT OR UPDATE OR DELETE ON public.tenant_security_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_guard_tenant_security_audit_logs();

ALTER TABLE public.tenant_security_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_sec_audit_select_policy ON public.tenant_security_audit_logs;
CREATE POLICY tenant_sec_audit_select_policy
  ON public.tenant_security_audit_logs
  FOR SELECT
  TO authenticated, service_role
  USING (
    auth.role() = 'service_role'
    OR public.voucher_user_has_tenant_access(tenant_id)
  );

DROP POLICY IF EXISTS tenant_sec_audit_insert_policy ON public.tenant_security_audit_logs;
CREATE POLICY tenant_sec_audit_insert_policy
  ON public.tenant_security_audit_logs
  FOR INSERT
  TO authenticated, service_role
  WITH CHECK (
    auth.role() = 'service_role'
    OR public.voucher_user_has_tenant_access(tenant_id)
  );

REVOKE ALL ON TABLE public.tenant_security_audit_logs FROM anon;
GRANT SELECT, INSERT ON TABLE public.tenant_security_audit_logs TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.log_tenant_security_event(
  p_tenant_id uuid,
  p_event_category text,
  p_event_action text,
  p_summary_pt_br text,
  p_severity text DEFAULT 'info',
  p_actor_tenant_user_id uuid DEFAULT NULL,
  p_actor_name text DEFAULT NULL,
  p_actor_email text DEFAULT NULL,
  p_actor_role text DEFAULT NULL,
  p_actor_profile_name text DEFAULT NULL,
  p_target_entity_type text DEFAULT 'tenant_user',
  p_target_entity_id text DEFAULT NULL,
  p_target_label text DEFAULT NULL,
  p_changed_fields jsonb DEFAULT '[]'::jsonb,
  p_before_snapshot jsonb DEFAULT NULL,
  p_after_snapshot jsonb DEFAULT NULL,
  p_auth_method text DEFAULT NULL,
  p_route_path text DEFAULT NULL,
  p_user_agent text DEFAULT NULL,
  p_metadata jsonb DEFAULT '{}'::jsonb,
  p_mirror_to_operation_logs boolean DEFAULT false,
  p_operation_action text DEFAULT 'UPDATE',
  p_operation_table text DEFAULT 'tenant_users'
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $$
DECLARE
  v_op_log_id uuid := NULL;
  v_audit_id uuid;
  v_clean_before jsonb := public.redact_security_snapshot(p_before_snapshot);
  v_clean_after  jsonb := public.redact_security_snapshot(p_after_snapshot);
BEGIN
  IF p_tenant_id IS NULL THEN
    RETURN NULL;
  END IF;

  IF p_mirror_to_operation_logs THEN
    INSERT INTO public.operation_logs (
      tenant_id, user_name, action, table_name, record_id, before_state, after_state
    ) VALUES (
      p_tenant_id::text,
      COALESCE(NULLIF(trim(p_actor_email), ''), NULLIF(trim(p_actor_name), ''), 'Sistema'),
      COALESCE(p_operation_action, 'UPDATE'),
      COALESCE(p_operation_table, 'tenant_users'),
      COALESCE(p_target_entity_id, p_tenant_id::text),
      v_clean_before,
      COALESCE(v_clean_after, jsonb_build_object('_audit_summary', p_summary_pt_br))
    )
    RETURNING id INTO v_op_log_id;
  END IF;

  INSERT INTO public.tenant_security_audit_logs (
    tenant_id, event_category, event_action, severity,
    actor_tenant_user_id, actor_auth_user_id, actor_name, actor_email, actor_role, actor_profile_name,
    target_entity_type, target_entity_id, target_label, summary_pt_br,
    changed_fields, before_snapshot, after_snapshot,
    auth_method, route_path, user_agent, operation_log_id, metadata
  ) VALUES (
    p_tenant_id, p_event_category, p_event_action, COALESCE(p_severity, 'info'),
    p_actor_tenant_user_id, auth.uid(), COALESCE(NULLIF(trim(p_actor_name), ''), 'Sistema'),
    NULLIF(lower(trim(COALESCE(p_actor_email, ''))), ''), p_actor_role, p_actor_profile_name,
    COALESCE(p_target_entity_type, 'tenant_user'), p_target_entity_id, p_target_label, p_summary_pt_br,
    COALESCE(p_changed_fields, '[]'::jsonb), v_clean_before, v_clean_after,
    p_auth_method, p_route_path, p_user_agent, v_op_log_id, COALESCE(p_metadata, '{}'::jsonb)
  )
  RETURNING id INTO v_audit_id;

  RETURN v_audit_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Safe Backward-Compatible Upgrade to public.check_login
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.check_login(p_email text, p_password text)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $function$
DECLARE
  v_email text := lower(trim(COALESCE(p_email, '')));
  company_record record;
  agent_record record;
  parent_company record;
  v_profile record;
  auth_user_id uuid;
  v_agent_json jsonb;
BEGIN
  IF v_email = '' OR COALESCE(p_password, '') = '' THEN
    RETURN NULL;
  END IF;

  -- Block immediately if an explicit tenant_users record for this email is deactivated and no active record exists
  SELECT tu.*
  INTO agent_record
  FROM public.tenant_users tu
  WHERE lower(trim(COALESCE(tu.email, ''))) = v_email
    AND COALESCE(tu.is_active, true) = false
  LIMIT 1;

  IF FOUND AND NOT EXISTS (
    SELECT 1 FROM public.tenant_users tu2
    WHERE lower(trim(COALESCE(tu2.email, ''))) = v_email
      AND COALESCE(tu2.is_active, true) = true
  ) THEN
    PERFORM public.log_tenant_security_event(
      agent_record.tenant_id, 'auth', 'login_blocked_inactive',
      format('Tentativa de login por senha bloqueada: usuário "%s" está desativado.', COALESCE(agent_record.full_name, v_email)),
      'warning', agent_record.id, COALESCE(agent_record.full_name, v_email), v_email, agent_record.role, NULL,
      'session', agent_record.id::text, agent_record.full_name, '[]'::jsonb, NULL, NULL, 'password'
    );
    RAISE EXCEPTION 'Seu acesso corporativo está desativado. Contate o administrador da empresa.'
      USING ERRCODE = 'P0001';
  END IF;

  -- 1. Check in companies (admins / company owners), preferring instances with active WhatsApp link
  SELECT id, name, status, plan_id, evolution_api_instance, evolution_api_key, trial_ends_at, current_period_end,
         created_at, email, password, global_api_key, ignore_groups, global_ai_enabled, settings,
         economic_group_id, document_number, trade_name
  INTO company_record
  FROM public.companies
  WHERE lower(trim(COALESCE(email, ''))) = v_email
    AND password = p_password
  ORDER BY (evolution_api_instance IS NOT NULL) DESC, created_at ASC
  LIMIT 1;

  IF FOUND THEN
    SELECT id INTO auth_user_id FROM auth.users WHERE lower(trim(COALESCE(email, ''))) = v_email LIMIT 1;
    IF FOUND THEN
      UPDATE auth.users
      SET encrypted_password = crypt(p_password, gen_salt('bf')), updated_at = NOW()
      WHERE id = auth_user_id;
    END IF;

    SELECT tu.* INTO agent_record
    FROM public.tenant_users tu
    WHERE lower(trim(COALESCE(tu.email, ''))) = v_email
      AND COALESCE(tu.is_active, true) = true
    ORDER BY (tu.tenant_id = company_record.id) DESC, tu.created_at ASC
    LIMIT 1;

    IF agent_record.id IS NOT NULL THEN
      UPDATE public.tenant_users
      SET last_login_at = now(),
          last_login_method = 'password',
          last_active_at = now(),
          login_count = COALESCE(login_count, 0) + 1,
          updated_at = now()
      WHERE id = agent_record.id
      RETURNING * INTO agent_record;

      SELECT * INTO v_profile FROM public.rbac_profiles WHERE id = agent_record.rbac_profile_id;
    ELSE
      SELECT * INTO v_profile FROM public.rbac_profiles WHERE id = '00000000-0000-4000-a000-000000000001'::uuid;
    END IF;

    PERFORM public.log_tenant_security_event(
      company_record.id, 'auth', 'login_password',
      format('Login realizado via e-mail e senha por "%s".', COALESCE(agent_record.full_name, company_record.name)),
      'info', agent_record.id, COALESCE(agent_record.full_name, company_record.name), v_email, 'admin', v_profile.name,
      'session', COALESCE(agent_record.id::text, company_record.id::text), COALESCE(agent_record.full_name, company_record.name),
      '[]'::jsonb, NULL, NULL, 'password'
    );

    RETURN json_build_object(
      'type', 'admin',
      'user', row_to_json(company_record),
      'tenant_user', CASE WHEN agent_record.id IS NOT NULL THEN public.redact_security_snapshot(to_jsonb(agent_record)) ELSE NULL END,
      'rbac_profile', CASE WHEN v_profile.id IS NOT NULL THEN to_jsonb(v_profile) ELSE NULL END,
      'is_master_admin', (v_email = 'ronaldo.xpointsolucoes@gmail.com')
    );
  END IF;

  -- 2. Check in tenant_users (agents / managers / custom profiles)
  SELECT tu.*
  INTO agent_record
  FROM public.tenant_users tu
  WHERE lower(trim(COALESCE(tu.email, ''))) = v_email
    AND tu.password = p_password
    AND COALESCE(tu.is_active, true) = true
  ORDER BY tu.created_at ASC
  LIMIT 1;

  IF FOUND THEN
    SELECT id, name, status, plan_id, evolution_api_instance, evolution_api_key, trial_ends_at, current_period_end,
           created_at, email, password, global_api_key, ignore_groups, global_ai_enabled, settings,
           economic_group_id, document_number, trade_name
    INTO parent_company
    FROM public.companies
    WHERE id = agent_record.tenant_id;

    SELECT id INTO auth_user_id FROM auth.users WHERE lower(trim(COALESCE(email, ''))) = v_email LIMIT 1;
    IF FOUND THEN
      UPDATE auth.users
      SET encrypted_password = crypt(p_password, gen_salt('bf')), updated_at = NOW()
      WHERE id = auth_user_id;
    END IF;

    UPDATE public.tenant_users
    SET last_login_at = now(),
        last_login_method = 'password',
        last_active_at = now(),
        login_count = COALESCE(login_count, 0) + 1,
        allowed_companies = CASE
          WHEN allowed_companies IS NULL OR jsonb_typeof(allowed_companies) <> 'array' OR jsonb_array_length(allowed_companies) = 0
            THEN jsonb_build_array(tenant_id::text)
          ELSE allowed_companies
        END,
        updated_at = now()
    WHERE id = agent_record.id
    RETURNING * INTO agent_record;

    SELECT * INTO v_profile
    FROM public.rbac_profiles
    WHERE id = COALESCE(
      agent_record.rbac_profile_id,
      CASE WHEN lower(COALESCE(agent_record.role, 'agent')) IN ('admin', 'company_admin')
           THEN '00000000-0000-4000-a000-000000000001'::uuid
           ELSE '00000000-0000-4000-a000-000000000004'::uuid
      END
    );

    PERFORM public.log_tenant_security_event(
      agent_record.tenant_id, 'auth', 'login_password',
      format('Login realizado via e-mail e senha por "%s" (%s).', COALESCE(agent_record.full_name, v_email), COALESCE(v_profile.name, agent_record.role)),
      'info', agent_record.id, COALESCE(agent_record.full_name, v_email), v_email, agent_record.role, v_profile.name,
      'session', agent_record.id::text, agent_record.full_name,
      '[]'::jsonb, NULL, NULL, 'password'
    );

    v_agent_json := public.redact_security_snapshot(to_jsonb(agent_record));

    RETURN json_build_object(
      'type', 'agent',
      'user', v_agent_json,
      'parent', row_to_json(parent_company),
      'tenant_user', v_agent_json,
      'rbac_profile', CASE WHEN v_profile.id IS NOT NULL THEN to_jsonb(v_profile) ELSE NULL END,
      'is_master_admin', (v_email = 'ronaldo.xpointsolucoes@gmail.com')
    );
  END IF;

  RETURN NULL;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 5. Companion RPC: public.resolve_google_or_user_session
--    - Supports verified service_role calls (p_verified_email/sub/name/avatar after isolated Google JWT verify)
--      while strictly requiring auth.uid()/auth.email() when called by authenticated!
--    - Never falls back to allComps[0]; enforces is_active = true & logs blocked attempts.
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.resolve_google_or_user_session(uuid, text, text, text);

CREATE OR REPLACE FUNCTION public.resolve_google_or_user_session(
  p_target_tenant_id uuid DEFAULT NULL,
  p_login_method text DEFAULT 'session_resume',
  p_user_agent text DEFAULT NULL,
  p_route text DEFAULT NULL,
  p_verified_email text DEFAULT NULL,
  p_verified_google_sub text DEFAULT NULL,
  p_verified_google_name text DEFAULT NULL,
  p_verified_google_avatar text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'extensions'
AS $$
DECLARE
  v_caller_role text := COALESCE(auth.role(), '');
  v_is_trusted_service boolean := (
    v_caller_role = 'service_role'
    OR (v_caller_role = '' AND session_user IN ('postgres', 'supabase_admin'))
  );
  v_uid uuid := NULL;
  v_email text := '';
  v_google_sub text := NULL;
  v_google_avatar text := NULL;
  v_google_name text := NULL;
  v_inactive_tu record;
  v_has_inactive_match boolean := false;
  v_authorized_ids uuid[] := ARRAY[]::uuid[];
  v_authorized_companies jsonb := '[]'::jsonb;
  v_selected_tenant_id uuid := NULL;
  v_audit_tenant_id uuid := NULL;
  v_company record;
  v_tu record;
  v_profile record;
  v_is_owner boolean := false;
  v_methods text[];
BEGIN
  IF v_is_trusted_service AND COALESCE(trim(p_verified_email), '') <> '' THEN
    v_email := lower(trim(p_verified_email));
    v_google_sub := NULLIF(trim(COALESCE(p_verified_google_sub, '')), '');
    v_google_name := NULLIF(trim(COALESCE(p_verified_google_name, '')), '');
    v_google_avatar := NULLIF(trim(COALESCE(p_verified_google_avatar, '')), '');

    SELECT au.id INTO v_uid
    FROM auth.users au
    WHERE lower(trim(COALESCE(au.email, ''))) = v_email
    LIMIT 1;
  ELSE
    v_uid := auth.uid();
    v_email := lower(trim(COALESCE(auth.email(), '')));
    IF v_uid IS NULL OR v_email = '' THEN
      RETURN jsonb_build_object(
        'authorized', false,
        'code', 'UNAUTHENTICATED',
        'error', 'Sessão não autenticada.'
      );
    END IF;
  END IF;

  -- Supplement Google identity metadata from auth.identities if v_uid is present
  IF v_uid IS NOT NULL AND (v_google_sub IS NULL OR v_google_avatar IS NULL OR v_google_name IS NULL) THEN
    SELECT
      COALESCE(v_google_sub, NULLIF(trim(i.provider_id), ''), i.id::text),
      COALESCE(v_google_avatar, NULLIF(trim(i.identity_data->>'avatar_url'), ''), NULLIF(trim(i.identity_data->>'picture'), '')),
      COALESCE(v_google_name, NULLIF(trim(i.identity_data->>'full_name'), ''), NULLIF(trim(i.identity_data->>'name'), ''))
    INTO v_google_sub, v_google_avatar, v_google_name
    FROM auth.identities i
    WHERE i.user_id = v_uid AND lower(i.provider) = 'google'
    LIMIT 1;
  END IF;

  -- Check if user exists in tenant_users as inactive
  SELECT tu.*
  INTO v_inactive_tu
  FROM public.tenant_users tu
  WHERE COALESCE(tu.is_active, true) = false
    AND (
      (v_uid IS NOT NULL AND tu.user_id = v_uid)
      OR lower(trim(COALESCE(tu.email, ''))) = v_email
      OR lower(trim(COALESCE(tu.google_email, ''))) = v_email
      OR (v_google_sub IS NOT NULL AND NULLIF(trim(COALESCE(tu.google_sub, '')), '') = v_google_sub)
    )
  ORDER BY (p_target_tenant_id IS NOT NULL AND tu.tenant_id = p_target_tenant_id) DESC, tu.created_at DESC
  LIMIT 1;

  v_has_inactive_match := FOUND;

  -- Collect strictly authorized company IDs (excluding any tenant where this user is explicitly deactivated)
  SELECT COALESCE(array_agg(DISTINCT cid), ARRAY[]::uuid[])
  INTO v_authorized_ids
  FROM (
    SELECT tu.tenant_id AS cid
    FROM public.tenant_users tu
    WHERE COALESCE(tu.is_active, true) = true
      AND tu.tenant_id <> '00000000-0000-0000-0000-000000000000'::uuid
      AND (
        (v_uid IS NOT NULL AND tu.user_id = v_uid)
        OR lower(trim(COALESCE(tu.email, ''))) = v_email
        OR lower(trim(COALESCE(tu.google_email, ''))) = v_email
        OR (v_google_sub IS NOT NULL AND NULLIF(trim(COALESCE(tu.google_sub, '')), '') = v_google_sub)
      )
    UNION
    SELECT (elem)::uuid AS cid
    FROM public.tenant_users tu,
         LATERAL jsonb_array_elements_text(
           CASE WHEN jsonb_typeof(tu.allowed_companies) = 'array' THEN tu.allowed_companies ELSE '[]'::jsonb END
         ) AS elem
    WHERE COALESCE(tu.is_active, true) = true
      AND elem ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      AND (elem)::uuid <> '00000000-0000-0000-0000-000000000000'::uuid
      AND (
        (v_uid IS NOT NULL AND tu.user_id = v_uid)
        OR lower(trim(COALESCE(tu.email, ''))) = v_email
        OR lower(trim(COALESCE(tu.google_email, ''))) = v_email
        OR (v_google_sub IS NOT NULL AND NULLIF(trim(COALESCE(tu.google_sub, '')), '') = v_google_sub)
      )
    UNION
    SELECT c.id AS cid
    FROM public.companies c
    WHERE c.id <> '00000000-0000-0000-0000-000000000000'::uuid
      AND (
        lower(trim(COALESCE(c.email, ''))) = v_email
        OR lower(trim(COALESCE(c.settings->>'google_email', ''))) = v_email
        OR (
          c.settings IS NOT NULL
          AND jsonb_typeof(c.settings->'allowed_google_emails') = 'array'
          AND EXISTS (
            SELECT 1
            FROM jsonb_array_elements_text(c.settings->'allowed_google_emails') AS em(val)
            WHERE lower(trim(em.val)) = v_email
          )
        )
      )
  ) sub
  WHERE EXISTS (SELECT 1 FROM public.companies c_exist WHERE c_exist.id = sub.cid)
    AND NOT EXISTS (
      SELECT 1
      FROM public.tenant_users tu_block
      WHERE tu_block.tenant_id = sub.cid
        AND COALESCE(tu_block.is_active, true) = false
        AND (
          (v_uid IS NOT NULL AND tu_block.user_id = v_uid)
          OR lower(trim(COALESCE(tu_block.email, ''))) = v_email
          OR lower(trim(COALESCE(tu_block.google_email, ''))) = v_email
          OR (v_google_sub IS NOT NULL AND NULLIF(trim(COALESCE(tu_block.google_sub, '')), '') = v_google_sub)
        )
    );

  IF COALESCE(array_length(v_authorized_ids, 1), 0) = 0 THEN
    -- Determine valid tenant_id for audit logging if known
    IF v_has_inactive_match AND v_inactive_tu.tenant_id IS NOT NULL THEN
      v_audit_tenant_id := v_inactive_tu.tenant_id;
    ELSIF p_target_tenant_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = p_target_tenant_id) THEN
      v_audit_tenant_id := p_target_tenant_id;
    END IF;

    IF v_has_inactive_match THEN
      IF v_audit_tenant_id IS NOT NULL AND p_login_method = 'google' THEN
        PERFORM public.log_tenant_security_event(
          v_audit_tenant_id, 'auth', 'login_google_blocked',
          format('Tentativa de login Google bloqueada: usuário "%s" (%s) está desativado.', COALESCE(v_inactive_tu.full_name, v_google_name, v_email), v_email),
          'warning', v_inactive_tu.id, COALESCE(v_inactive_tu.full_name, v_google_name, v_email), v_email,
          v_inactive_tu.role, NULL, 'session', COALESCE(v_inactive_tu.id::text, v_email),
          COALESCE(v_inactive_tu.full_name, v_email), '[]'::jsonb, NULL, NULL, 'google', p_route, p_user_agent
        );
      END IF;

      RETURN jsonb_build_object(
        'authorized', false,
        'code', 'USER_INACTIVE',
        'error', 'Seu acesso corporativo foi desativado pelo administrador da empresa.'
      );
    END IF;

    IF v_audit_tenant_id IS NOT NULL AND p_login_method = 'google' THEN
      PERFORM public.log_tenant_security_event(
        v_audit_tenant_id, 'auth', 'login_google_blocked',
        format('Tentativa de login Google bloqueada: conta "%s" não está vinculada a nenhum usuário ativo.', v_email),
        'warning', NULL, COALESCE(v_google_name, v_email), v_email,
        NULL, NULL, 'session', v_email, v_email, '[]'::jsonb, NULL, NULL, 'google', p_route, p_user_agent
      );
    END IF;

    RETURN jsonb_build_object(
      'authorized', false,
      'code', 'EMAIL_NOT_AUTHORIZED',
      'error', format('Acesso Restrito: A conta "%s" não está vinculada a nenhum usuário ativo.', v_email)
    );
  END IF;

  -- Choose active tenant (respect p_target_tenant_id ONLY if strictly in v_authorized_ids and not suspended)
  IF p_target_tenant_id IS NOT NULL AND p_target_tenant_id = ANY(v_authorized_ids) THEN
    SELECT c.id INTO v_selected_tenant_id
    FROM public.companies c
    WHERE c.id = p_target_tenant_id
      AND COALESCE(c.status, 'active') <> 'suspended';
  END IF;

  IF v_selected_tenant_id IS NULL THEN
    SELECT c.id INTO v_selected_tenant_id
    FROM public.companies c
    LEFT JOIN public.tenant_users tu
      ON tu.tenant_id = c.id
     AND COALESCE(tu.is_active, true) = true
     AND (
       (v_uid IS NOT NULL AND tu.user_id = v_uid)
       OR lower(trim(COALESCE(tu.email, ''))) = v_email
       OR lower(trim(COALESCE(tu.google_email, ''))) = v_email
       OR (v_google_sub IS NOT NULL AND NULLIF(trim(COALESCE(tu.google_sub, '')), '') = v_google_sub)
     )
    WHERE c.id = ANY(v_authorized_ids)
      AND COALESCE(c.status, 'active') <> 'suspended'
    ORDER BY (tu.id IS NOT NULL) DESC, (c.evolution_api_instance IS NOT NULL) DESC, c.created_at ASC
    LIMIT 1;
  END IF;

  IF v_selected_tenant_id IS NULL THEN
    IF p_login_method = 'google' AND v_authorized_ids[1] IS NOT NULL THEN
      PERFORM public.log_tenant_security_event(
        v_authorized_ids[1], 'auth', 'login_google_blocked',
        format('Tentativa de login Google bloqueada: empresa suspensa para "%s".', v_email),
        'warning', NULL, COALESCE(v_google_name, v_email), v_email,
        NULL, NULL, 'session', v_email, v_email, '[]'::jsonb, NULL, NULL, 'google', p_route, p_user_agent
      );
    END IF;
    RETURN jsonb_build_object(
      'authorized', false,
      'code', 'COMPANY_SUSPENDED',
      'error', 'Acesso bloqueado: empresa suspensa ou indisponível.'
    );
  END IF;

  SELECT id, name, status, plan_id, evolution_api_instance, email, global_ai_enabled, settings, economic_group_id, trade_name
  INTO v_company
  FROM public.companies
  WHERE id = v_selected_tenant_id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', c.id,
        'name', c.name,
        'trade_name', c.trade_name,
        'status', COALESCE(c.status, 'active'),
        'evolution_api_instance', c.evolution_api_instance,
        'economic_group_id', c.economic_group_id
      )
      ORDER BY (c.id = v_selected_tenant_id) DESC, c.name ASC
    ),
    '[]'::jsonb
  )
  INTO v_authorized_companies
  FROM public.companies c
  WHERE c.id = ANY(v_authorized_ids)
    AND COALESCE(c.status, 'active') <> 'suspended';

  v_is_owner := (
    lower(trim(COALESCE(v_company.email, ''))) = v_email
    OR lower(trim(COALESCE(v_company.settings->>'google_email', ''))) = v_email
    OR v_email = 'ronaldo.xpointsolucoes@gmail.com'
  );

  -- Find active tenant_users row scoped to v_selected_tenant_id (or multi-company membership explicitly covering it)
  SELECT tu.* INTO v_tu
  FROM public.tenant_users tu
  WHERE COALESCE(tu.is_active, true) = true
    AND (
      (v_uid IS NOT NULL AND tu.user_id = v_uid)
      OR lower(trim(COALESCE(tu.email, ''))) = v_email
      OR lower(trim(COALESCE(tu.google_email, ''))) = v_email
      OR (v_google_sub IS NOT NULL AND NULLIF(trim(COALESCE(tu.google_sub, '')), '') = v_google_sub)
    )
    AND (
      tu.tenant_id = v_selected_tenant_id
      OR (
        jsonb_typeof(tu.allowed_companies) = 'array'
        AND tu.allowed_companies @> to_jsonb(v_selected_tenant_id::text)
      )
    )
  ORDER BY (tu.tenant_id = v_selected_tenant_id) DESC, tu.created_at ASC
  LIMIT 1;

  -- Update Google link & session telemetry on tenant_users if present
  IF v_tu.id IS NOT NULL THEN
    v_methods := COALESCE(v_tu.auth_methods, ARRAY[]::text[]);
    IF (v_google_sub IS NOT NULL OR p_login_method = 'google') AND NOT ('google' = ANY(v_methods)) THEN
      v_methods := array_append(v_methods, 'google');
    END IF;

    UPDATE public.tenant_users
    SET google_email = CASE
          WHEN v_google_sub IS NOT NULL OR p_login_method = 'google'
            THEN COALESCE(NULLIF(trim(google_email), ''), v_email)
          ELSE google_email
        END,
        google_sub = COALESCE(v_google_sub, google_sub),
        google_avatar_url = COALESCE(v_google_avatar, google_avatar_url),
        google_linked_at = CASE
          WHEN v_google_sub IS NOT NULL OR p_login_method = 'google'
            THEN COALESCE(google_linked_at, now())
          ELSE google_linked_at
        END,
        auth_methods = v_methods,
        last_login_at = CASE WHEN p_login_method IN ('google', 'password', 'face_id') THEN now() ELSE last_login_at END,
        last_login_method = CASE WHEN p_login_method IN ('google', 'password', 'face_id') THEN p_login_method ELSE last_login_method END,
        login_count = CASE WHEN p_login_method IN ('google', 'password', 'face_id') THEN COALESCE(login_count, 0) + 1 ELSE login_count END,
        last_active_at = now(),
        last_active_route = COALESCE(NULLIF(trim(p_route), ''), last_active_route),
        last_user_agent = COALESCE(NULLIF(trim(p_user_agent), ''), last_user_agent),
        updated_at = now()
    WHERE id = v_tu.id
    RETURNING * INTO v_tu;
  END IF;

  -- Resolve RBAC Profile
  SELECT * INTO v_profile
  FROM public.rbac_profiles
  WHERE id = COALESCE(
    v_tu.rbac_profile_id,
    CASE
      WHEN v_is_owner OR lower(COALESCE(v_tu.role, 'agent')) IN ('admin', 'company_admin')
        THEN '00000000-0000-4000-a000-000000000001'::uuid
      ELSE '00000000-0000-4000-a000-000000000004'::uuid
    END
  );

  IF p_login_method IN ('google', 'workspace_switch') THEN
    PERFORM public.log_tenant_security_event(
      v_selected_tenant_id,
      CASE WHEN p_login_method = 'workspace_switch' THEN 'workspace_switch' ELSE 'auth' END,
      CASE WHEN p_login_method = 'workspace_switch' THEN 'workspace_switched' ELSE 'login_google' END,
      CASE WHEN p_login_method = 'workspace_switch'
           THEN format('Usuário "%s" alternou para a empresa "%s".', COALESCE(v_tu.full_name, v_google_name, v_email), v_company.name)
           ELSE format('Login com Conta Google realizado por "%s" (%s).', COALESCE(v_tu.full_name, v_google_name, v_email), v_email)
      END,
      'info', v_tu.id, COALESCE(v_tu.full_name, v_google_name, v_email), v_email,
      COALESCE(v_tu.role, CASE WHEN v_is_owner THEN 'admin' ELSE 'agent' END),
      v_profile.name, 'session', COALESCE(v_tu.id::text, v_uid::text, v_email),
      COALESCE(v_tu.full_name, v_google_name, v_email),
      '[]'::jsonb, NULL, NULL, p_login_method, p_route, p_user_agent
    );
  END IF;

  RETURN jsonb_build_object(
    'authorized', true,
    'active_tenant_id', v_selected_tenant_id,
    'company', public.redact_security_snapshot(to_jsonb(v_company)),
    'authorized_companies', v_authorized_companies,
    'tenant_user', CASE WHEN v_tu.id IS NOT NULL THEN public.redact_security_snapshot(to_jsonb(v_tu)) ELSE NULL END,
    'rbac_profile', CASE WHEN v_profile.id IS NOT NULL THEN to_jsonb(v_profile) ELSE NULL END,
    'permissions', COALESCE(v_profile.permissions, '{}'::jsonb),
    'custom_permissions_override', COALESCE(v_tu.custom_permissions_override, '{}'::jsonb),
    'effective_role', COALESCE(v_tu.role, CASE WHEN v_is_owner THEN 'admin' ELSE 'agent' END),
    'user_name', COALESCE(NULLIF(trim(v_tu.full_name), ''), NULLIF(trim(v_google_name), ''), v_company.name),
    'user_email', v_email,
    'allowed_companies', to_jsonb(v_authorized_ids),
    'allowed_instances', CASE
      WHEN v_email = 'ronaldo.xpointsolucoes@gmail.com' THEN '[]'::jsonb
      WHEN v_tu.id IS NOT NULL THEN COALESCE(v_tu.allowed_instances, '[]'::jsonb)
      WHEN v_company.evolution_api_instance IS NOT NULL THEN jsonb_build_array(v_company.evolution_api_instance)
      ELSE '[]'::jsonb
    END,
    'is_company_owner', v_is_owner,
    'is_master_admin', (v_email = 'ronaldo.xpointsolucoes@gmail.com')
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Companion RPC: Throttled Live Presence & Route Heartbeat (30s debounce)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.record_tenant_user_heartbeat(uuid, text, text);

CREATE OR REPLACE FUNCTION public.record_tenant_user_heartbeat(
  p_tenant_id uuid,
  p_route text,
  p_user_agent text DEFAULT NULL,
  p_actor_tenant_user_id uuid DEFAULT NULL,
  p_actor_email text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $$
DECLARE
  v_caller_role text := COALESCE(auth.role(), '');
  v_is_trusted_service boolean := (
    v_caller_role = 'service_role'
    OR (v_caller_role = '' AND session_user IN ('postgres', 'supabase_admin'))
  );
  v_uid uuid := auth.uid();
  v_email text := lower(trim(COALESCE(auth.email(), '')));
  v_tu_id uuid := NULL;
BEGIN
  IF v_is_trusted_service THEN
    v_tu_id := p_actor_tenant_user_id;
    IF COALESCE(trim(p_actor_email), '') <> '' THEN
      v_email := lower(trim(p_actor_email));
    END IF;
  END IF;

  IF v_uid IS NULL AND v_email = '' AND v_tu_id IS NULL THEN
    RETURN;
  END IF;

  UPDATE public.tenant_users tu
  SET last_active_at = now(),
      last_active_route = COALESCE(NULLIF(trim(p_route), ''), tu.last_active_route),
      last_user_agent = COALESCE(NULLIF(trim(p_user_agent), ''), tu.last_user_agent)
  WHERE COALESCE(tu.is_active, true) = true
    AND (
      p_tenant_id IS NULL
      OR tu.tenant_id = p_tenant_id
      OR (jsonb_typeof(tu.allowed_companies) = 'array' AND tu.allowed_companies @> to_jsonb(p_tenant_id::text))
    )
    AND (
      (v_tu_id IS NOT NULL AND tu.id = v_tu_id)
      OR (v_uid IS NOT NULL AND tu.user_id = v_uid)
      OR (v_email <> '' AND lower(trim(COALESCE(tu.email, ''))) = v_email)
      OR (v_email <> '' AND lower(trim(COALESCE(tu.google_email, ''))) = v_email)
    )
    AND (
      tu.last_active_at IS NULL
      OR tu.last_active_at < now() - interval '30 seconds'
      OR COALESCE(tu.last_active_route, '') <> COALESCE(NULLIF(trim(p_route), ''), '')
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.resolve_google_or_user_session(uuid, text, text, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_google_or_user_session(uuid, text, text, text, text, text, text, text) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.record_tenant_user_heartbeat(uuid, text, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_tenant_user_heartbeat(uuid, text, text, uuid, text) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.log_tenant_security_event(
  uuid, text, text, text, text, uuid, text, text, text, text, text, text, text, jsonb, jsonb, jsonb, text, text, text, jsonb, boolean, text, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_tenant_security_event(
  uuid, text, text, text, text, uuid, text, text, text, text, text, text, text, jsonb, jsonb, jsonb, text, text, text, jsonb, boolean, text, text
) TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.check_login(text, text) TO anon, authenticated, service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
