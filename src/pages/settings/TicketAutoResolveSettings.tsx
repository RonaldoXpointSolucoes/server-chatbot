import React from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, MessageSquare, Ticket } from 'lucide-react';
import TicketAutoResolveConfigPanel from '../../components/tickets/TicketAutoResolveConfigPanel';

export default function TicketAutoResolveSettings() {
  const navigate = useNavigate();

  return (
    <div className="flex-1 h-full w-full overflow-y-auto overflow-x-hidden bg-[#f0f2f5] dark:bg-[#111b21] styled-scrollbar p-4 sm:p-6 lg:p-8">
      <div className="mx-auto max-w-6xl space-y-5">
        {/* Top Navigation Breadcrumb */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/85 dark:bg-[#202c33]/85 text-slate-700 dark:text-slate-200 shadow-sm hover:bg-white dark:hover:bg-[#2a3942] transition-all active:scale-95"
              title="Voltar"
            >
              <ArrowLeft size={17} />
            </button>
            <div>
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-[#8696a0]">
                <Ticket size={12} className="text-violet-500" />
                <span>Configurações • Atendimento & Fila de Tickets</span>
              </div>
              <h1 className="text-lg sm:text-2xl font-black tracking-tight text-slate-900 dark:text-white">
                Auto-Resolução (Tickets)
              </h1>
            </div>
          </div>

          <button
            type="button"
            onClick={() => navigate('/chat')}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-2xl border border-slate-200/80 dark:border-white/10 bg-white/85 dark:bg-[#202c33]/85 px-4 py-2 text-xs font-extrabold text-slate-800 dark:text-slate-100 shadow-sm hover:bg-white dark:hover:bg-[#2a3942] transition-all active:scale-95"
          >
            <MessageSquare size={14} className="text-emerald-500" />
            <span>Ir para o Chat</span>
          </button>
        </div>

        {/* Main Configuration Panel */}
        <TicketAutoResolveConfigPanel mode="page" />
      </div>
    </div>
  );
}
