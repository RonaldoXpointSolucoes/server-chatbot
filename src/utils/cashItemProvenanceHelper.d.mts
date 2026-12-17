export interface ItemReportProvenance {
  fileName: string;
  shortFileLabel: string;
  fileType: string;
  sourceFileId: string;
  rowNumber: number | null;
  rowBadgeText: string;
  uniqueDocRef: string;
  terminalCode: string;
  terminalNickname: string;
  terminalBadgeText: string;
  rawDateNotice: string;
  wrongPeriodFileWarning: string;
  financialDetailText: string;
}

export interface RawReportHighlightTarget {
  fileId: string;
  fileName: string;
  sourceRowIndex: number | null;
  referenceCode: string;
  nsu: string;
  idPdc: string;
  amountCents: number;
  timeStr: string;
  dateStr: string;
  rawDateStr: string;
  description: string;
  provenance: ItemReportProvenance;
}

export function describeItemReportProvenance(
  item: Record<string, unknown> | null | undefined,
  sessionReferenceDate?: string
): ItemReportProvenance;

export function resolveRawReportInspectionTarget(
  files: Array<Record<string, unknown>>,
  item: Record<string, unknown> | null | undefined,
  sessionReferenceDate?: string
): RawReportHighlightTarget | null;
