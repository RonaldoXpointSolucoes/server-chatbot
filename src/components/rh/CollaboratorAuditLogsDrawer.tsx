import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  Database,
  FolderOpen,
  History,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  UserMinus,
  UserPlus,
  X
} from 'lucide-react';
import {
  fetchHrAuditLogs,
  type HrAuditAction,
  type HrAuditLogRecord
} from '../../services/hrModule360Service';

type AuditFilterTab = 'all' | 'edits' | 'create' | 'terminate' | 'reactivate' | 'delete';

const ACTION_BADGES: Record<
  HrAuditAction,
  { label: string; badgeClass: string }
> = {
  create: {
    label: 'Cadastro',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
  },
  update: {
    label: 'Edição 360º',
    badgeClass: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30'
  },
  slot_change: {
    label: 'Escala 5x2',
    badgeClass: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30'
  },
  access_change: {
    label: 'PIN / Acesso',
    badgeClass: 'bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30'
  },
  terminate: {
    label: 'Desligamento',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
  },
  reactivate: {
    label: 'Reativação',
    badgeClass: 'bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30'
  },
  delete: {
    label: 'Exclusão Permanente',
    badgeClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
  }
};

function formatDateTimeBR(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso);
  return dt.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

export function formatDiffValuePT(val: unknown): string {
  if (val === null || val === undefined || val === '') return '— (vazio)';
  if (typeof val === 'boolean') return val ? 'Sim' : 'Não';
  if (typeof val === 'number') {
    return Number.isInteger(val)
      ? String(val)
      : val.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  if (Array.isArray(val)) {
    return val.length > 0 ? val.join(', ') : 'Nenhum';
  }
  if (typeof val === 'object') {
    return JSON.stringify(val);
  }
  return String(val);
}

interface CollaboratorAuditLogsDrawerProps {
  open: boolean;
  tenantId: string;
  onClose: () => void;
  onOpenDossier?: (profileId: string, collaboratorName: string) => void;
}

export const CollaboratorAuditLogsDrawer: React.FC<CollaboratorAuditLogsDrawerProps> = ({
  open,
  tenantId,
  onClose,
  onOpenDossier
}) => {
  const [logs, setLogs] = useState<HrAuditLogRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [filterTab, setFilterTab] = useState<AuditFilterTab>('all');
  const [search, setSearch] = useState<string>('');
  const [expandedDiffIds, setExpandedDiffIds] = useState<Record<string, boolean>>({});
  const [expandedSnapshotIds, setExpandedSnapshotIds] = useState<Record<string, boolean>>({});

  const loadLogs = useCallback(async () => {
    if (!open || !tenantId) return;
    setLoading(true);
    try {
      const data = await fetchHrAuditLogs(tenantId, {
        limit: 200,
        search: search.trim() || null
      });
      setLogs(data);
    } catch {
      setLogs([]);
    } finally {
      setLoading(false);
    }
  }, [open, tenantId, search]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      void loadLogs();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [open, loadLogs]);

  if (!open) return null;

  const visibleLogs = logs.filter((log) => {
    if (filterTab === 'all') return true;
    if (filterTab === 'edits') {
      return (
        log.action === 'update' ||
        log.action === 'slot_change' ||
        log.action === 'access_change'
      );
    }
    return log.action === filterTab;
  });

  const toggleDiff = (id: string) => {
    setExpandedDiffIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleSnapshot = (id: string) => {
    setExpandedSnapshotIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <div className="fixed inset-0 z-[60] bg-black/60 backdrop-blur-sm flex items-center justify-end">
      <div className="w-full max-w-3xl h-full bg-white dark:bg-[#111b21] border-l border-slate-200 dark:border-white/10 shadow-2xl flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-white/10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white flex items-center justify-center shadow-lg shadow-indigo-600/25 shrink-0">
              <History size={19} />
            </div>
            <div>
              <h2 className="text-base font-black text-slate-900 dark:text-white">
                Logs de Alterações, Desligamentos & Exclusões (RH 360º)
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                Trilha permanente de auditoria com identificação de responsável, antes/depois e snapshots preservados
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadLogs()}
              disabled={loading}
              className="p-2 rounded-xl border border-slate-200 dark:border-white/10 text-slate-500 hover:text-indigo-500"
              title="Atualizar Logs"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl border border-slate-200 dark:border-white/10 text-slate-400 hover:text-slate-700 dark:hover:text-white"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Search & Action Filter Bar */}
        <div className="px-6 py-3.5 border-b border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#182229]/60 space-y-3">
          <div className="relative">
            <Search
              size={14}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por colaborador, responsável, e-mail, campo alterado ou motivo..."
              className="w-full pl-9 pr-8 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-medium text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { key: 'all', label: 'Todos' },
                { key: 'edits', label: 'Edições' },
                { key: 'create', label: 'Cadastros' },
                { key: 'terminate', label: 'Desligamentos' },
                { key: 'reactivate', label: 'Reativações' },
                { key: 'delete', label: 'Exclusões' }
              ] as Array<{ key: AuditFilterTab; label: string }>
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setFilterTab(tab.key)}
                className={`px-3 py-1.5 rounded-xl text-[11px] font-black border transition-colors ${
                  filterTab === tab.key
                    ? 'bg-indigo-600 text-white border-indigo-500 shadow-sm'
                    : 'bg-white dark:bg-[#111b21] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-white/10 hover:border-indigo-400'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Logs Timeline */}
        <div className="flex-1 overflow-y-auto p-6 space-y-3.5">
          {loading ? (
            <div className="py-16 text-center space-y-2">
              <RefreshCw size={24} className="mx-auto animate-spin text-indigo-500" />
              <p className="text-xs font-bold text-slate-500 dark:text-[#8696a0]">
                Carregando histórico auditado de RH...
              </p>
            </div>
          ) : visibleLogs.length === 0 ? (
            <div className="py-16 text-center space-y-2">
              <ShieldCheck size={32} className="mx-auto text-slate-300 dark:text-slate-600" />
              <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
                Nenhum registro de auditoria encontrado para o filtro selecionado.
              </p>
              <p className="text-[11px] text-slate-400">
                Todas as criações, edições de ficha 360º, desligamentos, reativações e exclusões são gravadas automaticamente aqui.
              </p>
            </div>
          ) : (
            visibleLogs.map((log) => {
              const badge = ACTION_BADGES[log.action] || ACTION_BADGES.update;
              const hasDiffs = log.changedFields.length > 0;
              const isDiffOpen =
                expandedDiffIds[log.id] ?? (log.action === 'update' && log.changedFields.length <= 6);
              const isSnapshotOpen = Boolean(expandedSnapshotIds[log.id]);
              const snapshotObj = log.beforeSnapshot || log.afterSnapshot;

              return (
                <div
                  key={log.id}
                  className="p-4 rounded-2xl bg-slate-50/80 dark:bg-[#182229] border border-slate-200 dark:border-white/10 space-y-3"
                >
                  {/* Top Row: Badge + Collaborator + Timestamp */}
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`px-2.5 py-0.5 rounded-full border text-[10px] font-black ${badge.badgeClass}`}
                      >
                        {badge.label}
                      </span>
                      <span className="text-xs font-black text-slate-900 dark:text-white">
                        {log.targetCollaboratorName}
                      </span>
                      {log.targetCollaboratorId && onOpenDossier && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenDossier(log.targetCollaboratorId!, log.targetCollaboratorName)
                          }
                          className="px-2 py-0.5 rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300 text-[10px] font-bold flex items-center gap-1"
                        >
                          <FolderOpen size={11} />
                          Dossiê
                        </button>
                      )}
                    </div>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-[#8696a0]">
                      {formatDateTimeBR(log.createdAt)}
                    </span>
                  </div>

                  {/* Summary & Reason */}
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-200 leading-relaxed">
                    {log.summary}
                  </div>

                  {log.reason && (
                    <div className="px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-800 dark:text-amber-200">
                      <strong>Motivo registrado:</strong> {log.reason}
                    </div>
                  )}

                  {/* Actor Identification */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-slate-500 dark:text-[#8696a0]">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {log.action === 'create' ? (
                        <UserPlus size={12} className="text-emerald-500" />
                      ) : log.action === 'terminate' || log.action === 'delete' ? (
                        <UserMinus size={12} className="text-rose-500" />
                      ) : (
                        <UserCheck size={12} className="text-indigo-500" />
                      )}
                      <span>
                        Realizado por <strong className="text-slate-800 dark:text-slate-200">{log.actorName}</strong>
                        {log.actorEmail ? ` (${log.actorEmail})` : ''}
                        {log.actorRole ? ` • ${log.actorRole}` : ''}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      {hasDiffs && (
                        <button
                          type="button"
                          onClick={() => toggleDiff(log.id)}
                          className="text-[11px] font-bold text-indigo-600 dark:text-indigo-300 flex items-center gap-1 hover:underline"
                        >
                          {isDiffOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          Campos ({log.changedFields.length})
                        </button>
                      )}
                      {snapshotObj && (
                        <button
                          type="button"
                          onClick={() => toggleSnapshot(log.id)}
                          className="text-[11px] font-bold text-slate-600 dark:text-slate-300 flex items-center gap-1 hover:underline"
                        >
                          <Database size={11} />
                          {log.action === 'delete' ? 'Snapshot Preservado' : 'Snapshot JSON'}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Expandable Field-by-Field Antes -> Depois */}
                  {hasDiffs && isDiffOpen && (
                    <div className="mt-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] overflow-hidden">
                      <div className="divide-y divide-slate-100 dark:divide-white/5 text-[11px]">
                        {log.changedFields.map((diff, idx) => (
                          <div
                            key={`${log.id}-${diff.field}-${idx}`}
                            className="px-3 py-2 grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center"
                          >
                            <span className="sm:col-span-4 font-bold text-slate-700 dark:text-slate-300">
                              {diff.label}
                            </span>
                            <div className="sm:col-span-8 flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
                              {log.action !== 'create' && (
                                <>
                                  <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-700 dark:text-rose-300 line-through max-w-[220px] truncate">
                                    {formatDiffValuePT(diff.before)}
                                  </span>
                                  <ArrowRight size={11} className="text-slate-400 shrink-0" />
                                </>
                              )}
                              <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-semibold max-w-[260px] truncate">
                                {formatDiffValuePT(diff.after)}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Expandable Full Snapshot (Preserved even after permanent deletion) */}
                  {snapshotObj && isSnapshotOpen && (
                    <div className="mt-2 rounded-xl bg-slate-950 text-emerald-300 p-3 overflow-x-auto border border-slate-800">
                      <div className="text-[10px] font-bold uppercase text-slate-400 mb-1.5">
                        {log.action === 'delete'
                          ? 'Snapshot Integral Antes da Exclusão Permanente'
                          : 'Snapshot Técnico Auditado'}
                      </div>
                      <pre className="text-[10.5px] font-mono leading-relaxed max-h-64 overflow-y-auto">
                        {JSON.stringify(
                          {
                            before: log.beforeSnapshot,
                            after: log.afterSnapshot
                          },
                          null,
                          2
                        )}
                      </pre>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
