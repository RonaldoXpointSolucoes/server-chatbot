import React, { memo, useState } from 'react';
import { createPortal } from 'react-dom';
import { 
  Bot, User, MoreVertical, Edit2, Trash2, Ban, 
  MessageSquareReply, Camera, Video, VideoOff, Mic, 
  FileText, MapPin, Sparkles, Check, CheckCheck, RefreshCw,
  LayoutTemplate, Smartphone, Eye, EyeOff, ClipboardList, CheckSquare,
  UserCheck, Copy, Ticket, BrainCircuit, Calendar, Zap, ExternalLink,
  AlertCircle, Clock, Pin, Star, ShoppingBag,
  BookOpen, Wrench, ChevronDown, ChevronUp, Loader2
} from 'lucide-react';
import { format, isToday, isYesterday } from 'date-fns';
import { cn, getContactDisplayName, formatPhoneNumber } from '../../pages/ChatDashboard';
import { instanceCache } from '../../store/chatStore';
import { ImageIcon, Download } from 'lucide-react';
import { VideoPlayerPremium } from './VideoPlayerPremium';
import { AudioPlayerBubble } from './AudioPlayerBubble';
import { useChatStore } from '../../store/chatStore';
import { invokeBaileysAction } from '../../services/whatsappEngine';
import { classifyAiMessageOrigin } from '../../utils/ragProvenanceUtils.mjs';
import { extractWhatsAppLocationData } from '../../utils/orderLifecycleBadge';
import { normalizeKnowledgeLearningForDisplay } from '../../utils/aiSteeringMediaUpload.mjs';

// Necessitamos tipagens básicas
interface MessageBubbleProps {
  msg: any;
  index: number;
  totalMessages: number;
  activeChat: any; // Ideally only what we need: phone, name, custom_name, push_name
  activeMsgDropdown: string | null;
  setActiveMsgDropdown: (id: string | null) => void;
  setReplyMessage: (msg: any) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement>;
  handleAiReplySuggestion: (msg: any) => void;
  setMessageToForward: (msg: any) => void;
  setEditingMessage: (msg: any) => void;
  setMessageToDelete: (id: string) => void;
  setFullscreenImage: (url: string | null) => void;
  handleTranscribeAudio: (id: string, url: string) => void;
  transcribingIds: Record<string, boolean>;
  handleAnalyzeImage?: (id: string, url: string, caption?: string) => void;
  analyzingImageIds?: Record<string, boolean>;
  handleOpenVCardContact: (vcardWaid: string | undefined, text: string | undefined) => void;
  renderMessageText: (text: string | undefined) => React.ReactNode;
  showDateSeparator: boolean;
  dateSeparatorText: string;
  onAlterarRaciocinio?: (msg: any) => void;
  onInspectRagReference?: (msg: any) => void;
  onJumpToRagOriginConversation?: (originRef: any, auditedMsg: any) => void;
  ticketMode?: boolean;
  messageFilter?: 'today' | 'all';
  setMessageFilter?: (val: 'today' | 'all') => void;
  onStartAddToRag?: (msg: any) => void;
  isRagSelectionMode?: boolean;
  isRagSelectedQuestion?: boolean;
  onSelectRagAnswer?: (msg: any) => void;
}

export const MessageBubble = memo(({
  msg,
  index,
  totalMessages,
  activeChat,
  activeMsgDropdown,
  setActiveMsgDropdown,
  setReplyMessage,
  textareaRef,
  handleAiReplySuggestion,
  setMessageToForward,
  setEditingMessage,
  setMessageToDelete,
  setFullscreenImage,
  handleTranscribeAudio,
  transcribingIds,
  handleAnalyzeImage,
  analyzingImageIds,
  handleOpenVCardContact,
  renderMessageText,
  showDateSeparator,
  dateSeparatorText,
  onAlterarRaciocinio,
  onInspectRagReference,
  onJumpToRagOriginConversation,
  ticketMode,
  messageFilter,
  setMessageFilter,
  onStartAddToRag,
  isRagSelectionMode,
  isRagSelectedQuestion,
  onSelectRagAnswer
}: MessageBubbleProps) => {
  const agents = useChatStore(state => state.agents);
  const toggleChecklistItem = useChatStore(state => state.toggleChecklistItem);
  
  const isMe = msg.sender === 'human' || msg.sender === 'bot' || msg.sender === 'me' || msg.sender === 'automation';
  
  // Usado pra saber se a bolha precisa exibir menu pra cima ou baixo
  const [dropdownDirection, setDropdownDirection] = useState<'up' | 'down'>('down');
  const [dropdownCoords, setDropdownCoords] = useState<{x: number, y: number} | null>(null);
  const [showDeletedContent, setShowDeletedContent] = useState(false);
  const [showEditedOriginal, setShowEditedOriginal] = useState(false);
  const [showSourceDetails, setShowSourceDetails] = useState(false);
  const [showImageAnalysis, setShowImageAnalysis] = useState(false);
  const [copiedLocation, setCopiedLocation] = useState(false);
  const [showRagLearningSteps, setShowRagLearningSteps] = useState(true);

  const resolvedLocation =
    msg.mediaType === 'location' || msg.raw_payload || msg.payload
      ? extractWhatsAppLocationData(msg)
      : null;
  const isLocationBubble =
    msg.mediaType === 'location' || Boolean(resolvedLocation?.hasNativeLocationPayload);

  const handleDownloadMedia = async (url: string, mediaType: string, id: string) => {
    try {
      const response = await fetch(url);
      const blob = await response.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = blobUrl;
      
      let ext = '';
      if (mediaType === 'image') ext = '.png';
      else if (mediaType === 'video') ext = '.mp4';
      else if (mediaType === 'audio') ext = '.mp3';
      else if (mediaType === 'document') {
        const match = url.match(/\.([a-zA-Z0-9]+)(?:[\?#]|$)/);
        ext = match ? `.${match[1]}` : '.bin';
      }
      
      link.download = `midia_${mediaType}_${id}${ext}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(blobUrl);
    } catch (error) {
      console.error('Erro ao baixar mídia:', error);
      window.open(url, '_blank');
    }
  };

  const getFriendlyDocumentName = (url: string) => {
    if (!url) return 'Documento';
    try {
      const filename = url.split('/').pop()?.split('?')[0] || '';
      if (filename.includes('_')) {
        const parts = filename.split('_');
        if (parts[0].length === 13 && !isNaN(Number(parts[0]))) {
          return decodeURIComponent(parts.slice(1).join('_'));
        }
        return decodeURIComponent(parts.join('_'));
      }
      return decodeURIComponent(filename) || 'Documento PDF';
    } catch (e) {
      return 'Documento PDF';
    }
  };
  
  const separatorNode = showDateSeparator ? (
    <div className="flex items-center justify-center my-6 w-full gap-2.5 select-none px-2 md:px-6">
        {ticketMode && (index === 0 || (messageFilter === 'all' && dateSeparatorText === 'HOJE')) ? (
          <>
            <div className="flex-1 h-[1px] bg-gradient-to-r from-transparent via-emerald-500/35 to-emerald-500/20 dark:via-emerald-500/40 dark:to-emerald-500/25"></div>
            <button
               type="button"
               onClick={() => setMessageFilter?.(messageFilter === 'today' ? 'all' : 'today')}
               className={cn(
                 "flex items-center gap-2 text-[11px] font-extrabold px-4 py-2 rounded-full border shadow-md transition-all duration-300 cursor-pointer select-none hover:scale-[1.02] active:scale-95 backdrop-blur-md shrink-0",
                 messageFilter === 'all'
                   ? "bg-gradient-to-r from-emerald-600/90 via-teal-600/90 to-emerald-700/90 text-white border-emerald-400/40 shadow-emerald-500/20 ring-2 ring-emerald-500/20"
                   : "bg-emerald-500/10 dark:bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 border-emerald-500/35 dark:border-emerald-500/45 hover:bg-emerald-500/20 shadow-emerald-500/10"
               )}
             >
               <Ticket size={14} className="shrink-0 animate-pulse text-emerald-500 dark:text-emerald-400" />
               <span className="font-extrabold uppercase tracking-wider text-[11px]">{dateSeparatorText}</span>
               <span className="opacity-30 dark:opacity-40">|</span>
               <span className="uppercase tracking-wider font-extrabold text-[10px]">
                 Modo Ticket: {messageFilter === 'today' ? 'Apenas Hoje' : 'Exibindo Todo Histórico'}
               </span>
               <span className="font-black text-[9.5px] ml-0.5 px-2 py-0.5 rounded-full bg-emerald-500/20 dark:bg-emerald-500/30 text-emerald-700 dark:text-emerald-200 border border-emerald-500/30">
                 {messageFilter === 'today' ? 'Ver Anteriores ▲' : 'Ocultar Anteriores ▼'}
               </span>
             </button>
            <div className="flex-1 h-[1px] bg-gradient-to-l from-transparent via-emerald-500/35 to-emerald-500/20 dark:via-emerald-500/40 dark:to-emerald-500/25"></div>
          </>
        ) : (
         <span className="bg-[#f0f2f5]/90 dark:bg-[#202c33]/90 text-[#54656f] dark:text-[#8696a0] text-[11px] px-3.5 py-1 rounded-lg border border-black/5 dark:border-white/5 font-bold shadow-sm uppercase tracking-wider">
            {dateSeparatorText}
         </span>
       )}
    </div>
  ) : null;
  
  if (msg.sender === 'internal_note') {
    if (msg.mediaMetadata?.is_deleted) {
      const deletedBy = msg.mediaMetadata.deleted_by || 'Operador';
      const deletedAt = msg.mediaMetadata.deleted_at 
        ? format(new Date(msg.mediaMetadata.deleted_at), "dd/MM 'às' HH:mm") 
        : '';
      const wasAiSteering = Boolean(
        msg.mediaMetadata?.source === 'ai_conversation_steering' ||
        msg.mediaMetadata?.target === 'ai_crm_copilot' ||
        msg.mediaMetadata?.source === 'ai_crm_copilot' ||
        msg.mediaMetadata?.category === 'operator_conversation_directive'
      );
      
      return (
        <div key={msg.id} className="flex flex-col w-full message-item-container animate-in fade-in duration-300">
          {separatorNode}
          <div className="flex justify-center my-2.5 px-4 w-full">
            <div className="rounded-2xl p-3.5 max-w-[85%] md:max-w-[70%] w-full bg-red-500/5 dark:bg-red-500/10 text-red-950/60 dark:text-red-400/60 border border-red-500/20 shadow-sm flex items-center gap-2.5 select-none transition-all duration-300">
              <span className="text-[12px] italic">
                🚫 {wasAiSteering ? 'Orientação à IA' : 'Anotação interna'} excluída por <strong>{deletedBy}</strong> {deletedAt && `em ${deletedAt}`}
              </span>
            </div>
          </div>
        </div>
      );
    }

    const targetAssigned = msg.assignedTo || msg.assigned_to || null;
    const assignedAgent = targetAssigned 
      ? agents.find((a: any) => a.id === targetAssigned || a.user_id === targetAssigned) 
      : null;
    const assignedName = assignedAgent ? assignedAgent.full_name : 'Qualquer Operador';

    const noteTextStr = typeof msg.text === 'string' ? msg.text : '';
    const isAiAnalysis = !!(
      msg.mediaMetadata?.is_ai_analysis || 
      msg.mediaType === 'ai_analysis' || 
      noteTextStr.includes('ANÁLISE & AUDITORIA DE CONVERSA (IA)')
    );

    const isAiCopilotSteering = !isAiAnalysis && Boolean(
      msg.mediaMetadata?.source === 'ai_conversation_steering' ||
      msg.mediaMetadata?.target === 'ai_crm_copilot' ||
      msg.mediaMetadata?.source === 'ai_crm_copilot' ||
      msg.mediaMetadata?.category === 'operator_conversation_directive' ||
      /^\s*🤖\s*(?:\*{1,2})?\[LUNA COPILOTO/i.test(noteTextStr)
    );
    const isCopilotReplyCard = isAiCopilotSteering && (
      /^\s*🤖\s*(?:\*{1,2})?\[LUNA COPILOTO/i.test(noteTextStr) ||
      String(msg.created_by_name || msg.payload?.created_by_name || '').includes('Luna Copiloto')
    );

    return (
      <div 
        key={msg.id} 
        id={`message-note-${msg.id}`}
        data-db-msg-id={msg.id}
        className="flex flex-col w-full message-item-container animate-in fade-in duration-300 scroll-mt-20"
      >
        {separatorNode}
        <div className="flex justify-center my-3.5 px-4 w-full">
          <div className={cn(
            "rounded-2xl p-4 max-w-[92%] sm:max-w-[85%] md:max-w-[72%] w-full backdrop-blur-md relative group/note border transition-all duration-300 overflow-visible",
            isAiAnalysis
              ? "bg-gradient-to-br from-white via-purple-50/95 to-indigo-50/90 dark:from-[#211936]/98 dark:via-[#1b162d]/98 dark:to-[#1e1b38]/98 text-slate-900 dark:text-purple-50 border-purple-400/45 dark:border-purple-400/40 ring-1 ring-purple-500/20 shadow-[0_8px_30px_rgba(168,85,247,0.14)]"
              : isAiCopilotSteering
                ? "ai-steering-card bg-gradient-to-br from-white via-violet-50/95 to-indigo-50/92 dark:from-[#1b2436]/98 dark:via-[#172030]/98 dark:to-[#1f283d]/98 text-slate-900 dark:text-slate-50 border-violet-400/50 dark:border-violet-400/45 ring-1 ring-violet-500/25 shadow-[0_10px_32px_rgba(124,58,237,0.16)]"
                : msg.isTask
                  ? "bg-amber-50/95 dark:bg-[#241d13]/96 text-slate-900 dark:text-amber-50 border-amber-400/50 dark:border-amber-400/40 ring-1 ring-amber-500/20 shadow-[0_8px_30px_rgba(245,158,11,0.15)]"
                  : "bg-amber-50/95 dark:bg-[#241d13]/96 text-slate-900 dark:text-amber-50 border-amber-400/40 dark:border-amber-400/35 shadow-[inset_0_2px_4px_rgba(0,0,0,0.02)]"
          )}>
            
            {/* Cabeçalho da Nota */}
            <div className={cn(
              "flex items-center justify-between mb-2.5 text-[10px] font-bold uppercase tracking-wider select-none border-b pb-2 flex-wrap gap-2",
              isAiAnalysis
                ? "text-purple-800 dark:text-purple-200 border-purple-400/25 dark:border-purple-400/25"
                : isAiCopilotSteering
                  ? "text-violet-800 dark:text-violet-200 border-violet-300/60 dark:border-slate-600/70"
                  : "text-amber-800 dark:text-amber-200 border-amber-400/30 dark:border-amber-400/25"
            )}>
              <div className="flex items-center gap-1.5 flex-wrap">
                {isAiAnalysis ? (
                  <span className="flex items-center gap-1 text-purple-800 dark:text-purple-200 font-extrabold">
                    <BrainCircuit size={13} className="text-purple-600 dark:text-purple-300" />
                    Auditoria & Análise de IA
                  </span>
                ) : isAiCopilotSteering ? (
                  <span className="inline-flex items-center gap-1.5 text-violet-900 dark:text-white font-extrabold">
                    <span className="inline-flex items-center justify-center w-4 h-4 rounded-md bg-gradient-to-r from-violet-600 to-indigo-600 text-white shadow-sm shrink-0">
                      <Bot size={10} />
                    </span>
                    <span>🤖 Conversar com IA • Orientação ao Atendimento</span>
                  </span>
                ) : (
                  <span>{msg.isTask ? "📌 Tarefa Interna CRM" : "📝 Anotação Interna"}</span>
                )}
                {(msg.created_by_name || msg.payload?.created_by_name) && (
                  <>
                    <span className="opacity-50">•</span>
                    <span className="text-slate-700 dark:text-slate-200">Criado por: {msg.created_by_name || msg.payload.created_by_name}</span>
                  </>
                )}
              </div>
              
              <div className="flex items-center gap-2 flex-wrap">
                {/* Badges de Orientação à IA */}
                {isAiCopilotSteering && (
                  <>
                    {msg.mediaMetadata?.customer_message_sent ? (
                      <span className="flex items-center gap-1 bg-emerald-100 dark:bg-emerald-500/25 text-emerald-800 dark:text-emerald-200 px-2 py-0.5 rounded-full text-[9px] font-extrabold border border-emerald-500/35 shrink-0 shadow-sm">
                        <CheckCheck size={10} /> Enviado ao Cliente
                      </span>
                    ) : isCopilotReplyCard ? (
                      <span className="flex items-center gap-1 bg-violet-100 dark:bg-[#26344d] text-violet-900 dark:text-white px-2 py-0.5 rounded-full text-[9px] font-extrabold border border-violet-300 dark:border-violet-400/40 shrink-0">
                        <Sparkles size={10} /> Resposta da IA
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 bg-violet-100 dark:bg-[#26344d] text-violet-900 dark:text-white px-2 py-0.5 rounded-full text-[9px] font-extrabold border border-violet-300 dark:border-violet-400/40 shrink-0">
                        <Zap size={10} /> Diretriz do Operador
                      </span>
                    )}
                  </>
                )}

                {/* Badges de Análise de IA */}
                {isAiAnalysis && (
                  <>
                    <span className="flex items-center gap-1 bg-purple-500/10 text-purple-800 dark:text-purple-300 px-2 py-0.5 rounded-full text-[9px] font-bold border border-purple-500/20 shrink-0">
                      <Calendar size={10} /> {msg.mediaMetadata?.analyzed_until_text ? `Até ${msg.mediaMetadata.analyzed_until_text}` : format(new Date(msg.timestamp), "dd/MM 'às' HH:mm")}
                    </span>
                    {msg.mediaMetadata?.is_incremental && (
                      <span className="flex items-center gap-1 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 px-2 py-0.5 rounded-full text-[9px] font-black border border-emerald-500/20 shrink-0 shadow-sm">
                        <Zap size={10} className="fill-current text-amber-500" /> Incremental
                      </span>
                    )}
                  </>
                )}

                {/* Badges de Tarefa CRM (Status e Atribuído) */}
                {msg.isTask && (
                  <>
                    {assignedAgent ? (
                      <span className="flex items-center gap-1 bg-gradient-to-r from-amber-500 to-amber-600 text-white px-2.5 py-0.5 rounded-full text-[9px] font-black border border-amber-600/20 shrink-0 shadow-sm animate-in zoom-in duration-300 select-none">
                        <UserCheck size={11} strokeWidth={3} /> {assignedName}
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 bg-amber-500/10 text-amber-800 dark:text-amber-300 px-2 py-0.5 rounded-full text-[9px] font-bold border border-amber-500/20 shrink-0">
                        👤 {assignedName}
                      </span>
                    )}
                    
                    {msg.taskCompleted ? (
                      <span className="flex items-center gap-1 bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 px-2 py-0.5 rounded-full text-[9px] font-bold border border-emerald-500/30 shrink-0 shadow-sm animate-in zoom-in duration-300">
                        <Check size={10} strokeWidth={3} /> Resolvida
                      </span>
                    ) : (
                      <span className="flex items-center gap-1 bg-amber-500/20 text-amber-700 dark:text-amber-400 px-2 py-0.5 rounded-full text-[9px] font-bold border border-amber-500/30 shrink-0 shadow-sm relative overflow-hidden">
                        <span className="w-1 h-1 rounded-full bg-amber-500 animate-ping absolute left-1.5 top-[5px]"></span>
                        <span className="ml-1.5">Pendente</span>
                      </span>
                    )}
                  </>
                )}

                {/* Botão de Copiar Análise ou Orientação IA */}
                {(isAiAnalysis || isAiCopilotSteering) && (
                  <button 
                    type="button"
                    title={isAiCopilotSteering ? "Copiar orientação/resposta da IA" : "Copiar análise"}
                    onClick={(e) => {
                      e.stopPropagation();
                      navigator.clipboard.writeText(msg.text || '');
                      window.dispatchEvent(new CustomEvent('toast', { detail: { message: isAiCopilotSteering ? 'Conteúdo copiado para a área de transferência!' : 'Análise copiada para a área de transferência!', type: 'info' } }));
                    }}
                    className={cn(
                      "opacity-0 group-hover/note:opacity-100 p-1 active:scale-95 rounded-lg transition-all duration-300 flex items-center gap-1 text-[9px] font-bold shrink-0 border",
                      isAiCopilotSteering
                        ? "text-violet-700 dark:text-violet-200 hover:bg-violet-500/20 border-violet-500/15 hover:border-violet-500/35"
                        : "text-purple-700 dark:text-purple-300 hover:bg-purple-500/20 border-purple-500/10 hover:border-purple-500/30"
                    )}
                  >
                    <Copy size={11} className={isAiCopilotSteering ? "text-violet-700 dark:text-violet-200" : "text-purple-700 dark:text-purple-300"} />
                    copiar
                  </button>
                )}

                {/* Botão de Edição (Somente quando passa o mouse) */}
                <button 
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if ((window as any).openEditNoteModal) {
                      (window as any).openEditNoteModal(msg);
                    }
                  }}
                  className={cn(
                    "opacity-0 group-hover/note:opacity-100 p-1 active:scale-95 rounded-lg transition-all duration-300 flex items-center gap-1 text-[9px] lowercase font-bold shrink-0 border",
                    isAiAnalysis
                      ? "text-purple-700 dark:text-purple-300 hover:bg-purple-500/20 border-purple-500/10 hover:border-purple-500/30"
                      : isAiCopilotSteering
                        ? "text-violet-700 dark:text-violet-200 hover:bg-violet-500/20 border-violet-500/15 hover:border-violet-500/35"
                        : "text-amber-700 dark:text-amber-400 hover:bg-amber-500/20 border-amber-500/10 hover:border-amber-500/30"
                  )}
                >
                  <Edit2 size={11} className={isAiAnalysis ? "text-purple-700 dark:text-purple-300" : isAiCopilotSteering ? "text-violet-700 dark:text-violet-200" : "text-amber-700 dark:text-amber-400"} />
                  editar
                </button>
              </div>
            </div>

            {/* Mídias Anexadas na Nota (Suporte a Múltiplos Anexos Combinados em mediaMetadata.attachments + Fallback Singular msg.mediaUrl) */}
            {(() => {
              const rawAttachmentsList = Array.isArray(msg.mediaMetadata?.attachments)
                ? msg.mediaMetadata.attachments.filter((a: any) => a && typeof a === 'object')
                : [];
              const steeringAttachments = rawAttachmentsList.map((att: any, attIdx: number) => ({
                mediaUrl: att.mediaUrl ?? att.media_url ?? (rawAttachmentsList.length === 1 ? msg.mediaUrl : null),
                mediaType: att.mediaType ?? att.media_type ?? 'document',
                fileName: att.fileName ?? att.file_name ?? `Anexo ${attIdx + 1}`,
                size: att.size ?? null
              }));

              if (steeringAttachments.length > 0) {
                const audioItems = steeringAttachments.filter((a: any) => a.mediaType === 'audio');
                const visualAndDocItems = steeringAttachments.filter((a: any) => a.mediaType !== 'audio');

                return (
                  <div className="mb-3 w-full flex flex-col gap-2.5">
                    {audioItems.map((aud: any, audIdx: number) =>
                      aud.mediaUrl ? (
                        <div key={`aud-${audIdx}`} className="w-full">
                          <AudioPlayerBubble mediaUrl={aud.mediaUrl} isMe={false} />
                        </div>
                      ) : (
                        <div
                          key={`aud-inline-${audIdx}`}
                          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-violet-100/90 dark:bg-[#0f1724] border border-violet-300 dark:border-violet-400/40 text-[11.5px] font-bold text-slate-900 dark:text-slate-100 w-fit"
                        >
                          <Mic size={14} className="text-violet-700 dark:text-violet-300 shrink-0" />
                          <span>{aud.fileName} (áudio transcrito inline pela IA)</span>
                        </div>
                      )
                    )}

                    {visualAndDocItems.length > 0 && (
                      <div
                        className={cn(
                          "grid gap-2.5 w-full",
                          visualAndDocItems.length > 1 ? "grid-cols-1 sm:grid-cols-2" : "grid-cols-1 max-w-md"
                        )}
                      >
                        {visualAndDocItems.map((att: any, vIdx: number) => {
                          if (att.mediaType === 'image' && att.mediaUrl) {
                            return (
                              <div
                                key={`img-${vIdx}`}
                                className={cn(
                                  "relative group overflow-hidden rounded-xl border bg-black/5 dark:bg-black/25 cursor-pointer animate-in fade-in zoom-in-95 duration-200",
                                  isAiCopilotSteering ? "border-violet-500/30" : "border-amber-500/20"
                                )}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setFullscreenImage(att.mediaUrl || null);
                                }}
                              >
                                <img
                                  src={att.mediaUrl}
                                  alt={att.fileName || 'Print da Orientação'}
                                  className="w-full h-auto max-h-[240px] object-cover hover:scale-[1.02] transition-transform duration-300 pointer-events-none"
                                />
                              </div>
                            );
                          }

                          if (att.mediaType === 'video' && att.mediaUrl) {
                            return (
                              <div
                                key={`vid-${vIdx}`}
                                className={cn(
                                  "rounded-xl overflow-hidden border animate-in fade-in zoom-in-95 duration-200",
                                  isAiCopilotSteering ? "border-violet-500/30" : "border-amber-500/20"
                                )}
                              >
                                <VideoPlayerPremium src={att.mediaUrl} />
                              </div>
                            );
                          }

                          if (att.mediaUrl) {
                            return (
                              <div
                                key={`doc-${vIdx}`}
                                className={cn(
                                  "flex items-center gap-3 p-3 rounded-xl border group animate-in fade-in zoom-in-95 duration-200",
                                  isAiCopilotSteering
                                    ? "bg-white/90 dark:bg-[#0f1724] border-violet-400/35"
                                    : "bg-amber-500/5 dark:bg-amber-500/10 border-amber-500/20"
                                )}
                              >
                                <FileText
                                  size={20}
                                  className={cn(
                                    "shrink-0",
                                    isAiCopilotSteering
                                      ? "text-violet-700 dark:text-violet-300"
                                      : "text-amber-700 dark:text-amber-400"
                                  )}
                                />
                                <div className="flex flex-col flex-1 overflow-hidden">
                                  <span
                                    className={cn(
                                      "text-[12.5px] font-bold truncate",
                                      isAiCopilotSteering
                                        ? "text-slate-900 dark:text-slate-100"
                                        : "text-amber-900 dark:text-amber-200"
                                    )}
                                  >
                                    {att.fileName || getFriendlyDocumentName(att.mediaUrl)}
                                  </span>
                                  <a
                                    href={att.mediaUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={cn(
                                      "text-[10.5px] hover:underline font-extrabold mt-0.5",
                                      isAiCopilotSteering
                                        ? "text-violet-700 dark:text-violet-300"
                                        : "text-amber-700 dark:text-amber-400"
                                    )}
                                  >
                                    Abrir / Baixar Arquivo
                                  </a>
                                </div>
                              </div>
                            );
                          }

                          return (
                            <div
                              key={`inline-${vIdx}`}
                              className="flex items-center gap-2 px-3 py-2 rounded-xl bg-white/90 dark:bg-[#0f1724] border border-violet-300 dark:border-violet-400/35 text-[11.5px] font-bold text-slate-900 dark:text-slate-100"
                            >
                              {att.mediaType === 'video' ? (
                                <Video size={14} className="text-violet-700 dark:text-violet-300 shrink-0" />
                              ) : att.mediaType === 'image' ? (
                                <Camera size={14} className="text-violet-700 dark:text-violet-300 shrink-0" />
                              ) : (
                                <FileText size={14} className="text-violet-700 dark:text-violet-300 shrink-0" />
                              )}
                              <span className="truncate">{att.fileName} (analisado inline pela IA)</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              }

              if (!msg.mediaUrl) return null;

              return (
                <div className="mb-3 w-full">
                  {msg.mediaType === 'image' && (
                    <div 
                      className={cn(
                        "relative group overflow-hidden rounded-xl border mb-2 bg-black/5 dark:bg-black/20 cursor-pointer max-w-md animate-in fade-in zoom-in-95 duration-200",
                        isAiCopilotSteering ? "border-violet-500/25" : "border-amber-500/20"
                      )}
                      onClick={(e) => { e.stopPropagation(); setFullscreenImage(msg.mediaUrl || null); }}
                    >
                      <img src={msg.mediaUrl} alt="Imagem da Nota" className="max-w-full h-auto max-h-[250px] object-cover hover:scale-[1.02] transition-transform duration-300 pointer-events-none" />
                    </div>
                  )}
                  
                  {msg.mediaType === 'video' && (
                    <div className={cn(
                      "max-w-md mb-2 rounded-xl overflow-hidden border animate-in fade-in zoom-in-95 duration-200",
                      isAiCopilotSteering ? "border-violet-500/25" : "border-amber-500/20"
                    )}>
                      <VideoPlayerPremium src={msg.mediaUrl} />
                    </div>
                  )}
                  
                  {msg.mediaType === 'audio' && (
                    <AudioPlayerBubble
                      mediaUrl={msg.mediaUrl}
                      isMe={false}
                    />
                  )}
                  
                  {msg.mediaType === 'document' && (
                    <div className={cn(
                      "flex items-center gap-3 p-3 rounded-xl mb-2 border max-w-md group animate-in fade-in zoom-in-95 duration-200",
                      isAiCopilotSteering
                        ? "bg-violet-500/5 dark:bg-violet-500/10 border-violet-500/25"
                        : "bg-amber-500/5 dark:bg-amber-500/10 border-amber-500/20"
                    )}>
                      <FileText size={20} className={cn("shrink-0", isAiCopilotSteering ? "text-violet-700 dark:text-violet-300" : "text-amber-700 dark:text-amber-400")} />
                      <div className="flex flex-col flex-1 overflow-hidden">
                        <span className={cn("text-[13px] font-medium truncate", isAiCopilotSteering ? "text-slate-900 dark:text-violet-100" : "text-amber-900 dark:text-amber-200")}>Documento Anexado</span>
                        <a href={msg.mediaUrl} target="_blank" rel="noopener noreferrer" className={cn("text-[10px] hover:underline font-semibold mt-0.5", isAiCopilotSteering ? "text-violet-700 dark:text-violet-300" : "text-amber-700 dark:text-amber-400")}>Baixar Documento</a>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
            
            {/* Texto da Nota */}
            {msg.text && (
              <div className="text-[14px] leading-relaxed block whitespace-pre-wrap break-words overflow-visible select-text font-normal mb-1">
                {renderMessageText(msg.text)}
              </div>
            )}

            {/* Selo de Curadoria RAG & Qualidade (Problema × Solução + Aprovação de Reuso de Áudio Técnico — Alto Contraste WCAG AAA Light & Dark) */}
            {(() => {
              const rawKl =
                msg.mediaMetadata?.knowledge_learning ||
                msg.mediaMetadata?.knowledgeLearning ||
                msg.payload?.media_metadata?.knowledge_learning ||
                null;
              // Normaliza chaves camelCase/snake_case (problemSolutionScore / problem_solution_score), suprime learned===false e quebra ' | ' em linhas
              const kl = normalizeKnowledgeLearningForDisplay(rawKl);
              if (!kl) return null;

              const scorePillClasses =
                (kl.problemScore ?? 0) >= 85
                  ? "bg-emerald-100 dark:bg-emerald-500/25 text-emerald-900 dark:text-emerald-100 border-emerald-500/45"
                  : (kl.problemScore ?? 0) >= 70
                    ? "bg-violet-100 dark:bg-violet-500/25 text-violet-950 dark:text-violet-100 border-violet-400/50"
                    : "bg-amber-100 dark:bg-amber-500/25 text-amber-950 dark:text-amber-100 border-amber-500/45";

              return (
                <div className="mt-3 rounded-2xl border border-violet-300/90 dark:border-violet-400/40 bg-white/95 dark:bg-[#0f1724] p-3.5 shadow-sm text-slate-900 dark:text-slate-100">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[10.5px] font-extrabold uppercase tracking-wider text-violet-900 dark:text-violet-200 select-none">
                      <BrainCircuit size={13} className="text-violet-600 dark:text-violet-300 shrink-0" />
                      <span>Selo de Curadoria RAG &amp; Qualidade</span>
                    </span>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      {kl.problemScore !== null && (
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-extrabold border shadow-2xs",
                            scorePillClasses
                          )}
                        >
                          🏆 Ranking Problema × Solução: {kl.problemScore}/100
                        </span>
                      )}

                      {kl.audioScore !== null && kl.audioScore > 0 && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-extrabold border bg-sky-100 dark:bg-sky-500/20 text-sky-950 dark:text-sky-100 border-sky-400/45">
                          🎚️ Qualidade Voz: {kl.audioScore}/100
                        </span>
                      )}

                      {kl.badgeKind === 'reusable_audio_approved' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-extrabold border bg-emerald-100 dark:bg-emerald-500/25 text-emerald-900 dark:text-emerald-100 border-emerald-500/45 shadow-2xs">
                          🎙️ Áudio Aprovado p/ Reuso em Casos Idênticos
                        </span>
                      ) : kl.badgeKind === 'internal_audio_to_steps' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-extrabold border bg-indigo-100 dark:bg-[#192231] text-indigo-950 dark:text-indigo-100 border-indigo-400/45 shadow-2xs">
                          📝 Convertido em Passo a Passo no RAG (Áudio Interno)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-extrabold border bg-indigo-100 dark:bg-[#192231] text-indigo-950 dark:text-indigo-100 border-indigo-400/45 shadow-2xs">
                          📚 Indexado em Passo a Passo na Base RAG
                        </span>
                      )}
                    </div>
                  </div>

                  {kl.audioReason && (
                    <p className="mt-2 text-[11px] leading-snug text-slate-700 dark:text-slate-200 font-medium">
                      {kl.audioReason}
                    </p>
                  )}

                  {(kl.problemTitle || kl.stepsText) && (
                    <div className="mt-2.5 rounded-xl border border-slate-200/90 dark:border-slate-700 bg-slate-50/95 dark:bg-[#192231] px-3 py-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setShowRagLearningSteps((prev) => !prev);
                        }}
                        className="w-full flex items-center justify-between gap-2 text-left cursor-pointer select-none"
                      >
                        <span className="text-[11.5px] font-extrabold text-slate-900 dark:text-white leading-snug">
                          🎯 {kl.problemTitle || 'Procedimento Estruturado Indexado na Base RAG'}
                        </span>
                        {kl.stepsText && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-violet-700 dark:text-violet-300 shrink-0">
                            <span>{showRagLearningSteps ? 'Ocultar passos' : 'Ver passos'}</span>
                            {showRagLearningSteps ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                          </span>
                        )}
                      </button>

                      {showRagLearningSteps && kl.stepsText && (
                        <div className="mt-2 pt-2 border-t border-slate-200/80 dark:border-slate-700/80 text-[12px] leading-relaxed text-slate-800 dark:text-slate-100 whitespace-pre-wrap select-text font-medium">
                          {kl.stepsText}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Checklist de Tarefas Interativo */}
            {msg.isTask && msg.checklistItems && msg.checklistItems.length > 0 && (
              <div className="mt-4 pt-3 border-t border-amber-500/20 flex flex-col gap-2 select-none">
                <div className="flex items-center gap-1.5 text-[10px] text-amber-800 dark:text-amber-400 font-bold uppercase tracking-wider mb-1">
                  <ClipboardList size={12} />
                  <span>Checklist ({msg.checklistItems.filter((i: any) => i.completed).length}/{msg.checklistItems.length})</span>
                </div>
                
                <div className="flex flex-col gap-1.5">
                  {msg.checklistItems.map((item: any) => {
                    return (
                      <div 
                        key={item.id} 
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleChecklistItem(msg.id, item.id, !item.completed);
                        }}
                        className={cn(
                          "flex items-start gap-2.5 p-2 rounded-xl border transition-all duration-300 cursor-pointer select-none",
                          item.completed
                            ? "bg-emerald-500/5 dark:bg-emerald-500/10 border-emerald-500/15 hover:bg-emerald-500/10 dark:hover:bg-emerald-500/15"
                            : "bg-amber-500/5 dark:bg-amber-500/10 border-amber-500/10 hover:bg-amber-500/10 dark:hover:bg-amber-500/15 hover:border-amber-500/20"
                        )}
                      >
                        {/* Checkbox Circular Premium Animado */}
                        <div className="mt-0.5 shrink-0 select-none">
                          {item.completed ? (
                            <div className="w-[17px] h-[17px] rounded-full bg-emerald-500 text-white flex items-center justify-center animate-in zoom-in duration-300">
                              <Check size={11} strokeWidth={3} />
                            </div>
                          ) : (
                            <div className="w-[17px] h-[17px] rounded-full border-2 border-amber-500/40 hover:border-amber-500/80 transition-all duration-200" />
                          )}
                        </div>
                        
                        <div className="flex flex-col flex-1 overflow-hidden select-none">
                          <span className={cn(
                            "text-[13px] leading-relaxed break-words transition-all duration-300",
                            item.completed 
                              ? "line-through text-gray-400 dark:text-gray-500 font-semibold opacity-70" 
                              : "text-amber-950 dark:text-amber-100 font-semibold"
                          )}>
                            {item.text}
                          </span>
                          
                          {item.completed && item.completed_by && (
                            <span className="text-[9px] text-emerald-600 dark:text-emerald-400/80 font-bold mt-0.5 select-none animate-in fade-in slide-in-from-top-1 duration-300">
                              ✓ concluído por {item.completed_by} {item.completed_at && `em ${format(new Date(item.completed_at), "dd/MM 'às' HH:mm")}`}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
            
            {/* Horário */}
            <div className={cn(
              "flex justify-end items-center mt-3 text-[9px] font-bold select-none border-t pt-1.5",
              isAiAnalysis
                ? "text-purple-800/75 dark:text-purple-200/80 border-purple-500/15"
                : isAiCopilotSteering
                  ? "text-slate-600 dark:text-slate-300 border-violet-300/50 dark:border-slate-600/70"
                  : "text-amber-800/75 dark:text-amber-200/80 border-amber-500/15"
            )}>
              {isToday(new Date(msg.timestamp)) 
                ? format(new Date(msg.timestamp), "HH:mm'h'") 
                : isYesterday(new Date(msg.timestamp)) 
                  ? `Ontem ${format(new Date(msg.timestamp), "HH:mm'h'")}` 
                  : format(new Date(msg.timestamp), "dd/MM HH:mm'h'")}
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (msg.sender === 'system') {
    return (
     <div key={msg.id} data-db-msg-id={msg.id} className="flex flex-col w-full">
       {separatorNode}
       <div className="flex justify-center my-4">
         <span className="bg-[#f0f2f5]/90 dark:bg-[#202c33]/90 text-[#54656f] dark:text-[#8696a0] text-[11px] px-3 py-1 rounded-lg flex items-center gap-2 border border-yellow-500/20 shadow-sm">
           <Bot size={12} className="text-yellow-600" /> {msg.text}
         </span>
       </div>
     </div>
    )
  }

  const isLastMessages = index >= totalMessages - 2;

  return (
    <div id={`msg-${(msg as any).whatsapp_id || msg.id}`} data-db-msg-id={msg.id} className="flex flex-col w-full message-item-container">
      {separatorNode}
      <div 
        className={`relative flex items-center mb-1 group w-full ${isMe ? 'justify-end' : 'justify-start'} ${
          activeMsgDropdown === msg.id ? "z-[99999] relative" : "z-10 relative"
        }`}
      >
      <div 
        onClick={(e) => {
          if (isRagSelectionMode && !isRagSelectedQuestion && onSelectRagAnswer) {
            e.stopPropagation();
            onSelectRagAnswer(msg);
          }
        }}
        className={cn(
        "pl-3 pr-8 pb-3 pt-1.5 min-w-[120px] min-h-[48px] rounded-2xl shadow-sm max-w-[85%] md:max-w-[65%] relative group animate-in fade-in slide-in-from-bottom-2 backdrop-blur-md transition-all duration-300",
        isRagSelectionMode && !isRagSelectedQuestion && "cursor-pointer hover:ring-2 hover:ring-purple-400 hover:scale-[1.01]",
        isRagSelectedQuestion && "ring-4 ring-purple-500/50 border-purple-500 shadow-[0_0_20px_rgba(168,85,247,0.35)]",
        msg.status === 'deleted'
          ? (isMe 
              ? "bg-[#d9fdd3]/40 dark:bg-[#005c4b]/20 text-[#111b21]/50 dark:text-[#e9edef]/40 rounded-tr-sm border border-dashed border-[#00a884]/30"
              : "bg-white/40 dark:bg-[#202c33]/20 text-[#111b21]/50 dark:text-[#e9edef]/40 rounded-tl-sm border border-dashed border-black/10 dark:border-white/10")
          : (isMe 
              ? "bg-[#d9fdd3]/90 dark:bg-[#005c4b]/95 text-[#111b21] dark:text-[#e9edef] rounded-tr-sm" 
              : "bg-white/95 dark:bg-[#202c33]/90 text-[#111b21] dark:text-[#e9edef] rounded-tl-sm border border-black/5 dark:border-white/5 border-l-4 border-l-[#00a884]")
      )}>
         {/* Badges de Estado Nativo Baileys (Fixada, Favorita, Visualização Única, PTV) */}
         {(msg.raw_payload?.pinned || msg.payload?.pinned || msg.raw_payload?.starred || msg.payload?.starred || msg.raw_payload?.viewOnce || msg.raw_payload?.ptv) && (
           <div className="flex flex-wrap items-center gap-1.5 mb-1">
             {(msg.raw_payload?.pinned || msg.payload?.pinned) && (
               <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-600 dark:text-amber-300 border border-amber-500/30">
                 <Pin size={10} /> Fixada no topo
               </span>
             )}
             {(msg.raw_payload?.starred || msg.payload?.starred) && (
               <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-yellow-500/20 text-yellow-600 dark:text-yellow-300 border border-yellow-500/30">
                 <Star size={10} className="fill-current" /> Favorita
               </span>
             )}
             {(msg.raw_payload?.viewOnce || msg.payload?.viewOnce) && (
               <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                 1️⃣ Visualização Única
               </span>
             )}
             {(msg.raw_payload?.ptv || msg.payload?.ptv) && (
               <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/20 text-sky-700 dark:text-sky-300 border border-sky-500/30">
                 🎥 Recado Redondo (PTV)
               </span>
             )}
           </div>
         )}

         {/* Badge Indicador de Seleção RAG */}
         {isRagSelectedQuestion && (
           <div className="absolute -top-3 left-3 bg-purple-600 text-white text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full shadow-md flex items-center gap-1 z-20 animate-bounce">
             <BrainCircuit size={12} />
             Pergunta Selecionada
           </div>
         )}
         {isRagSelectionMode && !isRagSelectedQuestion && (
           <div className="hidden group-hover:flex absolute -top-3 right-3 bg-purple-600 text-white text-[10px] font-bold px-2.5 py-0.5 rounded-full shadow-md items-center gap-1 z-20 animate-in fade-in">
             <Check size={12} />
             Selecionar como Resposta
           </div>
         )}
         {/* Menu de Três Pontinhos para Responder/Encaminhar */}
         {msg.status !== 'deleted' && (
           <div 
             className="absolute top-1 right-1 flex items-center justify-center w-7 h-7 cursor-pointer text-[#54656f] dark:text-[#aebac1] hover:text-[#00a884] dark:hover:text-[#00a884] bg-transparent hover:bg-black/5 dark:hover:bg-white/10 rounded-full transition-all duration-200 z-10"
             onClick={(e) => {
               e.stopPropagation();
               if (activeMsgDropdown === msg.id) {
                  setActiveMsgDropdown(null);
               } else {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setDropdownCoords({ x: rect.right, y: rect.bottom });
                  // Se a bolha estiver muito pra baixo e o menu (aprox 250px) for cortar a tela, abre pra cima
                  if (window.innerHeight - rect.bottom < 250) {
                      setDropdownDirection('up');
                  } 
                  // Se a bolha estiver muito pra cima e o menu for sumir no cabeçalho (aprox 150px de folga pro cabeçalho)
                  else if (rect.top < 150) {
                      setDropdownDirection('down');
                  }
                  // Senão usa uma decisão razoável
                  else {
                      setDropdownDirection(isLastMessages ? 'up' : 'down');
                  }
                  setActiveMsgDropdown(msg.id);
               }
             }}
           >
             <MoreVertical size={16} className="opacity-40 hover:opacity-100" />
             
             {activeMsgDropdown === msg.id && dropdownCoords && createPortal(
                <div 
                  className={cn(
                   "fixed w-44 bg-white/95 dark:bg-[#202c33]/95 backdrop-blur-xl border border-black/10 dark:border-white/10 rounded-2xl md:rounded-[24px] shadow-[0_10px_40px_rgba(0,0,0,0.5)] py-2 z-[999999] animate-in fade-in zoom-in-95 duration-200",
                   dropdownDirection === 'up' ? "origin-bottom-right" : "origin-top-right"
                  )}
                  style={{
                    top: dropdownDirection === 'down' ? dropdownCoords.y + 4 : undefined,
                    bottom: dropdownDirection === 'up' ? window.innerHeight - dropdownCoords.y + 24 : undefined,
                    left: dropdownCoords.x - 176
                  }}
                  onClick={e => e.stopPropagation()}
                >
                  <button 
                    onClick={() => {
                      setReplyMessage({ id: msg.id, text: msg.text || 'Mídia enviada', sender: msg.sender });
                      textareaRef.current?.focus();
                      setActiveMsgDropdown(null);
                    }}
                    className="w-full text-left px-4 py-2 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 transition-colors text-[14px] text-[#3b4a54] dark:text-[#d1d7db]"
                  >
                    Responder
                  </button>
                  <button 
                    onClick={() => {
                      handleAiReplySuggestion(msg);
                      setActiveMsgDropdown(null);
                    }}
                    className="w-full text-left px-4 py-2 hover:bg-[#d9fdd3]/50 dark:hover:bg-[#005c4b]/30 flex items-center gap-3 transition-all duration-300 text-[14px] text-[#00a884] font-medium"
                  >
                    <Sparkles size={16} className="text-[#00a884] animate-pulse" /> Responder com I.A
                  </button>
                  <button 
                    onClick={() => {
                      if (onStartAddToRag) {
                        onStartAddToRag(msg);
                      }
                      setActiveMsgDropdown(null);
                    }}
                    className="w-full text-left px-4 py-2 hover:bg-purple-50 dark:hover:bg-purple-950/30 flex items-center gap-3 transition-all duration-300 text-[14px] text-purple-600 dark:text-purple-400 font-medium"
                  >
                    <BrainCircuit size={16} className="text-purple-500 animate-pulse" /> Adicionar ao RAG
                  </button>
                  {msg.text && (
                    <button 
                      onClick={() => {
                        navigator.clipboard.writeText(msg.text || '');
                        setActiveMsgDropdown(null);
                      }}
                      className="w-full text-left px-4 py-2 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 transition-colors text-[14px] text-[#3b4a54] dark:text-[#d1d7db]"
                    >
                      <Copy size={16} className="text-[#00a884]" /> Copiar mensagem
                    </button>
                  )}
                  {msg.sender === 'bot' && (
                    <button 
                      onClick={() => {
                        if (onAlterarRaciocinio) {
                          onAlterarRaciocinio(msg);
                        }
                        setActiveMsgDropdown(null);
                      }}
                      className="w-full text-left px-4 py-2 hover:bg-[#e0f2fe] dark:hover:bg-sky-950/30 flex items-center gap-3 transition-all duration-300 text-[14px] text-sky-600 dark:text-sky-400 font-medium"
                    >
                      <ClipboardList size={16} /> Alterar Raciocínio
                    </button>
                  )}
                  
                  <button 
                    onClick={() => {
                      setMessageToForward(msg);
                      setActiveMsgDropdown(null);
                    }}
                    className="w-full text-left px-4 py-2 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 transition-colors text-[14px] text-[#3b4a54] dark:text-[#d1d7db]"
                  >
                    Encaminhar
                  </button>

                  {/* Fixar / Desafixar Mensagem no Topo por 30 Dias (Baileys Pin) */}
                  <button
                    onClick={async () => {
                      setActiveMsgDropdown(null);
                      const tenantId = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id') || '';
                      const instId = msg.instance_id || activeChat?.instance_id || '';
                      const targetJid = activeChat?.whatsapp_jid || activeChat?.phone || '';
                      const waId = msg.whatsapp_message_id || msg.raw_payload?.key?.id || msg.id;
                      const isCurrentlyPinned = Boolean(msg.raw_payload?.pinned || msg.payload?.pinned);
                      if (!instId || !targetJid) return;
                      try {
                        await invokeBaileysAction(tenantId, instId, 'pinMessage', {
                          jid: targetJid,
                          key: { remoteJid: targetJid, fromMe: isMe, id: waId },
                          type: isCurrentlyPinned ? 2 : 1,
                          time: 2592000 // 30 dias
                        });
                        if (msg.raw_payload) msg.raw_payload.pinned = !isCurrentlyPinned;
                      } catch (e) {
                        console.warn('Erro ao fixar/desafixar mensagem:', e);
                      }
                    }}
                    className="w-full text-left px-4 py-2 hover:bg-amber-50 dark:hover:bg-amber-950/30 flex items-center gap-3 transition-colors text-[14px] text-amber-600 dark:text-amber-400 font-medium"
                  >
                    <Pin size={16} />
                    {(msg.raw_payload?.pinned || msg.payload?.pinned) ? 'Desafixar do topo' : 'Fixar 30 dias no topo'}
                  </button>

                  {/* Favoritar / Desfavoritar Mensagem no Aparelho (Baileys Star) */}
                  <button
                    onClick={async () => {
                      setActiveMsgDropdown(null);
                      const tenantId = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id') || '';
                      const instId = msg.instance_id || activeChat?.instance_id || '';
                      const targetJid = activeChat?.whatsapp_jid || activeChat?.phone || '';
                      const waId = msg.whatsapp_message_id || msg.raw_payload?.key?.id || msg.id;
                      const isCurrentlyStarred = Boolean(msg.raw_payload?.starred || msg.payload?.starred);
                      if (!instId || !targetJid) return;
                      try {
                        await invokeBaileysAction(tenantId, instId, 'starMessage', {
                          jid: targetJid,
                          messageId: msg.id,
                          whatsappId: waId,
                          fromMe: isMe,
                          star: !isCurrentlyStarred
                        });
                        if (msg.raw_payload) msg.raw_payload.starred = !isCurrentlyStarred;
                      } catch (e) {
                        console.warn('Erro ao favoritar mensagem:', e);
                      }
                    }}
                    className="w-full text-left px-4 py-2 hover:bg-yellow-50 dark:hover:bg-yellow-950/30 flex items-center gap-3 transition-colors text-[14px] text-yellow-600 dark:text-yellow-400 font-medium"
                  >
                    <Star size={16} />
                    {(msg.raw_payload?.starred || msg.payload?.starred) ? 'Remover dos Favoritos' : 'Favoritar no Aparelho'}
                  </button>

                  {msg.mediaUrl && msg.status !== 'deleted' && (
                    <button 
                      onClick={() => {
                        handleDownloadMedia(msg.mediaUrl, msg.mediaType || 'media', msg.id);
                        setActiveMsgDropdown(null);
                      }}
                      className="w-full text-left px-4 py-2 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 transition-colors text-[14px] text-[#3b4a54] dark:text-[#d1d7db]"
                    >
                      <Download size={16} className="text-[#00a884]" /> Fazer download
                    </button>
                  )}
                  
                  {msg.mediaType === 'audio' && msg.mediaUrl && !msg.transcription && (
                    <button 
                      onClick={() => {
                        handleTranscribeAudio(msg.id, msg.mediaUrl!);
                        setActiveMsgDropdown(null);
                      }}
                      disabled={transcribingIds[msg.id]}
                      className="w-full text-left px-4 py-2 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 transition-colors text-[14px] text-[#3b4a54] dark:text-[#d1d7db]"
                    >
                      {transcribingIds[msg.id] ? <RefreshCw size={16} className="animate-spin text-indigo-500" /> : <Mic size={16} className="text-indigo-500" />} 
                      {transcribingIds[msg.id] ? 'Transcrevendo...' : 'Transcrever áudio'}
                    </button>
                  )}
                  
                  {(msg.sender === 'bot' || msg.sender === 'automation') && onInspectRagReference && (
                    <button
                      onClick={() => {
                        onInspectRagReference(msg);
                        setActiveMsgDropdown(null);
                      }}
                      className="w-full text-left px-4 py-2 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 flex items-center gap-3 transition-colors text-[14px] text-emerald-700 dark:text-emerald-300 font-medium"
                    >
                      <BookOpen size={16} /> Ver Referência RAG & Conversa Original
                    </button>
                  )}

                  {isMe && (
                    <>
                      <div className="w-full h-px bg-black/5 dark:bg-white/5 my-1"></div>
                      <button 
                        onClick={() => {
                          setEditingMessage({ id: msg.id, text: (msg.text || '').replace(' *(Editado)*', '') });
                          setActiveMsgDropdown(null);
                        }}
                        className="w-full text-left px-4 py-2 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 transition-colors text-[14px] text-blue-600 dark:text-blue-400 font-medium"
                      >
                        <Edit2 size={16} /> Editar
                      </button>
                      <button 
                        onClick={() => {
                          setMessageToDelete(msg.id);
                          setActiveMsgDropdown(null);
                        }}
                        className="w-full text-left px-4 py-2 hover:bg-red-50 dark:hover:bg-red-900/20 flex items-center gap-3 transition-colors text-[14px] text-red-600 dark:text-red-400 font-medium"
                      >
                        <Trash2 size={16} /> Apagar
                      </button>
                    </>
                  )}
                </div>,
                document.body
             )}
           </div>
         )}

         {(msg.sender === 'bot' || msg.sender === 'automation') && (() => {
          const msgPayload = msg.payload || msg.raw_payload || {};
          const originInfo = classifyAiMessageOrigin(msg);
          const ragSources = originInfo.ragSources;
          const toolsUsed = originInfo.toolsUsed;
          const multimodalCtx = msgPayload.multimodal_context || {};
          const hasImageCtx = Boolean(
            multimodalCtx.used_image_vision || multimodalCtx.has_image || multimodalCtx.image || multimodalCtx.images
          );
          const hasAudioCtx = Boolean(
            multimodalCtx.used_audio_transcript || multimodalCtx.has_audio || multimodalCtx.has_audio_transcript || multimodalCtx.audio || multimodalCtx.audios
          );
          const hasMemoryCtx = Boolean(
            multimodalCtx.used_memory_history || multimodalCtx.used_reasoning_corrections
          );

          const sourceBadgeStyle =
            originInfo.mode === 'rag'
              ? 'border-emerald-500/45 bg-white/85 dark:bg-[#131d29]/90 text-emerald-800 dark:text-emerald-200'
              : originInfo.mode === 'ia_rag'
              ? 'border-cyan-500/45 bg-white/85 dark:bg-[#131d29]/90 text-cyan-800 dark:text-cyan-200'
              : originInfo.mode === 'ia_sistema'
              ? 'border-amber-500/45 bg-white/85 dark:bg-[#131d29]/90 text-amber-800 dark:text-amber-200'
              : originInfo.mode === 'contingencia'
              ? 'border-slate-500/45 bg-white/85 dark:bg-[#131d29]/90 text-slate-800 dark:text-slate-200'
              : originInfo.mode === 'automacao'
              ? 'border-sky-500/45 bg-white/85 dark:bg-[#131d29]/90 text-sky-800 dark:text-sky-200'
              : 'border-purple-500/45 bg-white/85 dark:bg-[#131d29]/90 text-purple-800 dark:text-purple-200';

          return (
            <div className="mb-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <div
                  className={cn(
                    "inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider select-none border",
                    msg.sender === 'automation'
                      ? "border-sky-500/40 bg-white/85 dark:bg-[#131d29]/90 text-sky-800 dark:text-sky-200"
                      : "border-indigo-500/40 bg-white/85 dark:bg-[#131d29]/90 text-indigo-800 dark:text-indigo-200"
                  )}
                >
                  <Bot size={10} strokeWidth={2.5} /> {msgPayload.bot_name || (msg.sender === 'automation' ? 'Automação / Pedido' : 'Luna IA')}
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowSourceDetails((prev) => !prev);
                  }}
                  title="Clique para auditar se esta resposta veio apenas da IA ou do Banco RAG e ver a conversa real de origem"
                  className={cn(
                    "inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider border transition-opacity hover:opacity-90 cursor-pointer",
                    sourceBadgeStyle
                  )}
                >
                  {originInfo.usedRag ? (
                    <BookOpen size={10} strokeWidth={2.4} />
                  ) : originInfo.mode === 'ia_sistema' ? (
                    <Wrench size={10} strokeWidth={2.4} />
                  ) : originInfo.mode === 'contingencia' ? (
                    <AlertCircle size={10} strokeWidth={2.4} />
                  ) : (
                    <Sparkles size={10} strokeWidth={2.4} />
                  )}
                  <span>{originInfo.badgeLabel}</span>
                  {showSourceDetails ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
                </button>
              </div>

              {showSourceDetails && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="mt-1.5 rounded-xl border border-slate-300/80 dark:border-slate-600/70 bg-white/95 dark:bg-[#131d29]/95 text-slate-900 dark:text-slate-100 px-2.5 py-2 text-[11px] space-y-2 shadow-md"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
                      <span>Origem: {originInfo.badgeLabel}</span>
                      {hasImageCtx && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-500/15 dark:bg-indigo-500/25 text-indigo-800 dark:text-indigo-200 text-[10px]">
                          <ImageIcon size={10} /> Visão IA
                        </span>
                      )}
                      {hasAudioCtx && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 dark:bg-emerald-500/25 text-emerald-800 dark:text-emerald-200 text-[10px]">
                          <Mic size={10} /> Áudio
                        </span>
                      )}
                      {hasMemoryCtx && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-purple-500/15 dark:bg-purple-500/25 text-purple-800 dark:text-purple-200 text-[10px]">
                          <BrainCircuit size={10} /> Memória
                        </span>
                      )}
                    </div>
                  </div>

                  <p className="text-[10.5px] text-slate-700 dark:text-slate-200 leading-snug">
                    {originInfo.shortExplanation}
                  </p>

                  {ragSources.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
                        Referências do Banco RAG ({ragSources.length}):
                      </div>
                      <div className="space-y-1.5">
                        {ragSources.slice(0, 4).map((src: any, idx: number) => {
                          const docTitle = src?.document_name || src?.title || src?.source_title || src?.source_name || 'Base RAG';
                          const section = src?.section ? ` › ${src.section}` : '';
                          const simPct = typeof src?.similarity === 'number' && src.similarity > 0
                            ? ` (${Math.round(src.similarity * 100)}%)`
                            : '';
                          const firstOrigin = Array.isArray(src?.origin_references) && src.origin_references.length > 0
                            ? src.origin_references[0]
                            : null;

                          return (
                            <div
                              key={idx}
                              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#1b2736] p-2 space-y-1"
                            >
                              <div className="text-[10.5px] font-semibold text-slate-900 dark:text-white">
                                1️⃣ {docTitle}{section}{simPct}
                              </div>
                              {src?.chunk_excerpt && (
                                <div className="text-[10.5px] text-slate-700 dark:text-slate-200 line-clamp-2 italic">
                                  “{src.chunk_excerpt}”
                                </div>
                              )}
                              {firstOrigin && (
                                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5 text-[10px] text-cyan-800 dark:text-cyan-200">
                                  <span>
                                    2️⃣ Conversa real: <strong>{firstOrigin.operator_name || 'Atendente'}</strong> c/ <strong>{firstOrigin.contact_name || 'Cliente'}</strong>
                                  </span>
                                  {onJumpToRagOriginConversation && (
                                    <button
                                      type="button"
                                      onClick={() => onJumpToRagOriginConversation(firstOrigin, msg)}
                                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-600 hover:bg-cyan-500 text-white font-bold cursor-pointer"
                                    >
                                      <ExternalLink size={9} /> Ir p/ Conversa
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {toolsUsed.length > 0 && (
                    <div className="text-[10.5px] text-slate-800 dark:text-slate-200">
                      <span className="font-semibold">APIs/Sistema consultados:</span> {toolsUsed.join(', ')}
                    </div>
                  )}

                  {onInspectRagReference && (
                    <div className="pt-0.5">
                      <button
                        type="button"
                        onClick={() => onInspectRagReference(msg)}
                        className={cn(
                          "w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[10.5px] font-bold transition-colors cursor-pointer",
                          originInfo.usedRag
                            ? "bg-emerald-600 hover:bg-emerald-500 text-white"
                            : "bg-purple-600 hover:bg-purple-500 text-white"
                        )}
                      >
                        <BookOpen size={11} />
                        {originInfo.usedRag
                          ? 'Ver Referência Salva no RAG & Conversa Exata de Origem'
                          : 'Auditar / Confrontar esta Resposta com o Banco RAG'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}
        {msg.sender === 'human' && (() => {
          const payloadOpName = typeof msg.payload?.operator_name === 'string' ? msg.payload.operator_name.trim() : '';
          const isDeviceMsg = msg.payload?.operator_source === 'whatsapp_device';
          const rawLoggedName = typeof window !== 'undefined' ? localStorage.getItem('current_user_full_name') : '';
          const loggedName = typeof rawLoggedName === 'string' ? rawLoggedName.trim() : '';
          const sigMatch = !payloadOpName && typeof msg.text === 'string' ? msg.text.match(/^\*([^*\n:]{2,40}):?\*\n\n/) : null;
          const inferredName = payloadOpName || (sigMatch && typeof sigMatch[1] === 'string' ? sigMatch[1].trim() : '');
          const isSelfOp = Boolean(inferredName && loggedName && inferredName.toLowerCase() === loggedName.toLowerCase());
          const badgeLabel = isDeviceMsg
            ? 'Aparelho WhatsApp'
            : inferredName
              ? (isSelfOp ? `${inferredName} (Você)` : `${inferredName} (Atendente)`)
              : 'Você (Atendente)';
          return (
            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider mb-1 border border-emerald-500/20 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 select-none">
              <UserCheck size={10} strokeWidth={2.5} /> {badgeLabel}
            </div>
          );
        })()}

        {!isMe && ((typeof activeChat?.whatsapp_jid === 'string' && activeChat.whatsapp_jid.endsWith('@g.us')) || (typeof activeChat?.phone === 'string' && activeChat.phone.endsWith('@g.us')) || (typeof activeChat?.id === 'string' && activeChat.id.includes('@g.us'))) && (() => {
           const participantJid = msg.payload?.key?.participant || msg.payload?.participant || msg.participant;
           const cleanParticipant = typeof participantJid === 'string' ? participantJid.replace(/\D/g, '') : '';
           
           if (cleanParticipant) {
             const isInstance = Object.values(instanceCache.phoneNumbers).some(phone => {
               const cleanPhone = typeof phone === 'string' ? phone.replace(/\D/g, '') : '';
               return cleanPhone && cleanParticipant.includes(cleanPhone);
             });
             if (isInstance) return null;
           }

           const participantContact = cleanParticipant ? useChatStore.getState().contacts.find((c: any) => {
             const cPhone = typeof c.phone === 'string' ? c.phone.replace(/\D/g, '') : '';
             return cPhone && (cPhone === cleanParticipant || cleanParticipant.includes(cPhone));
           }) : null;

           const rawDisplayName = participantContact 
             ? getContactDisplayName(participantContact.custom_name || participantContact.name, participantContact.push_name || (participantContact as any).pushname, participantContact.phone)
             : (msg.payload?.pushName || msg.payload?.pushname || msg.push_name || (cleanParticipant ? formatPhoneNumber(cleanParticipant) : null) || 'Membro do Grupo');
           const displayName = typeof rawDisplayName === 'string' ? rawDisplayName : String(rawDisplayName || 'Membro do Grupo');

           const getParticipantColorStyle = (name: string) => {
             let hash = 0;
             for (let i = 0; i < name.length; i++) {
               hash = name.charCodeAt(i) + ((hash << 5) - hash);
             }
             const colorList = [
               { text: 'text-indigo-600 dark:text-indigo-400', bg: 'bg-indigo-500/10 border-indigo-500/20' },
               { text: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-500/10 border-emerald-500/20' },
               { text: 'text-sky-600 dark:text-sky-400', bg: 'bg-sky-500/10 border-sky-500/20' },
               { text: 'text-purple-600 dark:text-purple-400', bg: 'bg-purple-500/10 border-purple-500/20' },
               { text: 'text-rose-600 dark:text-rose-400', bg: 'bg-rose-500/10 border-rose-500/20' },
               { text: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-500/10 border-amber-500/20' },
               { text: 'text-pink-600 dark:text-pink-400', bg: 'bg-pink-500/10 border-pink-500/20' },
               { text: 'text-cyan-600 dark:text-cyan-400', bg: 'bg-cyan-500/10 border-cyan-500/20' },
               { text: 'text-teal-600 dark:text-teal-400', bg: 'bg-teal-500/10 border-teal-500/20' },
               { text: 'text-violet-600 dark:text-violet-400', bg: 'bg-violet-500/10 border-violet-500/20' },
             ];
             return colorList[Math.abs(hash) % colorList.length];
           };

           const style = getParticipantColorStyle(displayName);

           return (
             <div className={cn("inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-bold tracking-wide mb-1.5 border shadow-xs select-none", style.bg, style.text)}>
               <User size={10} strokeWidth={2.5} className="shrink-0" />
               <span className="truncate max-w-[200px]">{displayName}</span>
             </div>
           );
         })()}

         {msg.status === 'deleted' ? (
           <div className="flex flex-col gap-2 py-1.5 animate-in fade-in slide-in-from-top-1 duration-300">
            {/* Header com a indicação de apagada e o botão Eye/EyeOff */}
            <div className="flex items-center justify-between gap-4 select-none">
              <div className="flex items-center gap-2 text-slate-400 dark:text-slate-500/80">
                <Ban size={14} className="text-red-500/80 shrink-0" />
                <span className="text-[12.5px] italic tracking-wide font-medium">
                  {msg.sender === 'bot' || msg.sender === 'human' || msg.sender === 'me'
                    ? 'Você apagou esta mensagem' 
                    : 'Esta mensagem foi apagada'}
                </span>
              </div>
              
              {/* Botão de Revelação minimalista estilo pill/glass */}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setShowDeletedContent(!showDeletedContent);
                }}
                className={cn(
                  "flex items-center gap-1.5 px-2.5 py-1 text-[10px] font-bold rounded-lg border transition-all duration-200 cursor-pointer shadow-sm select-none",
                  showDeletedContent 
                    ? "bg-slate-500/10 border-slate-500/20 text-slate-500 hover:bg-slate-500/20 dark:text-slate-400" 
                    : "bg-emerald-500/10 border-emerald-500/20 text-emerald-500 hover:bg-emerald-500/20 shadow-emerald-500/5 dark:text-emerald-400"
                )}
              >
                {showDeletedContent ? (
                  <>
                    <EyeOff size={12} /> Ocultar
                  </>
                ) : (
                  <>
                    <Eye size={12} /> Ver Conteúdo
                  </>
                )}
              </button>
            </div>
            
            {/* Bloco colapsável com o conteúdo original */}
            {showDeletedContent && (
              <div className="mt-1.5 flex flex-col gap-2 animate-in fade-in slide-in-from-top-2 duration-300">
                {/* Texto Original */}
                {msg.text && (
                  <div className="pl-3.5 border-l-2 border-dashed border-slate-300 dark:border-white/10 text-[12px] text-slate-500 dark:text-slate-400/90 whitespace-pre-wrap break-words leading-relaxed select-text font-normal">
                    <span className="block text-[8px] uppercase tracking-wider font-extrabold text-slate-400 dark:text-slate-500 not-italic mb-1 select-none">Conteúdo original apagado:</span>
                    {msg.text.replace(' *(Editado)*', '')}
                  </div>
                )}

                {/* Mídia Original */}
                {msg.mediaType && (
                  <div className="pl-3.5 border-l-2 border-dashed border-slate-300 dark:border-white/10 text-[12px] text-slate-500 dark:text-slate-400/90 leading-relaxed select-text font-normal">
                    <span className="block text-[8px] uppercase tracking-wider font-extrabold text-slate-400 dark:text-slate-500 not-italic mb-1 select-none">Mídia original apagada:</span>
                    {msg.mediaUrl ? (
                      <div className="mt-2.5 opacity-85 filter grayscale-[20%]">
                        {msg.mediaType === 'image' && (
                          <div 
                            className="relative overflow-hidden rounded-2xl border border-black/10 dark:border-white/10 mb-1 bg-black/5 dark:bg-black/20 cursor-pointer w-fit"
                            onClick={(e) => { e.stopPropagation(); setFullscreenImage(msg.mediaUrl || null); }}
                          >
                            <img src={msg.mediaUrl} alt="Imagem Apagada" className="max-w-full h-auto max-h-[220px] object-cover rounded-2xl pointer-events-none" />
                          </div>
                        )}
                        
                        {msg.mediaType === 'audio' && (
                          <AudioPlayerBubble
                            mediaUrl={msg.mediaUrl}
                            isMe={isMe}
                          />
                        )}

                        {(msg.mediaType === 'video' || msg.mediaUrl.endsWith('.mp4')) && (
                          <VideoPlayerPremium src={msg.mediaUrl} />
                        )}

                        {msg.mediaType === 'document' && (
                          <a href={msg.mediaUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 p-2 bg-emerald-500/10 border border-emerald-500/20 rounded-xl text-emerald-500 hover:bg-emerald-500/20 font-semibold w-fit transition-all duration-200">
                            <FileText size={15} /> Baixar Documento
                          </a>
                        )}
                      </div>
                    ) : (
                      <span className="select-none font-mono text-[10px] bg-slate-500/10 px-1.5 py-0.5 rounded border border-slate-500/15">[{msg.mediaType === 'image' ? 'Imagem' : msg.mediaType === 'video' ? 'Vídeo' : msg.mediaType === 'audio' ? 'Áudio' : 'Documento'}]</span>
                    )}
                  </div>
                )}
              </div>
            )}
            
            <span className="inline-block w-12 h-2 shrink-0"></span>
          </div>
         ) : (
            <>
               {msg.quoted && (
                  <div 
                    className="relative pl-4 pr-3 py-2.5 bg-slate-500/10 dark:bg-black/30 backdrop-blur-sm border border-slate-500/15 dark:border-white/5 border-l-4 border-l-slate-400 dark:border-l-slate-500 rounded-2xl text-[0.825rem] text-slate-600 dark:text-slate-300/90 whitespace-normal overflow-hidden max-w-full cursor-pointer hover:bg-slate-500/15 dark:hover:bg-black/40 hover:border-slate-500/25 dark:hover:border-white/10 hover:scale-[0.99] transition-all duration-300 group/quote mb-2 shadow-sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      const targetId = `msg-${msg.quoted!.id}`;
                      let targetElement = document.getElementById(targetId);
                      
                      if (!targetElement && msg.quoted?.text) {
                        const messageElements = document.querySelectorAll('.message-item-container');
                        targetElement = Array.from(messageElements).find(el => el.textContent?.includes(msg.quoted!.text)) as HTMLElement;
                      }

                      if (targetElement) {
                        targetElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        targetElement.classList.add('bg-[#00a884]/20', 'dark:bg-[#00a884]/20', 'transition-colors', 'duration-500', 'rounded-xl', 'ring-2', 'ring-[#00a884]', 'ring-offset-2', 'dark:ring-offset-[#0b141a]');
                        setTimeout(() => {
                          targetElement!.classList.remove('bg-[#00a884]/20', 'dark:bg-[#00a884]/20', 'ring-2', 'ring-[#00a884]', 'ring-offset-2', 'dark:ring-offset-[#0b141a]');
                        }, 2000);
                      } else {
                        alert('Mensagem original não encontrada na tela atual.');
                      }
                    }}
                    title="Clique para ir até a mensagem original"
                  >
                    {/* Ícone de Marca d'Água Elegante */}
                    <div className="absolute right-3 top-2.5 text-slate-400 dark:text-slate-500 opacity-[0.12] dark:opacity-[0.15] group-hover/quote:opacity-30 group-hover/quote:scale-110 transition-all duration-300 transform rotate-12 pointer-events-none select-none">
                      <MessageSquareReply size={36} className="stroke-[1.5]" />
                    </div>

                    <div className="font-bold text-slate-500 dark:text-slate-400 text-xs mb-1 opacity-90 drop-shadow-sm flex items-center gap-1.5 select-none">
                      <MessageSquareReply size={12} className="opacity-80" />
                      <span>
                        {(() => {
                          if (!msg.quoted.sender) return 'Você';
                          const quotedSenderStr = typeof msg.quoted.sender === 'string' ? msg.quoted.sender : String(msg.quoted.sender);
                          const cleanSender = quotedSenderStr.replace(/\D/g, '');
                          
                          const isQuotedMe = Object.values(instanceCache.phoneNumbers).some(phone => {
                            const cleanPhone = typeof phone === 'string' ? phone.replace(/\D/g, '') : '';
                            return cleanPhone && cleanSender.includes(cleanPhone);
                          });

                          if (isQuotedMe) return 'Você';

                          const activePhoneDigits = typeof activeChat?.phone === 'string' ? activeChat.phone.replace(/\D/g, '') : '';
                          if (activeChat && typeof activeChat.phone === 'string' && !activeChat.phone.endsWith('@g.us') && activePhoneDigits && quotedSenderStr.includes(activePhoneDigits)) {
                            return getContactDisplayName(activeChat.custom_name || activeChat.name, activeChat.push_name, activeChat.phone);
                          }

                          const quotedContact = cleanSender ? useChatStore.getState().contacts.find((c: any) => {
                            const cPhone = typeof c.phone === 'string' ? c.phone.replace(/\D/g, '') : '';
                            return cPhone && (cPhone === cleanSender || cleanSender.includes(cPhone));
                          }) : null;

                          if (quotedContact) {
                            return getContactDisplayName(quotedContact.custom_name || quotedContact.name, quotedContact.push_name || (quotedContact as any).pushname, quotedContact.phone);
                          }

                          return formatPhoneNumber(cleanSender) || cleanSender;
                        })()}
                      </span>
                    </div>
                    <div className="line-clamp-2 italic opacity-85 leading-relaxed pl-1 pr-6 border-l border-white/5">
                      {msg.quoted.text}
                    </div>
                  </div>
               )}
               
               {msg.mediaUrl && msg.mediaType === 'image' && (() => {
                  const imageAnalysis = typeof msg.mediaMetadata?.image_analysis === 'string'
                    ? msg.mediaMetadata.image_analysis.trim()
                    : '';
                  const isAnalyzingImg = Boolean(analyzingImageIds?.[msg.id]);

                  return (
                    <div className="mb-1 space-y-1.5">
                      <div
                        className="relative w-fit max-w-full group overflow-hidden rounded-xl border border-black/5 dark:border-white/5 bg-black/5 dark:bg-black/20 cursor-pointer"
                        onClick={(e) => { e.stopPropagation(); setFullscreenImage(msg.mediaUrl || null); }}
                        onContextMenu={(e) => { e.preventDefault(); setFullscreenImage(msg.mediaUrl || null); }}
                      >
                        <img src={msg.mediaUrl} alt="Imagem" className="max-w-full h-auto max-h-[350px] object-cover hover:scale-[1.02] transition-transform duration-300 pointer-events-none" />
                        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors flex items-center justify-center opacity-0 group-hover:opacity-100">
                          <div className="bg-black/50 text-white p-2 rounded-full backdrop-blur-md">
                            <ImageIcon size={20} />
                          </div>
                        </div>
                      </div>

                      {imageAnalysis ? (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="rounded-lg border border-indigo-400/40 dark:border-indigo-400/45 bg-white/95 dark:bg-[#152030]/95 text-slate-800 dark:text-slate-100 px-2.5 py-1.5 text-[11px] shadow-xs"
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setShowImageAnalysis((prev) => !prev);
                            }}
                            className="w-full flex items-center justify-between gap-2 text-left cursor-pointer text-slate-800 dark:text-slate-100"
                          >
                            <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-800 dark:text-indigo-200 truncate">
                              <Sparkles size={12} className="shrink-0" />
                              <span className="truncate">
                                Visão IA{!showImageAnalysis ? `: ${imageAnalysis.replace(/\s+/g, ' ').slice(0, 68)}${imageAnalysis.length > 68 ? '...' : ''}` : ''}
                              </span>
                            </span>
                            {showImageAnalysis ? <ChevronUp size={13} className="shrink-0 opacity-85" /> : <ChevronDown size={13} className="shrink-0 opacity-85" />}
                          </button>

                          {showImageAnalysis && (
                            <div className="mt-1.5 pt-1.5 border-t border-indigo-400/25 text-slate-800 dark:text-slate-100 whitespace-pre-wrap leading-relaxed text-[11.5px] select-text">
                              {imageAnalysis}
                            </div>
                          )}
                        </div>
                      ) : handleAnalyzeImage ? (
                        <button
                          type="button"
                          disabled={isAnalyzingImg}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAnalyzeImage(msg.id, msg.mediaUrl, msg.text);
                          }}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-indigo-400/40 bg-white/90 dark:bg-[#152030]/95 hover:bg-indigo-500/20 text-[11px] font-semibold text-indigo-800 dark:text-indigo-200 transition-colors disabled:opacity-60 cursor-pointer"
                        >
                          {isAnalyzingImg ? (
                            <>
                              <Loader2 size={12} className="animate-spin" /> Analisando imagem...
                            </>
                          ) : (
                            <>
                              <Sparkles size={12} /> Analisar Imagem (IA)
                            </>
                          )}
                        </button>
                      ) : null}
                    </div>
                  );
                })()}
               
               {msg.mediaUrl && (msg.mediaType === 'video' || msg.mediaUrl.endsWith('.mp4')) && (
                  (msg.raw_payload?.ptv || msg.payload?.ptv || msg.text?.includes('PTV')) ? (
                    <div className="w-56 h-56 rounded-full overflow-hidden border-4 border-[#00a884] shadow-xl mx-auto my-2 relative bg-black flex items-center justify-center">
                      <video
                        src={msg.mediaUrl}
                        controls
                        playsInline
                        className="w-full h-full object-cover rounded-full"
                      />
                    </div>
                  ) : (
                    <VideoPlayerPremium src={msg.mediaUrl} />
                  )
               )}

               {isMe && msg.status === 'pending' && typeof msg.uploadProgress === 'number' && msg.uploadProgress < 100 && (
                 <div className="mt-1.5 mb-1 px-2.5 py-1.5 rounded-lg bg-black/10 dark:bg-black/30 border border-white/10 text-[11px] font-medium flex flex-col gap-1">
                   <div className="flex items-center justify-between gap-2">
                     <span className="flex items-center gap-1.5">
                       <Loader2 size={12} className="animate-spin text-[#00a884]" />
                       Enviando mídia ({msg.uploadProgress}%)...
                     </span>
                   </div>
                   <div className="w-full h-1 rounded-full bg-black/20 overflow-hidden">
                     <div
                       className="h-full bg-[#00a884] transition-all duration-200"
                       style={{ width: `${Math.max(4, Math.min(100, msg.uploadProgress))}%` }}
                     />
                   </div>
                 </div>
               )}

               {isMe && (msg.status === 'failed' || msg.status === 'error') && msg.retryMediaKey && (
                 <div className="mt-1.5 mb-1 px-2.5 py-2 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-700 dark:text-rose-200 text-[11px] flex items-center justify-between gap-2">
                   <span className="truncate flex items-center gap-1.5">
                     <AlertCircle size={13} className="shrink-0 text-rose-500" />
                     Falha ao enviar mídia
                   </span>
                   <div className="flex items-center gap-1.5 shrink-0">
                     <button
                       type="button"
                       onClick={(e) => {
                         e.stopPropagation();
                         if (activeChat?.id && msg.retryMediaKey) {
                           useChatStore.getState().retryFailedMediaUpload(activeChat.id, msg.retryMediaKey);
                         }
                       }}
                       className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer"
                     >
                       <RefreshCw size={11} /> Reenviar
                     </button>
                     <button
                       type="button"
                       onClick={(e) => {
                         e.stopPropagation();
                         if (activeChat?.id) {
                           useChatStore.getState().removeMessageLocally(activeChat.id, msg.id);
                         }
                       }}
                       className="p-1 rounded-md hover:bg-rose-500/20 text-rose-500 cursor-pointer"
                       title="Descartar mídia com erro"
                     >
                       <Trash2 size={12} />
                     </button>
                   </div>
                 </div>
               )}

               {/* Card Rico de Carrinho / Pedido Recebido do Catálogo WhatsApp (Item 6: getOrderDetails) */}
               {(msg.raw_payload?.orderDetails || msg.payload?.orderDetails) && (() => {
                  const od = msg.raw_payload?.orderDetails || msg.payload?.orderDetails;
                  return (
                    <div className="my-2 p-3.5 rounded-2xl bg-gradient-to-br from-emerald-950/80 via-slate-900 to-slate-950 border border-emerald-500/40 text-white shadow-lg min-w-[250px]">
                      <div className="flex items-center justify-between border-b border-emerald-500/20 pb-2 mb-2.5">
                        <div className="flex items-center gap-2 text-emerald-400 font-bold text-xs uppercase tracking-wider">
                          <ShoppingBag size={16} />
                          <span>Carrinho do Catálogo WhatsApp</span>
                        </div>
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-semibold">
                          {od.itemCount || od.products?.length || 1} {(od.itemCount || od.products?.length || 1) === 1 ? 'item' : 'itens'}
                        </span>
                      </div>
                      {Array.isArray(od.products) && od.products.length > 0 && (
                        <div className="space-y-1.5 mb-2.5">
                          {od.products.map((prod: any, pIdx: number) => (
                            <div key={prod.id || pIdx} className="flex items-center justify-between text-xs bg-white/5 px-2.5 py-1.5 rounded-lg">
                              <span className="font-medium text-slate-200 truncate pr-2">
                                <b className="text-emerald-400">{prod.quantity}x</b> {prod.name}
                              </span>
                              <span className="font-bold text-emerald-300 shrink-0">
                                R$ {(Number(prod.price || 0) * Number(prod.quantity || 1)).toFixed(2)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                      {od.totalAmount !== null && od.totalAmount !== undefined && (
                        <div className="flex items-center justify-between pt-2 border-t border-white/10 text-xs font-extrabold">
                          <span className="text-slate-300">Total do Pedido:</span>
                          <span className="text-sm text-emerald-400">R$ {Number(od.totalAmount).toFixed(2)}</span>
                        </div>
                      )}
                    </div>
                  );
               })()}
               
               {!msg.mediaUrl && msg.mediaType === 'image' && (
                  <div className="flex items-center gap-3 bg-gradient-to-br from-indigo-50/60 to-white dark:from-[#2a3942] dark:to-[#202c33] p-3 rounded-xl mb-1 border border-indigo-100/60 dark:border-indigo-900/30">
                     <div className="bg-indigo-500/10 p-2 text-indigo-500 rounded-lg animate-pulse">
                       <ImageIcon size={20} />
                     </div>
                     <div className="flex flex-col flex-1 overflow-hidden">
                        <span className="text-[13px] font-semibold text-gray-800 dark:text-gray-100 flex items-center gap-1.5">
                          Imagem em sincronização
                          <span className="inline-block w-2 h-2 rounded-full bg-indigo-500 animate-ping"></span>
                        </span>
                        <span className="text-[11px] text-indigo-600 dark:text-indigo-400 font-medium">Carregando imagem em alta resolução...</span>
                     </div>
                  </div>
               )}

               {!msg.mediaUrl && msg.mediaType === 'video' && (
                  (() => {
                     const msgDate = msg.timestamp ? new Date(msg.timestamp) : new Date();
                     const diffMinutes = (Date.now() - msgDate.getTime()) / 60000;
                     const isRecentOrPending = isNaN(diffMinutes) || diffMinutes < 4 || msg.status === 'pending';
                     
                     return isRecentOrPending ? (
                       <div className="flex items-center gap-3 bg-gradient-to-br from-indigo-50/60 to-white dark:from-[#2a3942] dark:to-[#202c33] p-3 rounded-xl mb-1 border border-indigo-100/60 dark:border-indigo-900/30">
                          <div className="bg-indigo-500/10 p-2 text-indigo-500 rounded-lg animate-pulse">
                            <Video size={20} />
                          </div>
                          <div className="flex flex-col flex-1 overflow-hidden">
                             <span className="text-[13px] font-semibold text-gray-800 dark:text-gray-100 flex items-center gap-1.5">
                               Vídeo em processamento
                               <span className="inline-block w-2 h-2 rounded-full bg-indigo-500 animate-ping"></span>
                             </span>
                             <span className="text-[11px] text-indigo-600 dark:text-indigo-400 font-medium">Sincronizando mídia com o chat...</span>
                          </div>
                       </div>
                     ) : (
                       <div className="flex items-center gap-3 bg-gradient-to-br from-[#f0f2f5] to-white dark:from-[#2a3942] dark:to-[#202c33] p-3 rounded-xl mb-1 border border-gray-200 dark:border-gray-700/50 group">
                          <div className="bg-amber-500/10 p-2 text-amber-500 rounded-lg group-hover:scale-110 transition-transform">
                            <VideoOff size={20} />
                          </div>
                          <div className="flex flex-col flex-1 overflow-hidden">
                             <span className="text-[14px] font-medium text-gray-700 dark:text-gray-200">Vídeo Recebido</span>
                             <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium">Mídia expirada ou não transferida pelo WhatsApp</span>
                          </div>
                       </div>
                     );
                  })()
               )}
               
               {msg.mediaUrl && msg.mediaType === 'audio' && (
                  <AudioPlayerBubble
                    mediaUrl={msg.mediaUrl}
                    transcription={msg.transcription}
                    onTranscribe={() => handleTranscribeAudio(msg.id, msg.mediaUrl!)}
                    isTranscribing={Boolean(transcribingIds[msg.id])}
                    isMe={isMe}
                  />
                )}
                
                {msg.mediaUrl && msg.mediaType === 'document' && (
                  <div className="flex items-center gap-3 bg-gradient-to-br from-[#f0f2f5] to-white dark:from-[#2a3942] dark:to-[#202c33] p-3 rounded-xl mb-1 border border-gray-200 dark:border-gray-700/50 group">
                     <div className="bg-[#00a884]/10 p-2 text-[#00a884] rounded-lg group-hover:scale-110 transition-transform">
                       <FileText size={20} />
                     </div>
                     <div className="flex flex-col flex-1 overflow-hidden">
                        <span className="text-[14px] font-medium truncate max-w-[180px] text-gray-700 dark:text-gray-200">{getFriendlyDocumentName(msg.mediaUrl)}</span>
                        {!msg.mediaUrl ? (
                           <span className="text-[11px] text-orange-500 dark:text-orange-400 font-medium">Download falhou no servidor</span>
                        ) : (
                           <a href={msg.mediaUrl} target="_blank" rel="noopener noreferrer" className="text-[11px] text-[#00a884] hover:underline font-medium">Baixar Documento</a>
                        )}
                     </div>
                  </div>
               )}
               
               {isLocationBubble && (
                  <div className="flex flex-col gap-1.5 bg-gradient-to-br from-[#f0f2f5] to-white dark:from-[#2a3942] dark:to-[#202c33] p-3 rounded-xl mb-1 border border-gray-200/90 dark:border-gray-700/60 min-w-[235px] max-w-[320px] shadow-xs">
                     <div className="flex items-center justify-between gap-2 text-[#00a884]">
                        <div className="flex items-center gap-1.5 min-w-0">
                           <div className="bg-[#00a884]/12 p-1.5 rounded-lg shrink-0">
                              <MapPin size={16} className="text-[#00a884]" />
                           </div>
                           <span className="font-bold text-[13px] truncate">
                              {resolvedLocation?.name ||
                                (resolvedLocation?.isLiveLocation ? 'Localização em Tempo Real' : 'Localização GPS')}
                           </span>
                        </div>
                        {resolvedLocation?.isLiveLocation && (
                           <span className="px-1.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase tracking-wider bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border border-emerald-500/30 shrink-0">
                              Ao Vivo
                           </span>
                        )}
                     </div>

                     {resolvedLocation?.subtitle && (
                        <span className="text-[12.5px] text-gray-700 dark:text-gray-200 leading-snug break-words">
                           {resolvedLocation.subtitle}
                        </span>
                     )}

                     {resolvedLocation?.formattedCoords ? (
                        <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-black/[0.04] dark:bg-black/25 border border-black/5 dark:border-white/5 w-fit max-w-full">
                           <span className="text-[11px] font-mono font-semibold text-gray-600 dark:text-gray-300 truncate">
                              {resolvedLocation.formattedCoords}
                           </span>
                        </div>
                     ) : !resolvedLocation?.subtitle ? (
                        <span className="text-[12.5px] text-gray-600 dark:text-gray-300 leading-snug">
                           {msg.text && !msg.text.includes('Mensagem não suportada') ? msg.text : 'Localização enviada'}
                        </span>
                     ) : null}

                     {resolvedLocation?.mapsUrl ? (
                        <div className="mt-1.5 flex items-center gap-1.5 w-full">
                           <a
                              href={resolvedLocation.mapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="flex-1 text-[11.5px] text-[#00a884] dark:text-emerald-300 font-bold flex items-center justify-center gap-1.5 bg-[#00a884]/12 hover:bg-[#00a884]/22 border border-[#00a884]/25 px-2.5 py-2 rounded-lg cursor-pointer transition-colors whitespace-nowrap"
                           >
                              <ExternalLink size={12} className="shrink-0" />
                              <span>Abrir no Google Maps</span>
                           </a>
                           {resolvedLocation.copyText && (
                              <button
                                 type="button"
                                 onClick={(e) => {
                                    e.stopPropagation();
                                    navigator.clipboard.writeText(resolvedLocation.copyText!);
                                    setCopiedLocation(true);
                                    setTimeout(() => setCopiedLocation(false), 2000);
                                 }}
                                 title={`Copiar link / coordenadas GPS (${resolvedLocation.formattedCoords || resolvedLocation.copyText})`}
                                 className="text-[11px] text-gray-700 dark:text-gray-200 font-semibold flex items-center justify-center gap-1 bg-black/[0.05] hover:bg-black/[0.1] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] border border-black/10 dark:border-white/10 px-2.5 py-2 rounded-lg cursor-pointer transition-colors shrink-0 active:scale-95"
                              >
                                 {copiedLocation ? (
                                    <>
                                       <Check size={12} className="text-emerald-500 shrink-0" />
                                       <span className="text-emerald-600 dark:text-emerald-400">Copiado</span>
                                    </>
                                 ) : (
                                    <>
                                       <Copy size={12} className="shrink-0 opacity-80" />
                                       <span>Copiar GPS</span>
                                    </>
                                 )}
                              </button>
                           )}
                        </div>
                     ) : (
                        <div className="mt-1 text-[11px] text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2.5 py-1.5 rounded-lg">
                           Coordenadas GPS não disponíveis no histórico desta mensagem
                        </div>
                     )}
                  </div>
               )}
               
               {msg.mediaType === 'contact' && (
                  <div className="flex flex-col bg-gradient-to-br from-[#f0f2f5] to-white dark:from-[#2a3942] dark:to-[#202c33] p-1 rounded-xl mb-1 border border-gray-200 dark:border-gray-700/50 min-w-[220px]">
                     <div className="flex items-center gap-3 p-2">
                        <div className="bg-[#00a884]/10 p-3 rounded-full text-[#00a884] shrink-0">
                           <User size={22} className="fill-current/20" />
                        </div>
                        <div className="flex flex-col overflow-hidden">
                           <span className="text-[14px] font-semibold text-gray-800 dark:text-gray-100 truncate">{msg.text || 'Contato'}</span>
                           <span className="text-[11px] text-gray-500 font-medium tracking-wide uppercase mt-0.5">Cartão VCard</span>
                        </div>
                     </div>
                     <div className="border-t border-gray-100 dark:border-gray-700/50 mt-1 p-2">
                        <button 
                           onClick={() => handleOpenVCardContact(msg.vcardWaid, msg.text)}
                           className="w-full text-xs text-brand-primary font-medium flex items-center justify-center bg-[#00a884]/10 p-2 rounded-lg cursor-pointer hover:bg-[#00a884]/20 transition-colors">
                           Abrir / Enviar Mensagem
                        </button>
                     </div>
                  </div>
               )}
               
               {(!isLocationBubble && (!msg.mediaType || (msg.mediaType !== 'contact' && (!msg.mediaUrl || msg.text)))) && (
                   (() => {
                     const t = typeof msg.text === 'string' ? msg.text : (msg.text == null ? '' : String(msg.text));
                      const isDefaultMediaPlaceholder = (t === '📸 Imagem / Foto' || t === '🎥 Vídeo' || t === '🎵 Áudio' || t === 'Imagem / Foto' || t === 'Vídeo' || t === 'Áudio') && Boolean(msg.mediaUrl || msg.mediaType);
                      if (isDefaultMediaPlaceholder) return null;
                     const isEdited = Boolean(
                       msg.status === 'edited' ||
                       msg.raw_payload?.is_edited ||
                       t.includes('*(Editado)*') ||
                       t.includes('(Editado)')
                     );
                     const originalText = msg.raw_payload?.original_text || msg.original_text || null;

                     const isUnsupported = t.includes('Mensagem não suportada');
                     const isInteractive = t.includes('Mensagem Interativa') || t.includes('Mensagem Estruturada');
                     const isSpecial = t.includes('Álbum de Fotos') || (t.includes('Mensagem Editada') && !isEdited && t === '✏️ Mensagem Editada');
                     
                     if (isUnsupported || isInteractive || isSpecial) {
                       return (
                         <div className="flex flex-col gap-2 bg-gradient-to-br from-indigo-50/50 to-white dark:from-[#2a3942] dark:to-[#202c33] p-3 rounded-xl border border-indigo-100 dark:border-gray-700/50 mt-1 shadow-sm group">
                           <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-400">
                             <div className="bg-indigo-100 dark:bg-indigo-900/30 p-1.5 rounded-lg group-hover:scale-110 transition-transform">
                               {isInteractive ? <LayoutTemplate size={18} /> : <Smartphone size={18} />}
                             </div>
                             <span className="font-semibold text-[13px]">
                               {isInteractive ? 'Conteúdo Interativo' : isUnsupported ? 'Conteúdo não suportado' : t.replace(/^(?:📸|✏️)\s*/, '')}
                             </span>
                           </div>
                           <span className="text-[12px] text-gray-600 dark:text-gray-300 leading-snug">
                             {isInteractive ? 'Este tipo de mensagem (catálogo, botões ou listas) deve ser visualizado no aplicativo WhatsApp oficial.' : 'Esta mensagem utiliza um formato especial. Recomendamos abrir o WhatsApp no seu celular para visualizar.'}
                           </span>
                         </div>
                       );
                     }
                     
                     const cleanText = t.replace(/\s*\*\(Editado\)\*$/, '').replace(/\s*\(Editado\)$/, '').replace(/^(?:磁|汐)\s*Vídeo\s*\n?/i, '');

                     return (
                       <div className="flex flex-col gap-1 mt-1">
                         {isEdited && (
                           <div className="flex items-center justify-between gap-2 border-b border-amber-500/20 pb-1.5 mb-1 text-[11px] font-semibold text-amber-700 dark:text-amber-400 select-none">
                             <div className="flex items-center gap-1.5">
                               <Edit2 size={12} className="shrink-0" />
                               <span>Mensagem Editada</span>
                             </div>
                             {originalText && (
                               <button
                                 type="button"
                                 onClick={(e) => {
                                   e.stopPropagation();
                                   setShowEditedOriginal(!showEditedOriginal);
                                 }}
                                 className={cn(
                                   "flex items-center gap-1 px-2 py-0.5 text-[10px] font-bold rounded-lg border transition-all cursor-pointer shadow-xs select-none",
                                   showEditedOriginal
                                     ? "bg-amber-500/20 border-amber-500/30 text-amber-800 dark:text-amber-300"
                                     : "bg-slate-500/10 border-slate-500/20 text-slate-600 dark:text-slate-400 hover:bg-slate-500/20"
                                 )}
                               >
                                 {showEditedOriginal ? <EyeOff size={11} /> : <Eye size={11} />}
                                 {showEditedOriginal ? 'Ocultar Original' : 'Ver Original'}
                               </button>
                             )}
                           </div>
                         )}

                         <span className="text-[14px] leading-[1.4] block whitespace-pre-wrap break-words overflow-hidden shadow-none">
                            {renderMessageText(cleanText)}
                            {!msg.buttons && <span className="inline-block w-[110px] h-3 ml-2 shrink-0"></span>}
                         </span>

                         {isEdited && showEditedOriginal && originalText && (
                           <div className="mt-1.5 pl-3 py-1.5 border-l-2 border-dashed border-amber-500/50 dark:border-amber-400/50 text-[12.5px] text-slate-600 dark:text-slate-300 bg-amber-500/5 dark:bg-amber-500/10 rounded-r-xl font-normal leading-relaxed animate-in fade-in slide-in-from-top-1 duration-200">
                             <span className="block text-[9px] uppercase tracking-wider font-extrabold text-amber-700 dark:text-amber-400 select-none mb-0.5">
                               📝 Conteúdo original (antes da edição):
                             </span>
                             {originalText}
                           </div>
                         )}
                       </div>
                     );
                   })()
                )}

                {/* Botão Condicional 'Ver Nota Fiscal' no Card de Pedido / Automação */}
                {(() => {
                  const invoiceUrl = msg.payload?.nota_fiscal_url || 
                                     msg.payload?.invoice_url || 
                                     msg.payload?.pdf_url || 
                                     msg.payload?.nfe_url ||
                                     msg.payload?.notaFiscalUrl ||
                                     msg.payload?.danfe_url;

                  const hasInvoiceInText = !invoiceUrl && (
                    (msg.text?.includes('nota fiscal') || msg.text?.includes('Nota Fiscal') || msg.text?.includes('DANFE') || msg.text?.includes('danfe') || msg.text?.includes('NF-e') || msg.text?.includes('nfe')) &&
                    msg.text?.match(/https?:\/\/[^\s]+(?:\.pdf|[^\s]*invoice|[^\s]*nota|[^\s]*danfe)/i)
                  );

                  const detectedUrl = invoiceUrl || (hasInvoiceInText ? msg.text?.match(/https?:\/\/[^\s]+/)?.[0] : null);

                  const isOrderMessage = msg.sender === 'automation' || 
                                         msg.sender === 'bot' ||
                                         msg.text?.includes('Segue seu pedido') ||
                                         msg.text?.includes('Pedido Nº') ||
                                         msg.text?.includes('Pedido N°') ||
                                         Boolean(invoiceUrl);

                  if (detectedUrl && isOrderMessage) {
                    return (
                      <div className="mt-2.5 pt-2 border-t border-black/10 dark:border-white/10 w-full animate-in fade-in slide-in-from-top-1 duration-200">
                        <a
                          href={detectedUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="flex items-center justify-center gap-2 w-full py-2.5 px-4 bg-emerald-500 hover:bg-emerald-600 active:bg-emerald-700 text-white font-bold text-xs sm:text-[13px] rounded-xl shadow-md hover:shadow-lg transition-all duration-200 cursor-pointer min-h-[44px] select-none"
                        >
                          <FileText size={16} className="shrink-0" />
                          <span>Ver Nota Fiscal (PDF)</span>
                          <ExternalLink size={14} className="opacity-90 shrink-0 ml-0.5" />
                        </a>
                      </div>
                    );
                  }
                  return null;
                })()}

               {msg.buttons && msg.buttons.length > 0 && (
                  <div className="flex flex-col gap-1.5 mt-2 w-full pt-1 pb-4">
                     {msg.buttons.map((btn: any) => (
                        <button 
                           key={btn.id}
                           className="w-full relative px-3 py-2 bg-gradient-to-r from-[#00a884]/5 to-[#00a884]/10 hover:from-[#00a884]/10 hover:to-[#00a884]/20 border border-[#00a884]/30 rounded-xl text-[#00a884] font-medium text-sm text-center shadow-sm hover:shadow-md transition-all active:scale-[0.98] flex items-center justify-center gap-2"
                           onClick={(e) => {
                               e.stopPropagation();
                               if (btn.url) window.open(btn.url, '_blank');
                               else alert(`O cliente visualiza e clica neste botão: "${btn.text}" no celular dele.`);
                           }}
                           title="Este botão foi exibido para o cliente"
                        >
                           {btn.url ? <span className="p-0.5 bg-[#00a884]/20 rounded-md"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg></span> : <span className="p-0.5 bg-[#00a884]/20 rounded-md"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"></path><polyline points="10 17 15 12 10 7"></polyline><line x1="15" y1="12" x2="3" y2="12"></line></svg></span>}
                           <span className="truncate">{btn.text}</span>
                        </button>
                     ))}
                  </div>
               )}
            </>
         )}
        
        <div className="absolute right-2 bottom-1 flex items-center gap-1 text-[9px] text-[#54656f] dark:text-gray-400 bg-white/40 dark:bg-[#202c33]/40 px-1.5 py-0.5 rounded-full backdrop-blur-sm">
          {isToday(new Date(msg.timestamp)) ? format(new Date(msg.timestamp), "HH:mm'h'") : isYesterday(new Date(msg.timestamp)) ? `Ontem ${format(new Date(msg.timestamp), "HH:mm'h'")}` : format(new Date(msg.timestamp), "dd/MM HH:mm'h'")}
          {isMe && (
             msg.status === 'error' || msg.status === 'failed' ? (
               <span 
                 onClick={(e) => {
                   e.stopPropagation();
                   if (msg.retryMediaKey && activeChat?.id) {
                     useChatStore.getState().retryFailedMediaUpload(activeChat.id, msg.retryMediaKey);
                     return;
                   }
                   if (textareaRef.current) {
                     textareaRef.current.value = msg.text || '';
                     textareaRef.current.style.height = 'auto';
                     textareaRef.current.focus();
                   }
                   window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Texto da mensagem restaurado no campo para você tentar novamente.', type: 'info' } }));
                 }}
                 className="cursor-pointer hover:scale-125 transition-transform inline-flex items-center"
                 title={msg.errorMessage ? `${msg.errorMessage} (Clique para restaurar no campo)` : 'Falha no envio. Clique para restaurar o texto no campo de digitação.'}
               >
                 <AlertCircle size={12} className="text-rose-500 ml-0.5" />
               </span>
             ) :
             (msg.status === 'pending' || (String(msg.id || '').startsWith('optimistic-') && (!msg.status || msg.status === 'pending'))) ? <Clock size={11} className="text-gray-400 ml-0.5 animate-pulse" title="Enviando..." /> :
             msg.status === 'READ' || msg.status === 'read' || msg.status === 'PLAYED' || msg.status === 'played' ? <CheckCheck size={12} className="text-[#53bdeb] ml-0.5" title="Lida" /> : 
             msg.status === 'DELIVERY_ACK' || msg.status === 'delivered' ? <CheckCheck size={12} className="text-gray-400 ml-0.5" title="Entregue" /> :
             msg.status === 'sent' || msg.status === 'SENT' ? <Check size={12} className="text-gray-400 ml-0.5" title="Enviada" /> :
             <Check size={12} className="text-gray-400 ml-0.5" />
          )}
        </div>
      </div>
      
      {/* Rastreio de Leitura (Read Receipt Interno) */}
      {!isMe && msg.payload?.read_receipt && (
         <div className="flex items-center gap-1.5 mt-0.5 ml-2 animate-in fade-in slide-in-from-top-1 opacity-80">
             <Eye size={12} className="text-[#00a884]" />
             <span className="text-[10px] text-[#54656f] dark:text-[#aebac1] font-medium tracking-wide">
               Lido por {msg.payload.read_receipt.read_by_name} às {format(new Date(msg.payload.read_receipt.read_at), "HH:mm")}
             </span>
         </div>
      )}
    </div>
    </div>
  );
}, (prevProps, nextProps) => {
  // Apenas re-renderiza se estas propriedades fundamentais mudarem.
  const prevPayload = prevProps.msg.payload || prevProps.msg.raw_payload;
  const nextPayload = nextProps.msg.payload || nextProps.msg.raw_payload;
  return (
    prevProps.msg.id === nextProps.msg.id &&
    prevProps.msg.status === nextProps.msg.status &&
    prevProps.msg.text === nextProps.msg.text &&
    prevProps.msg.transcription === nextProps.msg.transcription &&
    prevProps.msg.mediaUrl === nextProps.msg.mediaUrl &&
    prevProps.msg.uploadProgress === nextProps.msg.uploadProgress &&
    prevProps.msg.errorMessage === nextProps.msg.errorMessage &&
    prevProps.msg.retryMediaKey === nextProps.msg.retryMediaKey &&
    prevPayload?.read_receipt?.read_at === nextPayload?.read_receipt?.read_at &&
    prevPayload?.response_source === nextPayload?.response_source &&
    JSON.stringify(prevPayload?.rag_sources || []) === JSON.stringify(nextPayload?.rag_sources || []) &&
    JSON.stringify(prevPayload?.tools_used || []) === JSON.stringify(nextPayload?.tools_used || []) &&
    (prevProps.activeMsgDropdown === prevProps.msg.id) === (nextProps.activeMsgDropdown === nextProps.msg.id) &&
    Boolean(prevProps.transcribingIds?.[prevProps.msg.id]) === Boolean(nextProps.transcribingIds?.[nextProps.msg.id]) &&
    Boolean(prevProps.analyzingImageIds?.[prevProps.msg.id]) === Boolean(nextProps.analyzingImageIds?.[nextProps.msg.id]) &&
    Boolean(prevProps.handleAnalyzeImage) === Boolean(nextProps.handleAnalyzeImage) &&
    prevProps.showDateSeparator === nextProps.showDateSeparator &&
    prevProps.msg.taskCompleted === nextProps.msg.taskCompleted &&
    JSON.stringify(prevProps.msg.checklistItems || []) === JSON.stringify(nextProps.msg.checklistItems || []) &&
    prevProps.msg.created_by_name === nextProps.msg.created_by_name &&
    JSON.stringify(prevProps.msg.mediaMetadata || {}) === JSON.stringify(nextProps.msg.mediaMetadata || {}) &&
    prevProps.messageFilter === nextProps.messageFilter &&
    prevProps.ticketMode === nextProps.ticketMode
  );
});

MessageBubble.displayName = 'MessageBubble';
