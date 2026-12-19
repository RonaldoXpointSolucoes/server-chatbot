import React, { useEffect, useState, useRef } from 'react';
import { Volume2, VolumeX, Play, Zap, Sparkles, Sliders, UserCheck } from 'lucide-react';
import { NOTIFICATION_SOUNDS, playNotificationSound } from '../utils/AudioEngine';
import {
  PersonalSoundProfile,
  SoundBusinessEventKey,
  VolumeBoostMode,
  VOLUME_BOOST_PRESETS
} from '../utils/personalSoundEvents';
import {
  getCurrentUserIdentity,
  getPersonalSoundProfile,
  savePersonalSoundProfile,
  subscribePersonalSoundProfile
} from '../services/notificationPreferences';

const EVENT_ORDER: Array<{
  key: SoundBusinessEventKey;
  emoji: string;
  accent: string;
}> = [
  { key: 'new_client_arrival', emoji: '🆕', accent: 'text-emerald-400 bg-emerald-500/15 border-emerald-500/30' },
  { key: 'active_chat_reply', emoji: '💬', accent: 'text-sky-400 bg-sky-500/15 border-sky-500/30' },
  { key: 'human_attention_urgent', emoji: '🚨', accent: 'text-amber-400 bg-amber-500/15 border-amber-500/30' },
  { key: 'new_order_confirmed', emoji: '🧾', accent: 'text-violet-400 bg-violet-500/15 border-violet-500/30' }
];

interface PersonalSoundSettingsCardProps {
  tenantId?: string | null;
  compact?: boolean;
  onOpenFullModal?: () => void;
}

export const PersonalSoundSettingsCard: React.FC<PersonalSoundSettingsCardProps> = ({
  tenantId,
  compact = false,
  onOpenFullModal
}) => {
  const [profile, setProfile] = useState<PersonalSoundProfile>(() => getPersonalSoundProfile());
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const identity = getCurrentUserIdentity();

  useEffect(() => {
    setProfile(getPersonalSoundProfile());
    return subscribePersonalSoundProfile((next) => setProfile(next));
  }, []);

  const triggerPreview = (soundId: string, gain: number, badgeKey: string) => {
    setPlayingKey(badgeKey);
    playNotificationSound(soundId, gain);
    setTimeout(() => {
      setPlayingKey((cur) => (cur === badgeKey ? null : cur));
    }, 650);
  };

  const handleToggleMaster = async () => {
    const nextEnabled = !profile.master_sound_enabled;
    const updated = await savePersonalSoundProfile({ master_sound_enabled: nextEnabled }, tenantId);
    if (nextEnabled) {
      triggerPreview(updated.event_sounds.new_client_arrival.sound_id, updated.volume_gain, 'master');
    }
  };

  const handleSelectBoostMode = async (mode: VolumeBoostMode) => {
    const preset = VOLUME_BOOST_PRESETS[mode];
    const updated = await savePersonalSoundProfile(
      {
        master_sound_enabled: true,
        volume_boost_mode: mode,
        volume_gain: preset.gain
      },
      tenantId
    );
    triggerPreview(updated.event_sounds.new_client_arrival.sound_id, preset.gain, `boost_${mode}`);
  };

  const handleSliderGainChange = async (rawPercent: number) => {
    const gain = Number((rawPercent / 100).toFixed(2));
    let mode: VolumeBoostMode = 'normal';
    if (gain <= 0.65) mode = 'soft';
    else if (gain <= 1.25) mode = 'normal';
    else if (gain <= 2.05) mode = 'loud';
    else mode = 'turbo';

    await savePersonalSoundProfile(
      {
        master_sound_enabled: true,
        volume_boost_mode: mode,
        volume_gain: gain
      },
      tenantId
    );
  };

  const handleToggleBackgroundOnly = async () => {
    await savePersonalSoundProfile(
      {
        only_when_unfocused_or_other_chat: !profile.only_when_unfocused_or_other_chat
      },
      tenantId
    );
  };

  const handleToggleEvent = async (eventKey: SoundBusinessEventKey) => {
    const cur = profile.event_sounds[eventKey];
    const nextEnabled = !cur.enabled;
    const updated = await savePersonalSoundProfile(
      {
        event_sounds: {
          ...profile.event_sounds,
          [eventKey]: {
            ...cur,
            enabled: nextEnabled
          }
        }
      },
      tenantId
    );
    if (nextEnabled && updated.master_sound_enabled) {
      triggerPreview(cur.sound_id, updated.volume_gain, eventKey);
    }
  };

  const handleChangeEventSound = async (eventKey: SoundBusinessEventKey, soundId: string) => {
    const cur = profile.event_sounds[eventKey];
    const updated = await savePersonalSoundProfile(
      {
        event_sounds: {
          ...profile.event_sounds,
          [eventKey]: {
            ...cur,
            enabled: true,
            sound_id: soundId
          }
        }
      },
      tenantId
    );
    triggerPreview(soundId, updated.volume_gain, eventKey);
  };

  const gainPercent = Math.round((profile.volume_gain || 1) * 100);

  return (
    <div className="bg-[#1a252d] border border-[#2a3942] rounded-2xl p-3.5 space-y-3.5 text-white shadow-lg">
      {/* Cabeçalho com escopo exclusivo do login + Master Switch */}
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`p-2 rounded-xl border shrink-0 transition-colors ${
              profile.master_sound_enabled
                ? 'bg-[#00a884]/15 border-[#00a884]/35 text-[#00a884]'
                : 'bg-rose-500/10 border-rose-500/25 text-rose-400'
            }`}
          >
            {profile.master_sound_enabled ? <Volume2 size={17} /> : <VolumeX size={17} />}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-bold text-white">Avisos Sonoros Inteligentes</span>
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                <UserCheck size={10} /> Só no seu Login
              </span>
            </div>
            <p className="text-[10px] text-[#8696a0] truncate">
              {identity.email ? `Salvo para ${identity.email}` : 'Configuração individual deste operador'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleToggleMaster}
          className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all shrink-0 cursor-pointer ${
            profile.master_sound_enabled
              ? 'bg-[#00a884] text-white border-[#00a884] shadow-sm shadow-[#00a884]/25 hover:bg-[#008f6f]'
              : 'bg-[#111b21] text-[#8696a0] border-[#2a3942] hover:text-white'
          }`}
        >
          {profile.master_sound_enabled ? 'Som Ligado' : 'Silenciado'}
        </button>
      </div>

      {/* Potência / Ganho Extra (Boost) */}
      <div className={`space-y-2 transition-opacity ${profile.master_sound_enabled ? 'opacity-100' : 'opacity-45 pointer-events-none'}`}>
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold text-[#aebac1] flex items-center gap-1.5">
            <Zap size={12} className="text-amber-400" />
            Potência do Volume (Ganho Extra)
          </span>
          <span
            className={`text-[10px] font-extrabold px-2 py-0.5 rounded-md border ${
              gainPercent >= 200
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/35'
                : gainPercent > 110
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-[#111b21] text-[#8696a0] border-[#2a3942]'
            }`}
          >
            {gainPercent}%
          </span>
        </div>

        <div className="grid grid-cols-4 gap-1.5">
          {(['soft', 'normal', 'loud', 'turbo'] as VolumeBoostMode[]).map((mode) => {
            const p = VOLUME_BOOST_PRESETS[mode];
            const active = profile.volume_boost_mode === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => handleSelectBoostMode(mode)}
                className={`py-1.5 px-1.5 rounded-xl text-[10px] font-bold border transition-all cursor-pointer truncate ${
                  active
                    ? mode === 'turbo'
                      ? 'bg-amber-500/25 text-amber-200 border-amber-400 shadow-sm'
                      : 'bg-[#00a884]/25 text-[#00e5b3] border-[#00a884]'
                    : 'bg-[#111b21] text-[#8696a0] border-[#2a3942] hover:text-white hover:border-[#3b4f5c]'
                }`}
                title={p.label}
              >
                {p.shortLabel}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2.5 pt-0.5">
          <input
            type="range"
            min={25}
            max={250}
            step={5}
            value={gainPercent}
            onChange={(e) => handleSliderGainChange(Number(e.target.value))}
            onMouseUp={() =>
              triggerPreview(
                profile.event_sounds.new_client_arrival.sound_id,
                profile.volume_gain,
                'slider'
              )
            }
            onTouchEnd={() =>
              triggerPreview(
                profile.event_sounds.new_client_arrival.sound_id,
                profile.volume_gain,
                'slider'
              )
            }
            className="w-full accent-[#00a884] cursor-pointer h-1.5 bg-[#111b21] rounded-lg"
          />
        </div>

        {/* Opção de tocar somente quando em outra tela / outra conversa */}
        <label
          onClick={handleToggleBackgroundOnly}
          className="flex items-center justify-between gap-2 bg-[#111b21]/80 border border-[#2a3942] rounded-xl px-3 py-2 cursor-pointer select-none hover:border-[#00a884]/40 transition"
        >
          <span className="text-[11px] text-[#d1d7db]">
            Silenciar conversa que já está aberta em foco na tela
          </span>
          <div
            className={`w-8 h-4 rounded-full transition-colors relative shrink-0 ${
              profile.only_when_unfocused_or_other_chat ? 'bg-[#00a884]' : 'bg-[#2a3942]'
            }`}
          >
            <div
              className={`w-3 h-3 bg-white rounded-full absolute top-0.5 transition-transform ${
                profile.only_when_unfocused_or_other_chat ? 'right-0.5' : 'left-0.5'
              }`}
            />
          </div>
        </label>
      </div>

      {/* Sons Diferentes por Tipo de Evento */}
      <div className={`space-y-2 transition-opacity ${profile.master_sound_enabled ? 'opacity-100' : 'opacity-45 pointer-events-none'}`}>
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#8696a0] flex items-center gap-1">
            <Sparkles size={11} className="text-[#00a884]" />
            Sons Distintos por Tipo de Evento
          </span>
        </div>

        <div className="space-y-2">
          {EVENT_ORDER.map(({ key, emoji, accent }) => {
            const rule = profile.event_sounds[key];
            const isTesting = playingKey === key;
            return (
              <div
                key={key}
                className="bg-[#111b21] border border-[#2a3942] rounded-xl p-2.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`w-6 h-6 rounded-lg border flex items-center justify-center text-xs shrink-0 ${accent}`}>
                      {emoji}
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white truncate">{rule.label}</div>
                      {!compact && (
                        <div className="text-[10px] text-[#8696a0] truncate">{rule.description}</div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => triggerPreview(rule.sound_id, profile.volume_gain, key)}
                      className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border transition cursor-pointer ${
                        isTesting
                          ? 'bg-[#00a884]/30 text-white border-[#00a884]'
                          : 'bg-[#1a252d] text-[#00a884] border-[#00a884]/30 hover:bg-[#00a884]/15'
                      }`}
                      title="Ouvir este aviso no volume selecionado"
                    >
                      <Play size={10} />
                      <span>{isTesting ? 'Tocando' : 'Ouvir'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleToggleEvent(key)}
                      className={`w-8 h-4 rounded-full transition-colors relative shrink-0 cursor-pointer ${
                        rule.enabled ? 'bg-[#00a884]' : 'bg-[#2a3942]'
                      }`}
                      title={rule.enabled ? 'Ativado' : 'Desativado'}
                    >
                      <div
                        className={`w-3 h-3 bg-white rounded-full absolute top-0.5 transition-transform ${
                          rule.enabled ? 'right-0.5' : 'left-0.5'
                        }`}
                      />
                    </button>
                  </div>
                </div>

                {rule.enabled && (
                  <select
                    value={rule.sound_id}
                    onChange={(e) => handleChangeEventSound(key, e.target.value)}
                    className="w-full bg-[#1a252d] border border-[#2a3942] rounded-lg px-2.5 py-1.5 text-[11px] text-[#e9edef] focus:outline-none focus:border-[#00a884] cursor-pointer"
                  >
                    {NOTIFICATION_SOUNDS.map((snd) => (
                      <option key={snd.id} value={snd.id}>
                        {snd.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {compact && onOpenFullModal && (
        <button
          type="button"
          onClick={onOpenFullModal}
          className="w-full py-2 rounded-xl bg-[#111b21] hover:bg-[#233138] border border-[#2a3942] text-[11px] font-bold text-[#aebac1] hover:text-white flex items-center justify-center gap-1.5 transition cursor-pointer"
        >
          <Sliders size={12} />
          <span>Silenciar Caixas Específicas & Web Push</span>
        </button>
      )}
    </div>
  );
};

export const PersonalSoundQuickButton: React.FC<{
  tenantId?: string | null;
  onOpenFullNotifications?: () => void;
}> = ({ tenantId, onOpenFullNotifications }) => {
  const [profile, setProfile] = useState<PersonalSoundProfile>(() => getPersonalSoundProfile());
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setProfile(getPersonalSoundProfile());
    return subscribePersonalSoundProfile((next) => setProfile(next));
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  const isBoosted = profile.master_sound_enabled && profile.volume_gain > 1.15;
  const isTurbo = profile.master_sound_enabled && profile.volume_gain >= 2.1;

  return (
    <div className="relative" ref={wrapperRef}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        title={
          profile.master_sound_enabled
            ? `Avisos Sonoros do seu Login: Ligado (${Math.round(profile.volume_gain * 100)}%). Clique para ajustar volume/sons ou silenciar.`
            : 'Avisos Sonoros do seu Login: Silenciado. Clique para ativar.'
        }
        className={`relative p-1.5 rounded-full transition-all cursor-pointer flex items-center justify-center ${
          !profile.master_sound_enabled
            ? 'text-rose-400 bg-rose-500/10 hover:bg-rose-500/20'
            : isTurbo
              ? 'text-amber-400 bg-amber-500/15 hover:bg-amber-500/25 ring-1 ring-amber-400/40'
              : isBoosted
                ? 'text-emerald-400 bg-emerald-500/10 hover:bg-emerald-500/20'
                : 'text-[#54656f] dark:text-[#aebac1] hover:bg-black/5 dark:hover:bg-white/5'
        }`}
      >
        {profile.master_sound_enabled ? <Volume2 size={18} /> : <VolumeX size={18} />}
        {isBoosted && (
          <span
            className={`absolute -top-0.5 -right-0.5 text-[8px] font-black px-1 rounded-full leading-tight ${
              isTurbo ? 'bg-amber-500 text-black' : 'bg-emerald-500 text-black'
            }`}
          >
            {isTurbo ? 'MAX' : '+'}
          </span>
        )}
      </button>

      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute right-0 top-11 w-[340px] sm:w-[370px] max-h-[82vh] overflow-y-auto styled-scrollbar z-[90] animate-in fade-in zoom-in-95 duration-150 shadow-2xl rounded-2xl"
        >
          <PersonalSoundSettingsCard
            tenantId={tenantId}
            compact
            onOpenFullModal={() => {
              setOpen(false);
              onOpenFullNotifications?.();
            }}
          />
        </div>
      )}
    </div>
  );
};
