-- ============================================================================
-- Migration: 20261230_hr_workforce_5x2.sql
-- Purpose:
--   1. Non-breaking multi-tenant HR Workforce, CLT/5x2 Overtime & Monthly
--      Schedule Matrix schema extensions (sectors, cargos, checklists,
--      hr_tenant_settings, hr_workforce_slots, hr_monthly_schedules).
--   2. Safe, strictly additive & idempotent structuring of Burguer Plus's
--      11 operational workforce slots (8 hired + 3 urgent open vacancies),
--      sector operating hours (SALÃO, BAR, COZINHA), cargos, and cargo-bound
--      checklists without altering existing PINs, roles, or tenant_users.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Non-breaking extensions on existing operational tables
-- ----------------------------------------------------------------------------

ALTER TABLE public.sectors
  ADD COLUMN IF NOT EXISTS open_time TIME DEFAULT '08:00',
  ADD COLUMN IF NOT EXISTS close_time TIME DEFAULT '23:00',
  ADD COLUMN IF NOT EXISTS operating_days TEXT[] DEFAULT '{seg,ter,qua,qui,sex,sab}',
  ADD COLUMN IF NOT EXISTS min_active_headcount INTEGER DEFAULT 1,
  ADD COLUMN IF NOT EXISTS operating_windows JSONB DEFAULT '[]'::jsonb;

ALTER TABLE public.cargos
  ADD COLUMN IF NOT EXISTS sector_id UUID REFERENCES public.sectors(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS scale_regime TEXT DEFAULT '5x2',
  ADD COLUMN IF NOT EXISTS legal_weekly_hours NUMERIC(5,2) DEFAULT 44.00,
  ADD COLUMN IF NOT EXISTS legal_daily_minutes INTEGER DEFAULT 528,
  ADD COLUMN IF NOT EXISTS monthly_divisor NUMERIC(6,2) DEFAULT 220.00,
  ADD COLUMN IF NOT EXISTS overtime_rate_weekday NUMERIC(4,2) DEFAULT 1.50,
  ADD COLUMN IF NOT EXISTS overtime_rate_holiday NUMERIC(4,2) DEFAULT 2.00,
  ADD COLUMN IF NOT EXISTS target_headcount INTEGER DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_cargos_tenant_sector
  ON public.cargos (tenant_id, sector_id);

ALTER TABLE public.checklists
  ADD COLUMN IF NOT EXISTS cargo_ids UUID[] DEFAULT '{}'::uuid[];

CREATE INDEX IF NOT EXISTS idx_checklists_cargo_ids
  ON public.checklists USING gin (cargo_ids);

-- ----------------------------------------------------------------------------
-- 2. New Multi-Tenant Table: public.hr_tenant_settings
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.hr_tenant_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id UUID REFERENCES public.units(id) ON DELETE CASCADE,
  default_scale_regime TEXT NOT NULL DEFAULT '5x2'
    CHECK (default_scale_regime IN ('5x2', '6x1', '12x36', 'custom')),
  legal_weekly_hours NUMERIC(5,2) NOT NULL DEFAULT 44.00,
  legal_daily_minutes INTEGER NOT NULL DEFAULT 528,
  monthly_divisor NUMERIC(6,2) NOT NULL DEFAULT 220.00,
  default_break_minutes INTEGER NOT NULL DEFAULT 60,
  overtime_rate_weekday NUMERIC(4,2) NOT NULL DEFAULT 1.50,
  overtime_rate_holiday NUMERIC(4,2) NOT NULL DEFAULT 2.00,
  estimated_dsr_percent NUMERIC(6,4) NOT NULL DEFAULT 0.0000,
  target_headcount INTEGER NOT NULL DEFAULT 0,
  operating_days TEXT[] NOT NULL DEFAULT '{seg,ter,qua,qui,sex,sab}',
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT hr_tenant_settings_tenant_unit_key UNIQUE NULLS NOT DISTINCT (tenant_id, unit_id)
);

CREATE INDEX IF NOT EXISTS idx_hr_tenant_settings_tenant
  ON public.hr_tenant_settings (tenant_id);

-- ----------------------------------------------------------------------------
-- 3. New Multi-Tenant Table: public.hr_workforce_slots
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.hr_workforce_slots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id UUID REFERENCES public.units(id) ON DELETE CASCADE,
  sector_id UUID REFERENCES public.sectors(id) ON DELETE SET NULL,
  cargo_id UUID REFERENCES public.cargos(id) ON DELETE SET NULL,
  profile_id UUID REFERENCES public.users_profiles(id) ON DELETE SET NULL,
  slot_number INTEGER,
  slot_code TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'hired'
    CHECK (status IN ('hired', 'open_vacancy', 'on_leave', 'inactive')),
  vacancy_urgency TEXT DEFAULT 'normal'
    CHECK (vacancy_urgency IS NULL OR vacancy_urgency IN ('urgent', 'high', 'normal')),
  scale_regime TEXT NOT NULL DEFAULT '5x2'
    CHECK (scale_regime IN ('5x2', '6x1', '12x36', 'custom')),
  legal_weekly_hours NUMERIC(5,2) NOT NULL DEFAULT 44.00,
  legal_daily_minutes INTEGER NOT NULL DEFAULT 528,
  legal_start_time TIME,
  legal_end_time TIME,
  legal_break_minutes INTEGER,
  contractual_start_time TIME NOT NULL DEFAULT '11:00',
  contractual_end_time TIME NOT NULL DEFAULT '23:00',
  break_minutes INTEGER NOT NULL DEFAULT 60,
  break_start_time TEXT,
  break_end_time TEXT,
  breaks JSONB NOT NULL DEFAULT '[]'::jsonb,
  work_days TEXT[] NOT NULL DEFAULT '{seg,ter,qua,qui,sex}',
  base_salary NUMERIC(12,2),
  monthly_divisor NUMERIC(6,2) NOT NULL DEFAULT 220.00,
  overtime_rate_weekday NUMERIC(4,2) NOT NULL DEFAULT 1.50,
  overtime_rate_holiday NUMERIC(4,2) NOT NULL DEFAULT 2.00,
  estimated_dsr_percent NUMERIC(6,4) NOT NULL DEFAULT 0.0000,
  checklist_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
  relief_partner_slot_ids UUID[] NOT NULL DEFAULT '{}'::uuid[],
  is_leadership BOOLEAN NOT NULL DEFAULT false,
  critical_role_group TEXT,
  role_affinity_group TEXT,
  notes TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT hr_workforce_slots_tenant_unit_code_key UNIQUE (tenant_id, unit_id, slot_code)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_hr_workforce_slots_tenant_null_unit_code
  ON public.hr_workforce_slots (tenant_id, slot_code)
  WHERE unit_id IS NULL AND slot_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_hr_workforce_slots_tenant
  ON public.hr_workforce_slots (tenant_id, sort_order);

CREATE INDEX IF NOT EXISTS idx_hr_workforce_slots_unit
  ON public.hr_workforce_slots (unit_id);

CREATE INDEX IF NOT EXISTS idx_hr_workforce_slots_sector
  ON public.hr_workforce_slots (sector_id);

CREATE INDEX IF NOT EXISTS idx_hr_workforce_slots_cargo
  ON public.hr_workforce_slots (cargo_id);

CREATE INDEX IF NOT EXISTS idx_hr_workforce_slots_profile
  ON public.hr_workforce_slots (profile_id);

-- ----------------------------------------------------------------------------
-- 4. New Multi-Tenant Table: public.hr_monthly_schedules
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.hr_monthly_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  unit_id UUID REFERENCES public.units(id) ON DELETE CASCADE,
  year_month TEXT NOT NULL
    CHECK (year_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status TEXT NOT NULL DEFAULT 'draft_empty'
    CHECK (status IN ('draft_empty', 'draft', 'draft_editing', 'simulated', 'published', 'archived')),
  cells JSONB NOT NULL DEFAULT '{}'::jsonb,
  slot_snapshots JSONB NOT NULL DEFAULT '{}'::jsonb,
  simulation_summary JSONB,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT hr_monthly_schedules_tenant_unit_month_key UNIQUE NULLS NOT DISTINCT (tenant_id, unit_id, year_month)
);

CREATE INDEX IF NOT EXISTS idx_hr_monthly_schedules_tenant_month
  ON public.hr_monthly_schedules (tenant_id, year_month);

CREATE INDEX IF NOT EXISTS idx_hr_monthly_schedules_unit
  ON public.hr_monthly_schedules (unit_id);

-- ----------------------------------------------------------------------------
-- 5. RLS & Permissions (Client-First Multi-Tenant Pattern)
-- ----------------------------------------------------------------------------

ALTER TABLE public.hr_tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_workforce_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_monthly_schedules ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'hr_tenant_settings'
      AND policyname = 'allow_all_hr_tenant_settings'
  ) THEN
    CREATE POLICY allow_all_hr_tenant_settings ON public.hr_tenant_settings
      FOR ALL USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'hr_workforce_slots'
      AND policyname = 'allow_all_hr_workforce_slots'
  ) THEN
    CREATE POLICY allow_all_hr_workforce_slots ON public.hr_workforce_slots
      FOR ALL USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'hr_monthly_schedules'
      AND policyname = 'allow_all_hr_monthly_schedules'
  ) THEN
    CREATE POLICY allow_all_hr_monthly_schedules ON public.hr_monthly_schedules
      FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

GRANT ALL ON TABLE public.hr_tenant_settings TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.hr_workforce_slots TO anon, authenticated, service_role;
GRANT ALL ON TABLE public.hr_monthly_schedules TO anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 6. Safe, Idempotent Structuring of Tenant Burguer Plus (11 Workforce Slots)
-- ----------------------------------------------------------------------------

DO $$
DECLARE
  v_tenant_id CONSTANT UUID := '9057ca36-0b29-4fe5-89fb-be5e13387030';
  v_unit_id   CONSTANT UUID := 'e6812fe6-a5a2-4b90-9199-da48ac5533a2';

  v_sector_cozinha UUID := '3a2a24be-71f9-4f88-9db7-68b0b0dcc0ad';
  v_sector_salao   UUID := '34d149b8-e09d-40c4-a949-aa6e7b7cd167';
  v_sector_bar     UUID;

  v_cargo_aux_limpeza  UUID;
  v_cargo_gerente      UUID;
  v_cargo_sub_gerente  UUID;
  v_cargo_maitre       UUID;
  v_cargo_entregador   UUID;
  v_cargo_garcom       UUID;
  v_cargo_cozinheira   UUID;
  v_cargo_aux_cozinha  UUID;
  v_cargo_chapeiro     UUID;
  v_cargo_aux_chapeiro UUID;
  v_cargo_cumim        UUID;

  v_user_giselle  UUID := '3784cbed-3cb7-4ff2-9ce3-5bd0967f06ac';
  v_user_julinha  UUID := 'a5393d07-6402-4892-a9e5-7f98a1f2650a';
  v_user_karina   UUID := 'd3c41235-08e4-469d-a780-7052015c9a08';
  v_user_marcela  UUID := '86f4c936-0af4-471a-8fcf-d0cdaa2b9b2b';
  v_user_leonardo UUID := '2769f2c8-bce8-4039-85ed-615b96dd5143';

  v_user_gabriel  UUID;
  v_user_ivanete  UUID;
  v_user_izque    UUID;
  v_pin_candidate INTEGER;
  v_pin_text      VARCHAR(5);

  v_chk_abertura_bar   CONSTANT UUID := '5484565d-590b-4ac5-b3d9-df85e51a564c';
  v_chk_fechamento_bar CONSTANT UUID := '8efe3eff-c5b5-4a50-a596-e774cc95cb65';
  v_chk_prep_matinal   CONSTANT UUID := '0e985545-5f4f-4867-be65-ba8ae77cd601';
  v_chk_prep_copia     CONSTANT UUID := '510e283e-08a9-4fdb-9f0c-7b9bc9c1caac';
  v_chk_corte_prot     CONSTANT UUID := '2b844b04-e795-49f2-b41b-5a1ea66a7b86';
  v_chk_contagem_prod  CONSTANT UUID := 'cc928e94-4030-4f62-9f79-cbae1af02f61';
BEGIN
  -- Guard: only run seed if tenant & unit exist in this database
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = v_tenant_id)
     OR NOT EXISTS (SELECT 1 FROM public.units WHERE id = v_unit_id AND tenant_id = v_tenant_id) THEN
    RETURN;
  END IF;

  -- 6.1 Sectors: configure COZINHA & SALÃO windows, ensure BAR exists
  UPDATE public.sectors
  SET open_time = '07:00',
      close_time = '23:00',
      operating_days = '{seg,ter,qua,qui,sex,sab}',
      min_active_headcount = 3,
      operating_windows = '[{"label":"Preparação & Operação","open_time":"07:00","close_time":"23:00"}]'::jsonb,
      updated_at = now()
  WHERE id = v_sector_cozinha AND tenant_id = v_tenant_id;

  UPDATE public.sectors
  SET open_time = '11:00',
      close_time = '23:00',
      operating_days = '{seg,ter,qua,qui,sex,sab}',
      min_active_headcount = 3,
      operating_windows = '[{"label":"Atendimento Salão","open_time":"11:00","close_time":"23:00"}]'::jsonb,
      updated_at = now()
  WHERE id = v_sector_salao AND tenant_id = v_tenant_id;

  SELECT id INTO v_sector_bar
  FROM public.sectors
  WHERE tenant_id = v_tenant_id
    AND unit_id = v_unit_id
    AND upper(trim(name)) = 'BAR'
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_sector_bar IS NULL THEN
    v_sector_bar := 'b4a20000-71f9-4f88-9db7-68b0b0dcc0ad';
    INSERT INTO public.sectors (
      id, tenant_id, unit_id, name, description,
      open_time, close_time, operating_days, min_active_headcount, operating_windows
    ) VALUES (
      v_sector_bar, v_tenant_id, v_unit_id, 'BAR', 'Setor de Bar, Bebidas e Apoio de Salão',
      '11:00', '23:00', '{seg,ter,qua,qui,sex,sab}', 1,
      '[{"label":"Operação Bar","open_time":"11:00","close_time":"23:00"}]'::jsonb
    )
    ON CONFLICT (id) DO UPDATE
    SET open_time = EXCLUDED.open_time,
        close_time = EXCLUDED.close_time,
        operating_days = EXCLUDED.operating_days,
        min_active_headcount = EXCLUDED.min_active_headcount,
        operating_windows = EXCLUDED.operating_windows,
        updated_at = now();
  ELSE
    UPDATE public.sectors
    SET open_time = '11:00',
        close_time = '23:00',
        operating_days = '{seg,ter,qua,qui,sex,sab}',
        min_active_headcount = 1,
        operating_windows = '[{"label":"Operação Bar","open_time":"11:00","close_time":"23:00"}]'::jsonb,
        updated_at = now()
    WHERE id = v_sector_bar AND tenant_id = v_tenant_id;
  END IF;

  -- 6.2 Tenant-level HR default settings (5x2, 44h, divisor 220, target headcount 11)
  INSERT INTO public.hr_tenant_settings (
    tenant_id, unit_id, default_scale_regime, legal_weekly_hours, legal_daily_minutes,
    monthly_divisor, default_break_minutes, overtime_rate_weekday, overtime_rate_holiday,
    estimated_dsr_percent, target_headcount, operating_days, settings
  ) VALUES (
    v_tenant_id, v_unit_id, '5x2', 44.00, 528,
    220.00, 60, 1.50, 2.00,
    0.0000, 11, '{seg,ter,qua,qui,sex,sab}',
    '{"leadership_collision_groups":[{"groupKey":"store_leadership","label":"Liderança de Loja (Gerente / Sub Gerente)","slotCodes":["02","03"]}]}'::jsonb
  )
  ON CONFLICT (tenant_id, unit_id) DO UPDATE
  SET target_headcount = GREATEST(public.hr_tenant_settings.target_headcount, EXCLUDED.target_headcount),
      updated_at = now();

  -- 6.3 Cargos: reuse existing matching cargos (Gerente, Maitre, Chapeiro) & create clean missing ones
  -- Also backfill sector_id on legacy cargos so ChecklistSettings stays clean without deleting anything
  UPDATE public.cargos
  SET sector_id = v_sector_salao
  WHERE tenant_id = v_tenant_id
    AND sector_id IS NULL
    AND upper(trim(name)) IN ('AUX LIMPEZA E COPA', 'MOTOBOY', 'GARÇON DIURNO', 'GARÇON NOTURNO');

  UPDATE public.cargos
  SET sector_id = v_sector_cozinha
  WHERE tenant_id = v_tenant_id
    AND sector_id IS NULL
    AND upper(trim(name)) IN ('CHEFE DE COZINHA', 'AUX COZINHA NOTURNO', 'CHAPEIRO NOTURNO', 'EXTRA CHAPEIRO NOTURNO');

  -- (1) Auxiliar de Limpeza -> SALÃO
  SELECT id INTO v_cargo_aux_limpeza FROM public.cargos
  WHERE tenant_id = v_tenant_id AND upper(trim(name)) = 'AUXILIAR DE LIMPEZA'
  ORDER BY created_at ASC LIMIT 1;
  IF v_cargo_aux_limpeza IS NULL THEN
    v_cargo_aux_limpeza := 'ca010001-0b29-4fe5-89fb-be5e13387030';
    INSERT INTO public.cargos (
      id, tenant_id, sector_id, name, start_time, end_time, work_days,
      break_start_time, break_end_time, shift_period, breaks, shifts, salary,
      is_active, scale_regime, legal_weekly_hours, legal_daily_minutes, monthly_divisor,
      overtime_rate_weekday, overtime_rate_holiday, target_headcount
    ) VALUES (
      v_cargo_aux_limpeza, v_tenant_id, v_sector_salao, 'Auxiliar de Limpeza', '11:00', '23:00', '{seg,ter,qua,qui,sex}',
      '15:00', '16:00', 'almoco', '[{"id":"brk-01","title":"Intervalo","start_time":"15:00","end_time":"16:00"}]'::jsonb,
      '["almoco","jantar"]'::jsonb, 1800.00,
      true, '5x2', 44.00, 528, 220.00, 1.50, 2.00, 1
    ) ON CONFLICT (id) DO NOTHING;
  ELSE
    UPDATE public.cargos
    SET sector_id = v_sector_salao, is_active = true, scale_regime = '5x2', target_headcount = 1
    WHERE id = v_cargo_aux_limpeza;
  END IF;

  -- (2) Gerente -> SALÃO (reuse existing 6b6a85c3-055a-4210-a49e-29dcbe773b06)
  SELECT id INTO v_cargo_gerente FROM public.cargos
  WHERE tenant_id = v_tenant_id AND upper(trim(name)) = 'GERENTE'
  ORDER BY created_at ASC LIMIT 1;
  IF v_cargo_gerente IS NULL THEN
    v_cargo_gerente := '6b6a85c3-055a-4210-a49e-29dcbe773b06';
    INSERT INTO public.cargos (
      id, tenant_id, sector_id, name, start_time, end_time, work_days,
      break_start_time, break_end_time, shift_period, breaks, shifts,
      is_active, scale_regime, legal_weekly_hours, legal_daily_minutes, monthly_divisor,
      overtime_rate_weekday, overtime_rate_holiday, target_headcount
    ) VALUES (
      v_cargo_gerente, v_tenant_id, v_sector_salao, 'Gerente', '11:00', '23:00', '{seg,ter,qua,qui,sex}',
      '14:00', '15:00', 'almoco', '[{"id":"brk-02","title":"Intervalo","start_time":"14:00","end_time":"15:00"}]'::jsonb,
      '["almoco","jantar"]'::jsonb,
      true, '5x2', 44.00, 528, 220.00, 1.50, 2.00, 1
    ) ON CONFLICT (id) DO NOTHING;
  ELSE
    UPDATE public.cargos
    SET sector_id = v_sector_salao, is_active = true, scale_regime = '5x2', target_headcount = 1
    WHERE id = v_cargo_gerente;
  END IF;

  -- (3) Sub Gerente -> SALÃO
  SELECT id INTO v_cargo_sub_gerente FROM public.cargos
  WHERE tenant_id = v_tenant_id AND upper(trim(name)) IN ('SUB GERENTE', 'SUBGERENTE')
  ORDER BY created_at ASC LIMIT 1;
  IF v_cargo_sub_gerente IS NULL THEN
    v_cargo_sub_gerente := 'ca010003-0b29-4fe5-89fb-be5e13387030';
    INSERT INTO public.cargos (
      id, tenant_id, sector_id, name, start_time, end_time, work_days,
      break_start_time, break_end_time, shift_period, breaks, shifts,
      is_active, scale_regime, legal_weekly_hours, legal_daily_minutes, monthly_divisor,
      overtime_rate_weekday, overtime_rate_holiday, target_headcount
    ) VALUES (
      v_cargo_sub_gerente, v_tenant_id, v_sector_salao, 'Sub Gerente', '11:00', '23:00', '{seg,ter,qua,qui,sex}',
      '15:00', '16:00', 'almoco', '[{"id":"brk-03","title":"Intervalo","start_time":"15:00","end_time":"16:00"}]'::jsonb,
      '["almoco","jantar"]'::jsonb,
      true, '5x2', 44.00, 528, 220.00, 1.50, 2.00, 1
    ) ON CONFLICT (id) DO NOTHING;
  ELSE
    UPDATE public.cargos
    SET sector_id = v_sector_salao, is_active = true, scale_regime = '5x2', target_headcount = 1
    WHERE id = v_cargo_sub_gerente;
  END IF;

  -- (4) Maitre -> BAR (reuse existing 92c83bd3-48ec-4739-a5d9-81e5d69672a4)
  SELECT id INTO v_cargo_maitre FROM public.cargos
  WHERE tenant_id = v_tenant_id AND upper(trim(name)) = 'MAITRE'
  ORDER BY created_at ASC LIMIT 1;
  IF v_cargo_maitre IS NULL THEN
    v_cargo_maitre := '92c83bd3-48ec-4739-a5d9-81e5d69672a4';
    INSERT INTO public.cargos (
      id, tenant_id, sector_id, name, start_time, end_time, work_days,
      break_start_time, break_end_time, shift_period, breaks, shifts,
      is_active, scale_regime, legal_weekly_hours, legal_daily_minutes, monthly_divisor,
      overtime_rate_weekday, overtime_rate_holiday, target_headcount
    ) VALUES (
      v_cargo_maitre, v_tenant_id, v_sector_bar, 'Maitre', '11:00', '23:00', '{seg,ter,qua,qui,sex}',
      '14:00', '15:00', 'almoco', '[{"id":"brk-04","title":"Intervalo","start_time":"14:00","end_time":"15:00"}]'::jsonb,
      '["almoco","jantar"]'::jsonb,
      true, '5x2', 44.00, 528, 220.00, 1.50, 2.00, 1
    ) ON CONFLICT (id) DO NOTHING;
  ELSE
    UPDATE public.cargos
    SET sector_id = v_sector_bar, is_active = true, scale_regime = '5x2', target_headcount = 1
    WHERE id = v_cargo_maitre;
  END IF;

  -- (5) Entregador -> SALÃO
  SELECT id INTO v_cargo_entregador FROM public.cargos
  WHERE tenant_id = v_tenant_id AND upper(trim(name)) = 'ENTREGADOR'
  ORDER BY created_at ASC LIMIT 1;
  IF v_cargo_entregador IS NULL THEN
    v_cargo_entregador := 'ca010005-0b29-4fe5-89fb-be5e13387030';
    INSERT INTO public.cargos (
      id, tenant_id, sector_id, name, start_time, end_time, work_days,
      break_start_time, break_end_time, shift_period, breaks, shifts,
      is_active, scale_regime, legal_weekly_hours, legal_daily_minutes, monthly_divisor,
      overtime_rate_weekday, overtime_rate_holiday, target_headcount
    ) VALUES (
      v_cargo_entregador, v_tenant_id, v_sector_salao, 'Entregador', '11:00', '23:00', '{seg,ter,qua,qui,sex}',
      '15:00', '16:00', 'almoco', '[{"id":"brk-05","title":"Intervalo","start_time":"15:00","end_time":"16:00"}]'::jsonb,
      '["almoco","jantar"]'::jsonb,
      true, '5x2', 44.00, 528, 220.00, 1.50, 2.00, 1
    ) ON CONFLICT (id) DO NOTHING;
  ELSE
    UPDATE public.cargos
    SET sector_id = v_sector_salao, is_active = true, scale_regime = '5x2', target_headcount = 1
    WHERE id = v_cargo_entregador;
  END IF;

  -- (6) Garçom -> SALÃO
  SELECT id INTO v_cargo_garcom FROM public.cargos
  WHERE tenant_id = v_tenant_id AND upper(trim(name)) IN ('GARÇOM', 'GARCOM')
  ORDER BY created_at ASC LIMIT 1;
  IF v_cargo_garcom IS NULL THEN
    v_cargo_garcom := 'ca010006-0b29-4fe5-89fb-be5e13387030';
    INSERT INTO public.cargos (
      id, tenant_id, sector_id, name, start_time, end_time, work_days,
      break_start_time, break_end_time, shift_period, breaks, shifts,
      is_active, scale_regime, legal_weekly_hours, legal_daily_minutes, monthly_divisor,
      overtime_rate_weekday, overtime_rate_holiday, target_headcount
    ) VALUES (
      v_cargo_garcom, v_tenant_id, v_sector_salao, 'Garçom', '11:00', '23:00', '{seg,ter,qua,qui,sex}',
      '15:00', '16:00', 'almoco', '[{"id":"brk-06","title":"Intervalo","start_time":"15:00","end_time":"16:00"}]'::jsonb,
      '["almoco","jantar"]'::jsonb,
      true, '5x2', 44.00, 528, 220.00, 1.50, 2.00, 1
    ) ON CONFLICT (id) DO NOTHING;
  ELSE
    UPDATE public.cargos
    SET sector_id = v_sector_salao, is_active = true, scale_regime = '5x2', target_headcount = 1
    WHERE id = v_cargo_garcom;
  END IF;

  -- (7) Cozinheira -> COZINHA
  SELECT id INTO v_cargo_cozinheira FROM public.cargos
  WHERE tenant_id = v_tenant_id AND upper(trim(name)) IN ('COZINHEIRA', 'COZINHEIRO')
  ORDER BY created_at ASC LIMIT 1;
  IF v_cargo_cozinheira IS NULL THEN
    v_cargo_cozinheira := 'ca010007-0b29-4fe5-89fb-be5e13387030';
    INSERT INTO public.cargos (
      id, tenant_id, sector_id, name, start_time, end_time, work_days,
      break_start_time, break_end_time, shift_period, breaks, shifts, salary,
      is_active, scale_regime, legal_weekly_hours, legal_daily_minutes, monthly_divisor,
      overtime_rate_weekday, overtime_rate_holiday, target_headcount
    ) VALUES (
      v_cargo_cozinheira, v_tenant_id, v_sector_cozinha, 'Cozinheira', '07:00', '18:00', '{seg,ter,qua,qui,sex}',
      '12:00', '13:00', 'cafe', '[{"id":"brk-07","title":"Intervalo","start_time":"12:00","end_time":"13:00"}]'::jsonb,
      '["cafe","almoco"]'::jsonb, 1800.00,
      true, '5x2', 44.00, 528, 220.00, 1.50, 2.00, 1
    ) ON CONFLICT (id) DO NOTHING;
  ELSE
    UPDATE public.cargos
    SET sector_id = v_sector_cozinha, is_active = true, scale_regime = '5x2', target_headcount = 1
    WHERE id = v_cargo_cozinheira;
  END IF;

  -- (8) Auxiliar de Cozinha -> COZINHA
  SELECT id INTO v_cargo_aux_cozinha FROM public.cargos
  WHERE tenant_id = v_tenant_id AND upper(trim(name)) = 'AUXILIAR DE COZINHA'
  ORDER BY created_at ASC LIMIT 1;
  IF v_cargo_aux_cozinha IS NULL THEN
    v_cargo_aux_cozinha := 'ca010008-0b29-4fe5-89fb-be5e13387030';
    INSERT INTO public.cargos (
      id, tenant_id, sector_id, name, start_time, end_time, work_days,
      break_start_time, break_end_time, shift_period, breaks, shifts, salary,
      is_active, scale_regime, legal_weekly_hours, legal_daily_minutes, monthly_divisor,
      overtime_rate_weekday, overtime_rate_holiday, target_headcount
    ) VALUES (
      v_cargo_aux_cozinha, v_tenant_id, v_sector_cozinha, 'Auxiliar de Cozinha', '07:00', '18:00', '{seg,ter,qua,qui,sex}',
      '12:00', '13:00', 'cafe', '[{"id":"brk-08","title":"Intervalo","start_time":"12:00","end_time":"13:00"}]'::jsonb,
      '["cafe","almoco"]'::jsonb, 1600.00,
      true, '5x2', 44.00, 528, 220.00, 1.50, 2.00, 1
    ) ON CONFLICT (id) DO NOTHING;
  ELSE
    UPDATE public.cargos
    SET sector_id = v_sector_cozinha, is_active = true, scale_regime = '5x2', target_headcount = 1
    WHERE id = v_cargo_aux_cozinha;
  END IF;

  -- (9) Chapeiro -> COZINHA (reuse existing aab7ded8-01fb-4431-b9be-79a278bb2dc8)
  SELECT id INTO v_cargo_chapeiro FROM public.cargos
  WHERE tenant_id = v_tenant_id AND upper(trim(name)) = 'CHAPEIRO'
  ORDER BY created_at ASC LIMIT 1;
  IF v_cargo_chapeiro IS NULL THEN
    v_cargo_chapeiro := 'aab7ded8-01fb-4431-b9be-79a278bb2dc8';
    INSERT INTO public.cargos (
      id, tenant_id, sector_id, name, start_time, end_time, work_days,
      break_start_time, break_end_time, shift_period, breaks, shifts, salary,
      is_active, scale_regime, legal_weekly_hours, legal_daily_minutes, monthly_divisor,
      overtime_rate_weekday, overtime_rate_holiday, target_headcount
    ) VALUES (
      v_cargo_chapeiro, v_tenant_id, v_sector_cozinha, 'Chapeiro', '11:00', '23:00', '{seg,ter,qua,qui,sex}',
      '15:00', '16:00', 'almoco', '[{"id":"brk-09","title":"Intervalo","start_time":"15:00","end_time":"16:00"}]'::jsonb,
      '["almoco","jantar"]'::jsonb, 1800.00,
      true, '5x2', 44.00, 528, 220.00, 1.50, 2.00, 1
    ) ON CONFLICT (id) DO NOTHING;
  ELSE
    UPDATE public.cargos
    SET sector_id = v_sector_cozinha, is_active = true, scale_regime = '5x2', target_headcount = 1
    WHERE id = v_cargo_chapeiro;
  END IF;

  -- (10) Auxiliar de Chapeiro -> COZINHA
  SELECT id INTO v_cargo_aux_chapeiro FROM public.cargos
  WHERE tenant_id = v_tenant_id AND upper(trim(name)) = 'AUXILIAR DE CHAPEIRO'
  ORDER BY created_at ASC LIMIT 1;
  IF v_cargo_aux_chapeiro IS NULL THEN
    v_cargo_aux_chapeiro := 'ca010010-0b29-4fe5-89fb-be5e13387030';
    INSERT INTO public.cargos (
      id, tenant_id, sector_id, name, start_time, end_time, work_days,
      break_start_time, break_end_time, shift_period, breaks, shifts, salary,
      is_active, scale_regime, legal_weekly_hours, legal_daily_minutes, monthly_divisor,
      overtime_rate_weekday, overtime_rate_holiday, target_headcount
    ) VALUES (
      v_cargo_aux_chapeiro, v_tenant_id, v_sector_cozinha, 'Auxiliar de Chapeiro', '11:00', '23:00', '{seg,ter,qua,qui,sex}',
      '15:00', '16:00', 'almoco', '[{"id":"brk-10","title":"Intervalo","start_time":"15:00","end_time":"16:00"}]'::jsonb,
      '["almoco","jantar"]'::jsonb, 1600.00,
      true, '5x2', 44.00, 528, 220.00, 1.50, 2.00, 1
    ) ON CONFLICT (id) DO NOTHING;
  ELSE
    UPDATE public.cargos
    SET sector_id = v_sector_cozinha, is_active = true, scale_regime = '5x2', target_headcount = 1
    WHERE id = v_cargo_aux_chapeiro;
  END IF;

  -- (11) Cumim -> BAR
  SELECT id INTO v_cargo_cumim FROM public.cargos
  WHERE tenant_id = v_tenant_id AND upper(trim(name)) = 'CUMIM'
  ORDER BY created_at ASC LIMIT 1;
  IF v_cargo_cumim IS NULL THEN
    v_cargo_cumim := 'ca010011-0b29-4fe5-89fb-be5e13387030';
    INSERT INTO public.cargos (
      id, tenant_id, sector_id, name, start_time, end_time, work_days,
      break_start_time, break_end_time, shift_period, breaks, shifts,
      is_active, scale_regime, legal_weekly_hours, legal_daily_minutes, monthly_divisor,
      overtime_rate_weekday, overtime_rate_holiday, target_headcount
    ) VALUES (
      v_cargo_cumim, v_tenant_id, v_sector_bar, 'Cumim', '11:00', '23:00', '{seg,ter,qua,qui,sex}',
      '15:00', '16:00', 'almoco', '[{"id":"brk-11","title":"Intervalo","start_time":"15:00","end_time":"16:00"}]'::jsonb,
      '["almoco","jantar"]'::jsonb,
      true, '5x2', 44.00, 528, 220.00, 1.50, 2.00, 1
    ) ON CONFLICT (id) DO NOTHING;
  ELSE
    UPDATE public.cargos
    SET sector_id = v_sector_bar, is_active = true, scale_regime = '5x2', target_headcount = 1
    WHERE id = v_cargo_cumim;
  END IF;

  -- 6.4 Link existing Burguer Plus checklists via cargo_ids (preserving responsible_ids intact)
  UPDATE public.checklists
  SET cargo_ids = ARRAY(
    SELECT DISTINCT unnest(COALESCE(cargo_ids, '{}'::uuid[]) || ARRAY[v_cargo_maitre, v_cargo_cumim])
  )
  WHERE tenant_id = v_tenant_id
    AND id IN (v_chk_abertura_bar, v_chk_fechamento_bar);

  UPDATE public.checklists
  SET cargo_ids = ARRAY(
    SELECT DISTINCT unnest(
      COALESCE(cargo_ids, '{}'::uuid[]) ||
      ARRAY[v_cargo_cozinheira, v_cargo_aux_cozinha, v_cargo_chapeiro, v_cargo_aux_chapeiro]
    )
  )
  WHERE tenant_id = v_tenant_id
    AND id IN (v_chk_prep_matinal, v_chk_prep_copia, v_chk_corte_prot);

  UPDATE public.checklists
  SET cargo_ids = ARRAY(
    SELECT DISTINCT unnest(COALESCE(cargo_ids, '{}'::uuid[]) || ARRAY[v_cargo_gerente, v_cargo_sub_gerente])
  )
  WHERE tenant_id = v_tenant_id
    AND id = v_chk_contagem_prod;

  -- 6.5 Existing 5 collaborators: NEVER touch pin, email, role, or tenant_users!
  -- Only ensure additive unit & sector permissions + cargo_id alignment
  UPDATE public.users_profiles SET cargo_id = v_cargo_aux_limpeza WHERE id = v_user_giselle AND tenant_id = v_tenant_id;
  UPDATE public.users_profiles SET cargo_id = v_cargo_gerente     WHERE id = v_user_julinha AND tenant_id = v_tenant_id;
  UPDATE public.users_profiles SET cargo_id = v_cargo_sub_gerente WHERE id = v_user_karina  AND tenant_id = v_tenant_id;
  UPDATE public.users_profiles SET cargo_id = v_cargo_maitre      WHERE id = v_user_marcela AND tenant_id = v_tenant_id;
  UPDATE public.users_profiles SET cargo_id = v_cargo_entregador  WHERE id = v_user_leonardo AND tenant_id = v_tenant_id;

  INSERT INTO public.user_unit_permissions (user_id, unit_id)
  SELECT u.id, v_unit_id
  FROM public.users_profiles u
  WHERE u.tenant_id = v_tenant_id
    AND u.id IN (v_user_giselle, v_user_julinha, v_user_karina, v_user_marcela, v_user_leonardo)
  ON CONFLICT (user_id, unit_id) DO NOTHING;

  INSERT INTO public.user_sector_permissions (user_id, sector_id)
  SELECT u.id, v_sector_salao
  FROM public.users_profiles u
  WHERE u.tenant_id = v_tenant_id
    AND u.id IN (v_user_giselle, v_user_julinha, v_user_karina, v_user_leonardo)
  ON CONFLICT (user_id, sector_id) DO NOTHING;

  INSERT INTO public.user_sector_permissions (user_id, sector_id)
  SELECT u.id, v_sector_bar
  FROM public.users_profiles u
  WHERE u.tenant_id = v_tenant_id
    AND u.id = v_user_marcela
  ON CONFLICT (user_id, sector_id) DO NOTHING;

  -- 6.6 Create missing 3 hired collaborators idempotently (Gabriel, Ivanete, Izque)
  -- (A) Gabriel -> Garçom (SALÃO)
  SELECT id INTO v_user_gabriel FROM public.users_profiles
  WHERE tenant_id = v_tenant_id AND lower(trim(name)) = 'gabriel'
  ORDER BY created_at ASC LIMIT 1;

  IF v_user_gabriel IS NULL THEN
    v_user_gabriel := 'c1060000-0b29-4fe5-89fb-be5e13387030';
    v_pin_candidate := 41006;
    LOOP
      v_pin_text := lpad(v_pin_candidate::text, 5, '0');
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.users_profiles WHERE pin = v_pin_text);
      v_pin_candidate := v_pin_candidate + 10;
    END LOOP;

    INSERT INTO public.users_profiles (
      id, tenant_id, email, name, pin, role, is_active, cargo_id
    ) VALUES (
      v_user_gabriel, v_tenant_id, 'gabriel@burguerplus.com.br', 'Gabriel', v_pin_text, 'operator', true, v_cargo_garcom
    ) ON CONFLICT (id) DO NOTHING;
  END IF;

  INSERT INTO public.user_unit_permissions (user_id, unit_id)
  VALUES (v_user_gabriel, v_unit_id)
  ON CONFLICT (user_id, unit_id) DO NOTHING;

  INSERT INTO public.user_sector_permissions (user_id, sector_id)
  VALUES (v_user_gabriel, v_sector_salao)
  ON CONFLICT (user_id, sector_id) DO NOTHING;

  -- (B) Ivanete -> Cozinheira (COZINHA)
  SELECT id INTO v_user_ivanete FROM public.users_profiles
  WHERE tenant_id = v_tenant_id AND lower(trim(name)) = 'ivanete'
  ORDER BY created_at ASC LIMIT 1;

  IF v_user_ivanete IS NULL THEN
    v_user_ivanete := 'c1070000-0b29-4fe5-89fb-be5e13387030';
    v_pin_candidate := 41007;
    LOOP
      v_pin_text := lpad(v_pin_candidate::text, 5, '0');
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.users_profiles WHERE pin = v_pin_text);
      v_pin_candidate := v_pin_candidate + 10;
    END LOOP;

    INSERT INTO public.users_profiles (
      id, tenant_id, email, name, pin, role, is_active, cargo_id
    ) VALUES (
      v_user_ivanete, v_tenant_id, 'ivanete@burguerplus.com.br', 'Ivanete', v_pin_text, 'operator', true, v_cargo_cozinheira
    ) ON CONFLICT (id) DO NOTHING;
  END IF;

  INSERT INTO public.user_unit_permissions (user_id, unit_id)
  VALUES (v_user_ivanete, v_unit_id)
  ON CONFLICT (user_id, unit_id) DO NOTHING;

  INSERT INTO public.user_sector_permissions (user_id, sector_id)
  VALUES (v_user_ivanete, v_sector_cozinha)
  ON CONFLICT (user_id, sector_id) DO NOTHING;

  -- (C) Izque -> Auxiliar de Cozinha (COZINHA)
  SELECT id INTO v_user_izque FROM public.users_profiles
  WHERE tenant_id = v_tenant_id AND lower(trim(name)) = 'izque'
  ORDER BY created_at ASC LIMIT 1;

  IF v_user_izque IS NULL THEN
    v_user_izque := 'c1080000-0b29-4fe5-89fb-be5e13387030';
    v_pin_candidate := 41008;
    LOOP
      v_pin_text := lpad(v_pin_candidate::text, 5, '0');
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.users_profiles WHERE pin = v_pin_text);
      v_pin_candidate := v_pin_candidate + 10;
    END LOOP;

    INSERT INTO public.users_profiles (
      id, tenant_id, email, name, pin, role, is_active, cargo_id
    ) VALUES (
      v_user_izque, v_tenant_id, 'izque@burguerplus.com.br', 'Izque', v_pin_text, 'operator', true, v_cargo_aux_cozinha
    ) ON CONFLICT (id) DO NOTHING;
  END IF;

  INSERT INTO public.user_unit_permissions (user_id, unit_id)
  VALUES (v_user_izque, v_unit_id)
  ON CONFLICT (user_id, unit_id) DO NOTHING;

  INSERT INTO public.user_sector_permissions (user_id, sector_id)
  VALUES (v_user_izque, v_sector_cozinha)
  ON CONFLICT (user_id, sector_id) DO NOTHING;

  -- 6.7 Upsert the 11 Burguer Plus Workforce Slots (01..11)
  -- 01 Auxiliar de Limpeza (Giselle, SALÃO, 11:00-23:00, break 60, hired, 5x2)
  INSERT INTO public.hr_workforce_slots (
    id, tenant_id, unit_id, sector_id, cargo_id, profile_id,
    slot_number, slot_code, title, status, vacancy_urgency, scale_regime,
    legal_weekly_hours, legal_daily_minutes, contractual_start_time, contractual_end_time,
    break_minutes, break_start_time, break_end_time, breaks, work_days,
    base_salary, monthly_divisor, overtime_rate_weekday, overtime_rate_holiday,
    checklist_ids, is_leadership, critical_role_group, role_affinity_group, sort_order
  ) VALUES (
    'f5010001-0b29-4fe5-89fb-be5e13387030', v_tenant_id, v_unit_id, v_sector_salao, v_cargo_aux_limpeza, v_user_giselle,
    1, '01', 'Auxiliar de Limpeza', 'hired', 'normal', '5x2',
    44.00, 528, '11:00', '23:00',
    60, '15:00', '16:00', '[{"id":"brk-01","title":"Intervalo","start_time":"15:00","end_time":"16:00","durationMinutes":60}]'::jsonb,
    '{seg,ter,qua,qui,sex}',
    1800.00, 220.00, 1.50, 2.00,
    '{}'::uuid[], false, NULL, 'cleaning', 1
  )
  ON CONFLICT (tenant_id, unit_id, slot_code) DO UPDATE
  SET sector_id = EXCLUDED.sector_id,
      cargo_id = EXCLUDED.cargo_id,
      profile_id = COALESCE(public.hr_workforce_slots.profile_id, EXCLUDED.profile_id),
      title = EXCLUDED.title,
      status = EXCLUDED.status,
      scale_regime = EXCLUDED.scale_regime,
      contractual_start_time = EXCLUDED.contractual_start_time,
      contractual_end_time = EXCLUDED.contractual_end_time,
      break_minutes = EXCLUDED.break_minutes,
      base_salary = COALESCE(public.hr_workforce_slots.base_salary, EXCLUDED.base_salary),
      sort_order = EXCLUDED.sort_order,
      updated_at = now();

  -- 02 Gerente (Julinha, SALÃO, 11:00-23:00, break 60, hired, is_leadership: true, 5x2)
  INSERT INTO public.hr_workforce_slots (
    id, tenant_id, unit_id, sector_id, cargo_id, profile_id,
    slot_number, slot_code, title, status, vacancy_urgency, scale_regime,
    legal_weekly_hours, legal_daily_minutes, contractual_start_time, contractual_end_time,
    break_minutes, break_start_time, break_end_time, breaks, work_days,
    base_salary, monthly_divisor, overtime_rate_weekday, overtime_rate_holiday,
    checklist_ids, is_leadership, critical_role_group, role_affinity_group, sort_order
  ) VALUES (
    'f5010002-0b29-4fe5-89fb-be5e13387030', v_tenant_id, v_unit_id, v_sector_salao, v_cargo_gerente, v_user_julinha,
    2, '02', 'Gerente', 'hired', 'normal', '5x2',
    44.00, 528, '11:00', '23:00',
    60, '14:00', '15:00', '[{"id":"brk-02","title":"Intervalo","start_time":"14:00","end_time":"15:00","durationMinutes":60}]'::jsonb,
    '{seg,ter,qua,qui,sex}',
    NULL, 220.00, 1.50, 2.00,
    ARRAY[v_chk_contagem_prod], true, 'store_leadership', 'leadership', 2
  )
  ON CONFLICT (tenant_id, unit_id, slot_code) DO UPDATE
  SET sector_id = EXCLUDED.sector_id,
      cargo_id = EXCLUDED.cargo_id,
      profile_id = COALESCE(public.hr_workforce_slots.profile_id, EXCLUDED.profile_id),
      title = EXCLUDED.title,
      status = EXCLUDED.status,
      scale_regime = EXCLUDED.scale_regime,
      contractual_start_time = EXCLUDED.contractual_start_time,
      contractual_end_time = EXCLUDED.contractual_end_time,
      break_minutes = EXCLUDED.break_minutes,
      checklist_ids = EXCLUDED.checklist_ids,
      is_leadership = EXCLUDED.is_leadership,
      critical_role_group = EXCLUDED.critical_role_group,
      sort_order = EXCLUDED.sort_order,
      updated_at = now();

  -- 03 Sub Gerente (Karina, SALÃO, 11:00-23:00, break 60, hired, is_leadership: true, 5x2)
  INSERT INTO public.hr_workforce_slots (
    id, tenant_id, unit_id, sector_id, cargo_id, profile_id,
    slot_number, slot_code, title, status, vacancy_urgency, scale_regime,
    legal_weekly_hours, legal_daily_minutes, contractual_start_time, contractual_end_time,
    break_minutes, break_start_time, break_end_time, breaks, work_days,
    base_salary, monthly_divisor, overtime_rate_weekday, overtime_rate_holiday,
    checklist_ids, is_leadership, critical_role_group, role_affinity_group, sort_order
  ) VALUES (
    'f5010003-0b29-4fe5-89fb-be5e13387030', v_tenant_id, v_unit_id, v_sector_salao, v_cargo_sub_gerente, v_user_karina,
    3, '03', 'Sub Gerente', 'hired', 'normal', '5x2',
    44.00, 528, '11:00', '23:00',
    60, '15:00', '16:00', '[{"id":"brk-03","title":"Intervalo","start_time":"15:00","end_time":"16:00","durationMinutes":60}]'::jsonb,
    '{seg,ter,qua,qui,sex}',
    NULL, 220.00, 1.50, 2.00,
    ARRAY[v_chk_contagem_prod], true, 'store_leadership', 'leadership', 3
  )
  ON CONFLICT (tenant_id, unit_id, slot_code) DO UPDATE
  SET sector_id = EXCLUDED.sector_id,
      cargo_id = EXCLUDED.cargo_id,
      profile_id = COALESCE(public.hr_workforce_slots.profile_id, EXCLUDED.profile_id),
      title = EXCLUDED.title,
      status = EXCLUDED.status,
      scale_regime = EXCLUDED.scale_regime,
      contractual_start_time = EXCLUDED.contractual_start_time,
      contractual_end_time = EXCLUDED.contractual_end_time,
      break_minutes = EXCLUDED.break_minutes,
      checklist_ids = EXCLUDED.checklist_ids,
      is_leadership = EXCLUDED.is_leadership,
      critical_role_group = EXCLUDED.critical_role_group,
      sort_order = EXCLUDED.sort_order,
      updated_at = now();

  -- 04 Maitre (Marcela, BAR, 11:00-23:00, break 60, hired, 5x2)
  INSERT INTO public.hr_workforce_slots (
    id, tenant_id, unit_id, sector_id, cargo_id, profile_id,
    slot_number, slot_code, title, status, vacancy_urgency, scale_regime,
    legal_weekly_hours, legal_daily_minutes, contractual_start_time, contractual_end_time,
    break_minutes, break_start_time, break_end_time, breaks, work_days,
    base_salary, monthly_divisor, overtime_rate_weekday, overtime_rate_holiday,
    checklist_ids, is_leadership, critical_role_group, role_affinity_group, sort_order
  ) VALUES (
    'f5010004-0b29-4fe5-89fb-be5e13387030', v_tenant_id, v_unit_id, v_sector_bar, v_cargo_maitre, v_user_marcela,
    4, '04', 'Maitre', 'hired', 'normal', '5x2',
    44.00, 528, '11:00', '23:00',
    60, '14:00', '15:00', '[{"id":"brk-04","title":"Intervalo","start_time":"14:00","end_time":"15:00","durationMinutes":60}]'::jsonb,
    '{seg,ter,qua,qui,sex}',
    NULL, 220.00, 1.50, 2.00,
    ARRAY[v_chk_abertura_bar, v_chk_fechamento_bar], false, NULL, 'service_hospitality', 4
  )
  ON CONFLICT (tenant_id, unit_id, slot_code) DO UPDATE
  SET sector_id = EXCLUDED.sector_id,
      cargo_id = EXCLUDED.cargo_id,
      profile_id = COALESCE(public.hr_workforce_slots.profile_id, EXCLUDED.profile_id),
      title = EXCLUDED.title,
      status = EXCLUDED.status,
      scale_regime = EXCLUDED.scale_regime,
      contractual_start_time = EXCLUDED.contractual_start_time,
      contractual_end_time = EXCLUDED.contractual_end_time,
      break_minutes = EXCLUDED.break_minutes,
      checklist_ids = EXCLUDED.checklist_ids,
      sort_order = EXCLUDED.sort_order,
      updated_at = now();

  -- 05 Entregador (Leonardo, SALÃO, 11:00-23:00, break 60, hired, 5x2)
  INSERT INTO public.hr_workforce_slots (
    id, tenant_id, unit_id, sector_id, cargo_id, profile_id,
    slot_number, slot_code, title, status, vacancy_urgency, scale_regime,
    legal_weekly_hours, legal_daily_minutes, contractual_start_time, contractual_end_time,
    break_minutes, break_start_time, break_end_time, breaks, work_days,
    base_salary, monthly_divisor, overtime_rate_weekday, overtime_rate_holiday,
    checklist_ids, is_leadership, critical_role_group, role_affinity_group, sort_order
  ) VALUES (
    'f5010005-0b29-4fe5-89fb-be5e13387030', v_tenant_id, v_unit_id, v_sector_salao, v_cargo_entregador, v_user_leonardo,
    5, '05', 'Entregador', 'hired', 'normal', '5x2',
    44.00, 528, '11:00', '23:00',
    60, '15:00', '16:00', '[{"id":"brk-05","title":"Intervalo","start_time":"15:00","end_time":"16:00","durationMinutes":60}]'::jsonb,
    '{seg,ter,qua,qui,sex}',
    NULL, 220.00, 1.50, 2.00,
    '{}'::uuid[], false, NULL, 'delivery', 5
  )
  ON CONFLICT (tenant_id, unit_id, slot_code) DO UPDATE
  SET sector_id = EXCLUDED.sector_id,
      cargo_id = EXCLUDED.cargo_id,
      profile_id = COALESCE(public.hr_workforce_slots.profile_id, EXCLUDED.profile_id),
      title = EXCLUDED.title,
      status = EXCLUDED.status,
      scale_regime = EXCLUDED.scale_regime,
      contractual_start_time = EXCLUDED.contractual_start_time,
      contractual_end_time = EXCLUDED.contractual_end_time,
      break_minutes = EXCLUDED.break_minutes,
      sort_order = EXCLUDED.sort_order,
      updated_at = now();

  -- 06 Garçom 01 (Gabriel, SALÃO, 11:00-23:00, break 60, hired, 5x2)
  INSERT INTO public.hr_workforce_slots (
    id, tenant_id, unit_id, sector_id, cargo_id, profile_id,
    slot_number, slot_code, title, status, vacancy_urgency, scale_regime,
    legal_weekly_hours, legal_daily_minutes, contractual_start_time, contractual_end_time,
    break_minutes, break_start_time, break_end_time, breaks, work_days,
    base_salary, monthly_divisor, overtime_rate_weekday, overtime_rate_holiday,
    checklist_ids, is_leadership, critical_role_group, role_affinity_group, sort_order
  ) VALUES (
    'f5010006-0b29-4fe5-89fb-be5e13387030', v_tenant_id, v_unit_id, v_sector_salao, v_cargo_garcom, v_user_gabriel,
    6, '06', 'Garçom 01', 'hired', 'normal', '5x2',
    44.00, 528, '11:00', '23:00',
    60, '15:00', '16:00', '[{"id":"brk-06","title":"Intervalo","start_time":"15:00","end_time":"16:00","durationMinutes":60}]'::jsonb,
    '{seg,ter,qua,qui,sex}',
    NULL, 220.00, 1.50, 2.00,
    '{}'::uuid[], false, NULL, 'service_hospitality', 6
  )
  ON CONFLICT (tenant_id, unit_id, slot_code) DO UPDATE
  SET sector_id = EXCLUDED.sector_id,
      cargo_id = EXCLUDED.cargo_id,
      profile_id = COALESCE(public.hr_workforce_slots.profile_id, EXCLUDED.profile_id),
      title = EXCLUDED.title,
      status = EXCLUDED.status,
      scale_regime = EXCLUDED.scale_regime,
      contractual_start_time = EXCLUDED.contractual_start_time,
      contractual_end_time = EXCLUDED.contractual_end_time,
      break_minutes = EXCLUDED.break_minutes,
      sort_order = EXCLUDED.sort_order,
      updated_at = now();

  -- 07 Cozinheira (Ivanete, COZINHA, 07:00-18:00, break 60, hired, 5x2)
  INSERT INTO public.hr_workforce_slots (
    id, tenant_id, unit_id, sector_id, cargo_id, profile_id,
    slot_number, slot_code, title, status, vacancy_urgency, scale_regime,
    legal_weekly_hours, legal_daily_minutes, contractual_start_time, contractual_end_time,
    break_minutes, break_start_time, break_end_time, breaks, work_days,
    base_salary, monthly_divisor, overtime_rate_weekday, overtime_rate_holiday,
    checklist_ids, is_leadership, critical_role_group, role_affinity_group, sort_order
  ) VALUES (
    'f5010007-0b29-4fe5-89fb-be5e13387030', v_tenant_id, v_unit_id, v_sector_cozinha, v_cargo_cozinheira, v_user_ivanete,
    7, '07', 'Cozinheira', 'hired', 'normal', '5x2',
    44.00, 528, '07:00', '18:00',
    60, '12:00', '13:00', '[{"id":"brk-07","title":"Intervalo","start_time":"12:00","end_time":"13:00","durationMinutes":60}]'::jsonb,
    '{seg,ter,qua,qui,sex}',
    1800.00, 220.00, 1.50, 2.00,
    ARRAY[v_chk_prep_matinal, v_chk_corte_prot], false, NULL, 'kitchen_prep', 7
  )
  ON CONFLICT (tenant_id, unit_id, slot_code) DO UPDATE
  SET sector_id = EXCLUDED.sector_id,
      cargo_id = EXCLUDED.cargo_id,
      profile_id = COALESCE(public.hr_workforce_slots.profile_id, EXCLUDED.profile_id),
      title = EXCLUDED.title,
      status = EXCLUDED.status,
      scale_regime = EXCLUDED.scale_regime,
      contractual_start_time = EXCLUDED.contractual_start_time,
      contractual_end_time = EXCLUDED.contractual_end_time,
      break_minutes = EXCLUDED.break_minutes,
      base_salary = COALESCE(public.hr_workforce_slots.base_salary, EXCLUDED.base_salary),
      checklist_ids = EXCLUDED.checklist_ids,
      sort_order = EXCLUDED.sort_order,
      updated_at = now();

  -- 08 Auxiliar de Cozinha (Izque, COZINHA, 07:00-18:00, break 60, hired, 5x2)
  INSERT INTO public.hr_workforce_slots (
    id, tenant_id, unit_id, sector_id, cargo_id, profile_id,
    slot_number, slot_code, title, status, vacancy_urgency, scale_regime,
    legal_weekly_hours, legal_daily_minutes, contractual_start_time, contractual_end_time,
    break_minutes, break_start_time, break_end_time, breaks, work_days,
    base_salary, monthly_divisor, overtime_rate_weekday, overtime_rate_holiday,
    checklist_ids, is_leadership, critical_role_group, role_affinity_group, sort_order
  ) VALUES (
    'f5010008-0b29-4fe5-89fb-be5e13387030', v_tenant_id, v_unit_id, v_sector_cozinha, v_cargo_aux_cozinha, v_user_izque,
    8, '08', 'Auxiliar de Cozinha', 'hired', 'normal', '5x2',
    44.00, 528, '07:00', '18:00',
    60, '12:00', '13:00', '[{"id":"brk-08","title":"Intervalo","start_time":"12:00","end_time":"13:00","durationMinutes":60}]'::jsonb,
    '{seg,ter,qua,qui,sex}',
    1600.00, 220.00, 1.50, 2.00,
    ARRAY[v_chk_prep_matinal, v_chk_corte_prot], false, NULL, 'kitchen_prep', 8
  )
  ON CONFLICT (tenant_id, unit_id, slot_code) DO UPDATE
  SET sector_id = EXCLUDED.sector_id,
      cargo_id = EXCLUDED.cargo_id,
      profile_id = COALESCE(public.hr_workforce_slots.profile_id, EXCLUDED.profile_id),
      title = EXCLUDED.title,
      status = EXCLUDED.status,
      scale_regime = EXCLUDED.scale_regime,
      contractual_start_time = EXCLUDED.contractual_start_time,
      contractual_end_time = EXCLUDED.contractual_end_time,
      break_minutes = EXCLUDED.break_minutes,
      base_salary = COALESCE(public.hr_workforce_slots.base_salary, EXCLUDED.base_salary),
      checklist_ids = EXCLUDED.checklist_ids,
      sort_order = EXCLUDED.sort_order,
      updated_at = now();

  -- 09 Chapeiro (OPEN VACANCY, URGENT, COZINHA, 11:00-23:00, break 60, 5x2)
  INSERT INTO public.hr_workforce_slots (
    id, tenant_id, unit_id, sector_id, cargo_id, profile_id,
    slot_number, slot_code, title, status, vacancy_urgency, scale_regime,
    legal_weekly_hours, legal_daily_minutes, contractual_start_time, contractual_end_time,
    break_minutes, break_start_time, break_end_time, breaks, work_days,
    base_salary, monthly_divisor, overtime_rate_weekday, overtime_rate_holiday,
    checklist_ids, is_leadership, critical_role_group, role_affinity_group, sort_order
  ) VALUES (
    'f5010009-0b29-4fe5-89fb-be5e13387030', v_tenant_id, v_unit_id, v_sector_cozinha, v_cargo_chapeiro, NULL,
    9, '09', 'Chapeiro', 'open_vacancy', 'urgent', '5x2',
    44.00, 528, '11:00', '23:00',
    60, '15:00', '16:00', '[{"id":"brk-09","title":"Intervalo","start_time":"15:00","end_time":"16:00","durationMinutes":60}]'::jsonb,
    '{seg,ter,qua,qui,sex}',
    1800.00, 220.00, 1.50, 2.00,
    ARRAY[v_chk_prep_matinal, v_chk_corte_prot], false, NULL, 'kitchen_grill', 9
  )
  ON CONFLICT (tenant_id, unit_id, slot_code) DO UPDATE
  SET sector_id = EXCLUDED.sector_id,
      cargo_id = EXCLUDED.cargo_id,
      title = EXCLUDED.title,
      status = CASE
        WHEN public.hr_workforce_slots.profile_id IS NOT NULL THEN 'hired'
        ELSE EXCLUDED.status
      END,
      vacancy_urgency = EXCLUDED.vacancy_urgency,
      scale_regime = EXCLUDED.scale_regime,
      contractual_start_time = EXCLUDED.contractual_start_time,
      contractual_end_time = EXCLUDED.contractual_end_time,
      break_minutes = EXCLUDED.break_minutes,
      base_salary = COALESCE(public.hr_workforce_slots.base_salary, EXCLUDED.base_salary),
      checklist_ids = EXCLUDED.checklist_ids,
      sort_order = EXCLUDED.sort_order,
      updated_at = now();

  -- 10 Auxiliar de Chapeiro (OPEN VACANCY, URGENT, COZINHA, 11:00-23:00, break 60, 5x2)
  INSERT INTO public.hr_workforce_slots (
    id, tenant_id, unit_id, sector_id, cargo_id, profile_id,
    slot_number, slot_code, title, status, vacancy_urgency, scale_regime,
    legal_weekly_hours, legal_daily_minutes, contractual_start_time, contractual_end_time,
    break_minutes, break_start_time, break_end_time, breaks, work_days,
    base_salary, monthly_divisor, overtime_rate_weekday, overtime_rate_holiday,
    checklist_ids, is_leadership, critical_role_group, role_affinity_group, sort_order
  ) VALUES (
    'f5010010-0b29-4fe5-89fb-be5e13387030', v_tenant_id, v_unit_id, v_sector_cozinha, v_cargo_aux_chapeiro, NULL,
    10, '10', 'Auxiliar de Chapeiro', 'open_vacancy', 'urgent', '5x2',
    44.00, 528, '11:00', '23:00',
    60, '15:00', '16:00', '[{"id":"brk-10","title":"Intervalo","start_time":"15:00","end_time":"16:00","durationMinutes":60}]'::jsonb,
    '{seg,ter,qua,qui,sex}',
    1600.00, 220.00, 1.50, 2.00,
    ARRAY[v_chk_prep_matinal, v_chk_corte_prot], false, NULL, 'kitchen_grill', 10
  )
  ON CONFLICT (tenant_id, unit_id, slot_code) DO UPDATE
  SET sector_id = EXCLUDED.sector_id,
      cargo_id = EXCLUDED.cargo_id,
      title = EXCLUDED.title,
      status = CASE
        WHEN public.hr_workforce_slots.profile_id IS NOT NULL THEN 'hired'
        ELSE EXCLUDED.status
      END,
      vacancy_urgency = EXCLUDED.vacancy_urgency,
      scale_regime = EXCLUDED.scale_regime,
      contractual_start_time = EXCLUDED.contractual_start_time,
      contractual_end_time = EXCLUDED.contractual_end_time,
      break_minutes = EXCLUDED.break_minutes,
      base_salary = COALESCE(public.hr_workforce_slots.base_salary, EXCLUDED.base_salary),
      checklist_ids = EXCLUDED.checklist_ids,
      sort_order = EXCLUDED.sort_order,
      updated_at = now();

  -- 11 Cumim (OPEN VACANCY, URGENT, BAR, 11:00-23:00, break 60, 5x2)
  INSERT INTO public.hr_workforce_slots (
    id, tenant_id, unit_id, sector_id, cargo_id, profile_id,
    slot_number, slot_code, title, status, vacancy_urgency, scale_regime,
    legal_weekly_hours, legal_daily_minutes, contractual_start_time, contractual_end_time,
    break_minutes, break_start_time, break_end_time, breaks, work_days,
    base_salary, monthly_divisor, overtime_rate_weekday, overtime_rate_holiday,
    checklist_ids, is_leadership, critical_role_group, role_affinity_group, sort_order
  ) VALUES (
    'f5010011-0b29-4fe5-89fb-be5e13387030', v_tenant_id, v_unit_id, v_sector_bar, v_cargo_cumim, NULL,
    11, '11', 'Cumim', 'open_vacancy', 'urgent', '5x2',
    44.00, 528, '11:00', '23:00',
    60, '15:00', '16:00', '[{"id":"brk-11","title":"Intervalo","start_time":"15:00","end_time":"16:00","durationMinutes":60}]'::jsonb,
    '{seg,ter,qua,qui,sex}',
    NULL, 220.00, 1.50, 2.00,
    ARRAY[v_chk_abertura_bar, v_chk_fechamento_bar], false, NULL, 'service_hospitality', 11
  )
  ON CONFLICT (tenant_id, unit_id, slot_code) DO UPDATE
  SET sector_id = EXCLUDED.sector_id,
      cargo_id = EXCLUDED.cargo_id,
      title = EXCLUDED.title,
      status = CASE
        WHEN public.hr_workforce_slots.profile_id IS NOT NULL THEN 'hired'
        ELSE EXCLUDED.status
      END,
      vacancy_urgency = EXCLUDED.vacancy_urgency,
      scale_regime = EXCLUDED.scale_regime,
      contractual_start_time = EXCLUDED.contractual_start_time,
      contractual_end_time = EXCLUDED.contractual_end_time,
      break_minutes = EXCLUDED.break_minutes,
      checklist_ids = EXCLUDED.checklist_ids,
      sort_order = EXCLUDED.sort_order,
      updated_at = now();
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
