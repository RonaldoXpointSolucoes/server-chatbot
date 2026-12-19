export type VolumeBoostMode = 'soft' | 'normal' | 'loud' | 'turbo';

export type SoundBusinessEventKey =
  | 'new_client_arrival'
  | 'active_chat_reply'
  | 'human_attention_urgent'
  | 'new_order_confirmed';

export interface EventSoundRule {
  enabled: boolean;
  sound_id: string;
  label: string;
  description: string;
}

export interface PersonalSoundProfile {
  version: number;
  master_sound_enabled: boolean;
  volume_boost_mode: VolumeBoostMode;
  volume_gain: number;
  only_when_unfocused_or_other_chat: boolean;
  event_sounds: Record<SoundBusinessEventKey, EventSoundRule>;
}

export const VOLUME_BOOST_PRESETS: Record<
  VolumeBoostMode,
  { id: VolumeBoostMode; label: string; shortLabel: string; gain: number }
>;

export const DEFAULT_PERSONAL_SOUND_PROFILE: PersonalSoundProfile;

export function normalizePersonalSoundProfile(raw?: Partial<PersonalSoundProfile> | null): PersonalSoundProfile;

export function classifyIncomingRealtimeSoundEvent(params: {
  isClient?: boolean;
  senderType?: string | null;
  textContent?: string | null;
  wasAbsentLocally?: boolean;
  prevConvStatus?: string | null;
  hadActiveClientMsgToday?: boolean;
  isAssignedToMe?: boolean;
  isMention?: boolean;
  isAiPaused?: boolean;
}): SoundBusinessEventKey | null;
