import type { NfeParsedDocument, NfeParsedItem } from './cashNfeXmlParser.mjs';

export type CatalogStandardUnit =
  | 'UN'
  | 'CX'
  | 'DZ'
  | 'PCT'
  | 'LAT'
  | 'GAR'
  | 'FD'
  | 'KG'
  | 'GR'
  | 'LT'
  | 'ML'
  | string;

export interface CatalogProductRecord {
  id: string | null;
  tenantId: string | null;
  pdvCodes: string[];
  eanCodes: string[];
  name: string;
  normalizedName: string;
  itemType: string;
  category: string;
  baseUnit: CatalogStandardUnit;
  allowFractional: boolean;
  defaultSupplierCnpj: string;
  defaultSupplierName: string;
  minStockQty: number;
  maxStockQty: number;
  currentStockQty: number;
  lastCostCents: number;
  avgCostCents: number;
  salePriceCents: number;
  metadata: Record<string, unknown>;
}

export interface SupplierMappingRule {
  tenantId: string | null;
  supplierCnpj: string;
  supplierName: string;
  supplierItemCode: string;
  supplierEan: string;
  supplierDescription: string;
  supplierUnit: string;
  catalogProductId: string | null;
  catalogProductName: string;
  conversionFactor: number;
  targetUnit: string;
  confidence: number;
  sourceOrigin: string;
  isActive: boolean;
}

export interface MatchSuggestion {
  productId: string | null;
  productName: string;
  baseUnit: string;
  pdvCodes: string[];
  score: number;
  suggestedConversionFactor: number;
  unitHint: string;
  reason: string;
}

export interface MatchedNfeItem extends NfeParsedItem {
  matchStatus: 'auto_matched' | 'manual_pending';
  matchMethod: 'supplier_rule' | 'ean_exact' | 'name_exact' | 'name_similarity' | 'none';
  matchConfidence: number;
  matchedProductId: string | null;
  matchedProductName: string;
  conversionFactor: number;
  targetUnit: string;
  stockQtyDelta: number;
  unitCostInTargetCents: number;
  suggestions: MatchSuggestion[];
  mappingHint: string;
}

export interface NfeCatalogMatchResult {
  items: MatchedNfeItem[];
  stats: {
    total: number;
    autoMatched: number;
    manualPending: number;
  };
}

export function normalizeCatalogUnit(rawUnit: string): CatalogStandardUnit;
export function isFractionalUnit(unit: string): boolean;
export function normalizeProductNameForMatch(text: string): string;

export function seedCatalogFromPdvItems(
  soldItems: Array<Record<string, unknown>>,
  existingCatalog?: Array<Partial<CatalogProductRecord> & Record<string, unknown>>,
  options?: { tenantId?: string | null; itemType?: string }
): {
  catalog: CatalogProductRecord[];
  createdCount: number;
  updatedCount: number;
};

export function matchNfeItemsAgainstCatalog(params: {
  nfeDoc: NfeParsedDocument | { supplier?: { cnpj?: string }; supplierCnpj?: string; items?: Array<Record<string, unknown>> };
  catalogProducts?: Array<Partial<CatalogProductRecord> & Record<string, unknown>>;
  supplierMappings?: Array<Partial<SupplierMappingRule> & Record<string, unknown>>;
}): NfeCatalogMatchResult;

export function learnSupplierMappingRule(params: {
  tenantId?: string | null;
  supplierCnpj?: string;
  supplierName?: string;
  nfeItem?: Partial<NfeParsedItem> & Record<string, unknown>;
  catalogProduct?: Partial<CatalogProductRecord> & Record<string, unknown>;
  customConversionFactor?: number;
}): SupplierMappingRule;
