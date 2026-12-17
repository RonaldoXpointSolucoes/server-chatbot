export type CashUploadedFileGroup = 'bank' | 'pdv' | 'unknown';

export interface UploadedFileInstitutionMeta {
  group: CashUploadedFileGroup;
  badgeKind: 'ofx' | 'c6pay' | 'rede' | 'pdv' | 'unknown';
  bankLabel: string;
  acctLast4: string;
  typeShortLabel: string;
}

export interface DuplicateFileEvaluation<T = any> {
  isDuplicate: boolean;
  matchedExisting: T | null;
  reason: string;
  replacesExistingIds: string[];
}

export interface RejectedDuplicateInfo {
  fileName: string;
  duplicateOfFileName: string;
  reason: string;
}

export function normalizeUploadFileName(fileName?: string): string;
export function isBankOrAcquirerFileType(fileType?: string): boolean;
export function isPdvSystemFileType(fileType?: string): boolean;
export function getUploadedCashFileGroup(item: any): CashUploadedFileGroup;
export function getUploadedCashFileDisplayOrder(item: any): number;
export function sortUploadedCashFilesBankFirst<T>(files?: T[]): T[];
export function resolveUploadedFileInstitutionMeta(item: any): UploadedFileInstitutionMeta;
export function evaluateIncomingCashFileDuplicate<T>(
  existingFiles?: T[],
  incomingItem?: T
): DuplicateFileEvaluation<T>;
export function filterIncomingCashFilesAgainstExisting<T>(
  existingFiles?: T[],
  incomingItems?: T[]
): {
  nextFiles: T[];
  acceptedItems: T[];
  rejectedDuplicates: RejectedDuplicateInfo[];
  replacedCount: number;
};
export function sanitizeDuplicateUploadedCashFiles<T>(files?: T[]): {
  files: T[];
  removedDuplicates: RejectedDuplicateInfo[];
};
