export type CashErpTableName =
  | 'cash_products_catalog'
  | 'cash_supplier_product_mappings'
  | 'cash_nfe_invoices'
  | 'cash_nfe_items'
  | 'cash_inventory_snapshots'
  | 'cash_inventory_movements'
  | 'hr_employees'
  | 'hr_accounting_documents'
  | 'hr_employee_movements';

export declare const CASH_ERP_TABLES: readonly CashErpTableName[];

export function buildCashErpMigrationSql(): string;
