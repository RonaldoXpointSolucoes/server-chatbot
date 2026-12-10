import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCheck,
  Clock,
  Layers,
  Loader2,
  Play,
  ShieldCheck,
  StopCircle,
  Undo2,
  UserCheck,
  X
} from 'lucide-react';
import { useChatStore } from '../../store/chatStore';
import { BulkAiResumeScope, PausedConversationsSummary } from '../../utils/bulkAiResume.mjs';

const EMPTY_SUMMARY: PausedConversationsSummary = {
  temporaryCount: 0,
  expiredTemporaryCount: 0,
  activeTemporaryCount: 0,
  definitiveCount: 0,
  allPausedCount: 0,
  openHumanCount: 0,
  assignedPausedCount: 0,
  blockedIgnoredCount: 0,
  selectedCount: 0
};

export const BulkResumeAiModal: React.FC = () => {
  const modalConfig = useChatStore((s) => s.bulkResumeModalConfig);
  const closeModal = useChatStore((s) => s.closeBulkResumeAiModal);
  const rawInstances = useChatStore((s) => s.rawInstances);
  const tenantInfo = useChatStore((s) => s.tenantInfo);
  const previewPausedAiConversations = useChatStore((s) => s.previewPausedAiConversations);
  const bulkResumeAiConversations = useChatStore((s) => s.bulkResumeAiConversations);
  const bulkResumeUndoToast = useChatStore((s) => s.bulkResumeUndoToast);
  const undoLastBulkResumeAi = useChatStore((s) => s.undoLastBulkResumeAi);
  const dismissBulkResumeUndoToast = useChatStore((s) => s.dismissBulkResumeUndoToast);

  const [scope, setScope] = useState<BulkAiResumeScope>('all');
  const [useAllInstances, setUseAllInstances] = useState(false);
  const [includeAssigned, setIncludeAssigned] = useState(true);
  const [includeOpenHuman, setIncludeOpenHuman] = useState(false);
  const [clearAssignedTo, setClearAssignedTo] = useState(false);

  const [summary, setSummary] = useState<PausedConversationsSummary>(EMPTY_SUMMARY);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const [isUndoing, setIsUndoing] = useState(false);

  const initialInstanceIds = useMemo(() => {
    const ids = modalConfig?.instanceIds;
    return Array.isArray(ids) && ids.length > 0 ? ids : null;
  }, [modalConfig?.instanceIds]);

  const effectiveInstanceIds = useAllInstances ? null : initialInstanceIds;

  // Sincroniza defaults quando o modal é aberto
  useEffect(() => {
    if (!modalConfig?.open) return;
    setScope(modalConfig.initialScope || 'all');
    setUseAllInstances(!initialInstanceIds);
    setIncludeAssigned(true);
    setIncludeOpenHuman(false);
    setClearAssignedTo(false);
  }, [modalConfig?.open, modalConfig?.initialScope, initialInstanceIds]);

  // Atualiza pré-contagem em tempo real quando qualquer filtro muda
  useEffect(() => {
    if (!modalConfig?.open) return;
    let cancelled = false;
    setIsLoadingPreview(true);
    previewPausedAiConversations({
      scope,
      instanceIds: effectiveInstanceIds,
      includeAssignedConversations: includeAssigned,
      includeOpenHuman
    })
      .then((res) => {
        if (!cancelled) {
          setSummary(res.summary);
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingPreview(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    modalConfig?.open,
    scope,
    effectiveInstanceIds,
    includeAssigned,
    includeOpenHuman,
    previewPausedAiConversations
  ]);

  // Fecha toast de Undo automaticamente após 10s
  useEffect(() => {
    if (!bulkResumeUndoToast) return;
    const timer = setTimeout(() => {
      dismissBulkResumeUndoToast();
    }, 10000);
    return () => clearTimeout(timer);
  }, [bulkResumeUndoToast, dismissBulkResumeUndoToast]);

  const selectedInboxLabels = useMemo(() => {
    if (!effectiveInstanceIds || effectiveInstanceIds.length === 0) {
      return 'Todas as Caixas WhatsApp';
    }
    const names = effectiveInstanceIds
      .map((id) => {
        const match = (rawInstances || []).find((i: any) => i.id === id || i.display_name === id);
        return match?.display_name || match?.whatsapp_name || match?.name || id;
      })
      .filter(Boolean);
    return names.length > 0 ? names.join(', ') : `${effectiveInstanceIds.length} caixa(s)`;
  }, [effectiveInstanceIds, rawInstances]);

  const handleConfirm = async () => {
    if (isExecuting || summary.selectedCount === 0) return;
    setIsExecuting(true);
    try {
      const res = await bulkResumeAiConversations({
        scope,
        instanceIds: effectiveInstanceIds,
        includeAssignedConversations: includeAssigned,
        includeOpenHuman,
        clearAssignedTo
      });

      closeModal();

      if (res.success && res.count > 0) {
        window.dispatchEvent(
          new CustomEvent('toast', {
            detail: {
              message: `I.A Luna retomada em ${res.count} conversa(s)!`,
              type: 'success'
            }
          })
        );
      } else if (!res.success) {
        window.dispatchEvent(
          new CustomEvent('toast', {
            detail: {
              message: res.error || 'Erro ao despausar clientes em lote.',
              type: 'error'
            }
          })
        );
      }
    } finally {
      setIsExecuting(false);
    }
  };

  const handleUndo = async () => {
    if (isUndoing) return;
    setIsUndoing(true);
    try {
      const undone = await undoLastBulkResumeAi();
      if (undone) {
        window.dispatchEvent(
          new CustomEvent('toast', {
            detail: {
              message: 'Retomada em lote desfeita. Pausas restauradas!',
              type: 'info'
            }
          })
        );
      }
    } finally {
      setIsUndoing(false);
    }
  };

  return (
    <>
      {modalConfig?.open && (
        <div className="fixed inset-0 z-[10050] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div
            className="absolute inset-0 bg-black/65 dark:bg-black/85 backdrop-blur-sm transition-opacity"
            onClick={() => !isExecuting && closeModal()}
          />

          <div
            onClick={(e) => e.stopPropagation()}
            className="relative bg-white dark:bg-[#1b2730] rounded-3xl p-6 max-w-lg w-full shadow-2xl border border-emerald-500/20 dark:border-emerald-500/25 transform transition-all animate-in fade-in zoom-in-95 duration-200 max-h-[92vh] overflow-y-auto custom-scrollbar"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 mb-4">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 dark:bg-emerald-500/20 border border-emerald-500/25 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0 shadow-inner">
                  <Play size={22} className="fill-current ml-0.5" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-gray-900 dark:text-white leading-tight">
                    Despausar I.A em Lote
                  </h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                    {tenantInfo?.name ? `${tenantInfo.name} • ` : ''}Reative a Luna em várias conversas de uma só vez
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isExecuting}
                onClick={closeModal}
                className="p-1.5 rounded-xl text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-white/5 transition-colors cursor-pointer"
                title="Fechar"
              >
                <X size={18} />
              </button>
            </div>

            {/* Escopo de Caixa */}
            <div className="mb-4 p-3 rounded-2xl bg-slate-50 dark:bg-[#111b21]/70 border border-slate-200/70 dark:border-white/10">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Layers size={12} className="text-emerald-500" />
                  Caixas WhatsApp no Escopo
                </span>
                {initialInstanceIds && (rawInstances || []).length > 1 && (
                  <button
                    type="button"
                    onClick={() => setUseAllInstances(!useAllInstances)}
                    className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    {useAllInstances ? 'Restringir à caixa selecionada' : 'Expandir para todas as caixas'}
                  </button>
                )}
              </div>
              <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                {selectedInboxLabels}
              </div>
            </div>

            {/* Seletor de Tipo de Pausa */}
            <div className="flex flex-col gap-2 mb-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Quais pausas liberar?
                </span>
                {isLoadingPreview && (
                  <span className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 font-medium">
                    <Loader2 size={12} className="animate-spin" /> Contando...
                  </span>
                )}
              </div>

              {/* Opção 1: Todas (Default) */}
              <button
                type="button"
                onClick={() => setScope('all')}
                className={`w-full text-left p-3 rounded-2xl border transition-all flex items-center justify-between gap-3 cursor-pointer ${
                  scope === 'all'
                    ? 'bg-emerald-500/12 border-emerald-500/45 ring-1 ring-emerald-500/30'
                    : 'bg-white dark:bg-[#202c33]/60 border-gray-200 dark:border-white/10 hover:border-emerald-500/30'
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <Bot size={18} className="text-emerald-500 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-gray-900 dark:text-white flex items-center gap-2">
                      Todas as Pausadas (Temporárias + Definitivas)
                    </div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                      Libera tanto avisos amarelos ("Pausada") quanto bloqueios manuais ("I.A. Off")
                    </div>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-xs font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 shrink-0">
                  {summary.allPausedCount}
                </span>
              </button>

              {/* Opção 2: Apenas Temporárias */}
              <button
                type="button"
                onClick={() => setScope('temporary')}
                className={`w-full text-left p-3 rounded-2xl border transition-all flex items-center justify-between gap-3 cursor-pointer ${
                  scope === 'temporary'
                    ? 'bg-amber-500/12 border-amber-500/45 ring-1 ring-amber-500/30'
                    : 'bg-white dark:bg-[#202c33]/60 border-gray-200 dark:border-white/10 hover:border-amber-500/30'
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <Clock size={18} className="text-amber-500 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-gray-900 dark:text-white">
                      Apenas Pausas Temporárias ("Pausada")
                    </div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                      {summary.expiredTemporaryCount > 0
                        ? `${summary.expiredTemporaryCount} vencida(s) + ${summary.activeTemporaryCount} vigente(s) — mantém I.A. Off intactas`
                        : 'Pausas por timer ou aparelho humano — mantém I.A. Off intactas'}
                    </div>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-xs font-extrabold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25 shrink-0">
                  {summary.temporaryCount}
                </span>
              </button>

              {/* Opção 3: Apenas Definitivas */}
              <button
                type="button"
                onClick={() => setScope('definitive')}
                className={`w-full text-left p-3 rounded-2xl border transition-all flex items-center justify-between gap-3 cursor-pointer ${
                  scope === 'definitive'
                    ? 'bg-rose-500/12 border-rose-500/45 ring-1 ring-rose-500/30'
                    : 'bg-white dark:bg-[#202c33]/60 border-gray-200 dark:border-white/10 hover:border-rose-500/30'
                }`}
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <StopCircle size={18} className="text-rose-500 shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-gray-900 dark:text-white">
                      Apenas Pausas Definitivas ("I.A. Off")
                    </div>
                    <div className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                      Clientes silenciados manualmente por tempo indeterminado
                    </div>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-xs font-extrabold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/25 shrink-0">
                  {summary.definitiveCount}
                </span>
              </button>
            </div>

            {/* Opções de Segurança */}
            <div className="flex flex-col gap-2 p-3 rounded-2xl bg-slate-50 dark:bg-[#111b21]/60 border border-slate-200/70 dark:border-white/10 mb-4">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <ShieldCheck size={12} className="text-emerald-500" />
                Controles de Segurança
              </span>

              {summary.assignedPausedCount > 0 && (
                <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={!includeAssigned}
                    onChange={(e) => setIncludeAssigned(!e.target.checked)}
                    className="mt-0.5 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>
                    Preservar conversas atribuídas a atendentes ({summary.assignedPausedCount} atribuída(s))
                  </span>
                </label>
              )}

              {summary.openHumanCount > 0 && (
                <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={includeOpenHuman}
                    onChange={(e) => setIncludeOpenHuman(e.target.checked)}
                    className="mt-0.5 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
                  />
                  <span>
                    Incluir também tickets abertos sem pausa explícita ({summary.openHumanCount} em status aberto)
                  </span>
                </label>
              )}

              <label className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={clearAssignedTo}
                  onChange={(e) => setClearAssignedTo(e.target.checked)}
                  className="mt-0.5 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span className="flex items-center gap-1">
                  <UserCheck size={12} className="text-slate-400 shrink-0" />
                  Remover atribuição de atendente ao devolver para I.A
                </span>
              </label>
            </div>

            {/* Nota informativa */}
            <div className="flex items-center gap-2 p-2.5 bg-amber-500/10 border border-amber-500/20 rounded-2xl text-amber-700 dark:text-amber-300 text-[11px] mb-5">
              <AlertTriangle size={14} className="shrink-0" />
              <span>
                Limpa banco, FlowEngine, guarda de 30min e cache do servidor. Contatos bloqueados permanecem bloqueados e você terá botão <strong>Desfazer</strong> após aplicar.
              </span>
            </div>

            {/* Footer */}
            <div className="flex gap-3 w-full">
              <button
                type="button"
                disabled={isExecuting}
                onClick={closeModal}
                className="flex-1 py-3 px-4 rounded-xl text-sm font-semibold bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirm}
                disabled={isExecuting || isLoadingPreview || summary.selectedCount === 0}
                className="flex-[1.35] py-3 px-4 rounded-xl text-sm font-bold bg-gradient-to-tr from-emerald-600 to-teal-500 hover:from-emerald-700 hover:to-teal-600 disabled:opacity-50 disabled:cursor-not-allowed text-white shadow-md shadow-emerald-500/25 transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                {isExecuting ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    Despausando...
                  </>
                ) : (
                  <>
                    <CheckCheck size={16} />
                    Despausar {summary.selectedCount} Cliente{summary.selectedCount === 1 ? '' : 's'}
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Flutuante de Undo (Desfazer) para Despause em Lote */}
      {bulkResumeUndoToast && (
        <div className="fixed bottom-6 left-6 z-[10060] max-w-sm w-full bg-white/90 dark:bg-[#202c33]/95 backdrop-blur-xl border border-emerald-500/25 dark:border-emerald-500/30 rounded-3xl p-4 shadow-2xl flex items-center justify-between gap-3 animate-in fade-in slide-in-from-bottom-5 duration-300 ring-4 ring-emerald-500/10">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 bg-emerald-500/20 dark:bg-emerald-500/25 rounded-2xl text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Bot size={18} />
            </div>
            <div className="flex flex-col min-w-0">
              <span className="text-xs font-bold text-gray-900 dark:text-white truncate">
                {bulkResumeUndoToast.count} Cliente(s) com I.A Retomada
              </span>
              <span className="text-[10px] text-gray-500 dark:text-gray-400">
                Luna liberada e registrada na auditoria.
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={isUndoing}
              onClick={handleUndo}
              className="flex items-center gap-1.5 px-3 py-2 bg-gradient-to-tr from-emerald-600 to-teal-500 hover:from-emerald-700 hover:to-teal-600 text-white rounded-xl text-xs font-bold uppercase transition-all shadow-md shadow-emerald-500/20 cursor-pointer"
            >
              {isUndoing ? <Loader2 size={12} className="animate-spin" /> : <Undo2 size={12} />}
              Desfazer
            </button>
            <button
              type="button"
              onClick={dismissBulkResumeUndoToast}
              className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 cursor-pointer"
              title="Fechar aviso"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}
    </>
  );
};
