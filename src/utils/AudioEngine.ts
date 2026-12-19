export const NOTIFICATION_SOUNDS = [
  { id: 'arrival_chime', name: '🆕 Campainha Recepção (Novo Cliente)' },
  { id: 'active_double_pop', name: '💬 Duplo Toque Ágil (Em Atendimento)' },
  { id: 'urgent_beacon', name: '🚨 Alerta Prioritário (Atenção Humana)' },
  { id: 'cashier_register', name: '🧾 Caixa / Pedido Confirmado' },
  { id: 'default', name: 'Pop Padrão' },
  { id: 'bell', name: 'Sino Suave' },
  { id: 'chime', name: 'Mensagem Curta' },
  { id: 'bubble', name: 'Bolha' },
  { id: 'alert', name: 'Alerta Rápido' },
  { id: 'echo', name: 'Eco Duplo' },
  { id: 'digital', name: 'Digital' },
  { id: 'success', name: 'Sucesso' },
  { id: 'marimba', name: 'Marimba' },
  { id: 'pluck', name: 'Pluck' },
  { id: 'crystal', name: 'Cristal' },
  { id: 'woodblock', name: 'Madeira' },
  { id: 'sonar', name: 'Sonar' },
  { id: 'synth', name: 'Sintetizador' },
  { id: 'harp', name: 'Harpa' },
  { id: 'arcade', name: 'Retro Arcade' },
  { id: 'magic', name: 'Mágica' }
];

let audioCtx: AudioContext | null = null;
let compressorNode: DynamicsCompressorNode | null = null;
let unlockRegistered = false;

const initAudio = () => {
  if (!audioCtx) {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    audioCtx = new Ctx();
    compressorNode = audioCtx.createDynamicsCompressor();
    // Compressor suave com soft-knee para permitir ganho extra (+75% a +150% Turbo) alto, encorpado e sem distorção digital
    compressorNode.threshold.setValueAtTime(-14, audioCtx.currentTime);
    compressorNode.knee.setValueAtTime(18, audioCtx.currentTime);
    compressorNode.ratio.setValueAtTime(4, audioCtx.currentTime);
    compressorNode.attack.setValueAtTime(0.003, audioCtx.currentTime);
    compressorNode.release.setValueAtTime(0.18, audioCtx.currentTime);
    compressorNode.connect(audioCtx.destination);
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return { ctx: audioCtx, destination: compressorNode || audioCtx.destination };
};

// Destrava o AudioContext automaticamente na primeira interação do usuário para tocar mesmo com a janela em 2º plano
if (typeof window !== 'undefined' && !unlockRegistered) {
  unlockRegistered = true;
  const unlockHandler = () => {
    try {
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      } else if (!audioCtx) {
        initAudio();
      }
    } catch (_) {}
  };
  window.addEventListener('pointerdown', unlockHandler, { passive: true, once: true });
  window.addEventListener('keydown', unlockHandler, { passive: true, once: true });
}

/**
 * Gera sinais acústicos puros via Web Audio API com suporte a Boost de Volume (0.2x até 3.0x)
 * através de DynamicsCompressorNode para alta projeção sonora mesmo trabalhando em outras telas.
 */
export const playNotificationSound = (soundId: string = 'default', volumeGain: number = 1.0) => {
  try {
    if (typeof window === 'undefined') return;
    const { ctx, destination } = initAudio();
    const t = ctx.currentTime;
    const clampedBoost = Math.max(0.1, Math.min(3.0, Number.isFinite(volumeGain) ? volumeGain : 1.0));

    const masterBoost = ctx.createGain();
    masterBoost.gain.setValueAtTime(clampedBoost, t);
    masterBoost.connect(destination);

    const playTone = (
      freq: number,
      type: OscillatorType,
      startTime: number,
      duration: number,
      vol: number = 0.5,
      endFreq?: number
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, startTime);
      if (endFreq && endFreq !== freq) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), startTime + duration);
      }

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(vol, startTime + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0008, startTime + duration);

      osc.connect(gain);
      gain.connect(masterBoost);
      osc.start(startTime);
      osc.stop(startTime + duration + 0.02);
    };

    switch (soundId) {
      case 'arrival_chime':
        // 🆕 Campainha Executiva de Recepção (Novo Cliente): tríade maior ascendente encorpada (C5 -> E5 -> G5 -> C6)
        playTone(523.25, 'triangle', t, 0.24, 0.55);         // C5
        playTone(1046.5, 'sine', t, 0.20, 0.22);             // Harmônico C6
        playTone(659.25, 'triangle', t + 0.11, 0.24, 0.58);  // E5
        playTone(783.99, 'triangle', t + 0.22, 0.28, 0.62);  // G5
        playTone(1046.5, 'sine', t + 0.34, 0.52, 0.68);      // C6 brilhante sustentado
        playTone(1567.98, 'sine', t + 0.34, 0.42, 0.25);     // Brilho G6
        break;

      case 'active_double_pop':
        // 💬 Duplo Toque Ágil de Marimba (Cliente Já em Atendimento): curto, nítido e inconfundível
        playTone(587.33, 'sine', t, 0.11, 0.52, 620);        // D5 curto
        playTone(1174.66, 'triangle', t, 0.06, 0.18);
        playTone(783.99, 'sine', t + 0.11, 0.15, 0.56, 830); // G5 curto
        playTone(1567.98, 'triangle', t + 0.11, 0.08, 0.20);
        break;

      case 'urgent_beacon':
        // 🚨 Alerta Prioritário Duplo (Atenção Humana / Ticket Atribuído / Pausa IA)
        playTone(880, 'triangle', t, 0.14, 0.65);            // A5
        playTone(1318.51, 'sine', t + 0.13, 0.16, 0.68);     // E6
        playTone(880, 'triangle', t + 0.36, 0.14, 0.65);     // A5 (2º pulso)
        playTone(1318.51, 'sine', t + 0.49, 0.16, 0.68);     // E6
        playTone(1760, 'sine', t + 0.64, 0.32, 0.62);        // A6 final de atenção
        break;

      case 'cashier_register':
        // 🧾 Caixa / Novo Pedido Confirmado: tilintar cristalino de venda (B5 -> E6)
        playTone(987.77, 'sine', t, 0.12, 0.55);             // B5
        playTone(1975.53, 'triangle', t, 0.10, 0.25);
        playTone(1318.51, 'sine', t + 0.10, 0.48, 0.65);     // E6
        playTone(2637.02, 'sine', t + 0.10, 0.38, 0.28);     // Harmônico E7 cristalino
        break;

      case 'bell':
        playTone(880, 'sine', t, 0.5, 0.48);
        playTone(1760, 'sine', t + 0.1, 0.8, 0.26);
        break;
      case 'chime':
        playTone(1200, 'sine', t, 0.3, 0.42);
        playTone(1600, 'sine', t + 0.15, 0.4, 0.42);
        break;
      case 'bubble':
        playTone(400, 'sine', t, 0.1, 0.52);
        playTone(600, 'sine', t + 0.05, 0.1, 0.52);
        playTone(800, 'sine', t + 0.1, 0.1, 0.52);
        break;
      case 'alert':
        playTone(1000, 'square', t, 0.1, 0.28);
        playTone(1000, 'square', t + 0.15, 0.1, 0.28);
        break;
      case 'echo':
        playTone(800, 'triangle', t, 0.2, 0.48);
        playTone(800, 'triangle', t + 0.2, 0.2, 0.28);
        playTone(800, 'triangle', t + 0.4, 0.2, 0.16);
        break;
      case 'digital':
        playTone(2000, 'sawtooth', t, 0.05, 0.18);
        playTone(2500, 'sawtooth', t + 0.08, 0.05, 0.18);
        playTone(3000, 'sawtooth', t + 0.16, 0.05, 0.18);
        break;
      case 'success':
        playTone(523.25, 'sine', t, 0.2, 0.42);
        playTone(659.25, 'sine', t + 0.15, 0.2, 0.42);
        playTone(783.99, 'sine', t + 0.3, 0.4, 0.45);
        break;
      case 'marimba':
        playTone(600, 'sine', t, 0.2, 0.62);
        playTone(1200, 'sine', t, 0.1, 0.24);
        break;
      case 'pluck':
        playTone(900, 'triangle', t, 0.12, 0.55);
        break;
      case 'crystal':
        playTone(2000, 'sine', t, 0.3, 0.38);
        playTone(3000, 'sine', t + 0.1, 0.4, 0.26);
        playTone(4000, 'sine', t + 0.2, 0.5, 0.16);
        break;
      case 'woodblock':
        playTone(800, 'square', t, 0.05, 0.45);
        break;
      case 'sonar':
        playTone(1500, 'sine', t, 0.8, 0.62);
        break;
      case 'synth':
        playTone(400, 'sawtooth', t, 0.2, 0.34);
        playTone(405, 'sawtooth', t, 0.2, 0.34);
        break;
      case 'harp':
        playTone(523.25, 'triangle', t, 0.2, 0.4);
        playTone(659.25, 'triangle', t + 0.05, 0.2, 0.4);
        playTone(783.99, 'triangle', t + 0.1, 0.2, 0.4);
        playTone(1046.5, 'triangle', t + 0.15, 0.4, 0.45);
        break;
      case 'arcade':
        playTone(800, 'square', t, 0.1, 0.25);
        playTone(1200, 'square', t + 0.1, 0.1, 0.25);
        playTone(1600, 'square', t + 0.2, 0.1, 0.25);
        break;
      case 'magic':
        playTone(800, 'sine', t, 0.1, 0.38);
        playTone(1200, 'sine', t + 0.08, 0.1, 0.38);
        playTone(1600, 'sine', t + 0.16, 0.1, 0.38);
        playTone(2000, 'sine', t + 0.24, 0.4, 0.42);
        break;
      case 'default':
      default:
        playTone(600, 'sine', t, 0.16, 0.5);
        break;
    }
  } catch (e) {
    console.error('Audio API falhou:', e);
  }
};
