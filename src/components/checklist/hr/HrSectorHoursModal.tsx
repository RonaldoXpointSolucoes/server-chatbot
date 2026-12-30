import React, { useState, useEffect } from 'react';
import {
  X,
  Clock,
  Building2,
  Plus,
  Check,
  RefreshCw,
  Users
} from 'lucide-react';
import type { SectorOperatingWindow, WeekdayKey } from '../../../types/hrWorkforce';
import { normalizeTextKey, normalizeTimeHHMM } from '../../../utils/hrWorkforceEngine.mjs';
import type { HrSectorRecord } from './HrSlotEditorModal';

export interface HrSectorOperatingHoursPatch {
  sectorId: string;
  name?: string;
  openTime: string;
  closeTime: string;
  operatingDays: WeekdayKey[];
  minActiveHeadcount: number;
}

export interface HrCreateSectorPayload {
  name: string;
  description?: string;
  openTime: string;
  closeTime: string;
  operatingDays: WeekdayKey[];
  minActiveHeadcount: number;
}

export interface HrSectorHoursModalProps {
  isOpen: boolean;
  onClose: () => void;
  sectors: HrSectorRecord[];
  sectorOperatingHours?: SectorOperatingWindow[];
  saving?: boolean;
  onSaveSectorHours: (patch: HrSectorOperatingHoursPatch) => Promise<void> | void;
  onCreateSector?: (payload: HrCreateSectorPayload) => Promise<void> | void;
}

const ALL_WEEKDAYS: Array<{ key: WeekdayKey; label: string }> = [
  { key: 'seg', label: 'Seg' },
  { key: 'ter', label: 'Ter' },
  { key: 'qua', label: 'Qua' },
  { key: 'qui', label: 'Qui' },
  { key: 'sex', label: 'Sex' },
  { key: 'sab', label: 'Sáb' },
  { key: 'dom', label: 'Dom' }
];

interface DraftSectorRow {
  sectorId: string;
  name: string;
  openTime: string;
  closeTime: string;
  operatingDays: WeekdayKey[];
  minActiveHeadcount: number;
}

export const HrSectorHoursModal: React.FC<HrSectorHoursModalProps> = ({
  isOpen,
  onClose,
  sectors,
  sectorOperatingHours = [],
  saving = false,
  onSaveSectorHours,
  onCreateSector
}) => {
  const [rows, setRows] = useState<DraftSectorRow[]>([]);
  const [savingRowId, setSavingRowId] = useState<string | null>(null);

  const [showNewSector, setShowNewSector] = useState(false);
  const [newName, setNewName] = useState('');
  const [newOpenTime, setNewOpenTime] = useState('11:00');
  const [newCloseTime, setNewCloseTime] = useState('23:00');
  const [newMinHeadcount, setNewMinHeadcount] = useState(1);
  const [newDays, setNewDays] = useState<WeekdayKey[]>([
    'seg',
    'ter',
    'qua',
    'qui',
    'sex',
    'sab',
    'dom'
  ]);

  useEffect(() => {
    if (!isOpen) return;
    const mapped: DraftSectorRow[] = sectors.map((sec) => {
      const winMatch = sectorOperatingHours.find(
        (w) =>
          w.sectorId === sec.id ||
          normalizeTextKey(w.sectorName) === normalizeTextKey(sec.name)
      );
      const rawDays = sec.operatingDays || sec.operating_days;
      const defaultDays: WeekdayKey[] =
        Array.isArray(rawDays) && rawDays.length > 0
          ? (rawDays as WeekdayKey[])
          : ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'];

      return {
        sectorId: sec.id,
        name: sec.name,
        openTime: normalizeTimeHHMM(
          winMatch?.openTime || sec.openTime || sec.open_time || '11:00',
          '11:00'
        ),
        closeTime: normalizeTimeHHMM(
          winMatch?.closeTime || sec.closeTime || sec.close_time || '23:00',
          '23:00'
        ),
        operatingDays: defaultDays,
        minActiveHeadcount: Number(
          winMatch?.minRequiredActivePerDay ??
            sec.minActiveHeadcount ??
            sec.min_active_headcount ??
            1
        )
      };
    });
    setRows(mapped);
    setShowNewSector(false);
    setNewName('');
  }, [isOpen, sectors, sectorOperatingHours]);

  if (!isOpen) return null;

  const updateRow = (sectorId: string, patch: Partial<DraftSectorRow>) => {
    setRows((prev) =>
      prev.map((r) => (r.sectorId === sectorId ? { ...r, ...patch } : r))
    );
  };

  const toggleRowDay = (sectorId: string, day: WeekdayKey) => {
    setRows((prev) =>
      prev.map((r) => {
        if (r.sectorId !== sectorId) return r;
        const exists = r.operatingDays.includes(day);
        const nextDays = exists
          ? r.operatingDays.filter((d) => d !== day)
          : [...r.operatingDays, day];
        return {
          ...r,
          operatingDays: nextDays.length > 0 ? nextDays : [day]
        };
      })
    );
  };

  const handleSaveSingle = async (row: DraftSectorRow) => {
    setSavingRowId(row.sectorId);
    try {
      await onSaveSectorHours({
        sectorId: row.sectorId,
        name: row.name,
        openTime: row.openTime,
        closeTime: row.closeTime,
        operatingDays: row.operatingDays,
        minActiveHeadcount: Math.max(1, row.minActiveHeadcount)
      });
    } finally {
      setSavingRowId(null);
    }
  };

  const handleSaveAll = async () => {
    for (const row of rows) {
      await handleSaveSingle(row);
    }
    onClose();
  };

  const handleCreateNew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onCreateSector || !newName.trim()) return;
    await onCreateSector({
      name: newName.trim(),
      openTime: newOpenTime,
      closeTime: newCloseTime,
      operatingDays: newDays,
      minActiveHeadcount: Math.max(1, newMinHeadcount)
    });
    setNewName('');
    setShowNewSector(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="w-full max-w-3xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 rounded-3xl shadow-2xl overflow-hidden my-auto max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-white/10 flex items-center justify-between bg-gradient-to-r from-indigo-500/10 via-transparent to-amber-500/10 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400">
              <Clock size={20} />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Horários Operacionais & Cobertura Mínima por Setor
              </h3>
              <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                Define janelas de abertura/fechamento para detectar turnos descobertos e gargalos de escala 5x2
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4 flex-1">
          {rows.map((row) => (
            <div
              key={row.sectorId}
              className="p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-[#182229]/60 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Building2 size={16} className="text-indigo-500" />
                  <span className="text-sm font-bold text-slate-900 dark:text-white">
                    {row.name}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={saving || savingRowId === row.sectorId}
                  onClick={() => handleSaveSingle(row)}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600/15 hover:bg-indigo-600 text-indigo-700 dark:text-indigo-300 hover:text-white text-xs font-bold transition-all flex items-center gap-1.5"
                >
                  {savingRowId === row.sectorId ? (
                    <RefreshCw size={12} className="animate-spin" />
                  ) : (
                    <Check size={12} />
                  )}
                  Aplicar Setor
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                    Abertura do Setor
                  </label>
                  <input
                    type="time"
                    value={row.openTime}
                    onChange={(e) => updateRow(row.sectorId, { openTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1">
                    Fechamento do Setor
                  </label>
                  <input
                    type="time"
                    value={row.closeTime}
                    onChange={(e) => updateRow(row.sectorId, { closeTime: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono font-bold text-slate-900 dark:text-white"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-500 dark:text-[#8696a0] mb-1 flex items-center gap-1">
                    <Users size={12} />
                    Mín. Ativos / Dia
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={row.minActiveHeadcount}
                    onChange={(e) =>
                      updateRow(row.sectorId, {
                        minActiveHeadcount: Math.max(1, Number(e.target.value))
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500 dark:text-[#8696a0] mr-1">
                  Dias de Operação ({row.operatingDays.length}d/sem):
                </span>
                {ALL_WEEKDAYS.map((d) => {
                  const active = row.operatingDays.includes(d.key);
                  return (
                    <button
                      key={d.key}
                      type="button"
                      onClick={() => toggleRowDay(row.sectorId, d.key)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all ${
                        active
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-white/10 text-slate-400'
                      }`}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}

          {/* Add New Custom SaaS Sector */}
          {onCreateSector && (
            <div className="pt-2">
              {!showNewSector ? (
                <button
                  type="button"
                  onClick={() => setShowNewSector(true)}
                  className="w-full py-3 rounded-2xl border border-dashed border-indigo-500/40 text-indigo-600 dark:text-indigo-400 text-xs font-bold hover:bg-indigo-500/5 transition-colors flex items-center justify-center gap-2"
                >
                  <Plus size={15} />
                  Criar Novo Setor Operacional (ex: BAR, DELIVERY, RECEPÇÃO...)
                </button>
              ) : (
                <form
                  onSubmit={handleCreateNew}
                  className="p-4 rounded-2xl border border-indigo-500/30 bg-indigo-500/5 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-indigo-700 dark:text-indigo-300">
                      Novo Setor Operacional da Unidade
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowNewSector(false)}
                      className="text-xs text-slate-400 hover:text-slate-600"
                    >
                      Cancelar
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                    <input
                      type="text"
                      required
                      value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      placeholder="Nome (ex: BAR)"
                      className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                    />
                    <input
                      type="time"
                      value={newOpenTime}
                      onChange={(e) => setNewOpenTime(e.target.value)}
                      className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono text-slate-900 dark:text-white"
                    />
                    <input
                      type="time"
                      value={newCloseTime}
                      onChange={(e) => setNewCloseTime(e.target.value)}
                      className="px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-mono text-slate-900 dark:text-white"
                    />
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={1}
                        value={newMinHeadcount}
                        onChange={(e) => setNewMinHeadcount(Math.max(1, Number(e.target.value)))}
                        className="w-16 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#111b21] text-xs font-bold text-slate-900 dark:text-white"
                        title="Mínimo ativo/dia"
                      />
                      <button
                        type="submit"
                        disabled={saving}
                        className="flex-1 py-2 px-3 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-500"
                      >
                        Criar
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {ALL_WEEKDAYS.map((d) => (
                      <button
                        key={d.key}
                        type="button"
                        onClick={() =>
                          setNewDays((prev) =>
                            prev.includes(d.key)
                              ? prev.length > 1
                                ? prev.filter((x) => x !== d.key)
                                : prev
                              : [...prev, d.key]
                          )
                        }
                        className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${
                          newDays.includes(d.key)
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-white dark:bg-[#111b21] border-slate-200 dark:border-white/10 text-slate-400'
                        }`}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </form>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 dark:border-white/10 flex items-center justify-end gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-600 dark:text-slate-300"
          >
            Fechar
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSaveAll}
            className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold shadow-lg shadow-indigo-600/25 flex items-center gap-2"
          >
            <Check size={14} />
            Salvar Todos os Setores
          </button>
        </div>
      </div>
    </div>
  );
};

export default HrSectorHoursModal;
