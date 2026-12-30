import type {
  HrCollaborator360,
  HrPayrollEntry,
  HrPayrollType,
  ParsedPayrollImportBatch
} from '../types/hrModule360.ts';

export interface PayrollFileInputDescriptor {
  fileName?: string;
  name?: string;
  sizeBytes?: number;
  buffer?: ArrayBuffer | Uint8Array | null;
  text?: string;
  pages?: string[];
  matrix?: unknown[][];
  rows?: Array<Record<string, unknown>>;
  competence?: string;
  payrollType?: HrPayrollType;
}

export interface ParsePayrollOptions {
  competence?: string;
  payrollType?: HrPayrollType;
  collaborators?: Array<Partial<HrCollaborator360> | Record<string, unknown>>;
}

export interface PdfTextExtractionResult {
  text: string;
  pages: string[];
  streamsDecoded: number;
  usedFlate: boolean;
  warnings: string[];
}

export interface DpSpreadsheetParseResult {
  entries: HrPayrollEntry[];
  competence: string;
  payrollType: HrPayrollType;
  totalInssPatronalCents: number;
  warnings: string[];
}

export function normalizeCpfDigits(raw: unknown): string;

export function detectCompetenceFromText(raw: unknown): string;

export function extractTextFromPdfBuffer(
  buffer: ArrayBuffer | Uint8Array
): Promise<PdfTextExtractionResult>;

export function parseDpPayrollSpreadsheetMatrix(
  matrix: unknown[][],
  options?: {
    fileName?: string;
    competence?: string;
    payrollType?: HrPayrollType;
  }
): DpSpreadsheetParseResult | null;

export function matchParsedEntriesToCollaborators(
  entries: HrPayrollEntry[],
  collaborators: Array<Partial<HrCollaborator360> | Record<string, unknown>>
): HrPayrollEntry[];

export function parsePayrollFileInput(
  input: File | Blob | PayrollFileInputDescriptor | string,
  options?: ParsePayrollOptions
): Promise<ParsedPayrollImportBatch>;

export function parsePayrollBatch(
  inputs: Array<File | Blob | PayrollFileInputDescriptor | string>,
  options?: ParsePayrollOptions
): Promise<ParsedPayrollImportBatch>;
