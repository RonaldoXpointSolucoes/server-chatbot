import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  UserPlus,
  UserCheck,
  Search,
  KeyRound,
  ClipboardList,
  Shield,
  Check,
  RefreshCw,
  AlertTriangle
} from 'lucide-react';
import type { ChecklistTemplateRef, WorkforceSlot } from '../../../types/hrWorkforce';
import type { HrCollaboratorProfileOption } from './HrSlotEditorModal';

export interface HrHireVacancyPayload {
  slotId: string;
  mode: 'existing' | 'new';
  existingProfileId?: string;
  newCollaborator?: {
    name: string;
    phone?: string;
    email?: string;
    pin?: string;
    role?: 'operator' | 'manager' | 'company_admin';
  };
  baseSalary?: number;
}

export interface HrHireVacancyModalProps {
  isOpen: boolean;
  onClose: () => void;
  vacancySlot: WorkforceSlot | null;
  profiles: HrCollaboratorProfileOption[];
  occupiedProfileIds?: string[];
  linkedChecklists?: ChecklistTemplateRef[];
  saving?: boolean;
  onConfirmHire: (payload: HrHireVacancyPayload) => Promise<void> | void;
}

export const HrHireVacancyModal: React.FC<HrHireVacancyModalProps> = ({
  isOpen,
  onClose,
  vacancySlot,
  profiles,
  occupiedProfileIds = [],
  linkedChecklists = [],
  saving = false,
  onConfirmHire
}) => {
  const [mode, setMode] = useState<'existing' | 'new'>('new');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedProfileId, setSelectedProfileId] = useState('');

  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPin, setNewPin] = useState('');
  const [newRole, setNewRole] = useState<'operator' | 'manager'>('operator');
  const [baseSalary, setBaseSalary] = useState<string>('0');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const occupiedSet = useMemo(() => new Set(occupiedProfileIds), [occupiedProfileIds]);

  const unallocatedProfiles = useMemo(
    () => profiles.filter((p) => !occupiedSet.has(p.id)),
    [profiles, occupiedSet]
  );

  useEffect(() => {
    if (!isOpen || !vacancySlot) return;
    setErrorMsg(null);
    setSearchQuery('');
    setBaseSalary(String(vacancySlot.baseSalary ?? 0));
    if (unallocatedProfiles.length > 0) {
      setMode('existing');
      setSelectedProfileId(unallocatedProfiles[0].id);
    } else {
      setMode('new');
      setSelectedProfileId('');
    }
    setNewName('');
    setNewPhone('');
    setNewEmail('');
    setNewPin('');
    setNewRole('operator');
  }, [isOpen, vacancySlot, unallocatedProfiles]);

  const filteredProfiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return profiles;
    return profiles.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.email && p.email.toLowerCase().includes(q)) ||
        (p.pin && p.pin.includes(q))
    );
  }, [profiles, searchQuery]);

  if (!isOpen || !vacancySlot) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (mode === 'existing') {
      if (!selectedProfileId) {
        setErrorMsg('Selecione um colaborador cadastrado para alocar nesta vaga.');
        return;
      }
      await onConfirmHire({
        slotId: vacancySlot.id,
        mode: 'existing',
        existingProfileId: selectedProfileId,
        baseSalary: Math.max(0, Number(baseSalary) || 0)
      });
    } else {
      if (!newName.trim()) {
        setErrorMsg('Informe o nome completo do novo colaborador contratado.');
        return;
      }
      if (newPin && newPin.length !== 5) {
        setErrorMsg('O PIN do Totem deve conter exatamente 5 dígitos numéricos (ou ficar em branco para geração automática).');
        return;
      }
      await onConfirmHire({
        slotId: vacancySlot.id,
        mode: 'new',
        newCollaborator: {
          name: newName.trim(),
          phone: newPhone.trim() || undefined,
          email: newEmail.trim() || undefined,
          pin: newPin.trim() || undefined,
          role: newRole
        },
        baseSalary: Math.max(0, Number(baseSalary) || 0)
      });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="w-full max-w-xl bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 rounded-3xl shadow-2xl overflow-hidden my-auto">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-white/10 bg-gradient-to-r from-emerald-500/15 via-transparent to-indigo-500/10 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <UserPlus size={20} />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Preencher Vaga #{vacancySlot.slotCode} — {vacancySlot.roleTitle}
              </h3>
              <p className="text-xs text-slate-500 dark:text-[#8696a0]">
                Setor {vacancySlot.sectorName} • Turno {vacancySlot.contractualStartTime}–{vacancySlot.contractualEndTime} ({vacancySlot.regime})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/5"
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {errorMsg && (
            <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-300 text-xs font-medium flex items-center gap-2">
              <AlertTriangle size={15} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Checklists auto-inherited notice */}
          {linkedChecklists.length > 0 && (
            <div className="p-3.5 rounded-2xl bg-indigo-500/10 border border-indigo-500/25 flex items-start gap-2.5">
              <ClipboardList size={16} className="text-indigo-500 shrink-0 mt-0.5" />
              <div className="text-xs">
                <span className="font-bold text-indigo-700 dark:text-indigo-300 block">
                  {linkedChecklists.length} rotina(s) de checklist assumidas automaticamente!
                </span>
                <span className="text-slate-600 dark:text-[#8696a0]">
                  Ao contratar, o colaborador assume imediatamente:{' '}
                  {linkedChecklists.map((c) => c.title).join(', ')}.
                </span>
              </div>
            </div>
          )}

          {/* Mode Tabs */}
          <div className="grid grid-cols-2 gap-2 p-1 rounded-2xl bg-slate-100 dark:bg-[#182229]">
            <button
              type="button"
              onClick={() => setMode('new')}
              className={`py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                mode === 'new'
                  ? 'bg-white dark:bg-[#111b21] text-emerald-600 dark:text-emerald-400 shadow-sm'
                  : 'text-slate-500 dark:text-[#8696a0]'
              }`}
            >
              <UserPlus size={14} />
              Novo Colaborador
            </button>
            <button
              type="button"
              onClick={() => setMode('existing')}
              className={`py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                mode === 'existing'
                  ? 'bg-white dark:bg-[#111b21] text-indigo-600 dark:text-indigo-400 shadow-sm'
                  : 'text-slate-500 dark:text-[#8696a0]'
              }`}
            >
              <UserCheck size={14} />
              Usar Cadastro Existente ({profiles.length})
            </button>
          </div>

          {mode === 'existing' ? (
            <div className="space-y-3">
              <div className="relative">
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar colaborador por nome, e-mail ou PIN..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
                {filteredProfiles.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-6">
                    Nenhum colaborador encontrado. Use a aba &ldquo;Novo Colaborador&rdquo;.
                  </p>
                ) : (
                  filteredProfiles.map((prof) => {
                    const isAllocated = occupiedSet.has(prof.id);
                    const isSelected = selectedProfileId === prof.id;
                    return (
                      <button
                        key={prof.id}
                        type="button"
                        onClick={() => setSelectedProfileId(prof.id)}
                        className={`w-full p-3 rounded-2xl border text-left transition-all flex items-center justify-between gap-2 ${
                          isSelected
                            ? 'border-indigo-500 bg-indigo-500/10'
                            : 'border-slate-200 dark:border-white/10 bg-slate-50/60 dark:bg-[#182229]/60 hover:border-indigo-400/50'
                        }`}
                      >
                        <div>
                          <span className="text-xs font-bold text-slate-900 dark:text-white block">
                            {prof.name}
                          </span>
                          <span className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                            {prof.pin ? `PIN Totem: ${prof.pin} (preservado)` : 'Sem PIN'}{' '}
                            {prof.hasChatLogin ? '• Acesso Chat Ativo' : ''}
                          </span>
                        </div>
                        {isAllocated ? (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-300 border border-amber-500/30 font-bold">
                            Já em outro posto
                          </span>
                        ) : (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30 font-bold">
                            Disponível
                          </span>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Nome Completo do Contratado *
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ex: Carlos Eduardo"
                  className="w-full px-3 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-sm text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Telefone / WhatsApp
                </label>
                <input
                  type="text"
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  placeholder="(11) 99999-9999"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  E-mail (Opcional)
                </label>
                <input
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="colaborador@empresa.com.br"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1 flex items-center gap-1">
                  <KeyRound size={12} />
                  PIN do Totem (5 dígitos)
                </label>
                <input
                  type="text"
                  maxLength={5}
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 5))}
                  placeholder="Automático se vazio"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-mono text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1 flex items-center gap-1">
                  <Shield size={12} />
                  Perfil no Checklist
                </label>
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as 'operator' | 'manager')}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs text-slate-900 dark:text-white"
                >
                  <option value="operator">Operador</option>
                  <option value="manager">Gerente / Líder</option>
                </select>
              </div>
            </div>
          )}

          {/* Base Salary Confirmation */}
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Salário Base Mensal Acordado (R$)
            </label>
            <input
              type="number"
              step="0.01"
              min={0}
              value={baseSalary}
              onChange={(e) => setBaseSalary(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-sm font-bold text-slate-900 dark:text-white"
            />
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-white/10 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-600 dark:text-slate-300"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/25 transition-all flex items-center gap-2 disabled:opacity-60"
            >
              {saving ? <RefreshCw size={14} className="animate-spin" /> : <Check size={14} />}
              Confirmar Contratação & Ativar Posto
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default HrHireVacancyModal;
