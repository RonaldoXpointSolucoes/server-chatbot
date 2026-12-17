export const CASH_ERP_TABLES = Object.freeze([
  'cash_products_catalog',
  'cash_supplier_product_mappings',
  'cash_nfe_invoices',
  'cash_nfe_items',
  'cash_inventory_snapshots',
  'cash_inventory_movements',
  'hr_employees',
  'hr_accounting_documents',
  'hr_employee_movements'
]);

function buildCashTenantPolicySql(policyName, tableName) {
  const accessCheck = `(
    auth.role() = 'service_role'
    OR (
      NULLIF(trim(COALESCE(auth.jwt() ->> 'email', '')), '') IS NOT NULL
      AND (
        EXISTS (
          SELECT 1 FROM public.companies c
          WHERE c.id = ${tableName}.tenant_id
            AND lower(c.email) = lower(auth.jwt() ->> 'email')
        )
        OR EXISTS (
          SELECT 1 FROM public.tenant_users tu
          WHERE lower(tu.email) = lower(auth.jwt() ->> 'email')
            AND (
              tu.tenant_id = ${tableName}.tenant_id
              OR (
                jsonb_typeof(tu.allowed_companies) = 'array'
                AND tu.allowed_companies @> jsonb_build_array(${tableName}.tenant_id::text)
              )
            )
        )
      )
    )
  )`;

  return `DROP POLICY IF EXISTS ${policyName} ON public.${tableName};
CREATE POLICY ${policyName} ON public.${tableName}
  FOR ALL USING ${accessCheck}
  WITH CHECK ${accessCheck};`;
}

/**
 * Gera o script DDL idempotente das tabelas multi-tenant de expansão ERP
 * (NF-e XML, Catálogo & Matching de Produtos, Estoque/CMV e Folha/DP/CMO).
 */
export function buildCashErpMigrationSql() {
  return `-- ============================================================================
-- SCRIPT DE SETUP: EXPANSÃO ERP MULTI-TENANT (NF-E, CATÁLOGO, ESTOQUE/CMV, CMO)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.cash_reconciliation_touch_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. Catálogo Unificado de Produtos & Matérias-Primas
CREATE TABLE IF NOT EXISTS public.cash_products_catalog (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  pdv_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  ean_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  item_type TEXT NOT NULL DEFAULT 'M. PRIMA',
  category TEXT,
  base_unit TEXT NOT NULL DEFAULT 'UN',
  allow_fractional BOOLEAN NOT NULL DEFAULT false,
  default_supplier_cnpj TEXT,
  default_supplier_name TEXT,
  min_stock_qty NUMERIC(14,4) NOT NULL DEFAULT 0,
  max_stock_qty NUMERIC(14,4) NOT NULL DEFAULT 0,
  current_stock_qty NUMERIC(14,4) NOT NULL DEFAULT 0,
  last_cost_cents BIGINT NOT NULL DEFAULT 0,
  avg_cost_cents BIGINT NOT NULL DEFAULT 0,
  sale_price_cents BIGINT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS cash_products_catalog_tenant_name_idx
  ON public.cash_products_catalog (tenant_id, normalized_name);

CREATE INDEX IF NOT EXISTS cash_products_catalog_tenant_type_idx
  ON public.cash_products_catalog (tenant_id, item_type, category);

CREATE INDEX IF NOT EXISTS cash_products_catalog_pdv_codes_gin_idx
  ON public.cash_products_catalog USING gin (pdv_codes);

CREATE INDEX IF NOT EXISTS cash_products_catalog_ean_codes_gin_idx
  ON public.cash_products_catalog USING gin (ean_codes);

DROP TRIGGER IF EXISTS trg_cash_products_catalog_updated ON public.cash_products_catalog;
CREATE TRIGGER trg_cash_products_catalog_updated
  BEFORE UPDATE ON public.cash_products_catalog
  FOR EACH ROW
  EXECUTE FUNCTION public.cash_reconciliation_touch_updated_at();

-- 2. Regras Permanentes de De-Para Fornecedor -> Produto do Catálogo
CREATE TABLE IF NOT EXISTS public.cash_supplier_product_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  supplier_cnpj TEXT NOT NULL,
  supplier_name TEXT,
  supplier_item_code TEXT NOT NULL,
  supplier_ean TEXT,
  supplier_description TEXT,
  supplier_unit TEXT,
  catalog_product_id UUID NOT NULL REFERENCES public.cash_products_catalog(id) ON DELETE CASCADE,
  conversion_factor NUMERIC(14,6) NOT NULL DEFAULT 1,
  target_unit TEXT NOT NULL DEFAULT 'UN',
  confidence NUMERIC(5,4) NOT NULL DEFAULT 1,
  source_origin TEXT NOT NULL DEFAULT 'manual',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (tenant_id, supplier_cnpj, supplier_item_code)
);

CREATE INDEX IF NOT EXISTS cash_supplier_product_mappings_product_idx
  ON public.cash_supplier_product_mappings (tenant_id, catalog_product_id, is_active);

CREATE INDEX IF NOT EXISTS cash_supplier_product_mappings_ean_idx
  ON public.cash_supplier_product_mappings (tenant_id, supplier_ean);

DROP TRIGGER IF EXISTS trg_cash_supplier_product_mappings_updated ON public.cash_supplier_product_mappings;
CREATE TRIGGER trg_cash_supplier_product_mappings_updated
  BEFORE UPDATE ON public.cash_supplier_product_mappings
  FOR EACH ROW
  EXECUTE FUNCTION public.cash_reconciliation_touch_updated_at();

-- 3. Cabeçalho das Notas Fiscais Eletrônicas (NF-e XML)
CREATE TABLE IF NOT EXISTS public.cash_nfe_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  access_key TEXT NOT NULL,
  nfe_number TEXT,
  serie TEXT,
  issue_date DATE,
  issued_at TIMESTAMP WITH TIME ZONE,
  supplier_cnpj TEXT,
  supplier_name TEXT,
  recipient_cnpj TEXT,
  cfop_summary TEXT,
  products_total_cents BIGINT NOT NULL DEFAULT 0,
  discount_cents BIGINT NOT NULL DEFAULT 0,
  ipi_cents BIGINT NOT NULL DEFAULT 0,
  st_cents BIGINT NOT NULL DEFAULT 0,
  fcpst_cents BIGINT NOT NULL DEFAULT 0,
  freight_cents BIGINT NOT NULL DEFAULT 0,
  total_cents BIGINT NOT NULL DEFAULT 0,
  bonification_cents BIGINT NOT NULL DEFAULT 0,
  installments_count INTEGER NOT NULL DEFAULT 0,
  installments JSONB NOT NULL DEFAULT '[]'::jsonb,
  raw_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  file_name TEXT,
  xml_hash TEXT,
  stock_applied BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (tenant_id, access_key)
);

CREATE INDEX IF NOT EXISTS cash_nfe_invoices_supplier_num_idx
  ON public.cash_nfe_invoices (tenant_id, supplier_cnpj, serie, nfe_number);

CREATE INDEX IF NOT EXISTS cash_nfe_invoices_issue_date_idx
  ON public.cash_nfe_invoices (tenant_id, issue_date DESC, created_at DESC);

DROP TRIGGER IF EXISTS trg_cash_nfe_invoices_updated ON public.cash_nfe_invoices;
CREATE TRIGGER trg_cash_nfe_invoices_updated
  BEFORE UPDATE ON public.cash_nfe_invoices
  FOR EACH ROW
  EXECUTE FUNCTION public.cash_reconciliation_touch_updated_at();

-- 4. Itens de NF-e e Fila de Associação Manual
CREATE TABLE IF NOT EXISTS public.cash_nfe_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id UUID NOT NULL REFERENCES public.cash_nfe_invoices(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  n_item INTEGER NOT NULL DEFAULT 1,
  supplier_item_code TEXT,
  ean TEXT,
  ean_trib TEXT,
  description TEXT NOT NULL,
  ncm TEXT,
  cfop TEXT,
  is_bonification BOOLEAN NOT NULL DEFAULT false,
  commercial_unit TEXT,
  commercial_qty NUMERIC(14,4) NOT NULL DEFAULT 0,
  trib_unit TEXT,
  trib_qty NUMERIC(14,4) NOT NULL DEFAULT 0,
  gross_total_cents BIGINT NOT NULL DEFAULT 0,
  discount_cents BIGINT NOT NULL DEFAULT 0,
  tax_extra_cents BIGINT NOT NULL DEFAULT 0,
  net_total_cents BIGINT NOT NULL DEFAULT 0,
  unit_cost_cents BIGINT NOT NULL DEFAULT 0,
  catalog_product_id UUID NULL REFERENCES public.cash_products_catalog(id) ON DELETE SET NULL,
  conversion_factor NUMERIC(14,6) NOT NULL DEFAULT 1,
  stock_qty_delta NUMERIC(14,4) NOT NULL DEFAULT 0,
  match_status TEXT NOT NULL DEFAULT 'manual_pending' CHECK (match_status IN ('auto_matched', 'manual_pending', 'manual_resolved', 'ignored')),
  match_method TEXT,
  match_confidence NUMERIC(5,4) NOT NULL DEFAULT 0,
  suggestions JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS cash_nfe_items_invoice_idx
  ON public.cash_nfe_items (invoice_id, n_item);

CREATE INDEX IF NOT EXISTS cash_nfe_items_tenant_status_idx
  ON public.cash_nfe_items (tenant_id, match_status, created_at DESC);

CREATE INDEX IF NOT EXISTS cash_nfe_items_product_idx
  ON public.cash_nfe_items (tenant_id, catalog_product_id);

DROP TRIGGER IF EXISTS trg_cash_nfe_items_updated ON public.cash_nfe_items;
CREATE TRIGGER trg_cash_nfe_items_updated
  BEFORE UPDATE ON public.cash_nfe_items
  FOR EACH ROW
  EXECUTE FUNCTION public.cash_reconciliation_touch_updated_at();

-- 5. Snapshots Semanais de Estoque, Compras e CMV (Planilhas XLSX)
CREATE TABLE IF NOT EXISTS public.cash_inventory_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  period_start DATE,
  period_end DATE,
  reference_date DATE,
  snapshot_type TEXT NOT NULL DEFAULT 'cmv',
  file_name TEXT,
  file_hash TEXT NOT NULL,
  cmv_gross_cents BIGINT NOT NULL DEFAULT 0,
  cmv_adjusted_cents BIGINT NOT NULL DEFAULT 0,
  revenue_cents BIGINT NOT NULL DEFAULT 0,
  cmv_percent NUMERIC(8,4) NOT NULL DEFAULT 0,
  anomalies_count INTEGER NOT NULL DEFAULT 0,
  anomalies JSONB NOT NULL DEFAULT '[]'::jsonb,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (tenant_id, file_hash)
);

CREATE INDEX IF NOT EXISTS cash_inventory_snapshots_tenant_date_idx
  ON public.cash_inventory_snapshots (tenant_id, reference_date DESC, created_at DESC);

DROP TRIGGER IF EXISTS trg_cash_inventory_snapshots_updated ON public.cash_inventory_snapshots;
CREATE TRIGGER trg_cash_inventory_snapshots_updated
  BEFORE UPDATE ON public.cash_inventory_snapshots
  FOR EACH ROW
  EXECUTE FUNCTION public.cash_reconciliation_touch_updated_at();

-- 6. Movimentações de Estoque com Chave Idempotente Anti-Duplicidade
CREATE TABLE IF NOT EXISTS public.cash_inventory_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.cash_products_catalog(id) ON DELETE CASCADE,
  movement_type TEXT NOT NULL DEFAULT 'purchase_nfe',
  source_type TEXT NOT NULL,
  source_ref_id TEXT NOT NULL,
  source_item_key TEXT NOT NULL,
  qty_delta NUMERIC(14,4) NOT NULL DEFAULT 0,
  unit_cost_cents BIGINT NOT NULL DEFAULT 0,
  total_cost_cents BIGINT NOT NULL DEFAULT 0,
  notes TEXT,
  occurred_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (tenant_id, source_type, source_ref_id, source_item_key)
);

CREATE INDEX IF NOT EXISTS cash_inventory_movements_product_idx
  ON public.cash_inventory_movements (tenant_id, product_id, occurred_at DESC);

-- 7. Cadastro de Colaboradores (DP / Folha / Vales / Garçons PDV)
CREATE TABLE IF NOT EXISTS public.hr_employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_code TEXT,
  full_name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  cpf TEXT,
  cbo TEXT,
  role_title TEXT,
  department TEXT,
  admission_date DATE,
  base_salary_cents BIGINT NOT NULL DEFAULT 0,
  pdv_aliases JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'active',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS hr_employees_tenant_name_idx
  ON public.hr_employees (tenant_id, normalized_name);

CREATE INDEX IF NOT EXISTS hr_employees_tenant_code_idx
  ON public.hr_employees (tenant_id, employee_code);

DROP TRIGGER IF EXISTS trg_hr_employees_updated ON public.hr_employees;
CREATE TRIGGER trg_hr_employees_updated
  BEFORE UPDATE ON public.hr_employees
  FOR EACH ROW
  EXECUTE FUNCTION public.cash_reconciliation_touch_updated_at();

-- 8. Documentos Contábeis & Guias de DP (GFD FGTS, DARF INSS/IRRF, Holerites, Ponto)
CREATE TABLE IF NOT EXISTS public.hr_accounting_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  doc_type TEXT NOT NULL,
  competence TEXT,
  due_date DATE,
  cnpj TEXT,
  document_number TEXT,
  identifier_code TEXT,
  total_cents BIGINT NOT NULL DEFAULT 0,
  workers_count INTEGER NOT NULL DEFAULT 0,
  file_name TEXT,
  content_hash TEXT NOT NULL,
  parsed_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (tenant_id, content_hash)
);

CREATE INDEX IF NOT EXISTS hr_accounting_documents_tenant_comp_idx
  ON public.hr_accounting_documents (tenant_id, competence, doc_type);

DROP TRIGGER IF EXISTS trg_hr_accounting_documents_updated ON public.hr_accounting_documents;
CREATE TRIGGER trg_hr_accounting_documents_updated
  BEFORE UPDATE ON public.hr_accounting_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.cash_reconciliation_touch_updated_at();

-- 9. Lançamentos & Dossiê de Movimentos por Colaborador
CREATE TABLE IF NOT EXISTS public.hr_employee_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  employee_id UUID NOT NULL REFERENCES public.hr_employees(id) ON DELETE CASCADE,
  document_id UUID NULL REFERENCES public.hr_accounting_documents(id) ON DELETE CASCADE,
  competence TEXT,
  movement_type TEXT NOT NULL,
  description TEXT,
  code TEXT,
  reference_hours NUMERIC(10,2) NOT NULL DEFAULT 0,
  earnings_cents BIGINT NOT NULL DEFAULT 0,
  discounts_cents BIGINT NOT NULL DEFAULT 0,
  net_cents BIGINT NOT NULL DEFAULT 0,
  fgts_cents BIGINT NOT NULL DEFAULT 0,
  inss_base_cents BIGINT NOT NULL DEFAULT 0,
  irrf_base_cents BIGINT NOT NULL DEFAULT 0,
  source_origin TEXT NOT NULL DEFAULT 'accounting_doc',
  occurred_on DATE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS hr_employee_movements_emp_comp_idx
  ON public.hr_employee_movements (tenant_id, employee_id, competence);

CREATE INDEX IF NOT EXISTS hr_employee_movements_doc_idx
  ON public.hr_employee_movements (document_id);

DROP TRIGGER IF EXISTS trg_hr_employee_movements_updated ON public.hr_employee_movements;
CREATE TRIGGER trg_hr_employee_movements_updated
  BEFORE UPDATE ON public.hr_employee_movements
  FOR EACH ROW
  EXECUTE FUNCTION public.cash_reconciliation_touch_updated_at();

-- 10. Segurança RLS Multi-Tenant (service_role + JWT companies / tenant_users.allowed_companies)
ALTER TABLE public.cash_products_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_supplier_product_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_nfe_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_nfe_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_inventory_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_accounting_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.hr_employee_movements ENABLE ROW LEVEL SECURITY;

${buildCashTenantPolicySql('cash_products_catalog_tenant_policy', 'cash_products_catalog')}

${buildCashTenantPolicySql('cash_supplier_mappings_tenant_policy', 'cash_supplier_product_mappings')}

${buildCashTenantPolicySql('cash_nfe_invoices_tenant_policy', 'cash_nfe_invoices')}

${buildCashTenantPolicySql('cash_nfe_items_tenant_policy', 'cash_nfe_items')}

${buildCashTenantPolicySql('cash_inventory_snapshots_tenant_policy', 'cash_inventory_snapshots')}

${buildCashTenantPolicySql('cash_inventory_movements_tenant_policy', 'cash_inventory_movements')}

${buildCashTenantPolicySql('hr_employees_tenant_policy', 'hr_employees')}

${buildCashTenantPolicySql('hr_accounting_documents_tenant_policy', 'hr_accounting_documents')}

${buildCashTenantPolicySql('hr_employee_movements_tenant_policy', 'hr_employee_movements')}
`;
}
