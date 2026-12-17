import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CASH_ERP_TABLES,
  buildCashErpMigrationSql
} from './cashErpSchema.mjs';

test('CASH_ERP_TABLES lists all 9 multi-tenant ERP tables in dependency order', () => {
  assert.deepEqual(CASH_ERP_TABLES, [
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
});

test('buildCashErpMigrationSql creates idempotent multi-tenant tables, FKs, unique anti-duplication constraints, triggers and RLS', () => {
  const sql = buildCashErpMigrationSql();

  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.cash_reconciliation_touch_updated_at\(\)/i);

  for (const table of CASH_ERP_TABLES) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS\\s+public\\.${table}`, 'i'));
    assert.match(sql, new RegExp(`ALTER TABLE\\s+public\\.${table}\\s+ENABLE ROW LEVEL SECURITY`, 'i'));
    assert.match(sql, new RegExp(`tenant_id\\s+UUID\\s+NOT NULL\\s+REFERENCES\\s+tenants\\(id\\)\\s+ON DELETE CASCADE`, 'i'));
    assert.match(sql, new RegExp(`CREATE POLICY\\s+[a-z0-9_]+\\s+ON public\\.${table}`, 'i'));
  }

  // Unique anti-duplication constraints & indexes
  assert.match(sql, /UNIQUE\s*\(\s*tenant_id,\s*supplier_cnpj,\s*supplier_item_code\s*\)/i);
  assert.match(sql, /UNIQUE\s*\(\s*tenant_id,\s*access_key\s*\)/i);
  assert.match(sql, /cash_nfe_invoices_supplier_num_idx[\s\S]+?\(\s*tenant_id,\s*supplier_cnpj,\s*serie,\s*nfe_number\s*\)/i);
  assert.match(sql, /CHECK\s*\(\s*match_status\s+IN\s*\(\s*'auto_matched',\s*'manual_pending',\s*'manual_resolved',\s*'ignored'\s*\)\s*\)/i);
  assert.match(sql, /UNIQUE\s*\(\s*tenant_id,\s*file_hash\s*\)/i);
  assert.match(sql, /UNIQUE\s*\(\s*tenant_id,\s*source_type,\s*source_ref_id,\s*source_item_key\s*\)/i);
  assert.match(sql, /UNIQUE\s*\(\s*tenant_id,\s*content_hash\s*\)/i);

  // RLS JWT + allowed_companies matching cashReconciliationSchema
  assert.match(sql, /auth\.role\(\)\s*=\s*'service_role'/i);
  assert.match(sql, /NULLIF\s*\(\s*trim\s*\(\s*COALESCE\s*\(\s*auth\.jwt\(\)\s*->>\s*'email'/i);
  assert.match(sql, /tu\.allowed_companies\s*@>\s*jsonb_build_array/i);
});
