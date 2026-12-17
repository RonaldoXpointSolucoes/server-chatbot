export type CashProductItemType = 'PRODUTO' | 'M. PRIMA' | (string & {});

export type CashWholeUnit = 'UN' | 'CX' | 'DZ' | 'PCT' | 'LAT' | 'GAR' | 'FD';
export type CashFractionalUnit = 'KG' | 'GR' | 'LT' | 'ML';
export type CashCatalogUnit = CashWholeUnit | CashFractionalUnit | (string & {});

export const CASH_WHOLE_UNITS: readonly CashWholeUnit[] = ['UN', 'CX', 'DZ', 'PCT', 'LAT', 'GAR', 'FD'];
export const CASH_FRACTIONAL_UNITS: readonly CashFractionalUnit[] = ['KG', 'GR', 'LT', 'ML'];
export const CASH_ALL_CATALOG_UNITS: readonly string[] = [...CASH_WHOLE_UNITS, ...CASH_FRACTIONAL_UNITS];

export type CashNfeMatchStatus = 'auto_matched' | 'manual_pending' | 'manual_resolved' | 'ignored';

export interface CashErpApiSourceMeta {
  source?: 'backend_api' | 'supabase_fallback';
  needsServerDeploy?: boolean;
  warning?: string;
}

export interface CashProductCatalogRow {
  id: string;
  tenant_id: string;
  pdv_codes: string[];
  ean_codes: string[];
  name: string;
  normalized_name: string;
  item_type: CashProductItemType;
  category: string | null;
  base_unit: CashCatalogUnit;
  allow_fractional: boolean;
  default_supplier_cnpj: string | null;
  default_supplier_name: string | null;
  min_stock_qty: number;
  max_stock_qty: number;
  current_stock_qty: number;
  last_cost_cents: number;
  avg_cost_cents: number;
  sale_price_cents: number;
  is_active: boolean;
  metadata?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
}

export interface CashProductUpsertPayload {
  id?: string;
  name: string;
  item_type?: CashProductItemType;
  category?: string | null;
  base_unit?: CashCatalogUnit;
  allow_fractional?: boolean;
  pdv_codes?: string[];
  ean_codes?: string[];
  default_supplier_cnpj?: string | null;
  default_supplier_name?: string | null;
  min_stock_qty?: number;
  max_stock_qty?: number;
  current_stock_qty?: number;
  last_cost_cents?: number;
  avg_cost_cents?: number;
  sale_price_cents?: number;
  is_active?: boolean;
  metadata?: Record<string, unknown>;
}

export interface CashSupplierProductMappingRow {
  id: string;
  tenant_id: string;
  supplier_cnpj: string;
  supplier_name: string | null;
  supplier_item_code: string;
  supplier_ean: string | null;
  supplier_description: string | null;
  supplier_unit: string | null;
  catalog_product_id: string;
  conversion_factor: number;
  target_unit: string;
  confidence: number;
  source_origin: string;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface CashNfeInstallment {
  number: string;
  dueDate: string;
  amountCents: number;
}

export interface CashNfeInvoiceRow {
  id: string;
  tenant_id: string;
  access_key: string;
  nfe_number: string | null;
  serie: string | null;
  issue_date: string | null;
  issued_at: string | null;
  supplier_cnpj: string | null;
  supplier_name: string | null;
  recipient_cnpj: string | null;
  cfop_summary: string | null;
  products_total_cents: number;
  discount_cents: number;
  ipi_cents: number;
  st_cents: number;
  fcpst_cents: number;
  freight_cents: number;
  total_cents: number;
  bonification_cents: number;
  installments_count: number;
  installments: CashNfeInstallment[];
  raw_summary?: Record<string, unknown>;
  file_name: string | null;
  xml_hash?: string | null;
  stock_applied: boolean;
  items?: CashNfeItemRow[];
  created_at?: string;
  updated_at?: string;
}

export interface CashNfeItemSuggestion {
  productId: string | null;
  productName: string;
  baseUnit: string;
  pdvCodes?: string[];
  score: number;
  suggestedConversionFactor?: number;
  unitHint?: string;
  reason?: string;
}

export interface CashNfeItemRow {
  id: string;
  invoice_id: string;
  tenant_id: string;
  n_item: number;
  supplier_item_code: string | null;
  ean: string | null;
  ean_trib: string | null;
  description: string;
  ncm: string | null;
  cfop: string | null;
  is_bonification: boolean;
  commercial_unit: string | null;
  commercial_qty: number;
  trib_unit: string | null;
  trib_qty: number;
  gross_total_cents: number;
  discount_cents: number;
  tax_extra_cents: number;
  net_total_cents: number;
  unit_cost_cents: number;
  catalog_product_id: string | null;
  conversion_factor: number;
  stock_qty_delta: number;
  match_status: CashNfeMatchStatus;
  match_method: string | null;
  match_confidence: number;
  suggestions: CashNfeItemSuggestion[];
  invoice_number?: string;
  invoice_serie?: string;
  supplier_cnpj?: string | null;
  supplier_name?: string | null;
  issue_date?: string | null;
  access_key?: string;
  created_at?: string;
  updated_at?: string;
}

export interface CashNfeDuplicateEntry {
  fileName?: string;
  access_key?: string;
  accessKey?: string;
  nfe_number?: string;
  nfeNumber?: string;
  serie?: string;
  supplier_cnpj?: string;
  supplier_name?: string;
  supplierName?: string;
  existing_invoice_id?: string | null;
  reason?: string;
}

export interface CashNfeIngestResponse {
  ok: boolean;
  dry_run: boolean;
  cnpj: string;
  tenant_id: string;
  tenant_name?: string;
  created_count: number;
  duplicates_skipped: number;
  manual_pending_count: number;
  auto_matched_count: number;
  movements_created: number;
  invoices: CashNfeInvoiceRow[];
  duplicates: CashNfeDuplicateEntry[];
  items: CashNfeItemRow[];
  files: Array<{
    fileName: string;
    status: string;
    invoice_id?: string;
    access_key?: string;
    accessKey?: string;
    nfe_number?: string;
    nfeNumber?: string;
    auto_matched?: number;
    manual_pending?: number;
    duplicate_reason?: string;
    errorMessage?: string;
  }>;
}

export interface CashNfeListResponse extends CashErpApiSourceMeta {
  ok: boolean;
  cnpj: string;
  tenant_id: string;
  tenant_name?: string;
  invoices: CashNfeInvoiceRow[];
  pending_items: CashNfeItemRow[];
  items: CashNfeItemRow[];
  stats: {
    invoices_count?: number;
    total_cents?: number;
    bonification_cents?: number;
    total_items_count?: number;
    auto_matched_count?: number;
    manual_pending_count?: number;
    manual_resolved_count?: number;
    ignored_count?: number;
    [key: string]: unknown;
  };
}

export interface CashProductsSyncResponse {
  ok: boolean;
  dry_run?: boolean;
  cnpj: string;
  tenant_id: string;
  sessions_scanned: number;
  sold_items_scanned: number;
  created_count: number;
  updated_count: number;
  products: CashProductCatalogRow[];
}

export interface CashProductsListResponse extends CashErpApiSourceMeta {
  ok: boolean;
  cnpj: string;
  tenant_id: string;
  total_count: number;
  products: CashProductCatalogRow[];
  mappings: CashSupplierProductMappingRow[];
  stats: {
    total_products?: number;
    fractional_count?: number;
    low_stock_count?: number;
    mappings_count?: number;
    [key: string]: unknown;
  };
}

export interface CashProductMappingRequest {
  cnpj: string;
  nfe_item_id: string;
  catalog_product_id?: string;
  conversion_factor?: number;
  ignore?: boolean;
  create_product?: {
    name: string;
    item_type?: CashProductItemType;
    category?: string | null;
    base_unit: CashCatalogUnit;
    allow_fractional?: boolean;
    min_stock_qty?: number;
    max_stock_qty?: number;
    sale_price_cents?: number;
  };
}

export interface CashProductMappingResponse {
  ok: boolean;
  action?: string;
  cnpj: string;
  tenant_id: string;
  product?: CashProductCatalogRow | null;
  rule?: CashSupplierProductMappingRow | null;
  resolved_items_count: number;
  movements_created: number;
  resolved_item_ids: string[];
}

export interface CashInventoryAnomaly {
  rowIndex?: number;
  code: string;
  severity: 'critical' | 'warning' | 'info' | (string & {});
  itemName?: string;
  unit?: string;
  unitPriceCents?: number;
  impactCents?: number;
  excludeFromAdjustedCmv?: boolean;
  message: string;
  snapshot_id?: string;
  file_name?: string;
  fileName?: string;
  snapshot_type?: string;
  reportType?: string;
  [key: string]: unknown;
}

export interface CashInventoryItemRow {
  rowIndex?: number;
  itemType?: string;
  name?: string;
  normalizedName?: string;
  category?: string;
  unit?: string;
  rawUnit?: string;
  unitPriceCents?: number;
  supplierName?: string;
  initialQty?: number;
  initialValueCents?: number;
  purchasesQty?: number;
  purchasesValueCents?: number;
  finalQty?: number;
  finalValueCents?: number;
  itemCmvCents?: number;
  netQtyDelta?: number;
  buyQty?: number;
  stockValueCents?: number;
  countedQty?: number;
  previousCountQty?: number;
  minStockQty?: number;
  maxStockQty?: number;
  diffQty?: number;
  isOutlier?: boolean;
  excludeFromAdjustedCmv?: boolean;
  anomalyReasons?: string[];
  [key: string]: unknown;
}

export interface CashInventorySnapshotRow {
  id: string;
  tenant_id: string;
  period_start: string | null;
  period_end: string | null;
  reference_date: string | null;
  snapshot_type: string;
  file_name: string | null;
  file_hash: string;
  cmv_gross_cents: number;
  cmv_adjusted_cents: number;
  revenue_cents: number;
  cmv_percent: number;
  anomalies_count: number;
  anomalies: CashInventoryAnomaly[];
  items: CashInventoryItemRow[];
  summary: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
}

export interface CashInventorySummaryBlock {
  snapshot_id?: string;
  snapshot_type?: string;
  reference_date?: string | null;
  cmv_gross_cents?: number;
  cmv_adjusted_cents?: number;
  revenue_cents?: number;
  cmv_percent?: number;
  anomalies_count?: number;
  cmvGrossCents?: number;
  cmvAdjustedCents?: number;
  cmvUsedCents?: number;
  revenueCents?: number;
  cmvPercent?: number;
  cmvPercentGross?: number;
  cmvPercentAdjusted?: number;
  grossMarginCents?: number;
  grossMarginPercent?: number;
  excludedOutliersCount?: number;
  anomaliesCount?: number;
  criticalAnomaliesCount?: number;
  status?: string;
  [key: string]: unknown;
}

export interface CashInventoryIngestResponse {
  ok: boolean;
  dry_run: boolean;
  cnpj: string;
  tenant_id: string;
  created_count: number;
  duplicates_skipped: number;
  snapshots: CashInventorySnapshotRow[];
  duplicates: Array<{ fileName?: string; file_hash?: string; existing_snapshot_id?: string | null; reason?: string }>;
  latest_cmv: CashInventorySummaryBlock | null;
  anomalies: CashInventoryAnomaly[];
  files: Array<{
    fileName: string;
    status: string;
    snapshot_id?: string;
    reportType?: string;
    items_count?: number;
    anomalies_count?: number;
    file_hash?: string;
    errorMessage?: string;
  }>;
}

export interface CashInventoryListResponse extends CashErpApiSourceMeta {
  ok: boolean;
  cnpj: string;
  tenant_id: string;
  snapshots: CashInventorySnapshotRow[];
  latest_cmv: CashInventorySummaryBlock | null;
  anomalies: CashInventoryAnomaly[];
}

export interface HrAccountingDocumentRow {
  id: string;
  tenant_id: string;
  doc_type: string;
  competence: string | null;
  due_date: string | null;
  cnpj: string | null;
  document_number: string | null;
  identifier_code: string | null;
  total_cents: number;
  workers_count: number;
  file_name: string | null;
  content_hash: string;
  parsed_payload?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
}

export interface HrEmployeeMovementRow {
  id: string;
  tenant_id: string;
  employee_id: string;
  document_id: string | null;
  competence: string | null;
  movement_type: string;
  description: string | null;
  code: string | null;
  reference_hours: number;
  earnings_cents: number;
  discounts_cents: number;
  net_cents: number;
  fgts_cents: number;
  inss_base_cents: number;
  irrf_base_cents: number;
  source_origin: string;
  occurred_on: string | null;
  metadata?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
}

export interface HrEmployeeDossierSummary {
  earnings_cents: number;
  discounts_cents: number;
  net_cents: number;
  fgts_cents: number;
  overtime_hours: number;
  overtime_cents: number;
  absences_count: number;
  vales_cents: number;
  vacation_cents: number;
  thirteenth_cents: number;
  movements_count: number;
}

export interface HrEmployeeRow {
  id: string;
  tenant_id: string;
  employee_code: string | null;
  full_name: string;
  normalized_name: string;
  cpf: string | null;
  cbo: string | null;
  role_title: string | null;
  department: string | null;
  admission_date: string | null;
  base_salary_cents: number;
  pdv_aliases: string[];
  status: string;
  metadata?: Record<string, unknown>;
  summary?: HrEmployeeDossierSummary;
  movements?: HrEmployeeMovementRow[];
  created_at?: string;
  updated_at?: string;
}

export interface HrEmployeePatchPayload {
  employee_code?: string | null;
  full_name?: string;
  cpf?: string | null;
  cbo?: string | null;
  role_title?: string | null;
  department?: string | null;
  admission_date?: string | null;
  base_salary_cents?: number;
  pdv_aliases?: string[];
  status?: string;
  metadata?: Record<string, unknown>;
}

export interface CashAccountingIngestResponse {
  ok: boolean;
  dry_run: boolean;
  cnpj: string;
  tenant_id: string;
  created_count: number;
  duplicates_skipped: number;
  employees_synced: number;
  movements_created: number;
  documents: HrAccountingDocumentRow[];
  duplicates: Array<{
    fileName?: string;
    content_hash?: string;
    doc_type?: string;
    competence?: string;
    existing_document_id?: string | null;
    reason?: string;
  }>;
  files: Array<{
    fileName: string;
    document_id?: string;
    doc_type?: string;
    competence?: string;
    status: string;
    total_cents?: number;
    errorMessage?: string;
  }>;
}

export interface CashAccountingListResponse extends CashErpApiSourceMeta {
  ok: boolean;
  cnpj: string;
  tenant_id: string;
  documents: HrAccountingDocumentRow[];
  stats: {
    documents_count?: number;
    total_cents?: number;
    by_doc_type?: Record<string, number>;
    [key: string]: unknown;
  };
}

export interface CashEmployeesListResponse extends CashErpApiSourceMeta {
  ok: boolean;
  cnpj: string;
  tenant_id: string;
  competence: string | null;
  total_count: number;
  employees: HrEmployeeRow[];
}

export interface CmoCompositionBreakdown {
  salariesGrossCents: number;
  salariesNetCents: number;
  advancesCents: number;
  thirteenthGrossCents: number;
  thirteenthNetCents: number;
  fgtsGfdCents: number;
  fgtsFromPayslipsFallbackCents: number;
  effectiveFgtsCents: number;
  darfInssCents: number;
  darfIrrfCents: number;
  darfPatronalCents: number;
  darfTotalCents: number;
  darfAddedToCmoCents: number;
  pdvValesCents: number;
  overtimeCents: number;
  vacationCents: number;
  commissionsCents: number;
}

export interface CmoByEmployeeEntry {
  employeeId: string | null;
  employeeCode: string;
  fullName: string;
  roleTitle: string;
  cbo: string;
  grossEarningsCents: number;
  netEarningsCents: number;
  fgtsCents: number;
  inssWithheldCents: number;
  irrfWithheldCents: number;
  pdvValesCents: number;
  overtimeCents: number;
  vacationCents: number;
  commissionsCents: number;
  totalCostCents: number;
  sharePercent: number;
  sources: string[];
}

export interface CmoOverviewData {
  competence: string;
  revenueCents: number;
  totalCmoCents: number;
  cmoPercent: number;
  targetCmoPercent: number;
  variancePercent: number;
  status: 'on_target' | 'attention' | 'critical' | 'no_revenue' | (string & {});
  primeCostPercent: number;
  breakdown: CmoCompositionBreakdown;
  byEmployee: CmoByEmployeeEntry[];
  documentsIncluded: Array<{
    id: string;
    docType: string;
    competence: string;
    dueDate: string;
    totalCents: number;
    workersCount: number;
    fileName: string;
  }>;
  alerts: Array<{
    code: string;
    severity: 'info' | 'warning' | 'critical' | (string & {});
    message: string;
  }>;
}

export interface CashCmoResponse extends CashErpApiSourceMeta {
  ok: boolean;
  cnpj: string;
  tenant_id: string;
  tenant_name?: string;
  cmo_overview: CmoOverviewData;
  revenue_sources?: {
    sessions_count?: number;
    sessions_revenue_cents?: number;
    cmv_snapshot_id?: string | null;
    cmv_percent?: number;
    [key: string]: unknown;
  };
}
