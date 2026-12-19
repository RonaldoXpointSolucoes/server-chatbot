import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Volume2, VolumeX, Play, Zap, Sparkles, Sliders, UserCheck, X, ChevronDown, Headphones } from 'lucide-react';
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
  {
    key: 'new_client_arrival',
    emoji: '🆕',
    accent: 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 dark:bg-emerald-500/15 border-emerald-500/25 dark:border-emerald-500/30'
  },
  {
    key: 'active_chat_reply',
    emoji: '💬',
    accent: 'text-sky-600 dark:text-sky-400 bg-sky-500/10 dark:bg-sky-500/15 border-sky-500/25 dark:border-sky-500/30'
  },
  {
    key: 'human_attention_urgent',
    emoji: '🚨',
    accent: 'text-amber-600 dark:text-amber-400 bg-amber-500/10 dark:bg-amber-500/15 border-amber-500/25 dark:border-amber-500/30'
  },
  {
    key: 'new_order_confirmed',
    emoji: '🧾',
    accent: 'text-violet-600 dark:text-violet-400 bg-violet-500/10 dark:bg-violet-500/15 border-violet-500/25 dark:border-violet-500/30'
  }
];

const BOOST_MODE_ORDER: VolumeBoostMode[] = ['soft', 'normal', 'loud', 'turbo'];

const BOOST_MODE_CAPTION: Record<VolumeBoostMode, string> = {
  soft: 'Suave',
  normal: 'Padrão',
  loud: 'Ganho',
  turbo: 'Máximo'
};

/* -------------------------------------------------------------------------- */
/*  Estilos escopados (keyframes / range) — o projeto não usa tailwindcss-animate */
/* -------------------------------------------------------------------------- */
const PSQ_STYLES = `
@keyframes psq-sheet-up { from { transform: translateY(100%); } to { transform: translateY(0); } }
@keyframes psq-pop-in { from { opacity: 0; transform: translateY(-6px) scale(.975); } to { opacity: 1; transform: translateY(0) scale(1); } }
@keyframes psq-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes psq-eq { 0%, 100% { transform: scaleY(.35); } 50% { transform: scaleY(1); } }
@keyframes psq-ring { 0% { box-shadow: 0 0 0 0 rgba(0,168,132,.45); } 100% { box-shadow: 0 0 0 10px rgba(0,168,132,0); } }
.psq-sheet { animation: psq-sheet-up .34s cubic-bezier(.22,1,.36,1); }
.psq-pop { animation: psq-pop-in .18s cubic-bezier(.22,1,.36,1); transform-origin: top center; }
.psq-fade { animation: psq-fade .2s ease-out; }
.psq-eq-bar { animation: psq-eq .55s ease-in-out infinite; transform-origin: bottom; }
.psq-ring { animation: psq-ring .65s ease-out; }
.psq-range { -webkit-appearance: none; appearance: none; height: 6px; border-radius: 9999px; outline: none; }
.psq-range::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 20px; height: 20px; border-radius: 9999px; background: #fff; border: 3px solid #00a884; box-shadow: 0 2px 8px rgba(0,0,0,.25); cursor: pointer; transition: transform .15s ease; }
.psq-range::-webkit-slider-thumb:active { transform: scale(1.15); }
.psq-range::-moz-range-thumb { width: 16px; height: 16px; border-radius: 9999px; background: #fff; border: 3px solid #00a884; box-shadow: 0 2px 8px rgba(0,0,0,.25); cursor: pointer; }
.psq-range.psq-turbo::-webkit-slider-thumb { border-color: #f59e0b; }
.psq-range.psq-turbo::-moz-range-thumb { border-color: #f59e0b; }
.psq-range:focus-visible { box-shadow: 0 0 0 4px rgba(0,168,132,.2); }
@media (prefers-reduced-motion: reduce) {
  .psq-sheet, .psq-pop, .psq-fade, .psq-eq-bar, .psq-ring { animation: none !important; }
}
`;

const PsqStyles: React.FC = () => <style>{PSQ_STYLES}</style>;

/** Switch visual (puramente decorativo — o clique é tratado pelo elemento pai). */
const SwitchVisual: React.FC<{ checked: boolean }> = ({ checked }) => (
  <span
    aria-hidden="true"
    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200 ${
      checked
        ? 'bg-gradient-to-r from-[#00a884] to-emerald-500 shadow-[inset_0_1px_2px_rgba(0,0,0,0.15)]'
        : 'bg-slate-300 dark:bg-white/15'
    }`}
  >
    <span
      className={`inline-block h-5 w-5 rounded-full bg-white shadow-md transition-transform duration-200 ${
        checked ? 'translate-x-[22px]' : 'translate-x-0.5'
      }`}
    />
  </span>
);

/** Mini equalizador animado exibido enquanto um timbre está tocando. */
const EqualizerBars: React.FC = () => (
  <span aria-hidden="true" className="flex items-end gap-[2px] h-3 w-3">
    {[0, 0.15, 0.3].map((delay) => (
      <span
        key={delay}
        className="psq-eq-bar w-[3px] h-full rounded-full bg-current"
        style={{ animationDelay: `${delay}s` }}
      />
    ))}
  </span>
);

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
  const sliderFill = Math.min(100, Math.max(0, ((gainPercent - 25) / (250 - 25)) * 100));
  const isTurboZone = gainPercent >= 200;
  const masterDisabledCls = profile.master_sound_enabled ? 'opacity-100' : 'opacity-45 pointer-events-none select-none';

  const card = (
    <div
      className={`text-slate-900 dark:text-white space-y-4 ${
        compact
          ? 'p-4 sm:p-4'
          : 'bg-white dark:bg-[#1a252d] border border-slate-200/80 dark:border-[#2a3942] rounded-2xl p-4 shadow-lg'
      }`}
    >
      <PsqStyles />

      {/* Cabeçalho com escopo exclusivo do login + Master Switch */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`relative w-10 h-10 rounded-2xl border shrink-0 flex items-center justify-center transition-colors ${
              profile.master_sound_enabled
                ? 'bg-gradient-to-br from-[#00a884]/20 to-emerald-500/5 border-[#00a884]/35 text-[#00a884]'
                : 'bg-rose-500/10 border-rose-500/25 text-rose-500 dark:text-rose-400'
            } ${playingKey === 'master' ? 'psq-ring' : ''}`}
          >
            {profile.master_sound_enabled ? <Volume2 size={19} /> : <VolumeX size={19} />}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[13px] font-extrabold tracking-tight leading-tight">Avisos Sonoros Inteligentes</span>
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-indigo-500/10 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border border-indigo-500/25 dark:border-indigo-500/30 whitespace-nowrap">
                <UserCheck size={10} /> Só no seu Login
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-[#8696a0] truncate mt-0.5">
              {identity.email ? `Salvo para ${identity.email}` : 'Configuração individual deste operador'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleToggleMaster}
          aria-pressed={profile.master_sound_enabled}
          className={`inline-flex items-center gap-1.5 px-3 min-h-[40px] sm:min-h-[34px] rounded-xl text-xs font-bold border transition-all shrink-0 cursor-pointer active:scale-95 ${
            profile.master_sound_enabled
              ? 'bg-gradient-to-r from-[#00a884] to-emerald-500 text-white border-transparent shadow-md shadow-[#00a884]/25 hover:brightness-110'
              : 'bg-slate-100 dark:bg-white/[0.04] text-slate-600 dark:text-[#aebac1] border-slate-200 dark:border-white/10 hover:text-slate-900 dark:hover:text-white'
          }`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              profile.master_sound_enabled ? 'bg-white animate-pulse' : 'bg-rose-500'
            }`}
          />
          {profile.master_sound_enabled ? 'Som Ligado' : 'Silenciado'}
        </button>
      </div>

      {/* Potência / Ganho Extra (Boost) */}
      <section
        className={`rounded-2xl border border-slate-200/80 dark:border-white/[0.08] bg-slate-50/80 dark:bg-white/[0.03] p-3 space-y-3 transition-opacity ${masterDisabledCls}`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-bold text-slate-700 dark:text-[#d1d7db] flex items-center gap-1.5 min-w-0">
            <Zap size={13} className="text-amber-500 dark:text-amber-400 shrink-0" />
            <span className="truncate">Potência do Volume (Ganho Extra)</span>
          </span>
          <span
            className={`text-[11px] font-black tabular-nums px-2 py-0.5 rounded-lg border shrink-0 transition-colors ${
              gainPercent >= 200
                ? 'bg-gradient-to-r from-amber-500/20 to-orange-500/20 text-amber-700 dark:text-amber-300 border-amber-500/35'
                : gainPercent > 110
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                  : 'bg-white dark:bg-[#111b21] text-slate-600 dark:text-[#8696a0] border-slate-200 dark:border-[#2a3942]'
            }`}
          >
            {gainPercent}%
          </span>
        </div>

        <div className="grid grid-cols-4 gap-1.5" role="radiogroup" aria-label="Potência do volume">
          {BOOST_MODE_ORDER.map((mode) => {
            const p = VOLUME_BOOST_PRESETS[mode];
            const active = profile.volume_boost_mode === mode;
            const isPlayingBoost = playingKey === `boost_${mode}`;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => handleSelectBoostMode(mode)}
                className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[50px] sm:min-h-[46px] px-1 py-1.5 rounded-xl border text-center transition-all cursor-pointer active:scale-95 ${
                  active
                    ? mode === 'turbo'
                      ? 'bg-gradient-to-br from-amber-400 to-orange-500 text-white border-transparent shadow-md shadow-amber-500/30'
                      : 'bg-gradient-to-br from-[#00a884] to-emerald-500 text-white border-transparent shadow-md shadow-[#00a884]/25'
                    : 'bg-white dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] border-slate-200 dark:border-white/10 hover:border-[#00a884]/50 hover:text-slate-900 dark:hover:text-white'
                } ${isPlayingBoost ? 'psq-ring' : ''}`}
                title={p.label}
              >
                <span className="text-[11px] font-extrabold leading-tight whitespace-normal break-words">{p.shortLabel}</span>
                <span
                  className={`text-[9px] font-bold uppercase tracking-wider leading-none ${
                    active ? 'text-white/80' : 'text-slate-400 dark:text-[#667781]'
                  }`}
                >
                  {BOOST_MODE_CAPTION[mode]}
                </span>
              </button>
            );
          })}
        </div>

        <div className="pt-1">
          <input
            type="range"
            min={25}
            max={250}
            step={5}
            value={gainPercent}
            aria-label="Ajuste fino do volume"
            aria-valuetext={`${gainPercent}%`}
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
            style={{
              backgroundImage: isTurboZone
                ? 'linear-gradient(90deg, #00a884, #10b981 55%, #f59e0b)'
                : 'linear-gradient(90deg, #00a884, #10b981)',
              backgroundSize: `${sliderFill}% 100%`,
              backgroundRepeat: 'no-repeat'
            }}
            className={`psq-range w-full cursor-pointer bg-slate-200 dark:bg-white/10 ${isTurboZone ? 'psq-turbo' : ''}`}
          />
          <div className="flex justify-between mt-1.5 text-[9px] font-bold tabular-nums text-slate-400 dark:text-[#667781] select-none">
            <span>25%</span>
            <span>100%</span>
            <span>175%</span>
            <span>250%</span>
          </div>
        </div>

        {/* Opção de tocar somente quando em outra tela / outra conversa */}
        <button
          type="button"
          role="switch"
          aria-checked={profile.only_when_unfocused_or_other_chat}
          onClick={handleToggleBackgroundOnly}
          className="w-full flex items-center justify-between gap-3 text-left bg-white dark:bg-[#111b21]/80 border border-slate-200 dark:border-white/10 rounded-xl px-3 py-2.5 min-h-[48px] cursor-pointer select-none hover:border-[#00a884]/50 active:scale-[0.99] transition"
        >
          <span className="text-[12px] leading-snug text-slate-700 dark:text-[#d1d7db]">
            Silenciar conversa que já está aberta em foco na tela
          </span>
          <SwitchVisual checked={profile.only_when_unfocused_or_other_chat} />
        </button>
      </section>

      {/* Sons Diferentes por Tipo de Evento */}
      <section className={`space-y-2.5 transition-opacity ${masterDisabledCls}`}>
        <div className="flex items-center justify-between px-0.5">
          <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0] flex items-center gap-1.5">
            <Sparkles size={12} className="text-[#00a884]" />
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
                className={`rounded-2xl border p-3 transition-colors ${
                  rule.enabled
                    ? 'bg-white dark:bg-white/[0.035] border-slate-200/90 dark:border-white/[0.08] shadow-sm shadow-slate-900/[0.03]'
                    : 'bg-slate-50/70 dark:bg-transparent border-dashed border-slate-200 dark:border-white/[0.08]'
                }`}
              >
                {/* Linha 1: ícone + título completo + switch */}
                <div className="flex items-start gap-3">
                  <span
                    className={`w-9 h-9 rounded-xl border flex items-center justify-center text-base shrink-0 ${accent} ${
                      rule.enabled ? '' : 'grayscale opacity-60'
                    }`}
                  >
                    {emoji}
                  </span>
                  <div className="flex-1 min-w-0 pt-0.5">
                    <div
                      className={`text-[13px] font-bold leading-snug break-words ${
                        rule.enabled ? 'text-slate-900 dark:text-white' : 'text-slate-500 dark:text-[#8696a0]'
                      }`}
                    >
                      {rule.label}
                    </div>
                    {!compact && (
                      <div className="text-[11px] leading-snug text-slate-500 dark:text-[#8696a0] line-clamp-2 mt-0.5">
                        {rule.description}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={rule.enabled}
                    aria-label={`${rule.enabled ? 'Desativar' : 'Ativar'} aviso: ${rule.label}`}
                    onClick={() => handleToggleEvent(key)}
                    className="shrink-0 -m-1.5 p-1.5 rounded-full cursor-pointer active:scale-95 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00a884]/50"
                    title={rule.enabled ? 'Ativado' : 'Desativado'}
                  >
                    <SwitchVisual checked={rule.enabled} />
                  </button>
                </div>

                {/* Linha 2: seletor de timbre + Ouvir lado a lado */}
                <div className="mt-2.5 flex items-center gap-2">
                  {rule.enabled ? (
                    <div className="relative flex-1 min-w-0">
                      <select
                        value={rule.sound_id}
                        onChange={(e) => handleChangeEventSound(key, e.target.value)}
                        aria-label={`Timbre do aviso: ${rule.label}`}
                        className="w-full appearance-none truncate bg-slate-50 dark:bg-[#111b21] border border-slate-200 dark:border-white/10 rounded-xl pl-3 pr-8 min-h-[44px] sm:min-h-[38px] text-[12px] font-medium text-slate-800 dark:text-[#e9edef] focus:outline-none focus:border-[#00a884] focus:ring-4 focus:ring-[#00a884]/10 cursor-pointer [color-scheme:light] dark:[color-scheme:dark] transition"
                      >
                        {NOTIFICATION_SOUNDS.map((snd) => (
                          <option key={snd.id} value={snd.id}>
                            {snd.name}
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        size={14}
                        className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 dark:text-[#8696a0]"
                      />
                    </div>
                  ) : (
                    <div className="flex-1 min-w-0 min-h-[44px] sm:min-h-[38px] flex items-center px-3 rounded-xl text-[11px] text-slate-400 dark:text-[#667781] bg-slate-100/60 dark:bg-white/[0.02] truncate">
                      Aviso desativado — ative no botão acima
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => triggerPreview(rule.sound_id, profile.volume_gain, key)}
                    className={`shrink-0 inline-flex items-center justify-center gap-1.5 px-3 min-h-[44px] sm:min-h-[38px] min-w-[84px] rounded-xl text-[11px] font-bold border transition-all cursor-pointer active:scale-95 ${
                      isTesting
                        ? 'psq-ring bg-gradient-to-r from-[#00a884] to-emerald-500 text-white border-transparent shadow-md shadow-[#00a884]/30'
                        : 'bg-[#00a884]/[0.07] dark:bg-[#00a884]/10 text-[#008f6f] dark:text-[#00d4a6] border-[#00a884]/30 hover:bg-[#00a884]/15'
                    }`}
                    title="Ouvir este aviso no volume selecionado"
                  >
                    {isTesting ? <EqualizerBars /> : <Play size={11} className="fill-current" />}
                    <span>{isTesting ? 'Tocando' : 'Ouvir'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {compact && onOpenFullModal && (
        <button
          type="button"
          onClick={onOpenFullModal}
          className="w-full min-h-[48px] sm:min-h-[42px] rounded-xl bg-slate-100 hover:bg-slate-200/80 dark:bg-white/[0.04] dark:hover:bg-white/[0.08] border border-slate-200 dark:border-white/10 text-[12px] font-bold text-slate-700 dark:text-[#aebac1] hover:text-slate-900 dark:hover:text-white flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.98]"
        >
          <Sliders size={13} />
          <span>Silenciar Caixas Específicas &amp; Web Push</span>
        </button>
      )}
    </div>
  );

  // Fora do menu rápido (ex.: AgentSettingsModal, que é sempre escuro), força o tema escuro
  // para manter a harmonia visual com o container pai independente do tema global.
  return compact ? card : <div className="dark">{card}</div>;
};

/* -------------------------------------------------------------------------- */
/*  Botão rápido + painel flutuante via Portal (z-[9990])                       */
/* -------------------------------------------------------------------------- */
const PANEL_WIDTH = 400;
const VIEWPORT_MARGIN = 12;
const PANEL_GAP = 10;
const MOBILE_QUERY = '(max-width: 639px)';

interface PanelPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  caretLeft: number;
}

/**
 * Descobre a borda esquerda segura da coluna onde o botão vive (subindo pelos ancestrais
 * até encontrar o primeiro container largo, normalmente o header da lista de conversas).
 * Isso impede que o painel invada o MainSidebar à esquerda.
 */
const getSidebarSafeLeft = (button: HTMLElement): number => {
  let el: HTMLElement | null = button.parentElement;
  while (el && el !== document.body) {
    const r = el.getBoundingClientRect();
    if (r.width >= 260) return Math.max(VIEWPORT_MARGIN, r.left + 8);
    el = el.parentElement;
  }
  return VIEWPORT_MARGIN;
};

export const PersonalSoundQuickButton: React.FC<{
  tenantId?: string | null;
  onOpenFullNotifications?: () => void;
}> = ({ tenantId, onOpenFullNotifications }) => {
  const [profile, setProfile] = useState<PersonalSoundProfile>(() => getPersonalSoundProfile());
  const [open, setOpen] = useState(false);
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(MOBILE_QUERY).matches
      : false
  );
  const [position, setPosition] = useState<PanelPosition | null>(null);
  const [dragY, setDragY] = useState(0);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const dragStartRef = useRef<number | null>(null);

  useEffect(() => {
    setProfile(getPersonalSoundProfile());
    return subscribePersonalSoundProfile((next) => setProfile(next));
  }, []);

  // Breakpoint responsivo (Bottom Sheet < 640px | Popover ancorado >= 640px)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(MOBILE_QUERY);
    const onChange = () => setIsMobile(mq.matches);
    onChange();
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else mq.addListener(onChange);
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', onChange);
      else mq.removeListener(onChange);
    };
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    setDragY(0);
    dragStartRef.current = null;
  }, []);

  const computePosition = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(PANEL_WIDTH, vw - VIEWPORT_MARGIN * 2);
    const sidebarSafeLeft = getSidebarSafeLeft(btn);
    const maxLeft = vw - width - VIEWPORT_MARGIN;

    // Preferência: alinhar a borda direita do painel com o botão; clamp na área útil visível.
    let left = Math.max(sidebarSafeLeft, Math.min(rect.right - width, maxLeft));
    if (left > maxLeft) left = Math.max(VIEWPORT_MARGIN, maxLeft);

    let top = rect.bottom + PANEL_GAP;
    const MIN_HEIGHT = 260;
    if (vh - top - 16 < MIN_HEIGHT) top = Math.max(VIEWPORT_MARGIN, vh - 16 - MIN_HEIGHT);
    const maxHeight = Math.max(200, vh - top - 16);
    const caretLeft = Math.min(width - 22, Math.max(22, rect.left + rect.width / 2 - left));

    setPosition({ top, left, width, maxHeight, caretLeft });
  }, []);

  // Posicionamento dinâmico (resize + scroll em qualquer container)
  useLayoutEffect(() => {
    if (!open || isMobile) return;
    computePosition();
    window.addEventListener('resize', computePosition);
    window.addEventListener('scroll', computePosition, true);
    return () => {
      window.removeEventListener('resize', computePosition);
      window.removeEventListener('scroll', computePosition, true);
    };
  }, [open, isMobile, computePosition]);

  // Tecla Escape + foco inicial no botão fechar
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close();
        buttonRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    const t = window.setTimeout(() => closeBtnRef.current?.focus({ preventScroll: true }), 30);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.clearTimeout(t);
    };
  }, [open, close]);

  // Trava a rolagem do body enquanto o Bottom Sheet está aberto no mobile
  useEffect(() => {
    if (!open || !isMobile) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open, isMobile]);

  // Gesto de arrastar para baixo para fechar (Bottom Sheet)
  const onDragStart = (e: React.TouchEvent) => {
    dragStartRef.current = e.touches[0].clientY;
  };
  const onDragMove = (e: React.TouchEvent) => {
    if (dragStartRef.current === null) return;
    setDragY(Math.max(0, e.touches[0].clientY - dragStartRef.current));
  };
  const onDragEnd = () => {
    if (dragStartRef.current === null) return;
    if (dragY > 90) close();
    else setDragY(0);
    dragStartRef.current = null;
  };

  const isBoosted = profile.master_sound_enabled && profile.volume_gain > 1.15;
  const isTurbo = profile.master_sound_enabled && profile.volume_gain >= 2.1;

  const panelHeader = (
    <div className="shrink-0 flex items-center justify-between gap-3 px-4 pt-3 pb-3 border-b border-slate-200/80 dark:border-white/[0.08]">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-[#00a884] to-emerald-500 text-white flex items-center justify-center shadow-md shadow-[#00a884]/25 shrink-0">
          <Headphones size={15} />
        </span>
        <div className="min-w-0">
          <div className="text-[13px] font-extrabold tracking-tight leading-tight text-slate-900 dark:text-white">
            Central de Som
          </div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-[#8696a0] leading-tight">
            Ajustes rápidos do seu login
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <kbd className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded-md border border-slate-200 dark:border-white/10 text-[9px] font-bold text-slate-400 dark:text-[#8696a0] bg-slate-50 dark:bg-white/[0.04]">
          Esc
        </kbd>
        <button
          ref={closeBtnRef}
          type="button"
          onClick={close}
          aria-label="Fechar avisos sonoros"
          className="w-10 h-10 sm:w-8 sm:h-8 rounded-full flex items-center justify-center text-slate-500 dark:text-[#aebac1] bg-slate-100 dark:bg-white/[0.06] hover:bg-slate-200 dark:hover:bg-white/[0.12] hover:text-slate-900 dark:hover:text-white transition cursor-pointer active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00a884]/50"
        >
          <X size={16} />
        </button>
      </div>
    </div>
  );

  const panelBody = (
    <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain styled-scrollbar">
      <PersonalSoundSettingsCard
        tenantId={tenantId}
        compact
        onOpenFullModal={() => {
          close();
          onOpenFullNotifications?.();
        }}
      />
    </div>
  );

  const glassSurface =
    'bg-white/95 dark:bg-[#111b21]/95 backdrop-blur-2xl border border-slate-200/80 dark:border-white/10 text-slate-900 dark:text-white shadow-[0_20px_60px_-15px_rgba(0,0,0,0.45)]';

  const portalContent = !open
    ? null
    : isMobile
      ? (
        <>
          <PsqStyles />
          <div
            className="psq-fade fixed inset-0 z-[9989] bg-black/60 backdrop-blur-sm"
            onClick={close}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Avisos sonoros"
            onClick={(e) => e.stopPropagation()}
            style={{
              transform: dragY ? `translateY(${dragY}px)` : undefined,
              transition: dragStartRef.current === null ? 'transform .2s ease' : 'none'
            }}
            className={`psq-sheet fixed inset-x-0 bottom-0 z-[9990] rounded-t-[28px] max-h-[88dvh] flex flex-col overflow-hidden border-b-0 pb-[max(8px,env(safe-area-inset-bottom))] ${glassSurface}`}
          >
            <div
              className="shrink-0 touch-none"
              onTouchStart={onDragStart}
              onTouchMove={onDragMove}
              onTouchEnd={onDragEnd}
              onTouchCancel={onDragEnd}
            >
              <div className="flex justify-center pt-2.5 pb-0.5">
                <span className="w-10 h-1.5 rounded-full bg-slate-300 dark:bg-white/20" />
              </div>
              {panelHeader}
            </div>
            {panelBody}
          </div>
        </>
      )
      : position && (
        <>
          <PsqStyles />
          <div
            className="psq-fade fixed inset-0 z-[9989] bg-black/20 dark:bg-black/45 backdrop-blur-[1.5px]"
            onClick={close}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Avisos sonoros"
            onClick={(e) => e.stopPropagation()}
            style={{
              top: position.top,
              left: position.left,
              width: position.width,
              maxHeight: position.maxHeight
            }}
            className={`psq-pop fixed z-[9990] max-w-[calc(100vw-24px)] rounded-[22px] flex flex-col ${glassSurface}`}
          >
            {/* Seta indicadora apontando para o botão */}
            <span
              aria-hidden="true"
              style={{ left: position.caretLeft - 7 }}
              className="absolute -top-[7px] w-3.5 h-3.5 rotate-45 rounded-[3px] bg-white dark:bg-[#111b21] border-l border-t border-slate-200/80 dark:border-white/10"
            />
            <div className="relative flex flex-col min-h-0 flex-1 overflow-hidden rounded-[22px]">
              {panelHeader}
              {panelBody}
            </div>
          </div>
        </>
      );

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={
          profile.master_sound_enabled
            ? `Avisos Sonoros do seu Login: Ligado (${Math.round(profile.volume_gain * 100)}%). Clique para ajustar volume/sons ou silenciar.`
            : 'Avisos Sonoros do seu Login: Silenciado. Clique para ativar.'
        }
        className={`relative p-1.5 rounded-full transition-all cursor-pointer flex items-center justify-center active:scale-95 ${
          open ? 'ring-2 ring-[#00a884]/40 ' : ''
        }${
          !profile.master_sound_enabled
            ? 'text-rose-500 dark:text-rose-400 bg-rose-500/10 hover:bg-rose-500/20'
            : isTurbo
              ? 'text-amber-500 dark:text-amber-400 bg-amber-500/15 hover:bg-amber-500/25 ring-1 ring-amber-400/40'
              : isBoosted
                ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 hover:bg-emerald-500/20'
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

      {portalContent && typeof document !== 'undefined' ? createPortal(portalContent, document.body) : null}
    </div>
  );
};
