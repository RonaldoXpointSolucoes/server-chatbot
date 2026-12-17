export type InventoryExcelReportType = 'inventory_cmv' | 'purchase_list' | 'unknown';

export interface InventoryAnomaly {
  rowIndex: number;
  code: string;
  severity: 'critical' | 'warning' | 'info';
  itemName: string;
  unit: string;
  unitPriceCents: number;
  impactCents: number;
  excludeFromAdjustedCmv: boolean;
  message: string;
}

export interface InventoryParsedItem {
  rowIndex: number;
  itemType: string;
  name: string;
  normalizedName: string;
  category: string;
  unit: string;
  rawUnit?: string;
  unitPriceCents: number;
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
  isOutlier: boolean;
  excludeFromAdjustedCmv: boolean;
  anomalyReasons: string[];
}

export interface InventoryParseResult {
  ok: boolean;
  errorMessage?: string;
  fileName?: string;
  sheetName?: string;
  reportType: InventoryExcelReportType;
  periodStart: string;
  periodEnd: string;
  referenceDate: string;
  summary: Record<string, number>;
  anomalies: InventoryAnomaly[];
  items: InventoryParsedItem[];
}

export interface PeriodCmvSummary {
  ok: boolean;
  periodStart: string;
  periodEnd: string;
  referenceDate: string;
  revenueCents: number;
  initialStockCents: number;
  purchasesCents: number;
  sheetPurchasesCents: number;
  nfePurchasesCents: number;
  finalStockCents: number;
  cmvGrossCents: number;
  cmvAdjustedCents: number;
  cmvUsedCents: number;
  cmvPercent: number;
  grossMarginCents: number;
  grossMarginPercent: number;
  useAdjusted: boolean;
  anomaliesCount: number;
  criticalAnomaliesCount: number;
  excludedOutliersCount: number;
  status: 'healthy' | 'attention' | 'critical' | 'distortion_detected' | 'no_revenue';
}

export function detectInventoryExcelType(rawMatrix: unknown[][], fileName?: string): InventoryExcelReportType;
export function parseInventoryExcelBuffer(buffer: Uint8Array | ArrayBuffer, fileName?: string): InventoryParseResult;
export function calculatePeriodCmvSummary(params?: {
  inventorySnapshot?: InventoryParseResult | Record<string, unknown> | null;
  nfePurchasesCents?: number;
  revenueCents?: number;
  useAdjusted?: boolean;
}): PeriodCmvSummary;
