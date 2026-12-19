import { supabase } from './supabase';
import { playNotificationSound } from '../utils/AudioEngine';
import {
  PersonalSoundProfile,
  SoundBusinessEventKey,
  normalizePersonalSoundProfile
} from '../utils/personalSoundEvents';

export type NotificationEventType = 
  | 'new_message'          // Mensagem recebida em conversa do próprio operador
  | 'unassigned_message'   // Mensagem recebida em conversa não atribuída (fila da caixa)
  | 'new_ticket'           // Novo ticket/atendimento aberto
  | 'ticket_assigned'      // Ticket atribuído ao operador
  | 'incoming_call'        // Chamada de voz VoIP
  | 'mention';             // Menção ao operador

export interface EventTypePreferences {
  new_message: boolean;
  unassigned_message: boolean;
  new_ticket: boolean;
  ticket_assigned: boolean;
  incoming_call: boolean;
  mention: boolean;
}

export interface ChannelPreferences {
  sound_enabled: boolean;
  push_enabled: boolean;
  sound_id: string;
  personal_sound_profile?: PersonalSoundProfile;
}

export interface UserInboxNotificationPreference {
  id?: string;
  tenant_id: string;
  user_id: string;
  user_email?: string;
  instance_id: string;
  is_enabled: boolean;
  event_types: EventTypePreferences;
  channels: ChannelPreferences;
}

const DEFAULT_EVENT_TYPES: EventTypePreferences = {
  new_message: true,
  unassigned_message: true,
  new_ticket: true,
  ticket_assigned: true,
  incoming_call: true,
  mention: true
};

const DEFAULT_CHANNELS: ChannelPreferences = {
  sound_enabled: true,
  push_enabled: true,
  sound_id: 'default'
};

const PREF_CACHE_PREFIX = 'user_inbox_notif_prefs_v2';
const PERSONAL_SOUND_PREFIX = 'chatboot_personal_sound_v2';

type SoundProfileListener = (profile: PersonalSoundProfile) => void;
const soundProfileListeners = new Set<SoundProfileListener>();
let lastSoundPlayedAt = 0;

export function getCurrentUserIdentity() {
  if (typeof window === 'undefined') return { email: '', userId: '', scopeKey: 'anon' };
  const email = (localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email') || '').trim().toLowerCase();
  const userId = (localStorage.getItem('current_user_id') || sessionStorage.getItem('current_user_id') || email).trim();
  const scopeKey = (email || userId || 'anon').replace(/[^a-z0-9@._-]/gi, '_');
  return { email, userId, scopeKey };
}

function getScopedPrefCacheKey() {
  const { scopeKey } = getCurrentUserIdentity();
  return `${PREF_CACHE_PREFIX}_${scopeKey}`;
}

function getScopedPersonalSoundKey() {
  const { scopeKey } = getCurrentUserIdentity();
  return `${PERSONAL_SOUND_PREFIX}_${scopeKey}`;
}

export function subscribePersonalSoundProfile(listener: SoundProfileListener): () => void {
  soundProfileListeners.add(listener);
  return () => {
    soundProfileListeners.delete(listener);
  };
}

function notifyPersonalSoundListeners(profile: PersonalSoundProfile) {
  soundProfileListeners.forEach((fn) => {
    try {
      fn(profile);
    } catch (_) {}
  });
}

export function getPersonalSoundProfile(): PersonalSoundProfile {
  if (typeof window === 'undefined') return normalizePersonalSoundProfile(null);
  try {
    const key = getScopedPersonalSoundKey();
    const raw = localStorage.getItem(key) || sessionStorage.getItem(key);
    if (raw) {
      return normalizePersonalSoundProfile(JSON.parse(raw));
    }
    // Fallback: verifica se já veio salvo dentro do mapa de preferências por caixa deste usuário
    const inboxPrefs = getLocalNotificationPrefs();
    const firstKey = Object.keys(inboxPrefs)[0];
    if (firstKey && inboxPrefs[firstKey]?.channels?.personal_sound_profile) {
      return normalizePersonalSoundProfile(inboxPrefs[firstKey].channels.personal_sound_profile);
    }
  } catch (_) {}
  return normalizePersonalSoundProfile(null);
}

function persistPersonalSoundLocally(profile: PersonalSoundProfile) {
  if (typeof window === 'undefined') return;
  try {
    const normalized = normalizePersonalSoundProfile(profile);
    const key = getScopedPersonalSoundKey();
    const str = JSON.stringify(normalized);
    localStorage.setItem(key, str);
    sessionStorage.setItem(key, str);
    notifyPersonalSoundListeners(normalized);
  } catch (_) {}
}

/**
 * Salva a configuração sonora exclusiva do usuário logado (isolada por login/e-mail e sincronizada
 * na nuvem via `supabase.auth.updateUser` + `user_inbox_notification_preferences` do próprio usuário).
 */
export async function savePersonalSoundProfile(
  partialOrFullProfile: Partial<PersonalSoundProfile>,
  tenantId?: string | null
): Promise<PersonalSoundProfile> {
  const current = getPersonalSoundProfile();
  const merged = normalizePersonalSoundProfile({
    ...current,
    ...partialOrFullProfile,
    event_sounds: {
      ...current.event_sounds,
      ...(partialOrFullProfile.event_sounds || {})
    }
  });

  persistPersonalSoundLocally(merged);

  const identity = getCurrentUserIdentity();
  const activeTenantId =
    tenantId ||
    (typeof window !== 'undefined'
      ? localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')
      : null);

  // 1. Sincroniza no user_metadata da conta Supabase Auth do usuário logado (isolamento global por login)
  try {
    const { data: sessionRes } = await supabase.auth.getSession();
    if (sessionRes?.session?.user) {
      supabase.auth
        .updateUser({
          data: {
            personal_sound_profile: merged
          }
        })
        .catch(() => {});
    }
  } catch (_) {}

  // 2. Sincroniza também nas linhas de preferências pessoais do usuário no tenant ativo
  try {
    if (activeTenantId && (identity.email || identity.userId)) {
      const currentMap = getLocalNotificationPrefs();
      let instanceIds = Object.keys(currentMap);
      if (instanceIds.length === 0) {
        const { data: instRows } = await supabase
          .from('whatsapp_instances')
          .select('id')
          .eq('tenant_id', activeTenantId)
          .limit(20);
        instanceIds = (instRows || []).map((r: any) => r.id).filter(Boolean);
      }

      for (const instId of instanceIds) {
        const existing = currentMap[instId] || {
          tenant_id: activeTenantId,
          user_id: identity.userId || identity.email,
          user_email: identity.email || identity.userId,
          instance_id: instId,
          is_enabled: true,
          event_types: { ...DEFAULT_EVENT_TYPES },
          channels: { ...DEFAULT_CHANNELS }
        };
        const updatedRow: UserInboxNotificationPreference = {
          ...existing,
          channels: {
            ...existing.channels,
            sound_enabled: merged.master_sound_enabled,
            sound_id: merged.event_sounds.active_chat_reply.sound_id,
            personal_sound_profile: merged
          }
        };
        currentMap[instId] = updatedRow;
        await safeUpsertPreference({
          tenant_id: activeTenantId,
          user_id: identity.userId || identity.email,
          user_email: identity.email || identity.userId,
          instance_id: instId,
          is_enabled: updatedRow.is_enabled,
          event_types: updatedRow.event_types,
          channels: updatedRow.channels,
          updated_at: new Date().toISOString()
        });
      }
      saveLocalNotificationPrefs(currentMap);
    }
  } catch (err) {
    console.warn('[NotificationPreferences] Aviso ao sincronizar perfil sonoro pessoal no banco:', err);
  }

  return merged;
}

/**
 * Hidrata na inicialização do app as preferências sonoras exclusivas do usuário logado.
 */
export async function hydratePersonalSoundProfileFromCloud(tenantId?: string | null): Promise<PersonalSoundProfile> {
  const identity = getCurrentUserIdentity();
  const key = getScopedPersonalSoundKey();
  const hasLocalSaved = typeof window !== 'undefined' && Boolean(localStorage.getItem(key));

  try {
    if (tenantId && (identity.email || identity.userId)) {
      const prefsMap = await fetchUserInboxNotificationPreferences(tenantId, identity.userId, identity.email);
      const firstWithProfile = Object.values(prefsMap).find((p) => p?.channels?.personal_sound_profile);
      if (firstWithProfile?.channels?.personal_sound_profile) {
        const cloudProf = normalizePersonalSoundProfile(firstWithProfile.channels.personal_sound_profile);
        if (!hasLocalSaved) {
          persistPersonalSoundLocally(cloudProf);
          return cloudProf;
        }
      }
    }

    const { data: sessionRes } = await supabase.auth.getSession();
    const metaProf = sessionRes?.session?.user?.user_metadata?.personal_sound_profile;
    if (metaProf && !hasLocalSaved) {
      const normalizedMeta = normalizePersonalSoundProfile(metaProf);
      persistPersonalSoundLocally(normalizedMeta);
      return normalizedMeta;
    }
  } catch (_) {}

  return getPersonalSoundProfile();
}

/**
 * Dispara o sinal sonoro pessoal do usuário logado para um evento de negócio específico,
 * respeitando silenciamento pessoal, silenciamento por caixa, foco da janela e ganho extra (Boost).
 */
export function playSoundForBusinessEvent(
  eventKey: SoundBusinessEventKey,
  options: {
    instanceId?: string | null;
    isCurrentActiveFocusedChat?: boolean;
  } = {}
): boolean {
  const profile = getPersonalSoundProfile();
  if (!profile.master_sound_enabled) return false;

  if (profile.only_when_unfocused_or_other_chat && options.isCurrentActiveFocusedChat) {
    return false;
  }

  // Respeita silenciamento individual da caixa de entrada para este usuário
  if (options.instanceId) {
    const currentMap = getLocalNotificationPrefs();
    const instPref = currentMap[options.instanceId];
    if (instPref && instPref.is_enabled === false) return false;
  }

  const rule = profile.event_sounds[eventKey];
  if (!rule || !rule.enabled) return false;

  // Cooldown anti-rajada (320ms) para evitar sobreposição estridente quando chegam 3 mensagens no mesmo segundo
  const now = Date.now();
  if (now - lastSoundPlayedAt < 320 && eventKey !== 'human_attention_urgent') {
    return false;
  }
  lastSoundPlayedAt = now;

  playNotificationSound(rule.sound_id, profile.volume_gain);
  return true;
}

export function getLocalNotificationPrefs(): Record<string, UserInboxNotificationPreference> {
  if (typeof window === 'undefined') return {};
  try {
    const scopedKey = getScopedPrefCacheKey();
    const raw = localStorage.getItem(scopedKey) || sessionStorage.getItem(scopedKey);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return {};
}

export function saveLocalNotificationPrefs(prefsMap: Record<string, UserInboxNotificationPreference>) {
  if (typeof window === 'undefined') return;
  try {
    const scopedKey = getScopedPrefCacheKey();
    const str = JSON.stringify(prefsMap);
    localStorage.setItem(scopedKey, str);
    sessionStorage.setItem(scopedKey, str);
  } catch (e) {}
}

export async function fetchUserInboxNotificationPreferences(
  tenantId: string, 
  userId?: string | null, 
  userEmail?: string | null
): Promise<Record<string, UserInboxNotificationPreference>> {
  if (!tenantId) return getLocalNotificationPrefs();

  const identity = getCurrentUserIdentity();
  const email = (userEmail || identity.email).trim().toLowerCase();
  const uid = (userId || identity.userId || email).trim();

  if (!email && !uid) return getLocalNotificationPrefs();

  try {
    let query = supabase
      .from('user_inbox_notification_preferences')
      .select('*')
      .eq('tenant_id', tenantId);

    if (email && uid && uid !== email) {
      query = query.or(`user_email.eq.${email},user_id.eq.${uid},user_id.eq.${email}`);
    } else if (email) {
      query = query.or(`user_email.eq.${email},user_id.eq.${email}`);
    } else {
      query = query.eq('user_id', uid);
    }

    const { data, error } = await query;

    if (!error && data) {
      const prefsMap: Record<string, UserInboxNotificationPreference> = {};
      data.forEach((item: any) => {
        prefsMap[item.instance_id] = {
          id: item.id,
          tenant_id: item.tenant_id,
          user_id: item.user_id || item.user_email,
          user_email: item.user_email || item.user_id,
          instance_id: item.instance_id,
          is_enabled: item.is_enabled ?? true,
          event_types: { ...DEFAULT_EVENT_TYPES, ...(item.event_types || {}) },
          channels: { ...DEFAULT_CHANNELS, ...(item.channels || {}) }
        };
      });
      saveLocalNotificationPrefs(prefsMap);
      return prefsMap;
    }
  } catch (e) {
    console.error('[NotificationPreferences] Erro ao buscar preferências do banco:', e);
  }

  return getLocalNotificationPrefs();
}

async function safeUpsertPreference(payload: {
  tenant_id: string;
  user_id: string;
  user_email: string;
  instance_id: string;
  is_enabled: boolean;
  event_types: any;
  channels: any;
  updated_at: string;
}) {
  if (!payload.tenant_id || (!payload.user_email && !payload.user_id) || !payload.instance_id) return;

  const { error: err1 } = await supabase
    .from('user_inbox_notification_preferences')
    .upsert(payload, { onConflict: 'tenant_id,user_email,instance_id' });

  if (!err1) return;

  const { error: err2 } = await supabase
    .from('user_inbox_notification_preferences')
    .upsert(payload, { onConflict: 'tenant_id,user_id,instance_id' });

  if (!err2) return;

  await supabase
    .from('user_inbox_notification_preferences')
    .update({
      user_email: payload.user_email,
      user_id: payload.user_id,
      is_enabled: payload.is_enabled,
      event_types: payload.event_types,
      channels: payload.channels,
      updated_at: payload.updated_at
    })
    .eq('tenant_id', payload.tenant_id)
    .eq('instance_id', payload.instance_id)
    .or(`user_email.eq.${payload.user_email},user_id.eq.${payload.user_id}`);
}

export async function toggleInboxNotification(
  tenantId: string,
  userId: string,
  instanceId: string,
  isEnabled: boolean,
  userEmail?: string
): Promise<UserInboxNotificationPreference> {
  const identity = getCurrentUserIdentity();
  const email = (userEmail || identity.email).trim().toLowerCase();
  const uid = (userId || identity.userId || email).trim();

  const currentMap = getLocalNotificationPrefs();
  const existing = currentMap[instanceId] || {
    tenant_id: tenantId,
    user_id: uid,
    user_email: email || uid,
    instance_id: instanceId,
    is_enabled: true,
    event_types: { ...DEFAULT_EVENT_TYPES },
    channels: { ...DEFAULT_CHANNELS, personal_sound_profile: getPersonalSoundProfile() }
  };

  const updated: UserInboxNotificationPreference = {
    ...existing,
    is_enabled: isEnabled
  };

  currentMap[instanceId] = updated;
  saveLocalNotificationPrefs(currentMap);

  try {
    if (tenantId && (email || uid)) {
      await safeUpsertPreference({
        tenant_id: tenantId,
        user_id: uid,
        user_email: email || uid,
        instance_id: instanceId,
        is_enabled: isEnabled,
        event_types: updated.event_types,
        channels: updated.channels,
        updated_at: new Date().toISOString()
      });
    }
  } catch (e) {
    console.error('[NotificationPreferences] Erro ao salvar toggle no Supabase:', e);
  }

  return updated;
}

export async function updateInboxEventTypePreference(
  tenantId: string,
  userId: string,
  instanceId: string,
  eventType: NotificationEventType,
  isEnabled: boolean,
  userEmail?: string
): Promise<UserInboxNotificationPreference> {
  const identity = getCurrentUserIdentity();
  const email = (userEmail || identity.email).trim().toLowerCase();
  const uid = (userId || identity.userId || email).trim();

  const currentMap = getLocalNotificationPrefs();
  const existing = currentMap[instanceId] || {
    tenant_id: tenantId,
    user_id: uid,
    user_email: email || uid,
    instance_id: instanceId,
    is_enabled: true,
    event_types: { ...DEFAULT_EVENT_TYPES },
    channels: { ...DEFAULT_CHANNELS, personal_sound_profile: getPersonalSoundProfile() }
  };

  const updated: UserInboxNotificationPreference = {
    ...existing,
    event_types: {
      ...existing.event_types,
      [eventType]: isEnabled
    }
  };

  currentMap[instanceId] = updated;
  saveLocalNotificationPrefs(currentMap);

  try {
    if (tenantId && (email || uid)) {
      await safeUpsertPreference({
        tenant_id: tenantId,
        user_id: uid,
        user_email: email || uid,
        instance_id: instanceId,
        is_enabled: updated.is_enabled,
        event_types: updated.event_types,
        channels: updated.channels,
        updated_at: new Date().toISOString()
      });
    }
  } catch (e) {
    console.error('[NotificationPreferences] Erro ao salvar preferência de evento:', e);
  }

  return updated;
}

export function shouldNotifyForEvent(
  instanceId: string | null | undefined,
  eventType: NotificationEventType,
  channel: 'sound' | 'push' = 'sound'
): boolean {
  if (channel === 'sound') {
    const profile = getPersonalSoundProfile();
    if (!profile.master_sound_enabled) return false;
  }

  if (!instanceId) return true;

  const currentMap = getLocalNotificationPrefs();
  const pref = currentMap[instanceId];

  if (!pref) return true;
  if (pref.is_enabled === false) return false;
  if (pref.event_types && pref.event_types[eventType] === false) return false;
  if (channel === 'sound' && pref.channels && pref.channels.sound_enabled === false) return false;
  if (channel === 'push' && pref.channels && pref.channels.push_enabled === false) return false;

  return true;
}
