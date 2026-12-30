import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Calculator,
  Clock,
  FileSpreadsheet,
  FolderOpen,
  History,
  RefreshCw,
  RotateCcw,
  Umbrella,
  UserCheck,
  X
} from 'lucide-react';
import {
  fetchCollaboratorHistoricalDossier,
  type HrCollaboratorHistoricalDossier
} from '../../services/hrModule360Service';
import type { HrCollaborator360 } from '../../types/hrModule360';
import { formatDiffValuePT } from './CollaboratorAuditLogsDrawer';
import { TERMINATION_MODALITY_OPTIONS } from './CollaboratorTerminationModal';

type DossierTab = 'summary' | 'payroll' | 'vacations_trct' | 'attendance' | 'audit';

const ATTENDANCE_EVENT_LABELS: Record<string, string> = {
  clock_in: 'Entrada',
  break_start: 'Início Intervalo',
  break_end: 'Fim Intervalo',
  clock_out: 'Saída',
  absence_unjustified: 'Falta Injustificada',
  absence_medical: 'Atestado Médico',
  absence_justified: 'Falta Justificada',
  manual_adjustment: 'Ajuste Manual'
};

const VACATION_STATUS_LABELS: Record<string, string> = {
  accruing: 'Em Aquisição',
  available: 'Disponível',
  scheduled: 'Programadas',
  enjoying: 'Em Gozo',
  completed: 'Concluídas',
  expired_double: 'Vencidas (Dobra)',
  cancelled: 'Canceladas'
};

function formatBRL(val: number | null | undefined): string {
  const n = Number(val ?? 0);
  if (!Number.isFinite(n)) return 'R$ 0,00';
  return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatCentsBRL(cents: number | null | undefined): string {
  return formatBRL(Number(cents ?? 0) / 100);
}

function formatIsoBR(iso: string | null | undefined): string {
  const clean = String(iso || '').trim().slice(0, 10);
  const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '—';
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formatDateTimeBR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso);
  return dt.toLocaleString('pt-BR');
}

interface CollaboratorHistoricalDossierModalProps {
  open: boolean;
  tenantId: string;
  profileId: string | null;
  fallbackName?: string | null;
  onClose: () => void;
  onNavigateRoute: (route: string) => void;
  onReactivate?: (collaborator: HrCollaborator360) => void;
}

export const CollaboratorHistoricalDossierModal: React.FC<
  CollaboratorHistoricalDossierModalProps
> = ({
  open,
  tenantId,
  profileId,
  fallbackName,
  onClose,
  onNavigateRoute,
  onReactivate
}) => {
  const [dossier, setDossier] = useState<HrCollaboratorHistoricalDossier | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [tab, setTab] = useState<DossierTab>('summary');

  const loadDossier = useCallback(async () => {
    if (!open || !tenantId || !profileId) return;
    setLoading(true);
    try {
      const data = await fetchCollaboratorHistoricalDossier(tenantId, profileId);
      setDossier(data);
    } catch {
      setDossier(null);
    } finally {
      setLoading(false);
    }
  }, [open, tenantId, profileId]);

  useEffect(() => {
    if (!open) return;
    setTab('summary');
    void loadDossier();
  }, [open, loadDossier]);

  if (!open || !profileId) return null;

  const collab = dossier?.collaborator ?? null;
  const deletedSnap = (dossier?.deletedSnapshot ?? null) as Record<string, any> | null;
  const displayName =
    collab?.name ||
    (deletedSnap?.name ? String(deletedSnap.name) : null) ||
    fallbackName ||
    'Colaborador';

  const isDeleted = !collab && Boolean(deletedSnap);
  const isTerminated = Boolean(
    collab && (!collab.isActive || collab.lifecycleStatus === 'terminated')
  );

  const modalityRaw = collab?.terminationModality ?? deletedSnap?.terminationModality ?? null;
  const modalityLabel = modalityRaw
    ? TERMINATION_MODALITY_OPTIONS.find((m) => m.value === modalityRaw)?.label ??
      String(modalityRaw)
    : null;

  const hireDate = collab?.hireDate ?? deletedSnap?.hireDate ?? null;
  const terminationDate =
    collab?.terminationDate ??
    collab?.archivedAt ??
    deletedSnap?.terminationDate ??
    deletedSnap?.archivedAt ??
    null;

  return (
    <div className="fixed inset-0 z-[65] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-4xl max-h-[92vh] bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 rounded-3xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-600 to-slate-700 text-white flex items-center justify-center shrink-0">
              <FolderOpen size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-black text-slate-900 dark:text-white">
                  Dossiê Histórico 360º • {displayName}
                </h2>
                {isDeleted ? (
                  <span className="px-2.5 py-0.5 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30 text-[10px] font-black">
                    Cadastro Excluído (Snapshot Preservado)
                  </span>
                ) : isTerminated ? (
                  <span className="px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[10px] font-black">
                    Ex-Colaborador (Desligado)
                  </span>
                ) : (
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-[10px] font-black">
                    Quadro Ativo
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-[#8696a0] mt-0.5">
                Admissão: <strong>{formatIsoBR(hireDate)}</strong>
                {terminationDate ? (
                  <>
                    {' '}
                    ➔ Desligamento: <strong>{formatIsoBR(terminationDate)}</strong>
                  </>
                ) : null}
                {modalityLabel ? ` • ${modalityLabel}` : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {collab && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateRoute(`/rh/provisoes?profileId=${collab.id}`);
                  }}
                  className="px-3 py-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs font-bold flex items-center gap-1.5"
                >
                  <Calculator size={13} />
                  Férias / TRCT
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onNavigateRoute(`/rh/folha?profileId=${collab.id}`);
                  }}
                  className="px-3 py-1.5 rounded-xl border border-indigo-500/30 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-xs font-bold flex items-center gap-1.5"
                >
                  <FileSpreadsheet size={13} />
                  Holerites na Folha
                </button>
              </>
            )}
            {collab && isTerminated && onReactivate && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onReactivate(collab);
                }}
                className="px-3 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-black flex items-center gap-1.5"
              >
                <RotateCcw size={13} />
                Reativar / Readmitir
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl border border-slate-200 dark:border-white/10 text-slate-400 hover:text-slate-700 dark:hover:text-white"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-6 pt-3 border-b border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#182229]/60 flex gap-1.5 overflow-x-auto">
          {(
            [
              { key: 'summary', label: 'Resumo & Contrato', icon: UserCheck },
              {
                key: 'payroll',
                label: `Holerites (${dossier?.payrollEntries.length || 0})`,
                icon: FileSpreadsheet
              },
              {
                key: 'vacations_trct',
                label: `Férias & TRCT (${(dossier?.vacations.length || 0) + (dossier?.terminationSimulations.length || 0)})`,
                icon: Umbrella
              },
              {
                key: 'attendance',
                label: `Ponto (${dossier?.attendanceEvents.length || 0})`,
                icon: Clock
              },
              {
                key: 'audit',
                label: `Auditoria (${dossier?.auditLogs.length || 0})`,
                icon: History
              }
            ] as Array<{
              key: DossierTab;
              label: string;
              icon: React.ComponentType<{ size?: number }>;
            }>
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={`px-3.5 py-2.5 rounded-t-xl text-xs font-black flex items-center gap-1.5 border-b-2 whitespace-nowrap transition-colors ${
                  active
                    ? 'border-indigo-500 text-indigo-600 dark:text-indigo-300 bg-white dark:bg-[#111b21]'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                <Icon size={13} />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {loading ? (
            <div className="py-16 text-center space-y-2">
              <RefreshCw size={24} className="mx-auto animate-spin text-indigo-500" />
              <p className="text-xs font-bold text-slate-500 dark:text-[#8696a0]">
                Carregando dossiê histórico completo...
              </p>
            </div>
          ) : tab === 'summary' ? (
            <div className="space-y-4 text-xs">
              {isTerminated && collab && (
                <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 space-y-1.5">
                  <div className="font-black text-amber-800 dark:text-amber-200">
                    Registro de Desligamento Arquivado
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-slate-700 dark:text-slate-200">
                    <div>
                      <strong>Data:</strong> {formatIsoBR(terminationDate)}
                    </div>
                    <div>
                      <strong>Modalidade:</strong> {modalityLabel || 'Desligamento / Inativação'}
                    </div>
                    <div>
                      <strong>Registrado por:</strong>{' '}
                      {collab.terminatedByName || 'Histórico Anterior'}
                    </div>
                  </div>
                  {collab.terminationReason && (
                    <div className="text-[11px] text-slate-700 dark:text-slate-200">
                      <strong>Motivo:</strong> {collab.terminationReason}
                    </div>
                  )}
                  {collab.terminationNotes && (
                    <div className="text-[11px] text-slate-600 dark:text-slate-300">
                      <strong>Observações:</strong> {collab.terminationNotes}
                    </div>
                  )}
                  <div className="text-[11px] font-bold">
                    Elegível para recontratação:{' '}
                    <span className={collab.rehireEligible ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'}>
                      {collab.rehireEligible ? 'Sim' : 'Não'}
                    </span>
                  </div>
                </div>
              )}

              {isDeleted && deletedSnap && (
                <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 space-y-1.5">
                  <div className="font-black text-rose-700 dark:text-rose-300">
                    Registro Físico Excluído — Snapshot Auditado Preservado
                  </div>
                  <div className="text-[11px] text-slate-700 dark:text-slate-200">
                    <strong>Excluído por:</strong> {String(deletedSnap.deletedBy || 'Administrador')} •{' '}
                    <strong>Em:</strong> {formatDateTimeBR(deletedSnap.deletedAt)}
                  </div>
                  {deletedSnap.deleteReason && (
                    <div className="text-[11px] text-slate-700 dark:text-slate-200">
                      <strong>Motivo da exclusão:</strong> {String(deletedSnap.deleteReason)}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10">
                  <span className="block text-[10px] font-bold uppercase text-slate-400">
                    Cargo & Setor
                  </span>
                  <span className="font-black text-slate-900 dark:text-white">
                    {collab?.cargoName ?? deletedSnap?.cargoName ?? 'Não informado'}
                  </span>
                  <span className="block text-[11px] text-slate-500">
                    {collab?.sectorName ?? deletedSnap?.sectorName ?? 'Sem setor'}
                  </span>
                </div>

                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10">
                  <span className="block text-[10px] font-bold uppercase text-slate-400">
                    Último Salário Base
                  </span>
                  <span className="font-black text-emerald-600 dark:text-emerald-400">
                    {formatBRL(collab?.baseSalary ?? deletedSnap?.baseSalary ?? 0)}
                  </span>
                  <span className="block text-[11px] text-slate-500">
                    Contrato: {String(collab?.contractType ?? deletedSnap?.contractType ?? 'clt').toUpperCase()}
                  </span>
                </div>

                <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10">
                  <span className="block text-[10px] font-bold uppercase text-slate-400">
                    Documentos & Contato
                  </span>
                  <span className="font-bold text-slate-800 dark:text-slate-200 block">
                    CPF: {collab?.cpf ?? deletedSnap?.cpf ?? '—'}
                  </span>
                  <span className="text-[11px] text-slate-500 block truncate">
                    {collab?.email ?? deletedSnap?.email ?? '—'}
                  </span>
                </div>
              </div>
            </div>
          ) : tab === 'payroll' ? (
            dossier && dossier.payrollEntries.length > 0 ? (
              <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-white/10">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50 dark:bg-[#182229] text-[10px] font-black uppercase text-slate-500">
                    <tr>
                      <th className="py-2.5 px-3">Competência</th>
                      <th className="py-2.5 px-3">Salário Base</th>
                      <th className="py-2.5 px-3">Proventos Brutos</th>
                      <th className="py-2.5 px-3">Descontos</th>
                      <th className="py-2.5 px-3">Líquido</th>
                      <th className="py-2.5 px-3">FGTS</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-white/5">
                    {dossier.payrollEntries.map((pe, idx) => (
                      <tr key={pe.id || `${pe.competence}-${idx}`}>
                        <td className="py-2.5 px-3 font-black">{pe.competence}</td>
                        <td className="py-2.5 px-3">{formatCentsBRL(pe.baseSalaryCents)}</td>
                        <td className="py-2.5 px-3">{formatCentsBRL(pe.grossEarningsCents)}</td>
                        <td className="py-2.5 px-3 text-rose-500">
                          -{formatCentsBRL(pe.totalDiscountsCents)}
                        </td>
                        <td className="py-2.5 px-3 font-black text-emerald-600 dark:text-emerald-400">
                          {formatCentsBRL(pe.netCents)}
                        </td>
                        <td className="py-2.5 px-3">{formatCentsBRL(pe.fgtsCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="py-10 text-center text-xs text-slate-500">
                Nenhum holerite importado registrado para este colaborador.
              </p>
            )
          ) : tab === 'vacations_trct' ? (
            <div className="space-y-5 text-xs">
              <div>
                <h4 className="text-xs font-black uppercase text-slate-400 mb-2">
                  Histórico de Férias ({dossier?.vacations.length || 0})
                </h4>
                {dossier && dossier.vacations.length > 0 ? (
                  <div className="space-y-2">
                    {dossier.vacations.map((v) => (
                      <div
                        key={v.id}
                        className="p-3 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-bold">
                            Aquisitivo: {formatIsoBR(v.acquisitiveStart)} a{' '}
                            {formatIsoBR(v.acquisitiveEnd)}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Gozo: {formatIsoBR(v.enjoymentStart)} a {formatIsoBR(v.enjoymentEnd)} •{' '}
                            {v.enjoyedDays}d gozo / {v.soldAbonoDays}d abono
                          </div>
                        </div>
                        <div className="text-right">
                          <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-black">
                            {VACATION_STATUS_LABELS[v.status] || v.status}
                          </span>
                          <div className="font-black text-emerald-600 dark:text-emerald-400 mt-0.5">
                            {formatBRL(v.netAmount)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-slate-500">Nenhum ciclo de férias gravado.</p>
                )}
              </div>

              <div>
                <h4 className="text-xs font-black uppercase text-slate-400 mb-2">
                  Simulações Rescisórias TRCT ({dossier?.terminationSimulations.length || 0})
                </h4>
                {dossier && dossier.terminationSimulations.length > 0 ? (
                  <div className="space-y-2">
                    {dossier.terminationSimulations.map((sim) => (
                      <div
                        key={sim.id}
                        className="p-3 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-bold">
                            {TERMINATION_MODALITY_OPTIONS.find((m) => m.value === sim.modality)
                              ?.label || sim.modality}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Data base: {formatIsoBR(sim.terminationDate)} • Multa FGTS:{' '}
                            {formatBRL(sim.fgtsFineTotal)}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="font-black text-emerald-600 dark:text-emerald-400">
                            Líquido: {formatBRL(sim.netEmployeeTotal)}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            Custo Empresa: {formatBRL(sim.totalEmployerCost)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-slate-500">Nenhuma simulação de TRCT salva.</p>
                )}
              </div>
            </div>
          ) : tab === 'attendance' ? (
            dossier && dossier.attendanceEvents.length > 0 ? (
              <div className="space-y-2 text-xs">
                {dossier.attendanceEvents.map((ev) => (
                  <div
                    key={ev.id}
                    className="p-3 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div>
                      <span className="font-black">{formatIsoBR(ev.workDate)}</span> •{' '}
                      <span className="font-semibold">
                        {ATTENDANCE_EVENT_LABELS[ev.eventType] || ev.eventType}
                      </span>
                      {ev.justification && (
                        <div className="text-[11px] text-slate-500 mt-0.5">{ev.justification}</div>
                      )}
                    </div>
                    <span className="text-[11px] text-slate-500 font-mono">
                      {ev.source} • {ev.status}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="py-10 text-center text-xs text-slate-500">
                Nenhuma ocorrência de ponto ou frequência registrada.
              </p>
            )
          ) : dossier && dossier.auditLogs.length > 0 ? (
            <div className="space-y-3 text-xs">
              {dossier.auditLogs.map((log) => (
                <div
                  key={log.id}
                  className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#182229] border border-slate-200 dark:border-white/10 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-black text-slate-900 dark:text-white">{log.summary}</span>
                    <span className="text-[11px] font-mono text-slate-500">
                      {formatDateTimeBR(log.createdAt)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Responsável: <strong>{log.actorName}</strong>
                    {log.actorEmail ? ` (${log.actorEmail})` : ''}
                  </div>
                  {log.reason && (
                    <div className="text-[11px] text-amber-700 dark:text-amber-300">
                      <strong>Motivo:</strong> {log.reason}
                    </div>
                  )}
                  {log.changedFields.length > 0 && (
                    <div className="pt-1 space-y-1">
                      {log.changedFields.map((f, i) => (
                        <div
                          key={`${log.id}-${f.field}-${i}`}
                          className="flex flex-wrap items-center gap-1.5 text-[11px]"
                        >
                          <span className="font-bold text-slate-700 dark:text-slate-300">
                            {f.label}:
                          </span>
                          {log.action !== 'create' && (
                            <>
                              <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-700 dark:text-rose-300 line-through">
                                {formatDiffValuePT(f.before)}
                              </span>
                              <ArrowRight size={10} className="text-slate-400" />
                            </>
                          )}
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-semibold">
                            {formatDiffValuePT(f.after)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="py-10 text-center text-xs text-slate-500">
              Nenhum evento de auditoria registrado ainda para este colaborador.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
