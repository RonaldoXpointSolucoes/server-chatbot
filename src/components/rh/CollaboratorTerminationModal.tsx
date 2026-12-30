import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Calculator,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  KeyRound,
  RefreshCw,
  UserMinus,
  X
} from 'lucide-react';
import type { HrCollaborator360, TerminationModality } from '../../types/hrModule360';
import type { TerminateCollaborator360Params } from '../../services/hrModule360Service';

export const TERMINATION_MODALITY_OPTIONS: Array<{
  value: TerminationModality;
  label: string;
}> = [
  { value: 'sem_justa_causa', label: 'Dispensa sem Justa Causa (Empregador)' },
  { value: 'acordo_mutuo', label: 'Acordo Mútuo (Art. 484-A CLT)' },
  { value: 'pedido_demissao', label: 'Pedido de Demissão (Colaborador)' },
  { value: 'termino_experiencia_prazo', label: 'Término de Experiência no Prazo' },
  {
    value: 'termino_experiencia_antecipado_empregador',
    label: 'Rescisão Antecipada da Experiência (Empregador — Art. 479)'
  },
  {
    value: 'termino_experiencia_antecipado_empregado',
    label: 'Rescisão Antecipada da Experiência (Empregado — Art. 480)'
  },
  { value: 'justa_causa', label: 'Dispensa por Justa Causa (Art. 482 CLT)' }
];

interface CollaboratorTerminationModalProps {
  open: boolean;
  collaborator: HrCollaborator360 | null;
  submitting: boolean;
  onClose: () => void;
  onSimulateTrct: (profileId: string) => void;
  onConfirmTerminate: (params: TerminateCollaborator360Params) => Promise<void>;
}

export const CollaboratorTerminationModal: React.FC<CollaboratorTerminationModalProps> = ({
  open,
  collaborator,
  submitting,
  onClose,
  onSimulateTrct,
  onConfirmTerminate
}) => {
  const todayIso = new Date().toISOString().slice(0, 10);

  const [terminationDate, setTerminationDate] = useState<string>(todayIso);
  const [terminationModality, setTerminationModality] =
    useState<TerminationModality>('sem_justa_causa');
  const [terminationReason, setTerminationReason] = useState<string>('');
  const [terminationNotes, setTerminationNotes] = useState<string>('');
  const [rehireEligible, setRehireEligible] = useState<boolean>(true);
  const [releaseWorkforceSlotAsVacancy, setReleaseWorkforceSlotAsVacancy] =
    useState<boolean>(true);
  const [removeFromActiveChecklists, setRemoveFromActiveChecklists] = useState<boolean>(true);
  const [clearTotemPin, setClearTotemPin] = useState<boolean>(false);

  useEffect(() => {
    if (!open || !collaborator) return;
    setTerminationDate(
      collaborator.terminationDate ? collaborator.terminationDate.slice(0, 10) : todayIso
    );
    setTerminationModality(
      (collaborator.terminationModality as TerminationModality) || 'sem_justa_causa'
    );
    setTerminationReason(collaborator.terminationReason || '');
    setTerminationNotes(collaborator.terminationNotes || '');
    setRehireEligible(collaborator.rehireEligible !== false);
    setReleaseWorkforceSlotAsVacancy(true);
    setRemoveFromActiveChecklists(true);
    setClearTotemPin(false);
  }, [open, collaborator, todayIso]);

  if (!open || !collaborator) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await onConfirmTerminate({
      profileId: collaborator.id,
      terminationDate: terminationDate || todayIso,
      terminationModality,
      terminationReason: terminationReason.trim() || null,
      terminationNotes: terminationNotes.trim() || null,
      rehireEligible,
      releaseWorkforceSlotAsVacancy,
      removeFromActiveChecklists,
      clearTotemPin
    });
  };

  return (
    <div className="fixed inset-0 z-[60] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-2xl max-h-[92vh] bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 rounded-3xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-white/10 bg-amber-500/10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/20 border border-amber-500/40 text-amber-600 dark:text-amber-300 flex items-center justify-center shrink-0">
              <UserMinus size={19} />
            </div>
            <div>
              <h2 className="text-base font-black text-slate-900 dark:text-white">
                Desligar Colaborador & Arquivar no Histórico
              </h2>
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                {collaborator.name}
                {collaborator.cargoName ? ` • ${collaborator.cargoName}` : ''}
                {collaborator.sectorName ? ` (${collaborator.sectorName})` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="p-2 rounded-xl border border-slate-200 dark:border-white/10 text-slate-400 hover:text-slate-700 dark:hover:text-white"
          >
            <X size={16} />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* TRCT Shortcut Callout */}
          <div className="p-4 rounded-2xl bg-indigo-500/10 border border-indigo-500/30 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5 max-w-md">
              <div className="text-xs font-black text-slate-900 dark:text-white flex items-center gap-1.5">
                <Calculator size={14} className="text-indigo-500" />
                Deseja calcular as verbas rescisórias (TRCT + Multa FGTS) antes?
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                Você pode simular aviso prévio proporcional (Lei 12.506/2011), saldo de salário, férias e 13º proporcionais em 1 clique.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onSimulateTrct(collaborator.id)}
              className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-black flex items-center gap-1.5 transition-colors shrink-0"
            >
              <Calculator size={13} />
              Simular TRCT Primeiro
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                Data do Desligamento *
              </label>
              <div className="relative">
                <Calendar
                  size={13}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                />
                <input
                  type="date"
                  required
                  value={terminationDate}
                  onChange={(e) => setTerminationDate(e.target.value)}
                  className="w-full pl-8 pr-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                Modalidade CLT da Rescisão *
              </label>
              <select
                value={terminationModality}
                onChange={(e) => setTerminationModality(e.target.value as TerminationModality)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
              >
                {TERMINATION_MODALITY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                Motivo do Desligamento
              </label>
              <input
                type="text"
                value={terminationReason}
                onChange={(e) => setTerminationReason(e.target.value)}
                placeholder="Ex.: Redução de turno, nova oportunidade profissional, término do período de experiência..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs font-bold text-slate-900 dark:text-white"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold uppercase text-slate-400 mb-1">
                Observações do Prontuário / Acordos de Homologação
              </label>
              <textarea
                rows={2}
                value={terminationNotes}
                onChange={(e) => setTerminationNotes(e.target.value)}
                placeholder="Observações internas sobre aviso prévio, entrega de EPIs/uniforme, exame demissional..."
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] text-xs text-slate-900 dark:text-white"
              />
            </div>
          </div>

          {/* Operational Automations */}
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#182229]/80 border border-slate-200 dark:border-white/10 space-y-3">
            <div className="text-xs font-black text-slate-800 dark:text-slate-200">
              Ações Automáticas de Desvinculação Operacional
            </div>

            <label className="flex items-start gap-2.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={releaseWorkforceSlotAsVacancy}
                onChange={(e) => setReleaseWorkforceSlotAsVacancy(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <div>
                <span className="font-bold text-slate-900 dark:text-white">
                  Liberar posto na Escala 5x2 como Vaga em Aberto
                </span>
                <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                  {collaborator.slotCode
                    ? `O posto atual (Escala #${collaborator.slotCode}) ficará disponível imediatamente como Vaga Aberta para reposição.`
                    : 'Caso haja posto vinculado na Escala 5x2, ele será convertido em Vaga Aberta.'}
                </p>
              </div>
            </label>

            <label className="flex items-start gap-2.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={removeFromActiveChecklists}
                onChange={(e) => setRemoveFromActiveChecklists(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <div>
                <span className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <ClipboardCheck size={13} className="text-indigo-500" />
                  Remover da lista nominal de checklists ativos
                </span>
                <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                  Impede alertas de atraso em rotinas futuras, preservando 100% das execuções passadas.
                </p>
              </div>
            </label>

            <label className="flex items-start gap-2.5 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={clearTotemPin}
                onChange={(e) => setClearTotemPin(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <div>
                <span className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <KeyRound size={13} className="text-emerald-500" />
                  Revogar / Limpar PIN de 5 dígitos do Totem Cozinha
                </span>
                <p className="text-[11px] text-slate-500 dark:text-[#8696a0]">
                  Bloqueia imediatamente novas assinaturas no Totem PWA com o PIN antigo.
                </p>
              </div>
            </label>

            <label className="flex items-start gap-2.5 text-xs cursor-pointer pt-1 border-t border-slate-200/70 dark:border-white/10">
              <input
                type="checkbox"
                checked={rehireEligible}
                onChange={(e) => setRehireEligible(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
              />
              <div>
                <span className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <CheckCircle2 size={13} className="text-emerald-500" />
                  Elegível para recontratação / readmissão futura
                </span>
              </div>
            </label>
          </div>

          <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-2.5 text-[11px] text-emerald-800 dark:text-emerald-200">
            <Archive size={15} className="text-emerald-500 shrink-0 mt-0.5" />
            <span>
              <strong>Preservação Integral:</strong> O colaborador sairá de todas as telas e contagens operacionais ativas e ficará arquivado em{' '}
              <strong>Desligados / Histórico</strong> com holerites, férias, ponto, TRCT e log de auditoria 100% preservados.
            </span>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#182229] flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-600 dark:text-slate-300"
          >
            Cancelar
          </button>

          <button
            type="submit"
            disabled={submitting}
            className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-600 to-rose-600 hover:from-amber-500 hover:to-rose-500 disabled:opacity-50 text-white text-xs font-black shadow-lg shadow-rose-600/20 flex items-center gap-2"
          >
            {submitting ? <RefreshCw size={14} className="animate-spin" /> : <AlertTriangle size={14} />}
            {submitting ? 'Arquivando Desligamento...' : 'Confirmar Desligamento & Arquivar'}
          </button>
        </div>
      </form>
    </div>
  );
};
