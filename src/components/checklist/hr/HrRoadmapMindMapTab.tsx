import React, { useState, useMemo, useEffect } from 'react';
import {
  GitBranch,
  Building2,
  Clock,
  UserCheck,
  UserPlus,
  ClipboardList,
  AlertTriangle,
  CheckCircle2,
  Calculator,
  ChevronDown,
  ChevronRight,
  Plus,
  Sparkles,
  ShieldAlert
} from 'lucide-react';
import type {
  ChecklistTemplateRef,
  MindMapRoadmapNode,
  SectorOperatingWindow,
  WeekdayKey,
  WorkforceRoadmapSummary,
  WorkforceSlot
} from '../../../types/hrWorkforce';
import { buildWorkforceRoadmapSummary } from '../../../utils/hrWorkforceEngine.mjs';

export interface HrRoadmapMindMapTabProps {
  tenantName?: string;
  slots: WorkforceSlot[];
  sectorOperatingHours?: SectorOperatingWindow[];
  checklists?: ChecklistTemplateRef[];
  roadmapSummary?: WorkforceRoadmapSummary;
  closedWeekdays?: WeekdayKey[];
  fixedDsrWeekday?: WeekdayKey | null;
  onHireVacancy?: (slot: WorkforceSlot) => void;
  onEditSlot?: (slot: WorkforceSlot) => void;
  onAddSlotForSector?: (sectorId?: string, sectorName?: string) => void;
  onOpenSectorHours?: () => void;
}

const toEngineArray = <T extends object>(items: T[]): Array<Partial<T> & Record<string, unknown>> =>
  items as unknown as Array<Partial<T> & Record<string, unknown>>;

export const HrRoadmapMindMapTab: React.FC<HrRoadmapMindMapTabProps> = ({
  tenantName = 'Sua Operação',
  slots,
  sectorOperatingHours = [],
  checklists = [],
  roadmapSummary,
  closedWeekdays,
  fixedDsrWeekday,
  onHireVacancy,
  onEditSlot,
  onAddSlotForSector,
  onOpenSectorHours
}) => {
  const summary = useMemo(
    () =>
      roadmapSummary ||
      buildWorkforceRoadmapSummary({
        slots: toEngineArray(slots),
        sectorOperatingHours: toEngineArray(sectorOperatingHours),
        checklistTemplates: toEngineArray(checklists),
        closedWeekdays,
        fixedDsrWeekday
      }),
    [roadmapSummary, slots, sectorOperatingHours, checklists, closedWeekdays, fixedDsrWeekday]
  );

  const slotById = useMemo(() => {
    const map = new Map<string, WorkforceSlot>();
    for (const s of slots) map.set(s.id, s);
    return map;
  }, [slots]);

  const [collapsedNodes, setCollapsedNodes] = useState<Record<string, boolean>>({});

  // SaaS Interactive Headcount Sizing Simulator state (works for ANY SaaS business model!)
  const [simOperatingDays, setSimOperatingDays] = useState<number>(
    summary.effectiveOperatingDaysPerWeek || 6
  );
  const [simShiftsPerDay, setSimShiftsPerDay] = useState<number>(2);
  const [simSimultaneousPerShift, setSimSimultaneousPerShift] = useState<number>(4);

  useEffect(() => {
    if (summary.effectiveOperatingDaysPerWeek) {
      setSimOperatingDays(summary.effectiveOperatingDaysPerWeek);
    }
  }, [summary.effectiveOperatingDaysPerWeek]);

  const sizingSimulation = useMemo(() => {
    const activePostsPerOperatingDay = simShiftsPerDay * simSimultaneousPerShift;
    const totalWeeklyPostDaysNeeded = activePostsPerOperatingDay * simOperatingDays;

    // 5x2: cada colaborador cobre até 5 dias na semana
    const ideal5x2 = Math.ceil(totalWeeklyPostDaysNeeded / 5);
    // 6x1: cada colaborador cobre até 6 dias na semana
    const ideal6x1 = Math.ceil(totalWeeklyPostDaysNeeded / 6);
    // 12x36: cada colaborador cobre ~3.5 plantões na semana (dupla dia sim / dia não por posto)
    const ideal12x36 = activePostsPerOperatingDay * 2;

    const reliefBuffer5x2 = Math.max(0, ideal5x2 - activePostsPerOperatingDay);
    const gapVsCurrentHired = ideal5x2 - summary.hiredCount;

    return {
      activePostsPerOperatingDay,
      totalWeeklyPostDaysNeeded,
      ideal5x2,
      ideal6x1,
      ideal12x36,
      reliefBuffer5x2,
      gapVsCurrentHired
    };
  }, [simOperatingDays, simShiftsPerDay, simSimultaneousPerShift, summary.hiredCount]);

  const toggleNode = (nodeId: string) => {
    setCollapsedNodes((prev) => ({ ...prev, [nodeId]: !prev[nodeId] }));
  };

  const renderMindMapNode = (node: MindMapRoadmapNode, depth = 0): React.ReactNode => {
    const isCollapsed = Boolean(collapsedNodes[node.id]);
    const hasChildren = node.children && node.children.length > 0;
    const rawSlotId = node.kind === 'slot' ? node.id.replace(/^mm-slot-/, '') : '';
    const linkedSlot = rawSlotId ? slotById.get(rawSlotId) || null : null;

    const statusBadgeClass =
      node.status === 'open_vacancy' || node.status === 'critical'
        ? 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
        : node.status === 'warning' || node.status === 'on_leave'
          ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
          : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';

    return (
      <div key={node.id} className={depth > 0 ? 'ml-4 sm:ml-7 pl-3 sm:pl-4 border-l-2 border-slate-200 dark:border-white/10 space-y-2.5' : 'space-y-3'}>
        <div
          className={`p-3 rounded-2xl border transition-all flex flex-wrap items-center justify-between gap-2.5 ${
            node.kind === 'company'
              ? 'bg-gradient-to-r from-indigo-500/10 via-white to-emerald-500/10 dark:from-indigo-500/15 dark:via-[#182229] dark:to-emerald-500/10 border-indigo-500/30'
              : node.status === 'open_vacancy'
                ? 'bg-rose-500/[0.06] border-rose-500/35'
                : 'bg-slate-50/80 dark:bg-[#182229]/70 border-slate-200 dark:border-white/10'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {hasChildren && (
              <button
                type="button"
                onClick={() => toggleNode(node.id)}
                className="p-1 rounded-lg hover:bg-slate-200/70 dark:hover:bg-white/10 text-slate-500 dark:text-slate-300 shrink-0"
              >
                {isCollapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
              </button>
            )}

            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                  {node.kind === 'company' ? `${tenantName} — ${node.label}` : node.label}
                </span>
                {node.status && (
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full font-bold border uppercase ${statusBadgeClass}`}
                  >
                    {node.status === 'open_vacancy'
                      ? node.urgency === 'urgent'
                        ? '🚨 Vaga Urgente'
                        : 'Vaga em Aberto'
                      : node.status === 'hired'
                        ? 'Contratado'
                        : node.status === 'critical'
                          ? 'Gargalo 5x2'
                          : node.status === 'warning'
                            ? 'Atenção'
                            : 'OK'}
                  </span>
                )}
              </div>
              {node.sublabel && (
                <span className="block text-[11px] text-slate-500 dark:text-[#8696a0]">
                  {node.sublabel}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {linkedSlot && linkedSlot.status === 'open_vacancy' && onHireVacancy && (
              <button
                type="button"
                onClick={() => onHireVacancy(linkedSlot)}
                className="px-3 py-1 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-bold flex items-center gap-1"
              >
                <UserPlus size={12} /> Contratar
              </button>
            )}
            {linkedSlot && onEditSlot && (
              <button
                type="button"
                onClick={() => onEditSlot(linkedSlot)}
                className="px-2.5 py-1 rounded-xl border border-slate-200 dark:border-white/10 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-white/5"
              >
                Detalhes
              </button>
            )}
          </div>
        </div>

        {hasChildren && !isCollapsed && (
          <div className="space-y-2.5">
            {node.children.map((child) => renderMindMapNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {/* Top Question Header Banner */}
      <div className="p-5 rounded-3xl bg-gradient-to-r from-indigo-600/10 via-emerald-500/5 to-amber-500/10 border border-indigo-500/25 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 max-w-3xl">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
            <Sparkles size={13} /> Inteligência Operacional & Dimensionamento Multi-Tenant
          </span>
          <h3 className="text-base sm:text-lg font-black text-slate-900 dark:text-white">
            &ldquo;Quantos colaboradores minha operação precisa e onde estão os gargalos do 5x2?&rdquo;
          </h3>
          <p className="text-xs text-slate-600 dark:text-[#8696a0]">
            {summary.effectiveOperatingDaysPerWeek < 7 ? (
              <>
                No regime <strong>5x2 (Lei Dez/2026 • 42h • 8h 24m/dia)</strong> com casa fechada{' '}
                <strong>
                  {summary.closedWeekdays.length > 0
                    ? `(${summary.closedWeekdays.map((d) => d.toUpperCase()).join(', ')} = DSR Fixo Coletivo)`
                    : `(${7 - summary.effectiveOperatingDaysPerWeek}d/sem)`}
                </strong>
                , cada colaborador está ativo em{' '}
                <strong>
                  5 de {summary.effectiveOperatingDaysPerWeek} dias abertos ({summary.fiveByTwoActivePercent}% de presença)
                </strong>
                . As vagas em aberto abaixo já trazem cargo, turno e checklists vinculados.
              </>
            ) : (
              <>
                No regime <strong>5x2 (Lei Dez/2026 • 42h • 8h 24m/dia)</strong> em operação de 7 dias, cada colaborador está ativo em{' '}
                <strong>5 de 7 dias (~{summary.fiveByTwoActivePercent}%)</strong>. Mesmo quando uma posição ainda é uma{' '}
                <strong>Vaga em Aberto</strong>, o cargo, turno e checklists operacionais já existem abaixo.
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {onOpenSectorHours && (
            <button
              type="button"
              onClick={onOpenSectorHours}
              className="px-3.5 py-2 rounded-xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 shadow-sm"
            >
              <Clock size={14} className="text-amber-500" />
              Janelas dos Setores
            </button>
          )}
          {onAddSlotForSector && (
            <button
              type="button"
              onClick={() => onAddSlotForSector()}
              className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-md shadow-indigo-600/20"
            >
              <Plus size={14} />
              Mapear Nova Vaga
            </button>
          )}
        </div>
      </div>

      {/* Sector 5x2 Rotation Diagnosis Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {summary.sectors.map((sec) => (
          <div
            key={sec.sectorId}
            className={`p-5 rounded-3xl border shadow-sm space-y-3 ${
              !sec.canSustain5x2RotationWithoutExternalRelief
                ? 'bg-white dark:bg-[#111b21] border-rose-500/35'
                : 'bg-white dark:bg-[#111b21] border-emerald-500/30'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <Building2 size={16} className="text-indigo-500" />
                  <h4 className="text-sm font-black text-slate-900 dark:text-white">
                    {sec.sectorName}
                  </h4>
                </div>
                <span className="text-[11px] text-slate-500 dark:text-[#8696a0] block mt-0.5">
                  Funcionamento: {sec.operatingWindow.openTime}–{sec.operatingWindow.closeTime} ({sec.operatingWindow.operatingDaysPerWeek}d/sem)
                </span>
              </div>

              {sec.canSustain5x2RotationWithoutExternalRelief ? (
                <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold flex items-center gap-1">
                  <CheckCircle2 size={12} /> 5x2 Sustentável
                </span>
              ) : (
                <span className="px-2.5 py-1 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 text-[10px] font-bold flex items-center gap-1">
                  <ShieldAlert size={12} /> Requer Cobertura / Contratação
                </span>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2 p-3 rounded-2xl bg-slate-50 dark:bg-[#182229]/80 text-center">
              <div>
                <span className="block text-[10px] text-slate-400 uppercase font-bold">
                  Contratados
                </span>
                <span className="text-sm font-black text-slate-900 dark:text-white">
                  {sec.hiredSlotsCount}/{sec.targetSlotsCount}
                </span>
              </div>
              <div>
                <span className="block text-[10px] text-slate-400 uppercase font-bold">
                  Média Ativa 5x2
                </span>
                <span className="text-sm font-black text-indigo-600 dark:text-indigo-400">
                  {sec.hiredEffectiveDailyCapacity}/dia
                </span>
              </div>
              <div>
                <span className="block text-[10px] text-slate-400 uppercase font-bold">
                  Mín. nas Folgas
                </span>
                <span
                  className={`text-sm font-black ${
                    sec.hiredMinActivePerDay < sec.operatingWindow.minRequiredActivePerDay
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {sec.hiredMinActivePerDay} pessoa(s)
                </span>
              </div>
            </div>

            {sec.uncoveredOperatingWindows.length > 0 && (
              <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-[11px] text-rose-700 dark:text-rose-300 font-semibold">
                ⏰ Janela sem equipe contratada:{' '}
                {sec.uncoveredOperatingWindows
                  .map((w) => `${w.startTime}–${w.endTime}`)
                  .join(', ')}
              </div>
            )}

            {sec.bottleneckReasons.length > 0 ? (
              <ul className="space-y-1 text-[11px] text-slate-600 dark:text-[#8696a0]">
                {sec.bottleneckReasons.map((reason, idx) => (
                  <li key={idx} className="flex items-start gap-1.5">
                    <AlertTriangle size={12} className="text-amber-500 shrink-0 mt-0.5" />
                    <span>{reason}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                Equipe contratada cobre todas as folgas semanais 5x2 internamente no setor.
              </p>
            )}
          </div>
        ))}
      </div>

      {/* Priority Hiring Queue + Open Vacancy Tasks at Risk */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Priority Hiring Roadmap Queue */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-3.5">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
              <UserPlus size={17} className="text-rose-500" />
              Fila Prioritária de Contratação ({summary.hiringRoadmapQueue.length})
            </h4>
            <span className="text-[11px] text-slate-400">
              Ordenada por urgência & destravamento 5x2
            </span>
          </div>

          {summary.hiringRoadmapQueue.length === 0 ? (
            <div className="p-6 rounded-2xl bg-emerald-500/5 border border-emerald-500/20 text-center text-xs text-emerald-700 dark:text-emerald-300 font-semibold">
              Nenhuma vaga em aberto pendente de contratação!
            </div>
          ) : (
            <div className="space-y-2.5">
              {summary.hiringRoadmapQueue.map((item, idx) => {
                const slot = slotById.get(item.slotId);
                return (
                  <div
                    key={item.slotId}
                    className="p-3.5 rounded-2xl border border-rose-500/25 bg-rose-500/[0.04] flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3">
                      <span className="w-7 h-7 rounded-xl bg-rose-600 text-white text-xs font-black flex items-center justify-center">
                        {idx + 1}º
                      </span>
                      <div>
                        <span className="text-xs font-bold text-slate-900 dark:text-white block">
                          #{item.slotCode} {item.roleTitle} — {item.sectorName}
                        </span>
                        <span className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                          Turno {item.shiftWindow} •{' '}
                          {item.blocksSector5x2Rotation
                            ? 'Destrava revezamento 5x2 do setor'
                            : 'Reforço operacional'}{' '}
                          • {item.tasksWaitingCount} tarefa(s) no cargo
                        </span>
                      </div>
                    </div>

                    {slot && onHireVacancy && (
                      <button
                        type="button"
                        onClick={() => onHireVacancy(slot)}
                        className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition-colors"
                      >
                        Contratar
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Checklist Tasks Mapped to Open Vacancies */}
        <div className="p-5 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-3.5">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2">
              <ClipboardList size={17} className="text-amber-500" />
              Rotinas & Checklists em Vagas Abertas ({summary.checklistCoverage.tasksAssignedToOpenVacanciesCount} tarefas)
            </h4>
          </div>

          {summary.checklistCoverage.openVacancyTasksAtRisk.length === 0 ? (
            <div className="p-6 rounded-2xl bg-slate-50 dark:bg-[#182229]/60 border border-slate-200 dark:border-white/5 text-center text-xs text-slate-500 dark:text-[#8696a0]">
              Nenhuma rotina operacional está descoberta em vagas abertas no momento.
            </div>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
              {summary.checklistCoverage.openVacancyTasksAtRisk.map((risk, idx) => (
                <div
                  key={`${risk.slotId}-${risk.templateId}-${idx}`}
                  className="p-3 rounded-2xl border border-amber-500/25 bg-amber-500/5 flex items-center justify-between gap-2"
                >
                  <div>
                    <span className="text-xs font-bold text-slate-900 dark:text-white block">
                      {risk.templateTitle}
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                      Vinculado à vaga #{risk.slotCode} <strong>{risk.roleTitle}</strong> ({risk.sectorName})
                    </span>
                  </div>
                  <span className="px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[11px] font-bold shrink-0">
                    {risk.tasksCount} tarefa(s) • Cobertura interina
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Interactive Hierarchical Mind-Map Tree */}
      <div className="p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GitBranch size={18} className="text-indigo-500" />
            <h4 className="text-sm sm:text-base font-black text-slate-900 dark:text-white">
              Mapa Mental Operacional: Setores ➔ Turnos ➔ Postos & Vagas ➔ Checklists
            </h4>
          </div>
          <button
            type="button"
            onClick={() => setCollapsedNodes({})}
            className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
          >
            Expandir Tudo
          </button>
        </div>

        {renderMindMapNode(summary.mindMapRoot)}
      </div>

      {/* Generic SaaS Workforce Sizing Simulator */}
      <div className="p-6 rounded-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 shadow-sm space-y-4">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
            <Calculator size={18} />
          </div>
          <div>
            <h4 className="text-sm font-black text-slate-900 dark:text-white">
              Calculadora SaaS de Dimensionamento de Equipe (5x2 vs. 6x1 vs. 12x36)
            </h4>
            <p className="text-xs text-slate-500 dark:text-[#8696a0]">
              Simule qualquer operação ou nova unidade ajustando dias de funcionamento, turnos e pessoas simultâneas
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
              Dias de Operação / Semana: {simOperatingDays}d
            </label>
            <input
              type="range"
              min={5}
              max={7}
              value={simOperatingDays}
              onChange={(e) => setSimOperatingDays(Number(e.target.value))}
              className="w-full accent-indigo-600"
            />
            <span className="text-[11px] text-slate-400">5 dias (Seg–Sex) a 7 dias (Dom–Dom)</span>
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
              Turnos por Dia: {simShiftsPerDay} turno(s)
            </label>
            <input
              type="range"
              min={1}
              max={3}
              value={simShiftsPerDay}
              onChange={(e) => setSimShiftsPerDay(Number(e.target.value))}
              className="w-full accent-indigo-600"
            />
            <span className="text-[11px] text-slate-400">Ex: 1 turno único ou 2 turnos (Manhã/Noite)</span>
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229]/70 border border-slate-200 dark:border-white/10">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200 mb-1">
              Pessoas Simultâneas por Turno: {simSimultaneousPerShift}
            </label>
            <input
              type="range"
              min={1}
              max={20}
              value={simSimultaneousPerShift}
              onChange={(e) => setSimSimultaneousPerShift(Number(e.target.value))}
              className="w-full accent-indigo-600"
            />
            <span className="text-[11px] text-slate-400">
              {sizingSimulation.activePostsPerOperatingDay} postos ativos por dia de operação
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="p-4 rounded-2xl border-2 border-indigo-500/40 bg-indigo-500/10">
            <span className="text-[11px] font-bold uppercase text-indigo-700 dark:text-indigo-300">
              Quadro Ideal no Regime 5x2
            </span>
            <div className="text-2xl font-black text-slate-900 dark:text-white mt-1">
              {sizingSimulation.ideal5x2} colaboradores
            </div>
            <span className="text-[11px] text-slate-600 dark:text-[#8696a0] block mt-1">
              Inclui +{sizingSimulation.reliefBuffer5x2} folguista(s)/revezamento p/ cobrir 2 folgas/sem ({sizingSimulation.gapVsCurrentHired > 0 ? `faltam ${sizingSimulation.gapVsCurrentHired} vs. contratados atuais` : 'coberto pela equipe atual'})
            </span>
          </div>

          <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229]/60">
            <span className="text-[11px] font-bold uppercase text-slate-500 dark:text-[#8696a0]">
              Comparativo no Regime 6x1
            </span>
            <div className="text-2xl font-black text-slate-900 dark:text-white mt-1">
              {sizingSimulation.ideal6x1} colaboradores
            </div>
            <span className="text-[11px] text-slate-500 dark:text-[#8696a0] block mt-1">
              1 folga semanal por pessoa (85,7% de presença diária)
            </span>
          </div>

          <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229]/60">
            <span className="text-[11px] font-bold uppercase text-slate-500 dark:text-[#8696a0]">
              Comparativo em Plantão 12x36
            </span>
            <div className="text-2xl font-black text-slate-900 dark:text-white mt-1">
              {sizingSimulation.ideal12x36} colaboradores
            </div>
            <span className="text-[11px] text-slate-500 dark:text-[#8696a0] block mt-1">
              Dupla espelhada (dia sim / dia não) para cada posto ativo
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};

export default HrRoadmapMindMapTab;
