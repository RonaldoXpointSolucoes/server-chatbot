export interface PdvApiEndpoints {
  baseUrl: string;
  ingestUrl: string;
  dryRunUrl: string;
  byCnpjUrl: string;
  checklistUrl: string;
  healthUrl: string;
  nfeIngestUrl: string;
  nfeDryRunUrl: string;
  nfeByCnpjUrl: string;
  productsUrl: string;
  productsSyncUrl: string;
  productsMappingsUrl: string;
  inventoryIngestUrl: string;
  inventoryByCnpjUrl: string;
  accountingIngestUrl: string;
  accountingByCnpjUrl: string;
  employeesUrl: string;
  cmoUrl: string;
}

export interface PdvApiCodeSnippet {
  label: string;
  title: string;
  code: string;
}

export type PdvApiCodeSnippetsMap = Record<
  'curl' | 'csharp' | 'node' | 'python' | 'php',
  PdvApiCodeSnippet
>;

export function buildPdvApiEndpoints(
  baseServerUrl?: string,
  cnpjDigits?: string
): PdvApiEndpoints;

export function buildPdvApiCodeSnippets(params?: {
  baseServerUrl?: string;
  cnpj?: string;
  apiKey?: string;
  storeName?: string;
}): PdvApiCodeSnippetsMap;

export function buildPdvApiDeveloperMarkdownGuide(params?: {
  baseServerUrl?: string;
  cnpj?: string;
  storeName?: string;
  apiKey?: string;
}): string;

export function buildPostmanCollectionJson(params?: {
  baseServerUrl?: string;
  cnpj?: string;
  apiKey?: string;
  storeName?: string;
}): string;
