import React from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Activity,
  AlertTriangle,
  Ban,
  Banknote,
  CalendarClock,
  CheckCheck,
  CheckCircle2,
  CreditCard,
  EyeOff,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  History,
  KeyRound,
  Landmark,
  Lock,
  MessageCircle,
  Microscope,
  MousePointerClick,
  PanelLeftOpen,
  Percent,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Table2,
  Upload,
  Zap
} from 'lucide-react';
import {
  resolveMobileSafeCameraTransform,
  resolveSpotlightBoxVisualState
} from '../../utils/cashTrainingProgressHelper.mjs';
import {
  BankOfxLogoBadge,
  C6PayLogoBadge,
  CashOriginStatusPill,
  PdvModuleBadge,
  PdvSourceBadge,
  PixLogoBadge,
  RedeLogoBadge
} from './CashSourceBadge';

export interface CashTrainingStepSpec {
  id: string;
  phase: 'overview' | 'focus' | 'action' | 'outcome' | 'practice';
  title: string;
  whatToDo: string;
  whatToExpect: string;
  durationMs: number;
  camera: { scale: number; originX: number; originY: number };
  spotlightTargetId: string;
  interactiveTargetId?: string;
  cursor?: {
    xPct: number;
    yPct: number;
    mode: 'move' | 'click' | 'drag' | 'type' | 'hidden';
    caption?: string;
  };
  sceneState?: Record<string, unknown>;
}

export interface CashTrainingLessonSpec {
  id: string;
  levelId: 'primeiros_passos' | 'basico' | 'medio' | 'avancado';
  subcategoryId: string;
  order: number;
  title: string;
  summary: string;
  estimatedSeconds: number;
  tags: string[];
  sceneVariant: string;
  navigateTarget: {
    area: 'dashboard' | 'workspace' | 'agenda';
    displayMode?: 'summary' | 'detailed';
    tab?: 'espelho' | 'pedidos' | 'tabela' | 'sugestoes' | 'faltam' | 'sobram' | 'auditoria' | 'ia';
    mirrorKey?: string;
    actionModal?: 'checklist' | 'roadmap';
    requiresLoadedSession?: boolean;
  };
  steps: CashTrainingStepSpec[];
}

interface CashTrainingStageProps {
  lesson: CashTrainingLessonSpec;
  step: CashTrainingStepSpec;
  stepIndex: number;
  isNarrowViewport: boolean;
  isPracticeCompleted: boolean;
  onCompletePracticeStep: () => void;
}

interface SpotlightBoxProps {
  id: string;
  childIds?: string[];
  step: CashTrainingStepSpec;
  isPracticeCompleted: boolean;
  onCompletePracticeStep: () => void;
  className?: string;
  children: React.ReactNode;
}

function SpotlightBox({
  id,
  childIds,
  step,
  isPracticeCompleted,
  onCompletePracticeStep,
  className = '',
  children
}: SpotlightBoxProps) {
  const isOverview = step.phase === 'overview' && step.spotlightTargetId === id;
  const { isFocused, isPracticeTarget, shouldDim } = resolveSpotlightBoxVisualState({
    id,
    childIds,
    spotlightTargetId: step.spotlightTargetId,
    interactiveTargetId: step.interactiveTargetId,
    phase: step.phase,
    isPracticeCompleted
  });
  const isTargeted = isFocused && !isPracticeTarget;

  const baseCls = `relative transition-all duration-300 ${
    shouldDim ? 'opacity-40 saturate-75' : 'opacity-100'
  } ${
    isPracticeTarget
      ? 'ring-2 ring-amber-400 shadow-[0_0_26px_rgba(251,191,36,0.45)] z-20 cursor-pointer animate-pulse'
      : isTargeted && !isOverview
        ? 'ring-2 ring-[#00a884] shadow-[0_0_24px_rgba(0,168,132,0.32)] z-10'
        : isOverview
          ? 'ring-1 ring-[#00a884]/50'
          : ''
  } ${className}`;

  if (isPracticeTarget) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={onCompletePracticeStep}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onCompletePracticeStep();
          }
        }}
        className={baseCls}
        title="Clique aqui para praticar e concluir esta aula"
      >
        <span className="pointer-events-none absolute -top-3 right-2 z-30 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[9.5px] font-black uppercase shadow-md whitespace-nowrap">
          <MousePointerClick size={10} /> Sua Vez: Clique Aqui
        </span>
        {children}
      </div>
    );
  }

  return <div className={baseCls}>{children}</div>;
}

function TrainingCursorOverlay({ cursor }: { cursor?: CashTrainingStepSpec['cursor'] }) {
  if (!cursor || cursor.mode === 'hidden') return null;
  const isClick = cursor.mode === 'click';
  const isDrag = cursor.mode === 'drag';
  const isType = cursor.mode === 'type';

  return (
    <motion.div
      aria-hidden="true"
      initial={false}
      animate={{
        left: `${cursor.xPct}%`,
        top: `${cursor.yPct}%`
      }}
      transition={{ type: 'spring', stiffness: 150, damping: 20 }}
      className="pointer-events-none absolute z-40 -translate-x-1 -translate-y-1"
    >
      <div className="relative">
        {isClick && (
          <motion.span
            key={`ripple_${cursor.xPct}_${cursor.yPct}`}
            initial={{ scale: 0.4, opacity: 0.9 }}
            animate={{ scale: 2.3, opacity: 0 }}
            transition={{ duration: 0.95, repeat: Infinity, repeatDelay: 0.45 }}
            className="absolute -left-2 -top-2 w-7 h-7 rounded-full border-2 border-[#00a884] bg-[#00a884]/25"
          />
        )}
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          className="drop-shadow-[0_3px_8px_rgba(0,0,0,0.65)]"
        >
          <path
            d="M4 3l14 8.5-6.2 1.8L9 19.5 4 3z"
            fill="#00e5a8"
            stroke="#062e24"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>

        {(cursor.caption || isDrag || isType) && (
          <div className="mt-1 ml-2 px-2 py-0.5 rounded-lg bg-slate-950/90 border border-emerald-400/50 text-[9.5px] font-black text-emerald-200 whitespace-nowrap shadow-lg">
            {isDrag && '📄 '}
            {isType && '⌨ '}
            {cursor.caption || (isDrag ? 'Soltando arquivos...' : 'Preenchendo...')}
          </div>
        )}
      </div>
    </motion.div>
  );
}

export function CashTrainingStage({
  lesson,
  step,
  stepIndex,
  isNarrowViewport,
  isPracticeCompleted,
  onCompletePracticeStep
}: CashTrainingStageProps) {
  const safeCamera = resolveMobileSafeCameraTransform({
    camera: step.camera,
    isNarrowViewport
  });
  const st = step.sceneState || {};
  const spotProps = {
    step,
    isPracticeCompleted,
    onCompletePracticeStep
  };

  const renderSceneContent = () => {
    switch (lesson.sceneVariant) {
      case 'dashboard': {
        const sidebarOpen = Boolean(st.sidebarOpen);
        return (
          <div className="p-3 sm:p-4 space-y-3 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200 dark:border-[#2a3942]">
              <div className="flex items-center gap-2">
                <SpotlightBox {...spotProps} id="sidebar_toggle_btn" className="rounded-lg">
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 dark:border-[#2a3942] bg-white dark:bg-[#202c33] font-bold">
                    <PanelLeftOpen size={12} /> {sidebarOpen ? 'Menu Aberto' : 'Abrir Menu'}
                  </span>
                </SpotlightBox>
                <span className="font-black text-xs sm:text-sm">Conferência Caixa</span>
              </div>
              <SpotlightBox {...spotProps} id="dash_new_btn" className="rounded-xl">
                <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#00a884] text-white font-black shadow-sm">
                  <PlusCircle size={12} /> + Nova Conferência
                </span>
              </SpotlightBox>
            </div>

            {sidebarOpen && (
              <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                Menu Lateral ChatBoot: Chat WhatsApp • CRM • Conferência Caixa • Relatórios
              </div>
            )}

            <SpotlightBox {...spotProps} id="dash_grid" className="rounded-2xl p-2 bg-slate-50/70 dark:bg-[#111b21]/70 border border-slate-200/80 dark:border-[#2a3942] space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="rounded-xl bg-white dark:bg-[#202c33] p-2 border border-slate-200/80 dark:border-[#2a3942]">
                  <p className="text-[9px] uppercase text-slate-400 font-bold">Média Saúde</p>
                  <p className="text-sm font-black text-emerald-500">96%</p>
                </div>
                <div className="rounded-xl bg-white dark:bg-[#202c33] p-2 border border-slate-200/80 dark:border-[#2a3942]">
                  <p className="text-[9px] uppercase text-slate-400 font-bold">Caixas Fechados</p>
                  <p className="text-sm font-black">17 dias</p>
                </div>
                <div className="rounded-xl bg-white dark:bg-[#202c33] p-2 border border-slate-200/80 dark:border-[#2a3942]">
                  <p className="text-[9px] uppercase text-slate-400 font-bold">Em Rascunho</p>
                  <p className="text-sm font-black text-cyan-500">07/12/2026</p>
                </div>
              </div>
              <div className="rounded-xl bg-white dark:bg-[#202c33] px-3 py-2 border border-slate-200/80 dark:border-[#2a3942] flex items-center justify-between">
                <span className="font-bold">07/12/2026 (seg) • Op: MARCELA • Saúde 83%</span>
                <span className="px-2 py-0.5 rounded-lg bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 font-bold text-[10px]">
                  Continuar Rascunho
                </span>
              </div>
            </SpotlightBox>
          </div>
        );
      }

      case 'mode_toggle': {
        const isSummary = st.mode === 'summary';
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <SpotlightBox
              {...spotProps}
              id="mode_screen"
              childIds={['mode_switcher_pill', 'mode_summary_urgency']}
              className="rounded-2xl p-2.5 bg-slate-50/70 dark:bg-[#111b21]/70 border border-slate-200/80 dark:border-[#2a3942] space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-black text-xs">Conferência Caixa</span>
                <SpotlightBox {...spotProps} id="mode_switcher_pill" className="rounded-xl">
                  <div className="inline-flex p-0.5 rounded-xl border border-slate-300 dark:border-[#2a3942] bg-white dark:bg-[#202c33]">
                    <span className={`px-2.5 py-1 rounded-lg font-black inline-flex items-center gap-1 ${isSummary ? 'bg-[#00a884] text-white' : 'text-slate-500'}`}>
                      <Zap size={11} /> Resumido
                    </span>
                    <span className={`px-2.5 py-1 rounded-lg font-black inline-flex items-center gap-1 ${!isSummary ? 'bg-[#00a884] text-white' : 'text-slate-500'}`}>
                      <Microscope size={11} /> Detalhado
                    </span>
                  </div>
                </SpotlightBox>
                <span className="px-2 py-1 rounded-lg border border-slate-200 dark:border-[#2a3942] text-[10px] font-bold inline-flex items-center gap-1">
                  <History size={11} /> Trocar Caixa (17)
                </span>
              </div>

              <div className="rounded-xl bg-white dark:bg-[#202c33] p-2.5 border border-slate-200/80 dark:border-[#2a3942] flex items-center justify-between">
                <div>
                  <span className="text-[9.5px] font-black text-emerald-500">07/12/2026 (seg) • Op: MARCELA</span>
                  <p className="font-black text-xs mt-0.5">PDV R$ 5.776,23 • Real R$ 5.776,31 • Dif +R$ 0,08</p>
                </div>
                <span className="px-2 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 font-black">83%</span>
              </div>

              <SpotlightBox {...spotProps} id="mode_summary_urgency" className="rounded-xl">
                {isSummary ? (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 space-y-1">
                    <p className="font-black text-amber-700 dark:text-amber-300">⚡ Bloco Enxuto de Urgências (Resumido)</p>
                    <p className="text-[10.5px]">• 2 sugestões prontas para confirmar em 1 clique • Sem métricas paralelas na tela</p>
                  </div>
                ) : (
                  <div className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2 space-y-1">
                    <p className="text-[10px] font-bold text-slate-400">6 Métricas (Taxas MDR, Líquido, Cancelados...) + 8 Abas Detalhadas</p>
                    <div className="flex flex-wrap gap-1 text-[9.5px] font-bold">
                      {['Espelho', 'Pedidos PDV', 'Tabela Conciliação', 'Sugestões', 'Auditoria & Taxas', 'Fórmula 1'].map((t) => (
                        <span key={t} className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#111b21]">{t}</span>
                      ))}
                    </div>
                  </div>
                )}
              </SpotlightBox>
            </SpotlightBox>
          </div>
        );
      }

      case 'upload_checklist': {
        const filesCount = Number(st.filesCount ?? 0);
        const pct = Number(st.checklistPct ?? 0);
        const showRoutine = Boolean(st.showRoutinePanel);
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <SpotlightBox
              {...spotProps}
              id="upload_zone"
              childIds={['checklist_progress_pill', 'upload_drop_target']}
              className="rounded-2xl border-2 border-dashed border-[#00a884]/45 bg-white/85 dark:bg-[#202c33]/85 p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FolderOpen size={15} className="text-[#00a884]" />
                  <span className="font-black">
                    {filesCount === 0 ? 'Arraste os arquivos do dia (.xlsx, .ofx, .txt)' : `${filesCount} arquivo(s) no fechamento`}
                  </span>
                  {filesCount > 0 && (
                    <SpotlightBox {...spotProps} id="checklist_progress_pill" className="rounded-full">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-black border ${pct === 100 ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-300'}`}>
                        Checklist {pct === 100 ? '10/10 (100%)' : '9/10 (90%)'}
                      </span>
                    </SpotlightBox>
                  )}
                </div>
                <SpotlightBox {...spotProps} id="upload_drop_target" className="rounded-xl">
                  <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#00a884] text-white font-black">
                    <Upload size={12} /> {filesCount === 0 ? 'Carregar Arquivos' : '+ Adicionar Arquivos'}
                  </span>
                </SpotlightBox>
              </div>
            </SpotlightBox>

            <SpotlightBox {...spotProps} id="upload_file_chips" className="rounded-xl">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 text-[10px]">
                {[
                  { name: 'PDV Vendas', ok: filesCount > 0 },
                  { name: 'OFX C6 Bank', ok: filesCount > 0 },
                  { name: 'Rede + C6 Pay', ok: filesCount > 0 }
                ].map((item) => (
                  <div key={item.name} className={`rounded-xl border px-2.5 py-2 flex items-center gap-1.5 font-bold ${item.ok ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] text-slate-400'}`}>
                    <FileSpreadsheet size={12} />
                    <span className="truncate">{item.name}</span>
                  </div>
                ))}
              </div>
            </SpotlightBox>

            {showRoutine && (
              <SpotlightBox {...spotProps} id="routine_bank_toggles" className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2.5 space-y-1.5">
                <p className="text-[10px] font-black uppercase text-slate-500">Rotina Esperada da Loja (Ligar / Desligar Fontes)</p>
                <div className="flex flex-wrap gap-1.5 text-[10px] font-bold">
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300">✓ C6 Bank OFX</span>
                  <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-[#111b21] border border-slate-300 dark:border-[#2a3942] text-slate-500">Itaú Desligado hoje</span>
                  <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/35 text-cyan-700 dark:text-cyan-300">+ Banco Extra</span>
                </div>
              </SpotlightBox>
            )}
          </div>
        );
      }

      case 'password_wrong_day': {
        const unlocked = Boolean(st.unlocked);
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <SpotlightBox {...spotProps} id="pwd_alert_banner" className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-black text-rose-700 dark:text-rose-200">
                <Lock size={14} className="shrink-0" /> Planilha C6 Pay protegida por senha • Informe ou salve a senha fixa
              </div>
              {unlocked && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 font-black">Desbloqueada ✓</span>
              )}
            </SpotlightBox>

            <SpotlightBox {...spotProps} id="pwd_remember_chk" className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold flex items-center gap-1.5"><KeyRound size={13} className="text-[#00a884]" /> Senha da planilha C6 Pay</span>
                <span className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-[#111b21] font-mono text-[10px]">
                  {unlocked ? '•••••• (Salva)' : '123456'}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[10.5px] font-bold text-emerald-600 dark:text-emerald-400">
                  ☑ Salvar como senha fixa da empresa
                </span>
                <span className="px-2.5 py-1 rounded-lg bg-[#00a884] text-white font-black text-[10px]">
                  Desbloquear e Salvar Senha
                </span>
              </div>
            </SpotlightBox>

            <SpotlightBox {...spotProps} id="wrong_day_badge" className="rounded-xl border border-rose-500/45 bg-rose-500/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
              <span className="font-black text-rose-700 dark:text-rose-200 inline-flex items-center gap-1.5">
                <AlertTriangle size={13} /> Data Errada: OFX enviado é de 05/12 (caixa atual é 07/12)
              </span>
              <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-800 dark:text-amber-200 font-bold">
                Duplicado ignorado auto
              </span>
            </SpotlightBox>
          </div>
        );
      }

      case 'health_badges': {
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <SpotlightBox {...spotProps} id="hero_kpis" className="sm:col-span-8 rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2.5 grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <p className="text-[9px] uppercase text-slate-400 font-bold">Sistema (PDV)</p>
                  <p className="font-black text-xs sm:text-sm">R$ 5.776,23</p>
                </div>
                <div>
                  <p className="text-[9px] uppercase text-slate-400 font-bold">Real Apurado</p>
                  <p className="font-black text-xs sm:text-sm text-emerald-500">R$ 5.776,31</p>
                </div>
                <div>
                  <p className="text-[9px] uppercase text-slate-400 font-bold">Diferença</p>
                  <p className="font-black text-xs sm:text-sm text-indigo-500">+R$ 0,08</p>
                </div>
              </SpotlightBox>
              <SpotlightBox {...spotProps} id="health_score_box" className="sm:col-span-4 rounded-2xl border border-amber-500/40 bg-white dark:bg-[#202c33] p-2.5 space-y-1">
                <div className="flex items-center justify-between font-black">
                  <span className="text-[9.5px] uppercase text-slate-400 flex items-center gap-1"><Activity size={11} className="text-[#00a884]" /> Saúde</span>
                  <span className="text-base text-amber-500">83%</span>
                </div>
                <div className="h-2 rounded-full bg-slate-200 dark:bg-[#111b21] overflow-hidden">
                  <div className="h-full w-4/5 bg-amber-500 rounded-full" />
                </div>
              </SpotlightBox>
            </div>

            <SpotlightBox {...spotProps} id="badges_strip_row" className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-3 space-y-2">
              <p className="text-[10px] font-black uppercase text-slate-400">Identidade Visual dos Valores:</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <PdvSourceBadge compact />
                <PdvModuleBadge compact item={{ side: 'system', source: 'pdv', metadata: { modulo: 'MESA' } }} />
                <PdvModuleBadge compact item={{ side: 'system', source: 'pdv', metadata: { modulo: 'DELIVERY' } }} />
                <PdvModuleBadge compact item={{ side: 'system', source: 'pdv', metadata: { modulo: 'BALCAO' } }} />
                <span className="mx-1 text-slate-400 font-black">⇆</span>
                <BankOfxLogoBadge compact />
                <RedeLogoBadge compact />
                <C6PayLogoBadge compact />
                <PixLogoBadge compact />
              </div>
            </SpotlightBox>
          </div>
        );
      }

      case 'drawer_close': {
        const drawerConfirmed = Boolean(st.drawerConfirmed);
        const closed = Boolean(st.closed);
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
              <span className={`px-2 py-0.5 rounded-lg border font-bold text-[10px] ${closed ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-300' : 'border-cyan-500/40 bg-cyan-500/10 text-cyan-600 dark:text-cyan-300'}`}>
                {closed ? 'Fechado ✓' : 'Rascunho na Nuvem'}
              </span>
              <SpotlightBox {...spotProps} id="header_close_cash_btn" className="rounded-xl">
                <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#00a884] text-white font-black">
                  <CheckCheck size={12} /> Fechar Caixa
                </span>
              </SpotlightBox>
            </div>

            <SpotlightBox
              {...spotProps}
              id="drawer_panel"
              childIds={['drawer_zero_btn']}
              className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-black flex items-center gap-1.5"><Banknote size={13} className="text-emerald-500" /> Dinheiro na Gaveta</span>
                <span className="text-[10.5px] font-bold">Esperado Pós-Sangria: <strong>R$ 0,00</strong></span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="px-3 py-1.5 rounded-xl border border-slate-300 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21] font-mono font-bold">
                  {drawerConfirmed ? 'R$ 0,00 (Confirmado)' : 'A informar...'}
                </span>
                <SpotlightBox {...spotProps} id="drawer_zero_btn" className="rounded-xl">
                  <span className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border font-black ${drawerConfirmed ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-sky-500/15 border-sky-500/40 text-sky-700 dark:text-sky-300'}`}>
                    Só Sangria (R$ 0,00)
                  </span>
                </SpotlightBox>
              </div>
            </SpotlightBox>
          </div>
        );
      }

      case 'express_paygo': {
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <SpotlightBox
              {...spotProps}
              id="express_verdict_card"
              childIds={['express_sources_row']}
              className="rounded-2xl border border-emerald-500/35 bg-emerald-500/10 p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-black text-emerald-700 dark:text-emerald-300">
                  <ShieldCheck size={14} /> CONFERÊNCIA EXPRESS • VEREDITO: CAIXA BATIDO
                </span>
                <span className="font-black text-emerald-600 dark:text-emerald-300">+R$ 0,08</span>
              </div>
              <SpotlightBox {...spotProps} id="express_sources_row" className="rounded-xl">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[9.5px] font-bold">
                  {['Gaveta OK ✓', 'Maquininhas OK ✓', 'Extrato PIX ✓', 'Pendentes = TXT ✓'].map((src) => (
                    <span key={src} className="px-2 py-1.5 rounded-lg bg-white/85 dark:bg-[#111b21]/85 border border-emerald-500/30 text-center text-emerald-700 dark:text-emerald-300">
                      {src}
                    </span>
                  ))}
                </div>
              </SpotlightBox>
            </SpotlightBox>

            <SpotlightBox {...spotProps} id="paygo_proof_box" className="rounded-xl border border-cyan-500/35 bg-cyan-500/10 p-2.5 text-[10.5px]">
              <strong className="text-cyan-700 dark:text-cyan-300 flex items-center gap-1"><Landmark size={12} /> Liquidação PAYGO D+1 Útil no OFX:</strong>
              <span>Vendas da C6 Pay de sexta/sábado caem agrupadas na conta na segunda-feira útil seguinte.</span>
            </SpotlightBox>
          </div>
        );
      }

      case 'non_pdv_pix': {
        const excluded = Boolean(st.excluded);
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <SpotlightBox {...spotProps} id="pix_updated_total" className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-black"><PixLogoBadge compact /> Saldo PIX Líquido</span>
              <span className={`font-black text-xs ${excluded ? 'text-emerald-500' : 'text-indigo-500'}`}>
                {excluded ? 'R$ 0,00 (Transferência removida ✓)' : '+R$ 1.135,00 (Inflado)'}
              </span>
            </SpotlightBox>

            <SpotlightBox
              {...spotProps}
              id="non_pdv_alert"
              childIds={['non_pdv_ignore_btn', 'non_pdv_always_btn']}
              className="rounded-2xl border border-amber-500/45 bg-amber-500/10 p-3 space-y-2"
            >
              <p className="font-black text-amber-800 dark:text-amber-300">
                Possíveis Transferências / Entradas Não-PDV no PIX
              </p>
              <div className="rounded-xl bg-white/90 dark:bg-[#111b21] p-2.5 border border-amber-500/30 flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <CashOriginStatusPill origin="non_pdv" compact />
                    <span className="font-black break-words">R$ 855,00 • Pix recebido de COMPLEXA CONSTRUCOES LTDA</span>
                  </div>
                  <p className="text-[10px] text-amber-700 dark:text-amber-300">Regra segura: protege compras por "Pix qr code recebido"</p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <SpotlightBox {...spotProps} id="non_pdv_ignore_btn" className="rounded-lg">
                    <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-300 dark:border-[#2a3942] bg-white dark:bg-[#202c33] font-bold text-[10px]">
                      <EyeOff size={11} /> Não é PDV (Desconsiderar)
                    </span>
                  </SpotlightBox>
                  <SpotlightBox {...spotProps} id="non_pdv_always_btn" className="rounded-lg">
                    <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-600 text-white font-black text-[10px]">
                      <Ban size={11} /> Sempre Ignorar
                    </span>
                  </SpotlightBox>
                </div>
              </div>
            </SpotlightBox>
          </div>
        );
      }

      case 'suggestions_card': {
        const confirmed = Boolean(st.confirmed);
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <SpotlightBox
              {...spotProps}
              id="sug_list_area"
              childIds={['sug_compare_badges', 'sug_confirm_btn']}
              className="rounded-2xl border border-amber-500/35 bg-white dark:bg-[#202c33] p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-black text-amber-600 dark:text-amber-300">
                  <Sparkles size={13} /> TROCA DE PAGAMENTO • R$ 20,00
                </span>
                {confirmed && (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 font-black">Vínculo Confirmado ✓</span>
                )}
              </div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <SpotlightBox {...spotProps} id="sug_compare_badges" className="rounded-xl flex-1 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div className="rounded-lg bg-slate-50 dark:bg-[#111b21] p-2 border border-slate-200 dark:border-[#2a3942]">
                    <div className="flex items-center gap-1 mb-0.5"><PdvSourceBadge compact /> <PixLogoBadge compact /></div>
                    <p className="font-bold text-[10px]">22:53:22 • MESA 040 • R$ 20,00</p>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-[#111b21] p-2 border border-slate-200 dark:border-[#2a3942]">
                    <div className="flex items-center gap-1 mb-0.5"><C6PayLogoBadge compact /></div>
                    <p className="font-bold text-[10px]">22:52:41 • DÉBITO • R$ 20,00</p>
                  </div>
                </SpotlightBox>
                <SpotlightBox {...spotProps} id="sug_confirm_btn" className="rounded-xl shrink-0">
                  <span className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-[#00a884] text-white font-black">
                    <CheckCircle2 size={12} /> Confirmar Vínculo
                  </span>
                </SpotlightBox>
              </div>
            </SpotlightBox>
          </div>
        );
      }

      case 'side_table_xray': {
        const modalOpen = Boolean(st.modalOpen);
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <SpotlightBox
              {...spotProps}
              id="side_table_columns"
              childIds={['order_xray_trigger']}
              className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-3 grid grid-cols-1 sm:grid-cols-2 gap-2"
            >
              <div className="space-y-1.5">
                <p className="text-[10px] font-black text-rose-500 uppercase flex items-center gap-1"><Table2 size={11} /> Faltam no Banco (PDV)</p>
                <SpotlightBox {...spotProps} id="order_xray_trigger" className="rounded-xl">
                  <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-2 space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="inline-flex items-center gap-1"><PdvSourceBadge compact /> <PdvModuleBadge compact item={{ side: 'system', source: 'pdv', metadata: { modulo: 'DELIVERY' } }} /></span>
                      <span className="font-black text-rose-500">R$ 174,00</span>
                    </div>
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#00a884]"><ShoppingBag size={10} /> Ver Itens / Raio-X</span>
                  </div>
                </SpotlightBox>
              </div>
              <div className="space-y-1.5">
                <p className="text-[10px] font-black text-indigo-500 uppercase">Sobram no Banco / Maq.</p>
                <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-2 space-y-1">
                  <BankOfxLogoBadge compact />
                  <p className="font-bold text-[10px]">MARIA CAROLINE • R$ 174,00</p>
                </div>
              </div>
            </SpotlightBox>

            <SpotlightBox {...spotProps} id="xray_audit_clean" className="rounded-xl">
              <div className={`rounded-xl border p-2.5 ${modalOpen ? 'border-amber-500/45 bg-amber-500/10' : 'border-slate-200 dark:border-[#2a3942] bg-slate-50 dark:bg-[#111b21]'}`}>
                <p className="font-black text-[10px] text-amber-700 dark:text-amber-300">
                  Raio-X DELIVERY #9 • Auditoria Limpa (Sem Duplicações):
                </p>
                <p className="text-[10.5px] font-semibold mt-0.5">
                  Desconto: ATRASO NOS PRATOS • Func: CAIXA — <strong>R$ 10,00</strong> (1 único registro consolidado)
                </p>
              </div>
            </SpotlightBox>
          </div>
        );
      }

      case 'drawer_outflows': {
        const added = Boolean(st.added);
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <SpotlightBox
              {...spotProps}
              id="drawer_adjust_box"
              childIds={['drawer_outflow_form', 'drawer_sangria_override']}
              className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-3 space-y-2"
            >
              <SpotlightBox {...spotProps} id="drawer_outflow_form" className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-2.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-black text-amber-800 dark:text-amber-300">Justificativas de Gaveta</span>
                  <span className="px-2 py-0.5 rounded-lg bg-[#00a884] text-white font-black text-[10px]">+ Adicionar Justificativa</span>
                </div>
                <p className="text-[10px]">Saída (-): Compra de gelo / Vale não lançado • <strong>-R$ 25,00</strong> {added ? '• Aplicado ✓' : ''}</p>
              </SpotlightBox>

              <SpotlightBox {...spotProps} id="drawer_sangria_override" className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[10px] font-bold">
                <span>Ajustes PDV Base / Sangria Turno / Fundo Noite</span>
                <span className="text-emerald-600 dark:text-emerald-400">Editável sem alterar TXT</span>
              </SpotlightBox>
            </SpotlightBox>
          </div>
        );
      }

      case 'agenda_cross_day': {
        const settled = Boolean(st.settled);
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <SpotlightBox {...spotProps} id="agenda_banner_top" className="rounded-xl border border-cyan-500/35 bg-cyan-500/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              <span className="font-black text-cyan-800 dark:text-cyan-200 flex items-center gap-1.5">
                <CalendarClock size={14} /> Agenda Cross-Dias (Em Espera & Cupom Pendente)
              </span>
              <span className="px-2 py-0.5 rounded-full bg-cyan-600 text-white font-black text-[10px]">{settled ? 'Quitado ✓' : '1 ativa'}</span>
            </SpotlightBox>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <SpotlightBox {...spotProps} id="agenda_create_wait" className="rounded-xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2.5 space-y-1">
                <p className="font-black text-xs">Agendar Cliente em Espera</p>
                <p className="text-[10px] text-slate-500 dark:text-[#aebac1]">Mesa 018 • R$ 65,00 • Volta amanhã p/ pagar no PIX</p>
              </SpotlightBox>

              <SpotlightBox {...spotProps} id="agenda_cross_settle" className="rounded-xl border border-emerald-500/35 bg-white dark:bg-[#202c33] p-2.5 flex items-center justify-between gap-2">
                <div>
                  <p className="font-black text-xs">Recebimento no dia seguinte</p>
                  <p className="text-[10px] text-slate-500 dark:text-[#aebac1]">OFX R$ 65,00 bate com Agenda</p>
                </div>
                <span className="px-2.5 py-1.5 rounded-lg bg-[#00a884] text-white font-black text-[10px] shrink-0">
                  Confirmar Quitação
                </span>
              </SpotlightBox>
            </div>
          </div>
        );
      }

      case 'mdr_formula_ai': {
        const aiAnswered = Boolean(st.aiAnswered);
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <SpotlightBox {...spotProps} id="mdr_compare_cards" className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <p className="font-black text-xs flex items-center gap-1"><Percent size={12} className="text-rose-500" /> Auditoria Taxas MDR</p>
                <p className="text-[10px]">C6 Pay: 1,85% × Rede: 2,32% • Spread: 0,47 p.p.</p>
              </div>
              <span className="px-2.5 py-1 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 font-black text-[10px]">
                Economia possível +R$ 12,40
              </span>
            </SpotlightBox>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <SpotlightBox {...spotProps} id="formula_rule_builder" className="rounded-xl border border-indigo-500/35 bg-white dark:bg-[#202c33] p-2.5 space-y-1">
                <p className="font-black text-xs text-indigo-600 dark:text-indigo-300">Regras Fórmula 1</p>
                <p className="text-[10px]">normalize_admin / ignore_ofx_memo • Salva no banco e aplica ao vivo</p>
              </SpotlightBox>

              <SpotlightBox {...spotProps} id="ai_auditor_box" className="rounded-xl border border-purple-500/40 bg-purple-500/10 p-2.5 flex items-center justify-between gap-2">
                <div>
                  <p className="font-black text-xs text-purple-700 dark:text-purple-200">Auditor IA (Gemini)</p>
                  <p className="text-[10px]">{aiAnswered ? 'Diagnóstico pronto ✓' : 'Clique para perguntar'}</p>
                </div>
                <span className="px-2.5 py-1.5 rounded-lg bg-purple-600 text-white font-black text-[10px] shrink-0">
                  Consultar Auditor IA
                </span>
              </SpotlightBox>
            </div>
          </div>
        );
      }

      case 'forced_export':
      default: {
        const recalculated = Boolean(st.recalculated);
        const forced = Boolean(st.forced);
        return (
          <div className="p-3 sm:p-4 space-y-2.5 text-[11px] text-slate-800 dark:text-[#e9edef]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SpotlightBox {...spotProps} id="header_recalc_btn" className="rounded-xl">
                <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/15 text-cyan-700 dark:text-cyan-200 font-black">
                  <RefreshCw size={12} /> {recalculated ? 'Recalculado ✓' : 'Recalcular'}
                </span>
              </SpotlightBox>
              <span className="px-2.5 py-1.5 rounded-xl border border-slate-300 dark:border-[#2a3942] bg-white dark:bg-[#202c33] font-bold inline-flex items-center gap-1">
                <History size={12} /> Trocar Caixa (17)
              </span>
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-[#2a3942] bg-white dark:bg-[#202c33] p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black ${forced ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/50' : 'bg-slate-100 dark:bg-[#111b21]'}`}>
                  <Zap size={10} /> {forced ? '100% FORÇADO • Dif. real preservada' : 'Plano 100% / Forçar'}
                </span>
                <p className="text-[10px] text-slate-500">Compartilhamento com gerência e sócios</p>
              </div>
              <SpotlightBox {...spotProps} id="export_whatsapp_pdf" className="rounded-xl">
                <div className="inline-flex items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-600 text-white font-black">
                    <MessageCircle size={12} /> WhatsApp
                  </span>
                  <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-indigo-500/15 border border-indigo-500/35 text-indigo-700 dark:text-indigo-200 font-black">
                    <FileText size={12} /> PDF
                  </span>
                </div>
              </SpotlightBox>
            </div>
          </div>
        );
      }
    }
  };

  const isZoomOut = safeCamera.scale < 1;

  return (
    <div className="relative rounded-2xl border border-slate-200/90 dark:border-[#2a3942] bg-gradient-to-br from-slate-100 via-white to-emerald-50/40 dark:from-[#0b141a] dark:via-[#111b21] dark:to-[#0f2320] overflow-hidden shadow-inner">
      {/* Barra superior informativa da câmera */}
      <div className="relative z-20 flex items-center justify-between gap-2 px-3 py-1.5 border-b border-slate-200/80 dark:border-[#2a3942] bg-white/85 dark:bg-[#202c33]/85 backdrop-blur-md text-[10.5px]">
        <span className="font-black text-slate-600 dark:text-[#aebac1] flex items-center gap-1.5 truncate">
          <CreditCard size={12} className="text-[#00a884] shrink-0" />
          <span className="truncate">
            Cena {stepIndex + 1}/{lesson.steps.length}: {step.title}
          </span>
        </span>
        <span
          className={`px-2 py-0.5 rounded-full font-black text-[9.5px] uppercase tracking-wider shrink-0 ${
            step.phase === 'practice'
              ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/40'
              : isZoomOut
                ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border border-cyan-500/35'
                : 'bg-[#00a884]/15 text-[#008f6f] dark:text-[#00e5a8] border border-[#00a884]/35'
          }`}
        >
          {step.phase === 'practice'
            ? '👆 Prática Guiada'
            : isZoomOut
              ? `🔭 Zoom-Out (${safeCamera.scale.toFixed(2)}×)`
              : `🎯 Foco Zoom-In (${safeCamera.scale.toFixed(2)}×)`}
        </span>
      </div>

      {/* Palco animado com câmera + cursor */}
      <div className="relative min-h-[240px] sm:min-h-[275px] flex items-center justify-center overflow-hidden p-3 sm:p-5">
        <AnimatePresence mode="wait">
          <motion.div
            key={lesson.id}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="w-full"
          >
            <motion.div
              animate={{
                scale: safeCamera.scale
              }}
              transition={{ type: 'spring', stiffness: 120, damping: 22 }}
              style={{
                transformOrigin: `${safeCamera.originX}% ${safeCamera.originY}%`
              }}
              className="relative w-full rounded-2xl border border-slate-200/80 dark:border-[#2a3942] bg-white/95 dark:bg-[#111b21]/95 shadow-xl"
            >
              {renderSceneContent()}
              <TrainingCursorOverlay cursor={step.cursor} />
            </motion.div>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
