export const AI_STEERING_STORAGE_BUCKET: 'chat_media';
export const MAX_AI_STEERING_ATTACHMENTS: 5;
export const INLINE_BASE64_MAX_BYTES: number;

export type SteeringMediaCategory = 'audio' | 'image' | 'video' | 'document';
export type SteeringAudioReusePolicy = 'auto' | 'force_approve' | 'text_only';

export function normalizeSteeringMimeType(
  rawMime?: string | null,
  fileName?: string | null,
  mediaTypeHint?: string | null
): string;

export function inferSteeringMediaCategory(
  fileOrMeta?: {
    type?: string | null;
    mimeType?: string | null;
    name?: string | null;
    fileName?: string | null;
    mediaType?: string | null;
  } | Blob | File | null,
  mediaTypeHint?: string | null
): SteeringMediaCategory;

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
  maxInlineBase64Bytes?: number;
  nowMs?: number;
}): Promise<AiSteeringMediaUploadResult>;

export interface SteeringShelfItem {
  id: string;
  file: File | Blob;
  fileName: string;
  size: number;
  mediaType: SteeringMediaCategory;
  mimeType: string;
  previewUrl: string | null;
  slot: 'voice' | 'visual';
}

export interface DecoupledSteeringShelfState {
  voice: SteeringShelfItem | null;
  visuals: SteeringShelfItem[];
}

export function createDecoupledSteeringShelfState(): DecoupledSteeringShelfState;

export function listAllSteeringShelfItems(
  state?: DecoupledSteeringShelfState | null
): SteeringShelfItem[];

export function setSteeringShelfVoiceTrack(
  state: DecoupledSteeringShelfState,
  audioFile: File | Blob | null,
  opts?: {
    urlApi?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>;
    id?: string;
  }
): DecoupledSteeringShelfState;

export function clearSteeringShelfVoiceTrack(
  state: DecoupledSteeringShelfState,
  opts?: {
    urlApi?: Pick<typeof URL, 'revokeObjectURL'>;
  }
): DecoupledSteeringShelfState;

export function appendSteeringShelfVisualFiles(
  state: DecoupledSteeringShelfState,
  files: Array<File | Blob> | FileList,
  opts?: {
    urlApi?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>;
    maxAttachments?: number;
    explicitMediaType?: string;
  }
): {
  nextState: DecoupledSteeringShelfState;
  addedCount: number;
  skippedOverflowCount: number;
};

export function removeSteeringShelfVisualItem(
  state: DecoupledSteeringShelfState,
  itemId: string,
  opts?: {
    urlApi?: Pick<typeof URL, 'revokeObjectURL'>;
  }
): DecoupledSteeringShelfState;

export function clearAllSteeringShelfItems(
  state: DecoupledSteeringShelfState,
  opts?: {
    urlApi?: Pick<typeof URL, 'revokeObjectURL'>;
  }
): DecoupledSteeringShelfState;

export interface UploadedSteeringAttachmentPayload {
  mediaUrl: string | null;
  mediaBase64: string | null;
  mediaMimeType: string | null;
  mediaType: SteeringMediaCategory;
  fileName: string;
  size: number;
  tier: string;
}

export interface PersistedNoteAttachmentMetadata {
  mediaUrl: string | null;
  mediaMimeType: string | null;
  mediaType: SteeringMediaCategory;
  fileName: string;
  size: number;
}

export interface AiSteeringBatchUploadResult {
  ok: boolean;
  results: Array<AiSteeringMediaUploadResult & {
    mediaType: SteeringMediaCategory;
    fileName: string;
    size: number;
  }>;
  attachments: UploadedSteeringAttachmentPayload[];
  noteAttachmentsMetadata: PersistedNoteAttachmentMetadata[];
  primary: {
    mediaUrl: string | null;
    mediaBase64: string | null;
    mediaMimeType: string | null;
    mediaType: SteeringMediaCategory | null;
    fileName: string | null;
    size: number | null;
  };
  primaryPublicAttachment: UploadedSteeringAttachmentPayload | null;
  failedItems: Array<{
    fileName: string;
    errors: string[];
  }>;
}

export function uploadMultipleSteeringMediaFiles(params: {
  items: Array<File | Blob | SteeringShelfItem>;
  chatId?: string | null;
  tenantId?: string | null;
  mode?: 'ai_steering' | 'internal_note' | string;
  primaryClient?: any;
  fallbackClient?: any;
  bucket?: string;
  maxAttachments?: number;
  maxInlineBase64Bytes?: number;
  nowMs?: number;
}): Promise<AiSteeringBatchUploadResult>;

export interface NormalizedKnowledgeLearningDisplay {
  learned: true;
  problemTitle: string;
  problemScore: number | null;
  audioScore: number | null;
  audioApproved: boolean;
  audioReason: string;
  stepsText: string;
  badgeKind: 'reusable_audio_approved' | 'internal_audio_to_steps' | 'text_steps_only';
}

export function normalizeKnowledgeLearningForDisplay(
  rawKl: any
): NormalizedKnowledgeLearningDisplay | null;
