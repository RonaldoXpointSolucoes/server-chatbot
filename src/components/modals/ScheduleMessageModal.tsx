import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  X, CalendarClock, Clock, Sparkles, AlertTriangle,
  Briefcase, Search, Trash2, Edit3, Zap, ChevronDown, ChevronUp,
  Calendar, Loader2, ShieldCheck, Mic, Square, Play, Pause,
  RotateCcw, Upload, Volume2, MessageSquare, CheckCircle2
} from 'lucide-react';
import { supabase } from '../../services/supabase';
import { useChatStore, getRealContactId } from '../../store/chatStore';
import {
  isWithinBusinessHours,
  adjustToNextBusinessHour,
  getSmartSchedulePresets,
  formatScheduledShortPtBr,
  formatScheduledCountdownPtBr,
  toDateInputStrings
} from '../../utils/scheduledMessagesUtils.mjs';
import {
  computeScheduleModalSessionKey,
  shouldInitializeScheduleModalSession,
  formatAudioDurationMmSs,
  formatScheduledItemPreview,
  buildScheduledSubmissionPayloads,
  remuxWebmOpusToOgg,
  encodeMonoPcmToWav
} from '../../utils/scheduledAudioUtils.mjs';

export interface ScheduledMessageRow {
  id: string;
  tenant_id: string;
  instance_id?: string | null;
  instance_name?: string | null;
  conversation_id?: string | null;
  contact_id?: string | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  chat_jid: string;
  message_text: string;
  media_url?: string | null;
  media_type?: string | null;
  media_name?: string | null;
  scheduled_at: string;
  business_hours_only?: boolean;
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled';
  created_by?: string | null;
  sent_at?: string | null;
  error_message?: string | null;
  appointment_id?: string | null;
  created_at?: string;
}

export interface ScheduleTargetContact {
  id: string;
  contactId?: string;
  name: string;
  phone: string;
  whatsappJid: string;
  instanceId?: string | null;
  instanceName?: string | null;
}

interface ScheduleMessageModalProps {
  isOpen: boolean;
  onClose: () => void;
  tenantId: string;
  initialContact?: ScheduleTargetContact | null;
  initialMessageText?: string;
  initialMedia?: { url: string; type: string; name?: string } | null;
  editingItem?: ScheduledMessageRow | null;
  onScheduledSuccess?: (row: ScheduledMessageRow) => void;
}

type AudioRecorderStatus = 'idle' | 'recording' | 'paused' | 'converting' | 'ready';

export const ScheduleMessageModal: React.FC<ScheduleMessageModalProps> = ({
  isOpen,
  onClose,
  tenantId,
  initialContact = null,
  initialMessageText = '',
  initialMedia = null,
  editingItem = null,
  onScheduledSuccess
}) => {
  const contacts = useChatStore((s) => s.contacts);
  const activeChannelFilter = useChatStore((s) => s.activeChannelFilter);
  const connectedInstanceName = useChatStore((s) => s.connectedInstanceName);
  const fetchAppointments = useChatStore((s) => s.fetchAppointments);

  const [selectedContact, setSelectedContact] = useState<ScheduleTargetContact | null>(null);
  const [isPickingContact, setIsPickingContact] = useState(false);
  const [contactSearch, setContactSearch] = useState('');
  const [dbContacts, setDbContacts] = useState<ScheduleTargetContact[]>([]);
  const [searchingDb, setSearchingDb] = useState(false);

  const [messageText, setMessageText] = useState('');
  const [dateStr, setDateStr] = useState('');
  const [timeStr, setTimeStr] = useState('');
  const [businessHoursOnly, setBusinessHoursOnly] = useState(true);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('next_business');
  const [saving, setSaving] = useState(false);
  const [savingPhase, setSavingPhase] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Estados do Estúdio de Gravação e Revisão de Áudio Agendado
  const [audioStatus, setAudioStatus] = useState<AudioRecorderStatus>('idle');
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordedAudioFile, setRecordedAudioFile] = useState<File | null>(null);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
  const [attachedMediaSpec, setAttachedMediaSpec] = useState<{ url: string; type: string; name?: string } | null>(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioCurrentTime, setAudioCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<1 | 1.5 | 2>(1);
  const [liveBars, setLiveBars] = useState<number[]>(() => Array(18).fill(18));

  // Refs de isolamento de sessão (impede que re-renders do ChatDashboard apaguem o texto digitado!)
  const activeSessionKeyRef = useRef<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const previewAudioElRef = useRef<HTMLAudioElement | null>(null);
  const audioFileInputRef = useRef<HTMLInputElement | null>(null);
  const cancelDiscardRef = useRef<boolean>(false);

  const presets = useMemo(() => getSmartSchedulePresets(new Date()), [isOpen]);

  const cleanupRecordingHardware = useCallback(() => {
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (animFrameRef.current !== null) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        cancelDiscardRef.current = true;
        mediaRecorderRef.current.stop();
      } catch {
        // Ignora se já finalizado
      }
    }
    mediaRecorderRef.current = null;
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // Ignora
        }
      });
      mediaStreamRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
  }, []);

  const revokePreviewBlobUrl = useCallback((url: string | null) => {
    if (url && url.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignora
      }
    }
  }, []);

  // Limpeza ao desmontar
  useEffect(() => {
    return () => {
      cleanupRecordingHardware();
    };
  }, [cleanupRecordingHardware]);

  // Inicialização blindada por chave de sessão: NUNCA reseta o texto enquanto o usuário digita!
  useEffect(() => {
    const nextSessionKey = computeScheduleModalSessionKey({
      isOpen,
      editingItemId: editingItem?.id || null
    });

    if (!isOpen) {
      activeSessionKeyRef.current = null;
      cleanupRecordingHardware();
      if (previewAudioElRef.current) {
        previewAudioElRef.current.pause();
      }
      setAudioPlaying(false);
      return;
    }

    if (!shouldInitializeScheduleModalSession(activeSessionKeyRef.current, nextSessionKey)) {
      return;
    }

    activeSessionKeyRef.current = nextSessionKey;
    setErrorMsg(null);
    setSavingPhase('');
    setContactSearch('');
    setAudioPlaying(false);
    setAudioCurrentTime(0);
    setAudioDuration(0);
    setPlaybackRate(1);
    setRecordingSeconds(0);
    setRecordedAudioFile(null);

    const freshPresets = getSmartSchedulePresets(new Date());

    if (editingItem) {
      setSelectedContact({
        id: editingItem.conversation_id || editingItem.contact_id || editingItem.chat_jid,
        contactId: editingItem.contact_id || undefined,
        name: editingItem.contact_name || editingItem.contact_phone || 'Contato',
        phone: editingItem.contact_phone || editingItem.chat_jid.replace(/@.*$/, ''),
        whatsappJid: editingItem.chat_jid,
        instanceId: editingItem.instance_id || null,
        instanceName: editingItem.instance_name || null
      });
      setIsPickingContact(false);
      setMessageText(editingItem.message_text || '');

      if (editingItem.media_url && editingItem.media_type) {
        const mediaObj = {
          url: editingItem.media_url,
          type: editingItem.media_type,
          name: editingItem.media_name || undefined
        };
        setAttachedMediaSpec(mediaObj);
        if (String(editingItem.media_type).toLowerCase() === 'audio') {
          setAudioPreviewUrl((prev) => {
            revokePreviewBlobUrl(prev);
            return editingItem.media_url || null;
          });
          setAudioStatus('ready');
        } else {
          setAudioPreviewUrl((prev) => {
            revokePreviewBlobUrl(prev);
            return null;
          });
          setAudioStatus('idle');
        }
      } else {
        setAttachedMediaSpec(null);
        setAudioPreviewUrl((prev) => {
          revokePreviewBlobUrl(prev);
          return null;
        });
        setAudioStatus('idle');
      }

      const dt = new Date(editingItem.scheduled_at);
      const { dateStr: d, timeStr: t } = toDateInputStrings(dt);
      setDateStr(d);
      setTimeStr(t);
      setBusinessHoursOnly(Boolean(editingItem.business_hours_only));
      setSelectedPresetId('custom');
      return;
    }

    setSelectedContact(initialContact || null);
    setIsPickingContact(!initialContact);
    setMessageText(initialMessageText || '');

    if (initialMedia?.url) {
      setAttachedMediaSpec(initialMedia);
      if (String(initialMedia.type).toLowerCase() === 'audio') {
        setAudioPreviewUrl((prev) => {
          revokePreviewBlobUrl(prev);
          return initialMedia.url;
        });
        setAudioStatus('ready');
      } else {
        setAudioPreviewUrl((prev) => {
          revokePreviewBlobUrl(prev);
          return null;
        });
        setAudioStatus('idle');
      }
    } else {
      setAttachedMediaSpec(null);
      setAudioPreviewUrl((prev) => {
        revokePreviewBlobUrl(prev);
        return null;
      });
      setAudioStatus('idle');
    }

    const defaultPreset = freshPresets[0]?.date || adjustToNextBusinessHour(new Date());
    const { dateStr: d, timeStr: t } = toDateInputStrings(defaultPreset);
    setDateStr(d);
    setTimeStr(t);
    setBusinessHoursOnly(true);
    setSelectedPresetId(freshPresets[0]?.id || 'next_business');
  }, [
    isOpen,
    editingItem,
    initialContact,
    initialMessageText,
    initialMedia,
    cleanupRecordingHardware,
    revokePreviewBlobUrl
  ]);

  // Busca contatos no Supabase usando as colunas reais (`phone`, `custom_name`, `whatsapp_jid`)
  useEffect(() => {
    if (!isOpen || !isPickingContact || !tenantId) return;
    const term = contactSearch.trim();
    if (term.length < 2) {
      setDbContacts([]);
      return;
    }
    let cancelled = false;
    setSearchingDb(true);
    const timer = setTimeout(async () => {
      try {
        const { data } = await supabase
          .from('contacts')
          .select('id, name, custom_name, phone, whatsapp_jid')
          .eq('tenant_id', tenantId)
          .or(`name.ilike.%${term}%,custom_name.ilike.%${term}%,phone.ilike.%${term}%`)
          .limit(20);
        if (cancelled || !data) return;
        const mapped: ScheduleTargetContact[] = data
          .filter((r: any) => r.phone || r.whatsapp_jid)
          .map((r: any) => {
            const rawPhone = r.phone || String(r.whatsapp_jid || '').replace(/@.*$/, '');
            const digits = String(rawPhone || '').replace(/\D/g, '');
            const displayName = r.custom_name || r.name || digits;
            return {
              id: r.id,
              contactId: r.id,
              name: displayName,
              phone: digits,
              whatsappJid: r.whatsapp_jid || (digits.includes('@') ? digits : `${digits}@s.whatsapp.net`)
            };
          });
        setDbContacts(mapped);
      } catch {
        // Silencioso
      } finally {
        if (!cancelled) setSearchingDb(false);
      }
    }, 260);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, isPickingContact, contactSearch, tenantId]);

  const combinedContactOptions = useMemo(() => {
    const term = contactSearch.trim().toLowerCase();
    const seenPhones = new Set<string>();
    const list: ScheduleTargetContact[] = [];

    for (const c of contacts) {
      if (c.isGroup) continue;
      const digits = String(c.phone || '').replace(/\D/g, '');
      if (!digits || seenPhones.has(digits)) continue;
      const nameStr = c.name || digits;
      if (term && !nameStr.toLowerCase().includes(term) && !digits.includes(term)) continue;
      seenPhones.add(digits);
      list.push({
        id: c.id,
        contactId: c.contact_id || getRealContactId(c.id),
        name: nameStr,
        phone: digits,
        whatsappJid: c.whatsapp_jid || `${digits}@s.whatsapp.net`,
        instanceId: c.instance_id || null,
        instanceName: c.instance_name || null
      });
      if (list.length >= 25) break;
    }

    for (const dbc of dbContacts) {
      const digits = String(dbc.phone || '').replace(/\D/g, '');
      if (!digits || seenPhones.has(digits)) continue;
      seenPhones.add(digits);
      list.push(dbc);
    }

    return list;
  }, [contacts, dbContacts, contactSearch]);

  const scheduledDateObj = useMemo(() => {
    if (!dateStr || !timeStr) return null;
    const d = new Date(`${dateStr}T${timeStr}:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  }, [dateStr, timeStr]);

  const businessCheck = useMemo(() => {
    if (!scheduledDateObj) return null;
    return isWithinBusinessHours(scheduledDateObj);
  }, [scheduledDateObj]);

  const effectiveTargetDate = useMemo(() => {
    if (!scheduledDateObj) return null;
    if (businessHoursOnly && businessCheck && !businessCheck.isBusinessHours) {
      return adjustToNextBusinessHour(scheduledDateObj);
    }
    return scheduledDateObj;
  }, [scheduledDateObj, businessHoursOnly, businessCheck]);

  // Converte Blob WebM/Opus ou arquivo enviado em formato 100% nativo para WhatsApp PTT (.ogg Opus ou .wav/.mp3/.m4a)
  const normalizeAudioBlobForWhatsApp = useCallback(async (blob: Blob, preferredName?: string): Promise<File> => {
    const mime = String(blob.type || '').toLowerCase();
    const ts = Date.now();

    if (mime.includes('ogg') || preferredName?.toLowerCase().endsWith('.ogg') || preferredName?.toLowerCase().endsWith('.opus')) {
      return new File([blob], `scheduled_ptt_audio_${ts}.ogg`, { type: 'audio/ogg; codecs=opus' });
    }

    if (mime.includes('mpeg') || mime.includes('mp3') || preferredName?.toLowerCase().endsWith('.mp3')) {
      return new File([blob], `scheduled_ptt_audio_${ts}.mp3`, { type: 'audio/mpeg' });
    }

    if (mime.includes('wav') || preferredName?.toLowerCase().endsWith('.wav')) {
      return new File([blob], `scheduled_ptt_audio_${ts}.wav`, { type: 'audio/wav' });
    }

    if (mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac') || preferredName?.toLowerCase().endsWith('.m4a')) {
      return new File([blob], `scheduled_ptt_audio_${ts}.m4a`, { type: 'audio/mp4' });
    }

    // Container WebM (padrão Chrome/Edge MediaRecorder): remux sem perdas para RFC 7845 Ogg Opus
    const rawBuffer = await blob.arrayBuffer();
    try {
      const oggBytes = remuxWebmOpusToOgg(new Uint8Array(rawBuffer));
      return new File([oggBytes], `scheduled_ptt_audio_${ts}.ogg`, { type: 'audio/ogg; codecs=opus' });
    } catch {
      // Fallback universal via WebAudio -> WAV 16-bit PCM Mono (garante que nenhum .webm vá para a fila)
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const decodeCtx = new AudioCtx();
      try {
        const decoded = await decodeCtx.decodeAudioData(rawBuffer.slice(0));
        const mono = decoded.getChannelData(0);
        const wavBytes = encodeMonoPcmToWav(mono, decoded.sampleRate);
        return new File([wavBytes], `scheduled_ptt_audio_${ts}.wav`, { type: 'audio/wav' });
      } finally {
        decodeCtx.close().catch(() => {});
      }
    }
  }, []);

  const startVoiceAnalyzer = useCallback((stream: MediaStream) => {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      audioContextRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      source.connect(analyser);
      const freqData = new Uint8Array(analyser.frequencyBinCount);

      const updateBars = () => {
        if (!audioContextRef.current) return;
        analyser.getByteFrequencyData(freqData);
        const nextBars: number[] = [];
        for (let i = 0; i < 18; i++) {
          const val = freqData[i % freqData.length] || 0;
          const pct = Math.max(14, Math.min(100, Math.round((val / 255) * 100)));
          nextBars.push(pct);
        }
        setLiveBars(nextBars);
        animFrameRef.current = requestAnimationFrame(updateBars);
      };
      animFrameRef.current = requestAnimationFrame(updateBars);
    } catch {
      // Degradação graciosa se AudioContext falhar
    }
  }, []);

  const handleStartRecording = async () => {
    setErrorMsg(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setErrorMsg('Seu navegador não suporta gravação de microfone neste ambiente.');
      return;
    }

    try {
      cleanupRecordingHardware();
      if (previewAudioElRef.current) {
        previewAudioElRef.current.pause();
      }
      setAudioPlaying(false);

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1
        }
      });

      mediaStreamRef.current = stream;
      cancelDiscardRef.current = false;
      audioChunksRef.current = [];

      let selectedMime = '';
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported) {
        if (MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')) {
          selectedMime = 'audio/ogg;codecs=opus';
        } else if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
          selectedMime = 'audio/webm;codecs=opus';
        } else if (MediaRecorder.isTypeSupported('audio/webm')) {
          selectedMime = 'audio/webm';
        } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
          selectedMime = 'audio/mp4';
        }
      }

      const recorder = new MediaRecorder(
        stream,
        selectedMime ? { mimeType: selectedMime, audioBitsPerSecond: 48000 } : undefined
      );
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const shouldDiscard = cancelDiscardRef.current;
        const mimeUsed = recorder.mimeType || selectedMime || 'audio/webm;codecs=opus';
        const chunks = [...audioChunksRef.current];
        audioChunksRef.current = [];

        if (mediaStreamRef.current) {
          mediaStreamRef.current.getTracks().forEach((t) => t.stop());
          mediaStreamRef.current = null;
        }
        if (audioContextRef.current) {
          audioContextRef.current.close().catch(() => {});
          audioContextRef.current = null;
        }
        if (animFrameRef.current !== null) {
          cancelAnimationFrame(animFrameRef.current);
          animFrameRef.current = null;
        }

        if (shouldDiscard || chunks.length === 0) {
          setAudioStatus('idle');
          setRecordingSeconds(0);
          return;
        }

        setAudioStatus('converting');
        try {
          const rawBlob = new Blob(chunks, { type: mimeUsed });
          const readyFile = await normalizeAudioBlobForWhatsApp(rawBlob);
          const localBlobUrl = URL.createObjectURL(readyFile);
          setRecordedAudioFile(readyFile);
          setAttachedMediaSpec(null);
          setAudioPreviewUrl((prev) => {
            revokePreviewBlobUrl(prev);
            return localBlobUrl;
          });
          setAudioCurrentTime(0);
          setAudioStatus('ready');
        } catch (convErr: any) {
          setErrorMsg(convErr?.message || 'Não foi possível processar o áudio gravado. Tente gravar novamente.');
          setAudioStatus('idle');
        }
      };

      recorder.start(250);
      setRecordingSeconds(0);
      setAudioStatus('recording');
      startVoiceAnalyzer(stream);

      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch (micErr: any) {
      const denied = String(micErr?.name || '').includes('NotAllowed') || String(micErr?.message || '').toLowerCase().includes('permission');
      setErrorMsg(
        denied
          ? 'Permissão de microfone negada. Libere o ícone de microfone na barra de endereço do navegador.'
          : 'Não foi possível acessar o microfone. Verifique se há um microfone conectado.'
      );
      setAudioStatus('idle');
    }
  };

  const handlePauseOrResumeRecording = () => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;

    if (rec.state === 'recording') {
      rec.pause();
      setAudioStatus('paused');
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
      }
    } else if (rec.state === 'paused') {
      rec.resume();
      setAudioStatus('recording');
      if (recordingTimerRef.current) clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    }
  };

  const handleFinishRecording = () => {
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      cancelDiscardRef.current = false;
      rec.stop();
    }
  };

  const handleDiscardAudio = () => {
    cleanupRecordingHardware();
    if (previewAudioElRef.current) {
      previewAudioElRef.current.pause();
    }
    setAudioPlaying(false);
    setRecordedAudioFile(null);
    if (attachedMediaSpec && String(attachedMediaSpec.type).toLowerCase() === 'audio') {
      setAttachedMediaSpec(null);
    }
    setAudioPreviewUrl((prev) => {
      revokePreviewBlobUrl(prev);
      return null;
    });
    setRecordingSeconds(0);
    setAudioCurrentTime(0);
    setAudioDuration(0);
    setAudioStatus('idle');
  };

  const handleUploadAudioFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    if (file.size > 25 * 1024 * 1024) {
      setErrorMsg('O arquivo de áudio excede o limite de 25 MB.');
      return;
    }

    setAudioStatus('converting');
    try {
      const normalizedFile = await normalizeAudioBlobForWhatsApp(file, file.name);
      const localUrl = URL.createObjectURL(normalizedFile);
      setRecordedAudioFile(normalizedFile);
      setAttachedMediaSpec(null);
      setAudioPreviewUrl((prev) => {
        revokePreviewBlobUrl(prev);
        return localUrl;
      });
      setAudioCurrentTime(0);
      setAudioStatus('ready');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Formato de áudio não suportado.');
      setAudioStatus('idle');
    }
  };

  const togglePreviewPlayback = () => {
    const el = previewAudioElRef.current;
    if (!el) return;
    if (audioPlaying) {
      el.pause();
      setAudioPlaying(false);
    } else {
      el.playbackRate = playbackRate;
      el.play().then(() => setAudioPlaying(true)).catch(() => setAudioPlaying(false));
    }
  };

  const cyclePlaybackRate = () => {
    const next: 1 | 1.5 | 2 = playbackRate === 1 ? 1.5 : playbackRate === 1.5 ? 2 : 1;
    setPlaybackRate(next);
    if (previewAudioElRef.current) {
      previewAudioElRef.current.playbackRate = next;
    }
  };

  const handleApplyPreset = (preset: { id: string; date: Date }) => {
    const { dateStr: d, timeStr: t } = toDateInputStrings(preset.date);
    setDateStr(d);
    setTimeStr(t);
    setSelectedPresetId(preset.id);
  };

  const handleAutoAdjustBusinessHour = () => {
    if (!scheduledDateObj) return;
    const adjusted = adjustToNextBusinessHour(scheduledDateObj);
    const { dateStr: d, timeStr: t } = toDateInputStrings(adjusted);
    setDateStr(d);
    setTimeStr(t);
    setSelectedPresetId('next_business');
  };

  const hasReadyAudio = audioStatus === 'ready' && Boolean(recordedAudioFile || (attachedMediaSpec && String(attachedMediaSpec.type).toLowerCase() === 'audio'));
  const hasNonAudioAttachment = Boolean(attachedMediaSpec && String(attachedMediaSpec.type).toLowerCase() !== 'audio');
  const hasUnsavedContent = messageText.trim().length > 0 || Boolean(recordedAudioFile) || audioStatus === 'recording' || audioStatus === 'paused';

  const handleBackdropClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (saving || audioStatus === 'recording' || audioStatus === 'paused' || audioStatus === 'converting') {
      return;
    }
    if (hasUnsavedContent && !editingItem) {
      const ok = window.confirm('Descartar a mensagem/áudio em preenchimento e fechar o agendamento?');
      if (!ok) return;
    }
    handleSafeClose();
  };

  const handleSafeClose = () => {
    if (saving) return;
    cleanupRecordingHardware();
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !tenantId) return;
    setErrorMsg(null);

    if (audioStatus === 'recording' || audioStatus === 'paused') {
      setErrorMsg('Finalize a gravação do áudio (botão Concluir) antes de confirmar o agendamento.');
      return;
    }

    if (!selectedContact) {
      setErrorMsg('Selecione o contato destinatário que receberá o disparo agendado.');
      return;
    }

    const cleanText = messageText.trim();
    if (!cleanText && !hasReadyAudio && !hasNonAudioAttachment) {
      setErrorMsg('Digite uma mensagem de texto ou grave um áudio antes de confirmar o agendamento.');
      return;
    }

    if (!scheduledDateObj) {
      setErrorMsg('Informe uma data e horário válidos.');
      return;
    }

    let finalTargetDate = scheduledDateObj;
    if (businessHoursOnly && !isWithinBusinessHours(finalTargetDate).isBusinessHours) {
      finalTargetDate = adjustToNextBusinessHour(finalTargetDate);
    }

    if (finalTargetDate.getTime() <= Date.now() - 30000) {
      setErrorMsg('O horário de agendamento precisa estar no futuro.');
      return;
    }

    setSaving(true);
    try {
      // 1. Se houver um novo áudio gravado/anexado localmente, faz upload seguro para `chat_media`
      let finalMedia = attachedMediaSpec;
      if (recordedAudioFile) {
        setSavingPhase('Salvando áudio na nuvem...');
        const ext = recordedAudioFile.name.split('.').pop()?.toLowerCase() || 'ogg';
        const rand = Math.random().toString(36).slice(2, 8);
        const fileNameOnly = `scheduled_ptt_audio_${Date.now()}_${rand}.${ext}`;
        const storagePath = `${tenantId}/scheduled_audio/${fileNameOnly}`;

        const { error: uploadErr } = await supabase.storage
          .from('chat_media')
          .upload(storagePath, recordedAudioFile, {
            upsert: true,
            contentType: recordedAudioFile.type || 'audio/ogg'
          });

        if (uploadErr) {
          throw new Error(`Falha ao armazenar o áudio gravado: ${uploadErr.message}`);
        }

        const { data: pubData } = supabase.storage.from('chat_media').getPublicUrl(storagePath);
        if (!pubData?.publicUrl) {
          throw new Error('Não foi possível obter a URL segura do áudio agendado.');
        }

        finalMedia = {
          url: pubData.publicUrl,
          type: 'audio',
          name: fileNameOnly
        };
      }

      setSavingPhase('Programando disparo...');

      // 2. Resolve instance_id da conversa ou da caixa ativa da empresa
      let resolvedInstanceId = selectedContact.instanceId || null;
      const resolvedInstanceName =
        selectedContact.instanceName || activeChannelFilter || connectedInstanceName || null;

      const isUuid = (v?: string | null) =>
        Boolean(v && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v));

      if (!isUuid(resolvedInstanceId)) {
        if (isUuid(resolvedInstanceName)) {
          resolvedInstanceId = resolvedInstanceName;
        } else {
          const { data: instRows } = await supabase
            .from('whatsapp_instances')
            .select('id, instance_name, display_name, status')
            .eq('tenant_id', tenantId);
          if (instRows && instRows.length > 0) {
            const match =
              instRows.find(
                (i) =>
                  i.id === resolvedInstanceName ||
                  i.instance_name === resolvedInstanceName ||
                  i.display_name === resolvedInstanceName
              ) ||
              instRows.find((i) => i.status === 'connected') ||
              instRows[0];
            resolvedInstanceId = match?.id || null;
          }
        }
      }

      const targetIso = finalTargetDate.toISOString();
      const endIso = new Date(finalTargetDate.getTime() + 30 * 60 * 1000).toISOString();
      const currentUserEmail =
        localStorage.getItem('current_user_email') ||
        sessionStorage.getItem('current_user_email') ||
        'Operador';

      const realContactUuid = isUuid(selectedContact.contactId)
        ? selectedContact.contactId
        : isUuid(getRealContactId(selectedContact.id))
          ? getRealContactId(selectedContact.id)
          : null;

      const isAudioDispatch = Boolean(finalMedia && String(finalMedia.type).toLowerCase() === 'audio');
      const apptTitle = isAudioDispatch && cleanText
        ? `💬+🎙️ Texto e Áudio Agendados: ${selectedContact.name}`
        : isAudioDispatch
          ? `🎙️ Áudio WhatsApp Agendado: ${selectedContact.name}`
          : `💬 WhatsApp Agendado: ${selectedContact.name}`;
      const apptNotes = isAudioDispatch && !cleanText
        ? '🎙️ Mensagem de voz gravada para envio automático via WhatsApp.'
        : isAudioDispatch
          ? `${cleanText}\n\n[+ 🎙️ Áudio de voz anexado]`
          : cleanText;

      let appointmentId = editingItem?.appointment_id || null;
      try {
        if (appointmentId) {
          await supabase
            .from('appointments')
            .update({
              title: apptTitle,
              notes: apptNotes,
              start_time: targetIso,
              end_time: endIso,
              status: 'scheduled'
            })
            .eq('id', appointmentId);
        } else {
          const { data: apptData } = await supabase
            .from('appointments')
            .insert([
              {
                tenant_id: tenantId,
                contact_id: realContactUuid,
                title: apptTitle,
                notes: apptNotes,
                start_time: targetIso,
                end_time: endIso,
                status: 'scheduled',
                checklist_items: []
              }
            ])
            .select('id')
            .maybeSingle();
          if (apptData?.id) {
            appointmentId = apptData.id;
          }
        }
      } catch {
        // Caso appointments tenha restrição específica, não impede o agendamento da mensagem
      }

      const payloads = buildScheduledSubmissionPayloads({
        tenantId,
        instanceId: resolvedInstanceId,
        instanceName: resolvedInstanceName,
        conversationId: selectedContact.id,
        contactId: realContactUuid || selectedContact.id,
        contactName: selectedContact.name,
        contactPhone: selectedContact.phone,
        chatJid: selectedContact.whatsappJid,
        messageText: cleanText,
        media: finalMedia,
        scheduledAtIso: targetIso,
        businessHoursOnly,
        createdBy: currentUserEmail,
        appointmentId,
        isEditing: Boolean(editingItem?.id),
        nowIso: new Date().toISOString()
      });

      let savedRow: ScheduledMessageRow | null = null;
      if (editingItem?.id) {
        const { data, error } = await supabase
          .from('scheduled_messages')
          .update(payloads[0])
          .eq('id', editingItem.id)
          .select('*')
          .single();
        if (error) throw error;
        savedRow = data as ScheduledMessageRow;
      } else {
        const { data, error } = await supabase
          .from('scheduled_messages')
          .insert(payloads)
          .select('*');
        if (error) throw error;
        savedRow = (Array.isArray(data) ? data[0] : data) as ScheduledMessageRow;
      }

      fetchAppointments();
      window.dispatchEvent(new CustomEvent('scheduled-messages-updated'));
      window.dispatchEvent(
        new CustomEvent('toast', {
          detail: {
            message: isAudioDispatch && cleanText
              ? `📅 Texto + Áudio agendados para ${formatScheduledShortPtBr(finalTargetDate)}!`
              : isAudioDispatch
                ? `🎙️ Áudio agendado para ${formatScheduledShortPtBr(finalTargetDate)}!`
                : `📅 Mensagem agendada para ${formatScheduledShortPtBr(finalTargetDate)}!`,
            type: 'success',
            duration: 4500
          }
        })
      );

      if (savedRow) {
        onScheduledSuccess?.(savedRow);
      }
      cleanupRecordingHardware();
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Não foi possível salvar o agendamento da mensagem.');
    } finally {
      setSaving(false);
      setSavingPhase('');
    }
  };

  if (!isOpen) return null;

  const contentBadgeLabel =
    hasReadyAudio && messageText.trim().length > 0
      ? 'Texto + Áudio PTT'
      : hasReadyAudio
        ? 'Áudio PTT'
        : 'Mensagem de Texto';

  return createPortal(
    <div
      className="fixed inset-0 z-[100000] bg-black/75 backdrop-blur-md flex items-end sm:items-center justify-center p-0 sm:p-5 animate-in fade-in duration-200 overflow-x-hidden"
      onClick={handleBackdropClick}
    >
      <div
        className="w-full sm:max-w-2xl max-h-[94dvh] sm:max-h-[90vh] bg-white/95 dark:bg-[#111b21]/95 backdrop-blur-xl border-t sm:border border-black/5 dark:border-white/10 rounded-t-[32px] sm:rounded-3xl shadow-[0_20px_70px_rgba(0,0,0,0.45)] flex flex-col overflow-hidden text-slate-900 dark:text-slate-100 animate-in slide-in-from-bottom sm:zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Indicador ergonômico de Bottom Sheet para Mobile */}
        <div className="sm:hidden pt-2.5 pb-1 flex justify-center shrink-0">
          <div className="w-11 h-1.5 rounded-full bg-slate-300 dark:bg-white/20" />
        </div>

        {/* Header Premium Glassmorphic */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200/70 dark:border-white/10 bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-indigo-500/10 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-[#00a884] to-teal-600 flex items-center justify-center text-white shadow-lg shadow-emerald-500/25 shrink-0">
              <CalendarClock size={21} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-black tracking-tight text-slate-900 dark:text-white truncate">
                  {editingItem ? 'Editar Disparo Agendado' : 'Agendar Envio de Mensagem WhatsApp'}
                </h2>
                <span className="text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                  {contentBadgeLabel}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-[#aebac1] truncate">
                Programe mensagens de texto e notas de voz gravadas para o horário ideal
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleSafeClose}
            aria-label="Fechar janela de agendamento"
            className="w-10 h-10 rounded-2xl bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white flex items-center justify-center transition-all active:scale-95 cursor-pointer shrink-0"
          >
            <X size={18} />
          </button>
        </div>

        {/* Form com Corpo Rolável + Rodapé Sticky Sempre Visível */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0 overflow-hidden">
          <div className="flex-1 overflow-y-auto overflow-x-hidden px-4 sm:px-6 py-4 space-y-4 custom-scrollbar">
            {errorMsg && (
              <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-200 text-xs font-medium flex items-start gap-2.5 animate-in fade-in duration-150">
                <AlertTriangle size={16} className="text-rose-500 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{errorMsg}</span>
              </div>
            )}

            {/* 1. Destinatário / Contato */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="uppercase text-[10px] font-black tracking-wider text-slate-500 dark:text-[#aebac1]">
                  1. Contato Destinatário
                </span>
                {selectedContact && !isPickingContact && (
                  <button
                    type="button"
                    onClick={() => setIsPickingContact(true)}
                    className="text-xs font-bold text-[#00a884] hover:text-emerald-400 hover:underline transition-colors cursor-pointer"
                  >
                    Trocar contato
                  </button>
                )}
              </div>

              {selectedContact && !isPickingContact ? (
                <div className="p-3 rounded-2xl bg-gradient-to-r from-emerald-500/10 to-teal-500/5 border border-emerald-500/25 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#00a884] to-teal-600 text-white font-black text-xs flex items-center justify-center shrink-0 shadow-sm">
                      {selectedContact.name.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-slate-900 dark:text-white truncate">
                        {selectedContact.name}
                      </div>
                      <div className="text-xs text-slate-600 dark:text-[#aebac1] truncate">
                        WhatsApp: {selectedContact.phone}
                      </div>
                    </div>
                  </div>
                  <span className="text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 shrink-0 flex items-center gap-1">
                    <CheckCircle2 size={11} />
                    Selecionado
                  </span>
                </div>
              ) : (
                <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50/90 dark:bg-[#182229]/90 p-3 space-y-2.5">
                  <div className="relative">
                    <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={contactSearch}
                      onChange={(e) => setContactSearch(e.target.value)}
                      placeholder="Buscar contato por nome ou número de WhatsApp..."
                      className="w-full min-h-[44px] pl-10 pr-3 py-2 text-xs rounded-xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 outline-none focus:border-[#00a884] focus:ring-4 focus:ring-emerald-500/10 transition-all"
                    />
                  </div>
                  <div className="max-h-40 overflow-y-auto space-y-1 custom-scrollbar">
                    {searchingDb && (
                      <div className="p-2 text-xs text-slate-400 flex items-center gap-2">
                        <Loader2 size={13} className="animate-spin text-[#00a884]" />
                        Buscando contatos...
                      </div>
                    )}
                    {combinedContactOptions.map((c) => (
                      <button
                        key={`${c.id}-${c.phone}`}
                        type="button"
                        onClick={() => {
                          setSelectedContact(c);
                          setIsPickingContact(false);
                        }}
                        className="w-full min-h-[44px] text-left px-3 py-2 rounded-xl hover:bg-[#00a884]/15 active:scale-[0.99] flex items-center justify-between gap-2 transition-all cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                            {c.name}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">{c.phone}</div>
                        </div>
                        <span className="text-[10px] font-bold text-[#00a884] shrink-0">Selecionar →</span>
                      </button>
                    ))}
                    {combinedContactOptions.length === 0 && !searchingDb && (
                      <div className="p-3 text-center text-xs text-slate-400">
                        Nenhum contato encontrado. Digite o nome ou telefone acima.
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* 2. Conteúdo da Mensagem (Texto + Estúdio de Gravação de Áudio PTT) */}
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="uppercase text-[10px] font-black tracking-wider text-slate-500 dark:text-[#aebac1] flex items-center gap-1.5">
                  <MessageSquare size={12} className="text-[#00a884]" />
                  <span>2. Conteúdo que será enviado (Texto e/ou Áudio)</span>
                </span>
                <span className="text-[11px] font-semibold text-slate-400">
                  {messageText.length} caracteres
                </span>
              </div>

              <textarea
                rows={3}
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                placeholder={
                  hasReadyAudio
                    ? 'Opcional: digite um texto complementar (será enviado logo antes do áudio gravado)...'
                    : 'Digite a mensagem que será disparada automaticamente no horário agendado...'
                }
                className="w-full p-3.5 text-sm rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 outline-none focus:border-[#00a884] focus:ring-4 focus:ring-emerald-500/10 resize-y text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 leading-relaxed transition-all"
              />

              {/* Estúdio de Voz / Áudio Agendado */}
              <div className="rounded-2xl border border-slate-200/90 dark:border-white/10 bg-gradient-to-br from-slate-50 via-white to-emerald-500/5 dark:from-[#182229] dark:via-[#141e24] dark:to-emerald-950/20 p-3.5 transition-all">
                <input
                  ref={audioFileInputRef}
                  type="file"
                  accept="audio/*,.ogg,.opus,.mp3,.wav,.m4a,.aac"
                  onChange={handleUploadAudioFile}
                  className="hidden"
                />

                {audioStatus === 'idle' && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/25 text-[#00a884] flex items-center justify-center shrink-0">
                        <Mic size={19} />
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                          Mensagem de Voz (Áudio WhatsApp PTT)
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-[#aebac1]">
                          Grave sua voz agora ou envie um áudio pronto para disparar no horário programado
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => audioFileInputRef.current?.click()}
                        className="min-h-[44px] px-3 py-2 rounded-xl bg-slate-200/70 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 text-slate-700 dark:text-slate-200 font-bold text-xs flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer"
                        title="Escolher arquivo de áudio do computador"
                      >
                        <Upload size={14} />
                        <span>Subir Áudio</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleStartRecording}
                        className="min-h-[44px] px-4 py-2 rounded-xl bg-gradient-to-r from-[#00a884] to-teal-600 hover:from-[#008f6f] hover:to-teal-500 text-white font-black text-xs flex items-center gap-2 shadow-md shadow-emerald-500/20 hover:scale-[1.02] active:scale-95 transition-all cursor-pointer"
                      >
                        <Mic size={15} />
                        <span>Gravar Áudio</span>
                      </button>
                    </div>
                  </div>
                )}

                {(audioStatus === 'recording' || audioStatus === 'paused') && (
                  <div className="space-y-3 animate-in fade-in duration-150">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <span
                          className={`w-3 h-3 rounded-full ${
                            audioStatus === 'recording'
                              ? 'bg-rose-500 animate-pulse shadow-[0_0_10px_rgba(244,63,94,0.8)]'
                              : 'bg-amber-400'
                          }`}
                        />
                        <span className="text-xs font-black uppercase tracking-wider text-slate-800 dark:text-white">
                          {audioStatus === 'recording' ? 'Gravando Voz...' : 'Gravação Pausada'}
                        </span>
                      </div>
                      <span className="font-mono text-sm font-black px-2.5 py-1 rounded-lg bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/25">
                        {formatAudioDurationMmSs(recordingSeconds)}
                      </span>
                    </div>

                    {/* Visualizador de Frequência de Voz em Tempo Real */}
                    <div className="h-11 px-3 rounded-xl bg-black/5 dark:bg-[#0b141a]/80 border border-black/5 dark:border-white/5 flex items-center justify-between gap-1">
                      {liveBars.map((heightPct, idx) => (
                        <div
                          key={idx}
                          className={`flex-1 rounded-full transition-all duration-75 ${
                            audioStatus === 'recording'
                              ? 'bg-gradient-to-t from-[#00a884] to-emerald-300'
                              : 'bg-slate-400/50'
                          }`}
                          style={{ height: `${audioStatus === 'recording' ? heightPct : 22}%` }}
                        />
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={handleDiscardAudio}
                        className="min-h-[44px] px-3.5 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-300 font-bold text-xs flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer"
                      >
                        <Trash2 size={14} />
                        <span>Descartar</span>
                      </button>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handlePauseOrResumeRecording}
                          className="min-h-[44px] px-3.5 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 border border-amber-500/30 font-bold text-xs flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer"
                        >
                          {audioStatus === 'recording' ? <Pause size={14} /> : <Play size={14} />}
                          <span>{audioStatus === 'recording' ? 'Pausar' : 'Continuar'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={handleFinishRecording}
                          className="min-h-[44px] px-4 py-2 rounded-xl bg-gradient-to-r from-[#00a884] to-teal-600 hover:from-[#008f6f] hover:to-teal-500 text-white font-black text-xs flex items-center gap-1.5 shadow-md shadow-emerald-500/20 active:scale-95 transition-all cursor-pointer"
                        >
                          <Square size={13} className="fill-current" />
                          <span>Concluir e Ouvir</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {audioStatus === 'converting' && (
                  <div className="py-3 flex items-center justify-center gap-2.5 text-xs font-bold text-[#00a884]">
                    <Loader2 size={16} className="animate-spin" />
                    <span>Otimizando áudio para formato de voz nativo do WhatsApp (OGG Opus)...</span>
                  </div>
                )}

                {audioStatus === 'ready' && audioPreviewUrl && (
                  <div className="space-y-2.5 animate-in fade-in duration-150">
                    <audio
                      ref={previewAudioElRef}
                      src={audioPreviewUrl}
                      preload="metadata"
                      onLoadedMetadata={(ev) => {
                        const dur = ev.currentTarget.duration;
                        if (Number.isFinite(dur) && dur > 0) setAudioDuration(dur);
                      }}
                      onTimeUpdate={(ev) => {
                        setAudioCurrentTime(ev.currentTarget.currentTime || 0);
                        const dur = ev.currentTarget.duration;
                        if (Number.isFinite(dur) && dur > 0) setAudioDuration(dur);
                      }}
                      onEnded={() => {
                        setAudioPlaying(false);
                        setAudioCurrentTime(0);
                      }}
                      className="hidden"
                    />

                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 flex items-center gap-1">
                          <Volume2 size={11} />
                          Áudio Gravado Pronto (PTT)
                        </span>
                        {messageText.trim().length > 0 && (
                          <span className="text-[10px] font-bold text-indigo-600 dark:text-indigo-300">
                            ✨ Será enviado junto com o texto acima
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={handleStartRecording}
                          className="px-2.5 py-1.5 rounded-xl bg-slate-200/80 dark:bg-white/10 hover:bg-slate-300/80 dark:hover:bg-white/15 text-slate-700 dark:text-slate-200 font-bold text-[11px] flex items-center gap-1 transition-all active:scale-95 cursor-pointer"
                          title="Gravar novamente pelo microfone"
                        >
                          <RotateCcw size={12} />
                          <span>Regravar</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleDiscardAudio}
                          className="p-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 transition-all active:scale-95 cursor-pointer"
                          title="Remover áudio do agendamento"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    <div className="p-2.5 rounded-2xl bg-emerald-500/10 dark:bg-[#0b141a]/85 border border-emerald-500/25 flex items-center gap-3">
                      <button
                        type="button"
                        onClick={togglePreviewPlayback}
                        className="w-11 h-11 rounded-full bg-[#00a884] hover:bg-[#008f6f] text-white flex items-center justify-center shrink-0 shadow-md shadow-emerald-500/25 active:scale-95 transition-all cursor-pointer"
                        aria-label={audioPlaying ? 'Pausar prévia do áudio' : 'Ouvir prévia do áudio'}
                      >
                        {audioPlaying ? <Pause size={18} /> : <Play size={18} className="ml-0.5" />}
                      </button>

                      <div className="flex-1 min-w-0 space-y-1">
                        <input
                          type="range"
                          min={0}
                          max={audioDuration > 0 ? audioDuration : Math.max(recordingSeconds, 1)}
                          step={0.1}
                          value={audioCurrentTime}
                          onChange={(ev) => {
                            const nextVal = Number(ev.target.value);
                            setAudioCurrentTime(nextVal);
                            if (previewAudioElRef.current) {
                              previewAudioElRef.current.currentTime = nextVal;
                            }
                          }}
                          className="w-full accent-[#00a884] cursor-pointer h-1.5 rounded-lg"
                        />
                        <div className="flex items-center justify-between text-[11px] font-mono text-slate-600 dark:text-[#aebac1]">
                          <span>{formatAudioDurationMmSs(audioCurrentTime)}</span>
                          <span>
                            {formatAudioDurationMmSs(audioDuration > 0 ? audioDuration : recordingSeconds)}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={cyclePlaybackRate}
                        className="px-2.5 py-1.5 rounded-xl bg-black/10 dark:bg-white/10 hover:bg-black/15 dark:hover:bg-white/15 text-xs font-black text-slate-800 dark:text-white shrink-0 active:scale-95 transition-all cursor-pointer"
                        title="Velocidade da reprodução"
                      >
                        {playbackRate}x
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {hasNonAudioAttachment && attachedMediaSpec && (
                <div className="p-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/25 flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-indigo-700 dark:text-indigo-200 truncate">
                    📎 Anexo incluído: {attachedMediaSpec.name || attachedMediaSpec.type}
                  </span>
                  <button
                    type="button"
                    onClick={() => setAttachedMediaSpec(null)}
                    className="text-rose-500 hover:underline font-bold text-[11px] shrink-0 cursor-pointer"
                  >
                    Remover
                  </button>
                </div>
              )}
            </div>

            {/* 3. Atalhos Inteligentes de Horário Comercial (Sem truncamento) */}
            <div className="space-y-2">
              <div className="uppercase text-[10px] font-black tracking-wider text-slate-500 dark:text-[#aebac1] flex items-center gap-1.5">
                <Briefcase size={12} className="text-[#00a884]" />
                <span>3. Atalhos Rápidos (Foco em Horário Comercial)</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {presets.map((preset) => {
                  const active = selectedPresetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleApplyPreset(preset)}
                      className={`min-h-[54px] p-3 rounded-2xl border text-left transition-all active:scale-[0.98] cursor-pointer flex items-center justify-between gap-2 ${
                        active
                          ? 'bg-[#00a884]/15 border-[#00a884] text-slate-900 dark:text-white shadow-sm ring-2 ring-[#00a884]/20'
                          : 'bg-slate-50 dark:bg-[#182229] border-slate-200 dark:border-white/10 hover:border-[#00a884]/50 hover:-translate-y-0.5 text-slate-700 dark:text-slate-200'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-extrabold flex items-center gap-1.5 leading-snug">
                          {preset.id === 'next_business' && <Sparkles size={13} className="text-[#00a884] shrink-0" />}
                          <span className="break-words">{preset.label}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-[#aebac1] mt-0.5">
                          {preset.sublabel}
                        </div>
                      </div>
                      {preset.isBusinessBadge && (
                        <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 shrink-0">
                          Comercial
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 4. Escolha Personalizada de Dia e Hora */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <Calendar size={13} className="text-[#00a884]" />
                  Dia do Envio
                </label>
                <input
                  type="date"
                  value={dateStr}
                  onChange={(e) => {
                    setDateStr(e.target.value);
                    setSelectedPresetId('custom');
                  }}
                  className="w-full min-h-[48px] px-3.5 py-2.5 text-xs font-bold rounded-2xl bg-slate-50 dark:bg-[#182229] dark:[color-scheme:dark] border border-slate-200 dark:border-white/10 outline-none focus:border-[#00a884] focus:ring-4 focus:ring-emerald-500/10 transition-all"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  <Clock size={13} className="text-[#00a884]" />
                  Hora do Disparo
                </label>
                <input
                  type="time"
                  value={timeStr}
                  onChange={(e) => {
                    setTimeStr(e.target.value);
                    setSelectedPresetId('custom');
                  }}
                  className="w-full min-h-[48px] px-3.5 py-2.5 text-xs font-bold rounded-2xl bg-slate-50 dark:bg-[#182229] dark:[color-scheme:dark] border border-slate-200 dark:border-white/10 outline-none focus:border-[#00a884] focus:ring-4 focus:ring-emerald-500/10 transition-all"
                />
              </div>
            </div>

            {/* 5. Proteção de Horário Comercial */}
            <div className="rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <ShieldCheck size={18} className="text-[#00a884] shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                      Garantir envio apenas em Horário Comercial (Seg–Sex, 08h às 18h)
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-[#aebac1]">
                      Se cair à noite ou fim de semana, ajusta automaticamente para 08:30 do próximo dia útil.
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={businessHoursOnly}
                  onClick={() => setBusinessHoursOnly(!businessHoursOnly)}
                  className={`w-12 h-7 rounded-full transition-colors p-1 shrink-0 cursor-pointer ${
                    businessHoursOnly ? 'bg-[#00a884]' : 'bg-slate-300 dark:bg-white/20'
                  }`}
                >
                  <div
                    className={`w-5 h-5 rounded-full bg-white shadow-md transition-transform ${
                      businessHoursOnly ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {scheduledDateObj && businessCheck && !businessCheck.isBusinessHours && (
                <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-200">
                  <div className="flex items-center gap-2">
                    <AlertTriangle size={14} className="text-amber-500 shrink-0" />
                    <span>
                      <strong>{businessCheck.reason}.</strong>{' '}
                      {businessHoursOnly
                        ? `Ao salvar, será ajustado para ${formatScheduledShortPtBr(adjustToNextBusinessHour(scheduledDateObj))}.`
                        : 'O cliente receberá fora do horário comercial.'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleAutoAdjustBusinessHour}
                    className="min-h-[36px] px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[11px] shrink-0 active:scale-95 transition-all cursor-pointer"
                  >
                    Ajustar p/ 08:30 útil
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Rodapé Sticky Glassmorphic Sempre Visível (Corrige corte de botões em telas menores) */}
          <div className="shrink-0 px-4 sm:px-6 py-3.5 border-t border-slate-200/80 dark:border-white/10 bg-white/95 dark:bg-[#0b141a]/95 backdrop-blur-md flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              {effectiveTargetDate ? (
                <div className="flex flex-col">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                    Resumo do Disparo ({contentBadgeLabel})
                  </span>
                  <span className="text-xs font-black text-[#00a884] truncate">
                    {formatScheduledShortPtBr(effectiveTargetDate)} ({formatScheduledCountdownPtBr(effectiveTargetDate)})
                  </span>
                </div>
              ) : (
                <span className="text-xs text-slate-400">Defina a data e hora do envio</span>
              )}
            </div>

            <div className="flex items-center justify-end gap-2.5 shrink-0">
              <button
                type="button"
                onClick={handleSafeClose}
                disabled={saving}
                className="min-h-[48px] px-4 py-2.5 rounded-2xl bg-slate-100 dark:bg-white/5 hover:bg-slate-200 dark:hover:bg-white/10 text-slate-700 dark:text-slate-300 font-bold text-xs transition-all active:scale-95 disabled:opacity-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving || audioStatus === 'converting'}
                className="min-h-[48px] px-5 py-2.5 rounded-2xl bg-gradient-to-r from-[#00a884] to-teal-600 hover:from-[#008f6f] hover:to-teal-500 text-white font-black text-xs flex items-center justify-center gap-2 shadow-lg shadow-emerald-500/25 hover:scale-[1.01] active:scale-95 transition-all disabled:opacity-50 cursor-pointer"
              >
                {saving ? <Loader2 size={16} className="animate-spin" /> : <CalendarClock size={16} />}
                <span>
                  {saving
                    ? savingPhase || 'Salvando...'
                    : editingItem
                      ? 'Salvar Alterações'
                      : 'Confirmar Agendamento'}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};

interface ContactScheduledMessagesBarProps {
  tenantId: string;
  contactId: string;
  contactPhone?: string;
  onEditScheduled: (item: ScheduledMessageRow) => void;
  onOpenNewSchedule: () => void;
}

export const ContactScheduledMessagesBar: React.FC<ContactScheduledMessagesBarProps> = ({
  tenantId,
  contactId,
  contactPhone,
  onEditScheduled,
  onOpenNewSchedule
}) => {
  const [items, setItems] = useState<ScheduledMessageRow[]>([]);
  const [expanded, setExpanded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadPendingForContact = useCallback(async () => {
    if (!tenantId || !contactId) {
      setItems([]);
      return;
    }
    try {
      const realId = getRealContactId(contactId);
      const cleanPhone = String(contactPhone || '').replace(/\D/g, '');
      const { data } = await supabase
        .from('scheduled_messages')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('status', 'pending')
        .order('scheduled_at', { ascending: true });

      if (!data) {
        setItems([]);
        return;
      }

      const filtered = (data as ScheduledMessageRow[]).filter((row) => {
        if (row.conversation_id === contactId || row.contact_id === contactId || row.contact_id === realId) {
          return true;
        }
        if (cleanPhone && row.contact_phone && String(row.contact_phone).replace(/\D/g, '') === cleanPhone) {
          return true;
        }
        return false;
      });
      setItems(filtered);
    } catch {
      // Silencioso
    }
  }, [tenantId, contactId, contactPhone]);

  useEffect(() => {
    loadPendingForContact();
    const handler = () => loadPendingForContact();
    window.addEventListener('scheduled-messages-updated', handler);
    return () => window.removeEventListener('scheduled-messages-updated', handler);
  }, [loadPendingForContact]);

  const handleSendNow = async (item: ScheduledMessageRow) => {
    if (busyId) return;
    setBusyId(item.id);
    try {
      await supabase
        .from('scheduled_messages')
        .update({
          scheduled_at: new Date(Date.now() - 1000).toISOString(),
          updated_at: new Date().toISOString()
        })
        .eq('id', item.id);
      window.dispatchEvent(new CustomEvent('scheduled-messages-trigger-check'));
      setTimeout(loadPendingForContact, 1200);
    } finally {
      setBusyId(null);
    }
  };

  const handleCancel = async (item: ScheduledMessageRow) => {
    if (busyId) return;
    setBusyId(item.id);
    try {
      await supabase
        .from('scheduled_messages')
        .update({
          status: 'cancelled',
          updated_at: new Date().toISOString()
        })
        .eq('id', item.id);
      if (item.appointment_id) {
        await supabase.from('appointments').delete().eq('id', item.appointment_id);
        useChatStore.getState().fetchAppointments();
      }
      window.dispatchEvent(new CustomEvent('scheduled-messages-updated'));
      window.dispatchEvent(
        new CustomEvent('toast', {
          detail: { message: 'Agendamento cancelado.', type: 'info', duration: 3000 }
        })
      );
      await loadPendingForContact();
    } finally {
      setBusyId(null);
    }
  };

  if (items.length === 0) return null;

  const nextItem = items[0];

  return (
    <div className="mx-3 mb-2 rounded-2xl bg-gradient-to-r from-emerald-500/10 via-teal-500/10 to-indigo-500/10 border border-emerald-500/30 dark:border-emerald-500/25 shadow-sm overflow-hidden animate-in fade-in slide-in-from-bottom-2 duration-200">
      <div className="px-3.5 py-2 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
        >
          <span className="w-6 h-6 rounded-lg bg-[#00a884] text-white flex items-center justify-center shrink-0 shadow-xs">
            <CalendarClock size={13} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-extrabold text-slate-800 dark:text-slate-100 truncate">
              {items.length === 1
                ? `1 envio agendado para ${formatScheduledShortPtBr(nextItem.scheduled_at)}`
                : `${items.length} envios agendados • Próximo: ${formatScheduledShortPtBr(nextItem.scheduled_at)}`}
              <span className="ml-1.5 text-[10px] font-bold text-[#00a884]">
                ({formatScheduledCountdownPtBr(nextItem.scheduled_at)})
              </span>
            </div>
            {!expanded && (
              <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate">
                {formatScheduledItemPreview(nextItem)}
              </div>
            )}
          </div>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          {!expanded && items.length === 1 && (
            <>
              <button
                type="button"
                onClick={() => handleSendNow(nextItem)}
                disabled={busyId === nextItem.id}
                className="px-2 py-1 rounded-lg bg-[#00a884] hover:bg-[#008f6f] text-white font-bold text-[10px] flex items-center gap-1 transition-colors cursor-pointer"
                title="Disparar mensagem agora mesmo"
              >
                <Zap size={11} />
                Enviar Agora
              </button>
              <button
                type="button"
                onClick={() => onEditScheduled(nextItem)}
                className="p-1.5 rounded-lg bg-black/5 dark:bg-white/10 hover:bg-black/10 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                title="Editar data/hora, texto ou áudio"
              >
                <Edit3 size={12} />
              </button>
              <button
                type="button"
                onClick={() => handleCancel(nextItem)}
                disabled={busyId === nextItem.id}
                className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 transition-colors cursor-pointer"
                title="Cancelar agendamento"
              >
                <Trash2 size={12} />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            className="p-1 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 text-slate-500 dark:text-slate-300 cursor-pointer"
            title={expanded ? 'Recolher' : 'Ver detalhes'}
          >
            {expanded ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="px-3.5 pb-2.5 pt-1 border-t border-emerald-500/20 space-y-1.5 max-h-56 overflow-y-auto custom-scrollbar">
          {items.map((item) => (
            <div
              key={item.id}
              className="p-2.5 rounded-xl bg-white/80 dark:bg-[#111b21]/80 border border-slate-200/70 dark:border-white/10 flex items-start justify-between gap-3"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-black text-[#00a884]">
                    📅 {formatScheduledShortPtBr(item.scheduled_at)}
                  </span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                    {formatScheduledCountdownPtBr(item.scheduled_at)}
                  </span>
                  {item.business_hours_only && (
                    <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-300">
                      Horário Comercial
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap line-clamp-2">
                  {formatScheduledItemPreview(item)}
                </p>
                {item.media_url && String(item.media_type).toLowerCase() === 'audio' && (
                  <audio
                    controls
                    preload="none"
                    src={item.media_url}
                    className="h-8 w-full max-w-xs mt-1"
                  />
                )}
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => handleSendNow(item)}
                  disabled={busyId === item.id}
                  className="px-2 py-1 rounded-lg bg-[#00a884] hover:bg-[#008f6f] text-white font-bold text-[10px] flex items-center gap-1 cursor-pointer"
                >
                  <Zap size={11} />
                  Agora
                </button>
                <button
                  type="button"
                  onClick={() => onEditScheduled(item)}
                  className="p-1.5 rounded-lg bg-slate-100 dark:bg-white/10 hover:bg-slate-200 text-slate-700 dark:text-slate-200 cursor-pointer"
                  title="Editar"
                >
                  <Edit3 size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => handleCancel(item)}
                  disabled={busyId === item.id}
                  className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-500 cursor-pointer"
                  title="Cancelar"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
          <div className="pt-1 flex justify-end">
            <button
              type="button"
              onClick={onOpenNewSchedule}
              className="text-[11px] font-bold text-[#00a884] hover:underline cursor-pointer"
            >
              + Agendar outra mensagem ou áudio para este contato
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
