export const AI_STEERING_STORAGE_BUCKET: 'chat_media';

export function normalizeSteeringMimeType(
  rawMime?: string | null,
  fileName?: string | null,
  mediaTypeHint?: string | null
): string;

export function sanitizeSteeringObjectSegment(rawSegment?: string | null): string;

export function buildSafeSteeringStoragePath(params?: {
  tenantId?: string | null;
  chatId?: string | null;
  fileName?: string | null;
  mimeType?: string | null;
  mode?: 'ai_steering' | 'internal_note' | string;
  nowMs?: number;
}): string;

export function revokeObjectPreviewUrl(
  previewUrl?: string | null,
  urlApi?: Pick<typeof URL, 'revokeObjectURL'>
): void;

export function createObjectPreviewUrl(
  file?: Blob | File | null,
  previousPreviewUrl?: string | null,
  urlApi?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>
): string | null;

export function formatAttachmentSizeLabel(bytes?: number | null): string;

export function blobToRawBase64(fileOrBlob?: Blob | File | null): Promise<string>;

export interface AiSteeringMediaUploadResult {
  ok: boolean;
  tier: 'supabase' | 'masterSupabase' | 'inline_base64' | 'none' | 'failed';
  bucket: string;
  filePath: string;
  publicUrl: string | null;
  mediaBase64: string | null;
  mediaMimeType: string | null;
  errors: string[];
}

export function uploadAiSteeringOrNoteMedia(params: {
  file: Blob | File | null;
  chatId?: string | null;
  tenantId?: string | null;
  mode?: 'ai_steering' | 'internal_note' | string;
  mediaTypeHint?: string | null;
  primaryClient?: any;
  fallbackClient?: any;
  bucket?: string;
  nowMs?: number;
}): Promise<AiSteeringMediaUploadResult>;
