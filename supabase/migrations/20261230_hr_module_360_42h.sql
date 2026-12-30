-- ============================================================================
-- Migration: 20261230_hr_module_360_42h.sql
-- Standalone RH & Gestão de Pessoas 360º + EC 141/2026 (Escala 5x2, 42h, div 210)
-- Strictly additive & non-breaking: preserves PINs, cargos, checklists,
-- tenant_users, and cashErpService tables (hr_employees / hr_accounting_documents).
-- ============================================================================

BEGIN;

-- 1. Single Collaborator Lifecycle Entity: extend public.users_profiles
ALTER TABLE public.users_profiles
  ALTER COLUMN id SET DEFAULT gen_random_uuid();

ALTER TABLE public.users_profiles
  ADD COLUMN IF NOT EXISTS cpf TEXT,
  ADD COLUMN IF NOT EXISTS pis_pasep TEXT,
  ADD COLUMN IF NOT EXISTS rg TEXT,
  ADD COLUMN IF NOT EXISTS birth_date DATE,
  ADD COLUMN IF NOT EXISTS hire_date DATE,
  ADD COLUMN IF NOT EXISTS termination_date DATE,
  ADD COLUMN IF NOT EXISTS termination_reason TEXT,
  ADD COLUMN IF NOT EXISTS probation_ends_at DATE,
  ADD COLUMN IF NOT EXISTS contract_type TEXT NOT NULL DEFAULT 'clt'
    CHECK (contract_type IN ('clt', 'experiencia', 'intermitente', 'pj', 'estagio', 'aprendiz', 'temporario')),
  ADD COLUMN IF NOT EXISTS lifecycle_status TEXT NOT NULL DEFAULT 'active'
    CHECK (lifecycle_status IN ('onboarding', 'experiencia', 'active', 'vacation', 'on_leave', 'notice_period', 'terminated')),
  ADD COLUMN IF NOT EXISTS cbo TEXT,
  ADD COLUMN IF NOT EXISTS base_salary NUMERIC(12,2),
  ADD COLUMN IF NOT EXISTS vt_daily NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS vt_opt_in BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS vr_daily NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS va_monthly NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS health_benefit_monthly NUMERIC(10,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN IF NOT EXISTS dependents_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pix_key TEXT,
  ADD COLUMN IF NOT EXISTS pix_key_type TEXT,
  ADD COLUMN IF NOT EXISTS bank_info JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS address_info JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS emergency_contact JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS accounting_code TEXT,
  ADD COLUMN IF NOT EXISTS esocial_matricula TEXT,
  ADD COLUMN IF NOT EXISTS timeclock_employee_id TEXT,
  ADD COLUMN IF NOT EXISTS avatar_url TEXT,
  ADD COLUMN IF NOT EXISTS hr_notes TEXT,
  ADD COLUMN IF NOT EXISTS hr_metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_users_profiles_tenant_lifecycle
  ON public.users_profiles (tenant_id, lifecycle_status);
CREATE INDEX IF NOT EXISTS idx_users_profiles_tenant_cpf
  ON public.users_profiles (tenant_id, cpf) WHERE cpf IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_profiles_tenant_accounting_code
  ON public.users_profiles (tenant_id, accounting_code) WHERE accounting_code IS NOT NULL;

-- 2. Upgrade HR Defaults to 2026 EC 141/2026 + Decreto 13.173/2026 (42h / 504m / div 210)
ALTER TABLE public.hr_tenant_settings
  ALTER COLUMN legal_weekly_hours SET DEFAULT 42.00,
  ALTER COLUMN legal_daily_minutes SET DEFAULT 504,
  ALTER COLUMN monthly_divisor SET DEFAULT 210.00;

ALTER TABLE public.hr_tenant_settings
  ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS legislation_regime TEXT NOT NULL DEFAULT 'ec141_2026_42h'
    CHECK (legislation_regime IN ('legacy_44h', 'ec141_2026_42h', 'ec141_2027_40h', 'cct_custom')),
  ADD COLUMN IF NOT EXISTS legislation_regime_year INTEGER NOT NULL DEFAULT 2026,
  ADD COLUMN IF NOT EXISTS closed_weekdays TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS fixed_dsr_weekday TEXT
    CHECK (fixed_dsr_weekday IS NULL OR fixed_dsr_weekday IN ('dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab')),
  ADD COLUMN IF NOT EXISTS night_shift_rate NUMERIC(5,4) NOT NULL DEFAULT 0.2000,
  ADD COLUMN IF NOT EXISTS night_shift_start TIME NOT NULL DEFAULT '22:00',
  ADD COLUMN IF NOT EXISTS night_shift_end TIME NOT NULL DEFAULT '05:00',
  ADD COLUMN IF NOT EXISTS apply_reduced_night_hour BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS allow_cct_30min_break BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS tax_regime TEXT NOT NULL DEFAULT 'simples_nacional'
    CHECK (tax_regime IN ('simples_nacional', 'lucro_presumido', 'lucro_real', 'mei')),
  ADD COLUMN IF NOT EXISTS fgts_rate NUMERIC(5,4) NOT NULL DEFAULT 0.0800,
  ADD COLUMN IF NOT EXISTS patronal_inss_rate NUMERIC(5,4) NOT NULL DEFAULT 0.0000,
  ADD COLUMN IF NOT EXISTS vt_max_discount_rate NUMERIC(5,4) NOT NULL DEFAULT 0.0600,
  ADD COLUMN IF NOT EXISTS cct_union_name TEXT,
  ADD COLUMN IF NOT EXISTS cct_base_month INTEGER,
  ADD COLUMN IF NOT EXISTS accounting_office_name TEXT,
  ADD COLUMN IF NOT EXISTS accounting_office_email TEXT,
  ADD COLUMN IF NOT EXISTS accounting_office_phone TEXT;

ALTER TABLE public.hr_workforce_slots
  ALTER COLUMN legal_weekly_hours SET DEFAULT 42.00,
  ALTER COLUMN legal_daily_minutes SET DEFAULT 504,
  ALTER COLUMN monthly_divisor SET DEFAULT 210.00;

ALTER TABLE public.cargos
  ALTER COLUMN legal_weekly_hours SET DEFAULT 42.00,
  ALTER COLUMN legal_daily_minutes SET DEFAULT 504,
  ALTER COLUMN monthly_divisor SET DEFAULT 210.00;

-- 3. Vacations & Vesting Periods (Férias CLT Arts. 129-145)
CREATE TABLE IF NOT EXISTS public.hr_vacations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id UUID REFERENCES public.units(id) ON DELETE SET NULL,
  profile_id UUID NOT NULL REFERENCES public.users_profiles(id) ON DELETE CASCADE,
  acquisitive_start DATE NOT NULL,
  acquisitive_end DATE NOT NULL,
  concessive_start DATE NOT NULL,
  concessive_end DATE NOT NULL,
  unjustified_absences INTEGER NOT NULL DEFAULT 0,
  entitled_days INTEGER NOT NULL DEFAULT 30,
  enjoyed_days INTEGER NOT NULL DEFAULT 20,
  sold_abono_days INTEGER NOT NULL DEFAULT 0,
  enjoyment_start DATE,
  enjoyment_end DATE,
  split_installment INTEGER NOT NULL DEFAULT 1 CHECK (split_installment IN (1, 2, 3)),
  status TEXT NOT NULL DEFAULT 'accruing'
    CHECK (status IN ('accruing', 'available', 'scheduled', 'enjoying', 'completed', 'expired_double', 'cancelled')),
  base_salary_snapshot NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  variable_average_snapshot NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  gross_vacation_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  constitutional_third_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  abono_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  abono_third_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  double_penalty_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  inss_discount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  irrf_discount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  net_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  fgts_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  payment_due_date DATE,
  paid_at TIMESTAMPTZ,
  notes TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hr_vacations_tenant_profile
  ON public.hr_vacations (tenant_id, profile_id, acquisitive_start DESC);
CREATE INDEX IF NOT EXISTS idx_hr_vacations_tenant_concessive
  ON public.hr_vacations (tenant_id, status, concessive_end);

-- 4. Payroll & Accounting Imports (/rh/folha — isolated from cashErpService)
CREATE TABLE IF NOT EXISTS public.hr_payroll_competencies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id UUID REFERENCES public.units(id) ON DELETE SET NULL,
  competence TEXT NOT NULL
    CHECK (competence ~ '^[0-9]{4}-(0[1-9]|1[0-3])$'),
  payroll_type TEXT NOT NULL DEFAULT 'mensal'
    CHECK (payroll_type IN ('mensal', 'adiantamento', '13_primeira', '13_segunda', 'rescisao', 'complementar')),
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'imported', 'reconciled', 'closed')),
  collaborators_count INTEGER NOT NULL DEFAULT 0,
  total_gross_cents BIGINT NOT NULL DEFAULT 0,
  total_overtime_cents BIGINT NOT NULL DEFAULT 0,
  total_night_shift_cents BIGINT NOT NULL DEFAULT 0,
  total_discounts_cents BIGINT NOT NULL DEFAULT 0,
  total_net_cents BIGINT NOT NULL DEFAULT 0,
  total_fgts_cents BIGINT NOT NULL DEFAULT 0,
  total_inss_employee_cents BIGINT NOT NULL DEFAULT 0,
  total_inss_patronal_cents BIGINT NOT NULL DEFAULT 0,
  total_irrf_cents BIGINT NOT NULL DEFAULT 0,
  gfd_fgts_cents BIGINT NOT NULL DEFAULT 0,
  gfd_due_date DATE,
  darf_total_cents BIGINT NOT NULL DEFAULT 0,
  darf_due_date DATE,
  source_files JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  notes TEXT,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT hr_payroll_competencies_unique_key UNIQUE NULLS NOT DISTINCT (tenant_id, unit_id, competence, payroll_type)
);

CREATE INDEX IF NOT EXISTS idx_hr_payroll_competencies_tenant
  ON public.hr_payroll_competencies (tenant_id, competence DESC);

CREATE TABLE IF NOT EXISTS public.hr_payroll_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  competency_id UUID NOT NULL REFERENCES public.hr_payroll_competencies(id) ON DELETE CASCADE,
  profile_id UUID REFERENCES public.users_profiles(id) ON DELETE SET NULL,
  competence TEXT NOT NULL,
  accounting_code TEXT,
  collaborator_name TEXT NOT NULL,
  collaborator_cpf TEXT,
  role_title TEXT,
  cbo TEXT,
  base_salary_cents BIGINT NOT NULL DEFAULT 0,
  worked_hours NUMERIC(7,2) NOT NULL DEFAULT 0,
  overtime_50_hours NUMERIC(7,2) NOT NULL DEFAULT 0,
  overtime_100_hours NUMERIC(7,2) NOT NULL DEFAULT 0,
  overtime_cents BIGINT NOT NULL DEFAULT 0,
  night_hours NUMERIC(7,2) NOT NULL DEFAULT 0,
  night_shift_cents BIGINT NOT NULL DEFAULT 0,
  dsr_cents BIGINT NOT NULL DEFAULT 0,
  commissions_cents BIGINT NOT NULL DEFAULT 0,
  benefits_earnings_cents BIGINT NOT NULL DEFAULT 0,
  gross_earnings_cents BIGINT NOT NULL DEFAULT 0,
  inss_discount_cents BIGINT NOT NULL DEFAULT 0,
  irrf_discount_cents BIGINT NOT NULL DEFAULT 0,
  vt_discount_cents BIGINT NOT NULL DEFAULT 0,
  advances_vales_discount_cents BIGINT NOT NULL DEFAULT 0,
  absences_discount_cents BIGINT NOT NULL DEFAULT 0,
  total_discounts_cents BIGINT NOT NULL DEFAULT 0,
  net_cents BIGINT NOT NULL DEFAULT 0,
  fgts_cents BIGINT NOT NULL DEFAULT 0,
  inss_base_cents BIGINT NOT NULL DEFAULT 0,
  irrf_base_cents BIGINT NOT NULL DEFAULT 0,
  fgts_base_cents BIGINT NOT NULL DEFAULT 0,
  payment_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (payment_status IN ('pending', 'scheduled', 'paid')),
  paid_at TIMESTAMPTZ,
  rubrics JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_file_name TEXT,
  match_confidence NUMERIC(5,2) NOT NULL DEFAULT 100.00,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hr_payroll_entries_competency
  ON public.hr_payroll_entries (competency_id);
CREATE INDEX IF NOT EXISTS idx_hr_payroll_entries_tenant_profile
  ON public.hr_payroll_entries (tenant_id, profile_id, competence DESC);

-- 5. Timeclock Integrations & Attendance (/rh/ponto — REP-P / AFD / Totem PIN / API)
CREATE TABLE IF NOT EXISTS public.hr_timeclock_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id UUID REFERENCES public.units(id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'totem_pin'
    CHECK (provider IN ('totem_pin', 'afd_rep', 'control_id', 'topdata', 'secullum', 'tangerino', 'pontomais', 'custom_webhook')),
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  allow_totem_pin_clock BOOLEAN NOT NULL DEFAULT true,
  allow_mobile_web_clock BOOLEAN NOT NULL DEFAULT false,
  require_geolocation BOOLEAN NOT NULL DEFAULT false,
  require_photo_selfie BOOLEAN NOT NULL DEFAULT false,
  tolerance_daily_minutes INTEGER NOT NULL DEFAULT 10,
  tolerance_punch_minutes INTEGER NOT NULL DEFAULT 5,
  overtime_bank_enabled BOOLEAN NOT NULL DEFAULT false,
  api_base_url TEXT,
  api_token_hint TEXT,
  device_serials TEXT[] NOT NULL DEFAULT '{}'::text[],
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_sync_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT hr_timeclock_configs_tenant_unit_key UNIQUE NULLS NOT DISTINCT (tenant_id, unit_id)
);

CREATE TABLE IF NOT EXISTS public.hr_attendance_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id UUID REFERENCES public.units(id) ON DELETE SET NULL,
  profile_id UUID NOT NULL REFERENCES public.users_profiles(id) ON DELETE CASCADE,
  slot_id UUID REFERENCES public.hr_workforce_slots(id) ON DELETE SET NULL,
  work_date DATE NOT NULL,
  event_type TEXT NOT NULL
    CHECK (event_type IN ('clock_in', 'break_start', 'break_end', 'clock_out', 'absence_unjustified', 'absence_medical', 'absence_justified', 'manual_adjustment')),
  punched_at TIMESTAMPTZ,
  source TEXT NOT NULL DEFAULT 'manual'
    CHECK (source IN ('totem_pin', 'mobile_web', 'afd_import', 'csv_xlsx_import', 'api_rep', 'manual')),
  nsr_code TEXT,
  device_serial TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  justification TEXT,
  attachment_url TEXT,
  approved_by UUID,
  status TEXT NOT NULL DEFAULT 'valid'
    CHECK (status IN ('valid', 'pending_approval', 'adjusted', 'rejected')),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hr_attendance_events_tenant_date
  ON public.hr_attendance_events (tenant_id, work_date DESC, profile_id);
CREATE INDEX IF NOT EXISTS idx_hr_attendance_events_profile_date
  ON public.hr_attendance_events (profile_id, work_date DESC);

-- 6. TRCT / 13th / Vacation Saved Simulations & Audits (/rh/provisoes)
CREATE TABLE IF NOT EXISTS public.hr_termination_simulations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  profile_id UUID REFERENCES public.users_profiles(id) ON DELETE SET NULL,
  collaborator_name TEXT NOT NULL,
  modality TEXT NOT NULL
    CHECK (modality IN ('sem_justa_causa', 'acordo_mutuo', 'pedido_demissao', 'termino_experiencia_prazo', 'termino_experiencia_antecipado_empregador', 'termino_experiencia_antecipado_empregado', 'justa_causa')),
  notice_type TEXT NOT NULL DEFAULT 'indenizado'
    CHECK (notice_type IN ('indenizado', 'trabalhado', 'dispensado', 'nao_aplicavel')),
  hire_date DATE NOT NULL,
  termination_date DATE NOT NULL,
  base_salary NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  fgts_balance NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  gross_total NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  discounts_total NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  fgts_fine_total NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  net_employee_total NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  total_employer_cost NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'simulated'
    CHECK (status IN ('simulated', 'approved', 'executed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hr_termination_simulations_tenant
  ON public.hr_termination_simulations (tenant_id, created_at DESC);

-- 7. RLS & Grants (Client-First Multi-Tenant Pattern)
ALTER TABLE public.hr_vacations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_payroll_competencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_payroll_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_timeclock_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_attendance_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_termination_simulations ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'hr_vacations',
    'hr_payroll_competencies',
    'hr_payroll_entries',
    'hr_timeclock_configs',
    'hr_attendance_events',
    'hr_termination_simulations'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = t AND policyname = 'allow_all_' || t
    ) THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL USING (true) WITH CHECK (true)', 'allow_all_' || t, t);
    END IF;
    EXECUTE format('GRANT ALL ON TABLE public.%I TO anon, authenticated, service_role', t);
  END LOOP;
END $$;

-- 8. Safe Idempotent Upgrade for Burguer Plus (Closed Sunday + 2026 42h / 504m / Divisor 210)
--    Keeps onboarding_completed = false so the Establishment Parameterization Modal
--    opens pre-filled (Sunday Closed + 42h / 8h24m) for manager review & confirmation.
DO $$
DECLARE
  v_tid CONSTANT UUID := '9057ca36-0b29-4fe5-89fb-be5e13387030';
BEGIN
  IF EXISTS (SELECT 1 FROM public.tenants WHERE id = v_tid) THEN
    UPDATE public.hr_tenant_settings
    SET legislation_regime = 'ec141_2026_42h',
        legislation_regime_year = 2026,
        legal_weekly_hours = 42.00,
        legal_daily_minutes = 504,
        monthly_divisor = 210.00,
        closed_weekdays = '{dom}',
        fixed_dsr_weekday = 'dom',
        operating_days = '{seg,ter,qua,qui,sex,sab}',
        night_shift_rate = 0.2000,
        tax_regime = 'simples_nacional',
        onboarding_completed = false,
        updated_at = now()
    WHERE tenant_id = v_tid;

    UPDATE public.hr_workforce_slots
    SET legal_weekly_hours = 42.00,
        legal_daily_minutes = 504,
        monthly_divisor = 210.00,
        updated_at = now()
    WHERE tenant_id = v_tid
      AND legal_weekly_hours = 44.00
      AND monthly_divisor = 220.00;

    UPDATE public.cargos
    SET legal_weekly_hours = 42.00,
        legal_daily_minutes = 504,
        monthly_divisor = 210.00,
        updated_at = now()
    WHERE tenant_id = v_tid
      AND legal_weekly_hours = 44.00
      AND monthly_divisor = 220.00;

    -- Backfill base_salary on users_profiles from linked workforce slots where null
    UPDATE public.users_profiles up
    SET base_salary = COALESCE(up.base_salary, s.base_salary),
        lifecycle_status = CASE WHEN up.is_active THEN 'active' ELSE 'terminated' END
    FROM public.hr_workforce_slots s
    WHERE s.tenant_id = v_tid
      AND s.profile_id = up.id
      AND up.tenant_id = v_tid
      AND up.base_salary IS NULL
      AND s.base_salary IS NOT NULL;

    -- Backfill base_salary on users_profiles from linked cargos where still null
    UPDATE public.users_profiles up
    SET base_salary = COALESCE(up.base_salary, c.salary)
    FROM public.cargos c
    WHERE c.tenant_id = v_tid
      AND up.cargo_id = c.id
      AND up.tenant_id = v_tid
      AND up.base_salary IS NULL
      AND c.salary IS NOT NULL;

    -- Align lifecycle_status for inactive profiles without modifying is_active, pin, role, or email
    UPDATE public.users_profiles
    SET lifecycle_status = 'terminated'
    WHERE tenant_id = v_tid
      AND is_active = false
      AND lifecycle_status = 'active';
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
