-- ============================================================================
-- MIGRAÇÃO: Memória Inteligente do Cliente, Perfil de Compra & Ficha 360º
-- Adiciona customer_profile JSONB em public.contacts + índices de performance
-- ============================================================================

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS customer_profile jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_contacts_tenant_gastrofood_id
  ON public.contacts (tenant_id, id_gastro_food)
  WHERE id_gastro_food IS NOT NULL AND id_gastro_food <> '';

NOTIFY pgrst, 'reload schema';
