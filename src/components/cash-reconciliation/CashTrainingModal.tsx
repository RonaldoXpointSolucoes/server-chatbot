import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  GraduationCap,
  ListChecks,
  Pause,
  Play,
  RotateCcw,
  Search,
  SkipBack,
  SkipForward,
  Sparkles,
  Volume2,
  VolumeX,
  X
} from 'lucide-react';
import {
  findTrainingLessonById,
  getTrainingCatalogOverview
} from '../../utils/cashTrainingCatalog.mjs';
import {
  cancelTrainingSpeechSafely,
  computeTrainingCompletionStats,
  filterTrainingLessons,
  getNextRecommendedTrainingLesson,
  loadCashTrainingProgress,
  markTrainingLessonCompleted,
  resetCashTrainingProgress,
  saveCashTrainingProgress,
  speakTrainingTextSafely
} from '../../utils/cashTrainingProgressHelper.mjs';
import { CashTrainingLessonSpec, CashTrainingStage, CashTrainingStepSpec } from './CashTrainingStage';

interface TrainingLevelSpec {
  id: 'primeiros_passos' | 'basico' | 'medio' | 'avancado';
  order: number;
  label: string;
  subtitle: string;
  badgeTone?: string;
}

interface TrainingSubcategorySpec {
  id: string;
  levelId: 'primeiros_passos' | 'basico' | 'medio' | 'avancado';
  label: string;
  order: number;
}

interface CashTrainingModalProps {
  isOpen: boolean;
  tenantId: string;
  userEmail?: string;
  hasLoadedSession?: boolean;
  onClose: () => void;
  onNavigateRealTarget?: (target: CashTrainingLessonSpec['navigateTarget']) => void;
  onProgressChange?: (completedCount: number, totalCount: number) => void;
}

const SPEED_OPTIONS = [0.75, 1, 1.5] as const;

export function CashTrainingModal({
  isOpen,
  tenantId,
  userEmail = '',
  hasLoadedSession = false,
  onClose,
  onNavigateRealTarget,
  onProgressChange
}: CashTrainingModalProps) {
  const catalog = useMemo(
    () =>
      getTrainingCatalogOverview() as {
        levels: TrainingLevelSpec[];
        subcategories: TrainingSubcategorySpec[];
        lessons: CashTrainingLessonSpec[];
        totalCount: number;
      },
    []
  );

  const [progress, setProgress] = useState(() =>
    loadCashTrainingProgress(
      typeof window !== 'undefined' ? window.localStorage : undefined,
      tenantId,
      userEmail
    )
  );
  const [selectedLevelId, setSelectedLevelId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeLessonId, setActiveLessonId] = useState<string>(
    () => progress.lastLessonId || catalog.lessons[0]?.id || ''
  );
  const [stepIndex, setStepIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(true);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [practiceDoneInView, setPracticeDoneInView] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  const onProgressChangeRef = useRef(onProgressChange);
  onProgressChangeRef.current = onProgressChange;

  const stopSpeech = useCallback(() => {
    if (typeof window !== 'undefined') {
      cancelTrainingSpeechSafely(window.speechSynthesis);
    }
  }, []);

  useEffect(() => {
    stopSpeech();
    const loaded = loadCashTrainingProgress(
      typeof window !== 'undefined' ? window.localStorage : undefined,
      tenantId,
      userEmail
    );
    setProgress(loaded);
    const fallbackLessonId = catalog.lessons[0]?.id || '';
    const restoredLessonId =
      loaded.lastLessonId && findTrainingLessonById(loaded.lastLessonId)
        ? loaded.lastLessonId
        : fallbackLessonId;
    setActiveLessonId(restoredLessonId);
    setStepIndex(0);
    setPracticeDoneInView(false);
    setIsPlaying(true);
  }, [tenantId, userEmail, catalog.lessons, stopSpeech]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => setIsNarrowViewport(window.innerWidth < 768);
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const stats = useMemo(
    () =>
      computeTrainingCompletionStats(catalog.lessons, progress.completedLessonIds) as {
        totalCount: number;
        completedCount: number;
        percent: number;
        byLevel: Record<string, { total: number; completed: number; percent: number }>;
      },
    [catalog.lessons, progress.completedLessonIds]
  );

  useEffect(() => {
    onProgressChangeRef.current?.(stats.completedCount, stats.totalCount);
  }, [stats.completedCount, stats.totalCount]);

  const activeLesson = useMemo(
    () =>
      (findTrainingLessonById(activeLessonId) as CashTrainingLessonSpec | null) ||
      catalog.lessons[0],
    [activeLessonId, catalog.lessons]
  );

  const filteredLessons = useMemo(
    () =>
      filterTrainingLessons(catalog.lessons, {
        levelId: selectedLevelId,
        query: searchQuery
      }) as CashTrainingLessonSpec[],
    [catalog.lessons, selectedLevelId, searchQuery]
  );

  const groupedBySubcategory = useMemo(() => {
    const map = new Map<string, CashTrainingLessonSpec[]>();
    for (const lesson of filteredLessons) {
      const list = map.get(lesson.subcategoryId) || [];
      list.push(lesson);
      map.set(lesson.subcategoryId, list);
    }
    return catalog.subcategories
      .map((sub: TrainingSubcategorySpec) => ({
        subcategory: sub,
        level: catalog.levels.find((l: TrainingLevelSpec) => l.id === sub.levelId),
        lessons: map.get(sub.id) || []
      }))
      .filter((grp: { subcategory: TrainingSubcategorySpec; level?: TrainingLevelSpec; lessons: CashTrainingLessonSpec[] }) => grp.lessons.length > 0);
  }, [filteredLessons, catalog.subcategories, catalog.levels]);

  const safeStepIndex = Math.min(Math.max(0, stepIndex), Math.max(0, activeLesson.steps.length - 1));
  const currentStep = activeLesson.steps[safeStepIndex];
  const isAlreadyLessonCompleted = progress.completedLessonIds.includes(activeLesson.id);
  const nextRecommendedLesson = useMemo(
    () =>
      getNextRecommendedTrainingLesson(
        catalog.lessons,
        progress.completedLessonIds,
        activeLesson.id
      ) as CashTrainingLessonSpec | null,
    [catalog.lessons, progress.completedLessonIds, activeLesson.id]
  );

  const persistProgress = useCallback(
    (nextProgress: typeof progress) => {
      const saved = saveCashTrainingProgress(
        typeof window !== 'undefined' ? window.localStorage : undefined,
        tenantId,
        userEmail,
        nextProgress
      );
      setProgress(saved);
    },
    [tenantId, userEmail]
  );

  const handleClose = useCallback(() => {
    setIsPlaying(false);
    stopSpeech();
    onClose();
  }, [onClose, stopSpeech]);

  useEffect(() => {
    if (!isOpen) {
      stopSpeech();
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      stopSpeech();
    };
  }, [isOpen, handleClose, stopSpeech]);

  const advanceStepSafely = useCallback(() => {
    setStepIndex((idx) => {
      const nextIdx = idx + 1;
      return nextIdx < activeLesson.steps.length ? nextIdx : idx;
    });
  }, [activeLesson.steps.length]);

  // Reprodução automática tipo vídeo: quando voz está ativa, aguarda término da locução (com teto de segurança)
  useEffect(() => {
    if (!isOpen || !isPlaying || !currentStep) return;
    if (currentStep.phase === 'practice') {
      setIsPlaying(false);
      return;
    }
    const baseDelayMs = Math.max(1200, Math.round(currentStep.durationMs / playbackSpeed));
    const delayMs = progress.speechEnabled ? Math.max(baseDelayMs * 3, 18000) : baseDelayMs;
    const timer = window.setTimeout(advanceStepSafely, delayMs);

    return () => window.clearTimeout(timer);
  }, [isOpen, isPlaying, currentStep, playbackSpeed, progress.speechEnabled, advanceStepSafely]);

  // Narração opcional por voz pt-BR acompanhando cada passo e interrompida imediatamente ao pausar
  useEffect(() => {
    if (!isOpen || !isPlaying || !progress.speechEnabled || !currentStep || typeof window === 'undefined') {
      stopSpeech();
      return;
    }
    const textToSpeak = `${currentStep.title}. ${currentStep.whatToDo}. Resultado esperado: ${currentStep.whatToExpect}`;
    speakTrainingTextSafely(
      window.speechSynthesis,
      textToSpeak,
      playbackSpeed,
      currentStep.phase !== 'practice' ? advanceStepSafely : undefined
    );
    return () => {
      cancelTrainingSpeechSafely(window.speechSynthesis);
    };
  }, [isOpen, isPlaying, progress.speechEnabled, currentStep, playbackSpeed, stopSpeech, advanceStepSafely]);

  const handleSelectLesson = (lessonId: string) => {
    stopSpeech();
    setActiveLessonId(lessonId);
    setStepIndex(0);
    setPracticeDoneInView(false);
    setIsPlaying(true);
    setMobileMenuOpen(false);
  };

  const handleCompletePracticeStep = () => {
    setPracticeDoneInView(true);
    setIsPlaying(false);
    const updated = markTrainingLessonCompleted(progress, activeLesson.id);
    persistProgress(updated);
  };

  const handleToggleSpeech = () => {
    const nextEnabled = !progress.speechEnabled;
    if (!nextEnabled) stopSpeech();
    persistProgress({
      ...progress,
      speechEnabled: nextEnabled
    });
  };

  const handleResetProgress = () => {
    stopSpeech();
    const fresh = resetCashTrainingProgress();
    persistProgress({
      ...fresh,
      speechEnabled: progress.speechEnabled
    });
    setPracticeDoneInView(false);
  };

  if (!isOpen || typeof document === 'undefined') return null;

  const activeLevelMeta = catalog.levels.find((l: TrainingLevelSpec) => l.id === activeLesson.levelId);

  const modalContent = (
    <div
      className="fixed inset-0 z-[10000] bg-slate-950/85 backdrop-blur-md p-2 sm:p-5 flex items-center justify-center overflow-hidden"
      onClick={handleClose}
      role="dialog"
      aria-modal="true"
      aria-label="Academia de Treinamento Operacional da Conferência Caixa"
    >
      <div
        className="w-full max-w-6xl h-[94vh] max-h-[860px] rounded-3xl border border-slate-200/80 dark:border-[#2a3942] bg-[#f8fafc]/95 dark:bg-[#111b21]/95 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Cabeçalho do Estúdio */}
        <div className="shrink-0 px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#00a884] to-teal-600 text-white flex items-center justify-center shadow-md shrink-0">
              <GraduationCap size={20} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm sm:text-base font-black text-slate-900 dark:text-white truncate">
                  Academia Conferência Caixa
                </h2>
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[10.5px] font-black text-emerald-700 dark:text-emerald-300 tabular-nums">
                  {stats.completedCount}/{stats.totalCount} aulas ({stats.percent}%)
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-[#8696a0] truncate">
                Simulador interativo seguro com Zoom guiado • Nada altera seu caixa real durante o treino
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Alternar trilha de aulas"
              className="lg:hidden px-3 py-2 min-h-[42px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-xs font-bold text-slate-700 dark:text-[#e9edef] inline-flex items-center gap-1.5 active:scale-95 transition-all"
            >
              <ListChecks size={14} className="text-[#00a884]" />
              Trilha ({filteredLessons.length})
              {mobileMenuOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>

            <button
              type="button"
              onClick={handleToggleSpeech}
              title="Ligar ou desligar narração automática em voz pt-BR"
              aria-label={progress.speechEnabled ? 'Desligar narração em voz' : 'Ligar narração em voz'}
              className={`px-3 py-2 min-h-[42px] rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 active:scale-95 transition-all ${
                progress.speechEnabled
                  ? 'border-[#00a884]/50 bg-[#00a884]/15 text-[#008f6f] dark:text-[#00e5a8]'
                  : 'border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1]'
              }`}
            >
              {progress.speechEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
              <span className="hidden sm:inline">{progress.speechEnabled ? 'Voz Ligada' : 'Narrar Passos'}</span>
            </button>

            <button
              type="button"
              onClick={handleClose}
              aria-label="Fechar Academia de Treinamento"
              className="px-3 py-2 min-h-[42px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] hover:border-rose-500/50 text-xs font-bold text-slate-600 dark:text-[#aebac1] inline-flex items-center gap-1.5 active:scale-95 transition-all"
            >
              <X size={14} />
              Fechar
            </button>
          </div>
        </div>

        {/* Corpo Principal: Trilha Esquerda + Palco Cinema */}
        <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden">
          {/* Sidebar de Níveis, Subcategorias & Aulas */}
          <aside
            className={`${
              mobileMenuOpen ? 'flex max-h-[50vh]' : 'hidden lg:flex'
            } lg:w-80 xl:w-[340px] shrink-0 flex-col border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-[#2a3942] bg-white/80 dark:bg-[#111b21]/85 overflow-hidden`}
          >
            <div className="p-3 space-y-2.5 border-b border-slate-200/80 dark:border-[#2a3942]">
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e: React.ChangeEvent<HTMLInputElement>) => setSearchQuery(e.target.value)}
                  aria-label="Buscar aula na academia"
                  placeholder="Buscar aula (ex: pix, senha, gaveta)..."
                  className="w-full min-h-[42px] pl-8 pr-3 py-2 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#202c33] text-xs text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#00a884]"
                />
              </div>

              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setSelectedLevelId('all')}
                  className={`px-2 py-1 rounded-lg text-[10.5px] font-black transition-all ${
                    selectedLevelId === 'all'
                      ? 'bg-[#00a884] text-white'
                      : 'bg-slate-100 dark:bg-[#202c33] text-slate-600 dark:text-[#aebac1] hover:text-slate-900'
                  }`}
                >
                  Todos ({stats.totalCount})
                </button>
                {catalog.levels.map((lvl: TrainingLevelSpec) => {
                  const lvlStat = stats.byLevel[lvl.id] || { completed: 0, total: 0 };
                  return (
                    <button
                      key={lvl.id}
                      type="button"
                      onClick={() => setSelectedLevelId(lvl.id)}
                      className={`px-2 py-1 rounded-lg text-[10.5px] font-black transition-all ${
                        selectedLevelId === lvl.id
                          ? 'bg-[#00a884] text-white'
                          : 'bg-slate-100 dark:bg-[#202c33] text-slate-600 dark:text-[#aebac1] hover:text-slate-900'
                      }`}
                    >
                      {lvl.label} ({lvlStat.completed}/{lvlStat.total})
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              {groupedBySubcategory.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  Nenhuma aula encontrada para "{searchQuery}".
                </div>
              ) : (
                groupedBySubcategory.map(({ subcategory, level, lessons }: { subcategory: TrainingSubcategorySpec; level?: TrainingLevelSpec; lessons: CashTrainingLessonSpec[] }) => (
                  <div key={subcategory.id} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 px-1">
                      <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-[#8696a0] truncate">
                        {subcategory.label}
                      </span>
                      {selectedLevelId === 'all' && level && (
                        <span className="text-[9px] font-bold text-[#00a884] shrink-0">{level.label}</span>
                      )}
                    </div>

                    <div className="space-y-1">
                      {lessons.map((lesson: CashTrainingLessonSpec) => {
                        const isSelected = lesson.id === activeLesson.id;
                        const isDone = progress.completedLessonIds.includes(lesson.id);
                        return (
                          <button
                            key={lesson.id}
                            type="button"
                            onClick={() => handleSelectLesson(lesson.id)}
                            className={`w-full text-left px-3 py-2.5 rounded-2xl border text-xs transition-all flex items-start gap-2 active:scale-[0.99] ${
                              isSelected
                                ? 'border-[#00a884] bg-[#00a884]/12 dark:bg-[#00a884]/15 shadow-xs'
                                : 'border-slate-200/80 dark:border-[#2a3942] bg-white dark:bg-[#202c33]/75 hover:border-[#00a884]/50'
                            }`}
                          >
                            <span className="mt-0.5 shrink-0">
                              {isDone ? (
                                <CheckCircle2 size={15} className="text-emerald-500" />
                              ) : (
                                <span
                                  className={`w-4 h-4 rounded-full text-[9.5px] font-black inline-flex items-center justify-center ${
                                    isSelected
                                      ? 'bg-[#00a884] text-white'
                                      : 'bg-slate-200 dark:bg-[#2a3942] text-slate-600 dark:text-[#aebac1]'
                                  }`}
                                >
                                  {lesson.order}
                                </span>
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className={`font-bold leading-snug ${isSelected ? 'text-[#008f6f] dark:text-[#00e5a8]' : 'text-slate-800 dark:text-[#e9edef]'}`}>
                                {lesson.title}
                              </p>
                              <p className="text-[10.5px] text-slate-500 dark:text-[#8696a0] line-clamp-1 mt-0.5">
                                {lesson.summary}
                              </p>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>

            {stats.completedCount > 0 && (
              <div className="shrink-0 px-3 py-2 border-t border-slate-200 dark:border-[#2a3942] flex items-center justify-between text-[10.5px] text-slate-500">
                <span>Progresso salvo no navegador</span>
                <button
                  type="button"
                  onClick={handleResetProgress}
                  className="font-bold text-rose-500 hover:underline"
                >
                  Zerar aulas
                </button>
              </div>
            )}
          </aside>

          {/* Área Central: Cabeçalho Aula + Palco Cinema + Legenda "O que fazer / O que esperar" */}
          <main className="flex-1 min-w-0 flex flex-col overflow-hidden">
            <div className="flex-1 overflow-y-auto p-3 sm:p-5 space-y-3.5">
              {/* Título e resumo da aula selecionada */}
              <div className="flex flex-wrap items-start justify-between gap-2.5">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeLevelMeta && (
                      <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 border border-indigo-500/30 text-[10px] font-black uppercase text-indigo-700 dark:text-indigo-300">
                        {activeLevelMeta.label}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded-full bg-slate-200/80 dark:bg-[#202c33] text-[10px] font-bold text-slate-600 dark:text-[#aebac1]">
                      Aula {activeLesson.order} de {stats.totalCount} • ~{activeLesson.estimatedSeconds}s
                    </span>
                    {isAlreadyLessonCompleted && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[10px] font-black text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 size={11} /> Concluída
                      </span>
                    )}
                  </div>
                  <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-white leading-tight">
                    {activeLesson.title}
                  </h3>
                  <p className="text-xs text-slate-600 dark:text-[#aebac1]">{activeLesson.summary}</p>
                </div>

                {onNavigateRealTarget && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsPlaying(false);
                      stopSpeech();
                      onNavigateRealTarget(activeLesson.navigateTarget);
                    }}
                    className="px-3 py-2 min-h-[42px] rounded-xl border border-[#00a884]/45 bg-[#00a884]/12 hover:bg-[#00a884]/20 text-[#008f6f] dark:text-[#00e5a8] text-xs font-black inline-flex items-center gap-1.5 shrink-0 active:scale-95 transition-all"
                    title={
                      hasLoadedSession || !activeLesson.navigateTarget.requiresLoadedSession
                        ? 'Ir direto para esta área na tela real'
                        : 'Abre a área inicial para subir arquivos e praticar na tela real'
                    }
                  >
                    <ExternalLink size={13} />
                    Abrir na Tela Real
                  </button>
                )}
              </div>

              {/* Palco Cinema Animado */}
              <CashTrainingStage
                lesson={activeLesson}
                step={currentStep}
                stepIndex={safeStepIndex}
                isNarrowViewport={isNarrowViewport}
                isPracticeCompleted={practiceDoneInView || isAlreadyLessonCompleted}
                onCompletePracticeStep={handleCompletePracticeStep}
              />

              {/* Cartões Didáticos Fixos: O que fazer vs O que esperar */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-3.5 space-y-1 shadow-xs">
                  <p className="text-[10px] font-black uppercase tracking-wider text-amber-600 dark:text-amber-300 flex items-center gap-1.5">
                    <BookOpen size={12} /> O que você faz
                  </p>
                  <p className="text-xs font-semibold text-slate-800 dark:text-[#e9edef] leading-relaxed">
                    {currentStep.whatToDo}
                  </p>
                </div>
                <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/5 dark:bg-emerald-500/10 p-3.5 space-y-1 shadow-xs">
                  <p className="text-[10px] font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                    <Sparkles size={12} /> O que esperar do sistema
                  </p>
                  <p className="text-xs font-semibold text-slate-800 dark:text-[#e9edef] leading-relaxed">
                    {currentStep.whatToExpect}
                  </p>
                </div>
              </div>

              {/* Banner da Etapa Prática / Conclusão */}
              {currentStep.phase === 'practice' && (
                <div
                  className={`rounded-2xl border px-4 py-3 flex flex-wrap items-center justify-between gap-2.5 ${
                    practiceDoneInView || isAlreadyLessonCompleted
                      ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-800 dark:text-emerald-200'
                      : 'border-amber-500/45 bg-amber-500/12 text-amber-900 dark:text-amber-100'
                  }`}
                >
                  <div className="text-xs font-bold">
                    {practiceDoneInView || isAlreadyLessonCompleted ? (
                      <span className="inline-flex items-center gap-1.5 font-black">
                        <CheckCircle2 size={15} className="text-emerald-500" />
                        Etapa prática concluída! Você dominou esta operação com segurança.
                      </span>
                    ) : (
                      <span>
                        👆 <strong>Sua Vez:</strong> clique no botão amarelo piscante dentro do simulador acima para praticar.
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {!practiceDoneInView && !isAlreadyLessonCompleted && (
                      <button
                        type="button"
                        onClick={handleCompletePracticeStep}
                        className="px-3 py-2 min-h-[42px] rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-black active:scale-95 transition-all"
                      >
                        Já entendi, concluir etapa
                      </button>
                    )}
                    {(practiceDoneInView || isAlreadyLessonCompleted) && nextRecommendedLesson && (
                      <button
                        type="button"
                        onClick={() => handleSelectLesson(nextRecommendedLesson.id)}
                        className="px-3.5 py-2 min-h-[42px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] text-white text-xs font-black inline-flex items-center gap-1.5 active:scale-95 transition-all"
                      >
                        Próxima Aula: {nextRecommendedLesson.order}
                        <ArrowRight size={13} />
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Barra de Controle Estilo Player de Vídeo */}
            <div className="shrink-0 px-3 sm:px-5 py-3 border-t border-slate-200 dark:border-[#2a3942] bg-white/90 dark:bg-[#202c33]/90 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safeStepIndex === 0}
                  onClick={() => {
                    stopSpeech();
                    setIsPlaying(false);
                    setStepIndex((i) => Math.max(0, i - 1));
                  }}
                  aria-label="Passo anterior"
                  className="p-2 min-h-[42px] min-w-[42px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] disabled:opacity-40 text-slate-700 dark:text-[#e9edef] flex items-center justify-center active:scale-95 transition-all"
                  title="Passo anterior"
                >
                  <SkipBack size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (currentStep.phase === 'practice') {
                      setStepIndex(0);
                      setPracticeDoneInView(false);
                      setIsPlaying(true);
                    } else {
                      setIsPlaying((p) => {
                        if (p) stopSpeech();
                        return !p;
                      });
                    }
                  }}
                  aria-label={isPlaying ? 'Pausar treinamento' : 'Reproduzir treinamento'}
                  className="px-3.5 py-2 min-h-[42px] rounded-xl bg-[#00a884] hover:bg-[#008f6f] text-white text-xs font-black inline-flex items-center gap-1.5 shadow-sm active:scale-95 transition-all"
                >
                  {isPlaying ? <Pause size={14} /> : <Play size={14} />}
                  {isPlaying
                    ? 'Pausar'
                    : currentStep.phase === 'practice'
                      ? 'Reassistir'
                      : 'Reproduzir'}
                </button>
                <button
                  type="button"
                  disabled={safeStepIndex >= activeLesson.steps.length - 1}
                  onClick={() => {
                    stopSpeech();
                    setIsPlaying(false);
                    setStepIndex((i) => Math.min(activeLesson.steps.length - 1, i + 1));
                  }}
                  aria-label="Próximo passo"
                  className="p-2 min-h-[42px] min-w-[42px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] disabled:opacity-40 text-slate-700 dark:text-[#e9edef] flex items-center justify-center active:scale-95 transition-all"
                  title="Próximo passo"
                >
                  <SkipForward size={15} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    stopSpeech();
                    setStepIndex(0);
                    setPracticeDoneInView(false);
                    setIsPlaying(true);
                  }}
                  aria-label="Reiniciar aula"
                  className="hidden sm:inline-flex p-2 min-h-[42px] min-w-[42px] rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] text-slate-600 dark:text-[#aebac1] items-center justify-center active:scale-95 transition-all"
                  title="Reiniciar aula"
                >
                  <RotateCcw size={14} />
                </button>
              </div>

              {/* Linha do tempo por capítulos */}
              <div className="flex-1 min-w-[140px] flex items-center gap-1.5 px-1">
                {activeLesson.steps.map((stItem: CashTrainingStepSpec, idx: number) => {
                  const active = idx === safeStepIndex;
                  const passed = idx < safeStepIndex;
                  return (
                    <button
                      key={stItem.id}
                      type="button"
                      onClick={() => {
                        stopSpeech();
                        setStepIndex(idx);
                        setIsPlaying(stItem.phase !== 'practice');
                      }}
                      aria-label={`Ir para passo ${idx + 1}: ${stItem.title}`}
                      title={`${idx + 1}. ${stItem.title}`}
                      className="flex-1 min-h-[42px] flex items-center focus:outline-none group"
                    >
                      <span
                        className={`h-2.5 w-full rounded-full transition-all ${
                          active
                            ? 'bg-[#00a884] ring-2 ring-[#00a884]/30'
                            : passed
                              ? 'bg-emerald-500/60 group-hover:bg-emerald-500'
                              : 'bg-slate-200 dark:bg-[#2a3942] group-hover:bg-slate-300 dark:group-hover:bg-[#3b4a54]'
                        }`}
                      />
                    </button>
                  );
                })}
              </div>

              {/* Velocidade de reprodução */}
              <div className="flex items-center gap-1 rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#111b21] p-0.5">
                {SPEED_OPTIONS.map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => setPlaybackSpeed(spd)}
                    className={`px-2 py-1 rounded-lg text-[10.5px] font-black transition-all ${
                      playbackSpeed === spd
                        ? 'bg-[#00a884] text-white'
                        : 'text-slate-500 dark:text-[#aebac1] hover:text-slate-900'
                    }`}
                  >
                    {spd}×
                  </button>
                ))}
              </div>
            </div>
          </main>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
}
