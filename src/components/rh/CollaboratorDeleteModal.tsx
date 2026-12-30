import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X
} from 'lucide-react';
import type { HrCollaborator360 } from '../../types/hrModule360';
import type { DeleteCollaborator360Params } from '../../services/hrModule360Service';

interface CollaboratorDeleteModalProps {
  open: boolean;
  collaborator: HrCollaborator360 | null;
  submitting: boolean;
  onClose: () => void;
  onSwitchToTermination: (collaborator: HrCollaborator360) => void;
  onConfirmPermanentDelete: (params: DeleteCollaborator360Params) => Promise<void>;
}

export const CollaboratorDeleteModal: React.FC<CollaboratorDeleteModalProps> = ({
  open,
  collaborator,
  submitting,
  onClose,
  onSwitchToTermination,
  onConfirmPermanentDelete
}) => {
  const [reason, setReason] = useState<string>('');
  const [releaseWorkforceSlotAsVacancy, setReleaseWorkforceSlotAsVacancy] =
    useState<boolean>(true);

  useEffect(() => {
    if (!open) return;
    setReason('');
    setReleaseWorkforceSlotAsVacancy(true);
  }, [open, collaborator?.id]);

  if (!open || !collaborator) return null;

  const isAlreadyTerminated =
    !collaborator.isActive || collaborator.lifecycleStatus === 'terminated';
  const cleanReason = reason.trim();
  const canDelete = cleanReason.length >= 4 && !submitting;

  const handlePermanentDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canDelete) return;
    await onConfirmPermanentDelete({
      profileId: collaborator.id,
      reason: cleanReason,
      releaseWorkforceSlotAsVacancy
    });
  };

  return (
    <div className="fixed inset-0 z-[60] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-xl max-h-[92vh] bg-white dark:bg-[#111b21] border border-slate-200 dark:border-white/10 rounded-3xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-white/10 bg-rose-500/10 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-rose-500/20 border border-rose-500/40 text-rose-600 dark:text-rose-300 flex items-center justify-center shrink-0">
              <ShieldAlert size={19} />
            </div>
            <div>
              <h2 className="text-base font-black text-slate-900 dark:text-white">
                Remover Cadastro de {collaborator.name}
              </h2>
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                Escolha entre arquivar como ex-colaborador ou excluir cadastro duplicado/incorreto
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

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Option A: Recommended Archive as Terminated */}
          {!isAlreadyTerminated && (
            <div className="p-4 rounded-2xl bg-emerald-500/10 border-2 border-emerald-500/40 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Archive size={17} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="text-xs sm:text-sm font-black text-slate-900 dark:text-white">
                    Opção A (Recomendado): Arquivar como Desligado
                  </span>
                </div>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[10px] font-black uppercase">
                  Seguro CLT
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                O colaborador sai imediatamente da lista ativa, das escalas 5x2 e das pendências cadastrais, mas seu prontuário, holerites, férias e ponto ficam guardados em{' '}
                <strong>Desligados / Histórico</strong>.
              </p>
              <button
                type="button"
                onClick={() => onSwitchToTermination(collaborator)}
                disabled={submitting}
                className="w-full px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black flex items-center justify-center gap-2 transition-colors shadow-md shadow-emerald-600/20"
              >
                <Archive size={14} />
                Arquivar como Desligado (Fluxo Guiado)
                <ArrowRight size={14} />
              </button>
            </div>
          )}

          {/* Option B: Permanent Deletion with Mandatory Audit Reason */}
          <form
            onSubmit={handlePermanentDelete}
            className="p-4 rounded-2xl bg-rose-500/5 border border-rose-500/30 space-y-3.5"
          >
            <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
              <Trash2 size={16} />
              <span className="text-xs sm:text-sm font-black">
                {isAlreadyTerminated
                  ? 'Excluir Registro Permanentemente da Base'
                  : 'Opção B: Excluir Cadastro Permanentemente'}
              </span>
            </div>

            <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
              Indicado apenas para <strong>cadastros duplicados ou lançados por engano</strong>. O registro é removido de{' '}
              <code>users_profiles</code> (sem apagar logins administrativos do Chat), e uma cópia de auditoria com{' '}
              <strong>quem excluiu, data/hora, motivo e snapshot completo</strong> fica gravada permanentemente nos Logs.
            </p>

            {collaborator.slotCode && (
              <label className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={releaseWorkforceSlotAsVacancy}
                  onChange={(e) => setReleaseWorkforceSlotAsVacancy(e.target.checked)}
                  className="rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                />
                Liberar posto ocupado (Escala #{collaborator.slotCode}) como Vaga em Aberto
              </label>
            )}

            <div>
              <label className="block text-[11px] font-bold uppercase text-rose-500 dark:text-rose-400 mb-1">
                Motivo Obrigatório da Exclusão Permanente *
              </label>
              <textarea
                rows={2}
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Ex.: Cadastro criado em duplicidade durante testes / lançamento incorreto..."
                className="w-full px-3.5 py-2 rounded-xl border border-rose-500/40 bg-white dark:bg-[#182229] text-xs font-medium text-slate-900 dark:text-white focus:outline-none focus:border-rose-500"
              />
            </div>

            <div className="pt-1 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-bold text-slate-600 dark:text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={!canDelete}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-white text-xs font-black flex items-center gap-1.5 transition-colors"
              >
                {submitting ? (
                  <RefreshCw size={13} className="animate-spin" />
                ) : (
                  <AlertTriangle size={13} />
                )}
                {submitting ? 'Excluindo & Auditando...' : 'Excluir Permanentemente'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
