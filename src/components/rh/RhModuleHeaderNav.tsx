import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Briefcase,
  Building2,
  CalendarDays,
  CheckCircle2,
  Clock,
  Receipt,
  Scale,
  Sliders,
  Umbrella
} from 'lucide-react';

export type RhSubmoduleKey =
  | 'colaboradores'
  | 'escala'
  | 'folha'
  | 'provisoes'
  | 'ponto'
  | 'configuracoes';

export interface RhModuleHeaderNavProps {
  active: RhSubmoduleKey;
  tenantName?: string | null;
  readinessScorePercent?: number | null;
  pendingCount?: number;
  onOpenParameterization?: () => void;
}

interface RhNavPillDef {
  key: RhSubmoduleKey;
  label: string;
  shortLabel: string;
  route: string;
  icon: React.ComponentType<{ className?: string }>;
}

const RH_SUBMODULE_PILLS: RhNavPillDef[] = [
  {
    key: 'colaboradores',
    label: 'Colaboradores 360º',
    shortLabel: 'Colaboradores',
    route: '/rh/colaboradores',
    icon: Briefcase
  },
  {
    key: 'escala',
    label: 'Quadro & Escala 5x2',
    shortLabel: 'Escala 5x2',
    route: '/rh/escala',
    icon: CalendarDays
  },
  {
    key: 'folha',
    label: 'Folha & Contabilidade',
    shortLabel: 'Folha',
    route: '/rh/folha',
    icon: Receipt
  },
  {
    key: 'provisoes',
    label: 'Férias, 13º & Rescisão',
    shortLabel: 'Provisões & TRCT',
    route: '/rh/provisoes',
    icon: Umbrella
  },
  {
    key: 'ponto',
    label: 'Ponto & Frequência',
    shortLabel: 'Ponto',
    route: '/rh/ponto',
    icon: Clock
  },
  {
    key: 'configuracoes',
    label: 'Parametrização do RH',
    shortLabel: 'Parametrização',
    route: '/rh/configuracoes',
    icon: Sliders
  }
];

export function RhModuleHeaderNav({
  active,
  tenantName,
  readinessScorePercent,
  pendingCount = 0,
  onOpenParameterization
}: RhModuleHeaderNavProps): React.ReactElement {
  const navigate = useNavigate();
  const location = useLocation();

  const hasScore =
    typeof readinessScorePercent === 'number' && Number.isFinite(readinessScorePercent);
  const clampedScore = hasScore
    ? Math.max(0, Math.min(100, Math.round(readinessScorePercent as number)))
    : null;
  const safePending = Math.max(0, Math.trunc(Number(pendingCount) || 0));

  const isFullyReady = clampedScore !== null && clampedScore >= 95 && safePending === 0;
  const isWarning =
    !isFullyReady && ((clampedScore !== null && clampedScore < 80) || safePending > 0);

  const handleReadinessClick = () => {
    if (typeof onOpenParameterization === 'function') {
      onOpenParameterization();
      return;
    }
    if (location.pathname !== '/rh/configuracoes') {
      navigate('/rh/configuracoes');
    }
  };

  return (
    <div className="w-full rounded-2xl border border-slate-200/80 dark:border-slate-800/90 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md shadow-sm px-3.5 py-2.5 sm:px-4 sm:py-3 mb-4">
      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
        {/* Left: Module Brand & Legal Context Badges */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 px-2.5 py-1 text-xs font-semibold text-indigo-700 dark:text-indigo-300 border border-indigo-200/70 dark:border-indigo-500/30">
              <Scale className="w-3.5 h-3.5 shrink-0" />
              <span>RH &amp; Gestão de Pessoas • Lei 5x2 (42h • Div. 210)</span>
            </span>

            {tenantName ? (
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 dark:bg-slate-800/90 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-300 border border-slate-200/70 dark:border-slate-700/70">
                <Building2 className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                <span className="truncate max-w-[200px] sm:max-w-[260px]">{tenantName}</span>
              </span>
            ) : null}
          </div>

          {/* Mobile Readiness Badge */}
          {(clampedScore !== null || safePending > 0) && (
            <button
              type="button"
              onClick={handleReadinessClick}
              title="Revisar contexto operacional e pendências cadastrais do RH"
              className={`lg:hidden inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs font-semibold transition-all border ${
                isFullyReady
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
                  : isWarning
                    ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30'
                    : 'bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30'
              }`}
            >
              {isFullyReady ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              )}
              {clampedScore !== null && <span>{clampedScore}% Pronto</span>}
              {safePending > 0 && (
                <span className="rounded-md bg-amber-500/20 dark:bg-amber-400/20 px-1.5 py-0.5 text-[11px] font-bold">
                  {safePending} pend.
                </span>
              )}
            </button>
          )}
        </div>

        {/* Desktop Readiness Badge */}
        {(clampedScore !== null || safePending > 0) && (
          <div className="hidden lg:flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleReadinessClick}
              title="Revisar contexto operacional e pendências cadastrais do RH"
              className={`inline-flex items-center gap-2 rounded-xl px-3 py-1.5 text-xs font-semibold transition-all border cursor-pointer ${
                isFullyReady
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
                  : isWarning
                    ? 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30'
                    : 'bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30'
              }`}
            >
              {isFullyReady ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>
                {clampedScore !== null ? `Prontidão RH: ${clampedScore}%` : 'Parametrização RH'}
              </span>
              {safePending > 0 ? (
                <span className="rounded-md bg-amber-500/20 dark:bg-amber-400/20 px-1.5 py-0.5 text-[11px] font-bold">
                  {safePending} {safePending === 1 ? 'pendência' : 'pendências'}
                </span>
              ) : (
                <span className="rounded-md bg-emerald-500/20 px-1.5 py-0.5 text-[11px] font-bold">
                  100% OK
                </span>
              )}
            </button>
          </div>
        )}
      </div>

      {/* Horizontal Submodule Pill Bar */}
      <nav
        aria-label="Navegação do Módulo de RH e Gestão de Pessoas"
        className="mt-2.5 flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar"
      >
        {RH_SUBMODULE_PILLS.map((pill) => {
          const Icon = pill.icon;
          const isActive = active === pill.key;
          return (
            <button
              key={pill.key}
              type="button"
              onClick={() => {
                if (pill.key === 'configuracoes' && typeof onOpenParameterization === 'function' && active === 'configuracoes') {
                  onOpenParameterization();
                  return;
                }
                navigate(pill.route);
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`group inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-1.5 text-xs sm:text-sm font-medium transition-all cursor-pointer shrink-0 ${
                isActive
                  ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-sm shadow-indigo-500/25'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800/80'
              }`}
            >
              <Icon
                className={`w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 ${
                  isActive
                    ? 'text-white'
                    : 'text-slate-400 dark:text-slate-400 group-hover:text-indigo-500 dark:group-hover:text-indigo-400'
                }`}
              />
              <span className="hidden sm:inline">{pill.label}</span>
              <span className="sm:hidden">{pill.shortLabel}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}

export default RhModuleHeaderNav;
