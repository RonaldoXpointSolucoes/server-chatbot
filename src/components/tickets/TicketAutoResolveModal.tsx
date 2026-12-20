import React, { useEffect } from 'react';
import { X, Zap, ExternalLink } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import TicketAutoResolveConfigPanel from './TicketAutoResolveConfigPanel';
import type { TicketAutoResolveConfig } from '../../types/ticketAutoResolve';

export interface TicketAutoResolveModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeInstanceId?: string | null;
  onSaved?: (savedConfig: TicketAutoResolveConfig) => void;
}

export const TicketAutoResolveModal: React.FC<TicketAutoResolveModalProps> = ({
  isOpen,
  onClose,
  activeInstanceId = null,
  onSaved
}) => {
  const navigate = useNavigate();

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-0 sm:p-4 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-t-[32px] sm:rounded-3xl border border-slate-200/80 dark:border-white/10 bg-[#f0f2f5]/95 dark:bg-[#111b21]/95 backdrop-blur-2xl shadow-[0_24px_70px_rgba(0,0,0,0.45)] animate-in slide-in-from-bottom-4 sm:zoom-in-95 duration-200"
      >
        {/* Top Modal Bar */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200/80 dark:border-white/10 bg-white/85 dark:bg-[#202c33]/90 px-4 sm:px-6 py-3.5 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-violet-500/15 text-violet-600 dark:text-violet-400 border border-violet-500/25">
              <Zap size={16} />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
                Auto-Resolução Inteligente (IA & Tela Clean)
              </h2>
              <p className="hidden sm:block text-[11px] text-slate-500 dark:text-[#8696a0] truncate">
                Configure regras automáticas por fim de assunto e inatividade sem sair do atendimento
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                onClose();
                navigate('/settings/ticket-auto-resolve');
              }}
              title="Abrir página completa em Configurações"
              className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-slate-200/80 dark:border-white/10 bg-slate-100/80 dark:bg-[#111b21]/70 px-3 py-1.5 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-white/10 transition-colors"
            >
              <ExternalLink size={12} />
              <span>Abrir em Configurações</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar modal"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-200/70 dark:bg-white/10 text-slate-600 dark:text-slate-300 hover:bg-slate-300/80 dark:hover:bg-white/20 transition-colors active:scale-95"
            >
              <X size={17} />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 styled-scrollbar">
          <TicketAutoResolveConfigPanel
            mode="modal"
            initialInstanceFilter={activeInstanceId}
            onSaved={onSaved}
            onClose={onClose}
          />
        </div>
      </div>
    </div>
  );
};

export default TicketAutoResolveModal;
