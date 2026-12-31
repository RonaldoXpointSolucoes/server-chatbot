import React, { useState } from 'react';
import { Outlet } from 'react-router-dom';
import { MainSidebar } from './MainSidebar';
import EvolutionModal from './EvolutionModal';
import { supabase } from '../services/supabase';
import { useChatStore } from '../store/chatStore';
import { useWaCallsStore } from '../store/useWaCallsStore';
import WaCallsWidget from './WaCallsWidget';
import XPointRemoteSidePanel from './XPointRemoteSidePanel';
import { BulkResumeAiModal } from './modals/BulkResumeAiModal';
import { useXPointRemoteBridge } from '../hooks/useXPointRemoteBridge';
import { shouldFetchTenantOnAuthEvent } from '../utils/realtimeEditStability.mjs';

export function MainLayout() {
  const [showMainSidebar, setShowMainSidebar] = useState(() => window.innerWidth >= 1024);
  const isQRModalOpen = useChatStore(s => s.isQRModalOpen);
  const qrModalTargetInstance = useChatStore(s => s.qrModalTargetInstance);
  const modalReason = useChatStore(s => s.modalReason);
  const activeChatId = useChatStore(s => s.activeChatId);
  const draftNewChat = useChatStore(s => s.draftNewChat);
  const theme = useChatStore(s => s.theme);

  React.useEffect(() => {
    const isDark = theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  }, [theme]);
  const {
    isRemoteAccessEnabled,
    isOpen: isRemoteOpen,
    widthMode: remoteWidthMode,
    customWidthPx: remoteCustomWidth,
  } = useXPointRemoteBridge();

  const isSplitWithoutActiveChat =
    isRemoteAccessEnabled &&
    isRemoteOpen &&
    remoteWidthMode === 'expanded' &&
    !remoteCustomWidth &&
    !activeChatId &&
    !draftNewChat;

  React.useEffect(() => {
    if (isRemoteAccessEnabled && isRemoteOpen && remoteWidthMode !== 'fullscreen' && window.innerWidth < 1600) {
      setShowMainSidebar(false);
    }
  }, [isRemoteAccessEnabled, isRemoteOpen, remoteWidthMode]);

  React.useEffect(() => {
    // Garante que o tenantInfo esteja sempre carregado globalmente no Layout,
    // essencial se o usuário der F5 diretamente em páginas como /settings/account ou /settings/logs
    useChatStore.getState().fetchTenantConfig();

    // Re-sincroniza apenas se houver troca real de sessão ou tenant não hidratado; TOKEN_REFRESHED já atualiza JWT no Realtime sem recarregar UI
    const { data: authListener } = supabase.auth.onAuthStateChange((event) => {
      const storedTenantId =
        localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
      const currentStoreTenantId = useChatStore.getState().tenantInfo?.id;
      const decision = shouldFetchTenantOnAuthEvent({
        event,
        storedTenantId,
        currentStoreTenantId,
        hasCompaniesLoaded: Boolean(currentStoreTenantId)
      });
      if (decision.refetchTenant) {
        useChatStore.getState().fetchTenantConfig();
      }
    });

    // Inicializa a conexão SSE do WaCalls para recebimento de chamadas de voz
    useWaCallsStore.getState().initSSE();
    return () => {
      authListener?.subscription?.unsubscribe();
      useWaCallsStore.getState().closeSSE();
    };
  }, []);

  return (
    <div className="flex h-[100dvh] w-full min-w-0 bg-[#f0f2f5] dark:bg-[#111b21] overflow-hidden font-sans relative safe-top-padding safe-bottom-padding safe-left-padding safe-right-padding">
      {isQRModalOpen && <EvolutionModal 
          isOpen={isQRModalOpen}
          targetInstanceName={qrModalTargetInstance}
          onClose={() => {
            useChatStore.getState().closeQRModal();
            useChatStore.getState().setModalReason(null);
          }} 
          overrideReason={modalReason}
      />}

      {/* Mobile Backdrop */}
      {showMainSidebar && (
        <div 
          className="fixed inset-0 bg-black/50 z-[90] lg:hidden animate-in fade-in"
          onClick={() => setShowMainSidebar(false)}
        />
      )}

      {/* Global Sidebar (Estilo SaaS / Chatwoot) */}
      <div 
        className={`fixed lg:static inset-y-0 left-0 z-[100] lg:z-auto flex shrink-0 transition-all duration-300 bg-transparent ${
          showMainSidebar 
            ? "translate-x-0 opacity-100 shadow-2xl lg:shadow-none" 
            : "-translate-x-full lg:translate-x-0 lg:w-0 opacity-0 overflow-hidden pointer-events-none"
        }`}
      >
        <MainSidebar onClose={React.useCallback(() => {
          if (window.innerWidth < 1024) {
            setShowMainSidebar(false);
          }
        }, [])} />
      </div>

      {/* Main Content Area (Outlet renderiza a rota ativa) */}
      <div
        className={
          isSplitWithoutActiveChat
            ? "flex-1 md:flex-none md:w-[360px] lg:w-[400px] shrink-0 flex flex-col min-w-0 h-full overflow-hidden relative transition-all duration-200"
            : "flex-1 flex flex-col min-w-0 h-full overflow-hidden relative transition-all duration-200"
        }
      >
        <Outlet context={{ showMainSidebar, setShowMainSidebar }} />
      </div>

      {/* Gaveta Lateral Persistente do XPoint Remote (somente quando habilitado para a empresa) */}
      {isRemoteAccessEnabled && <XPointRemoteSidePanel />}

      {/* Widget Flutuante do WaCalls */}
      <WaCallsWidget />

      {/* Modal Global e Toast Undo de Despausar I.A em Lote */}
      <BulkResumeAiModal />
    </div>
  );
}
