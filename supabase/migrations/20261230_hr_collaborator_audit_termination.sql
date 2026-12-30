-- ============================================================================
-- Migration: 20261230_hr_collaborator_audit_termination.sql
-- Purpose:
--   1. Create permanent multi-tenant HR Audit Log table (`public.hr_audit_logs`)
--      WITHOUT any `ON DELETE CASCADE` / `SET NULL` FK to `users_profiles`,
--      guaranteeing deleted collaborators' audit logs (`target_collaborator_id`,
--      `target_collaborator_name`, `before_snapshot`, `actor_*`, `reason`)
--      are preserved forever.
--   2. Extend `public.users_profiles` additively for Collaborator Termination
--      & Archive (`archived_at`, `terminated_by_name`, `termination_modality`,
--      `termination_notes`, `rehire_eligible`, `work_schedule_override`).
--   3. Backfill existing inactive/terminated profiles so `is_active = false`,
--      `lifecycle_status = 'terminated'`, and `archived_at` are aligned.
-- ============================================================================

BEGIN;

-- 1. Permanent Multi-Tenant HR Audit Logs
CREATE TABLE IF NOT EXISTS public.hr_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL DEFAULT 'collaborator',
  entity_id UUID,
  target_collaborator_id UUID,
  target_collaborator_name TEXT NOT NULL,
  action TEXT NOT NULL
    CHECK (action IN ('create', 'update', 'terminate', 'reactivate', 'delete', 'slot_change', 'access_change')),
  actor_user_id TEXT,
  actor_name TEXT NOT NULL,
  actor_email TEXT,
  actor_role TEXT,
  summary TEXT NOT NULL,
  reason TEXT,
  changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  before_snapshot JSONB,
  after_snapshot JSONB,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_hr_audit_logs_tenant_created
  ON public.hr_audit_logs (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_hr_audit_logs_tenant_target_created
  ON public.hr_audit_logs (tenant_id, target_collaborator_id, created_at DESC);

ALTER TABLE public.hr_audit_logs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'hr_audit_logs'
      AND policyname = 'allow_all_hr_audit_logs'
  ) THEN
    CREATE POLICY allow_all_hr_audit_logs
      ON public.hr_audit_logs
      FOR ALL
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

GRANT ALL ON TABLE public.hr_audit_logs TO anon, authenticated, service_role;

-- 2. Additive Collaborator Termination, Archive & Schedule Override Columns
ALTER TABLE public.users_profiles
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS terminated_by_name TEXT,
  ADD COLUMN IF NOT EXISTS termination_modality TEXT,
  ADD COLUMN IF NOT EXISTS termination_notes TEXT,
  ADD COLUMN IF NOT EXISTS rehire_eligible BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS work_schedule_override JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_users_profiles_tenant_archived
  ON public.users_profiles (tenant_id, is_active, archived_at DESC);

-- 3. Backfill Existing Inactive / Terminated Collaborator Rows
UPDATE public.users_profiles
SET lifecycle_status = 'terminated',
    is_active = false,
    archived_at = COALESCE(archived_at, updated_at, now())
WHERE is_active = false
   OR lifecycle_status = 'terminated';

COMMIT;

NOTIFY pgrst, 'reload schema';
