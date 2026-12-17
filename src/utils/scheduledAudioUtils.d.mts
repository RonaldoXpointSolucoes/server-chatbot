export interface ScheduleModalSessionParams {
  isOpen: boolean;
  editingItemId?: string | null;
}

export interface ScheduledMediaSpec {
  url: string;
  type: string;
  name?: string | null;
}

export interface ScheduledSubmissionParams {
  tenantId: string;
  instanceId?: string | null;
  instanceName?: string | null;
  conversationId: string;
  contactId: string;
  contactName: string;
  contactPhone: string;
  chatJid: string;
  messageText?: string;
  media?: ScheduledMediaSpec | null;
  scheduledAtIso: string;
  businessHoursOnly?: boolean;
  createdBy?: string;
  appointmentId?: string | null;
  isEditing?: boolean;
  nowIso?: string;
}

export function computeScheduleModalSessionKey(params?: ScheduleModalSessionParams): string | null;
export function shouldInitializeScheduleModalSession(prevSessionKey: string | null, nextSessionKey: string | null): boolean;
export function formatAudioDurationMmSs(totalSeconds?: number): string;
export function isPttVoiceSchedule(params?: { mediaType?: string | null; mediaName?: string | null; mediaUrl?: string | null }): boolean;
export function formatScheduledItemPreview(item?: {
  message_text?: string | null;
  media_type?: string | null;
  media_name?: string | null;
  media_url?: string | null;
}): string;
export function buildScheduledSubmissionPayloads(params: ScheduledSubmissionParams): Array<Record<string, any>>;
export function computeOggCrc32(pageBytes: Uint8Array): number;
export function opusPacketGetNumSamples(packet: Uint8Array): number;
export function remuxWebmOpusToOgg(webmInput: Uint8Array | ArrayBuffer): Uint8Array;
export function encodeMonoPcmToWav(float32Samples: Float32Array, sampleRate?: number): Uint8Array;
