import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Bot, Settings, Users, Search, MoreVertical, Send, Check, CheckCheck, Smartphone, Power, Building2, Paperclip, Mic, FileText, Camera, Video, VideoOff, Image as ImageIcon, Pin, MessageSquarePlus, Star, Plus, Filter, Tag, Terminal, RefreshCw, History, BrainCircuit, ChevronDown, ChevronLeft, ChevronRight, MapPin, User, Menu, Sparkles, Wand2, HeartHandshake, ShoppingBag, LifeBuoy, X, CheckCircle2, ExternalLink, ShieldAlert, Trash2, MessageCircle, Copy, Loader2, Ban, UserCheck, MessageSquareReply, Ticket, RotateCcw, Wifi, Database, Save, ShieldCheck, Smile, Briefcase, Flag, Clock, Calendar, Mail, MailOpen, CircleDollarSign, Edit2, Undo2, AlertTriangle, AlertCircle, CheckSquare, MessageSquare, MessageSquareText, Play, Pause, StopCircle, ZoomIn, ZoomOut, CalendarClock, Lightbulb, ClipboardList, UploadCloud, FolderCheck, Globe, Lock, Zap, Folder, FolderOpen, FolderTree, CornerDownRight, BookOpen, Layers, Info, Activity, Monitor, Radio, Bell, BellRing } from 'lucide-react';
import { getCurrentEnvironment, setEnvironment, validateServerEnvironment, ENVIRONMENTS } from '../services/environmentService';
import { useNavigate, useOutletContext, useLocation } from 'react-router-dom';
import { useChatStore, QuickReplyCategory, instanceCache, resolveInstanceUuid, sortMessagesChronologically, getEffectiveContactTime, getRealContactId, getUniquePersonKey, normalizeMessageTextForComparison } from '../store/chatStore';
import { useWaCallsStore } from '../store/useWaCallsStore';
import { Phone } from 'lucide-react';
import { playNotificationSound } from '../utils/AudioEngine';
import { motion, AnimatePresence } from 'framer-motion';
import { DeleteModal, RenameModal, NewChatModal, BlockModal, ContactLabelsModal, ForwardMessageModal, SnoozeModal, AssociatedCompaniesModal, CompanyDetailsModal, SnoozedListModal, ResolveTicketModal, ClosedTicketsModal } from '../components/ChatModals';
import ImageEditorModal from '../components/ImageEditorModal';
import { SettingsModal } from '../components/SettingsModal';
import { AgentSettingsModal } from '../components/AgentSettingsModal';
import { PersonalSoundQuickButton } from '../components/PersonalSoundSettingsCard';
import { getPersonalSoundProfile, hydratePersonalSoundProfileFromCloud } from '../services/notificationPreferences';
import TechnicalDocumentationModal from '../components/modals/TechnicalDocumentationModal';
import { CreateInboxModal } from '../components/modals/CreateInboxModal';
import { ChatOmniMenu } from '../components/ChatOmniMenu';
import { MainSidebar } from '../components/MainSidebar';
import { GeminiEditorModal } from '../components/GeminiEditorModal';
import ThemeToggle from '../components/ThemeToggle';
import { useDevStore } from '../store/devStore';
import { format, isToday, isYesterday } from 'date-fns';
import { formatDocumentNumber } from '../utils/format';
import { useShallow } from 'zustand/react/shallow';
import { MessageBubble } from '../components/chat/MessageBubble';
import { OrderLifecycleBadge } from '../components/chat/OrderLifecycleBadge';
import { resolveOrderLifecycleBadge } from '../utils/orderLifecycleBadge';
import { buildEngineAuthHeaders } from '../utils/engineAuthHeaders';
import { AddRagModal } from '../components/chat/AddRagModal';
import { BaileysInstanceHubModal } from '../components/modals/BaileysInstanceHubModal';
import { InboxDeepAnalysisModal } from '../components/modals/InboxDeepAnalysisModal';
import { RagReferenceInspectorModal } from '../components/modals/RagReferenceInspectorModal';
import type { RagOriginConversationRef } from '../utils/ragProvenanceUtils.mjs';
import { ScheduleMessageModal, ContactScheduledMessagesBar, ScheduledMessageRow } from '../components/modals/ScheduleMessageModal';
import { TicketAutoResolveModal } from '../components/tickets/TicketAutoResolveModal';
import {
  formatTicketAutoResolveStatusBadge,
  normalizeTicketAutoResolveConfig,
  resolveEffectiveInboxAutoResolveConfig,
  shouldAutoAdvanceResolvedActiveChat
} from '../utils/ticketAutoResolveConfig';
import { evaluateAiPeriodNotice } from '../utils/aiPeriodNotice';
import { invokeBaileysAction, getInstanceApiUrl } from '../services/whatsappEngine';
import { shouldPreserveHumanAiPauseOnResolve } from '../utils/aiPause.mjs';
import { isLocalContactAiPaused, isTemporaryPauseUiExpired } from '../utils/bulkAiResume.mjs';
import { shouldIgnoreRapidStatusAction } from '../utils/conversationFieldUpdate.mjs';
import {
  buildTenantInstanceTokenSet,
  isContactValidForActiveTenant,
  filterInstancesForActiveTenant
} from '../utils/tenantChatIsolation.mjs';
import clsx from 'clsx';
import { twMerge } from 'tailwind-merge';
import { supabase, masterSupabase } from '../services/supabase';
import {
  uploadAiSteeringOrNoteMedia,
  uploadMultipleSteeringMediaFiles,
  createObjectPreviewUrl,
  revokeObjectPreviewUrl,
  formatAttachmentSizeLabel,
  MAX_AI_STEERING_ATTACHMENTS,
  createDecoupledSteeringShelfState,
  setSteeringShelfVoiceTrack,
  appendSteeringShelfVisualFiles,
  removeSteeringShelfVisualItem,
  clearSteeringShelfVoiceTrack,
  clearAllSteeringShelfItems,
  listAllSteeringShelfItems,
  type DecoupledSteeringShelfState,
  type SteeringAudioReusePolicy
} from '../utils/aiSteeringMediaUpload.mjs';
import { geminiService } from '../services/geminiService';
import { useScheduleMonitor } from '../hooks/useScheduleMonitor';
import { useXPointRemoteBridge, resolveContactRemoteContext } from '../hooks/useXPointRemoteBridge';
import { convertClipboardToWhatsAppFormat, formatStructuredPlainText, hasWhatsAppRichFormatting } from '../utils/whatsappRichText';
import { containsPixEmvPayload, sanitizePixEmvPayload } from '../utils/urlHelper';
import {
  classifyUploadFailure,
  hasOutboundMessageArrivedAfterAttempt,
  resolveMediaTypeFromFile,
  resolveOutboundAttemptIdentity,
  runFileUploadQueue
} from '../utils/mediaUploadResilience.mjs';
import { isPlaceholderContactName, sanitizeContactNameValue } from '../utils/contactName.mjs';
import {
  evaluateTicketAndSearchVisibility
} from '../utils/contactSearchFilter.mjs';
import {
  SearchScopeType,
  ResolvedMatchedMessageBanner,
  buildLocalSearchCriteria,
  evaluateContactSearchMatch,
  normalizeSearchText,
  extractSearchDigits,
  extractMatchSnippet,
  isSystemAuditMessage,
  buildMatchedMessageBannerDismissKeys,
  resolveActiveMatchedMessageBanner
} from '../utils/chatSearch';

const renderHighlightedMatchText = (text: string, query: string): React.ReactNode => {
  if (typeof text !== 'string' || typeof query !== 'string' || !text || !query || query.trim().length < 2) return text;
  const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return text;
  const parts = String(text).split(new RegExp(`(${escaped})`, 'ig'));
  if (parts.length <= 1) return text;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark key={idx} className="bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 font-bold px-0.5 rounded">
        {part}
      </mark>
    ) : (
      part
    )
  );
};

export function cn(...inputs: (string | undefined | null | false)[]) {
  return twMerge(clsx(inputs));
}

export const resolveLabelColor = (colorStr: string) => {
  if (!colorStr) return { hex: '#6366f1', bg: 'rgba(99, 102, 241, 0.12)', border: 'rgba(99, 102, 241, 0.25)', text: '#818cf8' };
  
  if (colorStr.startsWith('#')) {
    const hex = colorStr;
    return {
      hex,
      bg: `${hex}15`, // ~8% opacity
      border: `${hex}30`, // ~18% opacity
      text: hex
    };
  }
  
  const colorMap: Record<string, string> = {
    'bg-rose-500': '#f43f5e',
    'bg-emerald-500': '#10b981',
    'bg-indigo-500': '#6366f1',
    'bg-amber-500': '#f59e0b',
    'bg-purple-500': '#a855f7',
    'bg-cyan-500': '#06b6d4',
    'bg-slate-600': '#475569',
    'bg-[#182229]': '#34495e',
  };
  
  const cleanColor = colorStr.replace('bg-', '');
  const colorKey = Object.keys(colorMap).find(k => k.includes(cleanColor)) || colorStr;
  let hex = colorMap[colorKey];
  
  if (!hex) {
    const basicColor = cleanColor.split('-')[0];
    const basicMap: Record<string, string> = {
      rose: '#f43f5e',
      emerald: '#10b981',
      indigo: '#6366f1',
      amber: '#f59e0b',
      purple: '#a855f7',
      cyan: '#06b6d4',
      slate: '#475569',
      blue: '#3b82f6',
      red: '#ef4444',
      green: '#22c55e',
      yellow: '#eab308',
      orange: '#f97316',
      sky: '#0ea5e9',
      teal: '#14b8a6',
      violet: '#8b5cf6',
      fuchsia: '#d946ef',
      pink: '#ec4899',
      gray: '#6b7280',
      zinc: '#71717a',
    };
    hex = basicMap[basicColor] || '#6366f1';
  }
  
  return {
    hex,
    bg: `${hex}15`,
    border: `${hex}30`,
    text: hex
  };
};

export const getStrictInstance = (c: any): string | null => {
  if (!c) return null;
  const rawComposite = typeof c.id === 'string' && c.id.includes('_') ? c.id.split('_')[1] : null;
  const compositeInst = (rawComposite && rawComposite !== 'default' && rawComposite !== 'all') ? rawComposite : null;
  const instId = (c.instance_id && c.instance_id !== 'default' && c.instance_id !== 'all') ? c.instance_id : null;
  return compositeInst || instId || null;
};

export function isGroupContact(c: any): boolean {
  if (!c) return false;
  return (
    (typeof c.whatsapp_jid === 'string' && c.whatsapp_jid.endsWith('@g.us')) ||
    (typeof c.phone === 'string' && c.phone.endsWith('@g.us')) ||
    (typeof c.id === 'string' && c.id.includes('@g.us'))
  );
}

export function getContactDisplayName(name: string | undefined | null, pushName: string | undefined | null, phone: string | undefined | null): string {
  let resolvedName: unknown = name;
  let resolvedPushName: unknown = pushName;
  let resolvedPhone: unknown = phone;

  if (typeof resolvedName === 'object' && resolvedName !== null) {
    const contactObj = resolvedName as Record<string, unknown>;
    resolvedName = contactObj.custom_name || contactObj.name;
    if (resolvedPushName === undefined) {
      resolvedPushName = contactObj.push_name ?? contactObj.pushname ?? contactObj.pushName;
    }
    if (resolvedPhone === undefined) {
      resolvedPhone = contactObj.phone ?? contactObj.whatsapp_jid;
    }
  }

  const trimmedName =
    typeof resolvedName === 'string'
      ? resolvedName.trim()
      : typeof resolvedName === 'number'
        ? String(resolvedName).trim()
        : '';
  const trimmedPush =
    typeof resolvedPushName === 'string'
      ? resolvedPushName.trim()
      : typeof resolvedPushName === 'number'
        ? String(resolvedPushName).trim()
        : '';

  const rawName = (trimmedName && trimmedName !== 'undefined' && trimmedName !== 'null') ? trimmedName : null;
  const rawPush = (trimmedPush && trimmedPush !== 'undefined' && trimmedPush !== 'null') ? trimmedPush : null;
  const cleanName = (rawName && !isPlaceholderContactName(rawName)) ? rawName : null;
  const cleanPush = (rawPush && !isPlaceholderContactName(rawPush)) ? rawPush : null;
  const finalName = cleanName || cleanPush;
  if (!finalName) {
    const trimmedPhone =
      typeof resolvedPhone === 'string'
        ? resolvedPhone.trim()
        : typeof resolvedPhone === 'number'
          ? String(resolvedPhone).trim()
          : '';
    if (trimmedPhone && trimmedPhone !== 'undefined' && trimmedPhone !== 'null') {
      if (trimmedPhone.startsWith('NO_PHONE_')) {
        return 'Contato Sem Telefone';
      }
      return formatPhoneNumber(trimmedPhone) || trimmedPhone;
    }
    return 'Contato Desconhecido';
  }
  return finalName;
}

export function formatPhoneNumber(phone: string | undefined | null): string {
  let rawPhone: unknown = phone;
  if (typeof rawPhone === 'object' && rawPhone !== null) {
    const obj = rawPhone as Record<string, unknown>;
    rawPhone = obj.phone ?? obj.whatsapp_jid ?? '';
  }
  const phoneStr =
    typeof rawPhone === 'string'
      ? rawPhone.trim()
      : typeof rawPhone === 'number'
        ? String(rawPhone).trim()
        : '';
  if (!phoneStr || phoneStr === 'undefined' || phoneStr === 'null') return '';
  // Cortar JID sulfix
  let cleaned = phoneStr.split('@')[0];
  if (/[a-zA-Z]/.test(cleaned)) return cleaned;
  
  const cleanPhone = cleaned.replace(/\D/g, '');
  
  if (cleanPhone.startsWith('55') && (cleanPhone.length === 12 || cleanPhone.length === 13)) {
    const ddd = cleanPhone.substring(2, 4);
    let num = cleanPhone.substring(4);
    if (num.length === 8) {
      num = '9' + num;
    }
    if (num.length === 9) {
      return `(${ddd}) ${num.substring(0, 5)}-${num.substring(5)}`;
    }
  } else if (cleanPhone.length === 10 || cleanPhone.length === 11) {
    const ddd = cleanPhone.substring(0, 2);
    let num = cleanPhone.substring(2);
    if (num.length === 8) {
      num = '9' + num;
    }
    if (num.length === 9) {
      return `(${ddd}) ${num.substring(0, 5)}-${num.substring(5)}`;
    }
  } else if (cleanPhone.length === 9) {
    return `${cleanPhone.substring(0, 5)}-${cleanPhone.substring(5)}`;
  } else if (cleanPhone.length === 8) {
    return `9${cleanPhone.substring(0, 4)}-${cleanPhone.substring(4)}`;
  }
  return cleaned;
}

// --- HELPER DE PARSE PARA CHECKLIST MULTI-LINHA ---
export const parseChecklistText = (rawText: string): string[] => {
  if (!rawText || typeof rawText !== 'string') return [];
  const lines = rawText.split(/\r?\n/);
  const result: string[] = [];

  for (let line of lines) {
    let trimmed = line.trim();
    if (!trimmed) continue;

    // Remove marcadores tradicionais no início da linha (ex: •, -, *, 1., 1), etc.)
    trimmed = trimmed.replace(/^[\s\t]*[•\-\*\+\d+[\.\)]]+\s*/, '').trim();
    
    // Remove marcadores de caixas de seleção brutas (ex: [ ], [x], [X], [v], ( ))
    trimmed = trimmed.replace(/^\[[\s\nxXvV]*\]\s*/, '').trim();

    // Se for uma linha pura de cabeçalho genérico de lista (ex: "Próximas etapas sugeridas" ou "Lista de tarefas:"), ignora
    const isHeaderOnly = /^(próximas etapas|próximas etapas sugeridas|lista de tarefas|checklist|tarefas|sub-tarefas)[\s:]*$/i.test(trimmed);
    if (isHeaderOnly) {
      continue;
    }

    if (trimmed.length > 0) {
      result.push(trimmed);
    }
  }

  return result;
};

const PixEmvCopyBlock: React.FC<{ emv: string }> = ({ emv }) => {
  const [copied, setCopied] = useState(false);
  const cleanEmv = useMemo(() => sanitizePixEmvPayload(emv), [emv]);

  const handleCopyPix = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    let ok = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(cleanEmv);
        ok = true;
      }
    } catch {
      ok = false;
    }

    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = cleanEmv;
        ta.setAttribute('readonly', 'true');
        ta.style.position = 'fixed';
        ta.style.top = '0';
        ta.style.left = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, cleanEmv.length);
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }

    if (ok) {
      try {
        navigator.vibrate?.(35);
      } catch {
        // ignore unsupported vibration API
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  }, [cleanEmv]);

  return (
    <div
      className="my-1.5 rounded-xl border border-emerald-500/30 bg-slate-900/5 dark:bg-black/30 p-2.5 flex flex-col gap-1.5 max-w-full"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 select-none">
          <ShieldCheck size={13} className="shrink-0" />
          Pix Copia e Cola
        </span>
        <button
          type="button"
          onClick={handleCopyPix}
          className={clsx(
            'inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all active:scale-95 shrink-0 cursor-pointer',
            copied
              ? 'bg-emerald-600 text-white shadow-sm'
              : 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
          )}
        >
          {copied ? (
            <>
              <Check size={12} className="shrink-0" />
              <span>Pix Copiado!</span>
            </>
          ) : (
            <>
              <Copy size={12} className="shrink-0" />
              <span>Copiar Pix</span>
            </>
          )}
        </button>
      </div>
      <div className="rounded-lg bg-white/80 dark:bg-black/40 border border-black/5 dark:border-white/10 px-2.5 py-1.5 font-mono text-[11.5px] leading-relaxed text-slate-800 dark:text-slate-200 break-all select-all">
        {cleanEmv}
      </div>
    </div>
  );
};

export function renderMessageText(rawText: string | undefined | null) {
  if (rawText === null || rawText === undefined) return null;
  const text = typeof rawText === 'string' ? rawText : (typeof rawText === 'number' || typeof rawText === 'boolean' ? String(rawText) : '');
  if (!text) return null;
  
  // Função auxiliar de renderização de menções
  const formatTextWithMentions = (textString: string) => {
    const mentionRegex = /(@\d{8,15})/g;
    const mParts = textString.split(mentionRegex);
    
    return mParts.map((mp, mIdx) => {
      if (mp.match(mentionRegex)) {
        const phone = mp.substring(1); // remove o '@'
        const contacts = useChatStore.getState().contacts;
        const contact = contacts.find(c => c.phone === phone || c.whatsapp_jid?.startsWith(phone));
        
        const displayName = contact 
          ? (contact.custom_name || contact.name || contact.push_name || phone) 
          : phone;
          
        return (
          <span 
            key={mIdx} 
            className="text-emerald-500 dark:text-emerald-400 font-bold cursor-pointer hover:underline"
            onClick={(e) => {
              e.stopPropagation();
              if (contact) {
                useChatStore.setState({ activeChatId: contact.id });
              }
            }}
          >
            @{displayName}
          </span>
        );
      }
      return mp;
    });
  };

  // Detecção de mensagem citada na string (padrão de envio) - Suporta assinaturas e formatação sutil
  let prefixText = '';
  let quotedText = '';
  let actualMessage = '';
  let hasQuote = false;

  const quoteIndex = text.indexOf('> *Mensagem Citada:* "');
  if (quoteIndex !== -1) {
    prefixText = text.substring(0, quoteIndex).trim();
    const rest = text.substring(quoteIndex + '> *Mensagem Citada:* "'.length);
    const firstQuoteEnd = rest.indexOf('"');
    if (firstQuoteEnd !== -1) {
      quotedText = rest.substring(0, firstQuoteEnd);
      const afterQuote = rest.substring(firstQuoteEnd + 1);
      actualMessage = afterQuote.replace(/^[\r\n\s]+/, '');
      hasQuote = true;
    }
  }
  
  if (hasQuote) {
    return (
      <div className="flex flex-col gap-2 w-full animate-in fade-in slide-in-from-top-1 duration-300">
        {prefixText && (
          <div className="text-inherit font-semibold mb-1 opacity-90 pl-1 leading-relaxed">
            {renderMessageText(prefixText)}
          </div>
        )}
        <div 
          className="relative pl-4 pr-3 py-2.5 bg-slate-500/10 dark:bg-black/30 backdrop-blur-sm border border-slate-500/15 dark:border-white/5 border-l-4 border-l-slate-400 dark:border-l-slate-500 rounded-2xl text-[0.825rem] text-slate-600 dark:text-slate-300/90 whitespace-normal overflow-hidden max-w-full cursor-pointer hover:bg-slate-500/15 dark:hover:bg-black/40 hover:border-slate-500/25 dark:hover:border-white/10 hover:scale-[0.99] transition-all duration-300 group shadow-sm"
          onClick={(e) => {
            e.stopPropagation();
            if (quotedText) {
              const messageElements = document.querySelectorAll('.message-item-container');
              const targetElement = Array.from(messageElements).find(el => el.textContent?.includes(quotedText)) as HTMLElement;
              if (targetElement) {
                targetElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
                targetElement.classList.add('bg-black/5', 'dark:bg-white/5', 'transition-colors', 'duration-500', 'rounded-xl');
                setTimeout(() => {
                  targetElement.classList.remove('bg-black/5', 'dark:bg-white/5');
                }, 1500);
              }
            }
          }}
        >
          {/* Ícone de Marca d'Água Elegante */}
          <div className="absolute right-3 top-2.5 text-slate-400 dark:text-slate-500 opacity-[0.12] dark:opacity-[0.15] group-hover:opacity-30 group-hover:scale-110 transition-all duration-300 transform rotate-12 pointer-events-none select-none">
            <MessageSquareReply size={36} className="stroke-[1.5]" />
          </div>

          <div className="font-bold text-slate-500 dark:text-slate-400 text-xs mb-1 opacity-90 drop-shadow-sm flex items-center gap-1.5 select-none">
            <MessageSquareReply size={12} className="opacity-80" />
            Mensagem Citada
          </div>
          <div className="line-clamp-2 italic opacity-85 leading-relaxed pl-1 pr-6 border-l border-white/5">
            {formatTextWithMentions(quotedText)}
          </div>
        </div>
        
        {/* Divisor Gradiente Elegante */}
        <div className="h-px w-full bg-gradient-to-r from-slate-500/20 via-slate-500/5 to-transparent my-0.5 opacity-60" />
        
        <div className="pl-1 text-slate-800 dark:text-slate-100 leading-relaxed">
           {renderMessageText(actualMessage)}
        </div>
      </div>
    );
  }

  const pixEmvSplitRegex = /(`{1,3}(?:https?:\/\/)?000201[\x20-\x7E]{25,}6304[0-9A-Fa-f]{4}`{1,3}|(?:https?:\/\/)?000201[\x20-\x7E]{25,}6304[0-9A-Fa-f]{4})/gi;
  const pixEmvSingleTestRegex = /^(?:`{1,3})?(?:https?:\/\/)?000201[\x20-\x7E]{25,}6304[0-9A-Fa-f]{4}(?:`{1,3})?$/i;
  const urlRegex = /(https?:\/\/[^\s<>'"]+|www\.[a-zA-Z0-9-]+\.[^\s<>'"]+)/gi;
  const inlineTokenRegex = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_|~~[^~\n]+~~|~[^~\n]+~|`[^`\n]+`)/g;

  const renderNonEmvInlineTokens = (str: string, keyPrefix: string) => {
    const urlParts = str.split(urlRegex);
    return urlParts.map((part, uIdx) => {
      if (part.match(urlRegex)) {
        const cleanUrl = part.replace(/[.,;:!?]+$/, '');
        const rawHref = cleanUrl.startsWith('http') ? cleanUrl : `https://${cleanUrl}`;
        const href = rawHref.replace(/([0-9a-fA-F]{8})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{12})/g, '$1%2D$2%2D$3%2D$4%2D$5');
        const displayUrl = cleanUrl.replace(/^https?:\/\//, '').replace(/%2D/gi, '-');
        return (
          <a
            key={`${keyPrefix}-u-${uIdx}`}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#00a884] dark:text-[#53bdeb] hover:underline font-semibold inline-flex items-center gap-0.5 align-middle mx-1 group"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="truncate block" style={{ maxWidth: 'min(100%, 250px)' }}>{displayUrl}</span>
            <ExternalLink size={12} className="inline opacity-80 shrink-0 group-hover:scale-110 transition-transform" />
          </a>
        );
      }

      const tokens = part.split(inlineTokenRegex);
      return (
        <React.Fragment key={`${keyPrefix}-t-${uIdx}`}>
          {tokens.map((tok, k) => {
            if (!tok) return null;
            if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
              return (
                <strong key={k} className="font-extrabold tracking-tight text-inherit">
                  {formatTextWithMentions(tok.slice(2, -2))}
                </strong>
              );
            }
            if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
              return (
                <strong key={k} className="font-extrabold tracking-tight text-inherit">
                  {formatTextWithMentions(tok.slice(1, -1))}
                </strong>
              );
            }
            if (tok.startsWith('_') && tok.endsWith('_') && tok.length > 2) {
              return (
                <em key={k} className="italic opacity-95 text-inherit">
                  {formatTextWithMentions(tok.slice(1, -1))}
                </em>
              );
            }
            if (tok.startsWith('~~') && tok.endsWith('~~') && tok.length > 4) {
              return (
                <del key={k} className="line-through opacity-75 text-inherit">
                  {formatTextWithMentions(tok.slice(2, -2))}
                </del>
              );
            }
            if (tok.startsWith('~') && tok.endsWith('~') && tok.length > 2) {
              return (
                <del key={k} className="line-through opacity-75 text-inherit">
                  {formatTextWithMentions(tok.slice(1, -1))}
                </del>
              );
            }
            if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
              return (
                <code key={k} className="px-1.5 py-0.5 mx-0.5 rounded bg-black/10 dark:bg-white/10 font-mono text-[12.5px] border border-black/5 dark:border-white/5">
                  {tok.slice(1, -1)}
                </code>
              );
            }
            return <React.Fragment key={k}>{formatTextWithMentions(tok)}</React.Fragment>;
          })}
        </React.Fragment>
      );
    });
  };

  const renderInlineTokens = (str: string) => {
    if (!containsPixEmvPayload(str)) {
      return renderNonEmvInlineTokens(str, 'plain');
    }

    const emvParts = str.split(pixEmvSplitRegex);
    return emvParts.map((part, pIdx) => {
      if (!part) return null;
      if (pixEmvSingleTestRegex.test(part)) {
        const cleanEmv = sanitizePixEmvPayload(part.replace(/^`+|`+$/g, ''));
        return <PixEmvCopyBlock key={`pix-emv-${pIdx}`} emv={cleanEmv} />;
      }
      return (
        <React.Fragment key={`non-emv-${pIdx}`}>
          {renderNonEmvInlineTokens(part, `seg-${pIdx}`)}
        </React.Fragment>
      );
    });
  };

  const preCleanedText = containsPixEmvPayload(text)
    ? text.replace(/```\s*((?:https?:\/\/)?000201[\x20-\x7E]{25,}6304[0-9A-Fa-f]{4})\s*```/gi, '$1')
    : text;

  const normalizedText = preCleanedText.includes('\n\n') && !containsPixEmvPayload(preCleanedText) && !/(\*[^*\n]+\*|^#{1,4}\s+|^>\s*)/m.test(preCleanedText)
    ? formatStructuredPlainText(preCleanedText)
    : preCleanedText.replace(/\r\n/g, '\n');

  const lines = normalizedText.split('\n');

  // Se for mensagem curta de 1 linha sem listas ou cabeçalhos, retorna inline puro
  if (lines.length === 1 && !/^(?:#{1,4}\s+|(?:•|\-|\*)\s+|\d+\.\s+|>\s*)/.test(lines[0].trim())) {
    return <React.Fragment>{renderInlineTokens(lines[0])}</React.Fragment>;
  }

  const mainSectionTitles = new Set([
    'resumo', 'decisões', 'decisoes', 'conclusão', 'conclusao', 'próximos passos',
    'proximos passos', 'objetivo', 'objetivos', 'pauta', 'ata de reunião', 'ata da reunião',
    'introdução', 'introducao', 'contexto', 'observações', 'observacoes', 'pendências',
    'pendencias', 'ações', 'acoes', 'alinhamento', 'alinhada', 'participantes', 'cronograma'
  ]);

  let prevWasEmpty = false;
  let prevWasMainHeading = false;
  const renderedBlocks: React.ReactNode[] = [];

  for (let j = 0; j < lines.length; j++) {
    const line = lines[j];
    const trimmed = line.trim();
    const isLastLine = j === lines.length - 1;

    if (!trimmed) {
      if (prevWasEmpty) continue;
      prevWasEmpty = true;
      const gapClass = prevWasMainHeading ? "h-1.5 select-none" : "h-3 select-none";
      prevWasMainHeading = false;
      renderedBlocks.push(<div key={j} className={gapClass} />);
      continue;
    }

    const wasAfterEmpty = prevWasEmpty;
    prevWasEmpty = false;

    // 0. Bloco de Citação Multi-Linha (> texto) — Agrupa linhas consecutivas sem cortar nem truncar
    const quoteStartMatch = trimmed.match(/^>\s*(.*)$/);
    if (quoteStartMatch) {
      prevWasMainHeading = false;
      const startQuoteIdx = j;
      const rawQuoteLines: string[] = [quoteStartMatch[1]];
      let hasUnclosedHistoricalQuoteSpan =
        /^_?"/.test(quoteStartMatch[1].trim()) && !/"_?\s*$/.test(quoteStartMatch[1].trim());

      while (j + 1 < lines.length) {
        const nextRaw = lines[j + 1];
        const nextTrim = nextRaw.trim();
        const nextQuoteMatch = nextTrim.match(/^>\s*(.*)$/);
        if (nextQuoteMatch) {
          j++;
          rawQuoteLines.push(nextQuoteMatch[1]);
          if (/"_?\s*$/.test(nextQuoteMatch[1].trim())) {
            hasUnclosedHistoricalQuoteSpan = false;
          }
          continue;
        }
        if (hasUnclosedHistoricalQuoteSpan) {
          const hasClosingAhead = lines
            .slice(j + 1, Math.min(lines.length, j + 8))
            .some((candidate) => /"_?\s*$/.test(candidate.trim()));
          if (hasClosingAhead) {
            j++;
            rawQuoteLines.push(nextTrim);
            if (/"_?\s*$/.test(nextTrim)) {
              hasUnclosedHistoricalQuoteSpan = false;
            }
            continue;
          }
          hasUnclosedHistoricalQuoteSpan = false;
        }
        break;
      }

      // Higieniza spans multi-linha históricos do tipo _"... \n\n ..."_ para não sobrar underscore solto
      const cleanedQuoteLines = [...rawQuoteLines];
      const firstNonEmptyIdx = cleanedQuoteLines.findIndex((l) => l.trim().length > 0);
      let lastNonEmptyIdx = -1;
      for (let k = cleanedQuoteLines.length - 1; k >= 0; k--) {
        if (cleanedQuoteLines[k].trim().length > 0) {
          lastNonEmptyIdx = k;
          break;
        }
      }
      if (
        firstNonEmptyIdx !== -1 &&
        lastNonEmptyIdx !== -1 &&
        firstNonEmptyIdx !== lastNonEmptyIdx &&
        /^_"/.test(cleanedQuoteLines[firstNonEmptyIdx].trim()) &&
        /"_$/.test(cleanedQuoteLines[lastNonEmptyIdx].trim())
      ) {
        cleanedQuoteLines[firstNonEmptyIdx] = cleanedQuoteLines[firstNonEmptyIdx].trim().replace(/^_"/, '"');
        cleanedQuoteLines[lastNonEmptyIdx] = cleanedQuoteLines[lastNonEmptyIdx].trim().replace(/"_$/, '"');
      }

      renderedBlocks.push(
        <blockquote
          key={`bq-${startQuoteIdx}`}
          className="border-l-[3px] border-emerald-500/60 dark:border-emerald-400/60 group-[.ai-steering-card]/note:border-violet-500/75 dark:group-[.ai-steering-card]/note:border-violet-400/75 pl-3 pr-2.5 py-2 my-1.5 bg-black/[0.04] dark:bg-white/[0.06] rounded-r-xl leading-[1.52] whitespace-pre-wrap break-words overflow-visible max-w-full"
        >
          {cleanedQuoteLines.map((qLine, qIdx) =>
            qLine.trim() === '' ? (
              <div key={qIdx} className="h-2 select-none" />
            ) : (
              <div key={qIdx} className="italic opacity-95 break-words whitespace-pre-wrap">
                {renderInlineTokens(qLine)}
              </div>
            )
          )}
        </blockquote>
      );
      continue;
    }

    // 1. Detecção de Título Principal ("Parte Grande") ou Subtítulo em Negrito
    const headingMatch = trimmed.match(/^(?:(#{1,4})\s+\**([^*\n]+)\**|\*{1,2}([^*\n]+)\*{1,2})$/);
    if (headingMatch && trimmed.length <= 95) {
      const hashes = headingMatch[1] || '';
      const titleContent = (headingMatch[2] || headingMatch[3] || '').trim();
      const nextTrimmed = j < lines.length - 1 ? lines[j + 1].trim() : null;
      const lowerTitle = titleContent.toLowerCase().replace(/[:.]+$/, '');

      const isMainHeading =
        Boolean(hashes) ||
        nextTrimmed === '' ||
        mainSectionTitles.has(lowerTitle) ||
        (j === 0 && titleContent.split(/\s+/).length <= 3 && titleContent.length <= 28);

      prevWasMainHeading = isMainHeading;

      if (isMainHeading) {
        renderedBlocks.push(
          <div
            key={j}
            className={cn(
              "text-[17px] sm:text-[18px] font-extrabold tracking-tight leading-snug text-inherit",
              j > 0 && !wasAfterEmpty ? "mt-2.5" : "mt-0.5",
              "mb-0.5"
            )}
          >
            {renderInlineTokens(titleContent)}
          </div>
        );
        continue;
      }

      renderedBlocks.push(
        <div
          key={j}
          className={cn(
            "text-[14.5px] sm:text-[15px] font-extrabold tracking-tight leading-snug text-inherit",
            j > 0 && !wasAfterEmpty ? "mt-2" : "mt-0",
            "mb-0.5"
          )}
        >
          {renderInlineTokens(titleContent)}
        </div>
      );
      continue;
    }

    prevWasMainHeading = false;

    // 2. Lista com Marcador (•, -, *)
    const bulletMatch = trimmed.match(/^(?:•|\-|\*)\s+(.+)$/);
    if (bulletMatch) {
      renderedBlocks.push(
        <div key={j} className="flex items-start gap-2 pl-1.5 my-0.5 leading-[1.48]">
          <span className="font-extrabold text-emerald-600 dark:text-emerald-400 group-[.ai-steering-card]/note:text-violet-600 dark:group-[.ai-steering-card]/note:text-violet-400 select-none mt-[1px]">•</span>
          <span className="flex-1 break-words">{renderInlineTokens(bulletMatch[1])}</span>
        </div>
      );
      continue;
    }

    // 3. Lista Numerada (1., 2., ...)
    const numMatch = trimmed.match(/^(\d+)\.\s+(.+)$/);
    if (numMatch) {
      renderedBlocks.push(
        <div key={j} className="flex items-start gap-1.5 pl-1.5 my-0.5 leading-[1.48]">
          <span className="font-extrabold text-emerald-600 dark:text-emerald-400 group-[.ai-steering-card]/note:text-violet-600 dark:group-[.ai-steering-card]/note:text-violet-400 select-none min-w-[16px]">{numMatch[1]}.</span>
          <span className="flex-1 break-words">{renderInlineTokens(numMatch[2])}</span>
        </div>
      );
      continue;
    }

    // 4. Linha de Parágrafo Padrão
    if (isLastLine) {
      renderedBlocks.push(
        <span key={j} className="leading-[1.48] inline break-words">
          {renderInlineTokens(line)}
        </span>
      );
      continue;
    }

    renderedBlocks.push(
      <div key={j} className="leading-[1.48] break-words">
        {renderInlineTokens(line)}
      </div>
    );
  }

  return <React.Fragment>{renderedBlocks}</React.Fragment>;
}

export const formatDisplayPhone = (phoneNum: string | undefined | null): string => {
  let rawPhone: unknown = phoneNum;
  if (typeof rawPhone === 'object' && rawPhone !== null) {
    const obj = rawPhone as Record<string, unknown>;
    rawPhone = obj.phone ?? obj.whatsapp_jid ?? '';
  }
  const phoneStr =
    typeof rawPhone === 'string'
      ? rawPhone.trim()
      : typeof rawPhone === 'number'
        ? String(rawPhone).trim()
        : '';
  if (!phoneStr || phoneStr === 'undefined' || phoneStr === 'null') return '';
  let clean = phoneStr.split('@')[0].replace(/\D/g, '');
  if (clean.startsWith('55') && clean.length >= 12) {
    clean = clean.substring(2);
  }
  if (clean.length === 11) {
    return `(${clean.substring(0, 2)}) ${clean.substring(2, 7)}-${clean.substring(7)}`;
  }
  if (clean.length === 10) {
    return `(${clean.substring(0, 2)}) ${clean.substring(2, 6)}-${clean.substring(6)}`;
  }
  return phoneStr;
};const PORTUGUESE_COMMON_WORDS = new Set([
  'ok', 'vou', 'responder', 'olá', 'ola', 'sim', 'não', 'nao', 'tudo', 'bem', 'bom', 'boa', 'dia', 'tarde', 'noite',
  'por', 'favor', 'obrigado', 'obrigada', 'de', 'do', 'da', 'em', 'um', 'uma', 'os', 'as', 'o', 'a',
  'que', 'se', 'com', 'para', 'como', 'mais', 'mas', 'eu', 'você', 'voce', 'ele', 'ela', 'nós', 'nos', 'eles', 'elas',
  'me', 'te', 'lhe', 'nos', 'se', 'este', 'esta', 'isto', 'esse', 'essa', 'isso', 'aquele', 'aquela', 'aquilo',
  'ir', 'vai', 'vão', 'vamos', 'fui', 'foi', 'fomos', 'foram', 'iria', 'iriam', 'iremos',
  'ter', 'tenho', 'tem', 'temos', 'têm', 'tinha', 'tinham', 'terá', 'terão', 'teria', 'teriam',
  'ser', 'sou', 'é', 'e', 'somos', 'são', 'era', 'eram', 'será', 'serão', 'seria', 'seriam',
  'estar', 'estou', 'está', 'estamos', 'estão', 'estava', 'estavam', 'estará', 'estarão', 'estaria', 'estariam',
  'fazer', 'faço', 'faz', 'fazemos', 'fazem', 'fiz', 'fez', 'fizemos', 'fizeram', 'fará', 'farão', 'faria', 'fariam',
  'dizer', 'digo', 'diz', 'dizemos', 'dizem', 'disse', 'dissemos', 'disseram', 'dirá', 'dirão', 'diria', 'diriam',
  'poder', 'posso', 'pode', 'podemos', 'podem', 'pude', 'pôde', 'puderam', 'poderá', 'poderão', 'poderia', 'poderiam',
  'ver', 'vejo', 'vê', 'vemos', 'vêem', 'vi', 'viu', 'vimos', 'viram', 'verá', 'verão', 'veria', 'veriam',
  'dar', 'dou', 'dá', 'damos', 'dão', 'dei', 'deu', 'demos', 'deram', 'dará', 'darão', 'daria', 'dariam',
  'aqui', 'ali', 'lá', 'onde', 'quando', 'como', 'porque', 'porquê', 'qual', 'quais', 'quem', 'cujo', 'cuja'
]);

export default function ChatDashboard() {
  const navigate = useNavigate();
  const tenantName = (localStorage.getItem('current_tenant_name') || sessionStorage.getItem('current_tenant_name'));
  const currentUserRole = typeof window !== 'undefined' ? (localStorage.getItem('current_user_role') || sessionStorage.getItem('current_user_role')) || 'admin' : 'admin';
  const { isEnabled: isDevLoggerEnabled } = useDevStore();
  // Monitor de agendamentos
  useScheduleMonitor();
  const lastSyncTimeRef = useRef(0);

  // Estados para Filtros (Movido para o topo para evitar erro de inicialização)
  const [searchTerm, setSearchTerm] = useState('');
  const [searchScope, setSearchScope] = useState<SearchScopeType>('all');
  const [dismissedSearchBannerKeys, setDismissedSearchBannerKeys] = useState<Set<string>>(() => new Set());
  const [isLoadingJumpMsg, setIsLoadingJumpMsg] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [selectedLabelId, setSelectedLabelId] = useState<string | null>(null);
  const [filterContextMenu, setFilterContextMenu] = useState<{ type: string, x: number, y: number } | null>(null);
  const [instanceNamesMap, setInstanceNamesMap] = useState<Record<string, string>>({});
  const [instanceColorsMap, setInstanceColorsMap] = useState<Record<string, string>>({});
  const [availableInstancesList, setAvailableInstancesList] = useState<{id: string, display_name: string, color: string, tenant_id?: string}[]>(() => {
    try {
      const tid = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
      if (tid) {
        const cached = localStorage.getItem(`cached_available_instances_${tid}`);
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) {
            return filterInstancesForActiveTenant(parsed, tid);
          }
        }
      }
    } catch (_) {}
    return [];
  });
  const [hasConfirmedZeroInstances, setHasConfirmedZeroInstances] = useState(false);

  const [copiedDoc, setCopiedDoc] = useState(false);
  const [copiedPhone, setCopiedPhone] = useState(false);
  const currentTheme = useChatStore(state => state.theme);
  useEffect(() => {
    const isDark = currentTheme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  }, [currentTheme]);
  const [lifecycleTickNow, setLifecycleTickNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setLifecycleTickNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const [associatedCompaniesOpen, setAssociatedCompaniesOpen] = useState(false);
  const [companyDetailsOpen, setCompanyDetailsOpen] = useState<any | null>(null);
  const [allCompanies, setAllCompanies] = useState<any[]>([]);

  const {  
    contacts, 
    rawInstances,
    activeChatId, 
    evolutionConnected, 
    connectedInstanceName,
    appVersion,
    setActiveChat, 
    sendHumanMessage, 
    shareContactMessage,
    sendPresenceUpdate,
    forwardMessage,
    setBotStatus,
    fetchInitialData,
    fetchTenantConfig,
    subscribeToNewMessages,
    loadHistoricalMessages,
    loadMessagesAroundTimestamp,
    fetchTenantAgents,
    modalReason,
    setModalReason,
    tenantInfo,
    agents,
    updateContactCRM,
    deleteContact,
    isSyncingHistory,
    markAllAsRead,
    toggleUnread,
    togglePinContact,
    toggleFavorite,
    toggleBlockContact,
    sendMediaFromUrl,
    uploadAndSendMedia,
    activeChannelFilter,
    setActiveChannelFilter,
    activeChannelName,
    selectedChannelFilters,
    setSelectedChannelFilters,
    toggleChannelFilter,
    clearChannelFilters,
    isChannelLoading,
    fetchAutomations,
    searchGlobalContacts,
    clearGlobalSearchLoading,
    dismissContactSearchMatchMeta,
    isSearchingGlobally,
    isSearchingMessages,
    filterType,
    setFilterType,
    resolveConversation,
    editHumanMessage,
    deleteHumanMessage,
    instancesStatus,
    setInstanceStatus,
    ticketMode,
    setTicketMode,
    reopenConversation,
    resolveAllConversations,
    undoLastBatchResolve,
    reopenedTicketToast,
    setReopenedTicketToast,
    isOpeningNotificationChat,
    notificationJumpToast,
    setNotificationJumpToast,
    openConversationFromNotification,
    historySyncError,
    setHistorySyncError,
    realtimeStatus,
    tenantLabels,
    fetchTenantLabels,
    globalAiEnabled,
    globalAiAuditInfo,
    toggleGlobalAi
  } = useChatStore(useShallow(state => ({
    contacts: state.contacts,
    rawInstances: state.rawInstances,
    globalAiEnabled: state.globalAiEnabled,
    globalAiAuditInfo: state.globalAiAuditInfo,
    toggleGlobalAi: state.toggleGlobalAi, 
    activeChatId: state.activeChatId, 
    evolutionConnected: state.evolutionConnected, 
    connectedInstanceName: state.connectedInstanceName,
    appVersion: state.appVersion,
    setActiveChat: state.setActiveChat, 
    sendHumanMessage: state.sendHumanMessage, 
    shareContactMessage: state.shareContactMessage,
    sendPresenceUpdate: state.sendPresenceUpdate,
    forwardMessage: state.forwardMessage,
    setBotStatus: state.setBotStatus,
    fetchInitialData: state.fetchInitialData,
    fetchTenantConfig: state.fetchTenantConfig,
    subscribeToNewMessages: state.subscribeToNewMessages,
    realtimeStatus: state.realtimeStatus,
    loadHistoricalMessages: state.loadHistoricalMessages,
    fetchTenantAgents: state.fetchTenantAgents,
    modalReason: state.modalReason,
    setModalReason: state.setModalReason,
    tenantInfo: state.tenantInfo,
    agents: state.agents,
    updateContactCRM: state.updateContactCRM,
    deleteContact: state.deleteContact,
    isSyncingHistory: state.isSyncingHistory,
    markAllAsRead: state.markAllAsRead,
    toggleUnread: state.toggleUnread,
    togglePinContact: state.togglePinContact,
    toggleFavorite: state.toggleFavorite,
    toggleBlockContact: state.toggleBlockContact,
    sendMediaFromUrl: state.sendMediaFromUrl,
    uploadAndSendMedia: state.uploadAndSendMedia,
    activeChannelFilter: state.activeChannelFilter,
    setActiveChannelFilter: state.setActiveChannelFilter,
    activeChannelName: state.activeChannelName,
    selectedChannelFilters: state.selectedChannelFilters,
    setSelectedChannelFilters: state.setSelectedChannelFilters,
    toggleChannelFilter: state.toggleChannelFilter,
    clearChannelFilters: state.clearChannelFilters,
    isChannelLoading: state.isChannelLoading,
    fetchAutomations: state.fetchAutomations,
    searchGlobalContacts: state.searchGlobalContacts,
    clearGlobalSearchLoading: state.clearGlobalSearchLoading,
    dismissContactSearchMatchMeta: state.dismissContactSearchMatchMeta,
    isSearchingGlobally: state.isSearchingGlobally,
    isSearchingMessages: state.isSearchingMessages,
    loadMessagesAroundTimestamp: state.loadMessagesAroundTimestamp,
    filterType: state.filterType,
    setFilterType: state.setFilterType,
    resolveConversation: state.resolveConversation,
    editHumanMessage: state.editHumanMessage,
    deleteHumanMessage: state.deleteHumanMessage,
    instancesStatus: state.instancesStatus,
    setInstanceStatus: state.setInstanceStatus,
    ticketMode: state.ticketMode,
    setTicketMode: state.setTicketMode,
    reopenConversation: state.reopenConversation,
    resolveAllConversations: state.resolveAllConversations,
    undoLastBatchResolve: state.undoLastBatchResolve,
    reopenedTicketToast: state.reopenedTicketToast,
    setReopenedTicketToast: state.setReopenedTicketToast,
    isOpeningNotificationChat: state.isOpeningNotificationChat,
    notificationJumpToast: state.notificationJumpToast,
    setNotificationJumpToast: state.setNotificationJumpToast,
    openConversationFromNotification: state.openConversationFromNotification,
    historySyncError: state.historySyncError,
    setHistorySyncError: state.setHistorySyncError,
    tenantLabels: state.tenantLabels,
    fetchTenantLabels: state.fetchTenantLabels,
  })));

  const currentTenantId = tenantInfo?.id || (typeof window !== 'undefined' ? (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')) : null);
  const [isScheduleMessageModalOpen, setIsScheduleMessageModalOpen] = useState(false);
  const [editingScheduledMessage, setEditingScheduledMessage] = useState<ScheduledMessageRow | null>(null);
  const tenantInstances = React.useMemo(() => {
    return filterInstancesForActiveTenant(availableInstancesList, currentTenantId, tenantInfo?.evolution_api_instance);
  }, [availableInstancesList, currentTenantId, tenantInfo?.evolution_api_instance]);
  const validTenantInstanceTokens = React.useMemo(() => {
    const sourceInstances = (rawInstances && rawInstances.length > 0) ? rawInstances : tenantInstances;
    return buildTenantInstanceTokenSet(sourceInstances as any[]);
  }, [rawInstances, tenantInstances]);
  const hasMultipleInstances = tenantInstances.length > 1;

  useEffect(() => {
    const fetchCompanies = async () => {
      const tenantId = tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
      if (!tenantId) return;
      try {
        const { supabase } = await import('../services/supabase');
        // 1. Fetch explicit companies with document_type = 'cnpj' OR fantasy_name OR document_number
        const { data: explicitCompanies } = await supabase
          .from('contacts')
          .select('id, tenant_id, name, custom_name, fantasy_name, document_number, document_type, tags, company_ids, phone')
          .eq('tenant_id', tenantId)
          .or('document_type.eq.cnpj,fantasy_name.neq.,document_number.neq.');

        // 2. Fetch all contacts that have company_ids defined to find referenced company IDs
        const { data: contactsWithCompanies } = await supabase
          .from('contacts')
          .select('company_ids')
          .eq('tenant_id', tenantId)
          .not('company_ids', 'is', null)
          .neq('company_ids', '{}');

        const referencedIds = new Set<string>();
        if (contactsWithCompanies) {
          contactsWithCompanies.forEach(c => {
            if (Array.isArray(c.company_ids)) {
              c.company_ids.forEach((id: string) => {
                if (id) referencedIds.add(id);
              });
            }
          });
        }

        let allMergedCompanies = explicitCompanies || [];
        if (referencedIds.size > 0) {
          const explicitIds = new Set(allMergedCompanies.map(c => c.id));
          const idsToFetch = Array.from(referencedIds).filter(id => !explicitIds.has(id));
          
          if (idsToFetch.length > 0) {
            const { data: linkedCompanies } = await supabase
              .from('contacts')
              .select('id, tenant_id, name, custom_name, fantasy_name, document_number, document_type, tags, company_ids, phone')
              .eq('tenant_id', tenantId)
              .in('id', idsToFetch);
              
            if (linkedCompanies) {
              allMergedCompanies = [...allMergedCompanies, ...linkedCompanies];
            }
          }
        }

        setAllCompanies(allMergedCompanies);
      } catch (e) {
        console.warn('[ChatDashboard] Erro ao buscar empresas vinculadas:', e);
      }
    };
    fetchCompanies();
    const handleRemoteContactUpdated = () => {
      fetchCompanies();
    };
    window.addEventListener('xpoint-remote-contact-updated', handleRemoteContactUpdated);
    return () => {
      window.removeEventListener('xpoint-remote-contact-updated', handleRemoteContactUpdated);
    };
  }, [tenantInfo?.id]);

  const [editingMessage, setEditingMessage] = useState<{ id: string, text: string } | null>(null);
  const [messageToDelete, setMessageToDelete] = useState<string | null>(null);
  const [resolvingTicketContactId, setResolvingTicketContactId] = useState<string | null>(null);
  const [isCreateInboxModalOpen, setIsCreateInboxModalOpen] = useState(false);
  const [isAttachmentMenuOpen, setIsAttachmentMenuOpen] = useState(false);
  const [isShareContactModalOpen, setIsShareContactModalOpen] = useState(false);
  const [contactShareSearch, setContactShareSearch] = useState('');
  const [selectedContactToShare, setSelectedContactToShare] = useState<any>(null);
  const [isSendingContact, setIsSendingContact] = useState(false);
  const contactShareInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isShareContactModalOpen) {
      const timer = setTimeout(() => {
        contactShareInputRef.current?.focus();
      }, 120);
      return () => clearTimeout(timer);
    }
  }, [isShareContactModalOpen]);

  const filteredShareContacts = useMemo(() => {
    if (!contacts || contacts.length === 0) return [];
    
    // Contato da conversa atual para evitar compartilhar o contato com ele mesmo
    const currentChat = contacts.find(c => c.id === activeChatId);
    const currentActivePhone = (currentChat?.phone || '').replace(/\D/g, '');
    const currentActiveId = activeChatId;

    const search = contactShareSearch.toLowerCase().trim().replace(/[\s\-\(\)]/g, '');
    const searchRaw = contactShareSearch.toLowerCase().trim();

    const phoneMap = new Set<string>();
    const result: typeof contacts = [];

    for (const c of contacts) {
      if (!c.phone) continue;
      const cleanPhone = (c.phone || '').replace(/\D/g, '');
      if (!cleanPhone) continue;

      // Evita o próprio contato ativo da conversa
      if (c.id === currentActiveId || (currentActivePhone && cleanPhone === currentActivePhone)) {
        continue;
      }

      // Deduplicação por telefone para visualização limpa e ágil
      if (phoneMap.has(cleanPhone)) continue;

      if (searchRaw) {
        const name = (c.custom_name || c.name || c.push_name || '').toLowerCase();
        const rawPhone = (c.phone || '').toLowerCase();
        const fantasy = (c.fantasy_name || '').toLowerCase();
        const matchesName = name.includes(searchRaw) || fantasy.includes(searchRaw);
        const matchesPhone = cleanPhone.includes(search) || rawPhone.includes(searchRaw);
        if (!matchesName && !matchesPhone) continue;
      }

      phoneMap.add(cleanPhone);
      result.push(c);
    }

    return result.sort((a, b) => {
      const nameA = (a.custom_name || a.name || a.push_name || a.phone || '').toLowerCase();
      const nameB = (b.custom_name || b.name || b.push_name || b.phone || '').toLowerCase();
      return nameA.localeCompare(nameB, 'pt-BR');
    });
  }, [contacts, contactShareSearch, activeChatId]);

  const activeTicket = useChatStore(s => s.activeTicket);

  const calculateFinalStats = async (contactId: string, customTicket?: any) => {
    let activeTicket = customTicket;
    if (!activeTicket) {
      const realContactId = contactId.includes('_') ? contactId.split('_')[0] : contactId;
      const { data: dbTicket } = await supabase
        .from('chat_tickets')
        .select('*')
        .eq('contact_id', realContactId)
        .eq('status', 'open')
        .order('opened_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      activeTicket = dbTicket;
    }
    if (!activeTicket) return {};

    const contact = contacts.find(c => c.id === contactId);
    if (!contact || !contact.conv_id) return {};
    
    try {
      const { data: msgs } = await supabase
        .from('messages')
        .select('text_content, sender_type, timestamp, raw_payload')
        .eq('conversation_id', (contact.conv_id && /^[0-9a-f-]{36}$/i.test(contact.conv_id)) ? contact.conv_id : '00000000-0000-0000-0000-000000000000')
        .gte('timestamp', activeTicket.opened_at);

      if (!msgs || msgs.length === 0) {
        return { total_messages: 0, total_human_messages: 0, operators: [] };
      }

      const humanMessages = msgs.filter(m => {
        const text = m.text_content || '';
        const match = text.match(/^\*([^*:]+):\*/);
        return m.sender_type === 'human' || !!match;
      });
      const stats: Record<string, number> = {};
      let totalHuman = 0;

      humanMessages.forEach(m => {
        const text = m.text_content || '';
        const match = text.match(/^\*([^*:]+):\*/);
        if (match) {
          const name = match[1].trim();
          stats[name] = (stats[name] || 0) + 1;
          totalHuman++;
        } else {
          const fallbackName = m.raw_payload?.agent_name || 'Agente';
          stats[fallbackName] = (stats[fallbackName] || 0) + 1;
          totalHuman++;
        }
      });

      const operators = Object.entries(stats).map(([name, count]) => ({
        name,
        count,
        percentage: totalHuman > 0 ? Math.round((count / totalHuman) * 100) : 0
      })).sort((a, b) => b.count - a.count);

      return {
        total_messages: msgs.length,
        total_human_messages: totalHuman,
        operators
      };
    } catch (e) {
      console.error('Erro ao calcular estatísticas finais do ticket:', e);
      return {};
    }
  };

  // Garante que o chat ativo seja marcado como lido automaticamente ao ser aberto ou ao receber novas mensagens apenas se a tela/aba estiver com foco
  const activeContactUnread = useChatStore(state => {
    if (!state.activeChatId) return 0;
    const c = state.contacts.find(x => x.id === state.activeChatId || x.conv_id === state.activeChatId);
    return c && !c.isManuallyUnread ? Number(c.unread || 0) : 0;
  });
  useEffect(() => {
    if (activeChatId && activeContactUnread > 0) {
      if (typeof document !== 'undefined' && document.hasFocus()) {
        useChatStore.getState().markAsRead(activeChatId);
      }
    }
  }, [activeChatId, activeContactUnread]);

  // Listener para marcar como lido quando o usuário retorna à aba ou foca a janela
  useEffect(() => {
    const handleFocusOrVisibility = () => {
      if (typeof document !== 'undefined' && document.hasFocus()) {
        const state = useChatStore.getState();
        if (state.activeChatId) {
          const activeContact = state.contacts.find(c => c.id === state.activeChatId);
          if (activeContact && Number(activeContact.unread || 0) > 0 && !activeContact.isManuallyUnread) {
            state.markAsRead(state.activeChatId);
          }
        }
      }
    };

    window.addEventListener('focus', handleFocusOrVisibility);
    document.addEventListener('visibilitychange', handleFocusOrVisibility);

    return () => {
      window.removeEventListener('focus', handleFocusOrVisibility);
      document.removeEventListener('visibilitychange', handleFocusOrVisibility);
    };
  }, []);

  // Dispara a busca global no Supabase respeitando o escopo selecionado (Tudo, Contato, Empresa ou Mensagens)
  useEffect(() => {
    const trimmed = searchTerm.trim();
    if (!trimmed || normalizeSearchText(trimmed).length < 2) {
      clearGlobalSearchLoading();
      if (!trimmed) {
        setDismissedSearchBannerKeys((prev) => (prev.size > 0 ? new Set() : prev));
      }
      return;
    }

    const delayMs = searchScope === 'messages' ? 420 : 250;
    const timer = setTimeout(() => {
      let companyIdsHint: string[] | undefined;
      if ((searchScope === 'company' || searchScope === 'all') && Array.isArray(allCompanies) && allCompanies.length > 0) {
        const norm = normalizeSearchText(trimmed);
        const digits = extractSearchDigits(trimmed);
        const matchedIds: string[] = [];
        for (const comp of allCompanies) {
          if (!comp?.id) continue;
          const matchComp =
            normalizeSearchText(comp.fantasy_name).includes(norm) ||
            normalizeSearchText(comp.custom_name).includes(norm) ||
            normalizeSearchText(comp.name).includes(norm) ||
            normalizeSearchText(comp.document_number).includes(norm) ||
            (digits.length >= 3 && extractSearchDigits(comp.document_number).includes(digits));
          if (matchComp) {
            matchedIds.push(comp.id);
            if (matchedIds.length >= 30) break;
          }
        }
        if (matchedIds.length > 0) companyIdsHint = matchedIds;
      }

      searchGlobalContacts(trimmed, searchScope, companyIdsHint ? { companyIdsHint } : undefined);
    }, delayMs);

    return () => clearTimeout(timer);
  }, [searchTerm, searchScope, allCompanies, activeChannelFilter, selectedChannelFilters, searchGlobalContacts, clearGlobalSearchLoading]);

  // Ao alternar de conversa com a busca vazia/limpa (< 2 caracteres), garante limpeza imediata de qualquer metadado residual
  // (NUNCA reseta dismissedSearchBannerKeys ao trocar de conversa para impedir que o banner ressuscite!)
  useEffect(() => {
    const trimmed = searchTerm.trim();
    if (!trimmed || normalizeSearchText(trimmed).length < 2) {
      clearGlobalSearchLoading();
    }
  }, [activeChatId, searchTerm, clearGlobalSearchLoading]);

  // Limpa o termo de pesquisa (input e filtro) sempre que a caixa comercial/instância (activeChannelFilter) ou o tipo de filtro (filterType) for alterado
  useEffect(() => {
    setSearchTerm('');
    clearGlobalSearchLoading();
  }, [activeChannelFilter, filterType, clearGlobalSearchLoading]);

  // Higienização Reativa de Filtros de Canais entre Empresas/Tenants
  useEffect(() => {
    if (!tenantInstances || tenantInstances.length === 0) return;

    const validIds = new Set([
      ...tenantInstances.map((i: any) => i.id),
      ...availableInstancesList.map((i: any) => i.id)
    ]);

    const store = useChatStore.getState();
    const currentActive = store.activeChannelFilter;
    const currentSelected = store.selectedChannelFilters || [];

    const isCurrentActiveOrphan = Boolean(
      currentActive && 
      currentActive !== 'all' && 
      !validIds.has(currentActive) && 
      !tenantInstances.some((i: any) => i.display_name === currentActive)
    );
    const hasOrphanSelected = currentSelected.length > 0 && currentSelected.some(id => !validIds.has(id));

    if (isCurrentActiveOrphan || hasOrphanSelected) {
      console.debug('[ChatDashboard] Filtro de caixa órfão de outra empresa detectado! Higienizando filtros...', {
        currentActive,
        currentSelected,
        validIds: Array.from(validIds)
      });
      store.clearChannelFilters();
    }
  }, [tenantInfo?.id, tenantInstances, availableInstancesList]);
  
  const [chatMode, setChatMode] = useState<'chat' | 'internal_note' | 'ai_steering'>('chat');
  const chatModeRef = useRef<'chat' | 'internal_note' | 'ai_steering'>(chatMode);
  chatModeRef.current = chatMode;
  
  // Typing indicator refs and handlers
  const typingTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastPresenceSentRef = useRef<number>(0);
  const activeJidRef = useRef<string | null>(null);

  const handleUserTyping = (currentVal: string) => {
    if (!activeChatId || chatMode !== 'chat') return;

    const activeChat = contacts.find(c => c.id === activeChatId);
    if (!activeChat) return;

    const targetJid = activeChat.whatsapp_jid || (activeChat.phone + '@s.whatsapp.net');
    const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
    if (!properTargetInstance) return;

    activeJidRef.current = targetJid;

    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
    }

    if (!currentVal.trim()) {
      sendPresenceUpdate(activeChatId, 'paused', properTargetInstance).catch(() => {});
      lastPresenceSentRef.current = 0;
      return;
    }

    const now = Date.now();
    if (now - lastPresenceSentRef.current > 10000) {
      lastPresenceSentRef.current = now;
      sendPresenceUpdate(activeChatId, 'composing', properTargetInstance).catch(() => {});
    }

    typingTimeoutRef.current = setTimeout(() => {
      if (activeChatId) {
        sendPresenceUpdate(activeChatId, 'paused', properTargetInstance).catch(() => {});
      }
      lastPresenceSentRef.current = 0;
    }, 4000);
  };

  useEffect(() => {
    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
    }
    if (activeJidRef.current && activeChatId) {
      const prevContact = contacts.find(c => (c.whatsapp_jid || (c.phone + '@s.whatsapp.net')) === activeJidRef.current);
      if (prevContact) {
        const properTargetInstance = getStrictInstance(prevContact) || activeChannelFilter || connectedInstanceName;
        if (properTargetInstance) {
          sendPresenceUpdate(prevContact.id, 'paused', properTargetInstance).catch(() => {});
        }
      }
    }
    lastPresenceSentRef.current = 0;
  }, [activeChatId]);

  const [isTaskMode, setIsTaskMode] = useState(false);
  const [taskAssignedTo, setTaskAssignedTo] = useState<string | null>(null);
  const [checklistDraft, setChecklistDraft] = useState<string[]>([]);
  const [notePreviewMode, setNotePreviewMode] = useState(false);
  const [whatsappPreviewMode, setWhatsappPreviewMode] = useState(false);
  const [noteAttachedFile, setNoteAttachedFile] = useState<File | null>(null);
  const [noteAttachedPreview, setNoteAttachedPreview] = useState<string | null>(null);
  const [noteAttachedType, setNoteAttachedType] = useState<'image' | 'video' | 'audio' | 'document' | null>(null);
  const [showTemplatesDropdown, setShowTemplatesDropdown] = useState(false);

  // Bandeja Multimodal 100% Desacoplada exclusiva para Conversar com IA (Slot de Voz + Grade de Prints/Fotos/Vídeos/Docs + Curadoria RAG Contínua)
  const [steeringShelf, setSteeringShelf] = useState<DecoupledSteeringShelfState>(() =>
    createDecoupledSteeringShelfState()
  );
  const steeringShelfRef = useRef<DecoupledSteeringShelfState>(steeringShelf);
  steeringShelfRef.current = steeringShelf;
  const [autoLearnRag, setAutoLearnRag] = useState<boolean>(true);
  const [audioReusePolicy, setAudioReusePolicy] = useState<SteeringAudioReusePolicy>('auto');
  const steeringFileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      clearAllSteeringShelfItems(steeringShelfRef.current);
    };
  }, []);

  // Estado Multimodal de Conversar com IA (Orientar Atendimento: Texto + Imagem + Áudio -> Correção de Rota, RAG, Lançar Pedido, Retomar Atendimento)
  const [isCrmCopilotThinking, setIsCrmCopilotThinking] = useState(false);
  const [isRecordingCrmNoteAudio, setIsRecordingCrmNoteAudio] = useState(false);
  const [crmNoteRecordingSeconds, setCrmNoteRecordingSeconds] = useState(0);
  const crmNoteMediaRecorderRef = useRef<MediaRecorder | null>(null);
  const crmNoteAudioChunksRef = useRef<Blob[]>([]);
  const crmNoteRecordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoLabelsSyncedTenantsRef = useRef<Set<string>>(new Set());

  // Sincroniza automaticamente etiquetas inteligentes (Super Cliente, Quantidade de Pedidos, VIP, Alto Ticket, Delivery/Retirada) para os contatos da empresa ativa
  useEffect(() => {
    const tid = tenantInfo?.id;
    if (!tid || autoLabelsSyncedTenantsRef.current.has(tid)) return;
    autoLabelsSyncedTenantsRef.current.add(tid);

    const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`${ENGINE_URL}/api/v1/contacts/auto-labels/sync`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-tenant-id': tid
          },
          body: JSON.stringify({ tenantId: tid, limit: 500 })
        });
        if (res.ok) {
          const data = await res.json();
          if (Number(data?.updated || 0) > 0) {
            await useChatStore.getState().fetchTenantLabels();
            await useChatStore.getState().fetchInitialData();
          }
        }
      } catch {
        // Silencioso se motor offline no boot
      }
    }, 2500);
    return () => clearTimeout(timer);
  }, [tenantInfo?.id]);

  const clearNoteAttachment = useCallback(() => {
    setNoteAttachedPreview((prev) => {
      revokeObjectPreviewUrl(prev);
      return null;
    });
    setNoteAttachedFile(null);
    setNoteAttachedType(null);
  }, []);

  const attachFileToNoteOrSteering = useCallback((file: File, explicitType?: 'image' | 'video' | 'audio' | 'document') => {
    const resolvedType = explicitType || resolveMediaTypeFromFile(file);
    setNoteAttachedFile(file);
    setNoteAttachedType(resolvedType);
    setNoteAttachedPreview((prev) => createObjectPreviewUrl(file, prev) || 'attached');
  }, []);

  const clearSteeringShelf = useCallback(() => {
    setSteeringShelf((prev) => clearAllSteeringShelfItems(prev));
  }, []);

  const handleClearSteeringVoiceTrack = useCallback(() => {
    setSteeringShelf((prev) => clearSteeringShelfVoiceTrack(prev));
  }, []);

  const handleRemoveSteeringVisualItem = useCallback((itemId: string) => {
    setSteeringShelf((prev) => removeSteeringShelfVisualItem(prev, itemId));
  }, []);

  const handleAddSteeringFiles = useCallback(
    (files: File[] | FileList, explicitMediaType?: 'image' | 'video' | 'audio' | 'document') => {
      const list = Array.from(files || []).filter(Boolean);
      if (list.length === 0) return;
      let overflowed = 0;
      setSteeringShelf((prev) => {
        const outcome = appendSteeringShelfVisualFiles(prev, list, {
          maxAttachments: MAX_AI_STEERING_ATTACHMENTS,
          explicitMediaType: explicitMediaType || ''
        });
        overflowed = outcome.skippedOverflowCount;
        return outcome.nextState;
      });
      if (overflowed > 0) {
        window.dispatchEvent(
          new CustomEvent('toast', {
            detail: {
              message: `Limite de ${MAX_AI_STEERING_ATTACHMENTS} anexos por orientação atingido (${overflowed} arquivo(s) extra(s) ignorado(s)).`,
              type: 'warning'
            }
          })
        );
      }
    },
    []
  );

  const handleSteeringFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const pickedFiles = inputEl.files ? Array.from(inputEl.files) : [];
    if (pickedFiles.length > 0) {
      handleAddSteeringFiles(pickedFiles);
    }
    if (inputEl) inputEl.value = '';
    if (steeringFileInputRef.current) steeringFileInputRef.current.value = '';
  };

  const startCrmNoteVoiceRecording = async () => {
    if (isRecordingCrmNoteAudio) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : 'audio/mp4';
      const recorder = new MediaRecorder(stream, { mimeType: preferredMime });
      crmNoteAudioChunksRef.current = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          crmNoteAudioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (crmNoteRecordingTimerRef.current) {
          clearInterval(crmNoteRecordingTimerRef.current);
          crmNoteRecordingTimerRef.current = null;
        }
        setIsRecordingCrmNoteAudio(false);
        const chunks = crmNoteAudioChunksRef.current;
        if (!chunks || chunks.length === 0) return;
        const cleanAudioMime = preferredMime.split(';')[0].trim() || 'audio/webm';
        const blob = new Blob(chunks, { type: cleanAudioMime });
        const ext = cleanAudioMime.includes('mp4') ? 'm4a' : 'webm';
        const audioFile = new File([blob], `audio_crm_${Date.now()}.${ext}`, { type: cleanAudioMime });
        if (chatModeRef.current === 'ai_steering') {
          setSteeringShelf((prev) => setSteeringShelfVoiceTrack(prev, audioFile));
        } else {
          setNoteAttachedFile(audioFile);
          setNoteAttachedType('audio');
          setNoteAttachedPreview((prev) => createObjectPreviewUrl(audioFile, prev) || 'attached');
        }
      };

      crmNoteMediaRecorderRef.current = recorder;
      setCrmNoteRecordingSeconds(0);
      setIsRecordingCrmNoteAudio(true);
      recorder.start();
      crmNoteRecordingTimerRef.current = setInterval(() => {
        setCrmNoteRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch (err) {
      console.error('[CrmCopilotAudio] Erro ao acessar microfone:', err);
      window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Permita o acesso ao microfone no navegador para gravar áudio na Anotação CRM.', type: 'warning' } }));
    }
  };

  const stopCrmNoteVoiceRecording = (cancel = false) => {
    if (cancel) {
      crmNoteAudioChunksRef.current = [];
    }
    if (crmNoteMediaRecorderRef.current && crmNoteMediaRecorderRef.current.state !== 'inactive') {
      crmNoteMediaRecorderRef.current.stop();
    } else {
      if (crmNoteRecordingTimerRef.current) {
        clearInterval(crmNoteRecordingTimerRef.current);
        crmNoteRecordingTimerRef.current = null;
      }
      setIsRecordingCrmNoteAudio(false);
    }
  };

  // Estados para Agendamento na Nota Interna e Alarme
  const [scheduleNote, setScheduleNote] = useState(false);
  const [scheduleNoteTitle, setScheduleNoteTitle] = useState('');
  const [scheduleNoteDate, setScheduleNoteDate] = useState('');
  const [scheduleNoteTime, setScheduleNoteTime] = useState('');
  const [activeAlarmAppointment, setActiveAlarmAppointment] = useState<any | null>(null);
  const [hasPlayedAlarmSound, setHasPlayedAlarmSound] = useState(false);
  const dismissedAlarmsRef = useRef<Set<string>>(new Set());

  // Monitor de Alarmes Ativos em tempo real
  useEffect(() => {
    const interval = setInterval(() => {
      const appointments = useChatStore.getState().appointments;
      if (!appointments || appointments.length === 0) return;
      
      const now = new Date().getTime();
      
      // Procurar algum agendamento ativo que venceu nos últimos 10 minutos
      const activeAlarm = appointments.find(appt => {
        if (appt.status !== 'scheduled') return false;
        if (dismissedAlarmsRef.current.has(appt.id)) return false;
        
        const startTime = new Date(appt.start_time).getTime();
        // Disparar se a hora atual for maior ou igual ao início E não tiver passado de 10 minutos (limite razoável)
        return now >= startTime && (now - startTime) <= 10 * 60 * 1000;
      });
      
      if (activeAlarm) {
        setActiveAlarmAppointment(activeAlarm);
      }
    }, 5000); // Checa a cada 5 segundos para precisão premium

    return () => clearInterval(interval);
  }, []);

  // Efeito para reproduzir som de alarme premium
  useEffect(() => {
    if (activeAlarmAppointment && !hasPlayedAlarmSound) {
      const prof = getPersonalSoundProfile();
      if (prof.master_sound_enabled) {
        playNotificationSound('urgent_beacon', prof.volume_gain);
      }
      setHasPlayedAlarmSound(true);
    }
  }, [activeAlarmAppointment, hasPlayedAlarmSound]);

  const handleDismissAlarm = (apptId: string) => {
    dismissedAlarmsRef.current.add(apptId);
    setActiveAlarmAppointment(null);
    setHasPlayedAlarmSound(false);
  };

  const handleCompleteAlarmAppointment = async (apptId: string, updatedChecklist?: any[]) => {
    try {
      const payload: any = { status: 'completed' };
      if (updatedChecklist) {
        payload.checklist_items = updatedChecklist;
      }
      await useChatStore.getState().updateAppointment(apptId, payload);
      dismissedAlarmsRef.current.add(apptId);
      setActiveAlarmAppointment(null);
      setHasPlayedAlarmSound(false);
    } catch (e) {
      console.error("Erro ao concluir compromisso pelo alarme:", e);
    }
  };

  // Estados para o Modal Premium de Atribuição de Implantação Completa CRM
  const [showRecordingModal, setShowRecordingModal] = useState(false);
  const [showPauseMenu, setShowPauseMenu] = useState(false);
  const [showHeaderToolsMenu, setShowHeaderToolsMenu] = useState(false);
  const [showContactMetaMenu, setShowContactMetaMenu] = useState(false);

  // Regra Global: Cardápio 30d e Sincronização de Cardápio só aparecem se existir Link do Cardápio Digital salvo nas Variáveis Globais
  const configuredMenuLink = String(tenantInfo?.settings?.link_cardapio || '').trim();
  const hasGlobalMenuLink = configuredMenuLink.length > 0;
  
  // Refs para cliques fora dos submenus do cabeçalho
  const pauseMenuRef = useRef<HTMLDivElement>(null);
  const headerToolsMenuRef = useRef<HTMLDivElement>(null);
  const contactMetaMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (pauseMenuRef.current && !pauseMenuRef.current.contains(target)) {
        setShowPauseMenu(false);
      }
      if (headerToolsMenuRef.current && !headerToolsMenuRef.current.contains(target)) {
        setShowHeaderToolsMenu(false);
      }
      if (contactMetaMenuRef.current && !contactMetaMenuRef.current.contains(target)) {
        setShowContactMetaMenu(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    setShowHeaderToolsMenu(false);
    setShowContactMetaMenu(false);
    setShowPauseMenu(false);
  }, [activeChatId]);

  const [showImplantacaoModal, setShowImplantacaoModal] = useState(false);
  const [implantacaoSelectedAgent, setImplantacaoSelectedAgent] = useState<string | null>(null);

  const [showLog48Modal, setShowLog48Modal] = useState<string | null>(null);
  const [monitoringLogs, setMonitoringLogs] = useState<any[]>([]);
  const [loadingMonitoringLogs, setLoadingMonitoringLogs] = useState(false);

  const fetchMonitoringLogs = async (instanceId: string) => {
    setLoadingMonitoringLogs(true);
    try {
      const { data, error } = await supabase
        .from('wa_instance_monitoring_logs')
        .select('*')
        .eq('instance_id', instanceId)
        .order('created_at', { ascending: false });

      if (error) throw error;
      setMonitoringLogs(data || []);
    } catch (err) {
      console.error('Error fetching monitoring logs:', err);
    } finally {
      setLoadingMonitoringLogs(false);
    }
  };

  const handleOpenLog48 = (instanceId: string) => {
    setShowLog48Modal(instanceId);
    fetchMonitoringLogs(instanceId);
  };

  const [reconnectingStatus, setReconnectingStatus] = useState<Record<string, boolean>>({});

  const handleQuickReconnect = async (instanceId: string) => {
    if (reconnectingStatus[instanceId]) return;
    setReconnectingStatus(prev => ({ ...prev, [instanceId]: true }));
    try {
      const tenantId = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
      if (!tenantId) {
        alert('Tenant ID não encontrado.');
        return;
      }
      
      const { data: instData } = await supabase
        .from('whatsapp_instances')
        .select('api_key')
        .eq('id', instanceId)
        .single();
      
      const apiKey = instData?.api_key || '';
      const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';
      
      const res = await fetch(`${ENGINE_URL}/api/v1/instances/${instanceId}/reconnect`, {
        method: 'POST',
        headers: {
          'x-tenant-id': tenantId,
          'apikey': apiKey
        }
      });
      
      if (!res.ok) {
        throw new Error('Falha na resposta do servidor.');
      }
      
      const data = await res.json();
      alert(data.message || 'Tentativa de reconexão disparada com sucesso!');
    } catch (err: any) {
      console.error('Erro ao solicitar reconexão:', err);
      alert('Erro ao solicitar reconexão da instância.');
    } finally {
      setReconnectingStatus(prev => ({ ...prev, [instanceId]: false }));
    }
  };

  const handleRefreshLogs = () => {
    if (showLog48Modal) {
      fetchMonitoringLogs(showLog48Modal);
    }
  };

  // Estados locais independentes para o Modal de Edição de Notas/Tarefas CRM
  const [editingNote, setEditingNote] = useState<any | null>(null);
  const [editNoteText, setEditNoteText] = useState('');
  const [editNoteChecklist, setEditNoteChecklist] = useState<any[]>([]);
  const [selectedContactForTasks, setSelectedContactForTasks] = useState<any | null>(null);
  const [editNoteAssignedTo, setEditNoteAssignedTo] = useState<string | null>(null);
  const [editNoteIsTask, setEditNoteIsTask] = useState(false);
  const [editNotePreviewMode, setEditNotePreviewMode] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  // Expor e expirar o método openEditNoteModal globalmente para a bolha MessageBubble
  useEffect(() => {
    (window as any).openEditNoteModal = (note: any) => {
      setEditingNote(note);
    };
    return () => {
      delete (window as any).openEditNoteModal;
    };
  }, []);

  // Estado do menu suspenso (Dropdown) de tarefas do operador
  const [isTasksDropdownOpen, setIsTasksDropdownOpen] = useState(false);

  // Descobrir operador conectado para controle de tarefas acumuladas (CRM)
  const currentUserEmail = typeof window !== 'undefined' ? (localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email')) : null;
  const currentAgent = agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail?.toLowerCase());

  // Estado local para tarefas CRM ativas globais (independente de caixas)
  const [globalActiveTasks, setGlobalActiveTasks] = useState<any[]>([]);

  // Lógica computada para obter apenas as tarefas do atendente conectado a partir de globalActiveTasks
  const myActiveTasks = React.useMemo(() => {
    if (!currentAgent) return [];
    return globalActiveTasks.filter(t => 
      t.assignedTo === currentAgent.id || 
      t.assignedTo === currentAgent.user_id
    );
  }, [globalActiveTasks, currentAgent]);

  // Índices em memória O(1) para evitar varreduras O(N*M) na lista lateral e ao clicar em Resolver
  const tasksByContactIdMap = React.useMemo(() => {
    const map = new Map<string, any[]>();
    for (const t of globalActiveTasks) {
      const cleanId = t.contactId && typeof t.contactId === 'string' && t.contactId.includes('_')
        ? t.contactId.split('_')[0]
        : t.contactId;
      if (!cleanId) continue;
      const arr = map.get(cleanId);
      if (arr) arr.push(t);
      else map.set(cleanId, [t]);
    }
    return map;
  }, [globalActiveTasks]);

  const myTaskContactIdsSet = React.useMemo(() => {
    const setIds = new Set<string>();
    for (const t of myActiveTasks) {
      if (t.contactId) setIds.add(t.contactId);
    }
    return setIds;
  }, [myActiveTasks]);

  const agentsByIdMap = React.useMemo(() => {
    const map = new Map<string, any>();
    for (const a of agents) {
      if (a?.id) map.set(a.id, a);
    }
    return map;
  }, [agents]);

  const companiesLookup = React.useMemo(() => {
    const byId = new Map<string, any>();
    const byDoc = new Map<string, any>();
    const byPhoneLast8 = new Map<string, any>();
    for (const comp of allCompanies) {
      if (!comp?.id) continue;
      byId.set(comp.id, comp);
      const cleanDoc = comp.document_number ? String(comp.document_number).replace(/\D/g, '') : '';
      if (cleanDoc && !byDoc.has(cleanDoc)) byDoc.set(cleanDoc, comp);
      const cleanPhone = comp.phone ? String(comp.phone).replace(/\D/g, '').slice(-8) : '';
      if (cleanPhone && !byPhoneLast8.has(cleanPhone)) byPhoneLast8.set(cleanPhone, comp);
    }
    return { byId, byDoc, byPhoneLast8 };
  }, [allCompanies]);

  const resolveLinkedCompaniesFast = React.useCallback((contact: any) => {
    if (!contact) return [];
    let linked = (Array.isArray(contact.company_ids) ? contact.company_ids : [])
      .map((id: string) => companiesLookup.byId.get(id))
      .filter(Boolean);
    if (linked.length === 0 && (contact.document_number || contact.phone)) {
      const cleanDoc = contact.document_number ? String(contact.document_number).replace(/\D/g, '') : '';
      const cleanPhone = contact.phone ? String(contact.phone).replace(/\D/g, '').slice(-8) : '';
      const byDocMatch = cleanDoc ? companiesLookup.byDoc.get(cleanDoc) : null;
      const matched = (byDocMatch && byDocMatch.id !== contact.id)
        ? byDocMatch
        : (cleanPhone ? companiesLookup.byPhoneLast8.get(cleanPhone) : null);
      if (matched && matched.id !== contact.id) linked = [matched];
    }
    return linked;
  }, [companiesLookup]);

  // Função para buscar do Supabase todas as tarefas ativas do operador logado
  const fetchGlobalActiveTasks = React.useCallback(async () => {
    if (!currentAgent) return;
    try {
      const tenantId = tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
      if (!tenantId) return;

      const { data: notes, error } = await supabase
        .from('contact_notes')
        .select(`
          id,
          content,
          created_at,
          contact_id,
          assigned_to,
          created_by_name,
          checklist_items,
          contacts (
            id,
            name,
            custom_name,
            phone,
            instance_id
          )
        `)
        .eq('tenant_id', tenantId)
        .eq('is_task', true)
        .eq('task_completed', false);

      if (error) throw error;

      if (notes) {
        const formatted = notes.map((n: any) => {
          const contactObj = n.contacts || {};
          const fallbackContactName = contactObj.custom_name
            || sanitizeContactNameValue(contactObj.name, contactObj.phone)
            || contactObj.phone
            || 'Contato';
          return {
            noteId: n.id,
            contactId: n.contact_id,
            contactName: fallbackContactName,
            instanceId: contactObj.instance_id,
            text: n.content || '',
            timestamp: new Date(n.created_at),
            createdByName: n.created_by_name || 'Agente',
            assignedTo: n.assigned_to,
            checklistItems: n.checklist_items || []
          };
        });
        formatted.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
        setGlobalActiveTasks(formatted);
      }
    } catch (e) {
      console.warn('Erro ao carregar tarefas globais:', e);
    }
  }, [currentAgent, tenantInfo?.id]);

  // Efeito 1: Buscar tarefas globais na carga do agente
  useEffect(() => {
    fetchGlobalActiveTasks();
  }, [currentAgent, fetchGlobalActiveTasks]);

  // Expor fetchGlobalActiveTasks globalmente para o chatStore para atualizações otimistas locais
  useEffect(() => {
    (window as any).refreshGlobalActiveTasks = () => {
      fetchGlobalActiveTasks();
    };
    return () => {
      delete (window as any).refreshGlobalActiveTasks;
    };
  }, [fetchGlobalActiveTasks]);

  // Efeito 2: Realtime para manter as tarefas globais sincronizadas
  useEffect(() => {
    const tenantId = tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
    if (!tenantId || !currentAgent) return;

    const channel = supabase.channel(`public:contact_notes:tenant=${tenantId}`)
      .on('postgres_changes', { 
        event: '*', 
        schema: 'public', 
        table: 'contact_notes', 
        filter: `tenant_id=eq.${tenantId}` 
      }, () => {
        fetchGlobalActiveTasks();
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [tenantInfo?.id, currentAgent, fetchGlobalActiveTasks]);

  // Transição reativa e scroll de destaque visual para o card da timeline
  const handleSelectTask = async (contactId: string, noteId: string, instanceId?: string) => {
    // Fechar o dropdown de tarefas automaticamente
    setIsTasksDropdownOpen(false);

    // Encontrar o ID composto real correspondente a este contato no store
    const stateContacts = useChatStore.getState().contacts;
    const foundContact = stateContacts.find(c => 
      c.id === `${contactId}_${instanceId}` || 
      c.id.startsWith(`${contactId}_`) || 
      c.id === contactId
    );

    const targetContactId = foundContact ? foundContact.id : (instanceId ? `${contactId}_${instanceId}` : `${contactId}_default`);

    // Se o contato pertence a outra caixa (outro instanceId) que não a atual, mudar a caixa automaticamente
    const targetInstanceId = foundContact?.instance_id || instanceId;
    if (targetInstanceId && activeChannelFilter !== targetInstanceId) {
      useChatStore.getState().setActiveChannelFilter(targetInstanceId, null);
      useChatStore.getState().setFilterType('all');
      await useChatStore.getState().fetchInitialData();
    }

    // 1. Abre a conversa no painel central com o ID composto correto
    setActiveChat(targetContactId);

    // 2. Tenta focar na tarefa com polling adaptativo robusto (tenta a cada 100ms, por até 2.5 segundos)
    let attempts = 0;
    const maxAttempts = 25;

    const tryScrollAndHighlight = () => {
      const element = document.getElementById(`message-note-${noteId}`);
      if (element) {
        // Encontrou! Rola suavemente até o elemento centralizado
        element.scrollIntoView({ behavior: 'smooth', block: 'center' });
        
        // Efeito de destaque premium piscante/borda com efeito glow
        element.classList.add('ring-4', 'ring-amber-500/60', 'animate-pulse', 'scale-[1.01]', 'duration-300');
        
        setTimeout(() => {
          element.classList.remove('ring-4', 'ring-amber-500/60', 'animate-pulse', 'scale-[1.01]');
        }, 2500);
        
        return true; // Sucesso
      }
      return false; // Não encontrado ainda
    };

    // Primeira tentativa imediata com um micro delay para o estado inicial
    setTimeout(() => {
      if (tryScrollAndHighlight()) return;

      // Se não achar de primeira, inicia o intervalo de tentativas
      const interval = setInterval(() => {
        attempts++;
        const found = tryScrollAndHighlight();
        if (found || attempts >= maxAttempts) {
          clearInterval(interval);
        }
      }, 100);
    }, 150);
  };

  const handleOpenContactTasks = (contactId: string) => {
    const contactObj = contacts.find(c => c.id === contactId);
    if (contactObj) {
      setSelectedContactForTasks(contactObj);
    }
  };

  // Monitorar abertura do modal para carregar os valores iniciais
  useEffect(() => {
    if (editingNote) {
      setEditNoteText(editingNote.text || '');
      setEditNoteChecklist(editingNote.checklistItems || []);
      setEditNoteAssignedTo(editingNote.assignedTo || null);
      setEditNoteIsTask(editingNote.isTask || false);
      setEditNotePreviewMode(false);
      setShowDeleteConfirm(false);
    }
  }, [editingNote]);

  // Auxiliares do Editor do Modal de Edição
  const insertMarkdownTagInEdit = (formatType: string, templateText?: string) => {
    const textarea = document.getElementById('edit-note-textarea') as HTMLTextAreaElement;
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = textarea.value;
    const selectedText = text.substring(start, end);

    let replacement = "";

    if (templateText) {
      replacement = templateText;
    } else {
      switch (formatType) {
        case 'bold':
          replacement = `**${selectedText || 'texto'}**`;
          break;
        case 'italic':
          replacement = `*${selectedText || 'texto'}*`;
          break;
        case 'strikethrough':
          replacement = `~~${selectedText || 'texto'}~~`;
          break;
        case 'code':
          replacement = `\`${selectedText || 'código'}\``;
          break;
        case 'bullet_list':
          replacement = `\n- ${selectedText || 'item'}`;
          break;
        default:
          replacement = selectedText;
      }
    }

    const val = text.substring(0, start) + replacement + text.substring(end);
    setEditNoteText(val);

    // Reprogramar foco
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(start, start + replacement.length);
    }, 50);
  };

  // Atalhos de Teclado Dinâmico para o Checklist do Modal de Edição
  const handleEditChecklistKeyDown = (e: React.KeyboardEvent<HTMLInputElement>, index: number) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const newItems = [...editNoteChecklist];
      newItems.splice(index + 1, 0, { id: 'temp_' + Date.now(), text: '', completed: false });
      setEditNoteChecklist(newItems);
      setTimeout(() => {
        const nextInput = document.getElementById(`edit-checklist-item-${index + 1}`) as HTMLInputElement;
        if (nextInput) {
          nextInput.focus();
        }
      }, 50);
    } else if (e.key === 'Backspace' && editNoteChecklist[index].text === '') {
      e.preventDefault();
      if (editNoteChecklist.length > 1) {
        const newItems = editNoteChecklist.filter((_, i) => i !== index);
        setEditNoteChecklist(newItems);
        setTimeout(() => {
          const prevInput = document.getElementById(`edit-checklist-item-${index - 1 >= 0 ? index - 1 : 0}`) as HTMLInputElement;
          if (prevInput) {
            prevInput.focus();
          }
        }, 50);
      }
    }
  };

  // Auxiliares do Editor de Texto Poderoso (Markdown)
  const insertMarkdownTag = (formatType: string, templateText?: string) => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = textarea.value;
    const selectedText = text.substring(start, end);

    let replacement = "";

    if (templateText) {
      replacement = templateText;
    } else {
      switch (formatType) {
        case 'bold':
          replacement = `**${selectedText || 'texto'}**`;
          break;
        case 'italic':
          replacement = `*${selectedText || 'texto'}*`;
          break;
        case 'strikethrough':
          replacement = `~~${selectedText || 'texto'}~~`;
          break;
        case 'code':
          replacement = `\`${selectedText || 'código'}\``;
          break;
        case 'bullet_list':
          replacement = `\n- ${selectedText || 'item'}`;
          break;
        default:
          replacement = selectedText;
      }
    }

    const val = text.substring(0, start) + replacement + text.substring(end);
    setInputText(val);

    // Foca novamente no textarea e define a seleção de volta
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(start, start + replacement.length);
    }, 50);
  };

  const insertWhatsAppFormatTag = (formatType: 'heading' | 'bold' | 'italic' | 'strikethrough' | 'code' | 'bullet') => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const text = textarea.value;
    const selectedText = text.substring(start, end);

    let replacement = '';
    switch (formatType) {
      case 'heading':
        replacement = `*${selectedText || 'Título'}*\n\n`;
        break;
      case 'bold':
        replacement = `*${selectedText || 'texto'}*`;
        break;
      case 'italic':
        replacement = `_${selectedText || 'texto'}_`;
        break;
      case 'strikethrough':
        replacement = `~${selectedText || 'texto'}~`;
        break;
      case 'code':
        replacement = `\`${selectedText || 'código'}\``;
        break;
      case 'bullet':
        replacement = `\n• ${selectedText || 'item'}`;
        break;
    }

    const val = text.substring(0, start) + replacement + text.substring(end);
    setInputText(val);
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(start, start + replacement.length);
    }, 50);
  };

  const renderMarkdownPreview = (mdText: string) => {
    if (!mdText) return <span className="text-slate-500 dark:text-slate-300 italic block py-4 text-center">Nenhuma anotação digitada. Use a barra superior para formatar ou digite abaixo...</span>;

    return (
      <div className="text-[13.5px] leading-relaxed text-slate-900 dark:text-slate-100 select-text max-h-[250px] overflow-y-auto pr-1 bg-white/85 dark:bg-[#0f1724] p-3 rounded-xl border border-slate-200 dark:border-slate-700 shadow-inner">
        {renderMessageText(mdText)}
      </div>
    );
  };

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isAgentSettingsOpen, setIsAgentSettingsOpen] = useState(false);
  const [agentSettingsDefaultTab, setAgentSettingsDefaultTab] = useState<'profile' | 'notifications'>('profile');

  useEffect(() => {
    hydratePersonalSoundProfileFromCloud(tenantInfo?.id || null).catch(() => {});
  }, [tenantInfo?.id]);
  const [isTechDocsOpen, setIsTechDocsOpen] = useState(false);
  const [isSnoozedListOpen, setIsSnoozedListOpen] = useState(false);
  const [isBaileysHubOpen, setIsBaileysHubOpen] = useState(false);
  const [deepAnalysisInbox, setDeepAnalysisInbox] = useState<{ id: string; name: string } | null>(null);
  const [isPollModalOpen, setIsPollModalOpen] = useState(false);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState<string[]>(['Quero fazer um pedido', 'Ver Cardápio Digital', 'Falar com Atendente']);
  const [pollSelectableCount, setPollSelectableCount] = useState<number>(1);
  const [isSendingPoll, setIsSendingPoll] = useState(false);
  const [isAlbumModalOpen, setIsAlbumModalOpen] = useState(false);
  const [albumFiles, setAlbumFiles] = useState<File[]>([]);
  const [albumCaption, setAlbumCaption] = useState('');
  const [isSendingAlbum, setIsSendingAlbum] = useState(false);
  const [specialMediaType, setSpecialMediaType] = useState<'ptv' | 'viewOnce' | null>(null);
  const specialMediaInputRef = useRef<HTMLInputElement | null>(null);

  // Listener global disparado pelo Mapa Mental & Guia de Novidades (UpdatePrompt)
  useEffect(() => {
    const handleOpenFeature = (ev: Event) => {
      const customEv = ev as CustomEvent;
      const action = customEv.detail?.action;
      if (!action) return;

      // Se nenhuma conversa estiver aberta, seleciona automaticamente uma conversa ativa de uma instância conectada
      const currentActiveId = useChatStore.getState().activeChatId;
      if (!currentActiveId) {
        const allContacts = useChatStore.getState().contacts || [];
        const instStatus = useChatStore.getState().instancesStatus || {};
        if (allContacts.length > 0) {
          const connectedContact = allContacts.find((c: any) => {
            const inst = getStrictInstance(c);
            return inst && instStatus[inst] === 'connected';
          });
          useChatStore.setState({ activeChatId: (connectedContact || allContacts[0]).id });
        }
      }

      setTimeout(() => {
        if (action === 'open-poll-modal') {
          setIsPollModalOpen(true);
        } else if (action === 'open-album-modal') {
          setAlbumFiles([]);
          setAlbumCaption('');
          setIsAlbumModalOpen(true);
        } else if (action === 'highlight-header') {
          setActiveChatDropdown(true);
        } else if (action === 'highlight-composer') {
          setIsAttachmentMenuOpen(true);
        }
      }, 200);
    };

    window.addEventListener('open-baileys-feature', handleOpenFeature);
    return () => window.removeEventListener('open-baileys-feature', handleOpenFeature);
  }, []);
  const location = useLocation();
  const isClosedTicketsOpen = location.pathname === '/chat/closed-tickets';
  const setIsClosedTicketsOpen = (open: boolean) => {
    if (open) {
      navigate('/chat/closed-tickets');
    } else {
      navigate('/chat');
    }
  };
  const [isTicketAutoResolveModalOpen, setIsTicketAutoResolveModalOpen] = useState(false);
  const isModalOpen = !!modalReason || isSettingsOpen || isAgentSettingsOpen || isTechDocsOpen || isSnoozedListOpen || isClosedTicketsOpen || isTicketAutoResolveModalOpen;
  const [inputText, setInputText] = useState('');
  const [isSendingMessage, setIsSendingMessage] = useState(false);
  const [showQuickReplies, setShowQuickReplies] = useState(false);
  const [quickReplyFilter, setQuickReplyFilter] = useState('');
  const [activeQuickReplyFolderId, setActiveQuickReplyFolderId] = useState<string | null>(null);
  const quickReplies = useChatStore(state => state.quickReplies);
  const [replyMessage, setReplyMessage] = useState<{ id: string, text: string, sender: string } | null>(null);
  const [pastedImage, setPastedImage] = useState<File | null>(null);
  const [pastedImagePreview, setPastedImagePreview] = useState<string | null>(null);
  const [pastedImageCaption, setPastedImageCaption] = useState('');
  const [fullscreenImage, setFullscreenImage] = useState<string | null>(null);
  const [fullscreenZoom, setFullscreenZoom] = useState(1);
  const [fullscreenPan, setFullscreenPan] = useState({ x: 0, y: 0 });
  const [isFullscreenDragging, setIsFullscreenDragging] = useState(false);
  const [fullscreenDragStart, setFullscreenDragStart] = useState({ x: 0, y: 0 });

  const closeFullscreenImage = () => {
    setFullscreenImage(null);
    setFullscreenZoom(1);
    setFullscreenPan({ x: 0, y: 0 });
    setIsFullscreenDragging(false);
  };

  const handleZoomIn = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    setFullscreenZoom(prev => Math.min(prev + 0.5, 5));
  };

  const handleZoomOut = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    setFullscreenZoom(prev => {
      const next = prev - 0.5;
      if (next <= 1) {
        setFullscreenPan({ x: 0, y: 0 });
        return 1;
      }
      return next;
    });
  };

  const handleResetZoom = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    setFullscreenZoom(1);
    setFullscreenPan({ x: 0, y: 0 });
    setIsFullscreenDragging(false);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLImageElement>) => {
    if (fullscreenZoom <= 1) return;
    e.preventDefault();
    e.stopPropagation();
    setIsFullscreenDragging(true);
    setFullscreenDragStart({
      x: e.clientX - fullscreenPan.x,
      y: e.clientY - fullscreenPan.y
    });
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!isFullscreenDragging || fullscreenZoom <= 1) return;
    e.preventDefault();
    e.stopPropagation();
    const newX = e.clientX - fullscreenDragStart.x;
    const newY = e.clientY - fullscreenDragStart.y;
    setFullscreenPan({ x: newX, y: newY });
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!isFullscreenDragging) return;
    e.preventDefault();
    e.stopPropagation();
    setIsFullscreenDragging(false);
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  // Suporte a Pinch-to-Zoom e Arrastar Multi-toque no Visualizador de Imagens (Mobile)
  const pinchStartDistanceRef = React.useRef<number | null>(null);
  const pinchStartZoomRef = React.useRef<number>(1);

  const handleTouchStart = (e: React.TouchEvent<HTMLImageElement>) => {
    if (e.touches.length === 2) {
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      pinchStartDistanceRef.current = dist;
      pinchStartZoomRef.current = fullscreenZoom;
    }
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLImageElement>) => {
    if (e.touches.length === 2 && pinchStartDistanceRef.current !== null) {
      e.preventDefault();
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const dist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
      const ratio = dist / pinchStartDistanceRef.current;
      const newZoom = Math.min(Math.max(pinchStartZoomRef.current * ratio, 1), 5);
      setFullscreenZoom(newZoom);
      if (newZoom <= 1) {
        setFullscreenPan({ x: 0, y: 0 });
      }
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLImageElement>) => {
    if (e.touches.length < 2) {
      pinchStartDistanceRef.current = null;
    }
  };

  // Estados para Monitor de Saúde Premium e Internet
  const [isOnline, setIsOnline] = useState(typeof window !== 'undefined' ? navigator.onLine : true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [showHealthPanel, setShowHealthPanel] = useState(false);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      console.log('[Network] Conexão restabelecida. Sincronizando mensagens perdidas...');
      useChatStore.getState().syncMissedMessages().catch(e => console.error('[Network Sync] Falha:', e));
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const handleManualSync = async () => {
    setIsSyncing(true);
    try {
      console.log('[Manual Sync] Forçando reconexão e recarga...');
      await fetchInitialData();
      await subscribeToNewMessages(true);
    } catch (err) {
      console.error('[Manual Sync] Erro ao sincronizar:', err);
    } finally {
      setTimeout(() => {
        setIsSyncing(false);
      }, 1200);
    }
  };

  const whatsappStatusMemo = React.useMemo(() => {
    const total = tenantInstances.length;
    
    if (total === 0) {
      return {
        connected: evolutionConnected,
        label: evolutionConnected ? "Conectado" : "Offline",
        health: evolutionConnected ? 'green' as const : 'red' as const,
        percentage: evolutionConnected ? 100 : 0,
        connectedCount: evolutionConnected ? 1 : 0,
        total: 0
      };
    }

    const connectedCount = tenantInstances.filter(inst => instancesStatus[inst.id] === 'connected' || instancesStatus[inst.id] === 'connected_local').length;
    const percentage = Math.round((connectedCount / total) * 100);

    let health: 'green' | 'yellow' | 'red' = 'red';
    let label = '';

    if (connectedCount === total) {
      health = 'green';
      label = "Conectado";
    } else if (connectedCount > 0) {
      health = 'yellow';
      label = `Parcial (${percentage}%)`;
    } else {
      health = 'red';
      label = "Offline";
    }

    return {
      connected: connectedCount > 0,
      label,
      health,
      percentage,
      connectedCount,
      total
    };
  }, [tenantInstances, instancesStatus, evolutionConnected]);

  const systemHealth = React.useMemo<'green' | 'yellow' | 'red'>(() => {
    const internetOk = isOnline;
    
    if (!internetOk || realtimeStatus === 'disconnected' || whatsappStatusMemo.health === 'red') {
      return 'red';
    } else if (realtimeStatus === 'connecting' || whatsappStatusMemo.health === 'yellow') {
      return 'yellow';
    }
    return 'green';
  }, [isOnline, realtimeStatus, whatsappStatusMemo]);

  // Estados para Fechamento em Lote de Tickets (Modo Ticket Ativo)
  const [isConfirmBatchResolveOpen, setIsConfirmBatchResolveOpen] = useState(false);
  const [isUndoToastVisible, setIsUndoToastVisible] = useState(false);
  const [quickReplyToast, setQuickReplyToast] = useState<{ shortcut: string; type: 'sent' | 'applied' } | null>(null);
  const [pendingMediaToSend, setPendingMediaToSend] = useState<{ url: string; type: 'image' | 'video' | 'audio' | 'document'; name?: string; cannedResponseType?: 'STANDARD' | 'TUTORIAL' } | null>(null);
  const [batchResolvedCount, setBatchResolvedCount] = useState(0);
  const [isProcessingBatchResolve, setIsProcessingBatchResolve] = useState(false);
  const undoTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const [messageFilter, setMessageFilter] = useState<'today' | 'all'>(ticketMode ? 'today' : 'all');

  // Mantém rastreado quais conversas o usuário expandiu manualmente o histórico de mensagens anteriores
  const expandedHistoryByChatRef = useRef<Record<string, boolean>>({});

  const handleToggleMessageFilter = useCallback((customFilter?: 'today' | 'all') => {
    setMessageFilter(prev => {
      const next = customFilter !== undefined ? customFilter : (prev === 'today' ? 'all' : 'today');
      if (activeChatId) {
        if (next === 'all') {
          expandedHistoryByChatRef.current[activeChatId] = true;
          const realId = getRealContactId(activeChatId);
          if (realId) expandedHistoryByChatRef.current[realId] = true;
        } else {
          delete expandedHistoryByChatRef.current[activeChatId];
          const realId = getRealContactId(activeChatId);
          if (realId) delete expandedHistoryByChatRef.current[realId];
        }
      }
      return next;
    });
  }, [activeChatId]);

  // Helper canônico de correspondência estrita de contato à(s) caixa(s) ativa(s) selecionada(s)
  const isMatchingChannel = React.useCallback((c: any) => {
    if (!c) return false;

    // Salvaguarda Multi-tenant: Se houver instâncias carregadas no tenant, certifique-se de que o filtro não é órfão
    if (tenantInstances && tenantInstances.length > 0) {
      const validIds = new Set(tenantInstances.map((i: any) => i.id));
      const hasMulti = Boolean(selectedChannelFilters && selectedChannelFilters.length > 0);
      
      if (hasMulti) {
        const hasAnyValid = selectedChannelFilters.some((fId: string) => validIds.has(fId));
        if (!hasAnyValid) {
          // Nenhum dos canais selecionados pertence a este tenant: exibe as conversas do tenant atual
          return true;
        }
      } else if (activeChannelFilter && activeChannelFilter !== 'all') {
        const isValid = validIds.has(activeChannelFilter) || tenantInstances.some((i: any) => i.display_name === activeChannelFilter);
        if (!isValid) {
          // Filtro ativo é órfão de outro tenant: exibe as conversas do tenant atual
          return true;
        }
      }
    }

    const hasMulti = Boolean(selectedChannelFilters && selectedChannelFilters.length > 0);
    if (!hasMulti && (!activeChannelFilter || activeChannelFilter === 'all')) return true;

    const instanceIdFromId = c.id && typeof c.id === 'string' && c.id.includes('_') ? c.id.split('_')[1] : null;
    const targetInst = instanceIdFromId || c.instance_id || 'default';
    const resolvedTargetUuid = instanceCache.getId(targetInst) || targetInst;
    const resolvedTargetName = instanceCache.getName(targetInst) || targetInst;

    if (hasMulti) {
      const matchesAnySelected = selectedChannelFilters.some((filterId: string) => {
        const resolvedFilterUuid = instanceCache.getId(filterId) || filterId;
        const filterInst = tenantInstances.find((i: any) => i.id === filterId || i.display_name === filterId);
        const filterName = filterInst?.display_name || filterInst?.whatsapp_name || filterInst?.name || filterId;

        return targetInst === filterId ||
               targetInst === filterName ||
               resolvedTargetUuid === resolvedFilterUuid ||
               resolvedTargetName === filterName ||
               resolvedTargetName === filterId;
      });

      if (!matchesAnySelected) return false;

      // Self-chat check para as caixas selecionadas
      for (const filterId of selectedChannelFilters) {
        const resolvedFilterUuid = instanceCache.getId(filterId) || filterId;
        const channelPhone = resolvedFilterUuid ? instanceCache.phoneNumbers[resolvedFilterUuid] : null;
        if (channelPhone) {
          const cleanChannelPhone = channelPhone.replace(/\D/g, '');
          const cleanContactPhone = c.phone ? c.phone.replace(/\D/g, '') : '';
          if (cleanChannelPhone && cleanContactPhone && cleanContactPhone === cleanChannelPhone) {
            return false;
          }
        }
      }

      return true;
    }

    const matchesChannel = targetInst === activeChannelFilter ||
                           targetInst === activeChannelName ||
                           resolvedTargetUuid === (instanceCache.getId(activeChannelFilter!) || activeChannelFilter) ||
                           resolvedTargetName === activeChannelName ||
                           resolvedTargetName === activeChannelFilter;

    if (!matchesChannel) return false;

    // Self-chat check
    const resolvedFilterUuid = instanceCache.getId(activeChannelFilter!) || activeChannelFilter;
    const channelPhone = resolvedFilterUuid ? instanceCache.phoneNumbers[resolvedFilterUuid] : null;
    if (channelPhone) {
      const cleanChannelPhone = channelPhone.replace(/\D/g, '');
      const cleanContactPhone = c.phone ? c.phone.replace(/\D/g, '') : '';
      if (cleanChannelPhone && cleanContactPhone && cleanContactPhone === cleanChannelPhone) {
        return false;
      }
    }

    return true;
  }, [selectedChannelFilters, activeChannelFilter, activeChannelName, instanceCache, tenantInstances]);

  // Helper canônico e resiliente para obter o nome amigável de exibição de uma caixa sem expor UUID cru
  const getChannelDisplayName = React.useCallback((channelId: string | null | undefined): string => {
    if (!channelId || channelId === 'all') return "Todas as Caixas";
    
    // 1. Busca prioritária nas instâncias do tenant atual
    const fromTenant = tenantInstances.find((i: any) => i.id === channelId || i.display_name === channelId || i.name === channelId);
    if (fromTenant?.display_name || fromTenant?.whatsapp_name || fromTenant?.name) {
      return fromTenant.display_name || fromTenant.whatsapp_name || fromTenant.name;
    }

    // 2. Busca nas instâncias disponíveis globais desta empresa
    const fromAvailable = availableInstancesList.find((i: any) => i.id === channelId || i.display_name === channelId);
    if (fromAvailable?.display_name) return fromAvailable.display_name;

    // 3. Se activeChannelName estiver definido, mas APENAS se a caixa pertencer ao tenant atual
    const isChannelInCurrentTenant = tenantInstances.some((i: any) => i.id === channelId || i.display_name === channelId) ||
      availableInstancesList.some((i: any) => i.id === channelId || i.display_name === channelId);

    if (isChannelInCurrentTenant && activeChannelFilter === channelId && activeChannelName && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(activeChannelName)) {
      return activeChannelName;
    }

    // 4. Busca no mapa de nomes em memória se pertencer à empresa atual
    if (instanceNamesMap[channelId] && isChannelInCurrentTenant) return instanceNamesMap[channelId];

    // Se já temos instâncias conhecidas para o tenant atual e o channelId NÃO pertence a nenhuma delas, é um canal órfão de outra empresa!
    if ((tenantInstances.length > 0 || availableInstancesList.length > 0) && !isChannelInCurrentTenant) {
      return "Todas as Caixas";
    }

    // 5. Busca no instanceCache
    const fromCache = instanceCache.getName(channelId);
    if (fromCache && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(fromCache)) {
      return fromCache;
    }

    // 6. Busca nos contatos (leitura direta da store para evitar invalidar a função a cada mensagem)
    const contactMatch = useChatStore.getState().contacts.find((c: any) => c.instance_id === channelId || (c.id && c.id.includes(channelId)));
    if (contactMatch?.instance_name) return contactMatch.instance_name;

    // 7. Se for um UUID cru, não expõe o hash na UI
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(channelId) || channelId.length > 25) {
      return "Caixa WhatsApp";
    }

    return channelId;
  }, [activeChannelFilter, activeChannelName, tenantInstances, availableInstancesList, instanceNamesMap]);

  // Helper de leitura única de contexto RBAC (evita JSON.parse repetido N vezes em loops de filtros)
  const getRbacRuntimeContext = React.useCallback(() => {
    const currentTenantId = tenantInfo?.id || (typeof window !== 'undefined' ? (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')) : null);
    const roleStr = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_role') || localStorage.getItem('current_user_role')) : null;
    const loggedEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')) : null;
    const isRonaldo = loggedEmail?.toLowerCase() === 'ronaldo.xpointsolucoes@gmail.com';
    const allowedStr = typeof window !== 'undefined' ? (sessionStorage.getItem('allowed_instances') || localStorage.getItem('allowed_instances')) : null;
    let allowedSet: Set<string> | null = null;
    let allowedInvalidOrEmpty = false;
    if (!isRonaldo) {
      if (allowedStr) {
        try {
          const parsed = JSON.parse(allowedStr);
          if (Array.isArray(parsed) && parsed.length > 0) {
            allowedSet = new Set(parsed);
          } else if (roleStr === 'agent' || roleStr === 'Agente') {
            allowedInvalidOrEmpty = true;
          }
        } catch {
          if (roleStr === 'agent' || roleStr === 'Agente') allowedInvalidOrEmpty = true;
        }
      } else if (roleStr === 'agent' || roleStr === 'Agente') {
        allowedInvalidOrEmpty = true;
      }
    }
    return { currentTenantId, loggedEmail, isRonaldo, allowedSet, allowedInvalidOrEmpty };
  }, [tenantInfo?.id]);

  const isContactInActiveTenant = React.useCallback((c: any, explicitTenantId?: string | null) => {
    const resolvedTid = explicitTenantId !== undefined ? explicitTenantId : currentTenantId;
    return isContactValidForActiveTenant(c, {
      activeTenantId: resolvedTid,
      validTenantInstanceTokens,
      resolveCachedId: (id) => instanceCache.getId(id)
    });
  }, [currentTenantId, validTenantInstanceTokens]);

  // Helper de validação de Ticket Aberto para a caixa atual
  const isContactOpenTicket = React.useCallback((c: any) => {
    const { currentTenantId: rbacTenantId, isRonaldo, allowedSet, allowedInvalidOrEmpty } = getRbacRuntimeContext();
    if (!isContactInActiveTenant(c, rbacTenantId)) {
      return false;
    }

    const instanceIdFromId = c.id && typeof c.id === 'string' && c.id.includes('_') ? c.id.split('_')[1] : null;
    const effectiveInstId = instanceIdFromId || c.instance_id || connectedInstanceName || 'default';

    if (!isRonaldo) {
      if (effectiveInstId === '5c78d358-d449-41c4-b396-a04ab20a39e4') return false;
      if (allowedInvalidOrEmpty) return false;
      if (allowedSet && effectiveInstId && !allowedSet.has(effectiveInstId)) return false;
    }

    // 2) Filtro de Caixa Ativa Estrito
    if (!isMatchingChannel(c)) return false;

    // 3) Não estar bloqueado
    if (c.is_blocked) return false;

    // 4) Não estar resolvido, encerrado ou sem conversa aberta (Somente tickets ativos)
    if (
      c.conv_status === 'resolved' ||
      c.conv_status === 'closed' ||
      c.conv_status === 'none' ||
      c.conv_status === 'no_conversation' ||
      c.status === 'resolved' ||
      c.status === 'closed' ||
      c.is_resolved === true ||
      Boolean(c.resolved_at)
    ) {
      return false;
    }

    // 5) Não estar adiado ativo
    if (c.conv_status === 'snoozed' && c.snoozed_until) {
      const untilTimestamp = new Date(c.snoozed_until).getTime();
      if (untilTimestamp > Date.now()) return false;
    }

    // 6) Contatos de busca global sem conversa aberta/mensagens
    if (c.isSearchResult && (!c.messages || c.messages.length === 0 || c.conv_status === 'none' || c.conv_status === 'no_conversation')) {
      return false;
    }

    return true;
  }, [getRbacRuntimeContext, isContactInActiveTenant, connectedInstanceName, isMatchingChannel]);

  // Mantém visível na sidebar o contato aberto pelo usuário a partir da pesquisa mesmo com Modo Ticket ativo
  const [searchOpenedChatId, setSearchOpenedChatId] = useState<string | null>(null);

  // Sincroniza o filtro de mensagens estritamente quando o Modo Ticket for alternado pelo usuário
  const prevTicketModeRef = useRef(ticketMode);
  useEffect(() => {
    // Blindagem Crítica: Só age se ticketMode efetivamente mudar de valor (evita resets a cada atualização de contacts/realtime a cada 40-50s)
    if (prevTicketModeRef.current !== ticketMode) {
      const isActivatingTicketMode = !prevTicketModeRef.current && ticketMode;
      prevTicketModeRef.current = ticketMode;
      setSearchOpenedChatId(null);

      if (ticketMode) {
        const realId = activeChatId ? getRealContactId(activeChatId) : null;
        const wasExpanded = activeChatId ? !!(expandedHistoryByChatRef.current[activeChatId] || (realId && expandedHistoryByChatRef.current[realId])) : false;
        setMessageFilter(wasExpanded ? 'all' : 'today');

        // Requisito 5: Ao ativar o Modo Ticket, se a conversa selecionada não for um ticket aberto da caixa, seleciona o primeiro ticket aberto da caixa ativa
        if (isActivatingTicketMode && activeChatId) {
          const activeObj = contacts.find(c => (c.id === activeChatId || c.conv_id === activeChatId) && isMatchingChannel(c));
          const isCurrentOpenTicket = activeObj && isContactOpenTicket(activeObj);
          if (!isCurrentOpenTicket) {
            const firstTicket = contacts.find(c => isMatchingChannel(c) && isContactOpenTicket(c));
            if (firstTicket) {
              setActiveChat(firstTicket.id);
            }
          }
        }
      } else {
        setMessageFilter('all');
      }
    }
  }, [ticketMode, contacts, activeChatId, isContactOpenTicket, isMatchingChannel, setActiveChat]);

  // Cálculo de Tickets Ativos Únicos da Caixa e Filtro Selecionados
  const activeTicketsCount = React.useMemo(() => {
    const currentUserEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')) : null;
    const currentAgent = agents.find(a => a.email === currentUserEmail);

    const uniqueKeys = new Set<string>();
    contacts.forEach(c => {
      if (isContactOpenTicket(c)) {
        if (filterType === 'mine') {
          if (!currentAgent || !c.assigned_to?.split(',').includes(currentAgent.id)) return;
        }
        const key = getUniquePersonKey(c) || c.id;
        uniqueKeys.add(key);
      }
    });
    return uniqueKeys.size;
  }, [contacts, isContactOpenTicket, filterType, agents]);

  const pausedChatsCountInChannel = React.useMemo(() => {
    const uniqueKeys = new Set<string>();
    for (const c of contacts) {
      if (!isContactInActiveTenant(c) || !isMatchingChannel(c) || !isLocalContactAiPaused(c)) continue;
      const key = getUniquePersonKey(c) || c.id;
      uniqueKeys.add(key);
    }
    return uniqueKeys.size;
  }, [contacts, isContactInActiveTenant, isMatchingChannel]);

  const handleOpenBulkResumeAiModal = React.useCallback(() => {
    const resolveToken = (token?: string | null) => {
      if (!token || token === 'all') return null;
      return instanceCache.getId(token) || token;
    };
    const scopedIds =
      selectedChannelFilters && selectedChannelFilters.length > 0
        ? (selectedChannelFilters.map(resolveToken).filter(Boolean) as string[])
        : activeChannelFilter
          ? ([resolveToken(activeChannelFilter)].filter(Boolean) as string[])
          : null;
    useChatStore.getState().openBulkResumeAiModal({
      instanceIds: scopedIds && scopedIds.length > 0 ? scopedIds : null,
      initialScope: 'all'
    });
  }, [selectedChannelFilters, activeChannelFilter]);

  const getRemainingSnoozeText = (dateStr: string) => {
    const diff = new Date(dateStr).getTime() - Date.now();
    if (diff <= 0) return 'reabrendo';
    
    const minutes = Math.floor(diff / 60000);
    if (minutes < 60) return `${minutes}m`;
    
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h`;
    
    const days = Math.floor(hours / 24);
    return `${days}d`;
  };

  const isContactPinned = (c: any) => {
    if (c.is_pinned) return true;
    const currentBox = activeChannelFilter || c.instance_id || connectedInstanceName;
    return currentBox && c.pinned_instances?.includes(currentBox);
  };

  const filteredContacts = React.useMemo(() => {
    const { currentTenantId, loggedEmail, isRonaldo, allowedSet, allowedInvalidOrEmpty } = getRbacRuntimeContext();
    const nowMs = Date.now();
    const searchCriteria = buildLocalSearchCriteria(searchTerm, searchScope);
    const contactGroups = tenantInfo?.settings?.contactGroups || [];
    const currentAgentForFilter = filterType === 'mine'
      ? agents.find(a => a.email === loggedEmail)
      : null;
    const validRawInstTokens = new Set<string>();
    if (rawInstances && rawInstances.length > 0) {
      for (const inst of rawInstances as any[]) {
        if (inst?.id) validRawInstTokens.add(inst.id);
        if (inst?.display_name) validRawInstTokens.add(inst.display_name);
      }
    }

    const sorted = contacts.filter(c => {
        // 0) ISOLAMENTO ESTRITO POR EMPRESA / TENANT ATIVO E CAIXAS DA EMPRESA:
        // Nenhum usuário (nem super-admin / Ronaldo) pode visualizar conversas de caixas pertencentes a outra empresa dentro do workspace atual.
        if (!isContactValidForActiveTenant(c, {
            activeTenantId: currentTenantId,
            validTenantInstanceTokens: validRawInstTokens.size > 0 ? validRawInstTokens : validTenantInstanceTokens,
            resolveCachedId: (id) => instanceCache.getId(id)
        })) {
            return false;
        }

        const instanceIdFromId = c.id.includes('_') ? c.id.split('_')[1] : null;
        const effectiveInstId = instanceIdFromId || c.instance_id || connectedInstanceName;

        // --- PROTEÇÃO RIGOROSA RONALDO-WEB (RBAC dentro da própria empresa dona da caixa) ---
        if (!isRonaldo) {
            if (effectiveInstId === '5c78d358-d449-41c4-b396-a04ab20a39e4') return false;
            if (allowedInvalidOrEmpty) return false;
            if (allowedSet && effectiveInstId && !allowedSet.has(effectiveInstId)) return false;
        }

        // 2) FILTRO POR CAIXA ESPECÍFICA (Menu esquerdo)
        if (!isMatchingChannel(c)) return false;

        // 3) PROTEÇÃO RIGOROSA DE CHAT ATIVO:
        // Se ESTE CARD ESPECÍFICO for o chat ativo aberto no painel principal, ele permanece visível na sidebar enquanto o usuário estiver interagindo com ele (EXCETO se tiver sido resolvido/encerrado/adiado no Modo Ticket)
        const isExactActiveChat = Boolean(
          activeChatId && (c.id === activeChatId || c.conv_id === activeChatId)
        );
        const isPinnedFromSearch = Boolean(
          isExactActiveChat &&
          searchOpenedChatId &&
          (c.id === searchOpenedChatId || c.conv_id === searchOpenedChatId)
        );
        const isResolvedOrClosed = c.conv_status === 'resolved' || c.conv_status === 'closed' || c.status === 'resolved' || c.status === 'closed' || c.is_resolved === true || Boolean(c.resolved_at);
        const hasSearchCriteria = Boolean(searchCriteria);
        const isOpenTicket = isContactOpenTicket(c);

        const matchesSearch = searchCriteria
          ? evaluateContactSearchMatch({
              contact: c,
              criteria: searchCriteria,
              linkedCompanies: resolveLinkedCompaniesFast(c),
              contactGroups
            }).matched
          : true;

        const ticketSearchGate = evaluateTicketAndSearchVisibility({
          hasSearchCriteria,
          matchesSearch,
          ticketMode,
          filterType,
          isOpenTicket,
          isSearchResult: Boolean(c.isSearchResult),
          isExactActiveChat,
          isPinnedFromSearch
        });

        if (isExactActiveChat) {
            if (!hasSearchCriteria) {
                if (isPinnedFromSearch) return true;
                if ((ticketMode || filterType === 'tickets' || filterType === 'open') && !isOpenTicket) {
                    return false;
                }
                return true;
            }
            if (matchesSearch && (filterType === 'blocked' ? Boolean(c.is_blocked) : !c.is_blocked)) {
                return true;
            }
        }

        // 4) LÓGICA DE STATUS: CONTATOS BLOQUEADOS, ADIADOS (SNOOZED) E RESOLVIDOS
        if (filterType === 'blocked') {
            if (!c.is_blocked) return false;
        } else {
            if (c.is_blocked) return false;
        }

        // 5) FILTRO NÃO ATENDIDAS (filterType === 'unread') — Ignorado durante pesquisa ativa de contatos
        if (filterType === 'unread' && !hasSearchCriteria) {
            // Conversas resolvidas, encerradas ou bloqueadas NUNCA são consideradas não atendidas
            if (isResolvedOrClosed || c.is_blocked) return false;

            // Conversas adiadas ativas no futuro NUNCA são consideradas não atendidas no momento
            if (c.conv_status === 'snoozed' && c.snoozed_until) {
                const untilTimestamp = new Date(c.snoozed_until).getTime();
                if (untilTimestamp > nowMs) return false;
            }

            const hasUnread = (Number(c.unread) > 0) || Boolean(c.isManuallyUnread);
            const isPendingUnanswered = c.conv_status === 'unassigned' || c.conv_status === 'pending' || c.status === 'unassigned' || c.status === 'pending';

            if (!hasUnread && !isPendingUnanswered) {
                return false;
            }

            // Se as mensagens já foram carregadas, verificar se a última mensagem foi enviada por atendente humano ou agente
            if (c.messages && c.messages.length > 0) {
                const lastMsg = c.messages[c.messages.length - 1];
                if (lastMsg && (lastMsg.sender === 'human' || lastMsg.sender === 'agent' || lastMsg.sender === 'user') && Number(c.unread) <= 0 && !c.isManuallyUnread) {
                    return false;
                }
            }
        }

        // 6) PORTÃO UNIFICADO DE BUSCA × MODO TICKET (Pesquisa de contato busca toda a base sem precisar desligar o Modo Ticket)
        if (!ticketSearchGate.visible) {
            return false;
        }

        // Filtro de Tarefas CRM do operador ativo (aplicado apenas fora da pesquisa livre)
        if (filterType === 'tasks' && !hasSearchCriteria) {
            const realContactId = c.id.includes('_') ? c.id.split('_')[0] : c.id;
            if (!myTaskContactIdsSet.has(realContactId)) return false;
        }

        // Filtros de Pills - IGNORADOS DURANTE PESQUISA ATIVA
        if (!ticketSearchGate.bypassPillFilters) {
            if (filterType === 'unread') {
               // Já tratado rigorosamente acima
            }
            if (filterType === 'favorite' && !c.is_favorite) return false;
            if (filterType === 'labels') {
               if (selectedLabelId) {
                  if (!(c.conv_labels && c.conv_labels.some((l: any) => l.id === selectedLabelId))) return false;
               } else {
                  if (!(c.conv_labels && c.conv_labels.length > 0)) return false;
               }
            }
            if (filterType === 'mine') {
                if (!currentAgentForFilter || !c.assigned_to?.split(',').includes(currentAgentForFilter.id)) return false;
            }
            if (filterType === 'ai_paused' && !isLocalContactAiPaused(c)) {
                return false;
            }
        }

       return true;
    }).sort((a,b) => {
        const aPinned = isContactPinned(a);
        const bPinned = isContactPinned(b);
        if (aPinned && !bPinned) return -1;
        if (!aPinned && bPinned) return 1;
        
        const aTime = getEffectiveContactTime(a);
        const bTime = getEffectiveContactTime(b);
        
        if (bTime !== aTime) {
           return bTime - aTime;
        }
        
        // Critério de desempate estável secundário por ID do contato
        return String(a.id).localeCompare(String(b.id));
     });

     // Deduplicação estrita de contatos por Pessoa Única (Telefone/JID/Nome)
     const seenKeys = new Map<string, any>();
     for (const c of sorted) {
       const personKey = getUniquePersonKey(c);
       const instIdFromContactId = c.id.includes('_') ? c.id.split('_')[1] : null;
       const dbInstId = c.instance_id;
       const targetInst = instIdFromContactId || dbInstId || 'default';

       // Quando pesquisando ou aplicando filtro de caixa (única ou múltipla), a chave de unicidade é o personKey (Pessoa Única)
       const isFilteringBoxes = Boolean((selectedChannelFilters && selectedChannelFilters.length > 0) || (activeChannelFilter && activeChannelFilter !== 'all'));
       const key = (searchCriteria || isFilteringBoxes) ? personKey : `${personKey}_${targetInst}`;

       if (!seenKeys.has(key)) {
         seenKeys.set(key, c);
       } else {
         const existing = seenKeys.get(key);

         // Preferir match direto de mensagem (excluindo logs de sistema) quando o usuário buscou em mensagens e ambas as entradas são válidas
         if (searchCriteria && searchCriteria.scope !== 'contact') {
           const curHasMsgHit =
             c.searchMatchMeta?.normalizedTerm === searchCriteria.normTerm &&
             c.searchMatchMeta?.source === 'message' &&
             !isSystemAuditMessage({
               id: c.searchMatchMeta.matchedMessageId,
               sender_type: c.searchMatchMeta.matchedSenderType,
               text: c.searchMatchMeta.matchedText
             });
           const extHasMsgHit =
             existing.searchMatchMeta?.normalizedTerm === searchCriteria.normTerm &&
             existing.searchMatchMeta?.source === 'message' &&
             !isSystemAuditMessage({
               id: existing.searchMatchMeta.matchedMessageId,
               sender_type: existing.searchMatchMeta.matchedSenderType,
               text: existing.searchMatchMeta.matchedText
             });
           if (curHasMsgHit && !extHasMsgHit) {
             seenKeys.set(key, c);
             continue;
           }
           if (!curHasMsgHit && extHasMsgHit) {
             continue;
           }
         }

         // Se a nova entrada for da caixa ativa atual (activeChannelFilter / activeChannelName / selectedChannelFilters), PREFERIR a nova entrada!
         const isCurrentInActiveBox = isMatchingChannel(c);
         const isExistingInActiveBox = isMatchingChannel(existing);

         if (isCurrentInActiveBox && !isExistingInActiveBox) {
           seenKeys.set(key, c);
         } else if (!isExistingInActiveBox && !isCurrentInActiveBox && getEffectiveContactTime(c) > getEffectiveContactTime(existing)) {
           // Se nenhuma está na caixa ativa (ou ambas estão), preferir a que tiver mensagem mais recente
           seenKeys.set(key, c);
         } else if (activeChatId) {
           const isCurrentExact = c.id === activeChatId || c.conv_id === activeChatId;
           const isExistingExact = existing.id === activeChatId || existing.conv_id === activeChatId;
           if (isCurrentExact && !isExistingExact) {
             seenKeys.set(key, c);
           }
         }
       }
     }
     return Array.from(seenKeys.values());
  }, [contacts, activeChannelFilter, selectedChannelFilters, searchTerm, searchScope, filterType, selectedLabelId, activeChatId, searchOpenedChatId, ticketMode, agents, connectedInstanceName, activeChannelName, isMatchingChannel, getRbacRuntimeContext, isContactOpenTicket, myTaskContactIdsSet, resolveLinkedCompaniesFast, tenantInfo?.settings?.contactGroups]);

  const handleBatchResolveConfirm = async () => {
    setIsProcessingBatchResolve(true);
    try {
      const res = await resolveAllConversations();
      setIsConfirmBatchResolveOpen(false);
      if (res.success && res.count > 0) {
        setBatchResolvedCount(res.count);
        setIsUndoToastVisible(true);
        
        if (undoTimeoutRef.current) clearTimeout(undoTimeoutRef.current);
        
        undoTimeoutRef.current = setTimeout(() => {
          setIsUndoToastVisible(false);
        }, 8000);
      } else {
        alert("Nenhum ticket ativo para fechar no momento.");
      }
    } catch (e) {
      console.error(e);
      alert("Erro ao fechar tickets.");
    } finally {
      setIsProcessingBatchResolve(false);
    }
  };

  const handleUndoBatchResolve = async () => {
    try {
      const undone = await undoLastBatchResolve();
      if (undone) {
        setIsUndoToastVisible(false);
        if (undoTimeoutRef.current) clearTimeout(undoTimeoutRef.current);
        alert("Encerramento em lote desfeito! Conversas restauradas.");
      }
    } catch (e) {
      console.error(e);
      alert("Erro ao desfazer ação.");
    }
  };

  // Lógica de rascunhos por chat
  const draftsRef = useRef<Record<string, string>>({});
  const prevActiveChatId = useRef<string | null>(null);
  const currentInputText = useRef(inputText);
  const isSendingRef = useRef(false);
  
  useEffect(() => {
    currentInputText.current = inputText;
  }, [inputText]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [isRecording, setIsRecording] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // Estados para Gravação e Preview de Áudio Premium (Glassmorphism UI)
  const [audioState, setAudioState] = useState<'idle' | 'recording' | 'reviewing'>('idle');
  const [recordingTime, setRecordingTime] = useState(0);
  const [recordedAudioUrl, setRecordedAudioUrl] = useState<string | null>(null);
  const [recordedAudioFile, setRecordedAudioFile] = useState<File | null>(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioCurrentTime, setAudioCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [isRecordingPaused, setIsRecordingPaused] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<1 | 1.5 | 2>(1);

  const recordingIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const reviewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Auto-resize do textarea sincronizado com o state inputText
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.min(Math.max(textareaRef.current.scrollHeight, 20), 250)}px`;
    }
  }, [inputText]);

  // Estado para Banner de Erro no Envio com Restauração Instantânea (Padrão ChatGPT) e preservação de Idempotência
  const [sendErrorBanner, setSendErrorBanner] = useState<{
    text: string;
    error: string;
    contactId: string;
    instanceName?: string;
    timestamp: number;
    startedAtMs?: number;
    diagnostic?: any;
  } | null>(null);
  const pendingOutboundRetryRef = useRef<{
    contactId: string;
    text: string;
    clientMessageId: string;
    startedAtMs: number;
  } | null>(null);
  const [showSendDiagnosticModal, setShowSendDiagnosticModal] = useState(false);
  const [isSendingViaOutboxFallback, setIsSendingViaOutboxFallback] = useState(false);

  // Estados dos novos menus fluídos
  const [activeDropdown, setActiveDropdown] = useState<string | null>(null);
  const [menuOpenUpward, setMenuOpenUpward] = useState(false);
  const [contactMenuAnchor, setContactMenuAnchor] = useState<{ top: number; left: number; right: number; bottom: number } | null>(null);
  const [scheduleContactOverride, setScheduleContactOverride] = useState<any | null>(null);
  const [contactToEdit, setContactToEdit] = useState<any | null>(null);
  const [contactToDelete, setContactToDelete] = useState<{id: string; name: string} | null>(null);
  const [contactToBlock, setContactToBlock] = useState<{id: string; name: string; isBlocked: boolean} | null>(null);
  const [contactForLabels, setContactForLabels] = useState<any | null>(null);
  const [isNewChatOpen, setIsNewChatOpen] = useState(false);
  const [showSnoozeModal, setShowSnoozeModal] = useState<string | null>(null);
  const [isSyncingAll, setIsSyncingAll] = useState(false);
  const [activeChatDropdown, setActiveChatDropdown] = useState(false);
  const [draftNewChat, setDraftNewChat] = useState<{
    phone: string;
    formattedPhone: string;
    instanceId?: string | null;
  } | null>(null);
  const [isCreatingContact, setIsCreatingContact] = useState(false);

  // Estados para Drag and Drop de Arquivos
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const dragCounter = useRef(0);

  // Estados para Extração e Validação do RAG
  const [isRagModalOpen, setIsRagModalOpen] = useState(false);
  const [isRagExtracting, setIsRagExtracting] = useState(false);
  const [extractedRules, setExtractedRules] = useState<Array<{ text: string; checked: boolean; similarity: number | null; matchContent: string | null }>>([]);
  const [saveFileName, setSaveFileName] = useState('');
  const [isSavingToRag, setIsSavingToRag] = useState(false);

  // Estados para Adicionar Mensagens ao RAG / Q&A Diretamente do Chat
  const [isRagSelectionMode, setIsRagSelectionMode] = useState(false);
  const [ragQuestionMsg, setRagQuestionMsg] = useState<any | null>(null);
  const [ragAnswerMsg, setRagAnswerMsg] = useState<any | null>(null);
  const [isAddRagModalOpen, setIsAddRagModalOpen] = useState(false);
  const [ragModalInitialType, setRagModalInitialType] = useState<'qa' | 'knowledge'>('qa');

  const [mobileHeaderMenuOpen, setMobileHeaderMenuOpen] = useState(false);
  const [activeMsgDropdown, setActiveMsgDropdown] = useState<string | null>(null);
  const [messageToForward, setMessageToForward] = useState<any | null>(null);
  const { showMainSidebar, setShowMainSidebar } = (useOutletContext() as { showMainSidebar: boolean, setShowMainSidebar: (v: boolean) => void }) || { showMainSidebar: true, setShowMainSidebar: () => {} };
  
  // Estados para Resizer da Sidebar
  const [sidebarWidth, setSidebarWidth] = useState(320);
  const [isDragging, setIsDragging] = useState(false);
  const sidebarRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDragging) return;
      const sidebarLeft = sidebarRef.current?.getBoundingClientRect().left || 0;
      const newWidth = Math.max(280, Math.min(e.clientX - sidebarLeft, window.innerWidth * 0.5, 600));
      setSidebarWidth(newWidth);
    };

    const handleMouseUp = () => {
      if (isDragging) setIsDragging(false);
    };

    if (isDragging) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    } else {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    }

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [isDragging]);

  // Gemini AI States
  const [isGeminiPopoverOpen, setIsGeminiPopoverOpen] = useState(false);
  const [isGeminiProcessing, setIsGeminiProcessing] = useState(false);
  const [transcribingIds, setTranscribingIds] = useState<Record<string, boolean>>({});
  const [analyzingImageIds, setAnalyzingImageIds] = useState<Record<string, boolean>>({});
  const [geminiSuggestion, setGeminiSuggestion] = useState<string | null>(null);
  const [aiSuggestionsList, setAiSuggestionsList] = useState<string[]>([]);
  const [geminiModalState, setGeminiModalState] = useState<{
    isOpen: boolean;
    originalText: string;
    suggestedText: string;
    intent: 'grammar' | 'sales' | 'enchant' | 'support' | 'analyze' | null;
    analysisMetadata?: {
      analyzed_from?: string;
      analyzed_until?: string;
      analyzed_from_text?: string;
      analyzed_until_text?: string;
      period_label?: string;
      is_incremental?: boolean;
      previous_note_id?: string;
    };
  }>({
    isOpen: false,
    originalText: '',
    suggestedText: '',
    intent: null
  });

  const [geminiPopoverSubView, setGeminiPopoverSubView] = useState<'main' | 'analyze_period'>('main');
  const [selectedAnalyzePeriod, setSelectedAnalyzePeriod] = useState<'incremental' | '2h' | '24h' | '3d' | '7d' | 'all'>('incremental');
  const [transcriptionProgressText, setTranscriptionProgressText] = useState<string | null>(null);

  // AI Reasoning Corrections States
  const [isReasoningModalOpen, setIsReasoningModalOpen] = useState(false);
  const [reasoningBotMessage, setReasoningBotMessage] = useState<any>(null);
  const [reasoningUserQuery, setReasoningUserQuery] = useState('');
  const [reasoningCorrectedText, setReasoningCorrectedText] = useState('');
  const [isSavingReasoning, setIsSavingReasoning] = useState(false);
  const [isHelperLoading, setIsHelperLoading] = useState(false);
  const [helperActionActive, setHelperActionActive] = useState<string | null>(null);

  // Enhanced Cockpit RAG & Humanization states
  const [activeLeftTab, setActiveLeftTab] = useState<'context' | 'manual'>('context');
  const [correctionsList, setCorrectionsList] = useState<any[]>([]);
  const [searchCorrectionQuery, setSearchCorrectionQuery] = useState('');
  const [isLoadingCorrections, setIsLoadingCorrections] = useState(false);
  const [ragDocInfo, setRagDocInfo] = useState<any>(null);
  const [isLoadingRagDoc, setIsLoadingRagDoc] = useState(false);
  const [activeMobileTab, setActiveMobileTab] = useState<'editor' | 'reference'>('editor');
  const [conversationContextSummary, setConversationContextSummary] = useState('');
  const [isContextSummaryLoading, setIsContextSummaryLoading] = useState(false);

  const getHumanizationScore = (text: string) => {
    if (!text || typeof text !== 'string') return { score: 0, tips: [], level: 'Baixo', color: 'text-red-400', bg: 'bg-red-500/10' };
    
    let score = 30; // base score for writing anything
    const tips: { type: 'good' | 'warning' | 'info'; text: string }[] = [];
    
    const trimmed = text.trim();
    
    // 1. Emojis
    const emojiRegex = /[\uD800-\uDBFF][\uDC00-\uDFFF]|\p{Emoji_Presentation}|\p{Emoji}\uFE0F/gu;
    const emojiMatches = trimmed.match(emojiRegex);
    const emojiCount = emojiMatches ? emojiMatches.length : 0;
    
    if (emojiCount > 0) {
      if (emojiCount > 5) {
        score += 5;
        tips.push({ type: 'warning', text: 'Muitos emojis! Tente usar de 1 a 3 para manter o profissionalismo.' });
      } else {
        score += 20;
        tips.push({ type: 'good', text: 'Excelente! O uso de emojis deixa a resposta mais calorosa.' });
      }
    } else {
      tips.push({ type: 'info', text: 'Adicione pelo menos um emoji amigável (ex: 😊, 👍, Combinado!).' });
    }

    // 2. Conversational words & Warm Greetings
    const warmWords = [
      'oi', 'ola', 'tudo bem', 'bom dia', 'boa tarde', 'boa noite', 
      'com certeza', 'claro', 'perfeito', 'combinado', 'pode deixar', 
      'sem problemas', 'deixa comigo', 'vou te ajudar', 'prazer', 
      'obrigado', 'obrigada', 'valeu', 'abraço', 'disponha'
    ];
    const lowerText = trimmed.toLowerCase();
    const foundWarm = warmWords.filter(w => lowerText.includes(w));
    if (foundWarm.length > 0) {
      score += Math.min(25, foundWarm.length * 10);
      tips.push({ type: 'good', text: `Tom amigável detectado com: "${foundWarm.slice(0, 3).join(', ')}".` });
    } else {
      tips.push({ type: 'info', text: 'Use palavras calorosas como "Com certeza!", "Pode deixar!", ou "Olá, tudo bem?".' });
    }

    // 3. Empathy & Active Listening
    const empathyWords = [
      'entendo', 'compreendo', 'peço desculpas', 'desculpa', 'perdão', 
      'sinto muito', 'vou resolver', 'verificando', 'ajudar'
    ];
    const foundEmpathy = empathyWords.filter(w => lowerText.includes(w));
    if (foundEmpathy.length > 0) {
      score += 15;
      tips.push({ type: 'good', text: 'Empatia e escuta ativa presentes na resposta.' });
    }

    // 4. Robotic / Formal Words (Negative)
    const roboticWords = [
      { word: 'prezado', suggestion: 'usar o nome do cliente ou "olá"' },
      { word: 'procedimento', suggestion: 'dizer "etapa" ou explicar o que será feito' },
      { word: 'conforme solicitado', suggestion: 'dizer "como você pediu" ou "aqui está"' },
      { word: 'estarei verificando', suggestion: 'dizer "já vou verificar" ou "estou verificando"' },
      { word: 'aguarde um instante', suggestion: 'dizer "um segundinho, por favor" ou "só um momento"' },
      { word: 'aguarde um momento', suggestion: 'dizer "só um minutinho"' },
      { word: 'infelizmente não', suggestion: 'oferecer uma alternativa de forma positiva' },
      { word: 'transferido', suggestion: 'dizer "vou te conectar com..."' },
      { word: 'sistema', suggestion: 'evitar mencionar "o sistema"' }
    ];
    let foundRobotic = false;
    roboticWords.forEach(rw => {
      if (rw.word && lowerText.includes(rw.word)) {
        score -= 15;
        foundRobotic = true;
        tips.push({ type: 'warning', text: `Evite "${rw.word}". Sugestão: ${rw.suggestion}.` });
      }
    });
    if (!foundRobotic && trimmed.length > 10) {
      score += 15;
      tips.push({ type: 'good', text: 'Linguagem natural e livre de termos corporativos engessados.' });
    }

    // 5. Length
    if (trimmed.length > 250) {
      score -= 10;
      tips.push({ type: 'info', text: 'Mensagem longa. Parágrafos curtos facilitam a leitura no WhatsApp.' });
    } else if (trimmed.length > 20 && trimmed.length <= 180) {
      score += 15;
    }

    // Bound score
    score = Math.max(10, Math.min(100, score));

    let level = 'Excelente';
    let color = 'text-emerald-400';
    let bg = 'bg-emerald-500/10';
    
    if (score < 50) {
      level = 'Robótico / Frio';
      color = 'text-red-400';
      bg = 'bg-red-500/10';
    } else if (score < 80) {
      level = 'Neutro / Apenas OK';
      color = 'text-yellow-400';
      bg = 'bg-yellow-500/10';
    }

    return { score, tips, level, color, bg };
  };

  const loadCorrectionsAndRagStatus = async () => {
    setIsLoadingCorrections(true);
    setIsLoadingRagDoc(true);
    try {
      const tenantId = (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')) || localStorage.getItem('tenantId') || 'be05dcc0-3da2-4290-b826-65058d5a0b5e';
      const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';

      const corrRes = await fetch(`${ENGINE_URL}/api/v1/knowledge/corrections?tenant_id=${tenantId}`, {
        headers: { 'x-tenant-id': tenantId }
      });
      if (corrRes.ok) {
        const data = await corrRes.json();
        setCorrectionsList(data.corrections || []);
      }

      const docsRes = await fetch(`${ENGINE_URL}/api/v1/knowledge`, {
        headers: { 'x-tenant-id': tenantId }
      });
      if (docsRes.ok) {
        const docs = await docsRes.json();
        const manualDoc = docs.find((d: any) => d.name === "Manual de Raciocínio e Ajustes da I.A");
        setRagDocInfo(manualDoc || null);
      }
    } catch (e) {
      console.error('Erro ao carregar dados do cockpit RAG:', e);
    } finally {
      setIsLoadingCorrections(false);
      setIsLoadingRagDoc(false);
    }
  };

  const handleDeleteCorrection = async (id: string) => {
    if (!confirm('Deseja realmente excluir esta correção de raciocínio da IA?')) return;
    try {
      const tenantId = (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')) || localStorage.getItem('tenantId') || 'be05dcc0-3da2-4290-b826-65058d5a0b5e';
      const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';

      const res = await fetch(`${ENGINE_URL}/api/v1/knowledge/corrections/${id}`, {
        method: 'DELETE',
        headers: { 'x-tenant-id': tenantId }
      });

      if (res.ok) {
        setCorrectionsList(prev => prev.filter(c => c.id !== id));
        loadCorrectionsAndRagStatus();
      } else {
        const err = await res.json();
        alert(`Erro ao excluir correção: ${err.error || 'Erro desconhecido'}`);
      }
    } catch (e: any) {
      console.error(e);
      alert(`Falha ao conectar com o servidor: ${e.message}`);
    }
  };

  const getPrecedingContextMessages = () => {
    if (!activeChat?.messages || !reasoningBotMessage) return [];
    const idx = activeChat.messages.findIndex((m: any) => m.id === reasoningBotMessage.id);
    if (idx === -1) return [];
    const startIdx = Math.max(0, idx - 4);
    return activeChat.messages.slice(startIdx, idx);
  };

  const handleHelperAction = async (action: string, tone?: string) => {
    if (!reasoningUserQuery.trim() && action === 'suggest') {
      alert('Escreva a pergunta do cliente primeiro para que a IA possa sugerir a resposta.');
      return;
    }
    if (!reasoningCorrectedText.trim() && action !== 'suggest') {
      alert('Escreva ou selecione uma resposta antes de usar esta ferramenta.');
      return;
    }

    setIsHelperLoading(true);
    setHelperActionActive(action + (tone ? `-${tone}` : ''));
    try {
      const tenantId = (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')) || localStorage.getItem('tenantId') || 'be05dcc0-3da2-4290-b826-65058d5a0b5e';
      const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';

      const response = await fetch(`${ENGINE_URL}/api/v1/knowledge/corrections/helper`, {
        method: 'POST',
        headers: {
          'x-tenant-id': tenantId,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          text: reasoningCorrectedText || reasoningBotMessage?.text || '',
          action,
          tone,
          user_query: reasoningUserQuery
        })
      });

      if (response.ok) {
        const data = await response.json();
        if (data.success && data.text) {
          setReasoningCorrectedText(data.text);
        }
      } else {
        const errData = await response.json();
        alert(`Erro do assistente de IA: ${errData.error || 'Erro desconhecido'}`);
      }
    } catch (e: any) {
      console.error(e);
      alert(`Falha ao conectar com o assistente: ${e.message}`);
    } finally {
      setIsHelperLoading(false);
      setHelperActionActive(null);
    }
  };

  const handleOpenAlterarRaciocinio = (botMsg: any) => {
    setReasoningBotMessage(botMsg);
    setReasoningCorrectedText(botMsg.text || '');
    setActiveLeftTab('context');
    setActiveMobileTab('editor');
    setConversationContextSummary('');
    
    // Encontra a mensagem do cliente que antecede a mensagem do robô na conversa atual
    let query = '';
    if (activeChat?.messages) {
      const idx = activeChat.messages.findIndex((m: any) => m.id === botMsg.id);
      if (idx > 0) {
        for (let i = idx - 1; i >= 0; i--) {
          const prevMsg = activeChat.messages[i];
          if (prevMsg.sender !== 'bot' && prevMsg.sender !== 'human' && prevMsg.sender !== 'system' && prevMsg.text) {
            query = prevMsg.text;
            break;
          }
        }
      }
    }
    setReasoningUserQuery(query);
    setIsReasoningModalOpen(true);
    loadCorrectionsAndRagStatus();

    // Buscar resumo de contexto da conversa via helper API
    if (activeChat?.id) {
      setIsContextSummaryLoading(true);
      const tenantId = (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')) || localStorage.getItem('tenantId') || 'be05dcc0-3da2-4290-b826-65058d5a0b5e';
      const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';
      fetch(`${ENGINE_URL}/api/v1/knowledge/corrections/helper`, {
        method: 'POST',
        headers: {
          'x-tenant-id': tenantId,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          action: 'summarize-context',
          conversationId: activeChat.conv_id || activeChat.id
        })
      })
      .then(res => {
        if (res.ok) return res.json();
        throw new Error('Response not ok');
      })
      .then(data => {
        if (data.success && data.text) {
          setConversationContextSummary(data.text);
        }
      })
      .catch(err => console.error('Erro ao carregar sumário de contexto:', err))
      .finally(() => setIsContextSummaryLoading(false));
    }
  };

  useEffect(() => {
    (window as any).debugOpenAlterarRaciocinio = handleOpenAlterarRaciocinio;
  }, []);

  const handleSaveReasoningCorrection = async () => {
    if (!reasoningUserQuery.trim() || !reasoningCorrectedText.trim() || !reasoningBotMessage) return;
    
    setIsSavingReasoning(true);
    try {
      const tenantId = (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')) || localStorage.getItem('tenantId') || 'be05dcc0-3da2-4290-b826-65058d5a0b5e';
      const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';

      const response = await fetch(`${ENGINE_URL}/api/v1/knowledge/corrections`, {
        method: 'POST',
        headers: {
          'x-tenant-id': tenantId,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          user_query: reasoningUserQuery.trim(),
          original_response: reasoningBotMessage.text || '',
          corrected_response: reasoningCorrectedText.trim(),
          context_summary: conversationContextSummary.trim() || null
        })
      });

      if (response.ok) {
        setIsReasoningModalOpen(false);
        setReasoningBotMessage(null);
        setReasoningUserQuery('');
        setReasoningCorrectedText('');
        alert('Raciocínio atualizado com sucesso! A IA aprenderá com este exemplo.');
      } else {
        const errData = await response.json();
        alert(`Erro ao salvar correção: ${errData.error || 'Erro desconhecido'}`);
      }
    } catch (e: any) {
      console.error(e);
      alert(`Falha ao conectar com o servidor: ${e.message}`);
    } finally {
      setIsSavingReasoning(false);
    }
  };


  // Estados de Paginação Local Virtual
  const [contactPageLimit, setContactPageLimit] = useState(20);
  const contactListRef = useRef<HTMLDivElement>(null);

  const handleContactScroll = () => {
    if (!contactListRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = contactListRef.current;
    if (scrollHeight - scrollTop - clientHeight < 150) {
      setContactPageLimit(prev => prev + 20);
    }
  };

  const statusActionInFlightRef = useRef(false);
  const statusActionCooldownUntilRef = useRef(0);
  const statusActionCooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isStatusActionLocked, setIsStatusActionLocked] = useState(false);

  const activateStatusActionCooldown = useCallback((ms = 850) => {
    statusActionCooldownUntilRef.current = Date.now() + ms;
    setIsStatusActionLocked(true);
    if (statusActionCooldownTimerRef.current) {
      clearTimeout(statusActionCooldownTimerRef.current);
    }
    statusActionCooldownTimerRef.current = setTimeout(() => {
      statusActionCooldownTimerRef.current = null;
      if (!statusActionInFlightRef.current) {
        setIsStatusActionLocked(false);
      }
    }, ms);
  }, []);

  useEffect(() => {
    return () => {
      if (statusActionCooldownTimerRef.current) {
        clearTimeout(statusActionCooldownTimerRef.current);
      }
    };
  }, []);

  const executeResolve = async (contactId: string, reactivateAi: boolean, forceReactivateAi = false) => {
    // Limpa o estado de histórico expandido do ticket resolvido (para que uma futura nova conversa abra em 'today')
    delete expandedHistoryByChatRef.current[contactId];
    const realTargetIdForClear = getRealContactId(contactId);
    if (realTargetIdForClear) delete expandedHistoryByChatRef.current[realTargetIdForClear];
    if (searchOpenedChatId && (searchOpenedChatId === contactId || getRealContactId(searchOpenedChatId) === realTargetIdForClear)) {
      setSearchOpenedChatId(null);
    }

    // 1. Salva a posição de scroll atual da lista lateral de chats
    const currentScrollTop = contactListRef.current ? contactListRef.current.scrollTop : 0;

    // 1.2 Acha o próximo contato a ser selecionado ANTES de resolver a conversa
    const realTargetId = getRealContactId(contactId);
    const currentIndex = filteredContacts.findIndex(c => c.id === contactId || getRealContactId(c.id) === realTargetId);
    let nextContactId: string | null = null;
    if (currentIndex !== -1) {
      const remainingList = filteredContacts.filter(c => c.id !== contactId && getRealContactId(c.id) !== realTargetId);
      const nextContact = remainingList[currentIndex] || remainingList[currentIndex - 1] || remainingList[0];
      if (nextContact && isMatchingChannel(nextContact)) {
        nextContactId = nextContact.id;
      }
    }

    try {
      // 2. Atualização otimista atômica (resolve e abre o próximo chat em < 1ms) + persistência em background
      const resolvePromise = resolveConversation(contactId, reactivateAi, {
        nextActiveChatId: nextContactId,
        forceReactivateAi
      });

      if (nextContactId) {
        setActiveChat(nextContactId);
      }

      // 3. Restaura scroll sem layout thrashing
      const restoreScroll = () => {
        if (contactListRef.current) {
          contactListRef.current.scrollTop = currentScrollTop;
        }
      };
      restoreScroll();
      requestAnimationFrame(restoreScroll);

      return await resolvePromise;
    } catch (err: any) {
      alert('Erro ao resolver conversa: ' + (err.message || String(err)));
    }
  };

  const handleReopenConversation = async (contactId: string) => {
    if (
      shouldIgnoreRapidStatusAction({
        inFlight: statusActionInFlightRef.current,
        cooldownUntil: statusActionCooldownUntilRef.current
      })
    ) {
      return;
    }

    statusActionInFlightRef.current = true;
    setIsStatusActionLocked(true);
    try {
      await reopenConversation(contactId);
      activateStatusActionCooldown(700);
    } finally {
      statusActionInFlightRef.current = false;
      if (Date.now() >= statusActionCooldownUntilRef.current) {
        setIsStatusActionLocked(false);
      }
    }
  };

  const handleResolveConversation = async (contactId: string) => {
    if (
      shouldIgnoreRapidStatusAction({
        inFlight: statusActionInFlightRef.current,
        cooldownUntil: statusActionCooldownUntilRef.current
      })
    ) {
      return;
    }

    statusActionInFlightRef.current = true;
    setIsStatusActionLocked(true);
    let didResolveOrAutoAdvance = false;

    try {
    const contact = contacts.find(c => c.id === contactId);
    if (contact) {
      // 1. Resolve empresas vinculadas via índices em memória O(1)
      const linkedCompanies = resolveLinkedCompaniesFast(contact);

      const isDirectCompany = !!(contact.fantasy_name || (contact.document_type === 'cnpj' && (contact.custom_name || contact.name)));
      const hasCnpj = !!(contact.document_number || linkedCompanies.some((c: any) => !!c.document_number));

      // Se for uma empresa direta ou possuir empresas vinculadas, mas NENHUMA tiver CNPJ cadastrado
      if ((isDirectCompany || linkedCompanies.length > 0) && !hasCnpj) {
        const targetComp = linkedCompanies[0] || contact;
        alert(`O CNPJ da empresa "${targetComp.fantasy_name || targetComp.name}" é obrigatório para resolver o ticket. Por favor, cadastre o CNPJ na ficha da empresa.`);
        setCompanyDetailsOpen(targetComp);
        return;
      }

      // Verifica ticket_mode/hide_ticket_modal instantaneamente via cache em memória (0ms), sem bloquear clique
      const instId = contact.instance_id || useChatStore.getState().tenantInfo?.evolution_api_instance;
      if (instId) {
        try {
          const tenantId = useChatStore.getState().tenantInfo?.id;
          const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
          let instData: { ticket_mode?: boolean; hide_ticket_modal?: boolean } | null =
            instanceCache.getTicketConfig(instId) || null;

          if (!instData) {
            const rawMatch = (rawInstances || []).find(
              (i: any) => i.id === instId || i.display_name === instId || i.whatsapp_name === instId
            ) as any;
            if (rawMatch && (rawMatch.ticket_mode !== undefined || rawMatch.hide_ticket_modal !== undefined)) {
              instData = {
                ticket_mode: Boolean(rawMatch.ticket_mode),
                hide_ticket_modal: Boolean(rawMatch.hide_ticket_modal)
              };
            }
          }

          if (!instData) {
            const resolvedUuid = uuidRegex.test(instId)
              ? instId
              : (instanceCache.getId(instId) || (tenantId ? await resolveInstanceUuid(tenantId, instId) : null));
            const targetInstId = resolvedUuid || instId;

            let instQuery = supabase
              .from('whatsapp_instances')
              .select('id, display_name, api_key, ticket_mode, hide_ticket_modal');

            if (uuidRegex.test(targetInstId)) {
              instQuery = instQuery.eq('id', targetInstId);
            } else if (tenantId) {
              instQuery = instQuery.eq('tenant_id', tenantId).or(`display_name.eq.${targetInstId},whatsapp_name.eq.${targetInstId}`);
            }

            const { data: fetchedInst } = await instQuery.maybeSingle();
            if (fetchedInst) {
              instData = {
                ticket_mode: Boolean(fetchedInst.ticket_mode),
                hide_ticket_modal: Boolean(fetchedInst.hide_ticket_modal)
              };
              if (fetchedInst.id) {
                instanceCache.set(fetchedInst.id, fetchedInst.display_name || '', fetchedInst.api_key || '', undefined, undefined, instData);
              }
            }
          }

          if (instData?.ticket_mode) {
            if (instData?.hide_ticket_modal) {
              const realContactId = contactId.includes('_') ? contactId.split('_')[0] : contactId;
              const memTicket = activeTicket?.contact_id === realContactId && activeTicket?.status === 'open'
                ? activeTicket
                : null;

              // Fecha e muda de tela instantaneamente (< 50ms) preservando pausa definitiva ou janela recente humana (30m)
              const preserveHumanPause = shouldPreserveHumanAiPauseOnResolve(contact);
              const resolveResultPromise = executeResolve(contactId, !preserveHumanPause, false);
              didResolveOrAutoAdvance = true;

              // Análise de IA e enriquecimento do ticket correm 100% em background
              (async () => {
                try {
                  const resObj = await resolveResultPromise;
                  const dbTicket = memTicket || resObj?.closedTicket;
                  if (!dbTicket?.id) return;

                  const stats = await calculateFinalStats(contactId, dbTicket);
                  const { data: ticketMsgs } = await supabase
                    .from('messages')
                    .select('id, text_content, sender_type, timestamp, raw_payload, transcription, message_type, media_url')
                    .eq('conversation_id', (contact.conv_id && /^[0-9a-f-]{36}$/i.test(contact.conv_id)) ? contact.conv_id : '00000000-0000-0000-0000-000000000000')
                    .gte('timestamp', dbTicket.opened_at)
                    .order('timestamp', { ascending: true });

                  const processedMsgs = [];
                  for (const m of (ticketMsgs || [])) {
                    let text = typeof m.text_content === 'string' ? m.text_content.trim() : '';
                    const isAudio = m.message_type === 'audio' || text === '🎵 Áudio';

                    if (isAudio) {
                      if (m.transcription) {
                        text = `🎵 Áudio (Transcrito): "${m.transcription}"`;
                      } else if (m.media_url) {
                        if (geminiService.isConfigured()) {
                          try {
                            const transcribedText = await geminiService.transcribeAudio(m.media_url);
                            await supabase
                              .from('messages')
                              .update({ transcription: transcribedText })
                              .eq('id', m.id);

                            text = `🎵 Áudio (Transcrito): "${transcribedText}"`;
                            m.transcription = transcribedText;
                          } catch (audioErr: any) {
                            console.warn("Falha transitória ao transcrever áudio na análise silenciosa:", audioErr?.message || audioErr);
                            text = `🎵 Áudio (Transcrição indisponível)`;
                          }
                        } else {
                          text = `🎵 Áudio (Transcrição pausada - IA não configurada)`;
                        }
                      } else {
                        text = `🎵 Áudio (Mídia indisponível)`;
                      }
                    }

                    let isHuman = m.sender_type === 'human';
                    if (!isHuman && text) {
                      const matchAsterisk = text.match(/^\*([^*:\n]+):\*/);
                      if (matchAsterisk) {
                        isHuman = true;
                      }
                    }
                    processedMsgs.push({
                      sender: isHuman ? 'human' : 'client',
                      text: text,
                      timestamp: new Date(m.timestamp).toLocaleString('pt-BR')
                    });
                  }

                  const currentUserEmail = typeof window !== 'undefined' ? (localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email')) : null;
                  const currentUserName = typeof window !== 'undefined' ? (localStorage.getItem('current_user_name') || sessionStorage.getItem('current_user_name')) : null;
                  const operatorName = currentUserName || currentUserEmail || 'Atendente';

                  let problemDesc = dbTicket.problem_description || '';
                  let resolution = 'Resolvido pelo atendente.';
                  let summaryText = '';
                  let problemsChecklist: any[] = [];
                  let errorLog: string | null = null;

                  if (geminiService.isConfigured()) {
                    try {
                      const result = await geminiService.generateTicketAnalysis({
                        opened_at: new Date(dbTicket.opened_at).toLocaleString('pt-BR'),
                        closed_at: new Date().toLocaleString('pt-BR'),
                        operators: stats.operators || [],
                        closed_by: operatorName,
                        messages: processedMsgs
                      });
                      if (result.problem_description) problemDesc = result.problem_description;
                      if (result.summary) summaryText = result.summary;
                      if (result.problems_checklist) problemsChecklist = result.problems_checklist;
                      if (result.resolution_summary) resolution = result.resolution_summary;
                      if (result.error_log) errorLog = result.error_log;
                    } catch (geminiErr: any) {
                      console.warn('Falha transitória na análise silenciosa do Gemini:', geminiErr?.message || geminiErr);
                      errorLog = geminiErr?.message || String(geminiErr);
                    }
                  } else {
                    errorLog = "Chave de API do Gemini não configurada nas Configurações.";
                  }

                  const finalStats = {
                    ...stats,
                    summary: summaryText,
                    checklist: problemsChecklist,
                    closed_by: operatorName,
                    error_log: errorLog
                  };
                  await useChatStore.getState().resolveActiveTicket(dbTicket.id, problemDesc, resolution, finalStats);
                } catch (bgErr) {
                  console.error('Erro no processamento silencioso do ticket:', bgErr);
                }
              })();
              return;
            } else {
              setResolvingTicketContactId(contactId);
              return;
            }
          }
        } catch (e) {
          console.error('Erro ao verificar ticket_mode da instância:', e);
        }
      }
    }

    const preserveHumanPause = shouldPreserveHumanAiPauseOnResolve(contact);
    didResolveOrAutoAdvance = true;
    await executeResolve(contactId, !preserveHumanPause, false);
    } finally {
      statusActionInFlightRef.current = false;
      if (didResolveOrAutoAdvance) {
        activateStatusActionCooldown(850);
      } else if (Date.now() >= statusActionCooldownUntilRef.current) {
        setIsStatusActionLocked(false);
      }
    }
  };

  const handlePrepareDraftChat = async (phoneNumber: string, targetInstance?: string | null) => {
    let cleanPhone = phoneNumber.replace(/\D/g, '');
    if (!cleanPhone) return;
    
    if (cleanPhone.length <= 11) {
      cleanPhone = '55' + cleanPhone;
    } else if (cleanPhone.length > 11 && !cleanPhone.startsWith('55')) {
      cleanPhone = '55' + cleanPhone;
    }
    
    const jid = `${cleanPhone}@s.whatsapp.net`;
    const properInstance = targetInstance || activeChannelFilter || connectedInstanceName;

    // 1. Se o contato já existe na memória local, prioriza a caixa ativa
    const existingInStore = contacts.find(c => {
      const isMatch = c.phone === cleanPhone || c.whatsapp_jid === jid || c.id === cleanPhone || c.id.startsWith(cleanPhone);
      if (!isMatch) return false;
      if (!properInstance || properInstance === 'all' || properInstance === 'default') return true;
      const cInst = c.instance_id || (c.id && c.id.includes('_') ? c.id.split('_')[1] : null);
      return cInst === properInstance;
    }) || contacts.find(c => c.phone === cleanPhone || c.whatsapp_jid === jid || c.id === cleanPhone || c.id.startsWith(cleanPhone));

    if (existingInStore) {
      const targetInst = properInstance || getStrictInstance(existingInStore) || connectedInstanceName || 'default';
      const realId = getRealContactId(existingInStore.id);
      const targetChatId = targetInst && targetInst !== 'all' && targetInst !== 'default' ? `${realId}_${targetInst}` : existingInStore.id;

      if (!contacts.some(c => c.id === targetChatId)) {
        useChatStore.getState().upsertContactLocally({
          ...existingInStore,
          id: targetChatId,
          instance_id: targetInst
        });
      }

      setActiveChat(targetChatId);
      if (targetInst) {
        useChatStore.getState().loadHistoricalMessages(targetChatId, targetInst);
      }
      setSearchTerm('');
      setDraftNewChat(null);
      setTimeout(() => {
        textareaRef.current?.focus();
      }, 150);
      return;
    }

    setIsCreatingContact(true);
    try {
      const tenantId = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id') || tenantInfo?.id;
      let contactToSelect: any = null;

      if (tenantId) {
        // 2. Consulta a existência do contato no banco de dados Supabase
        const { data: dbContact } = await supabase
          .from('contacts')
          .select('*')
          .eq('tenant_id', tenantId)
          .or(`phone.eq.${cleanPhone},whatsapp_jid.eq.${jid}`)
          .maybeSingle();

        if (dbContact) {
          contactToSelect = dbContact;
        } else {
          // 3. Cria automaticamente o contato no banco de dados se não existir
          const formatted = formatPhoneNumber(cleanPhone.length > 11 ? cleanPhone.slice(2) : cleanPhone) || cleanPhone;
          const { data: newContact, error: insertErr } = await supabase
            .from('contacts')
            .insert({
              tenant_id: tenantId,
              instance_id: properInstance || null,
              name: formatted,
              phone: cleanPhone,
              whatsapp_jid: jid,
              bot_status: 'active'
            })
            .select()
            .maybeSingle();

          if (newContact && !insertErr) {
            contactToSelect = newContact;
          }
        }
      }

      if (contactToSelect) {
        const targetInst = properInstance || contactToSelect.instance_id || connectedInstanceName || 'default';
        const realId = getRealContactId(contactToSelect.id);
        const targetChatId = targetInst && targetInst !== 'all' && targetInst !== 'default' ? `${realId}_${targetInst}` : contactToSelect.id;

        useChatStore.getState().upsertContactLocally({
          ...contactToSelect,
          id: targetChatId,
          instance_id: targetInst
        });
        setActiveChat(targetChatId);
        if (targetInst) {
          useChatStore.getState().loadHistoricalMessages(targetChatId, targetInst);
        }
        setSearchTerm('');
        setDraftNewChat(null);
      } else {
        // Fallback em modo rascunho temporário caso a persistência direta falhe
        const formatted = formatPhoneNumber(cleanPhone.length > 11 ? cleanPhone.slice(2) : cleanPhone) || cleanPhone;
        setDraftNewChat({
          phone: cleanPhone,
          formattedPhone: formatted,
          instanceId: properInstance || null
        });
        useChatStore.setState({ activeChatId: null });
        setSearchTerm('');
      }
    } catch (err) {
      console.error('[handlePrepareDraftChat] Erro ao buscar ou criar contato:', err);
      const formatted = formatPhoneNumber(cleanPhone.length > 11 ? cleanPhone.slice(2) : cleanPhone) || cleanPhone;
      setDraftNewChat({
        phone: cleanPhone,
        formattedPhone: formatted,
        instanceId: properInstance || null
      });
      useChatStore.setState({ activeChatId: null });
      setSearchTerm('');
    } finally {
      setIsCreatingContact(false);
      setTimeout(() => {
        textareaRef.current?.focus();
      }, 150);
    }
  };

  const handleSendDraftMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draftNewChat || isSendingRef.current) return;
    if (!inputText.trim() && !pendingMediaToSend) return;

    const cleanPhone = draftNewChat.phone;
    const jid = `${cleanPhone}@s.whatsapp.net`;
    const tenantId = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id') || tenantInfo?.id;
    const properInstance = draftNewChat.instanceId || activeChannelFilter || connectedInstanceName;

    // Alerta de instância offline
    if (properInstance && instancesStatus[properInstance] && instancesStatus[properInstance] !== 'connected' && instancesStatus[properInstance] !== 'connected_local') {
      if (instancesStatus[properInstance] === 'connecting') {
        alert('A conexão está sendo restabelecida automaticamente. Aguarde alguns instantes antes de enviar.');
      } else {
        alert('Instância offline. Conecte-a para enviar mensagens.');
      }
      return;
    }

    isSendingRef.current = true;
    setIsSendingMessage(true);
    const savedDraftText = inputText;

    try {
      // 1. Criar ou buscar contato no Supabase SOMENTE NO MOMENTO DO ENVIO DA MENSAGEM
      let { data: existingContact } = await supabase
        .from('contacts')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('phone', cleanPhone)
        .maybeSingle();

      if (!existingContact) {
        const { data: newContact, error } = await supabase.from('contacts').insert({
          tenant_id: tenantId,
          instance_id: properInstance || null,
          name: draftNewChat.formattedPhone || cleanPhone,
          phone: cleanPhone,
          whatsapp_jid: jid,
          bot_status: 'active'
        }).select().single();

        if (newContact && !error) {
          existingContact = newContact;
        } else {
          console.error('Erro ao criar contato:', error);
          alert('Erro ao criar contato na base.');
          return;
        }
      }

      // 2. Criar ou buscar conversa no Supabase SOMENTE NO MOMENTO DO ENVIO (na caixa correta)
      let convQuery = supabase
        .from('conversations')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('contact_id', existingContact.id);

      if (properInstance) {
        convQuery = convQuery.eq('instance_id', properInstance);
      }

      let { data: existingConv } = await convQuery.maybeSingle();

      if (!existingConv) {
        const { data: newConv } = await supabase.from('conversations').insert({
          tenant_id: tenantId,
          contact_id: existingContact.id,
          instance_id: properInstance || null,
          status: 'open',
          unread_count: 0,
          last_message_preview: inputText.trim() || 'Mídia enviada',
          last_message_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          priority: 'medium',
          ai_paused: true
        }).select().single();
        existingConv = newConv;
      } else if (existingConv.status === 'resolved' || existingConv.status === 'closed') {
        await supabase
          .from('conversations')
          .update({ status: 'open', updated_at: new Date().toISOString() })
          .eq('id', existingConv.id);
      }

      // 3. Atualiza a lista de contatos no store
      await useChatStore.getState().fetchInitialData();

      const targetInstanceId = properInstance || existingContact.instance_id || 'default';
      const targetCompositeId = `${existingContact.id}_${targetInstanceId}`;

      // 4. Dispara o envio da mensagem
      let finalMessageText = inputText;
      if (replyMessage) {
        const shortQuote = replyMessage.text.length > 80 ? replyMessage.text.substring(0, 80) + '...' : replyMessage.text;
        finalMessageText = `> *Mensagem Citada:* "${shortQuote}"\n\n${inputText}`;
      }

      setInputText('');
      setReplyMessage(null);

      if (pendingMediaToSend) {
        const mediaInfo = pendingMediaToSend;
        setPendingMediaToSend(null);
        await useChatStore.getState().sendMediaFromUrl(
          targetCompositeId,
          mediaInfo.url,
          mediaInfo.type,
          properInstance as string,
          finalMessageText,
          mediaInfo.name,
          mediaInfo.cannedResponseType
        );
      } else {
        await sendHumanMessage(targetCompositeId, finalMessageText, properInstance as string);
      }

      // 5. Ativa o novo chat e limpa o modo rascunho
      setActiveChat(targetCompositeId);
      setDraftNewChat(null);
      setSendErrorBanner(null);
    } catch (err: any) {
      console.error('Erro ao enviar mensagem no modo rascunho:', err);
      setInputText(savedDraftText);
      if (textareaRef.current) {
        textareaRef.current.value = savedDraftText;
        textareaRef.current.style.height = 'auto';
        setTimeout(() => textareaRef.current?.focus(), 50);
      }
      setSendErrorBanner({
        text: savedDraftText,
        error: err?.message || 'Falha ao enviar mensagem para nova conversa.',
        contactId: activeChatId || '',
        instanceName: properInstance as string,
        timestamp: Date.now()
      });
      window.dispatchEvent(new CustomEvent('toast', { detail: { message: `Não foi possível enviar a mensagem: ${err?.message || err}. O texto foi restaurado no campo.`, type: 'error', duration: 7000 } }));
    } finally {
      isSendingRef.current = false;
      setIsSendingMessage(false);
    }
  };
  
  useEffect(() => {
    const closeCb = () => {
       setFilterContextMenu(null);
       setActiveMsgDropdown(null);
       setActiveDropdown(null);
    };
    window.addEventListener('click', closeCb);
    return () => window.removeEventListener('click', closeCb);
  }, []);

  // Seleção estrita de chat ativo garantindo isolamento absoluto por empresa ativa e caixa comercial (activeChannelFilter)
  const activeChat = useMemo(() => {
    if (!activeChatId) return null;

    const scopedContacts = contacts.filter(c => isContactInActiveTenant(c));

    // 1. Prioridade: correspondência exata de ID (composto ou simples) que satisfaça a caixa ativa selecionada
    let found = scopedContacts.find(c => (c.id === activeChatId || c.conv_id === activeChatId) && isMatchingChannel(c));

    // 2. Fallback: correspondência por realContactId MAS ESTRITAMENTE DENTRO DA CAIXA ATIVA SELECIONADA
    if (!found) {
      const realId = getRealContactId(activeChatId);
      found = scopedContacts.find(c => getRealContactId(c.id) === realId && isMatchingChannel(c));
    }

    // 3. Somente se activeChannelFilter estiver em 'all' ou não configurado, aceita correspondência global (ainda restrita à empresa ativa)
    if (!found && (!activeChannelFilter || activeChannelFilter === 'all')) {
      found = scopedContacts.find(c => c.id === activeChatId || c.conv_id === activeChatId)
        || scopedContacts.find(c => getRealContactId(c.id) === getRealContactId(activeChatId));
    }

    return found || null;
  }, [contacts, activeChatId, isMatchingChannel, activeChannelFilter, isContactInActiveTenant]);

  // Efeito protetor: se activeChatId foi definido mas não pertence à caixa atual, limpa a seleção para evitar resíduo fantasma
  useEffect(() => {
    if (activeChatId && !activeChat && !draftNewChat && !isOpeningNotificationChat && !useChatStore.getState().isOpeningNotificationChat) {
      useChatStore.setState({ activeChatId: null, activeTicket: null });
    }
  }, [activeChatId, activeChat, draftNewChat, isOpeningNotificationChat]);

  // Badge vivo da Auto-Resolução Inteligente (respeita override da caixa selecionada quando aplicável)
  const ticketAutoResolveBadgeInfo = useMemo(() => {
    const baseCfg = normalizeTicketAutoResolveConfig(
      tenantInfo?.settings?.ticket_auto_resolve,
      { name: tenantInfo?.name, settings: tenantInfo?.settings }
    );
    const activeInstUuid =
      activeChannelFilter && activeChannelFilter !== 'all'
        ? (instanceCache.getId(activeChannelFilter) || activeChannelFilter)
        : null;
    const effectiveCfg = resolveEffectiveInboxAutoResolveConfig(baseCfg, activeInstUuid);
    return {
      enabled: effectiveCfg.enabled,
      compactLabel: formatTicketAutoResolveStatusBadge(effectiveCfg, true)
    };
  }, [tenantInfo?.settings, tenantInfo?.name, activeChannelFilter]);

  // Estado em tempo real (tick de 30s) do Recado / Recesso Programado da IA
  const [periodNoticeNowMs, setPeriodNoticeNowMs] = useState<number>(() => Date.now());
  useEffect(() => {
    const refreshPeriodClock = () => setPeriodNoticeNowMs(Date.now());
    const timer = window.setInterval(refreshPeriodClock, 30_000);
    window.addEventListener('focus', refreshPeriodClock);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshPeriodClock);
    };
  }, []);

  const periodNoticeEval = useMemo(
    () => evaluateAiPeriodNotice(tenantInfo?.settings?.ai_period_notice, periodNoticeNowMs),
    [tenantInfo?.settings?.ai_period_notice, periodNoticeNowMs]
  );

  // Tela Clean 100% em Monitores Passivos: Quando o Modo Ticket está ativo e a conversa aberta no painel direito
  // transita remotamente de aberta (bot/open/pending/unassigned) para resolvida/fechada (via Auto-Resolução ou outro operador),
  // avança suavemente para o próximo ticket aberto da fila — ou limpa para `null` quando restam 0 tickets (Tickets 0)!
  const prevActiveChatResolutionRef = useRef<{ chatKey: string | null; status: string | null }>({
    chatKey: null,
    status: null
  });

  useEffect(() => {
    const currentChatKey = activeChat ? (activeChat.id || activeChat.conv_id || null) : null;
    const currentStatus = activeChat ? (activeChat.conv_status || (activeChat as any).status || null) : null;
    const prev = prevActiveChatResolutionRef.current;

    const isPinnedFromSearch = Boolean(
      activeChat &&
        searchOpenedChatId &&
        (activeChat.id === searchOpenedChatId ||
          (activeChat.conv_id && activeChat.conv_id === searchOpenedChatId))
    );

    if (
      shouldAutoAdvanceResolvedActiveChat({
        ticketMode,
        prevChatKey: prev.chatKey,
        currentChatKey,
        prevStatus: prev.status,
        currentStatus,
        hasDraftInput: Boolean(inputText.trim()),
        isPinnedFromSearch,
        hasActiveSearchTerm: Boolean(searchTerm.trim()),
        isClosedTicketsView: Boolean(isClosedTicketsOpen)
      })
    ) {
      const nextTicket = filteredContacts.find(
        (c) =>
          c.id !== activeChat?.id &&
          (!activeChat?.conv_id || c.conv_id !== activeChat.conv_id)
      );
      const nextId = nextTicket?.id ?? null;
      prevActiveChatResolutionRef.current = {
        chatKey: nextId,
        status: nextTicket ? (nextTicket.conv_status || (nextTicket as any).status || null) : null
      };
      setActiveChat(nextId);
      return;
    }

    prevActiveChatResolutionRef.current = {
      chatKey: currentChatKey,
      status: currentStatus
    };
  }, [
    activeChat,
    ticketMode,
    inputText,
    searchOpenedChatId,
    searchTerm,
    isClosedTicketsOpen,
    filteredContacts,
    setActiveChat
  ]);

  // Reconciliação Reativa Pós-Timeout: Se o servidor concluiu o envio em voo logo após o corte de timeout HTTP do navegador
  // e a bolha oficial chegou via Realtime na conversa, fecha automaticamente o banner de erro e limpa o texto restaurado
  // idêntico no campo para impedir que o operador reenvie a mesma mensagem duplicada.
  useEffect(() => {
    if (!sendErrorBanner || !activeChat || sendErrorBanner.contactId !== activeChatId) return;
    const check = hasOutboundMessageArrivedAfterAttempt({
      messages: activeChat.messages || [],
      targetText: sendErrorBanner.text,
      attemptStartedAtMs: sendErrorBanner.startedAtMs || (sendErrorBanner.timestamp - 30000),
      clientMessageId: sendErrorBanner.diagnostic?.clientMessageId || ''
    });
    if (!check.arrived) return;

    const restoredText = (sendErrorBanner.text || '').trim();
    pendingOutboundRetryRef.current = null;
    setSendErrorBanner(null);

    if (restoredText && inputText.trim() === restoredText) {
      setInputText('');
      if (textareaRef.current) {
        textareaRef.current.value = '';
        textareaRef.current.style.height = 'auto';
      }
      if (activeChatId) draftsRef.current[activeChatId] = '';
    }

    window.dispatchEvent(new CustomEvent('toast', {
      detail: {
        message: 'Mensagem confirmada e entregue no WhatsApp!',
        type: 'success',
        duration: 3500
      }
    }));
  }, [activeChat?.messages, activeChatId, sendErrorBanner, inputText]);

  // Sincronização em tempo real do contato ativo com a ponte bidirecional XPoint Remote (somente quando habilitado para a empresa)
  const {
    isRemoteAccessEnabled,
    isOpen: isXPointRemoteOpen,
    widthMode: xpointRemoteWidthMode,
    customWidthPx: xpointRemoteCustomWidth,
    togglePanel: toggleXPointRemotePanel,
    setActiveContext: setXPointRemoteActiveContext,
    activeContext: xpointRemoteActiveContext,
    activeResolvedInfo: xpointRemoteResolvedInfo,
    activeContactSession: xpointRemoteActiveSession,
    companyMachines: xpointCompanyMachines,
  } = useXPointRemoteBridge();

  useEffect(() => {
    if (!isRemoteAccessEnabled) {
      setXPointRemoteActiveContext(resolveContactRemoteContext(null, [], [], tenantInfo?.id));
      return;
    }
    const remoteCtx = resolveContactRemoteContext(
      activeChat,
      allCompanies,
      useChatStore.getState().contacts,
      tenantInfo?.id
    );
    setXPointRemoteActiveContext(remoteCtx);
  }, [
    isRemoteAccessEnabled,
    tenantInfo?.id,
    activeChat?.id,
    activeChat?.conv_id,
    activeChat?.document_number,
    activeChat?.document_type,
    activeChat?.fantasy_name,
    activeChat?.custom_name,
    activeChat?.name,
    activeChat?.phone,
    activeChat?.company_ids,
    allCompanies,
    setXPointRemoteActiveContext,
  ]);

  // Deep-link e clique em Notificações Web Push / Background: seleciona a Caixa exata e abre a Conversa apontada
  const lastHandledNotifRef = useRef<string | null>(null);
  useEffect(() => {
    const consumePendingTargetFromIndexedDB = () => {
      try {
        if (typeof indexedDB === 'undefined') return;
        const req = indexedDB.open('ChatBootSWConfig', 1);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('userConfig')) return;
          const tx = db.transaction('userConfig', 'readwrite');
          const store = tx.objectStore('userConfig');
          const getReq = store.get('pendingNotificationTarget');
          getReq.onsuccess = () => {
            const pending = getReq.result;
            if (pending && (pending.conversationId || pending.contactId || pending.contactPhone)) {
              const ageMs = Date.now() - (pending.timestamp || 0);
              store.delete('pendingNotificationTarget');
              if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
                navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_PENDING_NOTIFICATION_TARGET' });
              }
              if (ageMs < 90000) {
                const dedupKey = `${pending.conversationId || ''}_${pending.instanceId || ''}_${pending.contactId || ''}_${Math.floor((pending.timestamp || Date.now()) / 2000)}`;
                if (lastHandledNotifRef.current !== dedupKey) {
                  lastHandledNotifRef.current = dedupKey;
                  useChatStore.getState().openConversationFromNotification(pending);
                }
              }
            }
          };
        };
      } catch (e) {
        console.warn('[Notification DeepLink] Erro ao ler IndexedDB:', e);
      }
    };

    const checkUrlNotificationParams = () => {
      if (typeof window === 'undefined') return;
      const params = new URLSearchParams(window.location.search);
      const tenantIdParam = params.get('tenant') || params.get('tenantId');
      const conversationId = params.get('conversation');
      const instanceId = params.get('instance');
      const contactId = params.get('contactId');
      const contactPhone = params.get('phone');
      const contactName = params.get('contactName');

      if (conversationId || contactId || contactPhone) {
        const dedupKey = `url_${tenantIdParam || ''}_${conversationId || ''}_${instanceId || ''}_${contactId || ''}_${contactPhone || ''}`;
        // Limpa os parâmetros da URL imediatamente para não reexecutar em reloads futuros
        const cleanUrl = window.location.pathname;
        window.history.replaceState({}, document.title, cleanUrl);

        if (lastHandledNotifRef.current !== dedupKey) {
          lastHandledNotifRef.current = dedupKey;
          useChatStore.getState().openConversationFromNotification({
            tenantId: tenantIdParam,
            conversationId,
            instanceId,
            contactId,
            contactPhone,
            contactName
          });
        }
      }
    };

    const handleServiceWorkerMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === 'NOTIFICATION_CLICK' && event.data.payload) {
        const p = event.data.payload;
        const dedupKey = `sw_${p.conversationId || ''}_${p.instanceId || ''}_${p.contactId || ''}_${Math.floor((p.timestamp || Date.now()) / 2000)}`;
        if (lastHandledNotifRef.current !== dedupKey) {
          lastHandledNotifRef.current = dedupKey;
          if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
            navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_PENDING_NOTIFICATION_TARGET' });
          }
          useChatStore.getState().openConversationFromNotification(p);
        }
      }
    };

    checkUrlNotificationParams();
    consumePendingTargetFromIndexedDB();

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        checkUrlNotificationParams();
        consumePendingTargetFromIndexedDB();
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleServiceWorkerMessage);
    }
    window.addEventListener('focus', onVisibilityOrFocus);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);

    return () => {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleServiceWorkerMessage);
      }
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    };
  }, [location.search]);

  // Estado e cálculo de conversas não lidas de outros contatos (para alerta em telas menores / mobile quando uma conversa está aberta)
  const [dismissedUnreadBannerSig, setDismissedUnreadBannerSig] = useState<string | null>(null);
  const otherUnreadInfo = useMemo(() => {
    if (!activeChat) {
      return { count: 0, totalMessages: 0, latestContact: null as any, latestPreview: '', signature: '', isOtherChannel: false, channelName: '' };
    }
    const activeRealId = getRealContactId(activeChat.id);
    const validInstanceIds = new Set((tenantInstances || []).map((i: any) => i.id));

    // 1. Contatos não lidos na caixa ativa atual
    const unreadInCurrentChannel = contacts.filter(c => {
      if (!c || c.is_blocked || c.isSearchResult) return false;
      if (c.id === activeChat.id || getRealContactId(c.id) === activeRealId) return false;
      if (!isMatchingChannel(c)) return false;
      if (ticketMode && !isContactOpenTicket(c)) return false;
      return Number(c.unread || 0) > 0 || Boolean(c.isManuallyUnread);
    });

    // 2. Contatos não lidos em outras caixas permitidas do tenant
    const unreadInOtherChannels = contacts.filter(c => {
      if (!c || c.is_blocked || c.isSearchResult) return false;
      if (c.id === activeChat.id || getRealContactId(c.id) === activeRealId) return false;
      if (isMatchingChannel(c)) return false;
      const cInst = c.instance_id || (typeof c.id === 'string' && c.id.includes('_') ? c.id.split('_')[1] : null);
      const resolvedUuid = cInst ? (instanceCache.getId(cInst) || cInst) : null;
      if (validInstanceIds.size > 0 && resolvedUuid && !validInstanceIds.has(resolvedUuid)) return false;
      return Number(c.unread || 0) > 0 || Boolean(c.isManuallyUnread);
    });

    // Deduplica por pessoa+caixa
    const dedupMap = new Map<string, any>();
    for (const c of [...unreadInCurrentChannel, ...unreadInOtherChannels]) {
      const pKey = `${getUniquePersonKey(c)}_${c.instance_id || 'default'}`;
      if (!dedupMap.has(pKey)) {
        dedupMap.set(pKey, c);
      }
    }

    const allOtherUnread = Array.from(dedupMap.values()).sort((a, b) => getEffectiveContactTime(b) - getEffectiveContactTime(a));
    if (allOtherUnread.length === 0) {
      return { count: 0, totalMessages: 0, latestContact: null as any, latestPreview: '', signature: '', isOtherChannel: false, channelName: '' };
    }

    const totalMessages = allOtherUnread.reduce((acc, c) => acc + Math.max(1, Number(c.unread || 0)), 0);
    const latestContact = allOtherUnread[0];
    const lastMsg = Array.isArray(latestContact.messages) && latestContact.messages.length > 0
      ? latestContact.messages[latestContact.messages.length - 1]
      : null;
    const latestPreview = (() => {
      if (lastMsg?.text) return lastMsg.text;
      if (lastMsg?.mediaType === 'image') return '📸 Imagem';
      if (lastMsg?.mediaType === 'video') return '🎥 Vídeo';
      if (lastMsg?.mediaType === 'audio') return '🎵 Áudio';
      if (lastMsg?.mediaType === 'document') return '📁 Documento';
      return latestContact.last_message_preview || 'Nova mensagem recebida';
    })();

    const isOtherChannel = !isMatchingChannel(latestContact);
    const cInst = latestContact.instance_id || (typeof latestContact.id === 'string' && latestContact.id.includes('_') ? latestContact.id.split('_')[1] : null);
    const channelName = cInst ? getChannelDisplayName(cInst) : '';
    const signature = `${allOtherUnread.length}_${totalMessages}_${latestContact.id}_${getEffectiveContactTime(latestContact)}`;

    return {
      count: allOtherUnread.length,
      totalMessages,
      latestContact,
      latestPreview,
      signature,
      isOtherChannel,
      channelName
    };
  }, [contacts, activeChat, isMatchingChannel, ticketMode, tenantInstances, getChannelDisplayName]);

  // Memoização de alta performance das mensagens do chat ativo com tripla blindagem de desduplicação
  const { sortedRawMsgs, dedupedMsgs } = useMemo(() => {
    const raw = activeChat?.messages?.filter(m => Boolean(m.text || m.mediaUrl || m.isTask || m.sender || m.payload || m.id)) || [];
    const sorted = sortMessagesChronologically(raw);

    let filtered = sorted;
    if (ticketMode && messageFilter === 'today') {
      const todayOnly = sorted.filter(m => {
        try {
          const msgDate = m.timestamp instanceof Date ? m.timestamp : new Date(m.timestamp);
          if (isNaN(msgDate.getTime())) return false;
          if (msgDate.getTime() > Date.now()) return true;
          return isToday(msgDate);
        } catch (e) {
          return false;
        }
      });
      // Se houver mensagens hoje, filtra por hoje; se não houver mensagens hoje mas houver mensagens anteriores, exibe o histórico imediatamente sem tela em branco!
      filtered = todayOnly.length > 0 ? todayOnly : sorted;
    }

    // 1ª Camada: Desduplicação por identificadores únicos (id e whatsapp_id)
    const seenIds = new Set<string>();
    const seenWhatsappIds = new Set<string>();
    const uniqueById = filtered.filter(m => {
      if (m.id) {
        if (seenIds.has(m.id)) return false;
        seenIds.add(m.id);
      }
      if (m.whatsapp_id) {
        if (seenWhatsappIds.has(m.whatsapp_id)) return false;
        seenWhatsappIds.add(m.whatsapp_id);
      }
      return true;
    });

    // 2ª Camada: Ocultação de mensagens otimistas/pendentes/sintéticas (OUT_, EDGE_, optimistic-) se já existir mensagem confirmada equivalente
    const confirmedOutbounds = uniqueById.filter(m => 
      !String(m.id).startsWith('optimistic-') && 
      !String(m.id).startsWith('EDGE_') && 
      !String(m.id).startsWith('OUT_') && 
      !String(m.whatsapp_id || '').startsWith('OUT_') && 
      !String(m.whatsapp_id || '').startsWith('EDGE_') && 
      !String(m.whatsapp_id || '').startsWith('optimistic-') && 
      m.status !== 'pending' &&
      ['human', 'agent', 'bot', 'automation'].includes(m.sender)
    );

    const isGenericMediaPlaceholder = (txt?: string) => {
      if (!txt || typeof txt !== 'string') return true;
      const clean = txt.trim().toLowerCase();
      return [
        '📸 imagem / foto', '🎥 vídeo', '🎵 áudio', '📄 documento',
        'imagem / foto', 'vídeo', 'áudio', 'documento',
        '💟 figurinha / sticker', 'figurinha / sticker', '[image]', '[video]', '[audio]'
      ].includes(clean);
    };

    const nonOrphanMsgs = uniqueById.filter(m => {
      const isSyntheticOrPending = 
        String(m.id).startsWith('optimistic-') || 
        String(m.id).startsWith('EDGE_') || 
        String(m.id).startsWith('OUT_') || 
        String(m.whatsapp_id || '').startsWith('OUT_') || 
        String(m.whatsapp_id || '').startsWith('EDGE_') || 
        String(m.whatsapp_id || '').startsWith('optimistic-') || 
        m.status === 'pending';

      if (!isSyntheticOrPending) return true;

      const mTime = m.timestamp instanceof Date ? m.timestamp.getTime() : new Date(m.timestamp || 0).getTime();
      const normText = normalizeMessageTextForComparison(m.text);

      const hasConfirmedMatch = confirmedOutbounds.some(conf => {
        if (m.pseudoId && (conf.id === m.pseudoId || conf.pseudoId === m.pseudoId)) return true;
        if (m.whatsapp_id && conf.whatsapp_id === m.whatsapp_id) return true;
        // Se ambos já possuem whatsapp_id oficial distinto (não sintético), são mensagens diferentes
        const mHasRealWaId = m.whatsapp_id && !String(m.whatsapp_id).startsWith('OUT_') && !String(m.whatsapp_id).startsWith('EDGE_') && !String(m.whatsapp_id).startsWith('optimistic-');
        if (mHasRealWaId && conf.whatsapp_id && m.whatsapp_id !== conf.whatsapp_id) return false;

        const confTime = conf.timestamp instanceof Date ? conf.timestamp.getTime() : new Date(conf.timestamp || 0).getTime();
        if (Math.abs(mTime - confTime) < 90000) {
          // Se for mídia, comparar mediaUrl idêntica ou legenda real (nunca o placeholder genérico '📸 Imagem / Foto')
          if (m.mediaType && conf.mediaType && m.mediaType === conf.mediaType) {
            if (m.mediaUrl && conf.mediaUrl && !m.mediaUrl.startsWith('blob:') && m.mediaUrl === conf.mediaUrl) return true;
            if (m.mediaUrl && conf.mediaUrl && !m.mediaUrl.startsWith('blob:') && !conf.mediaUrl.startsWith('blob:') && m.mediaUrl !== conf.mediaUrl) return false;
            const confNorm = normalizeMessageTextForComparison(conf.text);
            if (!isGenericMediaPlaceholder(m.text) && !isGenericMediaPlaceholder(conf.text) && normText && confNorm && normText === confNorm) return true;
            return false;
          }
          const confNorm = normalizeMessageTextForComparison(conf.text);
          if (normText && confNorm && normText === confNorm) {
            return true;
          }
        }
        return false;
      });

      return !hasConfirmedMatch;
    });

    // 3ª Camada: Desduplicação consecutiva (somente para placeholders sintéticos/otimistas residuais e mensagens consecutivas de sistema)
    const deduped: typeof nonOrphanMsgs = [];
    for (let i = 0; i < nonOrphanMsgs.length; i++) {
      const current = nonOrphanMsgs[i];
      const prev = deduped[deduped.length - 1];

      if (prev) {
        // Desduplica mensagens do sistema consecutivas apenas se o texto for idêntico
        if (current.sender === 'system' && prev.sender === 'system' && current.text === prev.text) {
          continue;
        }

        // Se mensagens consecutivas do mesmo remetente tiverem o mesmo texto em menos de 45s,
        // SÓ desduplica se pelo menos uma delas for sintética/otimista (OUT_, EDGE_, optimistic-).
        // Duas mensagens reais com whatsapp_id distintos (ex: 2 fotos ou 2 áudios enviados em sequência pelo celular) NUNCA devem ser ocultadas!
        if (current.sender === prev.sender && ['human', 'agent', 'bot', 'automation'].includes(current.sender)) {
          const isPrevSynthetic = String(prev.whatsapp_id || '').startsWith('OUT_') || String(prev.id).startsWith('OUT_') || String(prev.id).startsWith('EDGE_') || String(prev.id).startsWith('optimistic-');
          const isCurrSynthetic = String(current.whatsapp_id || '').startsWith('OUT_') || String(current.id).startsWith('OUT_') || String(current.id).startsWith('EDGE_') || String(current.id).startsWith('optimistic-');

          if (isPrevSynthetic || isCurrSynthetic) {
            const currTime = current.timestamp instanceof Date ? current.timestamp.getTime() : new Date(current.timestamp || 0).getTime();
            const prevTime = prev.timestamp instanceof Date ? prev.timestamp.getTime() : new Date(prev.timestamp || 0).getTime();
            if (Math.abs(currTime - prevTime) < 45000) {
              const normCurr = normalizeMessageTextForComparison(current.text);
              const normPrev = normalizeMessageTextForComparison(prev.text);
              if (normCurr && normPrev && normCurr === normPrev && current.mediaType === prev.mediaType) {
                if (isPrevSynthetic && !isCurrSynthetic) {
                  deduped[deduped.length - 1] = current;
                }
                continue;
              }
            }
          }
        }
      }

      deduped.push(current);
    }

    return { sortedRawMsgs: sorted, dedupedMsgs: deduped };
  }, [activeChat?.id, activeChat?.messages, ticketMode, messageFilter]);

  const wacallSessions = useWaCallsStore((s) => s.sessions) || [];
  const chatInstanceId = activeChat ? (getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName) : null;
  const resolvedInstanceUuid = chatInstanceId ? (instanceCache.getId(chatInstanceId) || chatInstanceId) : null;
  const chatInstanceNameResolved = resolvedInstanceUuid ? (instanceCache.getName(resolvedInstanceUuid) || resolvedInstanceUuid) : null;
  const isCurrentBoxVoipReady = chatInstanceNameResolved 
    ? wacallSessions.some(s => s && (s.id === chatInstanceNameResolved || s.id === chatInstanceId) && s.paired) 
    : false;
  const isOpenWidget = useWaCallsStore((s) => s.isOpenWidget);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const prevMessagesLength = useRef(0);

  const handleScroll = () => {
    if (!messagesContainerRef.current) return;
    const { scrollTop, scrollHeight, clientHeight } = messagesContainerRef.current;
    // Considera "no fim" se estiver a menos de 150px do final
    const isAtBottom = scrollHeight - scrollTop - clientHeight < 150;
    setShowScrollButton(!isAtBottom);
  };

  const scrollToBottom = (behavior: ScrollBehavior = 'smooth') => {
    if (!messagesContainerRef.current) return;
    if (behavior === 'auto') {
      messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
    } else {
      messagesContainerRef.current.scrollTo({
        top: messagesContainerRef.current.scrollHeight,
        behavior: 'smooth'
      });
    }
  };

  // Scroll inicial e quando muda de chat
  useEffect(() => {
    if (activeChatId) {
      setShowScrollButton(false);
      prevMessagesLength.current = activeChat?.messages?.length || 0;
      
      const doScroll = () => scrollToBottom('auto');
      
      // Cascata de tentativas para empurrar pro final caso o DOM e imagens atrasem
      doScroll();
      requestAnimationFrame(doScroll);
      const timeouts = [50, 150, 300, 600].map(ms => setTimeout(doScroll, ms));
      
      return () => timeouts.forEach(clearTimeout);
    }
  }, [activeChatId]);

  // Restaura e salva rascunhos ao trocar de chat
  useEffect(() => {
    if (prevActiveChatId.current !== activeChatId) {
      if (prevActiveChatId.current) {
        draftsRef.current[prevActiveChatId.current] = currentInputText.current;
      }
      if (activeChatId) {
        setInputText(draftsRef.current[activeChatId] || '');
        setDraftNewChat(null);
        // Se a conversa já estava com histórico expandido pelo operador e não foi encerrada, mantém 'all'
        const realId = getRealContactId(activeChatId);
        const wasExpanded = !!(expandedHistoryByChatRef.current[activeChatId] || (realId && expandedHistoryByChatRef.current[realId]));
        const isOpenedFromSearch = Boolean(searchOpenedChatId && (searchOpenedChatId === activeChatId || (realId && getRealContactId(searchOpenedChatId) === realId)));
        setMessageFilter(ticketMode ? ((wasExpanded || isOpenedFromSearch) ? 'all' : 'today') : 'all');
      } else {
        setInputText('');
        setMessageFilter(ticketMode ? 'today' : 'all');
      }
      setReplyMessage(null); // Limpa rascunho de resposta (quote) ao trocar de conversa
      prevActiveChatId.current = activeChatId || null;
    }
  }, [activeChatId, ticketMode, searchOpenedChatId]);

  // Previne que o auto-scroll puxe para baixo enquanto o usuário salta até uma mensagem encontrada na busca
  const suppressAutoScrollUntilRef = useRef<number>(0);

  // Smart Auto-Scroll para novas mensagens
  useEffect(() => {
    const currentMessagesLength = activeChat?.messages?.length || 0;
    const diff = currentMessagesLength - prevMessagesLength.current;

    if (Date.now() < suppressAutoScrollUntilRef.current) {
      prevMessagesLength.current = currentMessagesLength;
      return;
    }

    if (diff > 0) {
      const lastMsg = activeChat?.messages?.[currentMessagesLength - 1];
      const isMe = lastMsg && (lastMsg.sender === 'human' || lastMsg.sender === 'bot');
      
      if (!showScrollButton || isMe) {
        // Usa rolagem instantânea ('auto') se vierem múltiplas mensagens de uma vez (ex: carregamento do histórico)
        // Usa 'smooth' apenas para novas mensagens recebidas 1 a 1
        const behavior = diff > 1 ? 'auto' : 'smooth';
        scrollToBottom(behavior);
        
        // Fallbacks para garantir que caia na última linha mesmo que as imagens demorem a renderizar
        if (diff > 1) {
           setTimeout(() => { if (Date.now() >= suppressAutoScrollUntilRef.current) scrollToBottom('auto'); }, 150);
           setTimeout(() => { if (Date.now() >= suppressAutoScrollUntilRef.current) scrollToBottom('auto'); }, 500);
        }
      }
    }
    prevMessagesLength.current = currentMessagesLength;
  }, [activeChat?.messages, showScrollButton]);

  // Prevenir pulo de scroll para o topo ao alternar filtro de mensagens (Modo Ticket: Apenas Hoje / Ver Anteriores)
  const prevMessageFilter = useRef(messageFilter);

  useLayoutEffect(() => {
    if (prevMessageFilter.current !== messageFilter) {
      prevMessageFilter.current = messageFilter;

      if (Date.now() < suppressAutoScrollUntilRef.current) return;

      if (messagesContainerRef.current) {
        const scrollToRecent = () => {
          if (messagesContainerRef.current && Date.now() >= suppressAutoScrollUntilRef.current) {
            messagesContainerRef.current.scrollTop = messagesContainerRef.current.scrollHeight;
          }
        };

        scrollToRecent();
        requestAnimationFrame(scrollToRecent);
        const timeouts = [30, 100, 250, 500].map(ms => setTimeout(scrollToRecent, ms));
        return () => timeouts.forEach(clearTimeout);
      }
    }
  }, [messageFilter]);

  const [ragInspectorMessage, setRagInspectorMessage] = useState<any | null>(null);
  const [ragOriginJumpBanner, setRagOriginJumpBanner] = useState<{
    origin: RagOriginConversationRef;
    returnContactId?: string | null;
    returnConversationId?: string | null;
    returnInstanceId?: string | null;
    returnContactName?: string | null;
    returnMessageId?: string | null;
  } | null>(null);

  const handleOpenRagReferenceInspector = useCallback((botMsg: any) => {
    setRagInspectorMessage(botMsg);
  }, []);

  const highlightAndScrollToMessageElement = useCallback((messageId?: string | null, fallbackSnippet?: string) => {
    let targetEl: HTMLElement | null = messageId
      ? (document.querySelector(`[data-db-msg-id="${messageId}"]`) as HTMLElement | null)
      : null;

    if (!targetEl && fallbackSnippet && fallbackSnippet.trim().length >= 8) {
      const needle = fallbackSnippet.trim().slice(0, 55).toLowerCase();
      const containers = Array.from(document.querySelectorAll('.message-item-container')) as HTMLElement[];
      targetEl = containers.find((node) => (node.textContent || '').toLowerCase().includes(needle)) || null;
    }

    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetEl.classList.add(
        'ring-2',
        'ring-cyan-400',
        'bg-cyan-500/15',
        'rounded-2xl',
        'transition-all',
        'duration-300'
      );
      setTimeout(() => {
        targetEl?.classList.remove('ring-2', 'ring-cyan-400', 'bg-cyan-500/15', 'rounded-2xl');
      }, 4500);
      return true;
    }
    return false;
  }, []);

  const activeMatchedMessageBanner = useMemo<ResolvedMatchedMessageBanner | null>(() => {
    return resolveActiveMatchedMessageBanner({
      activeChat,
      searchTerm,
      searchScope,
      dismissedKeys: dismissedSearchBannerKeys,
      linkedCompanies: activeChat ? resolveLinkedCompaniesFast(activeChat) : [],
      contactGroups: tenantInfo?.settings?.contactGroups || []
    });
  }, [
    activeChat,
    searchTerm,
    searchScope,
    dismissedSearchBannerKeys,
    resolveLinkedCompaniesFast,
    tenantInfo?.settings?.contactGroups
  ]);

  const handleDismissMatchedMessageBanner = useCallback(
    (bannerOverride?: ResolvedMatchedMessageBanner | null) => {
      const targetBanner = bannerOverride || activeMatchedMessageBanner;
      const keysToRecord = targetBanner?.dismissKeys?.length
        ? targetBanner.dismissKeys
        : activeChat
          ? buildMatchedMessageBannerDismissKeys({
              chatId: activeChat.id,
              conversationId: activeChat.conv_id,
              matchedConversationId: activeChat.searchMatchMeta?.matchedConversationId,
              messageId: activeChat.searchMatchMeta?.matchedMessageId,
              normalizedQuery: activeChat.searchMatchMeta?.normalizedTerm || searchTerm
            })
          : [];

      if (keysToRecord.length > 0) {
        setDismissedSearchBannerKeys((prev) => {
          const next = new Set(prev);
          for (const k of keysToRecord) {
            if (k) next.add(k);
          }
          return next;
        });
      }

      if (activeChat?.id) {
        dismissContactSearchMatchMeta(activeChat.id);
      }
    },
    [activeMatchedMessageBanner, activeChat, searchTerm, dismissContactSearchMatchMeta]
  );

  useEffect(() => {
    if (!activeMatchedMessageBanner) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (typeof document !== 'undefined' && document.querySelector('[role="dialog"]')) return;
      handleDismissMatchedMessageBanner(activeMatchedMessageBanner);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeMatchedMessageBanner, handleDismissMatchedMessageBanner]);

  const handleJumpToSearchedMessage = useCallback(async () => {
    const bannerSnapshot = activeMatchedMessageBanner;
    const meta = bannerSnapshot || activeChat?.searchMatchMeta;
    if (!activeChat || !meta?.matchedMessageId) {
      handleDismissMatchedMessageBanner(bannerSnapshot);
      return;
    }

    suppressAutoScrollUntilRef.current = Date.now() + 3000;

    try {
      if (ticketMode && messageFilter === 'today') {
        handleToggleMessageFilter('all');
      }

      const findMsgEl = () =>
        document.querySelector(`[data-db-msg-id="${meta.matchedMessageId}"]`) as HTMLElement | null;

      let el = findMsgEl();
      if (!el && meta.matchedTimestamp && (meta.matchedConversationId || activeChat.conv_id)) {
        setIsLoadingJumpMsg(true);
        await loadMessagesAroundTimestamp(
          activeChat.id,
          (meta.matchedConversationId || activeChat.conv_id)!,
          meta.matchedTimestamp
        );
        await new Promise((r) => setTimeout(r, 120));
        el = findMsgEl();
      } else if (ticketMode && messageFilter === 'today') {
        await new Promise((r) => setTimeout(r, 100));
        el = findMsgEl();
      }

      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('ring-2', 'ring-emerald-500/80', 'bg-emerald-500/10', 'rounded-2xl', 'transition-all', 'duration-300');
        setTimeout(() => {
          el?.classList.remove('ring-2', 'ring-emerald-500/80', 'bg-emerald-500/10', 'rounded-2xl');
        }, 3200);
      } else {
        highlightAndScrollToMessageElement(meta.matchedMessageId, meta.matchedText);
      }
    } finally {
      setIsLoadingJumpMsg(false);
      handleDismissMatchedMessageBanner(bannerSnapshot);
    }
  }, [
    activeMatchedMessageBanner,
    activeChat,
    ticketMode,
    messageFilter,
    handleToggleMessageFilter,
    loadMessagesAroundTimestamp,
    highlightAndScrollToMessageElement,
    handleDismissMatchedMessageBanner
  ]);

  const handleJumpToRagOriginConversation = useCallback(
    async (
      origin: RagOriginConversationRef,
      auditedContext?: {
        returnContactId?: string | null;
        returnConversationId?: string | null;
        returnInstanceId?: string | null;
        returnContactName?: string | null;
        returnMessageId?: string | null;
      }
    ) => {
      if (!origin?.conversation_id) return;
      setRagInspectorMessage(null);
      suppressAutoScrollUntilRef.current = Date.now() + 6500;

      if (ticketMode && messageFilter === 'today') {
        handleToggleMessageFilter('all');
      }

      await openConversationFromNotification({
        tenantId: tenantInfo?.id || null,
        conversationId: origin.conversation_id,
        instanceId: origin.instance_id || null,
        contactId: origin.contact_id || null,
        contactName: origin.contact_name || undefined,
        contactPhone: origin.contact_phone || undefined
      });

      const targetChatId = useChatStore.getState().activeChatId;
      if (targetChatId && origin.timestamp) {
        setIsLoadingJumpMsg(true);
        await loadMessagesAroundTimestamp(targetChatId, origin.conversation_id, origin.timestamp);
        setIsLoadingJumpMsg(false);
      }

      setRagOriginJumpBanner({
        origin,
        ...(auditedContext || {})
      });

      for (const delay of [140, 420, 850]) {
        await new Promise((r) => setTimeout(r, delay));
        if (highlightAndScrollToMessageElement(origin.message_id, origin.human_answer_excerpt)) {
          break;
        }
      }
    },
    [
      ticketMode,
      messageFilter,
      handleToggleMessageFilter,
      openConversationFromNotification,
      tenantInfo?.id,
      loadMessagesAroundTimestamp,
      highlightAndScrollToMessageElement
    ]
  );

  const handleReturnToAuditedConversation = useCallback(async () => {
    if (!ragOriginJumpBanner) return;
    const { returnContactId, returnConversationId, returnInstanceId, returnContactName, returnMessageId } =
      ragOriginJumpBanner;
    setRagOriginJumpBanner(null);
    suppressAutoScrollUntilRef.current = Date.now() + 4500;

    if (returnConversationId) {
      await openConversationFromNotification({
        tenantId: tenantInfo?.id || null,
        conversationId: returnConversationId,
        instanceId: returnInstanceId || null,
        contactId: returnContactId || null,
        contactName: returnContactName || undefined
      });
    } else if (returnContactId) {
      setActiveChat(returnContactId);
    }

    if (returnMessageId) {
      await new Promise((r) => setTimeout(r, 180));
      highlightAndScrollToMessageElement(returnMessageId);
    }
  }, [
    ragOriginJumpBanner,
    openConversationFromNotification,
    tenantInfo?.id,
    setActiveChat,
    highlightAndScrollToMessageElement
  ]);


  useEffect(() => {
    (async () => {
      try {
        await fetchTenantConfig();
        await fetchInitialData();
        await fetchTenantAgents();
        
        // Chama subscriber *depois* do tenant carregado
        subscribeToNewMessages();
      } catch (err) {
        console.error("[ChatDashboard] Erro no carregamento inicial de dados:", err);
      } finally {
        useChatStore.setState({ isChannelLoading: false });
      }
    })();

    const loadAllowedInstances = async () => {
      try {
        const tenantId = useChatStore.getState().tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
        if (!tenantId) return;

        // 1. Buscar apenas informações da empresa ativa (ISOLAMENTO ESTRITO: não misturar caixas de outras empresas do mesmo economic_group_id)
        const { data: currentComp } = await supabase
          .from('companies')
          .select('id, evolution_api_instance')
          .eq('id', tenantId)
          .maybeSingle();

        // 2. Buscar estritamente as instâncias pertencentes à empresa ativa
        let instQuery = supabase
          .from('whatsapp_instances')
          .select('id, display_name, color, status, tenant_id, ticket_mode, hide_ticket_modal, api_key, phone_number, settings');

        if (currentComp?.evolution_api_instance) {
          instQuery = instQuery.or(`tenant_id.eq.${tenantId},id.eq.${currentComp.evolution_api_instance}`);
        } else {
          instQuery = instQuery.eq('tenant_id', tenantId);
        }

        const { data: rawData, error: instError } = await instQuery;
        const data = rawData
          ? filterInstancesForActiveTenant(rawData, tenantId, currentComp?.evolution_api_instance)
          : null;

        if (!instError && data) {
          const nameMap: Record<string, string> = {};
          const colorMap: Record<string, string> = {};
          
          const allowedStr = sessionStorage.getItem('allowed_instances') || localStorage.getItem('allowed_instances');
          let allowedInstances: string[] = [];
          if (allowedStr) {
             try { allowedInstances = JSON.parse(allowedStr); } catch(e) {}
          }
          
          let availableInstances = data.filter(d => {
             if (allowedInstances.length > 0 && !allowedInstances.includes(d.id)) return false;
             return true;
          });

          // Se allowed_instances em storage estava desatualizado e filtrou todas as caixas do tenant atual, restaura as caixas do próprio tenant
          if (availableInstances.length === 0 && data.length > 0) {
            const ownTenantInstances = data.filter(d => d.tenant_id === tenantId);
            availableInstances = ownTenantInstances.length > 0 ? ownTenantInstances : data;
          }

          const newStatuses: Record<string, string> = {};
          data.forEach((d: any) => { 
             nameMap[d.id] = d.display_name; 
             if(d.color) colorMap[d.id] = d.color;
             newStatuses[d.id] = d.status;
             instanceCache.set(
               d.id,
               d.display_name || '',
               d.api_key || '',
               d.phone_number || '',
               d.settings,
               { ticket_mode: Boolean(d.ticket_mode), hide_ticket_modal: Boolean(d.hide_ticket_modal) }
             );
          });
          
          useChatStore.setState(state => ({
             instancesStatus: {
                ...state.instancesStatus,
                ...newStatuses
             }
          }));
          
          setInstanceNamesMap(nameMap);
          setInstanceColorsMap(colorMap);
          setAvailableInstancesList(availableInstances);
          setHasConfirmedZeroInstances(data.length === 0);

          if (availableInstances.length > 0) {
            try {
              localStorage.setItem(`cached_available_instances_${tenantId}`, JSON.stringify(availableInstances));
            } catch (_) {}
          }

          // Sincroniza activeChannelName e higieniza filtros órfãos de outras empresas
          const currentStore = useChatStore.getState();
          if (currentStore.activeChannelFilter && currentStore.activeChannelFilter !== 'all') {
            const matchedInst = availableInstances.find(i => i.id === currentStore.activeChannelFilter || i.display_name === currentStore.activeChannelFilter);
            if (matchedInst?.display_name) {
              const currentName = currentStore.activeChannelName;
              if (!currentName || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(currentName)) {
                currentStore.setActiveChannelFilter(matchedInst.id, matchedInst.display_name);
              }
            } else if (availableInstances.length > 0) {
              console.debug("[ChatDashboard] activeChannelFilter órfão de outra empresa detectado no carregamento. Resetando filtros...");
              currentStore.clearChannelFilters();
            }
          }
          if (currentStore.selectedChannelFilters && currentStore.selectedChannelFilters.length > 0 && availableInstances.length > 0) {
            const hasOrphan = currentStore.selectedChannelFilters.some(id => !availableInstances.some(i => i.id === id || i.display_name === id));
            if (hasOrphan) {
              console.debug("[ChatDashboard] selectedChannelFilters com canais órfãos detectado no carregamento. Resetando filtros...");
              currentStore.clearChannelFilters();
            }
          }
        }
      } catch (err) {
        console.error("Erro ao carregar instâncias permitidas no ChatDashboard:", err);
      }
    };

    loadAllowedInstances();

    const handleRetryOrRecover = () => {
      loadAllowedInstances();
    };
    window.addEventListener('supabase-service-recovered', handleRetryOrRecover);
    window.addEventListener('supabase-manual-retry', handleRetryOrRecover);
    return () => {
      window.removeEventListener('supabase-service-recovered', handleRetryOrRecover);
      window.removeEventListener('supabase-manual-retry', handleRetryOrRecover);
    };
  }, [tenantInfo?.id]);

  // Solução PWA: Atualiza conversas e o chat aberto (Catch-up Sync) com Cooldown de 15s quando volta do background e repara WebSockets zumbis
  useEffect(() => {
    let hiddenAt = 0;
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        const hiddenDurationMs = hiddenAt > 0 ? now - hiddenAt : 0;
        if (now - lastSyncTimeRef.current < 15000 && hiddenDurationMs < 25000) {
          return;
        }
        lastSyncTimeRef.current = now;
        console.log('[PWA Sync] App no foreground, sincronizando conversas e mensagens do chat ativo...');
        useChatStore.getState().syncMissedMessages();
        // Se a aba ficou em background por mais de 25s, força renovação do canal Realtime para evitar WebSocket zumbi
        subscribeToNewMessages(hiddenDurationMs > 25000);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [fetchInitialData, subscribeToNewMessages]);

  // Carrega mensagens do banco local ao clicar num chat novo
  useEffect(() => {
     if (activeChatId && activeChat) {
       const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
       if (properTargetInstance) {
          loadHistoricalMessages(activeChatId, properTargetInstance);
       }
     }
  }, [activeChatId, activeChat?.instance_id, connectedInstanceName, loadHistoricalMessages]);

  // Solução para o botão voltar nativo do Android (Mobile)
  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      const state = useChatStore.getState();
      if (state.activeChatId) {
        // Se tem chat aberto, fecha o chat em vez de fechar o app
        state.setActiveChat(null);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (activeChatId && window.innerWidth <= 768) {
      // Quando abre o chat no mobile, empilha um estado
      if (!window.history.state?.chatOpen) {
        window.history.pushState({ chatOpen: true }, '');
      }
    }
  }, [activeChatId]);


  const handleOpenVCardContact = (vcardWaid: string | undefined, contactName: string) => {
    if (!vcardWaid) {
      alert('Número de telefone não encontrado no vCard.');
      return;
    }
    const cleanWaid = vcardWaid.replace(/[^0-9]/g, '');
    const jid = `${cleanWaid}@s.whatsapp.net`;
    const existing = contacts.find(c => c.whatsapp_jid === jid || c.phone === cleanWaid);
    
    if (existing) {
      setActiveChat(existing.id);
    } else {
      const tempId = `temp_${Date.now()}`;
      useChatStore.getState().upsertContactLocally({
        id: tempId,
        phone: cleanWaid,
        whatsapp_jid: jid,
        name: contactName || 'Contato vCard',
        unread: 0,
        messages: [],
        timestamp: Date.now()
      } as any);
      setActiveChat(tempId);
    }

    setTimeout(() => {
      textareaRef.current?.focus();
    }, 150);
  };

  const handleTriggerImplantacaoModel = () => {
    if (!activeChatId) {
      alert("Por favor, selecione um contato primeiro para aplicar o modelo de tarefas CRM.");
      return;
    }
    // Fechar dropdown de templates
    setShowTemplatesDropdown(false);
    // Definir agente inicial (o operador logado ou o primeiro agente disponível)
    const initialAgent = currentAgent ? currentAgent.id : (agents.length > 0 ? (agents[0].id || agents[0].user_id) : null);
    setImplantacaoSelectedAgent(initialAgent);
    // Abrir modal premium
    setShowImplantacaoModal(true);
  };

  const handleConfirmImplantacaoModel = async () => {
    setShowImplantacaoModal(false);

    const dias = [
      {
        title: "Dia 01 - Setup Completo",
        checklist: [
          "Mapeamento de infraestrutura, PC, Celular, Rede, Totem, Caixa, Delivery, Cozinha, Bar, Etc...",
          "Instalação de todo o sistema.",
          "Instalação de impressoras com ip especifico.",
          "Configurações de GastroFood, KDS, GestorDelivery, etc..."
        ]
      },
      {
        title: "Dia 02 - Cadastro de Produtos",
        checklist: [
          "Treinamento de cadastros básicos.",
          "Cadastro de categorias= SubGrupos.",
          "Cadastro de Produtos Básico.",
          "Cadastro de Produtos avançado Passos.",
          "Cadastro de Clientes, Colaboradores e Fornecedores.",
          "Cadastro de Usuários e permissões de acesso."
        ]
      },
      {
        title: "Dia 03 - Treinamento Operacional / Vendas",
        checklist: [
          "Modulo Mesa Computador",
          "App Garçom",
          "Módulo Delivery",
          "Módulo KDS",
          "Módulo Gestor Delivery",
          "Módulo AppMotoboy",
          "Financeiro Mobile"
        ]
      },
      {
        title: "Dia 04 - Treinamento Caixa / Fechamento",
        checklist: [
          "Cancelamentos de itens",
          "Impressão Cupom Fiscal",
          "Transferências",
          "Pagamento Nota Pendente.",
          "Alteração pedido delivery",
          "Todas as Mesas e Delivery precisam ser fechados antes de fechar o caixa.",
          "Fechamento de caixa cego",
          "Conferencia de caixa escritório."
        ]
      },
      {
        title: "Dia 05 - Revisão e teste pratico",
        checklist: [
          "Lançamento de pedidos em todos os modulos",
          "Conferencia das vias de produção",
          "Transferência de mesas",
          "Alterações de pedidos",
          "Impressão de cupom fiscal",
          "Cancelamentos",
          "Fechamento de caixa",
          "Conferencia de caixa"
        ]
      }
    ];

    try {
      for (let i = 0; i < dias.length; i++) {
        const dia = dias[i];
        const formattedChecklist = dia.checklist.map((item, idx) => ({
          id: `item-${Date.now()}-${i}-${idx}`,
          text: item,
          completed: false
        }));

        await useChatStore.getState().createInternalNote(
          activeChatId,
          `📋 ${dia.title}`,
          undefined,
          undefined,
          undefined,
          true,
          implantacaoSelectedAgent,
          formattedChecklist
        );
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    } catch (e) {
      console.error("[handleConfirmImplantacaoModel] Erro ao aplicar modelo CRM:", e);
      alert("Houve um erro técnico ao aplicar o modelo de tarefas CRM.");
    }
  };

  const handleExtractRulesForRag = async () => {
    if (!activeChat || !activeChat.messages || activeChat.messages.length === 0) {
      alert("A conversa não possui mensagens para serem analisadas.");
      return;
    }
    
    setIsRagModalOpen(true);
    setIsRagExtracting(true);
    setExtractedRules([]);

    try {
      const chatHistory = activeChat.messages.map(m => ({
        role: m.sender === 'client' ? 'user' : 'model',
        text: m.text
      }));

      const result = await geminiService.extractBusinessRulesForRag(chatHistory);
      
      if (!result.suggestedRules || result.suggestedRules.length === 0) {
        alert("A inteligência artificial não identificou nenhuma regra ou política comercial explícita nesta conversa.");
        setIsRagModalOpen(false);
        setIsRagExtracting(false);
        return;
      }

      // Validar similaridade de cada regra com match semântico contra o servidor RAG
      const tenantId = (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')) || localStorage.getItem('tenantId') || 'be05dcc0-3da2-4290-b826-65058d5a0b5e';
      const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';

      const evaluatedRules = await Promise.all(
        result.suggestedRules.map(async (ruleText) => {
          try {
            const matchRes = await fetch(`${ENGINE_URL}/api/v1/knowledge/match`, {
              method: 'POST',
              headers: {
                'x-tenant-id': tenantId,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({ query: ruleText })
            });

            if (matchRes.ok) {
              const matchData = await matchRes.json();
              const bestMatch = matchData.matches && matchData.matches.length > 0 ? matchData.matches[0] : null;
              
              if (bestMatch && bestMatch.similarity >= 0.75) {
                return {
                  text: ruleText,
                  checked: false, // Desmarca por padrão por ser duplicada
                  similarity: bestMatch.similarity,
                  matchContent: bestMatch.content
                };
              }
            }
          } catch (matchErr) {
            console.error("Erro no match semântico da regra:", matchErr);
          }

          return {
            text: ruleText,
            checked: true,
            similarity: null,
            matchContent: null
          };
        })
      );

      setExtractedRules(evaluatedRules);
      
      const cleanName = (activeChat.name || activeChat.pushname || activeChat.phone || 'conversa').toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "_");
      setSaveFileName(`regras_${cleanName}_${new Date().toLocaleDateString('pt-BR').replace(/\//g, '_')}.txt`);

    } catch (err: any) {
      console.error("Erro ao extrair regras para o RAG:", err);
      alert(err.message || "Erro de comunicação ao analisar conversa com a Inteligência Artificial.");
      setIsRagModalOpen(false);
    } finally {
      setIsRagExtracting(false);
    }
  };

  const handleSaveToRag = async () => {
    const approvedRules = extractedRules.filter(r => r.checked);
    if (approvedRules.length === 0) {
      alert("Por favor, selecione pelo menos uma regra para salvar.");
      return;
    }

    if (!saveFileName.trim()) {
      alert("Por favor, informe o nome do arquivo para gravação.");
      return;
    }

    let fileName = saveFileName.trim();
    if (!fileName.endsWith('.txt')) {
      fileName += '.txt';
    }

    setIsSavingToRag(true);

    try {
      const fileContent = approvedRules.map(r => r.text).join('\n\n');
      const virtualFile = new File([fileContent], fileName, { type: 'text/plain' });
      
      const tenantId = (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')) || localStorage.getItem('tenantId') || 'be05dcc0-3da2-4290-b826-65058d5a0b5e';
      const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';

      const formData = new FormData();
      formData.append('file', virtualFile);

      const response = await fetch(`${ENGINE_URL}/api/v1/knowledge/upload`, {
        method: 'POST',
        headers: {
          'x-tenant-id': tenantId
        },
        body: formData
      });

      if (!response.ok) {
        const errJson = await response.json();
        throw new Error(errJson.error || 'Erro no upload das regras.');
      }

      alert("Regras de negócio salvas e vetorizadas com sucesso no RAG global!");
      setIsRagModalOpen(false);
      setExtractedRules([]);
    } catch (err: any) {
      console.error("Erro salvando regras no RAG:", err);
      alert(err.message || "Erro ao conectar com o servidor RAG.");
    } finally {
      setIsSavingToRag(false);
    }
  };

  // Handlers para Seleção e Inserção de Mensagens no RAG
  const handleStartAddToRag = (msg: any) => {
    setRagQuestionMsg(msg);
    setRagAnswerMsg(null);
    setIsRagSelectionMode(true);
  };

  const handleSelectRagAnswer = (msg: any) => {
    if (!ragQuestionMsg) {
      setRagQuestionMsg(msg);
      return;
    }
    if (ragQuestionMsg.id === msg.id) {
      // Se clicou na mesma mensagem, abre direto como conhecimento avulso
      handleSaveStandaloneKnowledge();
      return;
    }
    setRagAnswerMsg(msg);
    setIsRagSelectionMode(false);
    setRagModalInitialType('qa');
    setIsAddRagModalOpen(true);
  };

  const handleSaveStandaloneKnowledge = () => {
    setIsRagSelectionMode(false);
    setRagAnswerMsg(null);
    setRagModalInitialType('knowledge');
    setIsAddRagModalOpen(true);
  };

  const handleCancelRagSelection = () => {
    setIsRagSelectionMode(false);
    setRagQuestionMsg(null);
    setRagAnswerMsg(null);
  };

  /**
   * Interpola os tokens das Variáveis Globais da Empresa salvas em Configurações > Conta > Variáveis Globais (companies.settings)
   */
  const interpolateClientGlobalVars = (rawText: string, overrideSettings?: Record<string, any>, overrideCompanyName?: string): string => {
    if (!rawText || typeof rawText !== 'string') return '';
    const settings = overrideSettings || tenantInfo?.settings || {};
    const safeSettingStr = (val: unknown) => (typeof val === 'string' ? val.trim() : typeof val === 'number' ? String(val).trim() : '');
    const companyName = safeSettingStr(settings.nome_ia || overrideCompanyName || tenantInfo?.name || '');
    const linkCardapio = safeSettingStr(settings.link_cardapio);
    const endereco = safeSettingStr(settings.endereco);
    const horario = safeSettingStr(settings.horario_funcionamento);
    const instagram = safeSettingStr(settings.instagram);
    const googleMaps = safeSettingStr(settings.google_maps);
    const youtube = safeSettingStr(settings.youtube);
    const tiktok = safeSettingStr(settings.tiktok);

    let result = rawText;
    if (companyName) {
      result = result.replace(/\[NOME_DA_EMPRESA\]/gi, companyName).replace(/\{\{?\s*NomeEmpresa\s*\}?\}/gi, companyName);
    }
    if (linkCardapio) {
      result = result.replace(/\[LINK_CARDAPIO\]/gi, linkCardapio).replace(/\{\{?\s*cardapio\s*\}?\}/gi, linkCardapio);
    }
    if (endereco) {
      result = result
        .replace(/\[ENDERECO_DA_EMPRESA\]/gi, endereco)
        .replace(/\[ENDERECO_FISICO\]/gi, endereco)
        .replace(/\{\{?\s*EnderecoEmpresa\s*\}?\}/gi, endereco);
    }
    if (horario) {
      result = result.replace(/\[HORARIO_FUNCIONAMENTO\]/gi, horario).replace(/\{\{?\s*HoraFuncionamento\s*\}?\}/gi, horario);
    }
    if (instagram) {
      result = result.replace(/\[LINK_INSTAGRAM\]/gi, instagram).replace(/\[INSTAGRAM\]/gi, instagram);
    }
    if (googleMaps) {
      result = result
        .replace(/\[LINK_GOOGLE_MAPS\]/gi, googleMaps)
        .replace(/\[GOOGLE_MAPS\]/gi, googleMaps)
        .replace(/\{\{?\s*GoogleMaps\s*\}?\}/gi, googleMaps);
    }
    if (youtube) {
      result = result.replace(/\[LINK_YOUTUBE\]/gi, youtube).replace(/\[YOUTUBE\]/gi, youtube);
    }
    if (tiktok) {
      result = result.replace(/\[LINK_TIKTOK\]/gi, tiktok).replace(/\[TIKTOK\]/gi, tiktok);
    }
    return result;
  };

  /**
   * Envia e fixa por 30 dias no topo do WhatsApp o Link do Cardápio Digital
   * específico da empresa ativa salvo em Configurações > Conta > Variáveis Globais (companies.settings.link_cardapio).
   */
  const handlePinClientMenuLink = async () => {
    if (!activeChat || !tenantInfo?.id) return;
    const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
    const resolvedId = await resolveInstanceUuid(tenantInfo.id, properTargetInstance);
    if (!resolvedId) {
      alert('⚠️ Nenhuma caixa de entrada conectada foi localizada para enviar o cardápio.');
      return;
    }

    let companySettings: Record<string, any> = tenantInfo?.settings || {};
    let companyDisplayName = tenantInfo?.name || '';

    // Busca sempre a versão mais recente de companies.settings no banco caso link_cardapio não esteja em memória
    if (!companySettings?.link_cardapio) {
      try {
        const { data: freshCompany } = await supabase
          .from('companies')
          .select('name, settings')
          .eq('id', tenantInfo.id)
          .maybeSingle();
        if (freshCompany) {
          companySettings = freshCompany.settings || companySettings;
          companyDisplayName = freshCompany.name || companyDisplayName;
        }
      } catch (err) {
        console.warn('[handlePinClientMenuLink] Aviso ao consultar companies.settings:', err);
      }
    }

    const clientMenuUrl = String(companySettings?.link_cardapio || '').trim();
    const clientBrandName = String(companySettings?.nome_ia || companyDisplayName || '').trim();

    if (!clientMenuUrl) {
      alert(
        `⚠️ O Link do Cardápio Digital ainda não está salvo nas Variáveis Globais desta empresa (${clientBrandName || 'Conta Atual'}).\n\n` +
        `Acesse: Configurações ➔ Conta ➔ Variáveis Globais da Empresa e preencha o campo "Link do Cardápio Digital" ([LINK_CARDAPIO]).`
      );
      return;
    }

    const normalizedMenuUrl = /^https?:\/\//i.test(clientMenuUrl) ? clientMenuUrl : `https://${clientMenuUrl}`;
    const titleHeader = clientBrandName
      ? `🍔 *CARDÁPIO DIGITAL OFICIAL — ${clientBrandName.toUpperCase()}*`
      : `🍔 *CARDÁPIO DIGITAL OFICIAL*`;

    const menuBodyText = interpolateClientGlobalVars(
      `${titleHeader}\n\nFaça seu pedido de forma rápida e prática pelo nosso link oficial abaixo:\n👉 ${normalizedMenuUrl}`,
      companySettings,
      clientBrandName
    );

    const res = await invokeBaileysAction(tenantInfo.id, resolvedId, 'pinMenuLink', {
      jid: activeChat.whatsapp_jid || activeChat.phone,
      menuUrl: normalizedMenuUrl,
      text: menuBodyText,
      time: 2592000 // 30 dias
    });

    if (res?.ok) {
      alert(`📌 Link do Cardápio Digital (${normalizedMenuUrl}) enviado e fixado no topo da conversa por 30 dias!`);
    } else {
      alert(`⚠️ Não foi possível enviar/fixar o cardápio: ${res?.error || 'Verifique a conexão da caixa de entrada.'}`);
    }
  };

  const handleSendHuman = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSendingRef.current) {
      console.warn("[handleSendHuman] Bloqueado! Envio já em andamento.");
      return;
    }

    const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
    const isChecklistFilled = chatMode === 'internal_note' && isTaskMode && checklistDraft.filter(i => typeof i === 'string' && i.trim().length > 0).length > 0;
    const safeInputText = typeof inputText === 'string' ? inputText.trim() : '';
    const rawTextToSend = interpolateClientGlobalVars(safeInputText);
    const textToSend = (chatMode === 'chat' && rawTextToSend.includes('\n\n') && !/(\*[^*\n]+\*|^#{1,4}\s+)/m.test(rawTextToSend))
      ? formatStructuredPlainText(rawTextToSend)
      : rawTextToSend;

    const steeringAttachmentItems = chatMode === 'ai_steering' ? listAllSteeringShelfItems(steeringShelf) : [];
    const hasInternalNoteAttachment =
      (chatMode === 'internal_note' && Boolean(noteAttachedFile)) ||
      (chatMode === 'ai_steering' && steeringAttachmentItems.length > 0);
    if ((!textToSend && !isChecklistFilled && !hasInternalNoteAttachment) || !activeChatId || (chatMode === 'chat' && !properTargetInstance)) {
       console.warn("[handleSendHuman] Bloqueado! Valores obrigatórios ausentes.");
       return;
    }
    
    // Se a instância estiver offline, alerta e não envia (apenas para chats do WhatsApp)
    if (chatMode === 'chat' && properTargetInstance && instancesStatus[properTargetInstance] && instancesStatus[properTargetInstance] !== 'connected' && instancesStatus[properTargetInstance] !== 'connected_local') {
       if (instancesStatus[properTargetInstance] === 'connecting') {
         alert('A conexão está sendo restabelecida automaticamente. Aguarde alguns instantes antes de enviar.');
       } else {
         alert('Instância offline. Conecte-a para enviar mensagens.');
       }
       return;
    }

    // Backup dos dados originais para restauração instantânea em caso de falha (Padrão ChatGPT)
    const savedTextToSend = textToSend;
    const savedReplyMessage = replyMessage;
    const savedPendingMedia = pendingMediaToSend;
    const savedChecklistDraft = [...checklistDraft];
    const savedIsTaskMode = isTaskMode;
    const savedTaskAssignedTo = taskAssignedTo;
    const savedNoteAttachedFile = noteAttachedFile;

    // Ativa trava síncrona imediatamente para bloquear cliques múltiplos/concorrentes
    isSendingRef.current = true;
    setIsSendingMessage(true);

    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
    }
    if (activeChatId && chatMode === 'chat' && properTargetInstance) {
      sendPresenceUpdate(activeChatId, 'paused', properTargetInstance).catch(() => {});
    }
    lastPresenceSentRef.current = 0;

    try {
      if (chatMode === 'internal_note') {
        const defaultMediaCaption =
          noteAttachedType === 'audio'
            ? '🎤 Nota de áudio interna registrada.'
            : noteAttachedType === 'image'
              ? '🖼️ Imagem anexada na anotação interna.'
              : '📎 Anexo registrado na anotação interna.';

        const noteText = !textToSend && isTaskMode
          ? "📋 Checklist de Tarefa CRM criado."
          : (!textToSend && noteAttachedFile ? defaultMediaCaption : textToSend);
        const formattedChecklist = isTaskMode 
          ? checklistDraft
              .filter(item => item.trim() !== '')
              .map((item, idx) => ({ id: `item-${Date.now()}-${idx}`, text: item, completed: false }))
          : [];

        let uploadedMediaUrl: string | null = null;
        if (noteAttachedFile) {
          const tidForNote =
            tenantInfo?.id ||
            localStorage.getItem('current_tenant_id') ||
            sessionStorage.getItem('current_tenant_id') ||
            '';
          const uploadOutcome = await uploadAiSteeringOrNoteMedia({
            file: noteAttachedFile,
            chatId: activeChatId,
            tenantId: tidForNote,
            mode: 'internal_note',
            mediaTypeHint: noteAttachedType || '',
            primaryClient: supabase,
            fallbackClient: masterSupabase
          });

          if (uploadOutcome.publicUrl) {
            uploadedMediaUrl = uploadOutcome.publicUrl;
          } else {
            console.error('[handleSendHuman] Falha no upload de anexo de nota interna:', uploadOutcome.errors);
            window.dispatchEvent(
              new CustomEvent('toast', {
                detail: {
                  message: 'Não foi possível enviar o arquivo para a nuvem no momento. Verifique sua conexão e tente novamente.',
                  type: 'error'
                }
              })
            );
            return;
          }
        }
          
        // Chamada ao backend para criar anotação privada exclusiva da equipe humana
        await useChatStore.getState().createInternalNote(
          activeChatId,
          noteText,
          uploadedMediaUrl || undefined,
          noteAttachedType || undefined,
          noteAttachedFile
            ? { name: noteAttachedFile.name, size: noteAttachedFile.size }
            : undefined,
          isTaskMode,
          taskAssignedTo,
          formattedChecklist
        );

        // Criar compromisso na Agenda se estiver agendado
        if (scheduleNote && scheduleNoteDate && scheduleNoteTime) {
          try {
            const startDateTime = new Date(`${scheduleNoteDate}T${scheduleNoteTime}:00`);
            const endDateTime = new Date(startDateTime.getTime() + 60 * 60 * 1000); // 1 hora de duração
            
            const { getRealContactId } = await import('../store/chatStore');
            await useChatStore.getState().createAppointment({
              contact_id: getRealContactId(activeChatId),
              title: scheduleNoteTitle.trim() || noteText.substring(0, 50) || "Lembrete de Nota Interna",
              notes: noteText,
              start_time: startDateTime.toISOString(),
              end_time: endDateTime.toISOString(),
              status: 'scheduled',
              checklist_items: formattedChecklist.map(i => ({ id: i.id, text: i.text, completed: false }))
            });
          } catch (e) {
            console.error("Erro ao criar compromisso associado à nota interna:", e);
          }
        }
        
        // Reseta estados locais
        setInputText('');
        if (textareaRef.current) {
          textareaRef.current.value = '';
          textareaRef.current.style.height = 'auto';
        }
        if (activeChatId) draftsRef.current[activeChatId] = '';
        setChecklistDraft([]);
        setIsTaskMode(false);
        setTaskAssignedTo(null);
        clearNoteAttachment();
        setNotePreviewMode(false);
        setScheduleNote(false);
        setScheduleNoteTitle('');
        setScheduleNoteDate('');
        setScheduleNoteTime('');
        setSendErrorBanner(null);
        scrollToBottom('smooth');
      } else if (chatMode === 'ai_steering') {
        const targetChatIdSnapshot = activeChatId;
        const targetChatSnapshot = contacts.find((c) => c.id === targetChatIdSnapshot);
        const realCid = getRealContactId(targetChatIdSnapshot);
        const isUuidStr = (val: unknown): val is string =>
          typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val.trim());
        const resolvedConversationUuid = isUuidStr(targetChatSnapshot?.conv_id)
          ? targetChatSnapshot!.conv_id!.trim()
          : null;

        const steeringItemsSnapshot = listAllSteeringShelfItems(steeringShelf);
        const autoLearnRagSnapshot = Boolean(autoLearnRag);
        const audioReusePolicySnapshot: SteeringAudioReusePolicy = audioReusePolicy || 'auto';
        const hasVoiceTrack = steeringItemsSnapshot.some((it) => it.mediaType === 'audio');
        const visualItemsCount = steeringItemsSnapshot.filter((it) => it.mediaType !== 'audio').length;

        const defaultSteeringMediaCaption =
          steeringItemsSnapshot.length > 1
            ? `🎤📎 Orientação multimodal enviada para a IA (${hasVoiceTrack ? '1 áudio + ' : ''}${visualItemsCount} mídia${visualItemsCount === 1 ? '' : 's'})...`
            : steeringItemsSnapshot[0]?.mediaType === 'audio'
              ? '🎤 Áudio de orientação enviado para a IA neste atendimento...'
              : steeringItemsSnapshot[0]?.mediaType === 'image'
                ? '🖼️ Imagem enviada para orientar a IA neste atendimento.'
                : steeringItemsSnapshot[0]?.mediaType === 'video'
                  ? '🎬 Vídeo enviado para orientar a IA neste atendimento.'
                  : '📎 Anexo enviado para orientar a IA neste atendimento.';

        const steeringNoteText =
          !textToSend && steeringItemsSnapshot.length > 0 ? defaultSteeringMediaCaption : textToSend;
        const tid =
          tenantInfo?.id ||
          localStorage.getItem('current_tenant_id') ||
          sessionStorage.getItem('current_tenant_id') ||
          '';

        const batchUpload =
          steeringItemsSnapshot.length > 0
            ? await uploadMultipleSteeringMediaFiles({
                items: steeringItemsSnapshot,
                chatId: targetChatIdSnapshot,
                tenantId: tid,
                mode: 'ai_steering',
                primaryClient: supabase,
                fallbackClient: masterSupabase
              })
            : null;

        if (steeringItemsSnapshot.length > 0 && (!batchUpload || batchUpload.attachments.length === 0)) {
          console.error(
            '[handleSendHuman] Falha crítica ao preparar mídias para Conversar com IA:',
            batchUpload?.failedItems
          );
          window.dispatchEvent(
            new CustomEvent('toast', {
              detail: {
                message: 'Não foi possível ler os arquivos selecionados (verifique o limite de 15MB offline). Grave ou anexe novamente.',
                type: 'error'
              }
            })
          );
          return;
        }

        if (batchUpload && batchUpload.failedItems.length > 0) {
          console.warn('[ConversarComIA] Alguns anexos falharam no upload em lote:', batchUpload.failedItems);
          window.dispatchEvent(
            new CustomEvent('toast', {
              detail: {
                message: `${batchUpload.failedItems.length} anexo(s) excedeu o limite offline e foi ignorado; enviando os demais.`,
                type: 'warning'
              }
            })
          );
        }

        const primaryPayload = batchUpload?.primary || {
          mediaUrl: null,
          mediaBase64: null,
          mediaMimeType: null,
          mediaType: null,
          fileName: null,
          size: null
        };
        const noteCoverAttachment = batchUpload?.primaryPublicAttachment || null;
        const uploadedMediaUrl = noteCoverAttachment?.mediaUrl || primaryPayload.mediaUrl || null;
        const attachedMediaTypeSnapshot = noteCoverAttachment?.mediaType || primaryPayload.mediaType || null;
        const inlineMediaBase64 = primaryPayload.mediaBase64 || null;
        const resolvedMediaMimeType = primaryPayload.mediaMimeType || null;
        const uploadedAttachmentsPayload = (batchUpload?.attachments || []).map((att) => ({
          mediaUrl: att.mediaUrl || null,
          mediaBase64: att.mediaBase64 || null,
          mediaMimeType: att.mediaMimeType || null,
          mediaType: att.mediaType,
          fileName: att.fileName
        }));

        // 1. Registra a diretriz do operador em contact_notes com metadados de Conversar com IA (media_url e media_metadata.attachments recebem apenas URLs https:// limpas)
        const createdNote = await useChatStore.getState().createInternalNote(
          targetChatIdSnapshot,
          steeringNoteText,
          uploadedMediaUrl || undefined,
          attachedMediaTypeSnapshot || undefined,
          {
            ...(primaryPayload.fileName
              ? {
                  name: primaryPayload.fileName,
                  size: primaryPayload.size,
                  mimeType: resolvedMediaMimeType
                }
              : {}),
            ...(batchUpload && batchUpload.noteAttachmentsMetadata.length > 0
              ? { attachments: batchUpload.noteAttachmentsMetadata }
              : {}),
            auto_learn_rag: autoLearnRagSnapshot,
            audio_reuse_policy: hasVoiceTrack ? audioReusePolicySnapshot : 'auto',
            conversation_id: resolvedConversationUuid || null,
            active_chat_id: targetChatIdSnapshot,
            target: 'ai_crm_copilot',
            source: 'ai_conversation_steering',
            category: 'operator_conversation_directive',
            active_directive: true,
            operator_directive: textToSend || null
          },
          false,
          null,
          []
        );

        // Limpa o composer e a bandeja multimodal imediatamente para fluidez em tempo real
        setInputText('');
        if (textareaRef.current) {
          textareaRef.current.value = '';
          textareaRef.current.style.height = 'auto';
        }
        if (targetChatIdSnapshot) draftsRef.current[targetChatIdSnapshot] = '';
        clearSteeringShelf();
        setSendErrorBanner(null);
        scrollToBottom('smooth');

        // 2. Aciona POST /api/v1/crm-copilot/interact em modo conversation_steering com payload multimodal desacoplado + retrocompatibilidade integral
        const currentUserEmail = sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email') || '';
        const loggedAgent = agents.find((a) => a.email === currentUserEmail);
        const operatorName = loggedAgent?.full_name || localStorage.getItem('current_user_full_name') || 'Operador';
        const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';

        setIsCrmCopilotThinking(true);
        buildEngineAuthHeaders(tid)
          .then((copilotHeaders) =>
            fetch(`${ENGINE_URL}/api/v1/crm-copilot/interact`, {
              method: 'POST',
              headers: copilotHeaders,
              body: JSON.stringify({
                mode: 'conversation_steering',
                tenantId: tid,
                tenant_id: tid,
                contactId: realCid,
                contact_id: realCid,
                conversationId: resolvedConversationUuid,
                conversation_id: resolvedConversationUuid,
                operatorName,
                operator_name: operatorName,
                text: textToSend,
                instructionText: textToSend,
                instruction: textToSend,
                autoLearnRag: autoLearnRagSnapshot,
                auto_learn_rag: autoLearnRagSnapshot,
                audioReusePolicy: audioReusePolicySnapshot,
                audio_reuse_policy: audioReusePolicySnapshot,
                attachments: uploadedAttachmentsPayload,
                mediaUrl: primaryPayload.mediaUrl || null,
                media_url: primaryPayload.mediaUrl || null,
                mediaBase64: inlineMediaBase64 || null,
                media_base64: inlineMediaBase64 || null,
                mediaMimeType: resolvedMediaMimeType || null,
                media_mime_type: resolvedMediaMimeType || null,
                mediaType: primaryPayload.mediaType || null,
                media_type: primaryPayload.mediaType || null,
                sourceNoteId: createdNote?.id || null,
                source_note_id: createdNote?.id || null
              })
            })
          )
          .then(async (res) => {
            const payload = await res.json().catch(() => ({}));
            if (!res.ok || !payload?.ok) {
              throw new Error(payload?.error || 'Falha ao orientar a IA neste atendimento.');
            }

            // Atualiza otimisticamente o texto da nota original com a transcrição do áudio caso tenha sido voz
            if (createdNote?.id && typeof payload?.transcript === 'string' && payload.transcript.trim()) {
              const transcriptText = textToSend
                ? `${textToSend}\n\n🎤 *Áudio transcrito para Luna Copiloto:* "${payload.transcript.trim()}"`
                : `🎤 *Áudio transcrito para Luna Copiloto:* "${payload.transcript.trim()}"`;
              useChatStore.setState((s) => ({
                contacts: s.contacts.map((c) =>
                  c.id === targetChatIdSnapshot
                    ? {
                        ...c,
                        messages: c.messages.map((m) =>
                          m.id === createdNote.id ? { ...m, text: transcriptText } : m
                        )
                      }
                    : c
                )
              }));
            }

            // Injeta otimisticamente o card de resposta da IA na timeline com knowledge_learning preservado antes mesmo da reconciliação completa
            if (payload?.replyNote?.id) {
              const replyMediaMetadata = {
                ...(payload.replyNote.media_metadata || {
                  source: 'ai_conversation_steering',
                  target: 'ai_crm_copilot'
                }),
                ...(payload?.knowledgeLearningReport && !payload.replyNote.media_metadata?.knowledge_learning
                  ? { knowledge_learning: payload.knowledgeLearningReport }
                  : {})
              };
              useChatStore.getState().addMessageLocally(targetChatIdSnapshot, {
                id: payload.replyNote.id,
                text: payload.replyNote.content || '',
                sender: 'internal_note',
                mediaUrl: payload.replyNote.media_url || undefined,
                mediaType: payload.replyNote.media_type || undefined,
                mediaMetadata: replyMediaMetadata,
                isTask: false,
                checklistItems: [],
                taskCompleted: false,
                created_by_name: payload.replyNote.created_by_name || '🤖 Luna Copiloto IA',
                timestamp: new Date(payload.replyNote.created_at || Date.now())
              });
            }

            // 3. Reconcilia contact_notes e mensagens WhatsApp enviadas ao cliente imediatamente na timeline
            if (properTargetInstance) {
              await useChatStore.getState().loadHistoricalMessages(
                targetChatIdSnapshot,
                properTargetInstance as string,
                true
              );
            }

            const executed: string[] = Array.isArray(payload.actions)
              ? payload.actions
              : (Array.isArray(payload.actionsExecuted) ? payload.actionsExecuted : []);
            const sentToCustomer = Boolean(payload?.customerMessageSent ?? payload?.metadata?.customer_message_sent);
            const resumedConv = Boolean(payload?.conversationResumed ?? payload?.metadata?.conversation_resumed) || executed.includes('RESUME_PAUSED_CONVERSATION');

            if (executed.includes('LAUNCH_ORDER_FROM_HISTORY')) {
              useChatStore.getState().fetchTenantLabels();
              useChatStore.getState().fetchInitialData();
            } else if (sentToCustomer || resumedConv || executed.includes('NOTIFY_CUSTOMER')) {
              useChatStore.getState().fetchInitialData();
            }

            if (sentToCustomer) {
              window.dispatchEvent(new CustomEvent('toast', { detail: { message: '🤖 Orientação acatada! A IA respondeu o cliente e atualizou o atendimento.', type: 'success' } }));
            } else if (executed.includes('LEARN_RAG_RULE')) {
              window.dispatchEvent(new CustomEvent('toast', { detail: { message: '🧠 Regra aprendida e salva na Base RAG exclusiva da loja!', type: 'success' } }));
            } else if (executed.includes('LAUNCH_ORDER_FROM_HISTORY')) {
              window.dispatchEvent(new CustomEvent('toast', { detail: { message: '🧾 Processamento de pedido concluído pela IA!', type: 'success' } }));
            } else if (resumedConv) {
              window.dispatchEvent(new CustomEvent('toast', { detail: { message: '▶️ Atendimento despausado e retomado pela IA!', type: 'success' } }));
            } else {
              window.dispatchEvent(new CustomEvent('toast', { detail: { message: '🤖 Orientação processada pela IA com sucesso!', type: 'success' } }));
            }

            scrollToBottom('smooth');
            setTimeout(() => scrollToBottom('smooth'), 180);
          })
          .catch((copErr) => {
            console.error('[ConversarComIA] Erro na orientação:', copErr);
            window.dispatchEvent(new CustomEvent('toast', { detail: { message: copErr?.message || 'Erro ao enviar orientação para a IA.', type: 'error' } }));
          })
          .finally(() => {
            setIsCrmCopilotThinking(false);
          });
      } else {
        let finalMessageText = textToSend;
        if (replyMessage) {
            const shortQuote = replyMessage.text.length > 80 ? replyMessage.text.substring(0, 80) + '...' : replyMessage.text;
            finalMessageText = `> *Mensagem Citada:* "${shortQuote}"\n\n${textToSend}`;
        }

        // Reseta o input e o DOM do textarea IMEDIATAMENTE de forma síncrona
        setInputText('');
        setWhatsappPreviewMode(false);
        if (textareaRef.current) {
           textareaRef.current.value = '';
           textareaRef.current.style.height = 'auto';
        }
        setReplyMessage(null);
        if (activeChatId) draftsRef.current[activeChatId] = '';

        if (pendingMediaToSend) {
          const mediaInfo = pendingMediaToSend;
          setPendingMediaToSend(null);
          
          await useChatStore.getState().sendMediaFromUrl(
            activeChatId, 
            mediaInfo.url, 
            mediaInfo.type, 
            properTargetInstance as string, 
            finalMessageText,
            mediaInfo.name,
            mediaInfo.cannedResponseType
          );
          setQuickReplyToast({ shortcut: mediaInfo.cannedResponseType === 'TUTORIAL' ? 'Tutorial' : 'Mídia', type: 'sent' });
          setTimeout(() => setQuickReplyToast(null), 3500);
        } else {
          // Reutiliza o mesmo clientMessageId se este envio for um retry do texto restaurado após timeout/oscilação
          const attemptIdentity = resolveOutboundAttemptIdentity({
            previousFailedAttempt: pendingOutboundRetryRef.current,
            contactId: activeChatId,
            text: finalMessageText
          });
          pendingOutboundRetryRef.current = {
            contactId: activeChatId,
            text: finalMessageText,
            clientMessageId: attemptIdentity.clientMessageId,
            startedAtMs: attemptIdentity.startedAtMs
          };
          // Envia aguardando a finalização para manter a trava segura
          await sendHumanMessage(activeChatId, finalMessageText, properTargetInstance as string, {
            clientMessageId: attemptIdentity.clientMessageId,
            isRetry: attemptIdentity.isRetry,
            attemptStartedAtMs: attemptIdentity.startedAtMs
          });
          pendingOutboundRetryRef.current = null;
        }

        // Sucesso: fecha qualquer banner de erro pendente desta conversa
        setSendErrorBanner(null);
      }
    } catch (error: any) {
      console.error('[handleSendHuman] Falha no envio:', error);

      // RESTAURAÇÃO COMPLETA ESTILO CHATGPT:
      // O texto digitado é imediatamente recolocado no campo de digitação!
      if (chatMode !== 'chat') {
        setInputText(savedTextToSend);
        if (textareaRef.current) {
          textareaRef.current.value = savedTextToSend;
          textareaRef.current.style.height = 'auto';
          textareaRef.current.style.height = `${Math.min(Math.max(textareaRef.current.scrollHeight, 20), 250)}px`;
          setTimeout(() => textareaRef.current?.focus(), 50);
        }
        setChecklistDraft(savedChecklistDraft);
        setIsTaskMode(savedIsTaskMode);
        setTaskAssignedTo(savedTaskAssignedTo);
        setNoteAttachedFile(savedNoteAttachedFile);
        window.dispatchEvent(new CustomEvent('toast', {
          detail: {
            message: error?.message || (chatMode === 'ai_steering' ? 'Erro ao registrar orientação para a IA.' : 'Erro ao salvar anotação interna.'),
            type: 'error'
          }
        }));
        return;
      } else {
        setInputText(savedTextToSend);
        if (textareaRef.current) {
          textareaRef.current.value = savedTextToSend;
          textareaRef.current.style.height = 'auto';
          textareaRef.current.style.height = `${Math.min(Math.max(textareaRef.current.scrollHeight, 20), 250)}px`;
          setTimeout(() => textareaRef.current?.focus(), 50);
        }
        if (savedReplyMessage) {
          setReplyMessage(savedReplyMessage);
        }
        if (savedPendingMedia) {
          setPendingMediaToSend(savedPendingMedia);
        }
      }

      // Ativa o banner elegante de alerta e reenvio com enriquecimento diagnóstico
      const diag = error?.diagnostic;
      const preservedClientMsgId = diag?.clientMessageId || pendingOutboundRetryRef.current?.clientMessageId;
      const preservedStartedAtMs = diag?.attemptStartedAtMs || pendingOutboundRetryRef.current?.startedAtMs || Date.now();
      if (preservedClientMsgId) {
        pendingOutboundRetryRef.current = {
          contactId: activeChatId,
          text: savedTextToSend,
          clientMessageId: preservedClientMsgId,
          startedAtMs: preservedStartedAtMs
        };
      }
      let displayError = error?.message || 'Falha de comunicação com o WhatsApp';
      if (diag?.code === 'TIMEOUT') {
        const elapsedSec = diag?.durationMs ? Math.round(diag.durationMs / 1000) : 25;
        displayError = `Tempo limite esgotado: o servidor Baileys demorou mais de ${elapsedSec}s para responder.`;
      } else if (diag?.code === 'NETWORK_ERROR' || error?.message === 'Failed to fetch') {
        displayError = 'Servidor WhatsApp inacessível no momento (VPS offline ou rede oscilando).';
      } else if (error?.message === 'whatsapp_offline' || diag?.code === 'INSTANCE_DISCONNECTED') {
        displayError = `A instância "${properTargetInstance}" está desconectada. Reative o QR Code para enviar.`;
      }

      setSendErrorBanner({
        text: savedTextToSend,
        error: displayError,
        contactId: activeChatId,
        instanceName: properTargetInstance as string,
        timestamp: Date.now(),
        startedAtMs: preservedStartedAtMs,
        diagnostic: {
          ...(diag || {
            code: error?.code || (error?.message === 'Failed to fetch' ? 'NETWORK_ERROR' : 'UNKNOWN'),
            reason: displayError,
            durationMs: error?.durationMs || 0,
            url: error?.targetUrl || '',
            instanceId: properTargetInstance,
            targetNumber: activeChat?.phone || '',
            timestamp: new Date().toISOString()
          }),
          ...(preservedClientMsgId ? { clientMessageId: preservedClientMsgId } : {})
        }
      });
    } finally {
      // Cooldown de proteção contra mouse bouncing e double click
      setTimeout(() => {
        isSendingRef.current = false;
        setIsSendingMessage(false);
      }, 400);
    }
  };

  const handleSendViaOutboxDirect = async (textToQueue: string) => {
    if (!activeChatId || !textToQueue) return;
    setIsSendingViaOutboxFallback(true);
    try {
      const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
      const { resolveInstanceUuid, getContactJid } = await import('../store/chatStore');
      const { generateClientMessageId } = await import('../services/whatsappEngine');
      const resolvedInstanceId = await resolveInstanceUuid(tenantInfo?.id || '', properTargetInstance);
      const targetJid = getContactJid(activeChat);

      if (!resolvedInstanceId || !targetJid || !tenantInfo?.id) {
        throw new Error('Instância ou contato não mapeados para envio via outbox.');
      }

      const clientMsgId =
        sendErrorBanner?.diagnostic?.clientMessageId ||
        pendingOutboundRetryRef.current?.clientMessageId ||
        generateClientMessageId();
      const { error: outboxErr } = await supabase
        .from('wa_outgoing_messages')
        .upsert({
          id: clientMsgId,
          tenant_id: tenantInfo.id,
          instance_id: resolvedInstanceId,
          chat_jid: targetJid,
          message_type: 'text',
          body: textToQueue,
          status: 'pending',
          priority: 1,
          options: { clientMessageId: clientMsgId }
        }, { onConflict: 'id', ignoreDuplicates: true });

      if (outboxErr) throw outboxErr;

      const { data: existingOutbox } = await supabase
        .from('wa_outgoing_messages')
        .select('id, status, options')
        .eq('id', clientMsgId)
        .maybeSingle();

      const alreadySentWaId = existingOutbox?.status === 'sent' ? existingOutbox?.options?.messageId : null;
      const mockId = alreadySentWaId || `EDGE_${clientMsgId.replace(/-/g, '')}`;

      // Só registra placeholder 'pending' se o servidor ainda não tiver confirmado o envio no Fast-Path
      const targetConvId = activeChat.conv_id || activeChatId;
      if (targetConvId && !alreadySentWaId) {
        supabase.from('messages').upsert({
          conversation_id: targetConvId,
          tenant_id: tenantInfo.id,
          instance_id: resolvedInstanceId,
          direction: 'outbound',
          message_type: 'text',
          text_content: textToQueue,
          sender_type: 'human',
          status: 'pending',
          whatsapp_message_id: mockId,
          raw_payload: {
            outbox_id: clientMsgId,
            client_message_id: clientMsgId,
            enqueued_at: new Date().toISOString(),
            manual_outbox_fallback: true
          },
          timestamp: new Date().toISOString()
        }, { onConflict: 'whatsapp_message_id' }).catch(() => {});

        useChatStore.getState().addMessageLocally(activeChatId, {
          id: mockId,
          whatsapp_id: mockId,
          text: textToQueue,
          sender: 'human',
          status: 'pending',
          timestamp: new Date()
        });
      }

      // Limpa input, retry ref e fecha banner
      pendingOutboundRetryRef.current = null;
      setInputText('');
      if (textareaRef.current) {
        textareaRef.current.value = '';
        textareaRef.current.style.height = 'auto';
      }
      if (activeChatId) draftsRef.current[activeChatId] = '';
      setSendErrorBanner(null);
      setShowSendDiagnosticModal(false);

      window.dispatchEvent(new CustomEvent('toast', {
        detail: {
          message: alreadySentWaId
            ? 'Mensagem já confirmada e entregue pelo WhatsApp!'
            : 'Mensagem inserida na fila de saída do banco com sucesso! O envio será processado automaticamente.',
          type: 'success',
          duration: 5000
        }
      }));
    } catch (err: any) {
      alert(`Erro ao enfileirar no banco: ${err?.message || err}`);
    } finally {
      setIsSendingViaOutboxFallback(false);
    }
  };

  const processFiles = async (files: FileList | File[]) => {
    const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
    if (!files || files.length === 0 || !activeChatId || (chatMode === 'chat' && !properTargetInstance)) return;
    
    if (chatMode === 'ai_steering') {
      handleAddSteeringFiles(files);
    } else if (chatMode !== 'chat') {
      const file = files[0];
      attachFileToNoteOrSteering(file);
    } else {
      // Loop sequencial com snapshot e captura segura para evitar unhandledrejection em uploads de mídia
      await runFileUploadQueue(
        files,
        async (file) => {
          const mediaType = resolveMediaTypeFromFile(file);
          await useChatStore.getState().uploadAndSendMedia(activeChatId, file, mediaType, properTargetInstance as string);
          scrollToBottom('smooth');
        },
        {
          onError: (err: any) => {
            if (err?.message !== 'whatsapp_offline') {
              console.warn('[processFiles] Falha controlada no envio de mídia:', err?.message || err);
            }
          },
          onFinally: () => setReplyMessage(null)
        }
      );
    }
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const pickedFiles = inputEl.files ? Array.from(inputEl.files) : [];
    try {
      if (pickedFiles.length > 0) {
        await processFiles(pickedFiles);
      }
    } finally {
      if (inputEl) inputEl.value = '';
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current++;
    if (e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      setIsDraggingFile(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounter.current--;
    if (dragCounter.current === 0) {
      setIsDraggingFile(false);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFile(false);
    dragCounter.current = 0;

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await processFiles(e.dataTransfer.files);
    }
  };

  const formatAudioTime = (seconds: number) => {
    if (isNaN(seconds) || seconds === Infinity) return '00:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const handlePauseRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.pause();
      setIsRecordingPaused(true);
      if (recordingIntervalRef.current) {
        clearInterval(recordingIntervalRef.current);
        recordingIntervalRef.current = null;
      }
    }
  };

  const handleResumeRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'paused') {
      mediaRecorderRef.current.resume();
      setIsRecordingPaused(false);
      
      if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = setInterval(() => {
        setRecordingTime(prev => prev + 1);
      }, 1000);
    }
  };

  const changePlaybackRate = () => {
    const nextRate = playbackRate === 1 ? 1.5 : playbackRate === 1.5 ? 2 : 1;
    setPlaybackRate(nextRate);
    if (reviewAudioRef.current) {
      reviewAudioRef.current.playbackRate = nextRate;
    }
  };

  const handleMicClick = async () => {
    const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
    if (!activeChatId || !properTargetInstance) return;

    if (audioState === 'recording') {
       // Stop recording (para revisar)
       handleStopRecording();
    } else {
       // Start recording com alta fidelidade e detecção precisa de codecs
       try {
         const stream = await navigator.mediaDevices.getUserMedia({
           audio: {
             echoCancellation: true,
             noiseSuppression: true,
             autoGainControl: true,
             channelCount: 1,
           }
         });

         let selectedMimeType = '';
         let fileExt = 'webm';

         if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported) {
           if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
             selectedMimeType = 'audio/webm;codecs=opus';
             fileExt = 'webm';
           } else if (MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')) {
             selectedMimeType = 'audio/ogg;codecs=opus';
             fileExt = 'ogg';
           } else if (MediaRecorder.isTypeSupported('audio/webm')) {
             selectedMimeType = 'audio/webm';
             fileExt = 'webm';
           } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
             selectedMimeType = 'audio/mp4';
             fileExt = 'mp4';
           } else if (MediaRecorder.isTypeSupported('audio/aac')) {
             selectedMimeType = 'audio/aac';
             fileExt = 'aac';
           }
         }

         const recorderOptions: MediaRecorderOptions = selectedMimeType
           ? { mimeType: selectedMimeType, audioBitsPerSecond: 64000 }
           : {};

         const mediaRecorder = new MediaRecorder(stream, recorderOptions);
         mediaRecorderRef.current = mediaRecorder;
         audioChunksRef.current = [];

         mediaRecorder.ondataavailable = e => {
           if (e.data && e.data.size > 0) {
             audioChunksRef.current.push(e.data);
           }
         };

         mediaRecorder.onerror = (e: any) => {
           console.error('[MediaRecorder] Erro de captura:', e?.error || e);
         };

         mediaRecorder.onstop = async () => {
            const mimeBase = (selectedMimeType || 'audio/webm').split(';')[0];
            const audioBlob = new Blob(audioChunksRef.current, { type: mimeBase });
            const fileName = `audio_record_${Date.now()}.${fileExt}`;
            const file = new File([audioBlob], fileName, { type: mimeBase });
            const localUrl = URL.createObjectURL(audioBlob);

            setRecordedAudioFile(file);
            setRecordedAudioUrl(localUrl);
            setAudioState('reviewing');
            setAudioPlaying(false);
            setAudioCurrentTime(0);
            setIsRecordingPaused(false);
            setPlaybackRate(1);
         };

         // Coleta incremental a cada 250ms previne perda de chunks no mobile Android
         mediaRecorder.start(250);
         setIsRecording(true);
         setAudioState('recording');
         setRecordingTime(0);
         setIsRecordingPaused(false);

         if (recordingIntervalRef.current) clearInterval(recordingIntervalRef.current);
         recordingIntervalRef.current = setInterval(() => {
           setRecordingTime(prev => prev + 1);
         }, 1000);
       } catch (e) {
         console.warn('[handleMicClick] Aviso de permissão ou dispositivo de microfone:', (e as any)?.name || (e as any)?.message || e);
         window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Permissão de microfone negada ou microfone indisponível neste dispositivo.', type: 'warning' } }));
       }
    }
  };

  const handleStopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current.stream.getTracks().forEach(track => track.stop());
    }
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }
    setIsRecording(false);
    setIsRecordingPaused(false);
  };

  const handleCancelRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.onstop = null; // evita disparar onstop
      mediaRecorderRef.current.stop();
      mediaRecorderRef.current.stream.getTracks().forEach(track => track.stop());
    }
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }
    setIsRecording(false);
    setIsRecordingPaused(false);
    setAudioState('idle');
    setRecordingTime(0);
    setRecordedAudioFile(null);
    setRecordedAudioUrl(null);
  };

  const handleDiscardAudio = () => {
    if (recordedAudioUrl) {
      URL.revokeObjectURL(recordedAudioUrl);
    }
    setRecordedAudioFile(null);
    setRecordedAudioUrl(null);
    setAudioState('idle');
    setAudioPlaying(false);
    setAudioCurrentTime(0);
    setAudioDuration(0);
    setIsRecordingPaused(false);
    setPlaybackRate(1);
  };

  const handleSendRecordedAudio = async () => {
    const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
    if (!activeChatId || !properTargetInstance || !recordedAudioFile) return;

    try {
      const fileToSend = recordedAudioFile;
      const localUrl = recordedAudioUrl;

      // Reset de estado rápido para melhor percepção de velocidade do atendente (UX instantânea)
      setRecordedAudioFile(null);
      setRecordedAudioUrl(null);
      setAudioState('idle');
      setAudioPlaying(false);
      setAudioCurrentTime(0);
      setAudioDuration(0);
      setIsRecordingPaused(false);
      setPlaybackRate(1);
      setReplyMessage(null);

      if (localUrl) {
        URL.revokeObjectURL(localUrl);
      }

      await useChatStore.getState().uploadAndSendMedia(activeChatId, fileToSend, 'audio', properTargetInstance as string, true);
    } catch (err: any) {
      if (err?.message !== 'whatsapp_offline') {
        const info = classifyUploadFailure(err);
        console.warn('[handleSendRecordedAudio] Falha controlada ao enviar áudio gravado:', err?.message || err);
        window.dispatchEvent(new CustomEvent('toast', { detail: { message: info.userMessage, type: 'error', duration: 6000 } }));
      }
    }
  };

  const togglePlayAudio = () => {
    if (!reviewAudioRef.current) return;
    if (audioPlaying) {
      reviewAudioRef.current.pause();
      setAudioPlaying(false);
    } else {
      reviewAudioRef.current.playbackRate = playbackRate;
      reviewAudioRef.current.play().then(() => {
        setAudioPlaying(true);
      }).catch(err => {
        console.error('Erro ao reproduzir áudio:', err);
      });
    }
  };

  const handleAudioTimeUpdate = () => {
    if (!reviewAudioRef.current) return;
    setAudioCurrentTime(reviewAudioRef.current.currentTime);
  };

  const handleAudioMetadata = () => {
    if (!reviewAudioRef.current) return;
    setAudioDuration(reviewAudioRef.current.duration || 0);
    reviewAudioRef.current.playbackRate = playbackRate;
  };

  const handleAudioSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const targetTime = parseFloat(e.target.value);
    if (!reviewAudioRef.current) return;
    reviewAudioRef.current.currentTime = targetTime;
    setAudioCurrentTime(targetTime);
  };

  const handleAudioEnded = () => {
    setAudioPlaying(false);
    setAudioCurrentTime(0);
    if (reviewAudioRef.current) {
      reviewAudioRef.current.currentTime = 0;
    }
  };

  const getLatestAiAnalysisNote = (chat: any) => {
    if (!chat || !chat.messages || !Array.isArray(chat.messages)) return null;
    const aiNotes = chat.messages.filter((m: any) => 
      m.sender === 'internal_note' && 
      !m.mediaMetadata?.is_deleted &&
      (m.mediaMetadata?.is_ai_analysis || m.mediaType === 'ai_analysis' || (typeof m.text === 'string' && m.text.includes('ANÁLISE & AUDITORIA DE CONVERSA (IA)')))
    );
    if (aiNotes.length === 0) return null;
    return [...aiNotes].sort((a: any, b: any) => {
      const timeA = a.mediaMetadata?.analyzed_until ? new Date(a.mediaMetadata.analyzed_until).getTime() : new Date(a.timestamp).getTime();
      const timeB = b.mediaMetadata?.analyzed_until ? new Date(b.mediaMetadata.analyzed_until).getTime() : new Date(b.timestamp).getTime();
      return timeB - timeA;
    })[0];
  };

  const handleSaveAnalysisAsNote = async (analysisData: {
    summary: string;
    feedback: string;
    formattedMarkdown: string;
    metadata: any;
  }) => {
    if (!activeChatId) return;

    try {
      const fromText = analysisData.metadata?.analyzed_from_text || 'Início da conversa';
      const untilText = analysisData.metadata?.analyzed_until_text || new Date().toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
      const isIncremental = !!analysisData.metadata?.is_incremental;

      const noteMetadata = {
        is_ai_analysis: true,
        analyzed_from: analysisData.metadata?.analyzed_from,
        analyzed_until: analysisData.metadata?.analyzed_until,
        analyzed_from_text: fromText,
        analyzed_until_text: untilText,
        period_label: analysisData.metadata?.period_label || `De ${fromText} até ${untilText}`,
        is_incremental: isIncremental,
        summary: analysisData.summary,
        feedback: analysisData.feedback,
        created_at_time: new Date().toISOString()
      };

      await useChatStore.getState().createInternalNote(
        activeChatId,
        analysisData.formattedMarkdown,
        undefined,
        'ai_analysis',
        noteMetadata,
        false,
        null,
        []
      );

      window.dispatchEvent(new CustomEvent('toast', {
        detail: {
          message: `✨ Análise da conversa salva como anotação interna no histórico! (Período: até ${untilText})`,
          type: 'success'
        }
      }));
    } catch (err) {
      console.error('[handleSaveAnalysisAsNote] Erro ao salvar nota interna de análise:', err);
      window.dispatchEvent(new CustomEvent('toast', {
        detail: { message: 'Erro ao salvar a análise como anotação interna.', type: 'error' }
      }));
    }
  };

  const handleGeminiAction = async (type: 'grammar' | 'sales' | 'enchant' | 'support' | 'analyze') => {
    if (!activeChat) return;
    if (type !== 'analyze' && !inputText.trim()) return;

    setIsGeminiProcessing(true);
    try {
      if (type === 'analyze') {
        const latestAnalysis = getLatestAiAnalysisNote(activeChat);
        const now = Date.now();
        let cutoffTime = 0;
        let isIncremental = false;
        let previousAnalysisData: { summary: string; feedback: string; periodInfo?: string } | undefined = undefined;

        const allValidChatMessages = (activeChat.messages || []).filter((m: any) => m.sender !== 'internal_note');

        if (allValidChatMessages.length === 0) {
          alert('Não há mensagens de clientes ou atendentes na conversa para analisar.');
          return;
        }

        let messagesToAnalyze = allValidChatMessages;
        let analyzedFromText = '';
        let analyzedUntilText = '';
        let analyzedFromISO = '';
        let analyzedUntilISO = '';

        if (selectedAnalyzePeriod === 'incremental' && latestAnalysis) {
          isIncremental = true;
          const lastUntilTime = latestAnalysis.mediaMetadata?.analyzed_until 
            ? new Date(latestAnalysis.mediaMetadata.analyzed_until).getTime() 
            : new Date(latestAnalysis.timestamp).getTime();
          
          const lastUntilText = latestAnalysis.mediaMetadata?.analyzed_until_text 
            || new Date(lastUntilTime).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

          const newMessages = allValidChatMessages.filter((m: any) => new Date(m.timestamp).getTime() > lastUntilTime);

          if (newMessages.length === 0) {
            // Se não há novas mensagens, abre a análise salva informando o usuário
            const savedSummary = latestAnalysis.mediaMetadata?.summary || '';
            const savedFeedback = latestAnalysis.mediaMetadata?.feedback || '';
            const fallbackSuggestion = JSON.stringify({ summary: savedSummary || latestAnalysis.text, feedback: savedFeedback || 'Diagnóstico previamente salvo.' });
            
            setGeminiModalState({
              isOpen: true,
              originalText: `Análise salva anteriormente até ${lastUntilText}`,
              suggestedText: fallbackSuggestion,
              intent: 'analyze',
              analysisMetadata: {
                analyzed_from: latestAnalysis.mediaMetadata?.analyzed_from,
                analyzed_until: latestAnalysis.mediaMetadata?.analyzed_until,
                analyzed_from_text: latestAnalysis.mediaMetadata?.analyzed_from_text || 'Início da conversa',
                analyzed_until_text: lastUntilText,
                period_label: latestAnalysis.mediaMetadata?.period_label || `Do início até ${lastUntilText}`,
                is_incremental: true,
                previous_note_id: latestAnalysis.id
              }
            });
            return;
          }

          messagesToAnalyze = newMessages;
          previousAnalysisData = {
            summary: latestAnalysis.mediaMetadata?.summary || latestAnalysis.text,
            feedback: latestAnalysis.mediaMetadata?.feedback || '',
            periodInfo: `do início até ${lastUntilText}`
          };

          analyzedFromText = latestAnalysis.mediaMetadata?.analyzed_from_text || 'Início da conversa';
          const newestMsgDate = new Date(newMessages[newMessages.length - 1].timestamp);
          analyzedUntilText = newestMsgDate.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
          analyzedFromISO = latestAnalysis.mediaMetadata?.analyzed_from || (allValidChatMessages[0]?.timestamp ? new Date(allValidChatMessages[0].timestamp).toISOString() : new Date().toISOString());
          analyzedUntilISO = newestMsgDate.toISOString();

        } else {
          // Modo por janela ou conversa completa
          switch (selectedAnalyzePeriod) {
            case '2h':
              cutoffTime = now - 2 * 60 * 60 * 1000;
              break;
            case '24h':
              cutoffTime = now - 24 * 60 * 60 * 1000;
              break;
            case '3d':
              cutoffTime = now - 3 * 24 * 60 * 60 * 1000;
              break;
            case '7d':
              cutoffTime = now - 7 * 24 * 60 * 60 * 1000;
              break;
            case 'all':
            default:
              cutoffTime = 0;
              break;
          }

          if (cutoffTime > 0) {
            messagesToAnalyze = allValidChatMessages.filter((m: any) => new Date(m.timestamp).getTime() >= cutoffTime);
          }

          if (messagesToAnalyze.length === 0) {
            alert('Não há mensagens no período selecionado para analisar.');
            return;
          }

          const firstMsgDate = new Date(messagesToAnalyze[0].timestamp);
          const lastMsgDate = new Date(messagesToAnalyze[messagesToAnalyze.length - 1].timestamp);

          analyzedFromText = (selectedAnalyzePeriod === 'all' || cutoffTime === 0)
            ? `início (${firstMsgDate.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })})`
            : firstMsgDate.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
          
          analyzedUntilText = lastMsgDate.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
          
          analyzedFromISO = firstMsgDate.toISOString();
          analyzedUntilISO = lastMsgDate.toISOString();
        }

        // Transcrever áudios sem transcrição com mais de 10 segundos no intervalo
        const audiosToTranscribe = messagesToAnalyze.filter((m: any) => m.mediaType === 'audio' && m.mediaUrl && !m.transcription);
        
        if (audiosToTranscribe.length > 0) {
          setTranscriptionProgressText("Verificando duração dos áudios...");
          
          // Função helper para obter duração do áudio no browser
          const getAudioDuration = (url: string): Promise<number> => {
            return new Promise((resolve) => {
              const audio = new Audio(url);
              audio.addEventListener('loadedmetadata', () => {
                resolve(audio.duration);
              });
              audio.addEventListener('error', () => {
                resolve(0);
              });
              setTimeout(() => resolve(0), 4000); // 4s timeout
            });
          };

          // Obter durações em paralelo
          const audiosWithDurations = await Promise.all(
            audiosToTranscribe.map(async (msg: any) => {
              const duration = await getAudioDuration(msg.mediaUrl!);
              return { msg, duration };
            })
          );

          const longAudios = audiosWithDurations.filter(item => item.duration > 10);

          if (longAudios.length > 0) {
            for (let i = 0; i < longAudios.length; i++) {
              const { msg } = longAudios[i];
              setTranscriptionProgressText(`Transcrevendo áudio ${i + 1} de ${longAudios.length} (duração > 10s)...`);
              try {
                await useChatStore.getState().requestTranscription(msg.id, msg.mediaUrl!);
              } catch (err) {
                console.error("Falha ao transcrever áudio na análise:", err);
              }
            }
          }
          
          setTranscriptionProgressText(null);
        }

        // Atualizar mensagens com novas transcrições da store
        const updatedChat = useChatStore.getState().contacts.find(c => c.id === activeChat.id);
        if (updatedChat) {
          const updatedValid = (updatedChat.messages || []).filter((m: any) => m.sender !== 'internal_note');
          if (isIncremental && latestAnalysis) {
            const lastUntilTime = latestAnalysis.mediaMetadata?.analyzed_until 
              ? new Date(latestAnalysis.mediaMetadata.analyzed_until).getTime() 
              : new Date(latestAnalysis.timestamp).getTime();
            messagesToAnalyze = updatedValid.filter((m: any) => new Date(m.timestamp).getTime() > lastUntilTime);
          } else if (cutoffTime > 0) {
            messagesToAnalyze = updatedValid.filter((m: any) => new Date(m.timestamp).getTime() >= cutoffTime);
          } else {
            messagesToAnalyze = updatedValid;
          }
        }

        // Formatar histórico para o Gemini
        const formattedHistory = messagesToAnalyze.map((m: any) => {
          const senderName = m.sender === 'bot' ? 'IA (ChatBoot)' : m.sender === 'human' ? 'Atendente' : m.sender === 'system' ? 'Sistema' : 'Cliente';
          
          let textContent = m.text || '';
          if (m.mediaType === 'audio') {
            textContent = m.transcription ? `[Áudio Transcrito]: ${m.transcription}` : `[Áudio sem transcrição]`;
          } else if (m.mediaType) {
            textContent = `[Mídia do tipo: ${m.mediaType}] ${m.text || ''}`;
          }
          
          return {
            role: senderName,
            text: textContent,
            time: new Date(m.timestamp).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
          };
        });

        if (formattedHistory.length === 0) {
          alert('Não há mensagens no período selecionado para analisar.');
          return;
        }

        const suggestion = await geminiService.analyzeConversationWithFeedback(formattedHistory, previousAnalysisData);

        const periodLabel = `De ${analyzedFromText} até ${analyzedUntilText}`;

        setGeminiModalState({
          isOpen: true,
          originalText: `Período analisado: ${periodLabel}`,
          suggestedText: JSON.stringify(suggestion),
          intent: 'analyze',
          analysisMetadata: {
            analyzed_from: analyzedFromISO,
            analyzed_until: analyzedUntilISO,
            analyzed_from_text: analyzedFromText,
            analyzed_until_text: analyzedUntilText,
            period_label: periodLabel,
            is_incremental: isIncremental,
            previous_note_id: latestAnalysis?.id
          }
        });

      } else {
        const history = activeChat.messages
          ? activeChat.messages.map(m => ({ 
              role: m.sender === 'bot' ? 'IA' : m.sender === 'human' ? 'Atendente' : 'Cliente', 
              text: m.text || '' 
            }))
          : [];
        
        const suggestion = await geminiService.enhanceMessage(inputText, type, history);
        
        setGeminiModalState({
          isOpen: true,
          originalText: inputText,
          suggestedText: suggestion,
          intent: type
        });
      }
    } catch (error: any) {
      alert(error.message || 'Erro ao comunicar com a IA (Verifique a API Key).');
    } finally {
      setIsGeminiProcessing(false);
      setIsGeminiPopoverOpen(false);
      setGeminiPopoverSubView('main');
      setTranscriptionProgressText(null);
    }
  };

  const handleAiReplySuggestion = async (msg: Message) => {
    if (!activeChat) return;
    
    setIsGeminiProcessing(true);
    try {
      const history = activeChat.messages
        ? activeChat.messages.slice(-50).map(m => ({ 
            role: m.sender === 'client' ? 'user' : 'model', 
            text: m.transcription ? m.transcription : (m.text || '') 
          }))
        : [];
        
      const targetText = msg.transcription ? msg.transcription : (msg.text || '');
      const suggestions = await geminiService.suggestReplyWithContext(targetText, history);
      
      setReplyMessage({ id: msg.id, text: targetText || 'Mídia enviada', sender: msg.sender });
      setAiSuggestionsList(suggestions);
    } catch (error: any) {
      alert(error.message || 'Erro ao gerar sugestão de resposta com IA.');
    } finally {
      setIsGeminiProcessing(false);
    }
  };

  const handleTranscribeAudio = async (msgId: string, mediaUrl: string) => {
    if (!mediaUrl || transcribingIds[msgId] || !activeChatId) return;
    setTranscribingIds(s => ({ ...s, [msgId]: true }));
    try {
      await useChatStore.getState().requestTranscription(msgId, mediaUrl);
    } catch (e: any) {
      alert(e.message || "Erro ao transcrever áudio.");
    } finally {
      setTranscribingIds(s => ({ ...s, [msgId]: false }));
    }
  };

  const handleAnalyzeImage = async (msgId: string, mediaUrl: string, caption?: string) => {
    if (!mediaUrl || analyzingImageIds[msgId] || !activeChatId) return;
    setAnalyzingImageIds(s => ({ ...s, [msgId]: true }));
    try {
      await useChatStore.getState().requestImageAnalysis(msgId, mediaUrl, caption);
    } catch (e: any) {
      alert(e.message || "Erro ao analisar imagem.");
    } finally {
      setAnalyzingImageIds(s => ({ ...s, [msgId]: false }));
    }
  };

  const handleCallContact = async () => {
    if (!activeChat || !activeChat.phone) {
      alert("Este contato não possui um número de telefone associado.");
      return;
    }

    const chatInstanceId = getStrictInstance(activeChat) || activeChannelFilter || useChatStore.getState().evolution_api_instance || useChatStore.getState().connectedInstanceName;
    
    // Atualiza o estado das sessões da API do WaCalls antes de prosseguir
    try {
      await useWaCallsStore.getState().fetchSessions();
    } catch (e) {
      console.warn("Falha ao buscar sessões do WaCalls:", e);
    }

    const wacallSessions = useWaCallsStore.getState().sessions || [];
    const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';
    const tenantId = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id') || localStorage.getItem('tenantId');

    let targetInstanceId = chatInstanceId;
    let fallbackUsed = false;

    // Função auxiliar para validar se a conexão da Baileys está conectada no backend
    const checkWhatsappStatus = async (id: string) => {
      try {
        const res = await fetch(`${ENGINE_URL}/api/v1/instances/${id}/status`, {
          headers: { 'x-tenant-id': tenantId || '' }
        });
        if (!res.ok) return false;
        const data = await res.json();
        const statusStr = data.data?.status || data.status;
        return statusStr === 'connected' || statusStr === 'connected_local';
      } catch (e) {
        return false;
      }
    };

    // 1. Verificar se a instância original do chat está pareada no WaCalls e online no WhatsApp
    const chatInstanceNameResolved = chatInstanceId ? (instanceCache.getName(chatInstanceId) || chatInstanceId) : null;
    const primarySession = wacallSessions.find(s => s && (s.id === chatInstanceNameResolved || s.id === chatInstanceId));
    const primaryWppOk = chatInstanceId ? await checkWhatsappStatus(chatInstanceId) : false;
    let isPrimaryReady = primarySession?.paired && primaryWppOk;

    if (!isPrimaryReady) {
      // 2. Fallback: procurar por qualquer outra conexão do tenant que esteja pareada de voz e ativa no WhatsApp (ex: Ronaldo-Web)
      const readyFallback = wacallSessions.find(s => s.paired);
      if (readyFallback && readyFallback.id) {
        const fallbackUuid = instanceCache.getId(readyFallback.id) || readyFallback.id;
        if (await checkWhatsappStatus(fallbackUuid)) {
          targetInstanceId = fallbackUuid;
          fallbackUsed = true;
        }
      }
    }

    // 3. Se nenhuma instância pareada e conectada estiver disponível
    if (!targetInstanceId) {
      alert("Nenhuma conexão de WhatsApp ativa foi selecionada para esta empresa. Para realizar chamadas de voz, é necessário ter uma conexão de WhatsApp ativa e pareada no módulo de voz. Redirecionando você para o Gerenciador de Instâncias...");
      navigate('/instances');
      return;
    }

    // Validar status final da conexão selecionada
    const targetInstanceNameResolved = targetInstanceId ? (instanceCache.getName(targetInstanceId) || targetInstanceId) : null;
    const finalSession = wacallSessions.find(s => s && (s.id === targetInstanceNameResolved || s.id === targetInstanceId));
    const finalWhatsAppConnected = await checkWhatsappStatus(targetInstanceId);

    if (!finalSession || !finalSession.paired || !finalWhatsAppConnected) {
      alert("O Módulo de Ligações de Voz (WaCalls) não está ativado ou não está pareado para esta conexão. Por favor, ative as ligações de voz escaneando o QR Code de Voz no card correspondente. Redirecionando...");
      navigate('/instances');
      return;
    }

    if (fallbackUsed) {
      // Loga de forma discreta o fallback
      try {
        const { useDevStore } = await import('../store/devStore');
        useDevStore.getState().log('info', `[WaCalls Discador] A conexão de origem do chat '${chatInstanceId}' não está ativa/pareada. Redirecionando a chamada através da sua conexão ativa '${targetInstanceId}' (${targetInstanceNameResolved || 'Ronaldo-Web'}).`);
      } catch(e) {}
    }

    try {
      await useWaCallsStore.getState().startCall(targetInstanceId, activeChat.phone);
    } catch (err: any) {
      alert(err.message || "Erro ao efetuar chamada de voz.");
    }
  };

  return (
    <div className="flex w-full h-[100dvh] min-w-0 bg-[#f0f2f5] dark:bg-[#111b21] overflow-hidden font-sans relative">
      {notificationJumpToast && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[9500] flex items-center gap-3 px-4 py-2.5 rounded-2xl bg-[#00a884] text-white shadow-xl border border-white/20 animate-in fade-in slide-in-from-top-3 duration-300 max-w-[92vw]">
          <span className="text-base shrink-0">📥</span>
          <div className="flex flex-col min-w-0 text-left">
            <span className="text-xs font-extrabold leading-tight truncate">
              Caixa: {notificationJumpToast.instanceName}
            </span>
            <span className="text-[11px] font-medium text-white/90 truncate">
              Conversa aberta: {notificationJumpToast.contactName}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setNotificationJumpToast(null)}
            className="ml-1 p-1 rounded-lg hover:bg-white/15 transition-colors shrink-0"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Modal de Alarme de Compromisso Vencido */}
      {activeAlarmAppointment && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md animate-in fade-in duration-300">
          <div className="w-full max-w-md bg-white/95 dark:bg-[#111b21]/95 backdrop-blur-xl rounded-[28px] border-2 border-red-500/40 dark:border-red-500/30 p-6 shadow-[0_20px_50px_rgba(239,68,68,0.25)] flex flex-col gap-5 text-left transform scale-100 transition-all duration-300 animate-in zoom-in-95">
            <div className="flex items-center justify-between border-b border-red-500/20 pb-3">
              <div className="flex items-center gap-2.5 text-red-600 dark:text-red-400 font-extrabold text-sm uppercase tracking-wider">
                <AlertTriangle className="text-red-500 animate-bounce" size={20} />
                Alerta de Compromisso
              </div>
              <button 
                type="button" 
                onClick={() => handleDismissAlarm(activeAlarmAppointment.id)}
                className="text-gray-400 hover:text-red-500 transition-colors p-1.5 hover:bg-red-500/10 rounded-xl"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex flex-col gap-1.5">
              <h3 className="text-lg font-black text-gray-900 dark:text-white leading-tight">
                {activeAlarmAppointment.title}
              </h3>
              <div className="flex items-center gap-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
                <Clock size={14} />
                <span>
                  {new Date(activeAlarmAppointment.start_time).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                </span>
              </div>
            </div>

            {activeAlarmAppointment.notes && (
              <div className="bg-gray-50 dark:bg-[#202c33] border border-gray-150 dark:border-[#384c56] rounded-2xl p-4 text-xs text-gray-700 dark:text-gray-300 font-medium whitespace-pre-line max-h-32 overflow-y-auto scrollbar-thin">
                {activeAlarmAppointment.notes}
              </div>
            )}

            {/* Checklist de Compromisso */}
            {activeAlarmAppointment.checklist_items && activeAlarmAppointment.checklist_items.length > 0 && (
              <div className="flex flex-col gap-2.5">
                <label className="text-[10px] font-black uppercase tracking-wider text-gray-400 dark:text-gray-500">
                  Checklist de Tarefas
                </label>
                <div className="flex flex-col gap-2 max-h-40 overflow-y-auto scrollbar-thin pr-1">
                  {activeAlarmAppointment.checklist_items.map((item: any, idx: number) => (
                    <div key={item.id || idx} className="flex items-center gap-3 bg-gray-50/50 dark:bg-[#202c33]/50 hover:bg-gray-100/50 dark:hover:bg-[#202c33]/80 p-2.5 rounded-xl border border-gray-200/50 dark:border-gray-700/50 transition-all">
                      <button
                        type="button"
                        onClick={async () => {
                          const updatedChecklist = activeAlarmAppointment.checklist_items.map((i: any, k: number) => {
                            if ((i.id && i.id === item.id) || (!i.id && k === idx)) {
                              return { ...i, completed: !i.completed };
                            }
                            return i;
                          });
                          
                          // Atualiza local e DB
                          setActiveAlarmAppointment({ ...activeAlarmAppointment, checklist_items: updatedChecklist });
                          await useChatStore.getState().updateAppointment(activeAlarmAppointment.id, {
                            checklist_items: updatedChecklist
                          });
                        }}
                        className="flex items-center justify-center w-5 h-5 rounded-full border border-red-500/30 hover:border-red-500/60 dark:border-red-400/30 dark:hover:border-red-400/60 transition-all cursor-pointer shrink-0"
                      >
                        {item.completed ? (
                          <Check className="text-emerald-500" size={13} strokeWidth={3} />
                        ) : (
                          <div className="w-1.5 h-1.5 rounded-full bg-transparent" />
                        )}
                      </button>
                      <span className={cn(
                        "text-xs font-semibold select-none transition-all",
                        item.completed ? "line-through text-gray-400 dark:text-gray-500" : "text-gray-700 dark:text-gray-200"
                      )}>
                        {item.text}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex gap-3.5 mt-2">
              <button
                type="button"
                onClick={() => handleDismissAlarm(activeAlarmAppointment.id)}
                className="flex-1 px-4 py-3 bg-gray-100 hover:bg-gray-200 dark:bg-[#202c33] dark:hover:bg-[#2c3d47] text-gray-700 dark:text-gray-200 rounded-2xl text-xs font-bold transition-all hover:scale-[1.02] active:scale-[0.98] border border-gray-200/40 dark:border-gray-700/40"
              >
                Dispensar
              </button>
              <button
                type="button"
                onClick={() => handleCompleteAlarmAppointment(
                  activeAlarmAppointment.id,
                  activeAlarmAppointment.checklist_items
                )}
                className="flex-1 px-4 py-3 bg-red-500 hover:bg-red-600 dark:bg-red-600 dark:hover:bg-red-700 text-white rounded-2xl text-xs font-bold transition-all shadow-md shadow-red-500/20 hover:scale-[1.02] active:scale-[0.98]"
              >
                Concluir
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Nossos Novos Modais Premium */}
      <ResolveTicketModal
        isOpen={!!resolvingTicketContactId}
        onClose={() => setResolvingTicketContactId(null)}
        activeTicket={activeTicket}
        contact={activeChat}
        onConfirm={async (problemDesc, resolution, reactivateAi, summaryText, problemsChecklist, errorLog, aiSummaryData) => {
          const targetContactId = resolvingTicketContactId;
          setResolvingTicketContactId(null);
          if (targetContactId) {
            const realContactId = targetContactId.includes('_') ? targetContactId.split('_')[0] : targetContactId;
            const memTicket = activeTicket?.contact_id === realContactId && activeTicket?.status === 'open'
              ? activeTicket
              : null;

            const modalTargetContact = contacts.find(c => c.id === targetContactId) || activeChat;
            const hadHumanPauseCooldown = shouldPreserveHumanAiPauseOnResolve(modalTargetContact);
            // Fecha modal e muda a tela imediatamente (< 50ms)
            activateStatusActionCooldown(850);
            const resolveResultPromise = executeResolve(
              targetContactId,
              reactivateAi,
              Boolean(reactivateAi && hadHumanPauseCooldown)
            );

            // Atualiza estatísticas, checklist mestre e resumo no ticket em background
            (async () => {
              try {
                const resObj = await resolveResultPromise;
                const dbTicket = memTicket || resObj?.closedTicket;
                if (!dbTicket?.id) return;

                const baseStats = await calculateFinalStats(targetContactId, dbTicket);
                const currentUserEmail = typeof window !== 'undefined' ? (localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email')) : null;
                const currentUserName = typeof window !== 'undefined' ? (localStorage.getItem('current_user_name') || sessionStorage.getItem('current_user_name')) : null;
                const operatorName = currentUserName || currentUserEmail || 'Atendente';

                const stats = {
                  ...baseStats,
                  summary: summaryText,
                  checklist: problemsChecklist,
                  closed_by: operatorName,
                  error_log: errorLog,
                  sentiment: aiSummaryData?.sentiment || 'Neutro',
                  root_cause: aiSummaryData?.root_cause || undefined,
                  improvement_suggestions: aiSummaryData?.improvement_suggestions || [],
                  key_learnings: aiSummaryData?.key_learnings || []
                };
                await useChatStore.getState().resolveActiveTicket(dbTicket.id, problemDesc, resolution, stats);
              } catch (bgErr) {
                console.error('Erro ao salvar detalhes do ticket resolvido:', bgErr);
              }
            })();
          }
        }}
      />

      <ClosedTicketsModal
        isOpen={isClosedTicketsOpen}
        onClose={() => setIsClosedTicketsOpen(false)}
      />

      <RenameModal 
        isOpen={!!contactToEdit} 
        onClose={() => setContactToEdit(null)} 
        contactData={contactToEdit} 
        onSave={(payload) => {
          if(contactToEdit) updateContactCRM(contactToEdit.id, payload);
        }} 
      />
      
      <DeleteModal 
        isOpen={!!contactToDelete} 
        onClose={() => setContactToDelete(null)} 
        contactName={contactToDelete?.name || ''} 
        onConfirm={() => {
          if(contactToDelete) deleteContact(contactToDelete.id);
        }} 
      />

      <ForwardMessageModal 
        isOpen={!!messageToForward}
        onClose={() => setMessageToForward(null)}
        contacts={contacts}
        message={messageToForward}
        activeInstanceId={activeChat?.instance_id || activeChannelFilter || connectedInstanceName || ''}
        onForward={(target) => forwardMessage(target, messageToForward, activeChat?.instance_id || activeChannelFilter || connectedInstanceName || '')}
        messagePreview={messageToForward?.text ? messageToForward.text.substring(0, 60) : (messageToForward?.mediaType ? `Mídia: ${messageToForward.mediaType}` : undefined)}
      />

      {/* Modal Premium para Extração e Validação de Regras RAG */}
      {isRagModalOpen && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in duration-300 text-left">
          <div className="bg-[#0b141a]/95 border border-amber-500/20 rounded-[2.5rem] p-6 md:p-8 max-w-2xl w-full shadow-2xl relative overflow-hidden animate-in zoom-in-95 duration-300 flex flex-col max-h-[90vh]">
            {/* Glow de fundo */}
            <div className="absolute -top-24 -left-24 w-48 h-48 bg-amber-500/10 rounded-full blur-[80px] pointer-events-none"></div>
            
            <div className="flex items-center justify-between border-b border-white/5 pb-4 mb-4 shrink-0">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-amber-500/20 text-amber-400 rounded-2xl shadow-inner border border-amber-500/15">
                  <BrainCircuit size={22} className="animate-pulse" />
                </div>
                <div>
                  <h3 className="text-lg font-extrabold text-gray-100">Extração Inteligente RAG</h3>
                  <p className="text-xs text-gray-400 mt-0.5">
                    Análise semântica da conversa com {activeChat?.name || 'Cliente'}
                  </p>
                </div>
              </div>
              <button 
                onClick={() => setIsRagModalOpen(false)}
                className="p-2 text-white/40 hover:text-white/80 hover:bg-white/5 rounded-xl transition-all"
                title="Fechar"
              >
                <X size={20} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto pr-1 scrollbar-thin my-2">
              {isRagExtracting ? (
                <div className="py-20 flex flex-col items-center justify-center gap-4 text-gray-400">
                  <div className="relative">
                    <div className="absolute inset-0 bg-amber-500 rounded-full blur-xl opacity-30 animate-pulse"></div>
                    <Loader2 size={40} className="animate-spin text-amber-500 relative z-10" />
                  </div>
                  <div className="text-center space-y-1">
                    <span className="text-sm font-bold text-gray-200 block">Lendo mensagens e processando regras...</span>
                    <span className="text-xs text-gray-400 block">Isso pode levar alguns segundos.</span>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="bg-amber-500/5 border border-amber-500/10 rounded-2xl p-4.5 mb-2">
                    <p className="text-xs text-gray-300 leading-relaxed font-semibold">
                      💡 Analisamos a conversa e extraímos as seguintes diretrizes corporativas abaixo. 
                      Revise, edite se necessário e selecione o que deseja alimentar na Base RAG do Bot.
                    </p>
                  </div>

                  <div className="space-y-3">
                    {extractedRules.map((rule, idx) => (
                      <div 
                        key={idx} 
                        className={cn(
                          "bg-white/5 dark:bg-black/30 border rounded-2xl p-4 transition-all duration-300 flex flex-col gap-3 relative overflow-hidden animate-in slide-in-from-bottom-2 duration-300",
                          rule.checked ? "border-amber-500/30 bg-amber-500/[0.01]" : "border-white/5 opacity-70"
                        )}
                      >
                        <div className="flex items-start gap-3">
                          <input
                            type="checkbox"
                            checked={rule.checked}
                            onChange={(e) => {
                              const next = [...extractedRules];
                              next[idx].checked = e.target.checked;
                              setExtractedRules(next);
                            }}
                            className="w-4.5 h-4.5 rounded border-gray-600 text-amber-500 focus:ring-amber-500/30 bg-black/40 mt-1 cursor-pointer"
                          />
                          <div className="flex-1">
                            <textarea
                              value={rule.text}
                              onChange={(e) => {
                                const next = [...extractedRules];
                                next[idx].text = e.target.value;
                                setExtractedRules(next);
                              }}
                              rows={2}
                              className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-gray-200 focus:outline-none focus:border-amber-500/50 focus:ring-2 focus:ring-amber-500/10 transition-all resize-none font-medium"
                              placeholder="Regra..."
                            />
                            
                            <div className="mt-2 flex items-center justify-between flex-wrap gap-2">
                              {rule.similarity && rule.similarity >= 0.75 ? (
                                <div className="flex items-center gap-1.5 text-[9px] text-amber-500 font-extrabold uppercase bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-md">
                                  <AlertTriangle size={10} />
                                  <span>Similaridade de {(rule.similarity * 100).toFixed(0)}%</span>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1.5 text-[9px] text-emerald-400 font-extrabold uppercase bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-md">
                                  <CheckCircle2 size={10} />
                                  <span>Informação Única / Nova</span>
                                </div>
                              )}

                              <button
                                type="button"
                                onClick={() => {
                                  setExtractedRules(extractedRules.filter((_, i) => i !== idx));
                                }}
                                className="text-gray-400 hover:text-red-500 text-[10px] font-bold flex items-center gap-1 hover:bg-red-500/10 px-2 py-1 rounded-lg transition-all"
                                title="Descartar Regra"
                              >
                                <Trash2 size={11} />
                                Descartar
                              </button>
                            </div>

                            {rule.similarity && rule.similarity >= 0.75 && rule.matchContent && (
                              <div className="mt-2 text-[10px] text-gray-400 italic bg-black/20 p-2.5 rounded-xl border border-white/5 select-none">
                                <span className="font-bold text-amber-500 not-italic block mb-0.5">Dado Existente no RAG:</span>
                                "{rule.matchContent.substring(0, 160)}..."
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Nome do Arquivo */}
                  <div className="flex flex-col gap-1.5 bg-black/20 p-4.5 rounded-2xl border border-white/5 mt-4">
                    <label className="text-[10px] font-black uppercase tracking-wider text-gray-400 flex items-center gap-1 select-none">
                      <Database size={11} />
                      <span>Nome do Arquivo na Base RAG (.txt)</span>
                    </label>
                    <input
                      type="text"
                      value={saveFileName}
                      onChange={e => setSaveFileName(e.target.value)}
                      className="bg-black/40 border border-white/10 rounded-xl px-3.5 py-2.5 text-xs text-gray-200 focus:outline-none focus:border-amber-500/50 transition-all font-semibold"
                      placeholder="Ex: regras_conversa.txt"
                    />
                    <span className="text-[9px] text-gray-500 font-semibold mt-0.5">
                      As regras marcadas serão compiladas e salvas sob este documento no RAG.
                    </span>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-3 mt-4 border-t border-white/5 pt-4 shrink-0">
              <button
                type="button"
                onClick={() => setIsRagModalOpen(false)}
                className="px-5 py-2.5 rounded-xl text-xs font-bold text-gray-400 hover:text-gray-200 hover:bg-white/5 transition-all"
                disabled={isSavingToRag}
              >
                Cancelar
              </button>
              
              {!isRagExtracting && extractedRules.length > 0 && (
                <button
                  type="button"
                  onClick={handleSaveToRag}
                  disabled={isSavingToRag || extractedRules.filter(r => r.checked).length === 0}
                  className="bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white rounded-xl px-5 py-2.5 text-xs font-bold shadow-lg shadow-amber-500/20 transition-all flex items-center gap-2"
                >
                  {isSavingToRag ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                  {isSavingToRag ? 'Gravando no RAG...' : 'Gravar no RAG'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <SnoozeModal 
        isOpen={!!showSnoozeModal}
        onClose={() => setShowSnoozeModal(null)}
        contactId={showSnoozeModal || ''}
      />
      
      <AssociatedCompaniesModal 
        isOpen={associatedCompaniesOpen}
        onClose={() => setAssociatedCompaniesOpen(false)}
        companies={activeChat?.company_ids?.map((id: string) => allCompanies.find((c: any) => c.id === id)).filter(Boolean) || []}
      />

      <CompanyDetailsModal
        isOpen={!!companyDetailsOpen}
        onClose={() => setCompanyDetailsOpen(null)}
        contact={companyDetailsOpen}
        parentContact={activeChat}
        onUpdateCompany={(updatedCompany) => {
          setAllCompanies(prev => prev.map(c => c.id === updatedCompany.id ? { ...c, ...updatedCompany } : c));
          if (activeChat && activeChat.id === updatedCompany.id) {
            setActiveChat({ ...activeChat, ...updatedCompany });
          }
        }}
        onClearAssociation={async () => {
          if (!activeChat || !companyDetailsOpen) return;
          try {
            const { supabase } = await import('../services/supabase');
            const cleanActiveChatId = activeChat.id.includes('_') ? activeChat.id.split('_')[0] : activeChat.id;
            
            // If the open details are of the active chat itself, clear all associated companies. Otherwise, filter out the specific company.
            const newCompanyIds = companyDetailsOpen.id === activeChat.id
              ? []
              : (activeChat.company_ids || []).filter((id: string) => id !== companyDetailsOpen.id);
            
            const updatePayload: any = { company_ids: newCompanyIds };
            if (companyDetailsOpen.id === activeChat.id) {
              updatePayload.fantasy_name = null;
            }
            
            const { error } = await supabase
              .from('contacts')
              .update(updatePayload)
              .eq('id', cleanActiveChatId);
              
            if (error) throw error;
            
            // Update active chat locally
            const updatedActiveChat = { 
              ...activeChat, 
              company_ids: newCompanyIds,
              ...(companyDetailsOpen.id === activeChat.id ? { fantasy_name: null } : {})
            };
            setActiveChat(updatedActiveChat);
            
            // Also update in the contacts list
            const currentContacts = useChatStore.getState().contacts;
            const updatedContacts = currentContacts.map((c: any) => {
              if (c.id === activeChat.id) {
                return { 
                  ...c, 
                  company_ids: newCompanyIds,
                  ...(companyDetailsOpen.id === activeChat.id ? { fantasy_name: null } : {})
                };
              }
              return c;
            });
            useChatStore.setState({ contacts: updatedContacts });
            
            setCompanyDetailsOpen(null);
            alert('Associação removida com sucesso!');
          } catch (err: any) {
            alert('Erro ao remover associação: ' + (err.message || String(err)));
          }
        }}
      />

      {/* Modal de Preview de Imagem Colada (Agora com Editor de Imagem) */}
      {pastedImage && (
        <ImageEditorModal 
          file={pastedImage}
          onClose={() => {
            setPastedImage(null);
            setPastedImagePreview(null);
            setPastedImageCaption('');
          }}
          onSend={(editedFile, caption) => {
            if (activeChatId) {
              const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
              
              // Fechar imediatamente para percepção instantânea
              setPastedImage(null);
              setPastedImagePreview(null);
              setPastedImageCaption('');
              
              // Fazer o envio async por trás dos panos com o novo suporte a caption
              useChatStore.getState().uploadAndSendMedia(
                activeChatId, 
                editedFile, 
                'image', 
                properTargetInstance as string,
                false,
                caption
              ).catch((err: any) => {
                if (err?.message !== 'whatsapp_offline') {
                  console.warn('[ImageEditorModal] Falha controlada ao enviar imagem:', err?.message || err);
                }
              });
            }
          }}
        />
      )}

      <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
      <AgentSettingsModal isOpen={isAgentSettingsOpen} onClose={() => setIsAgentSettingsOpen(false)} defaultTab={agentSettingsDefaultTab} />
      <TechnicalDocumentationModal isOpen={isTechDocsOpen} onClose={() => setIsTechDocsOpen(false)} />
      <SnoozedListModal isOpen={isSnoozedListOpen} onClose={() => setIsSnoozedListOpen(false)} />

      {/* Cockpit Premium em Tela Cheia para Alterar Raciocínio da IA */}
      {isReasoningModalOpen && reasoningBotMessage && (
        <div className="fixed inset-0 z-[9999] flex flex-col bg-[#0b141a] text-left animate-in fade-in duration-300 font-sans">
          
          {/* Header Barra Superior */}
          <div className="flex items-center justify-between px-6 py-4 bg-[#111b21] border-b border-white/10 shrink-0 shadow-md">
            <div className="flex items-center gap-3">
              <div className="p-3 bg-emerald-500/20 text-emerald-400 rounded-2xl border border-emerald-500/20 shadow-inner">
                <BrainCircuit size={24} className="animate-pulse" />
              </div>
              <div>
                <h3 className="text-lg font-black text-gray-100 flex items-center gap-2 tracking-wide">
                  Cockpit de Sintonia Fina da I.A. 
                  <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 border border-emerald-500/20">Multi-Empresa</span>
                </h3>
                <p className="text-xs text-gray-400 mt-0.5">
                  Ensine a IA a responder melhor fornecendo o comportamento/resposta ideal.
                </p>
              </div>
            </div>
            
            {/* Mobile View Tab Switcher */}
            <div className="flex lg:hidden bg-[#202c33] p-1 rounded-xl border border-white/5">
              <button 
                onClick={() => setActiveMobileTab('editor')}
                className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${activeMobileTab === 'editor' ? 'bg-[#005c4b] text-white' : 'text-gray-400'}`}
              >
                Ajuste & Prévia
              </button>
              <button 
                onClick={() => setActiveMobileTab('reference')}
                className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-all ${activeMobileTab === 'reference' ? 'bg-[#005c4b] text-white' : 'text-gray-400'}`}
              >
                Histórico & RAG
              </button>
            </div>

            <button 
              onClick={() => {
                setIsReasoningModalOpen(false);
                setReasoningBotMessage(null);
              }}
              className="p-2.5 text-white/40 hover:text-white/80 hover:bg-white/5 rounded-xl transition-all"
              title="Fechar Cockpit"
            >
              <X size={22} />
            </button>
          </div>

          {/* Corpo do Cockpit */}
          <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
            
            {/* Coluna de Referência (Esquerda no Desktop, Ocultável no Mobile) */}
            <div className={`${
              activeMobileTab === 'reference' ? 'flex' : 'hidden lg:flex'
            } w-full lg:w-[32%] xl:w-[28%] min-w-[320px] max-w-[420px] bg-[#111b21]/40 border-r border-white/5 flex flex-col overflow-hidden`}>
              
              {/* Tabs do Painel Esquerdo */}
              <div className="flex border-b border-white/5 bg-[#111b21]/20 shrink-0">
                <button
                  onClick={() => setActiveLeftTab('context')}
                  className={`flex-1 py-3 text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 border-b-2 transition-all ${
                    activeLeftTab === 'context' 
                      ? 'border-sky-500 text-sky-400 bg-white/5' 
                      : 'border-transparent text-gray-400 hover:text-gray-200'
                  }`}
                >
                  <History size={14} /> Conversa & Contexto
                </button>
                <button
                  onClick={() => setActiveLeftTab('manual')}
                  className={`flex-1 py-3 text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 border-b-2 transition-all ${
                    activeLeftTab === 'manual' 
                      ? 'border-emerald-500 text-emerald-400 bg-white/5' 
                      : 'border-transparent text-gray-400 hover:text-gray-200'
                  }`}
                >
                  <Database size={14} /> Manual RAG da Empresa
                </button>
              </div>

              {/* Conteúdo da Aba Esquerda */}
              <div className="flex-grow overflow-y-auto p-4 scrollbar-thin">
                
                {activeLeftTab === 'context' ? (
                  <div className="space-y-4 font-sans">
                    {/* Informações do Contato Ativo */}
                    {activeChat && (
                      <div className="p-3 bg-[#202c33]/40 border border-white/5 rounded-2xl flex items-center gap-3 shadow-inner">
                        <img 
                          src={activeChat.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(activeChat.name || 'C')}&background=00a884&color=fff`}
                          alt="Avatar"
                          className="w-10 h-10 rounded-full object-cover border border-white/10"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-bold text-gray-200 truncate">{activeChat.name || activeChat.phone}</p>
                          <p className="text-[11px] text-gray-400 font-mono mt-0.5">{activeChat.phone}</p>
                        </div>
                        {activeChat.ai_paused && (
                          <span className="text-[9px] font-extrabold bg-amber-500/20 text-amber-400 border border-amber-500/25 px-2 py-0.5 rounded-full uppercase">
                            I.A Pausada
                          </span>
                        )}
                      </div>
                    )}

                    <div className="text-[10px] font-bold text-gray-500 uppercase tracking-wider block mb-1">
                      Últimas Mensagens do Chat
                    </div>

                    {/* Preceding Messages */}
                    {getPrecedingContextMessages().map((msg: any, idx: number) => {
                      const isClient = msg.sender !== 'bot' && msg.sender !== 'human' && msg.sender !== 'system';
                      const isBot = msg.sender === 'bot';
                      
                      return (
                        <div 
                          key={idx} 
                          className={`flex flex-col max-w-[85%] ${
                            isClient ? 'mr-auto items-start' : 'ml-auto items-end'
                          }`}
                        >
                          <span className="text-[10px] text-gray-500 mb-0.5 px-2">
                            {isClient ? 'Cliente' : isBot ? 'I.A (Luna)' : 'Atendente'}
                          </span>
                          <div className={`rounded-2xl px-4 py-2 text-sm leading-relaxed ${
                            isClient 
                              ? 'bg-[#202c33] text-white rounded-tl-none border border-white/5 shadow-md' 
                              : 'bg-[#005c4b]/30 text-white rounded-tr-none border border-[#005c4b]/20 shadow-md'
                          }`}>
                            {msg.text}
                          </div>
                        </div>
                      );
                    })}

                    {/* Resposta Original (A que está sendo corrigida) */}
                    <div className="pt-2">
                      <div className="rounded-2xl p-4 bg-red-950/20 border border-red-500/25 shadow-lg relative overflow-hidden">
                        <div className="absolute top-0 right-0 p-2 bg-red-500/10 rounded-bl-xl border-l border-b border-red-500/20 text-[9px] font-bold text-red-400 uppercase tracking-wider">
                          Original Errada
                        </div>
                        <span className="text-[10px] font-bold text-red-400 uppercase tracking-wider block mb-1">
                          Resposta Gerada Pela I.A. (Original)
                        </span>
                        <div className="text-sm text-gray-300 leading-relaxed whitespace-pre-wrap select-text">
                          {reasoningBotMessage.text}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  // Aba do Manual RAG (Lista de Ajustes Existentes)
                  <div className="space-y-4 font-sans">
                    {/* Status da Vectorização do Manual */}
                    <div className="p-4 bg-[#111b21] border border-white/5 rounded-2xl space-y-2.5 relative overflow-hidden shadow-inner">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-gray-300 flex items-center gap-1.5 uppercase">
                          <Database size={13} className="text-emerald-400" /> RAG: Documento Unificado
                        </span>
                        {isLoadingRagDoc ? (
                          <Loader2 size={12} className="animate-spin text-emerald-400" />
                        ) : (
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                            ragDocInfo?.status === 'ready' 
                              ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/20' 
                              : ragDocInfo?.status === 'processing'
                              ? 'bg-amber-500/20 text-amber-400 border border-amber-500/20 animate-pulse'
                              : 'bg-red-500/20 text-red-400 border border-red-500/20'
                          }`}>
                            {ragDocInfo?.status || 'Não Iniciado'}
                          </span>
                        )}
                      </div>
                      
                      <div className="space-y-1.5 text-xs text-gray-400 border-t border-white/5 pt-2 font-sans">
                        <div className="flex justify-between">
                          <span>Nome:</span> 
                          <span className="text-gray-200 font-semibold">{ragDocInfo?.name || "Manual de Raciocínio e Ajustes da I.A"}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Blocos Vetoriais (Chunks):</span> 
                          <span className="text-gray-200 font-mono">{ragDocInfo?.metadata?.chunks_total || 0}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Última Atualização:</span> 
                          <span className="text-gray-200 font-mono">
                            {(() => {
                              if (ragDocInfo?.metadata?.last_update) {
                                return new Date(ragDocInfo.metadata.last_update).toLocaleString('pt-BR');
                              }
                              if (correctionsList.length > 0) {
                                const dates = correctionsList.map(c => c.created_at ? new Date(c.created_at).getTime() : 0).filter(t => t > 0);
                                if (dates.length > 0) {
                                  return new Date(Math.max(...dates)).toLocaleString('pt-BR');
                                }
                              }
                              return 'Sem atualizações';
                            })()}
                          </span>
                        </div>
                        {ragDocInfo?.metadata?.current_status && (
                          <p className="text-[10px] text-sky-400 mt-1 italic">
                            Status atual: {ragDocInfo.metadata.current_status}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Barra de Pesquisa de Correções */}
                    <div className="relative">
                      <input 
                        type="text"
                        value={searchCorrectionQuery}
                        onChange={(e) => setSearchCorrectionQuery(e.target.value)}
                        placeholder="Pesquisar ajustes de raciocínio..."
                        className="w-full bg-[#111b21] border border-white/5 rounded-xl pl-9 pr-4 py-2 text-xs text-white placeholder:text-gray-500 outline-none focus:border-emerald-500 transition-all shadow-inner"
                      />
                      <Search size={14} className="absolute left-3 top-2.5 text-gray-500" />
                    </div>

                    {/* Lista de Correções */}
                    <div className="space-y-3">
                      <div className="text-[10px] font-bold text-gray-500 uppercase tracking-wider block">
                        Ajustes de Raciocínio ({correctionsList.length})
                      </div>
                      
                      {isLoadingCorrections ? (
                        <div className="flex flex-col items-center justify-center py-8 text-gray-500 gap-2">
                          <Loader2 size={24} className="animate-spin text-emerald-400" />
                          <span className="text-xs">Buscando banco de correções...</span>
                        </div>
                      ) : correctionsList.length === 0 ? (
                        <div className="text-center py-8 text-gray-500 text-xs italic">
                          Nenhuma correção de raciocínio cadastrada ainda.
                        </div>
                      ) : (
                        correctionsList
                          .filter(c => 
                            c.user_query?.toLowerCase().includes(searchCorrectionQuery.toLowerCase()) || 
                            c.corrected_response?.toLowerCase().includes(searchCorrectionQuery.toLowerCase())
                          )
                          .map((corr) => (
                            <div key={corr.id} className="p-3 bg-[#111b21] border border-white/5 rounded-2xl space-y-2 group shadow-md relative overflow-hidden">
                              <div className="flex justify-between items-start">
                                <span className="text-[9px] font-bold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full uppercase tracking-wider">
                                  Regra Ativa
                                </span>
                                <button
                                  onClick={() => handleDeleteCorrection(corr.id)}
                                  className="text-gray-500 hover:text-red-400 p-1 rounded hover:bg-white/5 opacity-0 group-hover:opacity-100 transition-all"
                                  title="Excluir regra de raciocínio"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                              
                              <div className="space-y-1.5 text-xs">
                                {corr.context_summary && (
                                  <div>
                                    <span className="text-[10px] text-amber-500 font-bold block uppercase tracking-wider">Memória/Contexto da Conversa:</span>
                                    <p className="text-amber-400/90 italic">"{corr.context_summary}"</p>
                                  </div>
                                )}
                                <div>
                                  <span className="text-[10px] text-gray-500 font-bold block uppercase tracking-wider">Se o cliente perguntar:</span>
                                  <p className="text-gray-300 italic">"{corr.user_query}"</p>
                                </div>
                                <div>
                                  <span className="text-[10px] text-gray-500 font-bold block uppercase tracking-wider">A IA deve responder:</span>
                                  <p className="text-gray-200 whitespace-pre-wrap">"{corr.corrected_response}"</p>
                                </div>
                              </div>
                              <div className="flex flex-wrap justify-between items-center text-[9px] text-gray-500 border-t border-white/5 pt-1.5 mt-2 font-mono gap-1">
                                <span>Base: Manual de Raciocínio</span>
                                <span>Atualizado: {corr.created_at ? new Date(corr.created_at).toLocaleString('pt-BR') : 'Sem data'}</span>
                              </div>
                            </div>
                          ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Coluna Direita: Studio de Correção (Visível no Desktop, Ocultável no Mobile) */}
            <div className={`${
              activeMobileTab === 'editor' ? 'flex' : 'hidden lg:flex'
            } flex-grow flex-col overflow-y-auto p-6 bg-[#0b141a] scrollbar-thin`}>
              
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
                
                {/* Coluna Studio A: Entradas Principais */}
                <div className="space-y-6">
                  {/* Memória da Conversa (Contexto Recente) */}
                  <div className="space-y-1.5 font-sans">
                    <label className="text-xs font-bold text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                      <History size={14} /> Memória da Conversa (Contexto Recente)
                    </label>
                    <div className="relative">
                      <textarea
                        value={conversationContextSummary}
                        onChange={(e) => setConversationContextSummary(e.target.value)}
                        className="w-full bg-[#111b21] border border-white/10 rounded-2xl px-4 py-3 text-sm text-white placeholder:text-gray-500 outline-none focus:border-amber-500 transition-all resize-none shadow-inner"
                        rows={2}
                        placeholder={isContextSummaryLoading ? "Gerando sumário de contexto..." : "Descreva o contexto ou resumo recente da conversa..."}
                      />
                      {isContextSummaryLoading && (
                        <div className="absolute right-3 top-3">
                          <Loader2 size={16} className="animate-spin text-amber-400" />
                        </div>
                      )}
                    </div>
                    <span className="text-[10px] text-gray-500 block leading-normal">
                      A IA usará esta memória para ter mais contexto em respostas curtas (como "Sim" ou "Não") do cliente.
                    </span>
                  </div>

                  {/* Pergunta do Cliente (Gatilho) */}
                  <div className="space-y-1.5 font-sans">
                    <label className="text-xs font-bold text-sky-400 uppercase tracking-wider flex items-center gap-1.5">
                      <MessageSquare size={14} /> Pergunta do Cliente (Gatilho da Resposta)
                    </label>
                    <textarea
                      value={reasoningUserQuery}
                      onChange={(e) => setReasoningUserQuery(e.target.value)}
                      className="w-full bg-[#111b21] border border-white/10 rounded-2xl px-4 py-3 text-sm text-white placeholder:text-gray-500 outline-none focus:border-sky-500 transition-all resize-none shadow-inner"
                      rows={2}
                      placeholder="Pergunta do cliente..."
                    />
                    {conversationContextSummary && (
                      <div className="p-3 bg-sky-500/10 border border-sky-500/20 rounded-xl space-y-1 animate-in slide-in-from-top-2 duration-300">
                        <div className="flex items-center gap-1.5 text-[10px] font-bold text-sky-400 uppercase tracking-wider">
                          <History size={12} /> Contexto / Memória Vinculada
                        </div>
                        <p className="text-xs text-sky-200/90 italic truncate">
                          "{conversationContextSummary}"
                        </p>
                      </div>
                    )}
                    <span className="text-[10px] text-gray-500 block leading-normal">
                      A IA usará a semântica dessa frase para identificar quando aplicar a sua nova resposta corrigida.
                    </span>
                  </div>

                  {/* Resposta Ajustada Esperada */}
                  <div className="space-y-1.5 font-sans">
                    <label className="text-xs font-bold text-emerald-400 uppercase tracking-wider flex items-center gap-1.5">
                      <Edit2 size={14} /> Resposta Ajustada Esperada (Instrução Correta)
                    </label>
                    <textarea
                      value={reasoningCorrectedText}
                      onChange={(e) => setReasoningCorrectedText(e.target.value)}
                      className="w-full bg-[#111b21] border border-white/10 rounded-2xl px-4 py-3 text-sm text-white placeholder:text-gray-500 outline-none focus:border-emerald-500 transition-all min-h-[150px] shadow-inner font-normal"
                      placeholder="Escreva aqui como a IA deveria responder..."
                    />
                    
                    {/* Atalhos Rápidos do Assistente de I.A */}
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        onClick={() => handleHelperAction('suggest')}
                        disabled={isHelperLoading}
                        className="px-2.5 py-1 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 disabled:opacity-50 text-[11px] font-bold rounded-lg border border-emerald-500/20 flex items-center gap-1 transition-all"
                        title="Sugerir resposta ideal baseada na pergunta"
                      >
                        {helperActionActive === 'suggest' ? <Loader2 size={11} className="animate-spin" /> : <Bot size={12} />}
                        Sugerir Resposta
                      </button>
                      <button
                        onClick={() => handleHelperAction('humanize')}
                        disabled={isHelperLoading}
                        className="px-2.5 py-1 bg-[#202c33]/85 hover:bg-[#202c33] disabled:opacity-50 text-gray-200 text-[11px] font-medium rounded-lg border border-white/5 flex items-center gap-1 transition-all"
                        title="Deixar o texto mais humano e natural"
                      >
                        {helperActionActive === 'humanize' ? <Loader2 size={11} className="animate-spin" /> : <Wand2 size={12} />}
                        Humanizar
                      </button>
                      <button
                        onClick={() => handleHelperAction('grammar')}
                        disabled={isHelperLoading}
                        className="px-2.5 py-1 bg-[#202c33]/85 hover:bg-[#202c33] disabled:opacity-50 text-gray-200 text-[11px] font-medium rounded-lg border border-white/5 flex items-center gap-1 transition-all"
                        title="Corrigir erros ortográficos"
                      >
                        {helperActionActive === 'grammar' ? <Loader2 size={11} className="animate-spin" /> : <CheckCheck size={12} />}
                        Corrigir Gramática
                      </button>
                      <button
                        onClick={() => handleHelperAction('simplify')}
                        disabled={isHelperLoading}
                        className="px-2.5 py-1 bg-[#202c33]/85 hover:bg-[#202c33] disabled:opacity-50 text-gray-200 text-[11px] font-medium rounded-lg border border-white/5 flex items-center gap-1 transition-all"
                        title="Simplificar o texto"
                      >
                        {helperActionActive === 'simplify' ? <Loader2 size={11} className="animate-spin" /> : <Wand2 size={12} />}
                        Simplificar
                      </button>
                      <button
                        onClick={() => handleHelperAction('emoji')}
                        disabled={isHelperLoading}
                        className="px-2.5 py-1 bg-[#202c33]/85 hover:bg-[#202c33] disabled:opacity-50 text-gray-200 text-[11px] font-medium rounded-lg border border-white/5 flex items-center gap-1 transition-all"
                        title="Adicionar emojis amigáveis"
                      >
                        {helperActionActive === 'emoji' ? <Loader2 size={11} className="animate-spin" /> : <Smile size={12} />}
                        Emojis
                      </button>
                    </div>
                    
                    {/* Realtime Humanization Meter Panel */}
                    {(() => {
                      const analysis = getHumanizationScore(reasoningCorrectedText);
                      return (
                        <div className={`mt-2 rounded-2xl p-4 ${analysis.bg} border border-white/5 space-y-3 transition-all duration-300`}>
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-black uppercase tracking-wider text-gray-300 flex items-center gap-1.5">
                              <Sparkles size={14} className="text-emerald-400 animate-pulse" /> Diagnóstico de Humanização
                            </span>
                            <div className="flex items-center gap-2">
                              <span className={`text-[10px] font-bold uppercase ${analysis.color}`}>
                                {analysis.level}
                              </span>
                              <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${analysis.color} bg-black/20`}>
                                {analysis.score}%
                              </span>
                            </div>
                          </div>
                          
                          <div className="w-full h-1.5 bg-[#202c33] rounded-full overflow-hidden">
                            <div 
                              className={`h-full transition-all duration-500 rounded-full ${
                                analysis.score < 50 ? 'bg-red-500' : analysis.score < 80 ? 'bg-amber-500' : 'bg-emerald-500'
                              }`}
                              style={{ width: `${analysis.score}%` }}
                            />
                          </div>

                          {analysis.tips.length > 0 && (
                            <div className="space-y-1.5 pt-1 border-t border-white/5 max-h-[100px] overflow-y-auto scrollbar-thin">
                              {analysis.tips.map((tip, tIdx) => (
                                <div key={tIdx} className="flex items-start gap-1.5 text-xs text-gray-300">
                                  <span className="mt-1 shrink-0">
                                    {tip.type === 'good' ? (
                                      <span className="text-emerald-400">●</span>
                                    ) : tip.type === 'warning' ? (
                                      <span className="text-amber-500">▲</span>
                                    ) : (
                                      <span className="text-sky-400">ℹ</span>
                                    )}
                                  </span>
                                  <p className="leading-snug">{tip.text}</p>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </div>

                {/* Coluna Studio B: Ferramentas & Preview */}
                <div className="space-y-6">
                  {/* Assistente de Inteligência Artificial */}
                  <div className="bg-[#111b21]/60 border border-white/5 rounded-3xl p-5 space-y-4 shadow-inner relative overflow-hidden font-sans">
                    <div className="absolute top-0 right-0 w-32 h-32 bg-emerald-500/5 rounded-full blur-2xl pointer-events-none"></div>
                    
                    <div className="flex items-center justify-between border-b border-white/5 pb-2">
                      <span className="text-xs font-extrabold text-emerald-400 flex items-center gap-1.5 uppercase tracking-wider">
                        <Sparkles size={14} /> Assistente de Tom & Humanização (Gemini)
                      </span>
                      {isHelperLoading && (
                        <span className="text-[10px] text-emerald-400 flex items-center gap-1 font-semibold">
                          <Loader2 size={12} className="animate-spin" /> Processando texto...
                        </span>
                      )}
                    </div>

                    <div className="space-y-4">
                      {/* Tons de Voz */}
                      <div className="space-y-2">
                        <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider block">Mudar Tom de Voz:</label>
                        <div className="flex flex-wrap gap-2">
                          {[
                            { key: 'casual', label: 'Casual / Amigável', icon: Smile },
                            { key: 'professional', label: 'Profissional / Cortês', icon: Briefcase },
                            { key: 'empathetic', label: 'Super Empático', icon: HeartHandshake },
                            { key: 'enthusiastic', label: 'Entusiasta', icon: Sparkles }
                          ].map((t) => (
                            <button
                              key={t.key}
                              onClick={() => handleHelperAction('tone', t.key)}
                              disabled={isHelperLoading}
                              className="px-3 py-1.5 bg-[#202c33]/80 hover:bg-[#202c33] disabled:opacity-50 text-gray-200 text-xs font-medium rounded-xl border border-white/5 hover:border-emerald-500/20 flex items-center gap-1.5 transition-all"
                            >
                              {helperActionActive === `tone-${t.key}` && <Loader2 size={12} className="animate-spin" />}
                              {t.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Ações Rápidas */}
                      <div className="space-y-2">
                        <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider block">Ferramentas Rápidas de Humanização:</label>
                        <div className="flex flex-wrap gap-2">
                          <button
                            onClick={() => handleHelperAction('suggest')}
                            disabled={isHelperLoading}
                            className="px-3 py-1.5 bg-[#005c4b] hover:bg-[#005c4b]/80 disabled:opacity-50 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all shadow-md shadow-emerald-950/20"
                          >
                            {helperActionActive === 'suggest' ? <Loader2 size={12} className="animate-spin" /> : <Bot size={14} />}
                            Sugerir Resposta Ideal
                          </button>
                          <button
                            onClick={() => handleHelperAction('humanize')}
                            disabled={isHelperLoading}
                            className="px-3 py-1.5 bg-[#202c33]/80 hover:bg-[#202c33] disabled:opacity-50 text-gray-200 text-xs font-medium rounded-xl border border-white/5 flex items-center gap-1.5 transition-all"
                          >
                            {helperActionActive === 'humanize' ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={14} />}
                            Humanizar
                          </button>
                          <button
                            onClick={() => handleHelperAction('empathize')}
                            disabled={isHelperLoading}
                            className="px-3 py-1.5 bg-[#202c33]/80 hover:bg-[#202c33] disabled:opacity-50 text-gray-200 text-xs font-medium rounded-xl border border-white/5 flex items-center gap-1.5 transition-all"
                          >
                            {helperActionActive === 'empathize' ? <Loader2 size={12} className="animate-spin" /> : <HeartHandshake size={14} className="text-emerald-400" />}
                            Aplicar Empatia
                          </button>
                          <button
                            onClick={() => handleHelperAction('simplify')}
                            disabled={isHelperLoading}
                            className="px-3 py-1.5 bg-[#202c33]/80 hover:bg-[#202c33] disabled:opacity-50 text-gray-200 text-xs font-medium rounded-xl border border-white/5 flex items-center gap-1.5 transition-all"
                          >
                            {helperActionActive === 'simplify' ? <Loader2 size={12} className="animate-spin" /> : <Wand2 size={14} />}
                            Simplificar Linguagem
                          </button>
                          <button
                            onClick={() => handleHelperAction('emoji')}
                            disabled={isHelperLoading}
                            className="px-3 py-1.5 bg-[#202c33]/80 hover:bg-[#202c33] disabled:opacity-50 text-gray-200 text-xs font-medium rounded-xl border border-white/5 flex items-center gap-1.5 transition-all"
                          >
                            {helperActionActive === 'emoji' ? <Loader2 size={12} className="animate-spin" /> : <Smile size={14} />}
                            Adicionar Emojis
                          </button>
                          <button
                            onClick={() => handleHelperAction('grammar')}
                            disabled={isHelperLoading}
                            className="px-3 py-1.5 bg-[#202c33]/80 hover:bg-[#202c33] disabled:opacity-50 text-gray-200 text-xs font-medium rounded-xl border border-white/5 flex items-center gap-1.5 transition-all"
                          >
                            {helperActionActive === 'grammar' ? <Loader2 size={12} className="animate-spin" /> : <CheckCheck size={14} />}
                            Corrigir Gramática
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Simulador WhatsApp Live Preview */}
                  <div className="space-y-1.5 font-sans">
                    <label className="text-xs font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1.5">
                      <Smartphone size={14} /> Pré-visualização do WhatsApp
                    </label>
                    
                    <div className="w-full rounded-3xl overflow-hidden border border-white/10 bg-[#0b141a] shadow-lg flex flex-col relative h-[200px]">
                      <div className="absolute inset-0 bg-opacity-20 bg-[url('https://user-images.githubusercontent.com/15075759/28719144-86dc0f70-73b1-11e7-911d-60d70fcded21.png')] opacity-[0.04] pointer-events-none"></div>
                      
                      <div className="relative flex-1 overflow-y-auto p-4 flex flex-col justify-end space-y-3">
                        {reasoningUserQuery && (
                          <div className="flex flex-col max-w-[75%] mr-auto items-start animate-in slide-in-from-left duration-300">
                            <div className="rounded-2xl rounded-tl-none px-3.5 py-1.5 text-xs bg-[#202c33] text-white shadow-md">
                              {reasoningUserQuery}
                            </div>
                          </div>
                        )}
                        
                        <div className="flex flex-col max-w-[75%] ml-auto items-end animate-in slide-in-from-right duration-300">
                          <div className="rounded-2xl rounded-tr-none px-3.5 py-1.5 text-xs bg-[#005c4b] text-white shadow-md text-left whitespace-pre-wrap leading-relaxed select-text font-sans">
                            {reasoningCorrectedText || "Digite a resposta acima para ver a prévia..."}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

              </div>
            </div>
          </div>

          {/* Footer Barra Inferior */}
          <div className="px-6 py-4 bg-[#111b21] border-t border-white/10 flex flex-col sm:flex-row items-center justify-between gap-4 shrink-0 shadow-lg font-sans">
            <span className="text-[11px] text-gray-400 flex items-center gap-1.5 max-w-xl text-center sm:text-left leading-normal">
              <Database size={14} className="text-emerald-400 shrink-0" />
              Esta correção é armazenada na tabela RAG de raciocínio da empresa e sincronizada automaticamente em um documento RAG exclusivo (Manual de Ajustes) para que a IA aprenda em novos atendimentos de forma humana e com inteligência distribuída.
            </span>
            
            <div className="flex items-center gap-3 shrink-0">
              <button 
                onClick={() => {
                  setIsReasoningModalOpen(false);
                  setReasoningBotMessage(null);
                }}
                className="px-5 py-2.5 bg-white/5 hover:bg-white/10 text-gray-300 font-semibold rounded-xl text-sm transition-all"
                disabled={isSavingReasoning || isHelperLoading}
              >
                Cancelar
              </button>
              <button 
                onClick={handleSaveReasoningCorrection}
                className="px-6 py-2.5 bg-[#00a884] hover:bg-[#008f72] text-white font-bold rounded-xl text-sm shadow-lg shadow-[#00a884]/20 hover:shadow-[#00a884]/30 hover:-translate-y-0.5 transition-all flex items-center gap-2 disabled:opacity-50"
                disabled={isSavingReasoning || isHelperLoading || !reasoningCorrectedText.trim()}
              >
                {isSavingReasoning ? (
                  <>
                    <Loader2 size={16} className="animate-spin" />
                    Enriquecendo I.A...
                  </>
                ) : (
                  <>
                    <Save size={16} />
                    Salvar e Enriquecer IA
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}



      <BlockModal 
        isOpen={!!contactToBlock}
        onClose={() => setContactToBlock(null)}
        contactName={contactToBlock?.name || ''}
        isBlocked={contactToBlock?.isBlocked || false}
        onConfirm={async () => {
          if (contactToBlock?.id) {
            await toggleBlockContact(contactToBlock.id);
          }
        }}
      />

      <ContactLabelsModal
        isOpen={!!contactForLabels}
        onClose={() => setContactForLabels(null)}
        contactId={contactForLabels?.id || ''}
        contactName={contactForLabels?.name || contactForLabels?.phone || ''}
      />

      <NewChatModal 
        isOpen={isNewChatOpen}
        onClose={() => setIsNewChatOpen(false)}
        contacts={contacts}
        instances={availableInstancesList}
        defaultInstanceId={activeChannelFilter}
        onStartChat={(contactId, instanceId) => {
          setActiveChat(contactId);
          const properInstance = instanceId || connectedInstanceName;
          if (properInstance) {
            useChatStore.getState().loadHistoricalMessages(contactId, properInstance);
          }
        }}
        onStartNewNumber={(phone, instanceId) => {
          handlePrepareDraftChat(phone, instanceId);
          setIsNewChatOpen(false);
        }}
      />

      <GeminiEditorModal 
        isOpen={geminiModalState.isOpen}
        onClose={() => setGeminiModalState(prev => ({ ...prev, isOpen: false }))}
        originalText={geminiModalState.originalText}
        suggestedText={geminiModalState.suggestedText}
        intent={geminiModalState.intent}
        isInternalNote={chatMode !== 'chat'}
        analysisMetadata={geminiModalState.analysisMetadata}
        onSaveAnalysisAsNote={handleSaveAnalysisAsNote}
        onApply={(finalText) => {
          setInputText(finalText);
          if (textareaRef.current) {
            textareaRef.current.value = finalText;
            textareaRef.current.style.height = 'auto';
            textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 240)}px`;
          }
        }}
        onSend={async (finalText) => {
          if (isSendingRef.current) return;
          
          if (chatMode !== 'chat') {
            if (!activeChatId) return;
            if (chatMode === 'ai_steering') {
              setInputText(finalText);
              if (textareaRef.current) {
                textareaRef.current.value = finalText;
                textareaRef.current.style.height = 'auto';
                setTimeout(() => textareaRef.current?.focus(), 30);
              }
              return;
            }
            isSendingRef.current = true;
            setIsSendingMessage(true);
            try {
              const formattedChecklist = isTaskMode 
                ? checklistDraft
                    .filter(item => item.trim() !== '')
                    .map((item, idx) => ({ id: `item-${Date.now()}-${idx}`, text: item, completed: false }))
                : [];
                
              await useChatStore.getState().createInternalNote(
                activeChatId,
                finalText,
                undefined,
                undefined,
                undefined,
                isTaskMode,
                taskAssignedTo,
                formattedChecklist
              );
              
              setInputText('');
              setChecklistDraft([]);
              setIsTaskMode(false);
              setTaskAssignedTo(null);
              if (textareaRef.current) {
                textareaRef.current.style.height = 'auto';
              }
            } catch (err) {
              console.error('[GeminiEditorModal onSend Note] Erro ao salvar anotação interna:', err);
            } finally {
              isSendingRef.current = false;
              setIsSendingMessage(false);
            }
            return;
          }

          // Modo WhatsApp
          const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
          if (activeChatId && properTargetInstance) {
            if (isSendingRef.current) return;
            isSendingRef.current = true;
            setIsSendingMessage(true);
            setInputText('');
            if (textareaRef.current) {
               textareaRef.current.value = '';
               textareaRef.current.style.height = 'auto';
            }
            try {
              await sendHumanMessage(activeChatId, finalText, properTargetInstance as string);
              setSendErrorBanner(null);
            } catch (err: any) {
              console.error('[GeminiEditorModal onSend] Erro ao enviar mensagem:', err);
              setInputText(finalText);
              if (textareaRef.current) {
                textareaRef.current.value = finalText;
                textareaRef.current.style.height = 'auto';
                setTimeout(() => textareaRef.current?.focus(), 50);
              }
              setSendErrorBanner({
                text: finalText,
                error: err?.message || 'Falha ao enviar mensagem gerada pela IA.',
                contactId: activeChatId,
                instanceName: properTargetInstance as string,
                timestamp: Date.now()
              });
            } finally {
              setTimeout(() => {
                isSendingRef.current = false;
                setIsSendingMessage(false);
              }, 400);
            }
          }
        }}
      />

      {/* Modal de Confirmação de Resolução de Tickets em Lote (Design Premium) */}
      {isConfirmBatchResolveOpen && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="absolute inset-0 bg-black/60 dark:bg-black/85 backdrop-blur-sm transition-opacity" onClick={() => setIsConfirmBatchResolveOpen(false)} />
          
          <div className="relative bg-white dark:bg-[#202c33] rounded-3xl p-6 max-w-md w-full shadow-2xl border border-violet-500/10 dark:border-violet-500/20 transform transition-all animate-in fade-in zoom-in-95 duration-200">
            <div className="flex flex-col items-center text-center">
              <div className="w-16 h-16 rounded-2xl bg-violet-500/10 dark:bg-violet-500/20 flex items-center justify-center text-violet-600 dark:text-violet-400 mb-4 shadow-inner ring-4 ring-violet-500/5">
                <Ticket size={32} className="animate-pulse" />
              </div>
              
              <h3 className="text-xl font-bold text-gray-900 dark:text-white mb-2 leading-snug">
                Fechar Todos os Tickets Ativos?
              </h3>
              
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-6 leading-relaxed">
                Esta ação marcará **todas as conversas ativas** {activeChannelFilter ? `da instância "${activeChannelFilter}"` : ''} como resolvidas (concluídas). Elas serão removidas da visualização ativa e arquivadas no banco de dados.
              </p>
              
              <div className="flex items-center gap-2 p-3 bg-amber-500/10 border border-amber-500/20 rounded-2xl text-amber-600 dark:text-amber-400 text-xs mb-6 w-full justify-center">
                <AlertTriangle size={14} className="shrink-0" />
                <span>Esta operação será registrada nos logs de auditoria.</span>
              </div>
              
              <div className="flex gap-3 w-full">
                <button
                  onClick={() => setIsConfirmBatchResolveOpen(false)}
                  className="flex-1 py-3 px-4 rounded-xl text-sm font-semibold bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-200 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  onClick={handleBatchResolveConfirm}
                  disabled={isProcessingBatchResolve}
                  className="flex-1 py-3 px-4 rounded-xl text-sm font-semibold bg-gradient-to-tr from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 text-white shadow-md shadow-violet-500/25 transition-all flex items-center justify-center gap-2"
                >
                  {isProcessingBatchResolve ? (
                    <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span>
                  ) : (
                    <>
                      <CheckCheck size={16} />
                      Sim, Fechar Todos
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Toast Flutuante de Undo (Desfazer) para Encerramento em Lote */}
      {isUndoToastVisible && (
        <div className="fixed bottom-6 left-6 z-[9999] max-w-sm w-full bg-white/80 dark:bg-[#202c33]/85 backdrop-blur-xl border border-violet-500/20 dark:border-violet-500/30 rounded-3xl p-4 shadow-2xl flex items-center justify-between gap-4 animate-in fade-in slide-in-from-bottom-5 duration-300 ring-4 ring-violet-500/5">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-violet-500/20 dark:bg-violet-500/30 rounded-2xl text-violet-600 dark:text-violet-400 flex items-center justify-center shadow-inner">
              <CheckSquare size={18} />
            </div>
            <div className="flex flex-col">
              <span className="text-xs font-bold text-gray-900 dark:text-white">{batchResolvedCount} Tickets Resolvidos</span>
              <span className="text-[10px] text-gray-500 dark:text-gray-400">Ação registrada na auditoria.</span>
            </div>
          </div>
          <button
            onClick={handleUndoBatchResolve}
            className="flex items-center gap-1.5 px-3 py-2 bg-gradient-to-tr from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 text-white rounded-xl text-xs font-bold uppercase transition-all shadow-md shadow-violet-500/20"
          >
            <Undo2 size={12} />
            Desfazer
          </button>
        </div>
      )}

      {/* MainSidebar movido para o MainLayout global */}

      {/* Middle Sidebar (Contacts List) */}
      <div 
        ref={sidebarRef}
        className={cn(
          "w-full border-r border-[#d1d7db] dark:border-[#222d34] flex flex-col bg-white dark:bg-[#111b21] shrink-0",
          !isDragging && "transition-all",
          activeChatId
            ? isXPointRemoteOpen && xpointRemoteWidthMode === 'expanded'
              ? "hidden 2xl:flex"
              : "hidden md:flex"
            : "flex"
        )}
        style={{
          width:
            window.innerWidth >= 768
              ? isXPointRemoteOpen &&
                !activeChat &&
                !draftNewChat &&
                ((xpointRemoteWidthMode === 'expanded' && !xpointRemoteCustomWidth) ||
                  (xpointRemoteWidthMode === 'compact' && window.innerWidth < 1280))
                ? '100%'
                : isXPointRemoteOpen && xpointRemoteWidthMode !== 'fullscreen'
                ? Math.min(sidebarWidth, 360)
                : sidebarWidth
              : '100%',
          maxWidth:
            window.innerWidth >= 768
              ? isXPointRemoteOpen &&
                !activeChat &&
                !draftNewChat &&
                ((xpointRemoteWidthMode === 'expanded' && !xpointRemoteCustomWidth) ||
                  (xpointRemoteWidthMode === 'compact' && window.innerWidth < 1280))
                ? '100%'
                : isXPointRemoteOpen && xpointRemoteWidthMode !== 'fullscreen'
                ? Math.min(sidebarWidth, 360)
                : sidebarWidth
              : '100%',
        }}
        onClick={() => setActiveDropdown(null)} // fecha qq dropdown ao clicar fora
      >
        
        {/* Header Premium da Sidebar */}
        <div className={cn(
          "h-20 bg-white/50 dark:bg-[#202c33]/80 backdrop-blur-xl flex flex-col justify-center px-2.5 sm:px-3 py-2 border-b border-[#d1d7db] dark:border-[#222d34] flex-shrink-0 shadow-sm relative transition-all duration-200 overflow-x-clip",
          activeDropdown === 'sidebar-menu' ? "z-30" : "z-10"
        )}>
          <div className="flex items-center justify-between w-full mt-1 gap-1 min-w-0">
            <div className="flex items-center gap-1 min-w-0 shrink-0">
              {/* Botão de Voltar (Oculto na tela principal de conversas no mobile) */}
              <button 
                onClick={() => navigate(-1)}
                aria-label="Voltar"
                title="Voltar para a página anterior"
                className="hidden xl:flex items-center justify-center p-1 rounded-full hover:bg-black/5 dark:hover:bg-white/5 text-[#54656f] dark:text-[#aebac1] transition-all min-w-[28px] min-h-[28px]"
              >
                <ChevronLeft size={18} strokeWidth={2.5} />
              </button>
              <button 
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  setShowMainSidebar(!showMainSidebar);
                }}
                className="flex p-1 rounded-full hover:bg-black/5 dark:hover:bg-white/5 text-[#54656f] dark:text-[#aebac1] transition-colors shrink-0"
                title={showMainSidebar ? "Ocultar Menu Principal" : "Mostrar Menu Principal"}
              >
                <Menu size={18} />
              </button>
              <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-gradient-to-tr from-[#00a884] to-teal-400 flex items-center justify-center text-white text-[11px] font-bold shadow-sm ring-2 ring-white dark:ring-[#202c33] shrink-0 select-none">
                RA
              </div>
            </div>
            
            <div className="flex gap-0.5 sm:gap-1 text-[#54656f] dark:text-[#aebac1] items-center shrink-0 min-w-0">
              {/* Botão de Controle Global da IA (Visível apenas em mobile/tablet) */}
              <button 
                className={cn(
                  "p-1.5 rounded-full transition-all duration-300 relative group lg:hidden",
                  globalAiEnabled 
                    ? "bg-[#00a884]/15 text-[#00a884] hover:bg-[#00a884]/25 shadow-[0_0_12px_rgba(0,168,132,0.3)] border border-[#00a884]/20" 
                    : "bg-gray-100 dark:bg-gray-800/60 text-gray-400 dark:text-slate-500 hover:bg-gray-200 dark:hover:bg-gray-700/60 border border-transparent"
                )}
                title={(() => {
                  if (globalAiAuditInfo?.updated_by && globalAiAuditInfo?.updated_at) {
                    try {
                      const d = new Date(globalAiAuditInfo.updated_at);
                      const day = String(d.getDate()).padStart(2, '0');
                      const month = String(d.getMonth() + 1).padStart(2, '0');
                      const hours = String(d.getHours()).padStart(2, '0');
                      const mins = String(d.getMinutes()).padStart(2, '0');
                      return `Robô I.A: ${globalAiEnabled ? 'Ativo' : 'Inativo'} por ${globalAiAuditInfo.updated_by} ${day}/${month} às ${hours}:${mins}h`;
                    } catch(e) {}
                  }
                  return globalAiEnabled ? "Desativar Robô I.A (Global)" : "Ativar Robô I.A (Global)";
                })()}
                onClick={() => toggleGlobalAi()}
              >
                <Bot size={18} className={cn("transition-transform duration-500", globalAiEnabled && "animate-pulse scale-105")} />
                {/* Indicador de Status */}
                <span className={cn(
                  "absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full border border-white dark:border-[#202c33] shadow-sm transition-all duration-300",
                  globalAiEnabled 
                    ? "bg-emerald-500 animate-pulse" 
                    : "bg-red-500"
                )}></span>
              </button>

              <button 
                className="p-1.5 rounded-full hover:bg-black/5 dark:hover:bg-white/5 transition-all text-[#00a884]" 
                title="Nova Conversa"
                onClick={() => setIsNewChatOpen(true)}
              >
                <MessageSquarePlus size={18} />
              </button>
              
              <button 
                className="p-1.5 rounded-full hover:bg-black/5 dark:hover:bg-white/5 transition-all text-emerald-500" 
                title="Base de Conhecimento RAG" 
                onClick={() => navigate('/knowledge')}
              >
                <BrainCircuit size={18} />
              </button>
              
              {/* Badge Permanente de Ambiente (PRODUÇÃO / ALFA) */}
              {(() => {
                const env = getCurrentEnvironment();
                const isAdmin = true; // Permite visualização e gestão por administradores
                return (
                  <div 
                    onClick={async () => {
                      if (!isAdmin) return;
                      const nextEnv = env.id === 'production' ? 'alpha' : 'production';
                      const confirmChange = window.confirm(`Deseja alterar o ambiente ativo para ${nextEnv.toUpperCase()} (${ENVIRONMENTS[nextEnv].url})?\n\nO sistema irá validar se o servidor ${nextEnv.toUpperCase()} está online antes da confirmação.`);
                      if (!confirmChange) return;

                      const val = await validateServerEnvironment(nextEnv);
                      if (!val.valid) {
                        alert(`⚠️ Divergência/Falha de Conexão no Ambiente ${nextEnv.toUpperCase()}!\n\nErro: ${val.error || 'Servidor indisponível ou configurado com ambiente divergente.'}\n\nA troca foi cancelada para proteger os dados.`);
                        return;
                      }

                      setEnvironment(nextEnv);
                      window.location.reload();
                    }}
                    className={cn(
                      "flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold cursor-pointer transition-all hover:scale-105 select-none shrink-0",
                      env.id === 'alpha' 
                        ? "bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/30 shadow-[0_0_10px_rgba(244,63,94,0.2)]" 
                        : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30"
                    )}
                    title={isAdmin ? `Ambiente Atual: ${env.name}. Clique para alternar ambiente.` : `Ambiente Servidor: ${env.name}`}
                  >
                    <span className={cn("w-1.5 h-1.5 rounded-full shrink-0", env.id === 'alpha' ? "bg-rose-500 animate-pulse" : "bg-emerald-500")} />
                    <span className="tracking-tight uppercase">
                      <span>{env.id === 'alpha' ? 'ALF' : 'PROD'}</span>
                    </span>
                  </div>
                );
              })()}

              <PersonalSoundQuickButton
                tenantId={tenantInfo?.id || null}
                onOpenFullNotifications={() => {
                  setAgentSettingsDefaultTab('notifications');
                  setIsAgentSettingsOpen(true);
                }}
              />

              <ThemeToggle className="p-1.5" size={18} />
              
              {/* Menu de Opções Avançadas */}
              <div className="relative">
                <button 
                  className="p-1.5 rounded-full hover:bg-black/5 dark:hover:bg-white/5 transition-all text-[#54656f] dark:text-[#aebac1]"
                  title="Mais Opções"
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveDropdown(activeDropdown === 'sidebar-menu' ? null : 'sidebar-menu');
                  }}
                >
                  <MoreVertical size={18} />
                </button>
                {activeDropdown === 'sidebar-menu' && (
                  <div className="absolute right-0 top-12 w-56 bg-white dark:bg-[#233138] rounded-xl shadow-[0_8px_30px_rgb(0,0,0,0.12)] border border-gray-100 dark:border-[#304046] py-2 z-50 animate-in fade-in zoom-in-95 duration-200">
                    <button className="w-full text-left px-5 py-3 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3">
                      <Star size={18} className="text-yellow-500" />
                      <span className="text-[15px] text-[#3b4a54] dark:text-[#d1d7db]">Favoritas</span>
                    </button>
                    <button onClick={() => { navigate('/settings/labels'); setActiveDropdown(null); }} className="w-full text-left px-5 py-3 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3">
                      <Tag size={18} className="text-blue-500" />
                      <span className="text-[15px] text-[#3b4a54] dark:text-[#d1d7db]">Editar Etiquetas</span>
                    </button>
                    <button onClick={() => { markAllAsRead(); setActiveDropdown(null); }} className="w-full text-left px-5 py-3 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3">
                      <CheckCheck size={18} className="text-[#00a884]" />
                      <span className="text-[15px] text-[#3b4a54] dark:text-[#d1d7db]">Marcar todas lidas</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveDropdown(null);
                        handleOpenBulkResumeAiModal();
                      }}
                      className="w-full text-left px-5 py-3 hover:bg-emerald-500/10 dark:hover:bg-emerald-500/10 flex items-center justify-between gap-2 border-t border-gray-100 dark:border-[#304046] cursor-pointer"
                    >
                      <span className="flex items-center gap-3">
                        <Play size={17} className="text-emerald-500 fill-emerald-500/20" />
                        <span className="text-[15px] font-medium text-[#3b4a54] dark:text-[#d1d7db]">Despausar I.A em Lote</span>
                      </span>
                      {pausedChatsCountInChannel > 0 && (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-600 dark:text-amber-400">
                          {pausedChatsCountInChannel}
                        </span>
                      )}
                    </button>
                    {isDevLoggerEnabled && (
                      <a href="/swagger/teste.html" target="_blank" rel="noopener noreferrer" className="w-full text-left px-5 py-3 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 border-t border-gray-100 dark:border-[#304046]">
                        <Terminal size={18} className="text-blue-500" />
                        <span className="text-[15px] text-[#3b4a54] dark:text-[#d1d7db]">Swagger / API Docs</span>
                      </a>
                    )}
                    <button onClick={() => { setAgentSettingsDefaultTab('profile'); setIsAgentSettingsOpen(true); setActiveDropdown(null); }} className="w-full text-left px-5 py-3 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 border-t border-gray-100 dark:border-[#304046]">
                      <User size={18} className="text-emerald-500" />
                      <span className="text-[15px] text-[#3b4a54] dark:text-[#d1d7db]">Perfil do Agente</span>
                    </button>
                    <button onClick={() => { setIsSettingsOpen(true); setActiveDropdown(null); }} className="w-full text-left px-5 py-3 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3">
                      <Settings size={18} />
                      <span className="text-[15px] text-[#3b4a54] dark:text-[#d1d7db]">Configurações</span>
                    </button>

                    {/* Alternador de Ambiente para Admins */}
                    {(() => {
                      const env = getCurrentEnvironment();
                      const nextEnv = env.id === 'production' ? 'alpha' : 'production';
                      return (
                        <button 
                          onClick={async () => {
                            setActiveDropdown(null);
                            const confirmChange = window.confirm(`Deseja alterar o ambiente ativo para ${nextEnv.toUpperCase()} (${ENVIRONMENTS[nextEnv].url})?\n\nO sistema irá validar se o servidor ${nextEnv.toUpperCase()} está online antes da confirmação.`);
                            if (!confirmChange) return;

                            const val = await validateServerEnvironment(nextEnv);
                            if (!val.valid) {
                              alert(`⚠️ Divergência/Falha de Conexão no Ambiente ${nextEnv.toUpperCase()}!\n\nErro: ${val.error || 'Servidor indisponível ou configurado com ambiente divergente.'}\n\nA troca foi cancelada para proteger os dados.`);
                              return;
                            }

                            setEnvironment(nextEnv);
                            window.location.reload();
                          }}
                          className="w-full text-left px-5 py-3 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 border-t border-gray-100 dark:border-[#304046]"
                        >
                          <Globe size={18} className={env.id === 'alpha' ? "text-rose-500" : "text-emerald-500"} />
                          <div className="flex flex-col">
                            <span className="text-[14px] font-bold text-[#3b4a54] dark:text-[#d1d7db]">
                              Ambiente: {env.name}
                            </span>
                            <span className="text-[11px] text-gray-400">
                              {env.id === 'alpha' ? 'Alternar para Produção' : 'Alternar para Alfa'}
                            </span>
                          </div>
                        </button>
                      );
                    })()}

                    <button
                      onClick={() => { setIsTechDocsOpen(true); setActiveDropdown(null); }}
                      className="w-full text-left px-5 py-3 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 border-t border-gray-100 dark:border-[#304046]"
                    >
                      <BookOpen size={18} className="text-indigo-500 dark:text-indigo-400" />
                      <div className="flex flex-col">
                        <span className="text-[14px] font-bold text-[#3b4a54] dark:text-[#d1d7db]">
                          Documentação Técnica
                        </span>
                        <span className="text-[11px] text-gray-400">
                          Arquitetura, APIs & Migrações
                        </span>
                      </div>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Alerta de Desconexão (Offline Banner) - Sidebar */}
        {activeChannelFilter && instancesStatus[activeChannelFilter] === 'connecting' && (
          <div className="bg-yellow-50 dark:bg-yellow-950/20 border-y border-yellow-200/50 dark:border-yellow-900/30 p-3 flex flex-col gap-1 z-20 shadow-sm animate-in fade-in zoom-in-95 duration-300">
             <div className="flex items-center gap-2 text-yellow-600 dark:text-yellow-500 font-bold text-sm">
                <span className="w-2 h-2 rounded-full bg-yellow-500 animate-ping absolute"></span>
                <span className="w-2 h-2 rounded-full bg-yellow-500 relative"></span>
                Atenção: Restabelecendo Conexão
             </div>
             <p className="text-xs text-yellow-700/80 dark:text-yellow-400/80 leading-tight">
                A conexão com o WhatsApp oscilou e o sistema está reconectando automaticamente em segundo plano. Por favor, aguarde alguns instantes.
             </p>
             <div className="flex items-center gap-2 mt-1">
                 <button onClick={() => {
                   const resolvedId = (activeChannelFilter ? instanceCache.getId(activeChannelFilter) || activeChannelFilter : null);
                   useChatStore.getState().openQRModal(resolvedId);
                 }} className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white py-1.5 px-3 rounded-md font-medium transition-colors w-fit flex items-center gap-1">
                    <Power size={12} /> Reconectar
                 </button>
                 <button onClick={() => handleOpenLog48(activeChannelFilter)} className="text-xs bg-blue-100 dark:bg-blue-900/40 hover:bg-blue-200 dark:hover:bg-blue-800/40 text-blue-700 dark:text-blue-300 py-1.5 px-3 rounded-md font-medium transition-colors w-fit flex items-center gap-1">
                    <History size={12} /> Log
                 </button>
              </div>
          </div>
        )}

        {activeChannelFilter && 
          instancesStatus[activeChannelFilter] !== 'connected' && 
          instancesStatus[activeChannelFilter] !== 'connected_local' && 
          instancesStatus[activeChannelFilter] !== 'connecting' && (
          <div className="bg-orange-50 dark:bg-orange-950/40 border-y border-orange-200 dark:border-orange-900/50 p-3 flex flex-col gap-1 z-20 shadow-sm animate-in fade-in zoom-in-95 duration-300">
             <div className="flex items-center gap-2 text-orange-600 dark:text-orange-400 font-bold text-sm">
                <span className="w-2 h-2 rounded-full bg-orange-500 animate-ping absolute"></span>
                <span className="w-2 h-2 rounded-full bg-orange-500 relative"></span>
                Atenção: Instância Offline
             </div>
             <p className="text-xs text-orange-700/80 dark:text-orange-300/80 leading-tight">
                A instância "{getChannelDisplayName(activeChannelFilter)}" está offline. Verifique o aparelho ou tente reconectar.
             </p>
             <div className="flex items-center gap-2 mt-1">
                 <button onClick={() => {
                   const resolvedId = (activeChannelFilter ? instanceCache.getId(activeChannelFilter) || activeChannelFilter : null);
                   useChatStore.getState().openQRModal(resolvedId);
                 }} className="text-xs bg-emerald-600 hover:bg-emerald-700 text-white py-1.5 px-3 rounded-md font-medium transition-colors w-fit flex items-center gap-1">
                    <Power size={12} /> Reconectar
                 </button>
                 <button onClick={() => handleOpenLog48(activeChannelFilter)} className="text-xs bg-blue-100 dark:bg-blue-900/40 hover:bg-blue-200 dark:hover:bg-blue-800/40 text-blue-700 dark:text-blue-300 py-1.5 px-3 rounded-md font-medium transition-colors w-fit flex items-center gap-1">
                    <History size={12} /> Log
                 </button>
              </div>
          </div>
        )}

        {/* Pill Compacto de Status Ativo do Recesso / Recado por Período da IA */}
        {periodNoticeEval.status === 'active' && (
          <div className="mx-3 mt-2 mb-0.5 z-10">
            <button
              type="button"
              onClick={() =>
                window.dispatchEvent(new CustomEvent('open-ai-period-notice-modal'))
              }
              title={`Recado por Período Ativo (${periodNoticeEval.config.title || 'Recesso'}) • Despausa automática em ${periodNoticeEval.returnLabel}. Clique para configurar.`}
              className="w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl border border-amber-500/40 bg-gradient-to-r from-amber-500/15 via-violet-500/10 to-amber-500/15 hover:from-amber-500/25 hover:to-violet-500/20 text-amber-900 dark:text-amber-200 shadow-sm transition-all active:scale-[0.98] cursor-pointer"
            >
              <span className="flex items-center gap-1.5 min-w-0 text-[11px] font-extrabold truncate">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse shrink-0" />
                <span className="truncate">
                  🏖️ Recesso IA até {periodNoticeEval.shortDateLabel}
                </span>
              </span>
              <span className="text-[10px] font-bold text-amber-700 dark:text-amber-300/90 shrink-0">
                {periodNoticeEval.shortReturnLabel}
              </span>
            </button>
          </div>
        )}

        {/* Painel Premium de Controle Rápido (Saúde do Sistema & Modo Ticket) */}
        <div className="flex items-center gap-2 mx-3 my-2 z-10 relative">
          {/* Botão de Semáforo de Saúde / Seletor de Caixas de Entrada */}
          <div className="flex-[1.15] min-w-0 relative flex items-stretch">
            <button 
              onClick={(e) => {
                e.stopPropagation();
                if (hasMultipleInstances) {
                  setActiveDropdown(activeDropdown === 'channel-picker' ? null : 'channel-picker');
                } else {
                  setShowHealthPanel(!showHealthPanel);
                }
              }}
              title={
                hasMultipleInstances
                  ? (selectedChannelFilters && selectedChannelFilters.length > 1
                      ? `${selectedChannelFilters.length} Caixas Ativas`
                      : (selectedChannelFilters && selectedChannelFilters.length === 1)
                        ? getChannelDisplayName(selectedChannelFilters[0])
                        : activeChannelFilter 
                          ? getChannelDisplayName(activeChannelFilter)
                          : "Todas as Caixas")
                  : (activeChannelFilter ? getChannelDisplayName(activeChannelFilter) : "Status da Caixa")
              }
              className={cn(
                "flex-1 min-w-0 px-2.5 py-2.5 bg-white/40 dark:bg-black/20 backdrop-blur-md border border-gray-200/50 dark:border-white/5 rounded-2xl flex items-center justify-between gap-1.5 transition-all hover:bg-gray-100/50 dark:hover:bg-white/10 active:scale-[0.98] shadow-sm select-none animate-in fade-in",
                ((!hasMultipleInstances && showHealthPanel) || (hasMultipleInstances && activeDropdown === 'channel-picker')) && "bg-gray-100/50 dark:bg-white/10 border-gray-300/50 dark:border-white/10 ring-1 ring-[#00a884]/30"
              )}
            >
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                {/* Indicador de Status com suporte a múltiplos canais selecionados */}
                {selectedChannelFilters && selectedChannelFilters.length > 1 ? (
                  <div className="flex -space-x-1 shrink-0 items-center">
                    {selectedChannelFilters.slice(0, 3).map((fId: string) => {
                      const instObj = tenantInstances.find((i: any) => i.id === fId || i.display_name === fId);
                      const isConn = instancesStatus[fId] === 'connected' || instancesStatus[fId] === 'connected_local';
                      return (
                        <span 
                          key={fId}
                          className="w-2.5 h-2.5 rounded-full ring-1 ring-white dark:ring-[#161f26] shrink-0"
                          style={{ backgroundColor: instObj?.color || (isConn ? '#10b981' : '#f43f5e') }}
                        />
                      );
                    })}
                  </div>
                ) : (
                  <span className="relative flex h-2 w-2 shrink-0">
                    <span className={cn(
                      "animate-ping absolute inline-flex h-full w-full rounded-full opacity-75",
                      (() => {
                        const targetId = (selectedChannelFilters && selectedChannelFilters.length === 1) 
                          ? selectedChannelFilters[0] 
                          : activeChannelFilter;

                        if (hasMultipleInstances && targetId) {
                          const actInst = tenantInstances.find(i => i.id === targetId || i.display_name === targetId);
                          if (actInst) {
                            const isConn = instancesStatus[actInst.id] === 'connected' || instancesStatus[actInst.id] === 'connected_local';
                            const isConnecting = instancesStatus[actInst.id] === 'connecting';
                            return isConn ? "bg-emerald-400" : isConnecting ? "bg-amber-400" : "bg-rose-400";
                          }
                        }
                        return systemHealth === 'green' ? "bg-emerald-400" :
                          systemHealth === 'yellow' ? "bg-amber-400" : "bg-rose-400";
                      })()
                    )}></span>
                    <span className={cn(
                      "relative inline-flex rounded-full h-2 w-2",
                      (() => {
                        const targetId = (selectedChannelFilters && selectedChannelFilters.length === 1) 
                          ? selectedChannelFilters[0] 
                          : activeChannelFilter;

                        if (hasMultipleInstances && targetId) {
                          const actInst = tenantInstances.find(i => i.id === targetId || i.display_name === targetId);
                          if (actInst) {
                            const isConn = instancesStatus[actInst.id] === 'connected' || instancesStatus[actInst.id] === 'connected_local';
                            const isConnecting = instancesStatus[actInst.id] === 'connecting';
                            return isConn ? "bg-emerald-500" : isConnecting ? "bg-amber-500" : "bg-rose-500";
                          }
                        }
                        return systemHealth === 'green' ? "bg-emerald-500" :
                          systemHealth === 'yellow' ? "bg-amber-500" : "bg-rose-500";
                      })()
                    )}></span>
                  </span>
                )}
                <span className="text-[11px] font-bold text-gray-700 dark:text-[#d1d7db] truncate min-w-0 text-left">
                  {hasMultipleInstances ? (
                    selectedChannelFilters && selectedChannelFilters.length > 1
                      ? `${selectedChannelFilters.length} Caixas Ativas`
                      : (selectedChannelFilters && selectedChannelFilters.length === 1)
                        ? getChannelDisplayName(selectedChannelFilters[0])
                        : activeChannelFilter 
                          ? getChannelDisplayName(activeChannelFilter)
                          : (filterType === 'mine' ? "Todas as Caixas (Minhas)" : "Todas as Caixas")
                  ) : (
                    activeChannelFilter ? getChannelDisplayName(activeChannelFilter) : (
                      tenantInstances[0]?.display_name || (
                        systemHealth === 'green' ? "Operando" :
                        systemHealth === 'yellow' ? (
                          whatsappStatusMemo.total > 0 && whatsappStatusMemo.connectedCount < whatsappStatusMemo.total
                            ? `Atenção (${whatsappStatusMemo.percentage}%)`
                            : "Atenção"
                        ) : "Offline"
                      )
                    )
                  )}
                </span>
              </div>
              <ChevronDown 
                size={12} 
                className={cn(
                  "text-gray-400 dark:text-[#aebac1] transition-transform duration-300 shrink-0",
                  ((!hasMultipleInstances && showHealthPanel) || (hasMultipleInstances && activeDropdown === 'channel-picker')) && "rotate-180"
                )} 
              />
            </button>

            {/* Menu Dropdown de Seleção de Caixas (Apenas quando houver múltiplas caixas) */}
            {hasMultipleInstances && activeDropdown === 'channel-picker' && (() => {
              const connectedCount = tenantInstances.filter(
                (i) => instancesStatus[i.id] === 'connected' || instancesStatus[i.id] === 'connected_local'
              ).length;
              const activeSelectedInTenant = (selectedChannelFilters || []).filter(fId => 
                tenantInstances.some(inst => inst.id === fId || inst.display_name === fId)
              );
              const hasMultiSelection = activeSelectedInTenant.length > 0;
              const isAllSelected = !hasMultiSelection && (!activeChannelFilter || !tenantInstances.some(inst => inst.id === activeChannelFilter || inst.display_name === activeChannelFilter));

              // Componente reutilizável para o corpo do seletor de caixas
              const renderChannelPickerInner = (isMobileSheet = false) => (
                <>
                  {/* Cabeçalho do Dropdown com Contador em Tempo Real */}
                  <div className={cn(
                    "flex items-center justify-between border-b border-gray-100 dark:border-white/5 pb-2.5 mb-1.5",
                    isMobileSheet ? "px-1" : "px-3.5 py-1.5"
                  )}>
                    <div className="flex items-center gap-2">
                      <div className="p-1.5 rounded-lg bg-[#00a884]/10 dark:bg-[#00a884]/20 text-[#00a884] dark:text-[#25d366] shrink-0">
                        <Layers size={15} />
                      </div>
                      <div className="flex flex-col">
                        <span className="text-xs font-bold text-gray-800 dark:text-gray-100 tracking-wider uppercase">
                          Caixas de Entrada
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <div className="flex items-center gap-1.5 bg-gray-100/80 dark:bg-white/5 px-2.5 py-1 rounded-full border border-gray-200/50 dark:border-white/5 text-[10px] font-semibold text-gray-500 dark:text-gray-400 shrink-0">
                        <span className={cn(
                          "w-2 h-2 rounded-full shrink-0",
                          connectedCount === tenantInstances.length ? "bg-emerald-500 animate-pulse" : connectedCount > 0 ? "bg-amber-500 animate-pulse" : "bg-rose-500"
                        )} />
                        <span>{connectedCount}/{tenantInstances.length} online</span>
                      </div>
                      {isMobileSheet && (
                        <button
                          onClick={() => setActiveDropdown(null)}
                          className="p-1.5 rounded-full text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-white/10 transition-colors"
                          title="Fechar"
                        >
                          <X size={18} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Opção Todas as Caixas com Switch */}
                  <div
                    onClick={() => {
                      clearChannelFilters(); if (filterType === 'mine') setFilterType('all');
                    }}
                    className={cn(
                      "transition-all rounded-xl border cursor-pointer group flex items-center justify-between",
                      isMobileSheet 
                        ? "w-full px-3 py-2.5 my-1" 
                        : "w-[calc(100%-16px)] mx-2 px-3 py-2",
                      isAllSelected 
                        ? "bg-emerald-500/10 dark:bg-emerald-500/15 border-emerald-500/30 text-emerald-700 dark:text-emerald-400 shadow-sm" 
                        : "border-transparent text-gray-700 dark:text-gray-200 hover:bg-gray-100/70 dark:hover:bg-white/5 hover:border-gray-200/50 dark:hover:border-white/5"
                    )}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1 mr-2">
                      <div className={cn(
                        "w-8 h-8 rounded-xl flex items-center justify-center shrink-0 transition-transform group-hover:scale-105 border",
                        isAllSelected 
                          ? "bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border-emerald-500/30" 
                          : "bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-gray-400 border-gray-200/50 dark:border-white/10"
                      )}>
                        <Layers size={15} />
                      </div>
                      <div className="flex flex-col min-w-0">
                        <span className="text-xs font-bold truncate">Todas as Caixas</span>
                        <span className="text-[10px] text-gray-400 dark:text-gray-500 font-normal truncate">Monitorar todas as conversas simultaneamente</span>
                      </div>
                    </div>

                    {/* Switch Toggle para Todas as Caixas */}
                    <div 
                      onClick={(e) => {
                        e.stopPropagation();
                        clearChannelFilters(); if (filterType === 'mine') setFilterType('all');
                      }}
                      className={cn(
                        "w-9 h-5 flex items-center rounded-full p-0.5 cursor-pointer transition-colors duration-200 shrink-0 mr-0.5",
                        isAllSelected 
                          ? "bg-emerald-500 shadow-[0_0_10px_rgba(16,185,129,0.35)]" 
                          : "bg-gray-300 dark:bg-white/10 hover:bg-gray-400 dark:hover:bg-white/20"
                      )}
                      role="switch"
                      aria-checked={isAllSelected}
                    >
                      <div 
                        className={cn(
                          "bg-white w-4 h-4 rounded-full shadow-md transform transition-transform duration-200 ease-in-out",
                          isAllSelected ? "translate-x-4" : "translate-x-0"
                        )}
                      />
                    </div>
                  </div>

                  <div className="my-1.5 border-t border-gray-100 dark:border-white/5 mx-2" />

                  {/* Subtítulo instrutivo */}
                  <div className={cn(
                    "pb-1 flex items-center justify-between text-[10px] text-gray-400 dark:text-gray-500 font-medium",
                    isMobileSheet ? "px-1" : "px-3.5"
                  )}>
                    <span>SELECIONE UMA OU MAIS CAIXAS:</span>
                    {hasMultiSelection && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          clearChannelFilters(); if (filterType === 'mine') setFilterType('all');
                        }}
                        className="text-emerald-600 dark:text-emerald-400 hover:underline font-semibold shrink-0"
                      >
                        Desmarcar todas
                      </button>
                    )}
                  </div>

                  {/* Lista das Caixas com Switches Individuais */}
                  <div className={cn(
                    "overflow-y-auto custom-scrollbar flex flex-col gap-1.5",
                    isMobileSheet ? "max-h-[48vh] px-0.5" : "max-h-64 px-2"
                  )}>
                    {tenantInstances.map((inst) => {
                      const isConn = instancesStatus[inst.id] === 'connected' || instancesStatus[inst.id] === 'connected_local';
                      const isConnPending = instancesStatus[inst.id] === 'connecting';
                      const isSelected = selectedChannelFilters?.includes(inst.id) || (selectedChannelFilters?.length === 0 && activeChannelFilter === inst.id);
                      const displayName = getChannelDisplayName(inst.id) || inst.display_name || inst.whatsapp_name || inst.name;
                      const phoneToDisplay = inst.phone_number || inst.settings?.phone_number || inst.settings?.pairing_phone || (inst as any).number;
                      const instColor = inst.color || '#00a884';

                      return (
                        <div
                          key={inst.id}
                          onClick={() => {
                            toggleChannelFilter(inst.id, displayName);
                          }}
                          className={cn(
                            "w-full text-left flex items-center justify-between transition-all rounded-xl border cursor-pointer group select-none gap-2",
                            isMobileSheet ? "px-3 py-2.5" : "px-2.5 py-2",
                            isSelected 
                              ? "bg-emerald-500/10 dark:bg-emerald-500/15 border-emerald-500/30 text-emerald-700 dark:text-emerald-400 shadow-sm" 
                              : "border-transparent text-gray-700 dark:text-gray-200 hover:bg-gray-100/70 dark:hover:bg-white/5 hover:border-gray-200/50 dark:hover:border-white/5"
                          )}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1 mr-1">
                            {/* Avatar com cor temática da caixa + indicador de conexão */}
                            <div className="relative shrink-0">
                              <div 
                                className="w-8 h-8 rounded-xl flex items-center justify-center font-bold text-xs uppercase transition-transform group-hover:scale-105 shadow-sm border"
                                style={{ 
                                  backgroundColor: `${instColor}18`,
                                  borderColor: `${instColor}35`,
                                  color: instColor 
                                }}
                              >
                                {displayName ? displayName.slice(0, 2) : 'CX'}
                              </div>

                              {/* Indicador de Status Operacional Real (Online/Conectando/Offline) */}
                              <span className="absolute -bottom-0.5 -right-0.5 flex h-2.5 w-2.5">
                                {isConn && (
                                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                                )}
                                <span 
                                  className={cn(
                                    "relative inline-flex rounded-full h-2.5 w-2.5 ring-2 ring-white dark:ring-[#161f26]",
                                    isConn ? "bg-emerald-500" : isConnPending ? "bg-amber-500 animate-pulse" : "bg-rose-500"
                                  )}
                                  title={isConn ? 'Online (Conectado)' : isConnPending ? 'Conectando...' : 'Offline (Desconectado)'}
                                />
                              </span>
                            </div>

                            {/* Informações da Caixa */}
                            <div className="flex flex-col min-w-0">
                              <span className={cn(
                                "text-xs truncate transition-colors",
                                isSelected ? "font-bold text-gray-900 dark:text-white" : "font-medium text-gray-700 dark:text-gray-200"
                              )}>
                                {displayName}
                              </span>
                              <div className="flex items-center gap-1.5 text-[10px] text-gray-400 dark:text-gray-500 font-normal truncate">
                                {phoneToDisplay ? (
                                  <span className="font-mono">{formatPhoneNumber(phoneToDisplay)}</span>
                                ) : (
                                  <span>{isConn ? 'Conectada' : isConnPending ? 'Conectando...' : 'Desconectada'}</span>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Lado Direito: Status Tag, Análise Profunda e Switch Toggle */}
                          <div className="flex items-center gap-1.5 shrink-0 mr-0.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveDropdown(null);
                                setDeepAnalysisInbox({ id: inst.id, name: displayName });
                              }}
                              className="p-1.5 rounded-lg bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-500 dark:text-indigo-400 border border-indigo-500/20 transition-colors cursor-pointer"
                              title={`Análise Profunda do Histórico (${displayName})`}
                            >
                              <BrainCircuit size={13} />
                            </button>
                            <span className={cn(
                              "text-[9px] font-semibold px-2 py-0.5 rounded-full border tracking-wide uppercase shrink-0",
                              isConn 
                                ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20" 
                                : isConnPending
                                  ? "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20"
                                  : "bg-rose-500/10 text-rose-500 dark:text-rose-400 border-rose-500/20"
                            )}>
                              {isConn ? 'Online' : isConnPending ? 'Conectando' : 'Offline'}
                            </span>

                            {/* Switch Toggle */}
                            <div 
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleChannelFilter(inst.id, displayName);
                              }}
                              className={cn(
                                "w-9 h-5 flex items-center rounded-full p-0.5 cursor-pointer transition-colors duration-200 shrink-0",
                                isSelected 
                                  ? "bg-emerald-500 shadow-[0_0_10px_rgba(16,185,129,0.35)]" 
                                  : "bg-gray-300 dark:bg-white/10 hover:bg-gray-400 dark:hover:bg-white/20"
                              )}
                              role="switch"
                              aria-checked={isSelected}
                              title={isSelected ? `Desmarcar ${displayName}` : `Selecionar ${displayName}`}
                            >
                              <div 
                                className={cn(
                                  "bg-white w-4 h-4 rounded-full shadow-md transform transition-transform duration-200 ease-in-out",
                                  isSelected ? "translate-x-4" : "translate-x-0"
                                )}
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Rodapé com Resumo e Botão Concluir */}
                  {isMobileSheet ? (
                    <div className="mt-3 pt-3 border-t border-gray-100 dark:border-white/5 flex flex-col gap-2">
                      <div className="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400 font-medium px-1">
                        <span>Filtro selecionado:</span>
                        <span>
                          {hasMultiSelection ? (
                            <>
                              <strong className="text-emerald-600 dark:text-emerald-400 font-bold">{activeSelectedInTenant.length}</strong> {activeSelectedInTenant.length === 1 ? 'caixa ativa' : 'caixas ativas'}
                            </>
                          ) : (
                            'Todas as caixas ativas'
                          )}
                        </span>
                      </div>
                      <button
                        onClick={() => setActiveDropdown(null)}
                        className="w-full py-3 rounded-2xl bg-gradient-to-r from-[#00a884] to-teal-500 hover:from-[#008f6f] hover:to-teal-600 text-white font-bold text-sm shadow-lg shadow-emerald-500/20 active:scale-95 transition-all text-center flex items-center justify-center gap-2"
                      >
                        <CheckCheck size={16} />
                        Concluir Seleção
                      </button>
                    </div>
                  ) : (
                    <div className="mt-2 pt-2 px-3 border-t border-gray-100 dark:border-white/5 flex items-center justify-between">
                      <span className="text-[11px] text-gray-500 dark:text-gray-400 font-medium">
                        {hasMultiSelection ? (
                          <>
                            <strong className="text-emerald-600 dark:text-emerald-400 font-bold">{activeSelectedInTenant.length}</strong> {activeSelectedInTenant.length === 1 ? 'caixa ativa' : 'caixas ativas'}
                          </>
                        ) : (
                          'Todas as caixas ativas'
                        )}
                      </span>
                      <button
                        onClick={() => setActiveDropdown(null)}
                        className="text-xs bg-[#00a884] hover:bg-[#008f6f] text-white font-semibold py-1.5 px-3.5 rounded-lg shadow-sm transition-all active:scale-95"
                      >
                        Concluir
                      </button>
                    </div>
                  )}
                </>
              );

              return (
                <>
                  {/* Variante Mobile: Bottom Sheet Modal com Backdrop */}
                  <div className="fixed inset-0 z-[100] sm:hidden flex items-end justify-center pointer-events-auto">
                    <div 
                      className="fixed inset-0 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200"
                      onClick={() => setActiveDropdown(null)}
                    />
                    <div 
                      onClick={(e) => e.stopPropagation()}
                      className="relative w-full max-h-[85vh] bg-white dark:bg-[#161f26] border-t border-gray-200 dark:border-white/10 rounded-t-[28px] shadow-[0_-10px_40px_rgba(0,0,0,0.4)] p-4 flex flex-col z-10 animate-in slide-in-from-bottom duration-250 overscroll-contain safe-bottom-padding"
                    >
                      {/* Puxador decorativo */}
                      <div className="w-12 h-1.5 rounded-full bg-gray-300 dark:bg-white/20 mx-auto mb-3 shrink-0" />
                      {renderChannelPickerInner(true)}
                    </div>
                  </div>

                  {/* Variante Desktop: Popover Flutuante Perfeitamente Dimensionado */}
                  <div 
                    onClick={(e) => e.stopPropagation()}
                    className="hidden sm:flex absolute left-0 top-11 w-[calc(100vw-32px)] sm:w-[300px] max-w-[calc(100%-0px)] bg-white/95 dark:bg-[#161f26]/95 border border-gray-200/80 dark:border-white/10 rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.35)] py-2.5 z-50 backdrop-blur-2xl ring-1 ring-black/5 dark:ring-white/5 animate-in fade-in zoom-in-95 duration-150 flex-col"
                    style={{ minWidth: '280px', maxWidth: '320px' }}
                  >
                    {renderChannelPickerInner(false)}
                  </div>
                </>
              );
            })()}
          </div>

          {/* Botão Modo Ticket Ativo + Split Menu ⋮ (Sempre Acessível) */}
          <div className="flex-1 min-w-0 relative flex items-stretch">
            <button 
              onClick={() => setTicketMode(!ticketMode)}
              title={ticketMode ? `Modo Ticket Ativo: ${activeTicketsCount} pendente(s)` : "Ativar Modo Ticket"}
              className={cn(
                "flex-1 min-w-0 px-2 sm:px-2.5 py-2 sm:py-2.5 backdrop-blur-md flex items-center justify-between gap-1 transition-all active:scale-[0.98] shadow-sm select-none border rounded-l-2xl rounded-r-none animate-in fade-in group",
                ticketMode 
                  ? "bg-violet-500/15 dark:bg-violet-500/25 border-violet-500/30 text-violet-700 dark:text-violet-300 font-semibold" 
                  : "bg-white/40 dark:bg-black/20 border-gray-200/50 dark:border-white/5 text-gray-500 dark:text-gray-400 hover:bg-gray-100/50 dark:hover:bg-white/10"
              )}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <Ticket size={13} className={cn("shrink-0 transition-transform duration-300 group-hover:scale-110", ticketMode ? "animate-pulse text-violet-500 dark:text-violet-400" : "text-gray-400 dark:text-gray-500")} />
                <span className="text-[11px] font-bold truncate">
                  Tickets
                </span>
              </div>
              
              {ticketMode && (
                <span className="px-1.5 py-0.5 text-[9px] font-extrabold text-violet-600 bg-violet-500/20 dark:text-violet-300 dark:bg-violet-500/30 rounded-full border border-violet-500/20 shrink-0">
                  {activeTicketsCount}
                </span>
              )}
            </button>
            
            <div className="relative shrink-0 flex items-stretch">
              <button 
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveDropdown(activeDropdown === 'ticket-menu' ? null : 'ticket-menu');
                }}
                className={cn(
                  "px-2 py-2.5 rounded-r-2xl border-y border-r flex items-center justify-center transition-all active:scale-95",
                  ticketMode
                    ? "border-l border-violet-500/30 bg-violet-500/15 dark:bg-violet-500/25 text-violet-700 dark:text-violet-400 hover:bg-violet-500/30"
                    : "border-l-0 border-gray-200/50 dark:border-white/5 bg-white/40 dark:bg-black/20 text-gray-500 dark:text-gray-400 hover:bg-gray-100/60 dark:hover:bg-white/10"
                )}
                title="Opções de Tickets & Auto-Resolução Inteligente"
              >
                <MoreVertical size={13} />
              </button>
              
              {activeDropdown === 'ticket-menu' && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute right-0 top-11 w-64 sm:w-72 bg-white/95 dark:bg-[#233138]/95 backdrop-blur-xl border border-gray-200/80 dark:border-[#304046] rounded-2xl shadow-2xl py-1.5 z-50 animate-in fade-in zoom-in-95 duration-100"
                >
                  <button
                    onClick={() => {
                      setIsTicketAutoResolveModalOpen(true);
                      setActiveDropdown(null);
                    }}
                    className="w-full text-left px-3.5 py-2.5 text-xs font-extrabold text-violet-700 dark:text-violet-300 bg-violet-500/[0.07] dark:bg-violet-500/15 hover:bg-violet-500/15 dark:hover:bg-violet-500/25 transition-colors flex items-center justify-between gap-2"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Zap size={14} className="text-amber-500 shrink-0" />
                      <span className="truncate">Auto-Resolução Inteligente (IA)</span>
                    </span>
                    <span
                      className={cn(
                        "px-1.5 py-0.5 rounded-full text-[9px] font-extrabold shrink-0",
                        ticketAutoResolveBadgeInfo.enabled
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25"
                          : "bg-gray-200/80 dark:bg-white/10 text-gray-600 dark:text-gray-400"
                      )}
                    >
                      {ticketAutoResolveBadgeInfo.compactLabel}
                    </span>
                  </button>

                  <button 
                    onClick={() => {
                      setTicketMode(!ticketMode);
                      setActiveDropdown(null);
                    }}
                    className="w-full text-left px-4 py-2.5 text-xs font-semibold text-gray-700 dark:text-gray-200 hover:bg-violet-500/10 transition-colors flex items-center gap-2 border-t border-gray-100 dark:border-[#304046]"
                  >
                    {ticketMode ? (
                      <>
                        <Ban size={13} className="text-gray-500 dark:text-gray-400" />
                        Desativar Modo Ticket
                      </>
                    ) : (
                      <>
                        <Ticket size={13} className="text-violet-500 dark:text-violet-400" />
                        Ativar Modo Ticket
                      </>
                    )}
                  </button>

                  {ticketMode && (
                    <button 
                      onClick={() => {
                        setIsConfirmBatchResolveOpen(true);
                        setActiveDropdown(null);
                      }}
                      className="w-full text-left px-4 py-2.5 text-xs font-semibold text-violet-700 dark:text-violet-400 hover:bg-violet-500/10 transition-colors flex items-center gap-2 border-t border-violet-500/5"
                    >
                      <CheckSquare size={13} className="text-violet-600 dark:text-violet-400" />
                      Fechar todos os tickets
                    </button>
                  )}

                  <button 
                    onClick={() => {
                      setIsSnoozedListOpen(true);
                      setActiveDropdown(null);
                    }}
                    className="w-full text-left px-4 py-2.5 text-xs font-semibold text-gray-700 dark:text-gray-200 hover:bg-violet-500/10 transition-colors flex items-center gap-2 border-t border-gray-100 dark:border-[#304046]"
                  >
                    <CalendarClock size={13} className="text-amber-500" />
                    Conversas Adiadas
                  </button>

                  <button 
                    onClick={() => {
                      setIsClosedTicketsOpen(true);
                      setActiveDropdown(null);
                    }}
                    className="w-full text-left px-4 py-2.5 text-xs font-semibold text-gray-700 dark:text-gray-200 hover:bg-violet-500/10 transition-colors flex items-center gap-2 border-t border-gray-100 dark:border-[#304046]"
                  >
                    <FolderCheck size={13} className="text-emerald-500" />
                    Ver tickets fechados
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>


        {!hasMultipleInstances && showHealthPanel && (
          <div className="bg-white/40 dark:bg-black/20 backdrop-blur-md border border-gray-200/50 dark:border-white/5 shadow-md rounded-2xl p-3.5 mx-3 mb-2 flex flex-col gap-3 animate-in fade-in slide-in-from-top-4 duration-300">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-gray-500 dark:text-[#8696a0] uppercase tracking-wider flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse"></span>
                Status do Sistema
              </span>
              <button 
                onClick={(e) => { e.stopPropagation(); handleManualSync(); }}
                disabled={isSyncing}
                className={cn(
                  "p-1.5 rounded-lg text-gray-500 dark:text-[#aebac1] hover:bg-gray-100/50 dark:hover:bg-white/10 transition-all flex items-center gap-1 text-[11px] font-semibold",
                  isSyncing && "text-[#00a884] dark:text-[#53bdeb]"
                )}
                title="Sincronizar conexões agora"
              >
                <RefreshCw size={13} className={cn(isSyncing && "animate-spin")} />
                {isSyncing ? "Sincronizando..." : "Sincronizar"}
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              {/* Status 1: Internet */}
              <div className="bg-gray-50/50 dark:bg-[#202c33]/40 border border-gray-100 dark:border-white/5 rounded-xl p-2 flex flex-col items-center justify-center gap-1.5 text-center transition-all hover:scale-[1.02] duration-300">
                <div className="relative">
                  <Wifi size={16} className={isOnline ? "text-emerald-500" : "text-rose-500"} />
                  <span className={cn(
                    "absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full border border-white dark:border-[#111b21]",
                    isOnline ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                  )}></span>
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] font-medium text-gray-400 dark:text-[#8696a0]">Internet</span>
                  <span className="text-[11px] font-bold text-gray-700 dark:text-[#d1d7db]">
                    {isOnline ? "Online" : "Offline"}
                  </span>
                </div>
              </div>

              {/* Status 2: Banco de Dados (Realtime) */}
              <div className="bg-gray-50/50 dark:bg-[#202c33]/40 border border-gray-100 dark:border-white/5 rounded-xl p-2 flex flex-col items-center justify-center gap-1.5 text-center transition-all hover:scale-[1.02] duration-300">
                <div className="relative">
                  <Database size={16} className={
                    realtimeStatus === 'connected' ? "text-emerald-500" :
                    realtimeStatus === 'connecting' ? "text-amber-500" : "text-rose-500"
                  } />
                  <span className={cn(
                    "absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full border border-white dark:border-[#111b21]",
                    realtimeStatus === 'connected' ? "bg-emerald-500 animate-pulse" :
                    realtimeStatus === 'connecting' ? "bg-amber-500 animate-pulse" : "bg-rose-500"
                  )}></span>
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] font-medium text-gray-400 dark:text-[#8696a0]">Realtime</span>
                  <span className="text-[11px] font-bold text-gray-700 dark:text-[#d1d7db] truncate max-w-full px-0.5">
                    {realtimeStatus === 'connected' ? "Ativo" :
                     realtimeStatus === 'connecting' ? "Conectando" : "Inativo"}
                  </span>
                </div>
              </div>

              {/* Status 3: Evolution Engine */}
              <div className="bg-gray-50/50 dark:bg-[#202c33]/40 border border-gray-100 dark:border-white/5 rounded-xl p-2 flex flex-col items-center justify-center gap-1.5 text-center transition-all hover:scale-[1.02] duration-300">
                <div className="relative">
                  <ShieldCheck 
                    size={16} 
                    className={
                      whatsappStatusMemo.health === 'green' ? "text-emerald-500" :
                      whatsappStatusMemo.health === 'yellow' ? "text-amber-500" : "text-rose-500"
                    } 
                  />
                  <span className={cn(
                    "absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full border border-white dark:border-[#111b21]",
                    whatsappStatusMemo.health === 'green' ? "bg-emerald-500 animate-pulse" :
                    whatsappStatusMemo.health === 'yellow' ? "bg-amber-500 animate-pulse" : "bg-rose-500"
                  )}></span>
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] font-medium text-gray-400 dark:text-[#8696a0]">WhatsApp</span>
                  <span className="text-[11px] font-bold text-gray-700 dark:text-[#d1d7db] truncate max-w-full px-0.5" title={whatsappStatusMemo.label}>
                    {whatsappStatusMemo.label}
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Painel Moderno de Tarefas Ativas do Operador Conectado (Sheila) em Menu Suspenso */}
        {currentAgent && myActiveTasks.length > 0 && (
          <div className="relative shrink-0 mx-3 my-1.5 z-40">
            {/* Overlay invisível para fechamento automático ao clicar fora */}
            {isTasksDropdownOpen && (
              <div 
                className="fixed inset-0 z-40 cursor-default" 
                onClick={() => setIsTasksDropdownOpen(false)}
              />
            )}

            {/* Botão de Disparo do Dropdown */}
            <button
              onClick={() => setIsTasksDropdownOpen(!isTasksDropdownOpen)}
              className={cn(
                "w-full p-3.5 bg-gradient-to-r from-amber-500/10 via-amber-500/5 to-transparent dark:from-amber-500/15 dark:to-transparent border border-amber-500/20 hover:border-amber-500/30 rounded-[20px] shadow-sm flex items-center justify-between transition-all hover:scale-[1.01] active:scale-[0.99] select-none text-left relative overflow-hidden group z-50",
                isTasksDropdownOpen && "ring-1 ring-amber-500/40 bg-amber-500/5 dark:bg-amber-500/10 border-amber-500/35"
              )}
            >
              {/* Brilho decorativo de fundo glassmorphic */}
              <div className="absolute -right-6 -bottom-6 w-16 h-16 bg-amber-500/10 group-hover:bg-amber-500/25 blur-xl rounded-full transition-colors pointer-events-none"></div>

              <div className="flex items-center gap-2 z-10 min-w-0">
                <ClipboardList size={16} className={cn("text-amber-500 shrink-0", isTasksDropdownOpen ? "animate-bounce" : "animate-pulse")} />
                <span className="text-[11px] font-black text-amber-700 dark:text-amber-400 uppercase tracking-widest truncate">
                  Minhas Tarefas CRM
                </span>
              </div>

              <div className="flex items-center gap-2 z-10 shrink-0">
                <span className="px-2 py-0.5 bg-amber-500 text-white font-black text-[10px] rounded-full shadow-sm shadow-amber-500/20 font-sans">
                  {myActiveTasks.length} {myActiveTasks.length === 1 ? 'pendente' : 'pendentes'}
                </span>
                <ChevronDown 
                  size={14} 
                  className={cn(
                    "text-amber-600 dark:text-amber-400 transition-transform duration-300 shrink-0",
                    isTasksDropdownOpen && "rotate-180"
                  )} 
                  />
              </div>
            </button>

            {/* Menu Suspenso (Dropdown/Popover) Flutuante */}
            {isTasksDropdownOpen && (
              <div className="absolute left-0 right-0 top-[calc(100%+6px)] z-50 bg-white/95 dark:bg-[#1f2c34]/95 backdrop-blur-md border border-amber-500/25 dark:border-amber-500/20 rounded-[20px] shadow-[0_12px_40px_-12px_rgba(0,0,0,0.35)] p-3 animate-in fade-in slide-in-from-top-2 duration-200 flex flex-col gap-2">
                {/* Indicador superior estético */}
                <div className="text-[10px] font-black text-amber-600/80 dark:text-amber-400/80 uppercase tracking-wider pb-1.5 border-b border-amber-500/10 font-sans flex items-center justify-between">
                  <span>Selecionar Tarefa Pendente</span>
                  <span className="text-[9px] opacity-60 normal-case">Clique para focar</span>
                </div>

                <div className="flex flex-col gap-1.5 max-h-[190px] overflow-y-auto pr-0.5 custom-scrollbar">
                  {myActiveTasks.map((task) => {
                    const channelObj = availableInstancesList.find((inst: any) => inst.id === task.instanceId);
                    const channelName = channelObj ? (channelObj.display_name || channelObj.name) : 'Sem Caixa';
                    return (
                      <button
                        key={task.noteId}
                        onClick={() => handleSelectTask(task.contactId, task.noteId, task.instanceId)}
                        className="w-full text-left p-2.5 bg-[#f0f2f5]/60 dark:bg-[#202c33]/60 hover:bg-amber-500/10 dark:hover:bg-amber-500/10 border border-black/5 dark:border-white/5 hover:border-amber-500/30 rounded-xl flex items-center justify-between gap-3 transition-all hover:scale-[1.01] active:scale-[0.99] group/task-item font-sans"
                        title={`Ir para a conversa de ${task.contactName} na caixa ${channelName}`}
                      >
                        <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                          <span className="text-[11px] font-bold text-gray-800 dark:text-gray-200 truncate group-hover/task-item:text-amber-600 dark:group-hover/task-item:text-amber-400 transition-colors">
                            👤 {task.contactName}
                          </span>
                          <span className="text-[10px] text-gray-500 dark:text-gray-400 truncate line-clamp-1">
                            {task.text.replace(/###|#|\*\*|\*/g, '').trim()}
                          </span>
                          <span className="text-[9px] font-bold text-indigo-600/80 dark:text-indigo-400/80 bg-indigo-500/5 dark:bg-indigo-500/10 px-1.5 py-0.5 rounded-md mt-1 self-start flex items-center gap-1 transition-colors group-hover/task-item:bg-indigo-500/10 dark:group-hover/task-item:bg-indigo-500/20">
                            📥 {channelName}
                          </span>
                        </div>
                        <ChevronLeft size={14} className="text-gray-400 group-hover/task-item:text-amber-500 group-hover/task-item:-translate-x-0.5 transition-all shrink-0 rotate-180" />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Search e Filtros */}
        <div className="flex flex-col border-b border-[#f2f2f2] dark:border-[#222d34] px-3 py-2 gap-2 bg-white dark:bg-[#111b21]">
          <div className="flex items-center gap-2 w-full">
            <div className="flex w-full bg-[#f0f2f5] dark:bg-[#202c33] px-3 py-2 rounded-xl items-center gap-2 group transition-all ring-1 ring-transparent focus-within:ring-[#00a884]/50 shadow-inner">
              {(isSearchingGlobally || isSearchingMessages) ? (
                  <Loader2 size={18} className="text-[#00a884] animate-spin flex-shrink-0" />
              ) : (
                  <Search size={18} className="text-[#54656f] dark:text-[#aebac1] group-focus-within:text-[#00a884] transition-colors flex-shrink-0" />
              )}
              <input 
                type="text" 
                placeholder={
                  searchScope === 'contact'
                    ? 'Filtrar por nome do contato ou telefone...'
                    : searchScope === 'company'
                      ? 'Filtrar por empresa, fantasia ou CNPJ...'
                      : searchScope === 'messages'
                        ? 'Buscar palavra dentro das mensagens...'
                        : 'Pesquisar contato, empresa, CNPJ ou msg...'
                }
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && searchTerm) {
                    e.preventDefault();
                    e.stopPropagation();
                    setSearchTerm('');
                    clearGlobalSearchLoading();
                    setDismissedSearchBannerKeys((prev) => (prev.size > 0 ? new Set() : prev));
                  }
                }}
                className="bg-transparent border-none outline-none text-sm w-full dark:text-[#d1d7db] placeholder:text-[#54656f] dark:placeholder:text-[#aebac1]"
              />
              {searchTerm && (
                <button 
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setSearchTerm('');
                    clearGlobalSearchLoading();
                    setDismissedSearchBannerKeys((prev) => (prev.size > 0 ? new Set() : prev));
                  }}
                  className="p-1 text-[#54656f] dark:text-[#aebac1] hover:text-red-500 dark:hover:text-red-400 hover:bg-black/5 dark:hover:bg-white/5 rounded-full transition-all flex-shrink-0 animate-in fade-in zoom-in-95 duration-200 active:scale-90"
                  title="Limpar pesquisa"
                >
                  <X size={16} />
                </button>
              )}
            </div>
            <button 
              type="button"
              onClick={() => setShowFilters(!showFilters)}
              className={cn(
                "relative p-2 rounded-full transition-colors flex-shrink-0 active:scale-95",
                (showFilters || filterType !== 'all' || searchScope !== 'all')
                  ? "text-[#00a884] bg-[#00a884]/10"
                  : "text-[#54656f] dark:text-[#aebac1] hover:bg-gray-100 dark:hover:bg-[#202c33]"
              )}
              title="Filtros e escopo da busca"
              aria-expanded={showFilters}
            >
              <Filter size={18} />
              {!showFilters && (filterType !== 'all' || searchScope !== 'all') && (
                <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#00a884] ring-2 ring-white dark:ring-[#111b21]" />
              )}
            </button>
          </div>

          {/* Menu unificado de Escopo de Busca e Filtros (visível apenas ao clicar no funil) */}
          {showFilters && (
            <div className="flex flex-col gap-2.5 p-2.5 rounded-2xl bg-[#f0f2f5]/75 dark:bg-[#202c33]/70 backdrop-blur-md border border-black/5 dark:border-white/10 shadow-sm relative select-none animate-in fade-in slide-in-from-top-2 duration-200">
              {/* Seção 1: Escopo da Busca (Onde pesquisar) */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2 px-0.5">
                  <span className="text-[10px] font-bold text-[#54656f] dark:text-[#8696a0] uppercase tracking-wider flex items-center gap-1">
                    <Search size={10} className="text-[#00a884] dark:text-emerald-400" />
                    Buscar em:
                  </span>
                  {(filterType !== 'all' || searchScope !== 'all' || selectedLabelId !== null) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchScope('all');
                        setFilterType('all');
                        setSelectedLabelId(null);
                      }}
                      className="text-[10px] font-semibold text-rose-500 dark:text-rose-400 hover:underline transition-colors cursor-pointer"
                    >
                      Limpar filtros
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {([
                    { id: 'all', label: 'Tudo', Icon: Layers, title: 'Buscar em contatos, empresas, CNPJ e mensagens' },
                    { id: 'contact', label: 'Contato', Icon: User, title: 'Filtro rápido apenas por nome, apelido ou telefone' },
                    { id: 'company', label: 'Empresa', Icon: Building2, title: 'Filtrar por empresa vinculada, razão social ou CNPJ' },
                    { id: 'messages', label: 'Mensagens', Icon: MessageSquareText, title: 'Buscar palavras dentro das conversas e anotações' }
                  ] as const).map(({ id, label, Icon, title }) => {
                    const isActive = searchScope === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setSearchScope(id)}
                        title={title}
                        className={cn(
                          "px-2.5 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap flex items-center gap-1 border cursor-pointer active:scale-95",
                          isActive
                            ? "bg-[#00a884]/15 dark:bg-emerald-500/20 text-[#00a884] dark:text-emerald-400 border-[#00a884]/35 shadow-xs"
                            : "bg-white/80 dark:bg-[#111b21]/75 text-[#54656f] dark:text-[#aebac1] border-black/5 dark:border-white/5 hover:bg-white dark:hover:bg-[#2a3942]"
                        )}
                      >
                        <Icon size={12} className="shrink-0" />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="h-px bg-black/5 dark:bg-white/10" />

              {/* Seção 2: Filtros de Conversas */}
              <div className="flex flex-col gap-1.5">
                <span className="text-[10px] font-bold text-[#54656f] dark:text-[#8696a0] uppercase tracking-wider px-0.5 flex items-center gap-1">
                  <Filter size={10} className="text-[#00a884] dark:text-emerald-400" />
                  Filtrar conversas:
                </span>
                <div className="flex flex-wrap gap-1.5">
                 <button 
                    type="button"
                    onContextMenu={(e) => { e.preventDefault(); setFilterContextMenu({ type: 'all', x: e.clientX, y: e.clientY }); }}
                    onClick={() => { setFilterType('all'); setSelectedLabelId(null); }} 
                    className={cn("px-3 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap border active:scale-95", filterType === 'all' ? "bg-[#00a884]/15 text-[#00a884] border-[#00a884]/35" : "bg-white/80 dark:bg-[#111b21]/75 text-[#54656f] dark:text-[#aebac1] border-black/5 dark:border-white/5 hover:bg-white dark:hover:bg-[#2a3942]")}>
                   Tudo
                 </button>
                 <button 
                    type="button"
                    onContextMenu={(e) => { e.preventDefault(); setFilterContextMenu({ type: 'unread', x: e.clientX, y: e.clientY }); }}
                    onClick={() => { setFilterType('unread'); setSelectedLabelId(null); }} 
                    className={cn("px-3 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap border active:scale-95", filterType === 'unread' ? "bg-[#00a884]/15 text-[#00a884] border-[#00a884]/35" : "bg-white/80 dark:bg-[#111b21]/75 text-[#54656f] dark:text-[#aebac1] border-black/5 dark:border-white/5 hover:bg-white dark:hover:bg-[#2a3942]")}>
                   Não Lidas
                 </button>
                 <button 
                    type="button"
                    onContextMenu={(e) => { e.preventDefault(); setFilterContextMenu({ type: 'mine', x: e.clientX, y: e.clientY }); }}
                    onClick={() => { setFilterType('mine'); setSelectedLabelId(null); }} 
                    className={cn("px-3 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap flex items-center gap-1 border active:scale-95", filterType === 'mine' ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 border-indigo-500/35" : "bg-white/80 dark:bg-[#111b21]/75 text-[#54656f] dark:text-[#aebac1] border-black/5 dark:border-white/5 hover:bg-white dark:hover:bg-[#2a3942]")}>
                   <User size={13} className={filterType === 'mine' ? "text-indigo-600 dark:text-indigo-400" : ""} /> Minhas
                 </button>
                 <button 
                    type="button"
                    onContextMenu={(e) => { e.preventDefault(); setFilterContextMenu({ type: 'favorite', x: e.clientX, y: e.clientY }); }}
                    onClick={() => { setFilterType('favorite'); setSelectedLabelId(null); }} 
                    className={cn("px-3 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap flex items-center gap-1 border active:scale-95", filterType === 'favorite' ? "bg-yellow-500/15 text-yellow-600 dark:text-yellow-400 border-yellow-500/35" : "bg-white/80 dark:bg-[#111b21]/75 text-[#54656f] dark:text-[#aebac1] border-black/5 dark:border-white/5 hover:bg-white dark:hover:bg-[#2a3942]")}>
                   <Star size={13} className={filterType === 'favorite' ? "fill-yellow-600 dark:fill-yellow-400" : ""} /> Favoritas
                 </button>
                 <button 
                    type="button"
                    onContextMenu={(e) => { e.preventDefault(); setFilterContextMenu({ type: 'labels', x: e.clientX, y: e.clientY }); }}
                    onClick={() => setFilterType('labels')} 
                    className={cn("px-3 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap flex items-center gap-1 border active:scale-95", filterType === 'labels' ? "bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/35" : "bg-white/80 dark:bg-[#111b21]/75 text-[#54656f] dark:text-[#aebac1] border-black/5 dark:border-white/5 hover:bg-white dark:hover:bg-[#2a3942]")}>
                   <Tag size={13} /> Etiquetas
                 </button>
                 <button 
                    type="button"
                    onContextMenu={(e) => { e.preventDefault(); setFilterContextMenu({ type: 'blocked', x: e.clientX, y: e.clientY }); }}
                    onClick={() => { setFilterType('blocked'); setSelectedLabelId(null); }} 
                    className={cn("px-3 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap flex items-center gap-1 border active:scale-95", filterType === 'blocked' ? "bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/35" : "bg-white/80 dark:bg-[#111b21]/75 text-[#54656f] dark:text-[#aebac1] border-black/5 dark:border-white/5 hover:bg-white dark:hover:bg-[#2a3942]")}>
                   <Ban size={13} className={filterType === 'blocked' ? "text-red-600 dark:text-red-400" : ""} /> Bloqueados
                 </button>
                 <button 
                    type="button"
                    onContextMenu={(e) => { e.preventDefault(); setFilterContextMenu({ type: 'ai_paused', x: e.clientX, y: e.clientY }); }}
                    onClick={() => { setFilterType('ai_paused'); setSelectedLabelId(null); }} 
                    className={cn("px-3 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap flex items-center gap-1.5 border active:scale-95", filterType === 'ai_paused' ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40" : "bg-white/80 dark:bg-[#111b21]/75 text-[#54656f] dark:text-[#aebac1] border-black/5 dark:border-white/5 hover:bg-white dark:hover:bg-[#2a3942]")}>
                   <Pause size={12} className={filterType === 'ai_paused' ? "text-amber-600 dark:text-amber-400" : ""} />
                   <span>IA Pausada</span>
                   {pausedChatsCountInChannel > 0 && (
                     <span className={cn("px-1.5 py-0.2 rounded-full text-[10px] font-extrabold", filterType === 'ai_paused' ? "bg-amber-500/25 text-amber-700 dark:text-amber-200" : "bg-amber-500/15 text-amber-600 dark:text-amber-400")}>
                       {pausedChatsCountInChannel}
                     </span>
                   )}
                 </button>
                </div>
              </div>

              {filterType === 'labels' && tenantLabels && tenantLabels.length > 0 && (
                <div className="flex flex-col gap-1.5 p-2.5 bg-white/70 dark:bg-black/30 backdrop-blur-md rounded-xl border border-black/5 dark:border-white/5 animate-in fade-in slide-in-from-top-2 duration-300 shadow-inner">
                  <span className="text-[10px] font-bold text-gray-500 dark:text-[#8696a0] uppercase tracking-wider px-1 flex items-center gap-1.5">
                    <Tag size={10} className="text-[#00a884] dark:text-emerald-400" />
                    Filtrar por etiqueta:
                  </span>
                  <div className="flex flex-wrap gap-1.5 pb-0.5 px-0.5 select-none">
                    <button
                      type="button"
                      onClick={() => setSelectedLabelId(null)}
                      className={cn(
                        "px-3 py-1 rounded-full text-xs font-semibold transition-all whitespace-nowrap flex items-center gap-1.5",
                        selectedLabelId === null
                          ? "bg-[#00a884]/15 text-[#00a884] dark:text-emerald-400 ring-1 ring-[#00a884]/30"
                          : "bg-gray-100 dark:bg-[#202c33] text-gray-500 dark:text-[#aebac1] hover:bg-gray-200 dark:hover:bg-gray-700"
                      )}
                    >
                      Todas
                    </button>
                    {tenantLabels.map((label) => {
                      const isSelected = selectedLabelId === label.id;
                      const styles = resolveLabelColor(label.color);
                      return (
                        <button
                          key={label.id}
                          type="button"
                          onClick={() => setSelectedLabelId(label.id)}
                          className={cn(
                            "px-3 py-1 rounded-full text-xs font-semibold transition-all whitespace-nowrap flex items-center gap-1.5 border shadow-sm",
                            isSelected
                              ? ""
                              : "bg-gray-100 dark:bg-[#202c33] border-transparent text-gray-600 dark:text-[#d1d7db] hover:bg-gray-200 dark:hover:bg-gray-700"
                          )}
                          style={isSelected ? {
                            backgroundColor: styles.bg,
                            borderColor: styles.border,
                            color: styles.text
                          } : {}}
                        >
                          <span 
                            className="w-2 h-2 rounded-full shadow-inner shrink-0" 
                            style={{ backgroundColor: styles.hex }}
                          />
                          <span>{label.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Context Menu flutuante do Filtro */}
          {filterContextMenu && (
            <div 
               className="fixed z-[9999] bg-white dark:bg-[#233138] border border-black/5 dark:border-white/5 rounded-xl shadow-2xl py-1.5 flex flex-col min-w-[220px] animate-in fade-in zoom-in-95 duration-100"
               style={{ top: filterContextMenu.y, left: filterContextMenu.x }}
               onClick={e => e.stopPropagation()}
            >
              {filterContextMenu.type === 'unread' && (
                <button 
                  onClick={async () => {
                     const m = useChatStore.getState().markAllAsRead;
                     if (m) await m();
                     setFilterContextMenu(null);
                  }}
                  className="w-full text-left px-4 py-3 border-b border-black/5 dark:border-white/5 text-sm font-medium text-[#3b4a54] dark:text-[#d1d7db] hover:bg-[#f5f6f6] dark:hover:bg-[#182229] transition-colors flex items-center gap-3"
                >
                  <CheckCheck size={16} className="text-[#00a884]" /> Marcar todas como lidas
                </button>
              )}
              {filterContextMenu.type === 'favorite' && (
                <button 
                  onClick={async () => {
                     const favs = contacts.filter(c => c.is_favorite);
                     if (favs.length) {
                        try {
                           // Otimista
                           useChatStore.setState((s) => ({
                             contacts: s.contacts.map(c => ({...c, is_favorite: false}))
                           }));
                           const tenant = useChatStore.getState().tenantInfo;
                           if (tenant) {
                              await supabase.from('conversations').update({ is_favorite: false }).eq('tenant_id', tenant.id).eq('is_favorite', true);
                           }
                        } catch(e) {}
                     }
                     setFilterContextMenu(null);
                  }}
                  className="w-full text-left px-4 py-3 border-b border-black/5 dark:border-white/5 text-sm font-medium text-[#3b4a54] dark:text-[#d1d7db] hover:bg-[#f5f6f6] dark:hover:bg-[#182229] transition-colors flex items-center gap-3"
                >
                  <Star size={16} className="text-gray-400" /> Desfazer todas as favoritas
                </button>
              )}
              {filterContextMenu.type === 'all' && (
                <button 
                  onClick={async () => {
                     const m = useChatStore.getState().markAllAsRead;
                     if (m) await m();
                     setFilterContextMenu(null);
                  }}
                  className="w-full text-left px-4 py-3 border-b border-black/5 dark:border-white/5 text-sm font-medium text-[#3b4a54] dark:text-[#d1d7db] hover:bg-[#f5f6f6] dark:hover:bg-[#182229] transition-colors flex items-center gap-3"
                >
                  <CheckCheck size={16} className="text-[#00a884]" /> Limpar crachás não lidos
                </button>
              )}
              {filterContextMenu.type === 'labels' && (
                 <div className="px-4 py-3 text-xs text-center text-gray-500 dark:text-gray-400">Sem ações globais para etiquetas ativas.</div>
              )}
              {filterContextMenu.type === 'ai_paused' && (
                <button
                  type="button"
                  onClick={() => {
                    setFilterContextMenu(null);
                    handleOpenBulkResumeAiModal();
                  }}
                  className="w-full text-left px-4 py-3 text-sm font-medium text-emerald-600 dark:text-emerald-400 hover:bg-[#f5f6f6] dark:hover:bg-[#182229] transition-colors flex items-center gap-3 cursor-pointer"
                >
                  <Play size={16} className="text-emerald-500 fill-emerald-500/30" /> Despausar todas em lote...
                </button>
              )}
            </div>
          )}

          {filterType === 'ai_paused' && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs animate-in fade-in duration-150">
              <div className="flex items-center gap-2 min-w-0">
                <Pause size={13} className="text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="font-semibold text-amber-800 dark:text-amber-200 truncate">
                  Filtro: Conversas com I.A Pausada
                </span>
              </div>
              <button
                type="button"
                onClick={handleOpenBulkResumeAiModal}
                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 shrink-0 transition-colors shadow-sm cursor-pointer"
              >
                <Play size={11} className="fill-current" />
                Despausar Todas
              </button>
            </div>
          )}
        </div>

        <div 
          ref={contactListRef} 
          onScroll={handleContactScroll} 
          className="flex-1 overflow-y-auto custom-scrollbar"
        >
           <AnimatePresence initial={false}>
            {/* Expressão 1: Estado de busca em andamento ou nenhum contato encontrado */}
            {!isChannelLoading && filteredContacts.length === 0 && searchTerm && (
              <motion.div 
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                key="no-contacts"
                className="flex flex-col items-center justify-center p-6 text-center w-full"
              >
                <div className="w-full max-w-sm bg-white/5 dark:bg-[#182229]/30 backdrop-blur-md border border-gray-100 dark:border-white/5 rounded-3xl p-6 shadow-xl flex flex-col items-center gap-4">
                  {(isSearchingGlobally || isSearchingMessages) && searchTerm.trim().length >= 2 ? (
                    <>
                      <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 dark:bg-emerald-500/20 flex items-center justify-center text-emerald-500">
                        <Loader2 size={24} className="animate-spin" />
                      </div>
                      <div className="flex flex-col gap-1">
                        <p className="text-sm font-semibold text-gray-700 dark:text-[#d1d7db]">
                          Buscando conversas...
                        </p>
                        <p className="text-xs text-gray-400 dark:text-[#8696a0] max-w-[230px] mx-auto">
                          Consultando histórico para "{searchTerm}" no filtro{' '}
                          <strong>
                            {searchScope === 'contact' ? 'Contato' : searchScope === 'company' ? 'Empresa' : searchScope === 'messages' ? 'Mensagens' : 'Tudo'}
                          </strong>.
                        </p>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 dark:bg-emerald-500/20 flex items-center justify-center text-emerald-500">
                        <Search size={22} />
                      </div>
                      <div className="flex flex-col gap-1">
                        <p className="text-sm font-semibold text-gray-700 dark:text-[#d1d7db]">
                          Nenhum resultado encontrado
                        </p>
                        <p className="text-xs text-gray-400 dark:text-[#8696a0] max-w-[230px] mx-auto">
                          Não encontramos correspondências para "{searchTerm}"
                          {searchScope !== 'all' && ` no filtro ${searchScope === 'contact' ? 'Contato' : searchScope === 'company' ? 'Empresa' : 'Mensagens'}`}.
                        </p>
                      </div>

                      {/* Ações rápidas inteligentes para ampliar busca em 1 clique sem redigitar */}
                      <div className="flex flex-wrap items-center justify-center gap-1.5 w-full">
                        {searchScope !== 'all' && (
                          <button
                            type="button"
                            onClick={() => setSearchScope('all')}
                            className="px-3 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25 text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer"
                          >
                            <Layers size={12} />
                            Buscar em Tudo
                          </button>
                        )}
                        {searchScope !== 'messages' && searchTerm.trim().length >= 3 && (
                          <button
                            type="button"
                            onClick={() => setSearchScope('messages')}
                            className="px-3 py-1.5 rounded-xl bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-600 dark:text-indigo-400 border border-indigo-500/25 text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer"
                          >
                            <MessageSquareText size={12} />
                            Buscar nas Mensagens
                          </button>
                        )}
                        {searchScope !== 'company' && (
                          <button
                            type="button"
                            onClick={() => setSearchScope('company')}
                            className="px-3 py-1.5 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 text-amber-600 dark:text-amber-400 border border-amber-500/25 text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer"
                          >
                            <Building2 size={12} />
                            Buscar por Empresa
                          </button>
                        )}
                        {ticketMode && (
                          <button
                            type="button"
                            onClick={() => setTicketMode(false)}
                            className="px-3 py-1.5 rounded-xl bg-purple-500/10 hover:bg-purple-500/20 text-purple-600 dark:text-purple-400 border border-purple-500/25 text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer"
                            title="O Modo Ticket oculta conversas já resolvidas"
                          >
                            <Ticket size={12} />
                            Ver também resolvidas
                          </button>
                        )}
                      </div>
                    </>
                  )}
                  
                  {searchTerm.replace(/\D/g, '').length >= 8 && (
                    <button
                      disabled={isCreatingContact}
                      onClick={() => handlePrepareDraftChat(searchTerm.replace(/\D/g, ''))}
                      className="w-full flex items-center justify-center gap-2.5 px-5 py-3.5 bg-[#00a884] hover:bg-[#008f70] disabled:opacity-75 text-white rounded-2xl shadow-lg hover:shadow-emerald-500/20 font-semibold text-sm transition-all active:scale-95 hover:scale-[1.02] duration-200 cursor-pointer"
                    >
                      {isCreatingContact ? (
                        <>
                          <Loader2 size={18} className="animate-spin shrink-0" />
                          <span>Garantindo contato...</span>
                        </>
                      ) : (
                        <>
                          <MessageSquarePlus size={18} className="shrink-0" />
                          <span>Enviar mensagem para {formatPhoneNumber(searchTerm.replace(/\D/g, ''))}</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </motion.div>
            )}
           </AnimatePresence>

            {/* Expressão 2: Renderização estável dos contatos correspondentes sem Framer layout thrashing */}
            {(() => {
              const sliced = filteredContacts.slice(0, contactPageLimit);
              if (activeChatId && !searchTerm) {
                const activeObj = contacts.find(x => x.id === activeChatId || x.conv_id === activeChatId);
                const activePersonKey = activeObj ? getUniquePersonKey(activeObj) : null;
                const isAlreadyInSliced = sliced.some(c => c.id === activeChatId || c.conv_id === activeChatId || (activePersonKey && getUniquePersonKey(c) === activePersonKey));
                if (!isAlreadyInSliced) {
                  const activeContactInFullList = filteredContacts.find(c => c.id === activeChatId || c.conv_id === activeChatId);
                  if (activeContactInFullList) {
                    sliced.push(activeContactInFullList);
                  }
                }
              }
              return (filteredContacts.length > 0 || !searchTerm) && sliced.map((contact) => {
              const lastMsg = Array.isArray(contact.messages) && contact.messages.length > 0 ? contact.messages[contact.messages.length - 1] : null;
              const effTime = getEffectiveContactTime(contact);
              const timeDisplay = effTime > 0
                ? (isToday(new Date(effTime)) ? format(new Date(effTime), 'HH:mm') 
                   : isYesterday(new Date(effTime)) ? 'Ontem' 
                   : format(new Date(effTime), 'dd/MM/yyyy'))
                : '';
                   
              // Verifica se a ultima msg foi mandada por voce testando sender
              const isMe = lastMsg && (lastMsg.sender === 'bot' || lastMsg.sender === 'human');
              const instColor = contact.instance_id ? instanceColorsMap[contact.instance_id] : undefined;
              const instanceIdFromId = contact.id.includes('_') ? contact.id.split('_')[1] : contact.instance_id;
              const resolvedContactInstanceUuid = instanceIdFromId ? (instanceCache.getId(instanceIdFromId) || instanceIdFromId) : null;
              const contactInstanceName = resolvedContactInstanceUuid ? (instanceCache.getName(resolvedContactInstanceUuid) || resolvedContactInstanceUuid) : null;

              const trimmedSidebarSearch = searchTerm.trim();
              const activeNormSearch = trimmedSidebarSearch.length >= 2 ? normalizeSearchText(trimmedSidebarSearch) : '';
              const activeMeta = (
                activeNormSearch.length >= 2 &&
                contact.searchMatchMeta?.normalizedTerm === activeNormSearch &&
                !(
                  contact.searchMatchMeta.source === 'message' &&
                  isSystemAuditMessage({
                    id: contact.searchMatchMeta.matchedMessageId,
                    sender_type: contact.searchMatchMeta.matchedSenderType,
                    text: contact.searchMatchMeta.matchedText
                  })
                )
              )
                ? contact.searchMatchMeta
                : null;
              const matchedLocalMsg = (activeNormSearch.length >= 2 && (searchScope === 'messages' || searchScope === 'all') && Array.isArray(contact.messages))
                ? [...contact.messages].reverse().find((m: any) =>
                    !isSystemAuditMessage(m) &&
                    m?.sender !== 'internal_note' &&
                    (normalizeSearchText(m?.text).includes(activeNormSearch) ||
                     normalizeSearchText(m?.transcription).includes(activeNormSearch))
                  )
                : null;

              const searchSnippetInfo = (() => {
                if (!activeNormSearch || searchScope === 'contact' || searchScope === 'company') return null;
                if (activeMeta && (activeMeta.source === 'message' || activeMeta.source === 'note') && activeMeta.matchedText) {
                  return {
                    tag: activeMeta.source === 'note' ? 'Nota' : 'Msg',
                    dateStr: activeMeta.matchedTimestamp ? format(new Date(activeMeta.matchedTimestamp), 'dd/MM') : '',
                    snippet: activeMeta.matchedText
                  };
                }
                if (matchedLocalMsg) {
                  const rawTxt = normalizeSearchText(matchedLocalMsg.text).includes(activeNormSearch)
                    ? matchedLocalMsg.text
                    : matchedLocalMsg.transcription;
                  return {
                    tag: 'Msg',
                    dateStr: matchedLocalMsg.timestamp ? format(new Date(matchedLocalMsg.timestamp), 'dd/MM') : '',
                    snippet: extractMatchSnippet(rawTxt, searchTerm, 68)
                  };
                }
                return null;
              })();

              const lastMsgText = (() => {
                if (!lastMsg) return contact.last_message_preview || '';
                if (lastMsg.text) return lastMsg.text;
                if (lastMsg.mediaType === 'image') return '📸 Imagem';
                if (lastMsg.mediaType === 'video') return '🎥 Vídeo';
                if (lastMsg.mediaType === 'audio') return '🎵 Áudio';
                if (lastMsg.mediaType === 'document') return '📁 Documento';
                return contact.last_message_preview || 'Mídia';
              })();

              return (
                <div key={contact.id}
                  onClick={() => {
                    const realId = getRealContactId(contact.id);
                    let targetContactId = contact.id;
                    let targetInstance = getStrictInstance(contact) || activeChannelFilter || contact.instance_id || connectedInstanceName;

                    if (activeChannelFilter && activeChannelFilter !== 'all') {
                      // 1. Tenta encontrar se este contato já possui uma conversa na caixa ativa selecionada
                      const sameBoxContact = contacts.find(c => {
                        const cRealId = getRealContactId(c.id);
                        return cRealId === realId && isMatchingChannel(c);
                      });

                      if (sameBoxContact) {
                        targetContactId = sameBoxContact.id;
                        targetInstance = activeChannelFilter;
                      } else {
                        // 2. Se o contato ainda não tem conversa na caixa ativa atual, cria um registro local para iniciar a conversa nesta caixa
                        const newBoxContactId = `${realId}_${activeChannelFilter}`;
                        targetContactId = newBoxContactId;
                        targetInstance = activeChannelFilter;

                        useChatStore.getState().upsertContactLocally({
                          ...contact,
                          id: newBoxContactId,
                          instance_id: activeChannelFilter,
                          conv_status: 'bot',
                          unread: 0,
                          messages: contact.messages || []
                        } as any);
                      }
                    }

                    if (searchTerm.trim().length > 0) {
                      setSearchOpenedChatId(targetContactId);
                    } else if (searchOpenedChatId && searchOpenedChatId !== targetContactId) {
                      setSearchOpenedChatId(null);
                    }
                    setActiveChat(targetContactId);
                    if (targetInstance && contact.avatar?.includes('ui-avatars')) {
                      useChatStore.getState().fetchContactPicture(targetContactId, contact.whatsapp_jid || (contact.phone + '@s.whatsapp.net'), targetInstance);
                    }
                    if (contact.unread > 0) {
                      useChatStore.getState().markAsRead(targetContactId);
                    }
                  }}
                  className={cn(
                    "group flex items-center gap-3 px-3 py-3 cursor-pointer transition-colors border-b border-[#f2f2f2] dark:border-[#222d34] overflow-visible select-none",
                    activeChatId === contact.id ? "bg-[#f0f2f5] dark:bg-[#2a3942]" : "hover:bg-[#f5f6f6] dark:hover:bg-[#202c33]",
                    contact.conv_status === 'snoozed' && contact.snoozed_until && new Date(contact.snoozed_until).getTime() > Date.now() && "opacity-75 bg-[#fafafa]/50 dark:bg-black/5",
                    activeDropdown === contact.id ? "z-30 relative" : "relative z-0"
                  )}
                >
                  <div className="relative shrink-0">
                    <img 
                        src={contact.avatar} 
                        alt="Avatar" 
                        className={cn(
                          "w-12 h-12 rounded-full object-cover shadow-sm hover:scale-105 transition-transform duration-200 cursor-pointer ring-2 ring-transparent hover:ring-[#00a884]/30",
                          isGroupContact(contact) && "ring-2 ring-indigo-500/40 dark:ring-indigo-400/40"
                        )} 
                        onClick={(e) => { e.stopPropagation(); setFullscreenImage(contact.avatar); }}
                        onError={(e) => {
                          const bg = isGroupContact(contact) ? '4f46e5' : 'random';
                          e.currentTarget.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(getContactDisplayName(contact.custom_name || contact.name, contact.push_name, contact.phone))}&background=${bg}&color=fff`;
                        }}
                      />
                    {isGroupContact(contact) && (
                      <div className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full bg-gradient-to-tr from-indigo-600 via-indigo-500 to-purple-600 border-2 border-white dark:border-[#111b21] flex items-center justify-center text-white shadow-md select-none" title="Grupo do WhatsApp">
                        <Users size={10} strokeWidth={2.5} />
                      </div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex justify-between items-center mb-0.5">
                      <div className="flex flex-col truncate pr-2">
                         <div className="flex flex-col gap-0.5 w-full">
                           {/* Nome e Flag / Badges de Prioridade */}
                           <span className="font-semibold text-[#111b21] dark:text-[#e9edef] text-sm tracking-tight truncate flex items-center justify-between gap-1.5 w-full">
                             <span className="truncate flex items-center gap-1.5">
                               <span>{getContactDisplayName(contact.custom_name || contact.name, contact.push_name, contact.phone)}</span>
                               {isGroupContact(contact) && (
                                 <span className="px-1.5 py-[1px] text-[8px] font-black uppercase tracking-wider rounded-md bg-gradient-to-r from-indigo-500/20 to-purple-500/20 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 flex items-center gap-0.5 shrink-0 shadow-xs">
                                   <Users size={8} strokeWidth={2.5} />
                                   Grupo
                                 </span>
                               )}
                             </span>
                             <div className="flex items-center gap-1 shrink-0">
                               {(() => {
                                 const cleanCid = contact.id.includes('_') ? contact.id.split('_')[0] : contact.id;
                                 const contactTasks = tasksByContactIdMap.get(cleanCid) || [];
                                 if (contactTasks.length > 0) {
                                   return (
                                     <button
                                       type="button"
                                       onClick={(e) => {
                                         e.stopPropagation();
                                         handleOpenContactTasks(contact.id);
                                       }}
                                       className="px-1.5 py-[2px] rounded-md text-[8px] font-black uppercase bg-amber-500/25 hover:bg-amber-500/35 text-amber-700 dark:text-amber-400 border border-amber-500/30 flex items-center gap-1 shadow-sm transition-all hover:scale-105 active:scale-95 animate-pulse shrink-0"
                                       title={`${contactTasks.length} ${contactTasks.length === 1 ? 'tarefa pendente' : 'tarefas pendentes'} no CRM. Clique para visualizar.`}
                                     >
                                       <ClipboardList size={8} className="text-amber-500 shrink-0" />
                                       CRM: {contactTasks.length}
                                     </button>
                                   );
                                 }
                                 return null;
                               })()}
                               {contact.priority === 'urgent' && (
                                 <span className="px-1.5 py-[2px] rounded-md text-[8px] font-extrabold uppercase bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/30 flex items-center gap-0.5 shadow-sm animate-pulse">
                                   <Flag size={8} className="fill-current" />
                                   Urgente
                                 </span>
                               )}
                               {contact.priority === 'high' && (
                                 <span className="px-1.5 py-[2px] rounded-md text-[8px] font-extrabold uppercase bg-amber-500/20 text-amber-600 dark:text-amber-400 border border-amber-500/30 flex items-center gap-0.5 shadow-sm">
                                   <Flag size={8} className="fill-current" />
                                   Alta
                                 </span>
                               )}
                               {contact.conv_status === 'snoozed' && contact.snoozed_until && new Date(contact.snoozed_until).getTime() > Date.now() && (
                                 <span 
                                   className="px-1.5 py-[2px] rounded-md text-[8px] font-extrabold uppercase bg-amber-500/15 dark:bg-amber-500/25 text-amber-700 dark:text-amber-400 border border-amber-500/20 flex items-center gap-0.5 shadow-sm shrink-0"
                                   title={`Adiado até ${new Date(contact.snoozed_until).toLocaleString('pt-BR')}`}
                                 >
                                   <Clock size={8} className="animate-pulse text-amber-500" />
                                   <span>Adiado ({getRemainingSnoozeText(contact.snoozed_until)})</span>
                                 </span>
                               )}
                             </div>
                           </span>
  
                            {/* Operational Order / Delivery / Courier Badge + Labels and Assigned Agent */}
                            {(() => {
                              const sidebarOrderBadge = isGroupContact(contact)
                                ? null
                                : resolveOrderLifecycleBadge(contact, { now: lifecycleTickNow });
                              const hasLabelsRow = Boolean(
                                sidebarOrderBadge ||
                                  contact.assigned_to ||
                                  (contact.conv_labels && contact.conv_labels.length > 0)
                              );
                              if (!hasLabelsRow) return null;
                              return (
                              <div className="flex items-center gap-1.5 overflow-hidden w-full flex-wrap mt-1">
                                {sidebarOrderBadge && (
                                  <OrderLifecycleBadge badge={sidebarOrderBadge} variant="sidebar" />
                                )}
                                {typeof contact.assigned_to === 'string' && contact.assigned_to && (
                                  <span className="shrink-0 px-1.5 py-[2px] bg-indigo-50 dark:bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-100 dark:border-indigo-500/20 text-[8px] font-extrabold uppercase rounded-md flex items-center gap-1 shadow-sm">
                                    <User size={8} />
                                    <span className="max-w-[120px] truncate">
                                      {contact.assigned_to.split(',').map((aid: string) => agentsByIdMap.get(typeof aid === 'string' ? aid.trim() : '')?.full_name?.split(' ')[0]).filter(Boolean).join(', ') || 'Agente'}
                                    </span>
                                  </span>
                                )}
                                {contact.conv_labels && contact.conv_labels.length > 0 && (
                                  <div className="flex items-center gap-1.5 overflow-hidden shrink-0 flex-wrap mt-0.5">
                                    {contact.conv_labels.map((l: any, i: number) => {
                                      const styles = resolveLabelColor(l.color);
                                      return (
                                        <span 
                                          key={i} 
                                          className="px-2 py-[2.5px] text-[9px] font-bold rounded-full flex items-center max-w-[100px] truncate shadow-sm border transition-all hover:scale-105 duration-200" 
                                          style={{ 
                                            backgroundColor: styles.bg, 
                                            borderColor: styles.border, 
                                            color: styles.text 
                                          }} 
                                          title={l.name}
                                        >
                                          <span 
                                            className="w-1.5 h-1.5 rounded-full mr-1.5 shrink-0 shadow-inner" 
                                            style={{ backgroundColor: styles.hex }}
                                          />
                                          <span className="truncate tracking-wide">{l.name}</span>
                                        </span>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                              );
                            })()}
                          </div>

                          {/* Empresa / Grupo Empresarial Associado - Clicável */}
                          {(() => {
                            const contactGroups = tenantInfo?.settings?.contactGroups || [];

                            // 1. Resolve empresas vinculadas em O(1)
                            const linkedCompanies = resolveLinkedCompaniesFast(contact);

                            // 2. Resolve grupos empresariais vinculados ao contato ou às empresas vinculadas
                            const matchingGroups = contactGroups.filter((g: any) => 
                              (Array.isArray(contact.tags) && contact.tags.includes(g.id)) ||
                              linkedCompanies.some((c: any) => Array.isArray(c.tags) && c.tags.includes(g.id))
                            );

                            const hasGroup = matchingGroups.length > 0;
                            const isDirectCompany = !!(contact.fantasy_name || (contact.document_type === 'cnpj' && (contact.custom_name || contact.name)));
                            const hasLinkedCompany = linkedCompanies.length > 0;

                            if (!isDirectCompany && !hasLinkedCompany && !hasGroup) {
                              return null;
                            }

                            const primaryComp = isDirectCompany ? contact : (linkedCompanies[0] || null);
                            const primaryName = primaryComp ? (primaryComp.fantasy_name || primaryComp.custom_name || primaryComp.name) : null;
                            const hasCnpj = !!(contact.document_number || linkedCompanies.some((c: any) => !!c.document_number));
                            const missingCnpj = (isDirectCompany || hasLinkedCompany) && !hasCnpj && !hasGroup;

                            return (
                              <div 
                                className="flex items-center gap-1.5 truncate mt-0.5 flex-wrap"
                                title={primaryName ? `Empresa: ${primaryName}${hasGroup ? ` | Grupo: ${matchingGroups.map((g: any) => g.name).join(', ')}` : ''}` : `Grupo Empresarial: ${matchingGroups.map((g: any) => g.name).join(', ')}`}
                              >
                                {primaryName && (
                                  <span className={cn("text-[11px] truncate flex items-center gap-1 font-medium", missingCnpj ? "text-rose-500 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400")}>
                                    {missingCnpj ? <AlertTriangle size={10} className="shrink-0 text-rose-500 animate-pulse" /> : <Building2 size={10} className="shrink-0" />}
                                    <span className="truncate">{primaryName}</span>
                                    {linkedCompanies.length > 1 && !isDirectCompany && ` (+${linkedCompanies.length - 1})`}
                                  </span>
                                )}
                                {missingCnpj && (
                                  <span className="text-[9px] font-bold text-rose-500 bg-rose-500/10 px-1.5 py-[1px] rounded border border-rose-500/20 shrink-0">FALTA CNPJ</span>
                                )}
                                {hasGroup && matchingGroups.map((g: any) => (
                                  <span 
                                    key={g.id} 
                                    className="text-[9px] font-bold px-1.5 py-[1px] rounded-md border shrink-0 flex items-center gap-1 shadow-xs"
                                    style={{
                                      backgroundColor: `${g.color}18`,
                                      borderColor: `${g.color}35`,
                                      color: g.color
                                    }}
                                  >
                                    <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: g.color }} />
                                    <span>{g.name}</span>
                                  </span>
                                ))}
                              </div>
                            );
                          })()}
                           
                         
                        {!activeChannelFilter && (contact.instance_id ? instanceNamesMap[contact.instance_id] : connectedInstanceName) && (
                          <span 
                            className="text-[10px] px-1.5 py-[2px] rounded-md border font-medium truncate mt-1 w-fit max-w-[140px] flex items-center gap-1 shadow-sm transition-all"
                            style={instColor ? { 
                              backgroundColor: `${instColor}15`, 
                              borderColor: `${instColor}30`, 
                              color: instColor 
                            } : {
                              backgroundColor: 'rgba(0,0,0,0.05)',
                              borderColor: 'rgba(0,0,0,0.05)'
                            }}
                          >
                            <Smartphone size={10} className="shrink-0 opacity-80" />
                            <span className="truncate">{contact.instance_id ? instanceNamesMap[contact.instance_id] : connectedInstanceName}</span>
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <span className={cn("text-[11px] font-medium min-w-fit ml-1 flex items-center gap-1", contact.unread > 0 ? "text-[#00a884]" : "text-[#54656f] dark:text-[#8696a0]")}>
                          {isContactPinned(contact) && <Pin size={12} className="text-[#00a884] rotate-45 fill-current opacity-80" />}
                          {timeDisplay}
                        </span>
                        
                        {/* Menu de Ações (Dropdown Flutuante Anti-Corte com Viewport Clamping) */}
                        <div className="relative" onClick={e => e.stopPropagation()}>
                          <button 
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              setContactMenuAnchor({
                                top: rect.top,
                                left: rect.left,
                                right: rect.right,
                                bottom: rect.bottom
                              });
                              const openUp = rect.bottom > window.innerHeight * 0.58;
                              setMenuOpenUpward(openUp);
                              setActiveDropdown(activeDropdown === contact.id ? null : contact.id);
                            }}
                            className={cn(
                              "p-1 rounded-full transition-all",
                              activeDropdown === contact.id
                                ? "bg-[#00a884]/20 text-[#00a884] opacity-100 ring-1 ring-[#00a884]/40"
                                : "text-[#54656f] hover:text-[#111b21] dark:text-[#aebac1] dark:hover:text-[#e9edef] bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 opacity-80 hover:opacity-100"
                            )}
                            title="Opções da conversa"
                          >
                            <MoreVertical size={16} />
                          </button>
                          
                          {activeDropdown === contact.id && (() => {
                            const menuWidth = 244;
                            const estimatedMenuHeight = 445;
                            const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
                            const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
                            const anchor = contactMenuAnchor || { top: 140, left: 260, right: 280, bottom: 164 };

                            // Calcula posição vertical garantindo que o topo NUNCA seja cortado pela barra de busca ou topo da janela
                            let computedTop = anchor.bottom + 6;
                            if (anchor.bottom + estimatedMenuHeight > vh - 12) {
                              const upwardTop = anchor.top - estimatedMenuHeight - 6;
                              computedTop = Math.max(12, Math.min(upwardTop, vh - estimatedMenuHeight - 12));
                            } else {
                              computedTop = Math.max(12, computedTop);
                            }

                            const computedLeft = Math.max(12, Math.min(anchor.right - menuWidth, vw - menuWidth - 12));
                            const pinned = isContactPinned(contact);

                            return createPortal(
                              <>
                                <div
                                  className="fixed inset-0 z-[9998] bg-transparent"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setActiveDropdown(null);
                                  }}
                                />
                                <div
                                  style={{
                                    position: 'fixed',
                                    top: `${computedTop}px`,
                                    left: `${computedLeft}px`,
                                    width: `${menuWidth}px`,
                                    maxHeight: 'calc(100vh - 24px)'
                                  }}
                                  className="bg-white/98 dark:bg-[#1f2c34]/98 backdrop-blur-xl border border-slate-200/80 dark:border-white/10 rounded-2xl shadow-[0_18px_50px_rgba(0,0,0,0.45)] py-1.5 z-[9999] overflow-y-auto custom-scrollbar animate-in fade-in zoom-in-95 duration-150"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {/* Cabeçalho Compacto do Contato */}
                                  <div className="px-3.5 py-2 border-b border-slate-100 dark:border-white/5 flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-extrabold text-slate-700 dark:text-slate-200 truncate">
                                      {contact.name || contact.phone || 'Conversa'}
                                    </span>
                                    {pinned && (
                                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#00a884]/15 text-[#00a884] text-[9px] font-black uppercase shrink-0">
                                        <Pin size={9} className="rotate-45 fill-current" />
                                        Fixado
                                      </span>
                                    )}
                                  </div>

                                  {/* Ação Principal em Destaque: Fixar no Topo */}
                                  <div className="p-1.5 border-b border-slate-100 dark:border-white/5 space-y-1">
                                    <button 
                                      type="button"
                                      className={cn(
                                        "w-full text-left px-3 py-2 rounded-xl text-xs font-extrabold flex items-center justify-between gap-2 transition-all cursor-pointer",
                                        pinned
                                          ? "bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 border border-amber-500/30"
                                          : "bg-[#00a884]/12 hover:bg-[#00a884]/22 text-[#00a884] dark:text-emerald-300 border border-[#00a884]/25"
                                      )}
                                      onClick={(e) => { 
                                        e.stopPropagation(); 
                                        const instanceToPin = activeChannelFilter || contact.instance_id || connectedInstanceName;
                                        togglePinContact(contact.id, instanceToPin); 
                                        setActiveDropdown(null); 
                                      }}
                                    >
                                      <span className="flex items-center gap-2">
                                        <Pin size={14} className={cn("shrink-0", pinned ? "rotate-45 fill-current" : "")} />
                                        <span>{pinned ? "Desafixar do topo" : "Fixar no topo"}</span>
                                      </span>
                                      <span className="text-[9px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-black/10 dark:bg-white/10">
                                        {pinned ? "Ativo" : "Topo"}
                                      </span>
                                    </button>

                                    <div className="grid grid-cols-2 gap-1">
                                      <button 
                                        type="button"
                                        onClick={(e) => { e.stopPropagation(); toggleFavorite(contact.id); setActiveDropdown(null); }}
                                        className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 transition-colors flex items-center gap-1.5 cursor-pointer"
                                      >
                                        <Star size={13} className={contact.is_favorite ? "text-yellow-500 fill-yellow-500 shrink-0" : "text-slate-400 shrink-0"} />
                                        <span className="truncate">{contact.is_favorite ? "Desfavoritar" : "Favoritar"}</span>
                                      </button>

                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setScheduleContactOverride(contact);
                                          setEditingScheduledMessage(null);
                                          setIsScheduleMessageModalOpen(true);
                                          setActiveDropdown(null);
                                        }}
                                        className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold text-[#00a884] dark:text-emerald-300 hover:bg-emerald-500/10 transition-colors flex items-center gap-1.5 cursor-pointer"
                                        title="Agendar envio de mensagem para este contato"
                                      >
                                        <CalendarClock size={13} className="shrink-0" />
                                        <span className="truncate">Agendar</span>
                                      </button>
                                    </div>
                                  </div>

                                  {/* Seção 2: Atendimento & Histórico */}
                                  <div className="py-1 space-y-0.5">
                                    <button 
                                      type="button"
                                      onClick={async (e) => { 
                                        e.stopPropagation(); 
                                        const properTargetInstance = activeChannelFilter || contact.instance_id || connectedInstanceName;
                                        if (properTargetInstance) {
                                          await useChatStore.getState().loadHistoricalMessages(contact.id, properTargetInstance, true);
                                        }
                                        setActiveDropdown(null); 
                                      }}
                                      disabled={isSyncingHistory[contact.id]}
                                      className="w-full text-left px-3.5 py-2 text-xs font-medium text-[#3b4a54] dark:text-[#d1d7db] hover:bg-[#f5f6f6] dark:hover:bg-white/5 transition-colors flex items-center gap-2.5 cursor-pointer"
                                    >
                                      <History size={14} className={cn("text-sky-500 shrink-0", isSyncingHistory[contact.id] ? "animate-spin text-[#00a884]" : "")} />
                                      <span>{isSyncingHistory[contact.id] ? "Buscando..." : "Buscar Histórico"}</span>
                                    </button>
                                    
                                    <button 
                                      type="button"
                                      onClick={async (e) => { 
                                        e.stopPropagation(); 
                                        const email = sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email');
                                        if (email) {
                                          const me = agents.find(a => a.email === email);
                                          if (me) {
                                            const assignedIds = contact.assigned_to ? contact.assigned_to.split(',') : [];
                                            if (!assignedIds.includes(me.id)) {
                                              const newAssigned = [...assignedIds, me.id].join(',');
                                              await useChatStore.getState().updateConversationField(contact.id, { assigned_to: newAssigned });
                                            }
                                          }
                                        }
                                        setActiveDropdown(null); 
                                      }}
                                      className="w-full text-left px-3.5 py-2 text-xs font-medium text-[#3b4a54] dark:text-[#d1d7db] hover:bg-[#f5f6f6] dark:hover:bg-white/5 transition-colors flex items-center gap-2.5 cursor-pointer"
                                    >
                                      <UserCheck size={14} className="text-[#00a884] shrink-0" />
                                      <span>Atribuir a mim</span>
                                    </button>

                                    <button 
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); toggleUnread(contact.id, contact.unread); setActiveDropdown(null); }}
                                      className="w-full text-left px-3.5 py-2 text-xs font-medium text-[#3b4a54] dark:text-[#d1d7db] hover:bg-[#f5f6f6] dark:hover:bg-white/5 transition-colors flex items-center gap-2.5 cursor-pointer"
                                    >
                                      {Number(contact.unread || 0) > 0 ? (
                                        <><MailOpen size={14} className="text-gray-400 shrink-0" /> <span>Marcar como lida</span></>
                                      ) : (
                                        <><Mail size={14} className="text-[#00a884] shrink-0" /> <span>Marcar como não lida</span></>
                                      )}
                                    </button>

                                    <button 
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); setShowSnoozeModal(contact.id); setActiveDropdown(null); }}
                                      className="w-full text-left px-3.5 py-2 text-xs font-medium text-[#3b4a54] dark:text-[#d1d7db] hover:bg-[#f5f6f6] dark:hover:bg-white/5 transition-colors flex items-center gap-2.5 cursor-pointer"
                                    >
                                      <Clock size={14} className="text-amber-500 shrink-0" />
                                      <span>Adiar conversa</span>
                                    </button>

                                    <button 
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); setContactForLabels(contact); setActiveDropdown(null); }}
                                      className="w-full text-left px-3.5 py-2 text-xs font-medium text-[#3b4a54] dark:text-[#d1d7db] hover:bg-[#f5f6f6] dark:hover:bg-white/5 transition-colors flex items-center gap-2.5 cursor-pointer"
                                    >
                                      <Tag size={14} className="text-blue-500 shrink-0" />
                                      <span>Atribuir etiqueta</span>
                                    </button>

                                    {contact.conv_status === 'resolved' ? (
                                      <button 
                                        type="button"
                                        disabled={isStatusActionLocked}
                                        onClick={(e) => { e.stopPropagation(); handleReopenConversation(contact.id); setActiveDropdown(null); }}
                                        className="w-full text-left px-3.5 py-2 text-xs font-medium text-[#3b4a54] dark:text-[#d1d7db] hover:bg-[#f5f6f6] dark:hover:bg-white/5 transition-colors flex items-center gap-2.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                      >
                                        <RotateCcw size={14} className="text-blue-500 shrink-0" />
                                        <span>Reabrir Conversa</span>
                                      </button>
                                    ) : (
                                      <button 
                                        type="button"
                                        disabled={isStatusActionLocked}
                                        onClick={(e) => { e.stopPropagation(); handleResolveConversation(contact.id); setActiveDropdown(null); }}
                                        className="w-full text-left px-3.5 py-2 text-xs font-medium text-[#3b4a54] dark:text-[#d1d7db] hover:bg-[#f5f6f6] dark:hover:bg-white/5 transition-colors flex items-center gap-2.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                      >
                                        <CheckCircle2 size={14} className="text-emerald-500 shrink-0" />
                                        <span>Resolver Conversa</span>
                                      </button>
                                    )}
                                    
                                    <button 
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); setContactToEdit(contact); setActiveDropdown(null); }}
                                      className="w-full text-left px-3.5 py-2 text-xs font-medium text-[#3b4a54] dark:text-[#d1d7db] hover:bg-[#f5f6f6] dark:hover:bg-white/5 transition-colors flex items-center gap-2.5 cursor-pointer"
                                    >
                                      <Edit2 size={14} className="text-[#00a884] shrink-0" />
                                      <span>Editar contato</span>
                                    </button>
                                  </div>
                                  
                                  {/* Seção 3: Bloqueio & Exclusão */}
                                  <div className="pt-1 border-t border-slate-100 dark:border-white/5 space-y-0.5">
                                    <button 
                                      type="button"
                                      onClick={(e) => { 
                                        e.stopPropagation(); 
                                        setContactToBlock({ id: contact.id, name: contact.name, isBlocked: contact.is_blocked || false }); 
                                        setActiveDropdown(null); 
                                      }}
                                      className="w-full text-left px-3.5 py-2 text-xs font-semibold text-amber-600 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/25 transition-colors flex items-center gap-2.5 cursor-pointer"
                                    >
                                      {contact.is_blocked ? (
                                        <>
                                          <ShieldCheck size={14} className="text-emerald-500 shrink-0" />
                                          <span>Desbloquear Contato</span>
                                        </>
                                      ) : (
                                        <>
                                          <Ban size={14} className="text-amber-500 shrink-0" />
                                          <span>Bloquear Contato</span>
                                        </>
                                      )}
                                    </button>
                                    
                                    <button 
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); setContactToDelete({id: contact.id, name: contact.name}); setActiveDropdown(null); }}
                                      className="w-full text-left px-3.5 py-2 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/25 transition-colors flex items-center gap-2.5 cursor-pointer"
                                    >
                                      <Trash2 size={14} className="shrink-0" />
                                      <span>Excluir Contato</span>
                                    </button>
                                  </div>
                                </div>
                              </>,
                              document.body
                            );
                          })()}
                        </div>
                      </div>
                    </div>
                    {/* Segunda linha: Preview da mensagem encontrada na busca ou última mensagem + Badge de não lidas */}
                    <div className="flex justify-between items-center mt-1">
                      {searchSnippetInfo ? (
                        <p className="text-[12px] text-gray-600 dark:text-[#aebac1] truncate flex-1 pr-2 flex items-center gap-1.5">
                          <span className="px-1.5 py-[1px] rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25 text-[9px] font-bold shrink-0">
                            {searchSnippetInfo.tag}{searchSnippetInfo.dateStr ? ` • ${searchSnippetInfo.dateStr}` : ''}
                          </span>
                          <span className="truncate">{renderHighlightedMatchText(searchSnippetInfo.snippet, searchTerm)}</span>
                        </p>
                      ) : (
                        <p className="text-[13px] text-gray-500 dark:text-[#8696a0] truncate flex-1 pr-2 flex items-center">
                          {isMe && (
                            <span
                              className="inline-flex mr-1 align-middle text-[#00a884] dark:text-[#53bdeb] shrink-0"
                              title={
                                lastMsg.status === 'error' || lastMsg.status === 'failed' || lastMsg.status === 'ERROR' || lastMsg.status === 'FAILED'
                                  ? (lastMsg.errorMessage || lastMsg.metadata?.error_message || 'Falha no envio da mensagem ao WhatsApp')
                                  : lastMsg.status === 'pending' || lastMsg.status === 'sending' || lastMsg.status === 'PENDING'
                                    ? 'Mensagem pendente na fila de envio...'
                                    : undefined
                              }
                            >
                              {lastMsg.status === 'error' || lastMsg.status === 'failed' || lastMsg.status === 'ERROR' || lastMsg.status === 'FAILED' ? (
                                <AlertCircle size={14} className="text-rose-500 shrink-0" />
                              ) : lastMsg.status === 'pending' || lastMsg.status === 'sending' || lastMsg.status === 'PENDING' ? (
                                <Clock size={13} className="text-[#8696a0] shrink-0" />
                              ) : lastMsg.status === 'read' || lastMsg.status === 'READ' || lastMsg.status === 'PLAYED' || lastMsg.status === 'played' ? (
                                <CheckCheck size={15} className="text-[#00a884] dark:text-[#53bdeb]" />
                              ) : lastMsg.status === 'delivered' || lastMsg.status === 'DELIVERY_ACK' ? (
                                <CheckCheck size={15} className="text-[#8696a0]" />
                              ) : (
                                <Check size={15} className="text-[#8696a0]" />
                              )}
                            </span>
                          )}
                          <span className="truncate">{lastMsgText}</span>
                        </p>
                      )}
                      
                      {contact.unread > 0 && (
                        <span className="min-w-[20px] h-[20px] px-1.5 rounded-full bg-[#00a884] text-white text-[11px] font-bold flex items-center justify-center animate-in zoom-in-50 duration-200 shadow-sm shrink-0">
                          {contact.unread}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            });
            })()}

           <AnimatePresence initial={false}>
            {!isChannelLoading && filteredContacts.length === 0 && !searchTerm && (
              <motion.div
                key="empty-contacts-state"
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.95 }}
                className="flex flex-col items-center justify-center p-6 text-center w-full my-auto"
              >
                <div className="w-full max-w-xs bg-white/40 dark:bg-black/20 backdrop-blur-md border border-gray-200/50 dark:border-white/5 rounded-3xl p-6 shadow-sm flex flex-col items-center gap-3">
                  <div className="w-12 h-12 rounded-2xl bg-[#00a884]/10 dark:bg-[#00a884]/20 text-[#00a884] dark:text-[#25d366] flex items-center justify-center shadow-inner">
                    {filterType === 'mine' ? <User size={22} /> : <Layers size={22} />}
                  </div>
                  <div className="flex flex-col gap-1">
                    <p className="text-sm font-bold text-gray-800 dark:text-gray-200">
                      {filterType === 'mine' ? "Nenhuma conversa atribuída" : "Nenhuma conversa encontrada"}
                    </p>
                    <p className="text-xs text-gray-500 dark:text-[#8696a0] max-w-[210px] mx-auto leading-relaxed">
                      {filterType === 'mine' 
                        ? "Você está no filtro Minhas conversas, mas não há chats direcionados para você."
                        : "Nenhuma conversa ativa atende aos filtros atuais."}
                    </p>
                  </div>
                  <button
                    onClick={() => {
                      clearChannelFilters();
                      setFilterType('all');
                    }}
                    className="w-full mt-1 flex items-center justify-center gap-2 py-2.5 px-4 bg-[#00a884] hover:bg-[#008f6f] text-white rounded-xl shadow-md font-semibold text-xs transition-all active:scale-95"
                  >
                    <Layers size={14} />
                    Ver Todas as Conversas
                  </button>
                </div>
              </motion.div>
            )}

            {isChannelLoading && filteredContacts.length === 0 && (
              <motion.div 
                key="channel-loading-skeletons"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="flex flex-col w-full divide-y divide-[#f2f2f2] dark:divide-[#222d34]"
              >
                {[...Array(6)].map((_, i) => (
                  <div key={i} className="flex items-center gap-3 px-3 py-3 animate-pulse">
                    <div className="w-12 h-12 rounded-full bg-black/5 dark:bg-white/5 shrink-0" />
                    <div className="flex-grow flex flex-col gap-2 min-w-0">
                      <div className="flex justify-between items-center w-full">
                        <div className="h-3.5 w-28 bg-black/5 dark:bg-white/5 rounded-lg" />
                        <div className="h-2.5 w-8 bg-black/5 dark:bg-white/5 rounded-md" />
                      </div>
                      <div className="h-3 w-3/4 bg-black/5 dark:bg-white/5 rounded-lg" />
                    </div>
                  </div>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* Resizer Handle */}
      <div 
        className={cn(
          isXPointRemoteOpen && xpointRemoteWidthMode === 'expanded'
            ? activeChat || draftNewChat
              ? "hidden 2xl:flex"
              : "hidden"
            : "hidden md:flex",
          "w-1.5 cursor-col-resize z-20 shrink-0 transition-colors relative group border-l border-r border-[#d1d7db] dark:border-[#222d34] bg-[#f0f2f5] dark:bg-[#202c33]",
          isDragging ? "bg-[#00a884]/30 border-[#00a884]" : "hover:bg-[#00a884]/20 hover:border-[#00a884]/50"
        )}
        onMouseDown={(e) => { e.preventDefault(); setIsDragging(true); }}
        title="Arraste para redimensionar"
      >
        {/* Hitbox expandida para facilitar o clique */}
        <div className="absolute -left-1.5 -right-1.5 top-0 bottom-0 cursor-col-resize" />
        {/* Indicador vertical confinado dentro da divisória (sem invadir o avatar do chat) */}
        <div className="w-full h-full flex items-center justify-center overflow-hidden pointer-events-none">
          <div className="w-[2px] h-8 rounded-full bg-slate-400/45 dark:bg-white/20 group-hover:bg-[#00a884] group-hover:h-12 transition-all duration-200" />
        </div>
      </div>

      {/* Main Chat Area */}
      {activeChat || draftNewChat ? (
        <div 
          onClick={() => setActiveChatDropdown(false)}
          onDragEnter={handleDragEnter}
          onDragLeave={handleDragLeave}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
          className={cn("flex-1 flex flex-col relative w-full h-full max-w-[100vw] overflow-hidden min-w-0 bg-[#efeae2] dark:bg-[#0b141a]", (!activeChatId && !draftNewChat) && "hidden md:flex")} 
          style={{
           backgroundImage: 'url("https://w7.pngwing.com/pngs/946/407/png-transparent-whatsapp-background-theme-pattern-design.png")',
           backgroundSize: 'cover',
           backgroundBlendMode: 'overlay',
           opacity: 0.95
        }}>
          
          {/* Overlay Premium de Drag & Drop */}
          {isDraggingFile && (
            <div className="absolute inset-0 bg-[#efeae2]/45 dark:bg-[#0b141a]/45 backdrop-blur-[6px] z-[99] flex items-center justify-center p-6 animate-in fade-in duration-200 pointer-events-none">
              <div className="w-full max-w-md bg-white/95 dark:bg-[#222d34]/95 backdrop-blur-xl rounded-[32px] border-2 border-dashed border-[#00a884] p-10 flex flex-col items-center justify-center gap-6 shadow-[0_16px_48px_rgba(0,168,132,0.15)] transform scale-100 animate-in zoom-in-95 duration-200">
                <div className="w-20 h-20 rounded-full bg-[#00a884]/10 flex items-center justify-center text-[#00a884] animate-bounce duration-1000">
                  <UploadCloud size={40} className="stroke-[1.5]" />
                </div>
                <div className="text-center">
                  <h3 className="font-extrabold text-lg text-[#111b21] dark:text-[#e9edef] tracking-tight">Solte o arquivo para enviar</h3>
                  <p className="text-xs text-[#54656f] dark:text-[#8696a0] mt-1.5 font-medium">Imagens, vídeos, áudios ou documentos serão anexados automaticamente.</p>
                </div>
              </div>
            </div>
          )}
          
          {/* Chat Header */}
          {draftNewChat && !activeChat ? (
            <div className="relative h-16 shrink-0 bg-[#f0f2f5] dark:bg-[#202c33] flex items-center justify-between px-4 z-20 shadow-sm border-l border-white/5 select-none">
              <div className="flex items-center gap-3 relative min-w-0">
                <button 
                  type="button"
                  aria-label="Voltar para a lista de conversas"
                  title="Voltar para todas as conversas"
                  onClick={(e) => {
                    e.stopPropagation();
                    e.preventDefault();
                    setDraftNewChat(null);
                    setActiveChat(null);
                    useChatStore.setState({ activeChatId: null, activeTicket: null });
                    if (window.history.state?.chatOpen) {
                      window.history.back();
                    }
                  }}
                  className={cn(
                    isXPointRemoteOpen && xpointRemoteWidthMode === 'expanded' ? "2xl:hidden" : "md:hidden",
                    "flex items-center justify-center p-2 -ml-2 mr-1 rounded-full hover:bg-black/5 dark:hover:bg-white/5 text-[#54656f] dark:text-[#aebac1] transition-colors cursor-pointer shrink-0"
                  )}
                >
                  <ChevronLeft size={24} />
                </button>
                <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-emerald-500 to-teal-400 flex items-center justify-center text-white font-bold shadow-md shrink-0">
                  <MessageSquarePlus size={20} />
                </div>
                <div className="flex flex-col justify-center min-w-0">
                  <h2 className="font-bold text-[#111b21] dark:text-[#e9edef] leading-tight flex items-center gap-2">
                    <span className="truncate max-w-[200px] sm:max-w-[320px]">{draftNewChat.formattedPhone}</span>
                    <span className="px-2 py-0.5 text-[10px] font-extrabold uppercase bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 rounded-md border border-emerald-500/20 shrink-0">Nova Mensagem</span>
                  </h2>
                  <span className="text-xs text-[#54656f] dark:text-[#8696a0] truncate">
                    {draftNewChat.phone} • Conversa não iniciada
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button 
                  onClick={() => setDraftNewChat(null)}
                  className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-500/10 rounded-full transition-all"
                  title="Cancelar Rascunho"
                >
                  <X size={20} />
                </button>
              </div>
            </div>
          ) : (
            <div className="chat-header-cq relative min-h-[60px] sm:min-h-[64px] py-1.5 sm:py-2 shrink-0 bg-[#f0f2f5]/90 dark:bg-[#1a242b]/90 backdrop-blur-xl flex flex-nowrap items-center justify-between gap-1.5 sm:gap-3 px-2.5 sm:px-4 z-30 shadow-[0_4px_20px_rgba(0,0,0,0.06)] border-b border-black/5 dark:border-white/10 border-l">
            <div className="chat-header-identity flex items-center gap-1.5 sm:gap-2.5 relative min-w-0 flex-1">
              <button 
                type="button"
                aria-label="Voltar para a lista de conversas"
                title={otherUnreadInfo.count > 0 ? `Voltar (${otherUnreadInfo.count} conversa(s) não lida(s) aguardando)` : "Voltar para todas as conversas"}
                className={cn(
                  isXPointRemoteOpen && xpointRemoteWidthMode === 'expanded' ? "2xl:hidden" : "md:hidden",
                  "relative flex items-center justify-center p-1.5 sm:p-2 -ml-1 sm:-ml-1.5 rounded-full hover:bg-black/5 dark:hover:bg-white/5 text-[#54656f] dark:text-[#aebac1] transition-colors active:scale-95 cursor-pointer shrink-0"
                )}
                onClick={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  setDraftNewChat(null);
                  setActiveChat(null);
                  useChatStore.setState({ activeChatId: null, activeTicket: null });
                  if (window.history.state?.chatOpen) {
                    window.history.back();
                  }
                }}
              >
                <ChevronLeft size={22} />
                {otherUnreadInfo.count > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#00a884] text-white text-[10px] font-black flex items-center justify-center shadow-md ring-2 ring-[#f0f2f5] dark:ring-[#202c33] animate-bounce">
                    {otherUnreadInfo.count > 99 ? '99+' : otherUnreadInfo.count}
                  </span>
                )}
              </button>
              
              <div className="flex items-center gap-2 sm:gap-2.5 relative min-w-0 flex-1">
                <div className="relative shrink-0">
                  <img 
                      src={activeChat.avatar} 
                      alt="Avatar" 
                      className={cn(
                        "chat-header-avatar w-9 h-9 sm:w-10 sm:h-10 rounded-full object-cover hover:scale-105 transition-transform duration-200 cursor-pointer ring-2 ring-transparent hover:ring-[#00a884]/30",
                        isGroupContact(activeChat) && "ring-2 ring-indigo-500/40 dark:ring-indigo-400/40"
                      )} 
                      onClick={(e) => { e.stopPropagation(); setFullscreenImage(activeChat.avatar); }}
                      onError={(e) => {
                        const bg = isGroupContact(activeChat) ? '4f46e5' : 'random';
                        e.currentTarget.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(getContactDisplayName(activeChat.custom_name || activeChat.name, activeChat.push_name, activeChat.phone))}&background=${bg}&color=fff`;
                      }}
                    />
                  {isGroupContact(activeChat) && (
                    <div className="absolute -bottom-0.5 -right-0.5 w-4.5 h-4.5 rounded-full bg-gradient-to-tr from-indigo-600 via-indigo-500 to-purple-600 border-2 border-white dark:border-[#202c33] flex items-center justify-center text-white shadow-md select-none" title="Grupo do WhatsApp">
                      <Users size={9} strokeWidth={2.5} />
                    </div>
                  )}
                </div>
                <div className="flex flex-col justify-center min-w-0 flex-1">
                  <h2 className="text-[14px] sm:text-[15px] font-semibold text-[#111b21] dark:text-[#e9edef] leading-snug flex items-center gap-2 min-w-0">
                    <span className="truncate">{getContactDisplayName(activeChat.custom_name || activeChat.name, activeChat.push_name, activeChat.phone)}</span>
                    {isGroupContact(activeChat) && (
                      <span className="px-2 py-0.5 text-[9px] font-black uppercase tracking-wider bg-gradient-to-r from-indigo-500/20 to-purple-500/20 text-indigo-600 dark:text-indigo-400 rounded-full border border-indigo-500/30 flex items-center gap-1 shrink-0 shadow-sm select-none">
                        <Users size={10} strokeWidth={2.5} />
                        Grupo
                      </span>
                    )}
                  </h2>
                  
                  {/* Linha Inteligente de Metadados (Wrap fluído sem invadir os controles da direita) */}
                  <div className="flex items-center gap-x-1.5 gap-y-1 mt-1 flex-wrap min-w-0">
                    {isGroupContact(activeChat) ? (
                      <div className="inline-flex items-center gap-1.5 bg-gradient-to-r from-indigo-500/10 to-purple-500/10 dark:from-indigo-500/15 dark:to-purple-500/15 h-5 px-2 rounded-full border border-indigo-500/25 text-indigo-600 dark:text-indigo-400 text-[10.5px] font-medium shrink-0 max-w-full">
                        <Users size={10} className="shrink-0 text-indigo-500" />
                        <span className="font-mono text-[10px] truncate max-w-[160px] sm:max-w-[240px]">
                          ID: {(activeChat.whatsapp_jid || activeChat.phone || activeChat.id || '').split('@')[0]}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const jidToCopy = activeChat.whatsapp_jid || activeChat.phone || activeChat.id;
                            navigator.clipboard.writeText(jidToCopy);
                            setCopiedPhone(true);
                            setTimeout(() => setCopiedPhone(false), 2000);
                          }}
                          className="p-0.5 rounded hover:bg-indigo-500/20 transition-colors flex items-center justify-center shrink-0 cursor-pointer"
                          title="Copiar ID do Grupo"
                        >
                          {copiedPhone ? (
                            <CheckCircle2 size={10} className="text-emerald-500 animate-in zoom-in-95 duration-200" />
                          ) : (
                            <Copy size={10} className="opacity-70 hover:opacity-100 transition-all duration-200" />
                          )}
                        </button>
                      </div>
                    ) : (
                      (() => {
                        const contactGroups = tenantInfo?.settings?.contactGroups || [];
                        let linkedCompanies = (Array.isArray(activeChat.company_ids) ? activeChat.company_ids : [])
                          .map((id: string) => allCompanies.find((c: any) => c.id === id))
                          .filter(Boolean);

                        if (linkedCompanies.length === 0 && (activeChat.document_number || activeChat.phone)) {
                          const cleanDoc = activeChat.document_number ? activeChat.document_number.replace(/\D/g, '') : null;
                          const cleanPhone = activeChat.phone ? activeChat.phone.replace(/\D/g, '').slice(-8) : null;
                          const matched = allCompanies.find((c: any) => {
                            if (c.id === activeChat.id) return false;
                            const compDoc = c.document_number ? c.document_number.replace(/\D/g, '') : null;
                            const compPhone = c.phone ? c.phone.replace(/\D/g, '').slice(-8) : null;
                            return (cleanDoc && compDoc && cleanDoc === compDoc) || (cleanPhone && compPhone && cleanPhone === compPhone);
                          });
                          if (matched) linkedCompanies = [matched];
                        }

                        const matchingGroups = contactGroups.filter((g: any) => 
                          (Array.isArray(activeChat.tags) && activeChat.tags.includes(g.id)) ||
                          linkedCompanies.some((c: any) => Array.isArray(c.tags) && c.tags.includes(g.id))
                        );

                        const hasGroup = matchingGroups.length > 0;
                        const isDirectCompany = !!(activeChat.fantasy_name || (activeChat.document_type === 'cnpj' && (activeChat.custom_name || activeChat.name)));
                        const hasLinkedCompany = linkedCompanies.length > 0;
                        const hasAssociatedEntity = isDirectCompany || hasLinkedCompany || hasGroup;

                        const docNumber = activeChat.document_number || linkedCompanies.find((c: any) => !!c.document_number)?.document_number;
                        const rawCnpj = docNumber ? docNumber.replace(/\D/g, '') : null;
                        const needsCnpjAlert = !docNumber && !hasGroup && (activeChat.fantasy_name || activeChat.document_type === 'cnpj' || linkedCompanies.length > 0);

                        const primaryCompanyTarget = isDirectCompany ? activeChat : (linkedCompanies[0] || null);
                        const primaryCompanyLabel = isDirectCompany
                          ? (activeChat.fantasy_name || activeChat.custom_name || activeChat.name)
                          : linkedCompanies[0]
                          ? (linkedCompanies[0].fantasy_name || linkedCompanies[0].custom_name || linkedCompanies[0].name)
                          : null;

                        const extraCompaniesCount = isDirectCompany ? linkedCompanies.length : Math.max(0, linkedCompanies.length - 1);
                        const extraGroupsCount = primaryCompanyTarget ? matchingGroups.length : Math.max(0, matchingGroups.length - 1);
                        const hasDetailsPopover = Boolean(docNumber || extraCompaniesCount > 0 || extraGroupsCount > 0 || (primaryCompanyLabel && matchingGroups.length > 0));

                        const activeHeaderOrderBadge = resolveOrderLifecycleBadge(activeChat, {
                          now: lifecycleTickNow
                        });

                        return (
                          <div className="flex items-center gap-x-1.5 gap-y-1 flex-wrap min-w-0">
                            {/* 1. Celular com cópia rápida (prioridade visual máxima em telas estreitas/mobile) */}
                            {activeChat.phone && (
                              <div className="chat-header-phone-pill inline-flex items-center gap-1 bg-blue-500/10 dark:bg-blue-500/15 h-5 px-2 rounded-full border border-blue-500/20 text-blue-600 dark:text-blue-400 text-[10.5px] font-medium shrink-0 max-w-full whitespace-nowrap">
                                <span className="font-mono leading-none truncate">{formatPhoneNumber(activeChat.phone)}</span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    navigator.clipboard.writeText(activeChat.phone);
                                    setCopiedPhone(true);
                                    setTimeout(() => setCopiedPhone(false), 2000);
                                  }}
                                  className="p-0.5 rounded hover:bg-blue-500/20 transition-colors flex items-center justify-center shrink-0 cursor-pointer"
                                  title="Copiar Celular"
                                >
                                  {copiedPhone ? (
                                    <CheckCircle2 size={10} className="text-emerald-500 animate-in zoom-in-95 duration-200" />
                                  ) : (
                                    <Copy size={10} className="opacity-70 hover:opacity-100 active:scale-95 transition-all duration-150" />
                                  )}
                                </button>
                              </div>
                            )}

                            {/* 1b. Pill Glassmorphism Operacional de Pedido / Entrega / Entregador Hoje */}
                            {activeHeaderOrderBadge && (
                              <OrderLifecycleBadge
                                badge={activeHeaderOrderBadge}
                                variant="header"
                                contactKey={activeChat.id}
                              />
                            )}

                            {/* 2. Empresa Principal ou Grupo Principal (Truncamento fluido sem transbordamento) */}
                            {primaryCompanyTarget && primaryCompanyLabel ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setCompanyDetailsOpen(primaryCompanyTarget);
                                }}
                                className="chat-cq-meta-company-xs inline-flex items-center gap-1 bg-emerald-500/10 hover:bg-emerald-500/20 h-5 px-2 rounded-full border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 text-[10.5px] font-semibold transition-all duration-200 shadow-sm active:scale-95 min-w-0 max-w-[140px] sm:max-w-[175px] cursor-pointer"
                                title={`Ver Dados da Empresa e Faturamento: ${primaryCompanyLabel}`}
                              >
                                <Building2 size={10} className="shrink-0" />
                                <span className="truncate leading-none">{primaryCompanyLabel}</span>
                              </button>
                            ) : hasGroup ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setCompanyDetailsOpen(linkedCompanies[0] || activeChat);
                                }}
                                className="chat-cq-meta-company-xs inline-flex items-center gap-1 h-5 px-2 rounded-full border text-[10.5px] font-bold shadow-sm transition-all duration-200 active:scale-95 min-w-0 max-w-[140px] sm:max-w-[165px] cursor-pointer"
                                style={{
                                  backgroundColor: `${matchingGroups[0].color}15`,
                                  borderColor: `${matchingGroups[0].color}30`,
                                  color: matchingGroups[0].color
                                }}
                                title={`Grupo Empresarial: ${matchingGroups[0].name}`}
                              >
                                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: matchingGroups[0].color }} />
                                <span className="truncate leading-none">{matchingGroups[0].name}</span>
                              </button>
                            ) : !hasAssociatedEntity ? (
                              (() => {
                                const currentInst = getStrictInstance(activeChat) || activeChannelFilter;
                                const isAssociateCompanyEnabled = instanceCache.isAssociateCompanyEnabled(currentInst);
                                if (!isAssociateCompanyEnabled) return null;

                                return (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setCompanyDetailsOpen(activeChat);
                                    }}
                                    className="chat-cq-meta-secondary inline-flex items-center gap-1 bg-gray-500/10 hover:bg-[#00a884]/15 h-5 px-2 rounded-full border border-dashed border-gray-400/40 hover:border-[#00a884]/40 text-gray-500 dark:text-gray-400 hover:text-[#00a884] text-[10px] font-medium transition-all duration-200 active:scale-95 shrink-0 cursor-pointer"
                                    title="Associar Empresa a este Contato"
                                  >
                                    <Building2 size={10} className="shrink-0" />
                                    <span className="leading-none">+ Empresa</span>
                                  </button>
                                );
                              })()
                            ) : null}

                            {/* 3. Submenu Compacto de Documento (CNPJ/CPF), Faturamento ($) e Múltiplos Vínculos */}
                            {hasDetailsPopover && (
                              <div className="chat-cq-meta-secondary relative shrink-0" ref={contactMetaMenuRef}>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setShowContactMetaMenu((prev) => !prev);
                                  }}
                                  className={cn(
                                    "inline-flex items-center gap-1 h-5 px-2 rounded-full border text-[10px] font-semibold transition-all duration-200 active:scale-95 cursor-pointer",
                                    showContactMetaMenu
                                      ? "bg-slate-600/20 dark:bg-white/15 border-slate-400/40 dark:border-white/25 text-slate-800 dark:text-white"
                                      : "bg-slate-500/10 hover:bg-slate-500/20 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] border-slate-500/20 dark:border-white/10 text-slate-600 dark:text-slate-300"
                                  )}
                                  title={docNumber ? `Dados Fiscais & Vínculos (${formatDocumentNumber(docNumber)})` : "Ver empresas e grupos vinculados"}
                                >
                                  {rawCnpj && rawCnpj.length === 14 ? (
                                    <CircleDollarSign size={11} className="text-emerald-500 shrink-0" />
                                  ) : (
                                    <FileText size={10} className="shrink-0 opacity-80" />
                                  )}
                                  <span className="chat-cq-label-xl font-mono leading-none">
                                    {docNumber ? formatDocumentNumber(docNumber) : `+${extraCompaniesCount + extraGroupsCount} vínculo(s)`}
                                  </span>
                                  <span className="chat-cq-label-xl-short leading-none">
                                    {docNumber ? 'CNPJ' : `+${extraCompaniesCount + extraGroupsCount}`}
                                  </span>
                                  <ChevronDown size={10} className={cn("transition-transform duration-200 opacity-70", showContactMetaMenu && "rotate-180")} />
                                </button>

                                <AnimatePresence>
                                  {showContactMetaMenu && (
                                    <motion.div
                                      initial={{ opacity: 0, y: 8, scale: 0.96 }}
                                      animate={{ opacity: 1, y: 0, scale: 1 }}
                                      exit={{ opacity: 0, y: 8, scale: 0.96 }}
                                      transition={{ duration: 0.15 }}
                                      onClick={(e) => e.stopPropagation()}
                                      className="absolute left-0 top-full mt-2 w-72 max-w-[calc(100vw-2rem)] bg-white/95 dark:bg-[#1b262c]/95 backdrop-blur-xl rounded-2xl shadow-[0_12px_40px_rgb(0,0,0,0.25)] border border-slate-200/80 dark:border-white/10 p-3 z-[85] space-y-2.5"
                                    >
                                      <div className="text-[10px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500 flex items-center justify-between">
                                        <span>Dados & Vínculos do Contato</span>
                                      </div>

                                      {/* CNPJ / CPF + Copiar + Portal Mensalidades */}
                                      {docNumber && (
                                        <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#111b21]/80 border border-slate-200/70 dark:border-white/5 space-y-2">
                                          <div className="flex items-center justify-between gap-2">
                                            <div className="min-w-0">
                                              <div className="text-[10px] font-bold uppercase text-slate-400">Documento Fiscal</div>
                                              <div className="text-xs font-mono font-bold text-slate-700 dark:text-slate-200 truncate">
                                                {formatDocumentNumber(docNumber)}
                                              </div>
                                            </div>
                                            <button
                                              type="button"
                                              onClick={() => {
                                                navigator.clipboard.writeText(docNumber);
                                                setCopiedDoc(true);
                                                setTimeout(() => setCopiedDoc(false), 2000);
                                              }}
                                              className="px-2.5 py-1.5 rounded-lg bg-slate-200/70 dark:bg-white/10 hover:bg-slate-300/70 dark:hover:bg-white/15 text-slate-700 dark:text-slate-200 text-[11px] font-semibold flex items-center gap-1 transition-colors active:scale-95 cursor-pointer shrink-0"
                                              title="Copiar CNPJ/CPF"
                                            >
                                              {copiedDoc ? <CheckCircle2 size={12} className="text-emerald-500" /> : <Copy size={12} />}
                                              <span>{copiedDoc ? 'Copiado' : 'Copiar'}</span>
                                            </button>
                                          </div>

                                          {rawCnpj && rawCnpj.length === 14 && (
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setShowContactMetaMenu(false);
                                                window.open(`https://mensalidadedatadivas.vercel.app/?e=${rawCnpj}`, '_blank');
                                              }}
                                              className="w-full py-1.5 px-2.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors active:scale-95 cursor-pointer"
                                            >
                                              <CircleDollarSign size={13} />
                                              <span>Portal de Mensalidades / Faturamento</span>
                                              <ExternalLink size={11} className="opacity-70" />
                                            </button>
                                          )}
                                        </div>
                                      )}

                                      {/* Empresas Vinculadas / Direta */}
                                      {(isDirectCompany || linkedCompanies.length > 0) && (
                                        <div className="space-y-1">
                                          <div className="text-[10px] font-bold uppercase text-slate-400 px-0.5">Empresas</div>
                                          <div className="flex flex-col gap-1">
                                            {isDirectCompany && (
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  setShowContactMetaMenu(false);
                                                  setCompanyDetailsOpen(activeChat);
                                                }}
                                                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#00a884]/10 hover:bg-[#00a884]/20 border border-[#00a884]/25 text-[#00a884] text-xs font-semibold transition-all cursor-pointer"
                                              >
                                                <span className="flex items-center gap-1.5 truncate">
                                                  <Building2 size={12} className="shrink-0" />
                                                  <span className="truncate">{activeChat.fantasy_name || activeChat.custom_name || activeChat.name}</span>
                                                </span>
                                                <ChevronRight size={12} className="shrink-0 opacity-70" />
                                              </button>
                                            )}
                                            {linkedCompanies.map((comp: any) => (
                                              <button
                                                key={comp.id}
                                                type="button"
                                                onClick={() => {
                                                  setShowContactMetaMenu(false);
                                                  setCompanyDetailsOpen(comp);
                                                }}
                                                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 text-xs font-semibold transition-all cursor-pointer"
                                              >
                                                <span className="flex items-center gap-1.5 truncate">
                                                  <Building2 size={12} className="shrink-0" />
                                                  <span className="truncate">{comp.fantasy_name || comp.custom_name || comp.name}</span>
                                                </span>
                                                <ChevronRight size={12} className="shrink-0 opacity-70" />
                                              </button>
                                            ))}
                                          </div>
                                        </div>
                                      )}

                                      {/* Grupos Empresariais */}
                                      {matchingGroups.length > 0 && (
                                        <div className="space-y-1">
                                          <div className="text-[10px] font-bold uppercase text-slate-400 px-0.5">Grupos Empresariais</div>
                                          <div className="flex flex-wrap gap-1.5">
                                            {matchingGroups.map((g: any) => (
                                              <button
                                                key={g.id}
                                                type="button"
                                                onClick={() => {
                                                  setShowContactMetaMenu(false);
                                                  setCompanyDetailsOpen(linkedCompanies[0] || activeChat);
                                                }}
                                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[11px] font-bold transition-all active:scale-95 cursor-pointer"
                                                style={{
                                                  backgroundColor: `${g.color}15`,
                                                  borderColor: `${g.color}30`,
                                                  color: g.color
                                                }}
                                              >
                                                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: g.color }} />
                                                <span>{g.name}</span>
                                              </button>
                                            ))}
                                          </div>
                                        </div>
                                      )}
                                    </motion.div>
                                  )}
                                </AnimatePresence>
                              </div>
                            )}

                            {/* 4. Alerta FALTA CNPJ (quando aplicável) */}
                            {needsCnpjAlert && (
                              <span className="chat-cq-meta-secondary inline-flex items-center gap-1 bg-rose-500/10 text-rose-500 h-5 px-2 rounded-full border border-rose-500/20 text-[10px] font-bold shrink-0">
                                <AlertTriangle size={10} className="shrink-0 animate-pulse" />
                                <span className="leading-none">FALTA CNPJ</span>
                              </span>
                            )}
                          </div>
                        );
                      })()
                    )}
                  </div>
                </div>
              </div>
            </div>

            {/* Right Header Area — Cápsula Glassmorphism Adaptativa por Container */}
            <div className="chat-header-actions flex items-center gap-1 sm:gap-1.5 shrink-0 px-1.5 py-1 rounded-full bg-white/60 dark:bg-white/[0.04] border border-black/5 dark:border-white/[0.08] shadow-inner">
              
              {/* Botão Compacto de Acesso Remoto (somente empresas habilitadas) */}
              {isRemoteAccessEnabled && activeChat && (
                <button
                  type="button"
                  onClick={() => {
                    const ctx = resolveContactRemoteContext(activeChat, allCompanies, contacts, tenantInfo?.id);
                    toggleXPointRemotePanel(ctx);
                  }}
                  className={cn(
                    "hidden sm:inline-flex relative items-center justify-center gap-1.5 h-8 px-2.5 rounded-full transition-all duration-200 text-[11px] font-semibold border shadow-sm active:scale-95 whitespace-nowrap shrink-0 cursor-pointer",
                    xpointRemoteActiveSession
                      ? "bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/40 text-amber-600 dark:text-amber-300 shadow-[0_0_12px_rgba(245,158,11,0.2)]"
                      : isXPointRemoteOpen
                      ? "bg-cyan-500/15 hover:bg-cyan-500/25 border-cyan-500/40 text-cyan-600 dark:text-cyan-300 shadow-[0_0_12px_rgba(6,182,212,0.18)]"
                      : xpointRemoteResolvedInfo && xpointRemoteResolvedInfo.onlineDevices > 0
                      ? "bg-emerald-500/10 hover:bg-emerald-500/20 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                      : xpointRemoteActiveContext?.cnpj
                      ? "bg-cyan-500/10 hover:bg-cyan-500/20 border-cyan-500/25 text-cyan-600 dark:text-cyan-400"
                      : "bg-slate-500/10 hover:bg-slate-500/20 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] border-black/5 dark:border-white/10 text-[#54656f] dark:text-[#aebac1]"
                  )}
                  title={
                    xpointRemoteActiveSession
                      ? `Em Atendimento Remoto (${xpointRemoteActiveSession.protocolNumber}) — Máquina: ${xpointRemoteActiveSession.displayName || xpointRemoteActiveSession.rustdeskId}`
                      : xpointRemoteResolvedInfo
                      ? `XPoint Remote • ${xpointRemoteResolvedInfo.companyName || xpointRemoteActiveContext?.companyName || 'Cliente'} (${xpointRemoteResolvedInfo.onlineDevices} online de ${xpointRemoteResolvedInfo.totalDevices} PCs) — CNPJ: ${xpointRemoteResolvedInfo.formattedCnpj || xpointRemoteActiveContext?.formattedCnpj}`
                      : xpointRemoteActiveContext?.cnpj
                      ? `Abrir Acesso Remoto (XPoint Remote) — CNPJ vinculado: ${xpointRemoteActiveContext.formattedCnpj || xpointRemoteActiveContext.cnpj}`
                      : "Abrir Acesso Remoto (XPoint Remote) — Contato sem CNPJ vinculado (clique para vincular em 1 clique)"
                  }
                >
                  <div className="relative flex items-center justify-center shrink-0">
                    {xpointRemoteActiveSession ? (
                      <Radio size={13} className="text-amber-500 animate-pulse" />
                    ) : (
                      <Monitor size={13} className={cn(isXPointRemoteOpen && "text-cyan-500")} />
                    )}
                    {xpointRemoteActiveContext?.cnpj && !xpointRemoteResolvedInfo && !xpointRemoteActiveSession && (
                      <span className="absolute -top-1 -right-1 flex h-1.5 w-1.5" title="CNPJ vinculado ao contato">
                        <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-cyan-500"></span>
                      </span>
                    )}
                  </div>

                  {xpointRemoteActiveSession ? (
                    <span className="chat-cq-label-xl font-bold">
                      Ativo
                    </span>
                  ) : (
                    <span className="chat-cq-label-2xl">Remoto</span>
                  )}

                  {xpointCompanyMachines.length > 0 && (
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold leading-none border bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30">
                      <span>{xpointCompanyMachines.length}</span>
                    </span>
                  )}
                </button>
              )}

              {/* Botão de Controle da I.A Compacto (Global ou Override Individual da Caixa) */}
              {(() => {
                const overrides = tenantInfo?.settings?.inbox_ai_overrides;
                const boxId = resolvedInstanceUuid || activeChat?.instance_id || null;
                const hasOverride = boxId && overrides && typeof overrides === 'object' && typeof overrides[boxId] === 'boolean';
                const isActiveChatAiEnabled = hasOverride ? overrides[boxId] : Boolean(globalAiEnabled);
                if (!isActiveChatAiEnabled) return null;
                return (
                <div className="relative shrink-0" ref={pauseMenuRef}>
                  <button 
                    type="button"
                    onClick={() => setShowPauseMenu(!showPauseMenu)}
                    className={cn(
                      "chat-cq-btn-2xl-auto chat-cq-action-btn flex items-center justify-center gap-1.5 h-8 rounded-full transition-all duration-200 text-xs font-semibold border shadow-sm active:scale-95 whitespace-nowrap cursor-pointer",
                      !activeChat.ai_paused 
                        ? "bg-indigo-500/10 hover:bg-indigo-500/20 border-indigo-500/30 text-indigo-600 dark:text-indigo-400 shadow-[0_0_12px_rgba(99,102,241,0.12)]"
                        : activeChat.bot_paused_until
                        ? "bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/30 text-amber-600 dark:text-amber-400"
                        : "bg-rose-500/10 hover:bg-rose-500/20 border-rose-500/30 text-rose-600 dark:text-rose-400"
                    )}
                    title={
                      !activeChat.ai_paused 
                        ? "I.A Ativa para este contato (Clique para gerenciar/pausar)" 
                        : activeChat.bot_paused_until
                        ? (isTemporaryPauseUiExpired(activeChat)
                            ? `Pausa temporária expirou às ${new Date(activeChat.bot_paused_until).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} — clique para retomar`
                            : `I.A Pausada temporariamente até ${new Date(activeChat.bot_paused_until).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`)
                        : "I.A Pausada Definitivamente para este contato (Clique para retomar)"
                    }
                  >
                    <div className="relative flex items-center justify-center">
                      {!activeChat.ai_paused ? (
                        <>
                          <BrainCircuit size={14} className="animate-pulse" />
                          <span className="absolute -top-1 -right-1 flex h-2 w-2">
                            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-indigo-400 opacity-75"></span>
                            <span className="relative inline-flex rounded-full h-2 w-2 bg-indigo-500"></span>
                          </span>
                        </>
                      ) : activeChat.bot_paused_until ? (
                        <Clock size={14} className="text-amber-500" />
                      ) : (
                        <StopCircle size={14} className="text-rose-500" />
                      )}
                    </div>
                    <span className="chat-cq-label-2xl">
                      {!activeChat.ai_paused 
                        ? "I.A." 
                        : activeChat.bot_paused_until 
                        ? "Pausada" 
                        : "I.A. Off"}
                    </span>
                    <ChevronDown size={12} className={cn("transition-transform duration-200 chat-cq-label-2xl", showPauseMenu && "rotate-180")} />
                  </button>

                  <AnimatePresence>
                    {showPauseMenu && (
                      <motion.div
                        initial={{ opacity: 0, y: 10, scale: 0.95 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 10, scale: 0.95 }}
                        transition={{ duration: 0.15 }}
                        className="absolute right-0 top-full mt-2 w-64 bg-white dark:bg-[#192231] backdrop-blur-xl rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-600/80 py-2 z-[85] overflow-hidden"
                      >
                        {activeChat.ai_paused ? (
                          <>
                            {/* Card informativo de pausa */}
                            <div className="px-4 py-2.5 bg-slate-50 dark:bg-[#111926] border-b border-slate-200/80 dark:border-slate-700/70 mb-1">
                              <div className="flex items-center gap-1.5 font-bold text-xs">
                                {activeChat.bot_paused_until ? (
                                  <>
                                    <Clock size={13} className="text-amber-500 shrink-0" />
                                    <span className="text-amber-700 dark:text-amber-300">Pausa Temporária</span>
                                  </>
                                ) : (
                                  <>
                                    <StopCircle size={13} className="text-rose-500 shrink-0" />
                                    <span className="text-rose-700 dark:text-rose-300">Pausa Definitiva Ativa</span>
                                  </>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-600 dark:text-slate-200 mt-0.5 leading-snug">
                                {activeChat.bot_paused_until 
                                  ? (isTemporaryPauseUiExpired(activeChat)
                                      ? `O prazo de ${new Date(activeChat.bot_paused_until).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} já venceu. Clique abaixo para retomar agora.`
                                      : `Retoma automaticamente às ${new Date(activeChat.bot_paused_until).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.`)
                                  : 'Permanecerá silenciada por tempo indeterminado até que você clique em retomar.'}
                              </p>
                            </div>

                            <button
                              type="button"
                              className="w-full flex items-center gap-3 px-4 py-2.5 text-sm font-semibold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 transition-colors active:scale-98 cursor-pointer"
                              onClick={() => {
                                 useChatStore.getState().updateConversationField(activeChat.id, { 
                                   ai_paused: false,
                                   ai_paused_manually: false,
                                   ai_paused_until: null
                                 });
                                 setShowPauseMenu(false);
                              }}
                            >
                              <Play size={16} className="text-emerald-500 fill-emerald-500" />
                              <span>Retomar I.A Imediatamente</span>
                            </button>

                            {/* Se está em pausa temporária, opção de mudar para definitiva */}
                            {activeChat.bot_paused_until && (
                              <>
                                <div className="my-1 border-t border-slate-200 dark:border-slate-700/50"></div>
                                <button
                                  type="button"
                                  className="w-full flex items-center gap-3 px-4 py-2 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/20 transition-colors active:scale-98 cursor-pointer"
                                  onClick={() => {
                                     useChatStore.getState().updateConversationField(activeChat.id, { 
                                       ai_paused: true,
                                       ai_paused_manually: true,
                                       ai_paused_until: null
                                     });
                                     setShowPauseMenu(false);
                                  }}
                                >
                                  <StopCircle size={14} className="text-rose-500 shrink-0" />
                                  <span>Mudar para Pausa Definitiva</span>
                                </button>
                              </>
                            )}
                          </>
                        ) : (
                          <>
                            <div className="px-4 py-2 text-[10px] font-bold text-slate-500 dark:text-slate-300 uppercase tracking-wider">
                              Pausar Temporariamente
                            </div>
                            {[10, 60, 720].map((mins) => (
                              <button
                                key={mins}
                                type="button"
                                className="w-full flex items-center gap-3 px-4 py-2 text-sm text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-[#243046] transition-colors active:scale-98 cursor-pointer"
                                onClick={() => {
                                   const pauseUntil = new Date(Date.now() + mins * 60000).toISOString();
                                   useChatStore.getState().updateConversationField(activeChat.id, { 
                                     ai_paused: true,
                                     ai_paused_manually: true,
                                     ai_paused_until: pauseUntil
                                   });
                                   setShowPauseMenu(false);
                                }}
                              >
                                <Clock size={15} className="text-indigo-500 shrink-0" />
                                <span>Por {mins === 60 ? '1 hora' : mins === 720 ? '12 horas' : `${mins} minutos`}</span>
                              </button>
                            ))}
                            <div className="my-1 border-t border-slate-200 dark:border-slate-700/50"></div>
                            <button
                                type="button"
                                className="w-full flex items-center gap-3 px-4 py-2.5 text-sm font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/20 transition-colors active:scale-98 cursor-pointer"
                                onClick={() => {
                                   useChatStore.getState().updateConversationField(activeChat.id, { 
                                     ai_paused: true,
                                     ai_paused_manually: true,
                                     ai_paused_until: null
                                   });
                                   setShowPauseMenu(false);
                                }}
                            >
                                <StopCircle size={16} className="text-rose-500 shrink-0" />
                                <div className="text-left">
                                  <div>Pausar Definitivamente</div>
                                  <div className="text-[10px] text-slate-400 font-normal">Silenciar até retomada manual</div>
                                </div>
                            </button>
                          </>
                        )}
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
                );
              })()}

              {/* Controles Desktop: Submenu Elegante de Recursos + Resolver + Atribuir */}
              <div className="hidden lg:flex items-center gap-1.5 shrink-0">
                {/* Submenu Glassmorphism: Recursos & Ferramentas do Chat */}
                <div className="relative shrink-0" ref={headerToolsMenuRef}>
                  <button
                    type="button"
                    onClick={() => setShowHeaderToolsMenu((prev) => !prev)}
                    className={cn(
                      "flex items-center justify-center gap-1.5 h-8 px-2.5 rounded-full transition-all duration-200 text-xs font-semibold border shadow-sm active:scale-95 whitespace-nowrap cursor-pointer",
                      showHeaderToolsMenu
                        ? "bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/35 shadow-[0_0_12px_rgba(168,85,247,0.18)]"
                        : "bg-slate-500/10 hover:bg-slate-500/20 dark:bg-white/[0.06] dark:hover:bg-white/[0.12] text-slate-700 dark:text-slate-200 border-black/5 dark:border-white/10"
                    )}
                    title="Abrir Submenu de Recursos e Ferramentas Rápidas"
                  >
                    <Layers size={13} className="text-purple-500 dark:text-purple-400 shrink-0" />
                    <span className="chat-cq-label-xl">Recursos</span>
                    <ChevronDown size={12} className={cn("transition-transform duration-200 opacity-70", showHeaderToolsMenu && "rotate-180")} />
                  </button>

                  <AnimatePresence>
                    {showHeaderToolsMenu && (
                      <motion.div
                        initial={{ opacity: 0, y: 8, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 8, scale: 0.96 }}
                        transition={{ duration: 0.15 }}
                        className="absolute right-0 top-full mt-2 w-72 bg-white/95 dark:bg-[#1b262c]/95 backdrop-blur-xl rounded-2xl shadow-[0_12px_40px_rgb(0,0,0,0.25)] border border-slate-200/80 dark:border-white/10 p-1.5 z-[85] overflow-hidden"
                      >
                        <div className="px-3 py-1.5 text-[10px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500">
                          Recursos & Atalhos do Chat
                        </div>

                        {/* Fixar Cardápio 30d — Exibido SOMENTE se Link do Cardápio Digital estiver preenchido nas Variáveis Globais */}
                        {hasGlobalMenuLink && (
                          <button
                            type="button"
                            onClick={async () => {
                              setShowHeaderToolsMenu(false);
                              await handlePinClientMenuLink();
                            }}
                            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-amber-500/10 transition-colors text-left group cursor-pointer"
                          >
                            <div className="w-8 h-8 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                              <Pin size={15} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-bold text-slate-800 dark:text-slate-100">Fixar Cardápio 30 Dias</div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">{configuredMenuLink}</div>
                            </div>
                          </button>
                        )}

                        {/* Ligação de Voz WaCalls (quando habilitado na caixa) */}
                        {activeChat && activeChat.phone && isCurrentBoxVoipReady && (
                          <button
                            type="button"
                            onClick={() => {
                              setShowHeaderToolsMenu(false);
                              handleCallContact();
                            }}
                            className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-emerald-500/10 transition-colors text-left group cursor-pointer"
                          >
                            <div className="w-8 h-8 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                              <Phone size={15} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-bold text-slate-800 dark:text-slate-100">Ligação de Voz WhatsApp</div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400">Iniciar chamada via WaCalls</div>
                            </div>
                          </button>
                        )}

                        {/* Central Avançada Baileys v7 */}
                        <button
                          type="button"
                          onClick={() => {
                            setShowHeaderToolsMenu(false);
                            setIsBaileysHubOpen(true);
                          }}
                          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-purple-500/10 transition-colors text-left group cursor-pointer"
                        >
                          <div className="w-8 h-8 rounded-xl bg-purple-500/15 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                            <Zap size={15} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold text-slate-800 dark:text-slate-100">Central WhatsApp (Baileys v7)</div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                              {hasGlobalMenuLink
                                ? 'Catálogo, Perfil Comercial, Etiquetas e Segurança'
                                : 'Perfil Comercial, Privacidade, Etiquetas e Segurança'}
                            </div>
                          </div>
                        </button>

                        {/* Recado / Recesso por Período da IA */}
                        <button
                          type="button"
                          onClick={() => {
                            setShowHeaderToolsMenu(false);
                            window.dispatchEvent(new CustomEvent('open-ai-period-notice-modal'));
                          }}
                          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-amber-500/10 transition-colors text-left group cursor-pointer"
                        >
                          <div className="w-8 h-8 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                            <CalendarClock size={15} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
                                🏖️ Recado / Recesso por Período da IA
                              </span>
                              <span
                                className={cn(
                                  'px-1.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase shrink-0',
                                  periodNoticeEval.status === 'active'
                                    ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30'
                                    : periodNoticeEval.status === 'scheduled'
                                      ? 'bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30'
                                      : 'bg-slate-200/80 dark:bg-white/10 text-slate-600 dark:text-slate-400'
                                )}
                              >
                                {periodNoticeEval.status === 'active'
                                  ? 'ATIVO'
                                  : periodNoticeEval.status === 'scheduled'
                                    ? 'AGENDADO'
                                    : 'OFF'}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                              {periodNoticeEval.status === 'active'
                                ? `Ativo até ${periodNoticeEval.shortReturnLabel} • Despausa automática`
                                : periodNoticeEval.status === 'scheduled'
                                  ? `Agendado: ${periodNoticeEval.startShortLabel} → ${periodNoticeEval.endShortLabel}`
                                  : 'Programar recesso, férias ou feriado com despausa automática'}
                            </div>
                          </div>
                        </button>

                        {/* Mapa Mental & Guia de Novidades */}
                        <button
                          type="button"
                          onClick={() => {
                            setShowHeaderToolsMenu(false);
                            window.dispatchEvent(new CustomEvent('open-release-notes-hub', { detail: { tab: 'mindmap', expand: true } }));
                          }}
                          className="w-full flex items-center gap-3 px-3 py-2.5 rounded-xl hover:bg-emerald-500/10 transition-colors text-left group cursor-pointer"
                        >
                          <div className="w-8 h-8 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
                            <Sparkles size={15} />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold text-slate-800 dark:text-slate-100">Mapa Mental & Novidades</div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">Guia interativo de recursos da plataforma</div>
                          </div>
                        </button>

                        <div className="my-1 border-t border-slate-200/70 dark:border-white/10" />
                        <div className="px-3 py-1 text-[10px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500">
                          Sincronização com o Aparelho
                        </div>

                        <button
                          type="button"
                          disabled={isSyncingHistory[activeChat.id]}
                          onClick={async () => {
                            setShowHeaderToolsMenu(false);
                            const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
                            if (properTargetInstance) {
                              await loadHistoricalMessages(activeChat.id, properTargetInstance, true);
                              const resolvedId = await resolveInstanceUuid(tenantInfo?.id || '', properTargetInstance);
                              if (resolvedId && tenantInfo?.id) {
                                invokeBaileysAction(tenantInfo.id, resolvedId, 'fetchMessageHistory', {
                                  jid: activeChat.whatsapp_jid || activeChat.phone,
                                  count: 50
                                }).catch(() => {});
                              }
                            }
                          }}
                          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-slate-100 dark:hover:bg-white/5 transition-colors text-left text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          <History size={14} className={cn("text-[#00a884] shrink-0", isSyncingHistory[activeChat.id] && "animate-spin")} />
                          <span>{isSyncingHistory[activeChat.id] ? "Buscando histórico..." : "Buscar Histórico do Aparelho"}</span>
                        </button>

                        <button
                          type="button"
                          onClick={async () => {
                            setShowHeaderToolsMenu(false);
                            const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
                            const resolvedId = await resolveInstanceUuid(tenantInfo?.id || '', properTargetInstance);
                            if (!resolvedId || !tenantInfo?.id) return;
                            await invokeBaileysAction(tenantInfo.id, resolvedId, 'chatModify', {
                              jid: activeChat.whatsapp_jid || activeChat.phone,
                              mod: { pin: true }
                            });
                            alert('📱 Conversa fixada no topo do aparelho WhatsApp!');
                          }}
                          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl hover:bg-slate-100 dark:hover:bg-white/5 transition-colors text-left text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          <Smartphone size={14} className="text-indigo-500 shrink-0" />
                          <span>Fixar Conversa no Celular</span>
                        </button>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>

                {activeChat.conv_status === 'resolved' ? (
                  <button 
                    type="button"
                    disabled={isStatusActionLocked}
                    onClick={() => {
                      handleReopenConversation(activeChat.id);
                    }}
                    className="chat-cq-btn-xl-auto flex items-center justify-center gap-1.5 h-8 bg-blue-50 text-blue-600 dark:bg-blue-500/10 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-500/20 rounded-full transition-all duration-200 text-xs font-semibold border border-blue-200 dark:border-blue-500/20 shadow-sm active:scale-95 whitespace-nowrap cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed disabled:active:scale-100"
                    title="Reabrir Conversa"
                  >
                    <RotateCcw size={14} className="animate-spin-once" />
                    <span className="chat-cq-label-xl">Reabrir</span>
                  </button>
                ) : (
                  <button 
                    type="button"
                    disabled={isStatusActionLocked}
                    onClick={() => {
                      handleResolveConversation(activeChat.id);
                    }}
                    className="chat-cq-btn-xl-auto flex items-center justify-center gap-1.5 h-8 bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-500/20 rounded-full transition-all duration-200 text-xs font-semibold border border-emerald-200 dark:border-emerald-500/20 shadow-sm active:scale-95 whitespace-nowrap cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed disabled:active:scale-100"
                    title="Resolver Conversa"
                  >
                    <CheckCircle2 size={14} />
                    <span className="chat-cq-label-xl">Resolver</span>
                  </button>
                )}

                <ChatOmniMenu contactId={activeChat.id} />
              </div>

              {/* Mobile Quick Resolve Button (Visible only on mobile/tablet) */}
              <div className="lg:hidden animate-in zoom-in duration-200">
                {activeChat.conv_status === 'resolved' ? (
                  <button 
                    type="button"
                    disabled={isStatusActionLocked}
                    onClick={() => handleReopenConversation(activeChat.id)}
                    className="chat-cq-action-btn flex items-center justify-center w-8 h-8 rounded-full bg-blue-50 text-blue-600 dark:bg-blue-500/10 dark:text-blue-400 border border-blue-200 dark:border-blue-500/20 active:scale-95 transition-all shadow-sm relative group disabled:opacity-60 disabled:cursor-not-allowed"
                    title="Reabrir Conversa"
                  >
                    <RotateCcw size={14} className="group-hover:rotate-180 transition-transform duration-300" />
                    <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-blue-500 text-[9px] font-bold text-white shadow-sm ring-1 ring-white">
                      R
                    </span>
                  </button>
                ) : (
                  <button 
                    type="button"
                    disabled={isStatusActionLocked}
                    onClick={() => handleResolveConversation(activeChat.id)}
                    className="chat-cq-action-btn flex items-center justify-center w-8 h-8 rounded-full bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-[#00a884] border border-emerald-200 dark:border-emerald-500/20 active:scale-95 transition-all shadow-sm relative group disabled:opacity-60 disabled:cursor-not-allowed"
                    title="Resolver Conversa"
                  >
                    <CheckCircle2 size={14} className="group-hover:scale-110 transition-transform text-emerald-600 dark:text-[#00a884]" />
                    <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 dark:bg-[#00a884] text-[9px] font-bold text-white shadow-sm ring-1 ring-white">
                      R
                    </span>
                  </button>
                )}
              </div>

              {/* Mobile Actions Menu (Responsive Menu) */}
              <div className="lg:hidden relative shrink-0">
                <button 
                  type="button"
                  className="chat-cq-action-btn flex items-center justify-center p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/5 transition-all active:scale-95 text-[#54656f] dark:text-[#aebac1]"
                  onClick={(e) => {
                    e.stopPropagation();
                    setMobileHeaderMenuOpen(!mobileHeaderMenuOpen);
                    setActiveChatDropdown(false);
                  }}
                  title="Menu de Ações Mobile"
                >
                  <Menu size={20} />
                </button>
                {mobileHeaderMenuOpen && (
                   <div className="mobile-actions-drawer absolute right-0 top-12 w-[272px] max-w-[calc(100vw-1.5rem)] bg-white/95 dark:bg-[#233138]/95 backdrop-blur-xl rounded-2xl shadow-[0_12px_40px_rgb(0,0,0,0.22)] border border-gray-100 dark:border-white/10 p-3 z-[100] animate-in fade-in zoom-in-95 duration-200 flex flex-col gap-2.5">
                      {isRemoteAccessEnabled && (
                        <button
                          type="button"
                          onClick={() => {
                            const ctx = resolveContactRemoteContext(activeChat, allCompanies, contacts, tenantInfo?.id);
                            toggleXPointRemotePanel(ctx);
                            setMobileHeaderMenuOpen(false);
                          }}
                          className="flex items-center justify-between gap-2 px-3 py-2.5 bg-cyan-50 text-cyan-700 dark:bg-cyan-500/10 dark:text-cyan-300 hover:bg-cyan-100 dark:hover:bg-cyan-500/20 rounded-xl transition-all text-sm font-semibold border border-cyan-200 dark:border-cyan-500/20 w-full shadow-sm active:scale-95"
                        >
                          <div className="flex items-center gap-2">
                            <Monitor size={16} />
                            <span>Acesso Remoto</span>
                          </div>
                          {xpointCompanyMachines.length > 0 && (
                            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-500/20 text-indigo-600 dark:text-indigo-300">
                              {xpointCompanyMachines.length} {xpointCompanyMachines.length === 1 ? 'PC' : 'PCs'}
                            </span>
                          )}
                        </button>
                      )}

                      {hasGlobalMenuLink && (
                        <button
                          type="button"
                          onClick={async () => {
                            setMobileHeaderMenuOpen(false);
                            await handlePinClientMenuLink();
                          }}
                          className="flex items-center justify-center gap-2 px-3 py-2.5 bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-500/20 rounded-xl transition-all text-sm font-semibold border border-amber-200 dark:border-amber-500/20 w-full shadow-sm active:scale-95"
                        >
                          <Pin size={15} />
                          <span>Fixar Cardápio 30 Dias</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setMobileHeaderMenuOpen(false);
                          window.dispatchEvent(new CustomEvent('open-ai-period-notice-modal'));
                        }}
                        className="flex items-center justify-between gap-2 px-3 py-2.5 bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-500/20 rounded-xl transition-all text-sm font-semibold border border-amber-200 dark:border-amber-500/20 w-full shadow-sm active:scale-95"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <CalendarClock size={15} className="shrink-0" />
                          <span className="truncate">🏖️ Recado / Recesso da IA</span>
                        </div>
                        {periodNoticeEval.status === 'active' && (
                          <span className="px-1.5 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-500/20 text-amber-800 dark:text-amber-200 shrink-0">
                            ATIVO
                          </span>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setMobileHeaderMenuOpen(false);
                          setIsBaileysHubOpen(true);
                        }}
                        className="flex items-center justify-center gap-2 px-3 py-2.5 bg-purple-50 text-purple-700 dark:bg-purple-500/10 dark:text-purple-300 hover:bg-purple-100 dark:hover:bg-purple-500/20 rounded-xl transition-all text-sm font-semibold border border-purple-200 dark:border-purple-500/20 w-full shadow-sm active:scale-95"
                      >
                        <Zap size={15} />
                        <span>Central WhatsApp (Baileys v7)</span>
                      </button>

                      {activeChat.conv_status === 'resolved' ? (
                        <button 
                          type="button"
                          disabled={isStatusActionLocked}
                          onClick={() => {
                            handleReopenConversation(activeChat.id);
                            setMobileHeaderMenuOpen(false);
                          }}
                          className="flex items-center justify-center gap-2 px-3 py-2.5 bg-blue-50 text-blue-600 dark:bg-blue-500/10 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-500/20 rounded-xl transition-all text-sm font-semibold border border-blue-200 dark:border-blue-500/20 w-full shadow-sm hover:scale-[1.02] disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          <RotateCcw size={16} />
                          <span>Reabrir Conversa</span>
                        </button>
                      ) : (
                        <button 
                          type="button"
                          disabled={isStatusActionLocked}
                          onClick={() => {
                            handleResolveConversation(activeChat.id);
                            setMobileHeaderMenuOpen(false);
                          }}
                          className="flex items-center justify-center gap-2 px-3 py-2.5 bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-500/20 rounded-xl transition-all text-sm font-semibold border border-emerald-200 dark:border-emerald-500/20 w-full shadow-sm hover:scale-[1.02] disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          <CheckCircle2 size={16} />
                          <span>Resolver Conversa</span>
                        </button>
                      )}
                      
                      {/* Botões de Controle da I.A (Mobile) */}
                      {activeChat.ai_paused ? (
                        <button 
                          onClick={() => {
                            useChatStore.getState().updateConversationField(activeChat.id, { 
                              ai_paused: false,
                              ai_paused_manually: false,
                              ai_paused_until: null
                            });
                            setMobileHeaderMenuOpen(false);
                          }}
                          className="flex items-center justify-center gap-2 px-3 py-2.5 bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-[#00a884] rounded-xl transition-all text-sm font-semibold border border-emerald-200 dark:border-emerald-500/20 w-full shadow-sm hover:scale-[1.02]"
                        >
                          <Play size={16} />
                          <span>Retomar IA</span>
                        </button>
                      ) : (
                        <div className="flex flex-col gap-2 p-2 bg-amber-50/50 dark:bg-amber-500/5 rounded-xl border border-amber-100 dark:border-amber-500/10">
                          <div className="text-[11px] text-amber-600/80 dark:text-amber-500/80 text-center font-bold uppercase tracking-wider mb-0.5 flex items-center justify-center gap-1.5">
                            <BrainCircuit size={12} className="animate-pulse" />
                            <span>Pausar IA</span>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {[10, 60, 720].map((mins) => (
                              <button
                                key={mins}
                                onClick={() => {
                                  const pauseUntil = new Date(Date.now() + mins * 60000).toISOString();
                                  useChatStore.getState().updateConversationField(activeChat.id, { 
                                    ai_paused: true,
                                    ai_paused_manually: true,
                                    ai_paused_until: pauseUntil
                                  });
                                  setMobileHeaderMenuOpen(false);
                                }}
                                className="flex items-center justify-center gap-1.5 px-2 py-2 bg-white dark:bg-[#111b21] text-amber-600 dark:text-amber-400 rounded-lg transition-all text-[11px] font-semibold border border-amber-200 dark:border-amber-500/20 shadow-sm active:scale-95 hover:bg-amber-50 dark:hover:bg-amber-500/10"
                              >
                                <Clock size={12} />
                                <span>{mins === 60 ? '1 hora' : mins === 720 ? '12 horas' : `${mins} min`}</span>
                              </button>
                            ))}
                            <button
                              onClick={() => {
                                useChatStore.getState().updateConversationField(activeChat.id, { 
                                  ai_paused: true,
                                  ai_paused_manually: true,
                                  ai_paused_until: null
                                });
                                setMobileHeaderMenuOpen(false);
                              }}
                              className="flex items-center justify-center gap-1.5 px-2 py-2 bg-white dark:bg-[#111b21] text-red-600 dark:text-red-400 rounded-lg transition-all text-[11px] font-semibold border border-red-200 dark:border-red-500/20 shadow-sm active:scale-95 hover:bg-red-50 dark:hover:bg-red-500/10"
                            >
                              <StopCircle size={12} />
                              <span>Definitivo</span>
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="flex flex-col gap-2 bg-gray-50 dark:bg-[#111b21] p-2 rounded-lg border border-black/5 dark:border-white/5">
                        <span className="text-[11px] text-gray-500 text-center font-bold uppercase tracking-wider">Status & Atribuição</span>
                        <div className="flex justify-center w-full">
                           <ChatOmniMenu contactId={activeChat.id} />
                        </div>
                      </div>
                   </div>
                )}
              </div>
              
              {/* Chat Actions Dropdown Premium */}
              <div className="relative shrink-0">
                <button 
                  type="button"
                  className="chat-cq-action-btn flex items-center justify-center p-2 rounded-full hover:bg-black/5 dark:hover:bg-white/5 transition-all active:scale-95 text-[#54656f] dark:text-[#aebac1] cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveChatDropdown(!activeChatDropdown);
                  }}
                  title="Mais opções da conversa"
                >
                  <MoreVertical size={19} />
                </button>
                
                {activeChatDropdown && (
                  <div className="absolute right-0 top-12 w-64 bg-white dark:bg-[#233138] rounded-xl shadow-[0_8px_30px_rgb(0,0,0,0.12)] border border-gray-100 dark:border-[#304046] py-2 z-50 animate-in fade-in zoom-in-95 duration-200">
                    
                    {/* Bot Controls in Menu */}
                    <div className="border-b border-gray-100 dark:border-[#304046] mb-1 pb-1">
                      {activeChat.ai_paused ? (
                        <button 
                          onClick={() => { 
                            useChatStore.getState().updateConversationField(activeChat.id, { 
                              ai_paused: false,
                              ai_paused_manually: false,
                              ai_paused_until: null
                            }); 
                            setActiveChatDropdown(false); 
                          }}
                          className="w-full text-left px-4 py-2.5 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 transition-colors"
                        >
                          <Power size={16} className="text-[#00a884]" />
                          <span className="text-[14px] text-[#3b4a54] dark:text-[#d1d7db] font-medium">Devolver para IA</span>
                        </button>
                      ) : (
                        <button 
                          onClick={() => { 
                            useChatStore.getState().updateConversationField(activeChat.id, { 
                              ai_paused: true,
                              ai_paused_manually: true,
                              ai_paused_until: null
                            }); 
                            setActiveChatDropdown(false); 
                          }}
                          className="w-full text-left px-4 py-2.5 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 transition-colors"
                        >
                          <Bot size={16} className="text-yellow-600 animate-pulse" />
                          <span className="text-[14px] text-[#3b4a54] dark:text-[#d1d7db] font-medium">Pausar a IA</span>
                        </button>
                      )}
                    </div>


                    <button 
                      onClick={async () => {
                        const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
                        if (properTargetInstance) {
                          await loadHistoricalMessages(activeChat.id, properTargetInstance, true);
                          const resolvedId = await resolveInstanceUuid(tenantInfo?.id || '', properTargetInstance);
                          if (resolvedId && tenantInfo?.id) {
                            invokeBaileysAction(tenantInfo.id, resolvedId, 'fetchMessageHistory', {
                              jid: activeChat.whatsapp_jid || activeChat.phone,
                              count: 50
                            }).catch(() => {});
                          }
                        }
                        setActiveChatDropdown(false);
                      }}
                      disabled={isSyncingHistory[activeChat.id]}
                      className="w-full text-left px-4 py-2.5 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 transition-colors active:bg-gray-100"
                    >
                      <History size={16} className={cn("text-[#00a884]", isSyncingHistory[activeChat.id] && "animate-spin")} />
                      <span className="text-[14px] text-[#3b4a54] dark:text-[#d1d7db]">
                         {isSyncingHistory[activeChat.id] ? "Buscando..." : "Buscar Histórico do Aparelho"}
                      </span>
                    </button>

                    {/* 1. Fixar Link do Cardápio Digital por 30 Dias (Somente se houver Link do Cardápio nas Variáveis Globais) */}
                    {hasGlobalMenuLink && (
                      <button
                        type="button"
                        onClick={async () => {
                          setActiveChatDropdown(false);
                          await handlePinClientMenuLink();
                        }}
                        className="w-full text-left px-4 py-2.5 hover:bg-amber-50 dark:hover:bg-amber-950/30 flex items-center gap-3 transition-colors"
                      >
                        <Pin size={16} className="text-amber-500 shrink-0" />
                        <div className="flex flex-col min-w-0">
                          <span className="text-[14px] text-amber-600 dark:text-amber-400 font-medium">
                            Fixar Cardápio 30 Dias
                          </span>
                          <span className="text-[10px] text-gray-500 dark:text-gray-400 truncate max-w-[180px]">
                            {configuredMenuLink}
                          </span>
                        </div>
                      </button>
                    )}

                    {/* 12. Modificar Estado do Chat no Aparelho (Fixar / Arquivar no Celular) */}
                    <button
                      onClick={async () => {
                        setActiveChatDropdown(false);
                        const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
                        const resolvedId = await resolveInstanceUuid(tenantInfo?.id || '', properTargetInstance);
                        if (!resolvedId || !tenantInfo?.id) return;
                        await invokeBaileysAction(tenantInfo.id, resolvedId, 'chatModify', {
                          jid: activeChat.whatsapp_jid || activeChat.phone,
                          mod: { pin: true }
                        });
                        alert('📱 Conversa fixada no topo do aparelho WhatsApp!');
                      }}
                      className="w-full text-left px-4 py-2.5 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 transition-colors"
                    >
                      <Smartphone size={16} className="text-indigo-500" />
                      <span className="text-[14px] text-[#3b4a54] dark:text-[#d1d7db]">
                        Fixar Conversa no Celular
                      </span>
                    </button>

                    <button
                      onClick={async () => {
                        setActiveChatDropdown(false);
                        const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
                        const resolvedId = await resolveInstanceUuid(tenantInfo?.id || '', properTargetInstance);
                        if (!resolvedId || !tenantInfo?.id) return;
                        await invokeBaileysAction(tenantInfo.id, resolvedId, 'chatModify', {
                          jid: activeChat.whatsapp_jid || activeChat.phone,
                          mod: { archive: true }
                        });
                        alert('📦 Conversa arquivada no aparelho WhatsApp!');
                      }}
                      className="w-full text-left px-4 py-2.5 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 transition-colors"
                    >
                      <FolderCheck size={16} className="text-sky-500" />
                      <span className="text-[14px] text-[#3b4a54] dark:text-[#d1d7db]">
                        Arquivar no Aparelho
                      </span>
                    </button>

                    {/* 16. Criar e Enviar Link Nativo de Chamada WhatsApp */}
                    <button
                      onClick={async () => {
                        setActiveChatDropdown(false);
                        const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
                        const resolvedId = await resolveInstanceUuid(tenantInfo?.id || '', properTargetInstance);
                        if (!resolvedId || !tenantInfo?.id) return;
                        const res = await invokeBaileysAction(tenantInfo.id, resolvedId, 'createCallLink', { media: 'audio' });
                        if (res?.ok && res.url) {
                          setInputText(prev => prev ? `${prev}\n📞 Link para chamada de voz: ${res.url}` : `📞 Link para chamada de voz: ${res.url}`);
                        }
                      }}
                      className="w-full text-left px-4 py-2.5 hover:bg-[#f5f6f6] dark:hover:bg-[#111b21] flex items-center gap-3 transition-colors"
                    >
                      <Phone size={16} className="text-emerald-500" />
                      <span className="text-[14px] text-[#3b4a54] dark:text-[#d1d7db]">
                        Inserir Link de Chamada
                      </span>
                    </button>

                    {/* 15. Bloquear Contato Direto no WhatsApp */}
                    <button
                      onClick={async () => {
                        setActiveChatDropdown(false);
                        if (!window.confirm(`Deseja bloquear ${activeChat.name || activeChat.phone} diretamente no chip do WhatsApp?`)) return;
                        const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
                        const resolvedId = await resolveInstanceUuid(tenantInfo?.id || '', properTargetInstance);
                        if (!resolvedId || !tenantInfo?.id) return;
                        await invokeBaileysAction(tenantInfo.id, resolvedId, 'updateBlockStatus', {
                          jid: activeChat.whatsapp_jid || activeChat.phone,
                          action: 'block'
                        });
                        alert('🚫 Contato bloqueado diretamente no WhatsApp!');
                      }}
                      className="w-full text-left px-4 py-2.5 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center gap-3 transition-colors"
                    >
                      <Ban size={16} className="text-rose-500" />
                      <span className="text-[14px] text-rose-600 dark:text-rose-400 font-medium">
                        Bloquear no WhatsApp
                      </span>
                    </button>

                    {/* Abrir Central Avançada do Chip */}
                    <button
                      onClick={() => {
                        setActiveChatDropdown(false);
                        setIsBaileysHubOpen(true);
                      }}
                      className="w-full text-left px-4 py-2.5 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 flex items-center gap-3 transition-colors border-t border-black/5 dark:border-white/5"
                    >
                      <Zap size={16} className="text-emerald-500" />
                      <span className="text-[14px] text-emerald-600 dark:text-emerald-400 font-bold">
                        Central WhatsApp & Catálogo
                      </span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
          )}

          {/* Aviso de Modo Sandbox / IA Pausada por Caixa */}
          {activeChat && (() => {
            const boxId = resolvedInstanceUuid || activeChat?.instance_id || null;
            const overrides = tenantInfo?.settings?.inbox_ai_overrides;
            const hasOverride = boxId && overrides && typeof overrides === 'object' && typeof overrides[boxId] === 'boolean';
            const isBoxAiEnabled = hasOverride ? overrides[boxId] : Boolean(globalAiEnabled);
            if (!isBoxAiEnabled) return null;

            const boxInst = availableInstancesList.find(i => i.id === boxId);
            const sandboxRaw = String(boxInst?.settings?.bot_test_numbers || '').trim();
            if (!sandboxRaw) return null;

            const sandboxList = sandboxRaw.split(',').map(n => n.replace(/\D/g, '')).filter(Boolean);
            const contactCleanPhone = String(activeChat.phone || '').replace(/\D/g, '');
            const isContactAllowed = sandboxList.some(tn => contactCleanPhone.endsWith(tn) || tn.endsWith(contactCleanPhone));
            if (isContactAllowed) return null;

            return (
              <div className="shrink-0 z-20 px-4 py-2 bg-amber-500/15 dark:bg-amber-950/50 border-b border-amber-500/30 flex items-center justify-between gap-3 text-xs animate-in fade-in duration-200">
                <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200 min-w-0">
                  <AlertTriangle size={15} className="text-amber-500 shrink-0" />
                  <span className="truncate">
                    <strong>Modo Sandbox ativo na caixa "{boxInst?.display_name || 'selecionada'}":</strong> a I.A. só responde para <code className="font-mono font-bold">{sandboxRaw}</code> (este cliente está silenciado).
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (boxId) {
                      useChatStore.getState().clearInboxSandboxFilter(boxId, boxInst?.display_name);
                    }
                  }}
                  className="px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[11px] shrink-0 transition-colors cursor-pointer"
                >
                  Liberar p/ Todos
                </button>
              </div>
            );
          })()}

          {/* Aviso em Tempo Real de Conversas Não Lidas de Outros Contatos (Telas Menores / Mobile com Conversa Aberta) */}
          {activeChat && otherUnreadInfo.count > 0 && dismissedUnreadBannerSig !== otherUnreadInfo.signature && (
            <div
              className={cn(
                isXPointRemoteOpen && xpointRemoteWidthMode === 'expanded' ? "2xl:hidden" : "md:hidden",
                "shrink-0 z-20 px-3 py-2 bg-gradient-to-r from-[#00a884]/95 via-emerald-600/95 to-teal-700/95 text-white shadow-lg border-b border-white/15 flex items-center justify-between gap-2 animate-in fade-in slide-in-from-top-2 duration-200"
              )}
            >
              <button
                type="button"
                onClick={() => {
                  const target = otherUnreadInfo.latestContact;
                  if (!target) return;
                  if (otherUnreadInfo.isOtherChannel && target.instance_id) {
                    setActiveChannelFilter(target.instance_id, otherUnreadInfo.channelName || target.instance_id);
                  }
                  setActiveChat(target.id);
                  const targetInst = getStrictInstance(target) || target.instance_id || activeChannelFilter || connectedInstanceName;
                  if (targetInst) {
                    loadHistoricalMessages(target.id, targetInst);
                  }
                }}
                className="flex items-center gap-2.5 min-w-0 flex-1 text-left cursor-pointer group"
                title="Clique para abrir a conversa que está chamando"
              >
                <div className="relative flex items-center justify-center w-8 h-8 rounded-full bg-white/20 shrink-0 shadow-inner">
                  <Bell size={15} className="text-white animate-bounce" />
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-amber-400 text-slate-950 text-[9px] font-black flex items-center justify-center shadow">
                    {otherUnreadInfo.count}
                  </span>
                </div>
                <div className="flex flex-col min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[11px] font-black uppercase tracking-wide text-white truncate">
                      {otherUnreadInfo.count === 1
                        ? '1 outra conversa chamando!'
                        : `${otherUnreadInfo.count} conversas não lidas (${otherUnreadInfo.totalMessages} msg)`}
                    </span>
                    {otherUnreadInfo.isOtherChannel && otherUnreadInfo.channelName && (
                      <span className="px-1.5 py-0.2 rounded bg-black/25 text-[9px] font-bold text-amber-200 shrink-0">
                        {otherUnreadInfo.channelName}
                      </span>
                    )}
                  </div>
                  {otherUnreadInfo.latestContact && (
                    <span className="text-[11px] text-white/95 truncate font-medium group-hover:underline">
                      <strong>{getContactDisplayName(otherUnreadInfo.latestContact.custom_name || otherUnreadInfo.latestContact.name, otherUnreadInfo.latestContact.push_name, otherUnreadInfo.latestContact.phone)}:</strong>{' '}
                      {otherUnreadInfo.latestPreview}
                    </span>
                  )}
                </div>
              </button>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const target = otherUnreadInfo.latestContact;
                    if (!target) return;
                    if (otherUnreadInfo.isOtherChannel && target.instance_id) {
                      setActiveChannelFilter(target.instance_id, otherUnreadInfo.channelName || target.instance_id);
                    }
                    setActiveChat(target.id);
                    const targetInst = getStrictInstance(target) || target.instance_id || activeChannelFilter || connectedInstanceName;
                    if (targetInst) {
                      loadHistoricalMessages(target.id, targetInst);
                    }
                  }}
                  className="px-2.5 py-1.5 rounded-xl bg-white text-emerald-800 hover:bg-emerald-50 text-[10px] font-black uppercase tracking-wider shadow-sm transition-all active:scale-95 cursor-pointer"
                >
                  Atender
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDraftNewChat(null);
                    setActiveChat(null);
                    useChatStore.setState({ activeChatId: null, activeTicket: null });
                  }}
                  className="px-2 py-1.5 rounded-xl bg-black/20 hover:bg-black/30 text-white text-[10px] font-bold transition-all active:scale-95 cursor-pointer"
                  title="Voltar para a lista de conversas"
                >
                  Lista
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setDismissedUnreadBannerSig(otherUnreadInfo.signature);
                  }}
                  className="p-1 rounded-lg hover:bg-white/15 text-white/80 hover:text-white transition-colors cursor-pointer"
                  title="Ocultar aviso até chegar nova mensagem"
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          )}

          {/* Banner contextual de mensagem encontrada via busca profunda (somente quando há busca ativa >= 2 caracteres, não é log de sistema e não foi dispensado) */}
          {activeMatchedMessageBanner && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="shrink-0 z-30 px-2 sm:px-4 pt-2 pointer-events-auto isolate"
            >
              <div className="p-2.5 bg-white/95 dark:bg-[#1f2c34]/95 backdrop-blur-md rounded-2xl shadow-lg border border-emerald-500/30 flex items-center justify-between gap-2.5 animate-in fade-in slide-in-from-top-2 duration-200">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <div className="w-7 h-7 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <Search size={14} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                      Mensagem encontrada {activeMatchedMessageBanner.matchedTimestamp ? `em ${format(new Date(activeMatchedMessageBanner.matchedTimestamp), 'dd/MM/yyyy HH:mm')}` : ''}
                    </p>
                    <p className="text-xs text-gray-700 dark:text-[#d1d7db] truncate">
                      {renderHighlightedMatchText(activeMatchedMessageBanner.matchedText || '', activeMatchedMessageBanner.rawTerm || searchTerm)}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={isLoadingJumpMsg}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      void handleJumpToSearchedMessage();
                    }}
                    className="px-3 py-1.5 min-h-[34px] rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-[11px] font-bold flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer pointer-events-auto"
                  >
                    {isLoadingJumpMsg ? <Loader2 size={12} className="animate-spin" /> : <History size={12} />}
                    <span>Ver na conversa</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleDismissMatchedMessageBanner(activeMatchedMessageBanner);
                    }}
                    aria-label="Dispensar aviso de mensagem encontrada"
                    title="Dispensar (Esc)"
                    className="min-w-[36px] min-h-[36px] p-2 rounded-xl flex items-center justify-center text-gray-400 hover:text-gray-700 dark:text-gray-300 dark:hover:text-white hover:bg-black/10 dark:hover:bg-white/10 transition-colors active:scale-95 cursor-pointer pointer-events-auto relative z-10"
                  >
                    <X size={16} />
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Chat Messages */}
          {draftNewChat && !activeChat ? (
            <div className="flex-1 overflow-y-auto p-6 flex flex-col items-center justify-center relative select-none">
              <div className="max-w-md w-full p-6 bg-white/80 dark:bg-[#202c33]/80 backdrop-blur-md rounded-3xl border border-black/5 dark:border-white/10 shadow-xl flex flex-col items-center text-center gap-4 animate-in fade-in zoom-in-95 duration-200">
                <div className="w-16 h-16 rounded-2xl bg-emerald-500/10 dark:bg-emerald-500/20 flex items-center justify-center text-emerald-500 shadow-inner">
                  <MessageSquarePlus size={32} />
                </div>
                
                <div className="flex flex-col gap-1.5">
                  <h3 className="text-lg font-bold text-[#111b21] dark:text-[#e9edef]">
                    Enviar mensagem para {draftNewChat.formattedPhone}
                  </h3>
                  <p className="text-xs text-[#54656f] dark:text-[#8696a0] leading-relaxed">
                    Digite sua mensagem no campo de texto abaixo e envie. A conversa e o contato só serão salvos no sistema quando a mensagem for realmente enviada.
                  </p>
                </div>

                <div className="px-3.5 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400 text-[11px] font-semibold flex items-center gap-2">
                  <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                  <span>Pronto para digitar mensagem</span>
                </div>
              </div>
            </div>
          ) : (
            <div 
               className="flex-1 overflow-y-auto p-4 z-10 flex flex-col gap-2"
               ref={messagesContainerRef}
             onScroll={handleScroll}
             onClick={() => {
               if (activeChatId) {
                 const activeContact = contacts.find(c => c.id === activeChatId);
                 if (activeContact && (Number(activeContact.unread || 0) > 0 || activeContact.isManuallyUnread)) {
                   useChatStore.getState().markAsRead(activeChatId);
                 }
               }
             }}
          >
            {isSyncingHistory[activeChat.id] && (
               <div className="flex justify-center my-4 animate-in fade-in duration-300">
                  <span className="bg-white dark:bg-[#202c33] text-[#54656f] dark:text-[#8696a0] text-xs px-4 py-2 rounded-full flex items-center gap-2 shadow-sm border border-black/5 dark:border-white/5">
                     <span className="w-4 h-4 border-2 border-t-transparent border-[#00a884] rounded-full animate-spin"></span>
                     Sincronizando histórico anterior...
                  </span>
               </div>
            )}

            {/* 13. Botão Sob Demanda para Carregar Mensagens Anteriores do Aparelho (fetchMessageHistory) */}
            {!isSyncingHistory[activeChat.id] && dedupedMsgs.length > 0 && (
              <div className="flex justify-center my-2">
                <button
                  type="button"
                  onClick={async () => {
                    const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
                    if (!properTargetInstance) return;
                    await loadHistoricalMessages(activeChat.id, properTargetInstance, true);
                    const resolvedId = await resolveInstanceUuid(tenantInfo?.id || '', properTargetInstance);
                    if (resolvedId && tenantInfo?.id) {
                      const oldest = dedupedMsgs[0];
                      await invokeBaileysAction(tenantInfo.id, resolvedId, 'fetchMessageHistory', {
                        jid: activeChat.whatsapp_jid || activeChat.phone,
                        count: 50,
                        oldestMsgKey: oldest?.whatsapp_message_id ? {
                          remoteJid: activeChat.whatsapp_jid || `${activeChat.phone}@s.whatsapp.net`,
                          fromMe: oldest.sender !== 'client',
                          id: oldest.whatsapp_message_id
                        } : undefined
                      }).catch(() => {});
                    }
                  }}
                  className="px-3.5 py-1.5 rounded-full bg-white/80 dark:bg-[#202c33]/90 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-[11px] font-semibold text-[#54656f] dark:text-[#8696a0] hover:text-[#00a884] border border-black/5 dark:border-white/10 shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <History size={13} className="text-[#00a884]" />
                  Carregar mensagens anteriores do aparelho
                </button>
              </div>
            )}
            


            {(() => {
              // SE NÃO HOUVER MENSAGENS NO FILTRO ATUAL (Ex: Modo Ticket filtrando hoje ou conversa vazia), EXIBE UM CARD MODERNO EM VEZ DE TELA PRETA
              if (dedupedMsgs.length === 0) {
                if (ticketMode && messageFilter === 'today') {
                  const lastMsg = sortedRawMsgs[sortedRawMsgs.length - 1];
                  const lastMsgDate = lastMsg ? (lastMsg.timestamp instanceof Date ? lastMsg.timestamp : new Date(lastMsg.timestamp)) : null;
                  let lastMsgDateText = '';
                  if (lastMsgDate && !isNaN(lastMsgDate.getTime())) {
                    if (isToday(lastMsgDate)) {
                      lastMsgDateText = 'hoje';
                    } else if (isYesterday(lastMsgDate)) {
                      lastMsgDateText = 'ontem';
                    } else {
                      lastMsgDateText = `em ${format(lastMsgDate, 'dd/MM/yyyy')}`;
                    }
                  }

                  return (
                    <div className="flex-grow flex flex-col items-center justify-center p-6 select-none animate-in fade-in duration-300">
                      <div className="max-w-sm p-6 bg-white/75 dark:bg-[#202c33]/75 backdrop-blur-md rounded-2xl border border-black/5 dark:border-white/10 shadow-lg flex flex-col items-center text-center gap-3">
                        <div className="w-12 h-12 rounded-xl bg-emerald-500/10 dark:bg-emerald-500/20 flex items-center justify-center text-emerald-500 shadow-inner">
                          <Ticket size={24} />
                        </div>
                        <div className="flex flex-col gap-1">
                          <h4 className="text-sm font-bold text-[#111b21] dark:text-[#e9edef]">
                            {lastMsgDateText ? `Última mensagem foi ${lastMsgDateText}` : 'Nenhuma mensagem gravada hoje'}
                          </h4>
                          <p className="text-[11px] text-[#54656f] dark:text-[#8696a0] leading-relaxed">
                            {lastMsgDateText 
                              ? 'Esta conversa possui mensagens anteriores, mas nenhuma mensagem recebida ou enviada hoje.' 
                              : 'O Modo Ticket exibe por padrão as mensagens do dia. Clique abaixo para carregar todo o histórico.'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleToggleMessageFilter('all')}
                          className="mt-1 px-5 py-3 min-h-[48px] bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-black text-xs rounded-xl shadow-md transition-all active:scale-[0.98] cursor-pointer flex items-center gap-2"
                        >
                          <History size={15} />
                          <span>Mostrar Conversas Anteriores</span>
                        </button>
                      </div>
                    </div>
                  );
                }

                return (
                  <div className="flex-grow flex flex-col items-center justify-center p-6 select-none animate-in fade-in duration-300">
                    <div className="max-w-sm p-6 bg-white/75 dark:bg-[#202c33]/75 backdrop-blur-md rounded-2xl border border-black/5 dark:border-white/10 shadow-lg flex flex-col items-center text-center gap-3">
                      <div className="w-12 h-12 rounded-xl bg-indigo-500/10 dark:bg-indigo-500/20 flex items-center justify-center text-indigo-500 shadow-inner">
                        <MessageSquare size={24} />
                      </div>
                      <div className="flex flex-col gap-1">
                        <h4 className="text-sm font-bold text-[#111b21] dark:text-[#e9edef]">
                          Início do atendimento
                        </h4>
                        <p className="text-[11px] text-[#54656f] dark:text-[#8696a0] leading-relaxed">
                          Esta conversa ainda não possui mensagens armazenadas no histórico local. Responda no campo abaixo para enviar a primeira mensagem.
                        </p>
                      </div>
                    </div>
                  </div>
                );
              }
              
              return (
                <>
                  {/* Banner de Auditoria de Origem RAG (Conversa Real Localizada + Atalho p/ Voltar) */}
                  {ragOriginJumpBanner && (
                    <div className="sticky top-2 z-30 mx-2 sm:mx-4 my-2 p-3 bg-slate-900/95 text-slate-100 backdrop-blur-md rounded-2xl shadow-xl border border-cyan-500/40 flex flex-wrap items-center justify-between gap-2.5 animate-in fade-in slide-in-from-top-2 duration-200">
                      <div className="flex items-center gap-2.5 min-w-0 flex-1">
                        <div className="w-8 h-8 rounded-xl bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 flex items-center justify-center shrink-0">
                          <BookOpen size={15} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-[10.5px] font-extrabold uppercase tracking-wider text-cyan-300">
                            📍 Conversa Original de Onde o Banco RAG Coletou o Dado • Atendente: {ragOriginJumpBanner.origin.operator_name || 'Humano'}
                          </p>
                          {ragOriginJumpBanner.origin.human_answer_excerpt && (
                            <p className="text-xs text-slate-200 truncate">
                              “{ragOriginJumpBanner.origin.human_answer_excerpt}”
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            highlightAndScrollToMessageElement(
                              ragOriginJumpBanner.origin.message_id,
                              ragOriginJumpBanner.origin.human_answer_excerpt
                            )
                          }
                          className="px-2.5 py-1.5 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <History size={12} /> Destacar Mensagem
                        </button>
                        {(ragOriginJumpBanner.returnConversationId || ragOriginJumpBanner.returnContactId) && (
                          <button
                            type="button"
                            onClick={handleReturnToAuditedConversation}
                            className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer"
                          >
                            <Undo2 size={12} /> Voltar p/ {ragOriginJumpBanner.returnContactName || 'Conversa Auditada'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setRagOriginJumpBanner(null)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
                          title="Fechar aviso"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Banner do Modo de Seleção RAG (Floating Top Banner) */}
                  {isRagSelectionMode && (
                    <div className="sticky top-2 z-40 mx-2 sm:mx-4 my-2 p-3.5 bg-gradient-to-r from-purple-900/95 via-indigo-900/95 to-purple-900/95 text-white rounded-2xl shadow-xl border border-purple-400/40 backdrop-blur-xl flex flex-col sm:flex-row items-center justify-between gap-3 animate-in slide-in-from-top-4 duration-300">
                      <div className="flex items-center gap-3 w-full sm:w-auto">
                        <div className="w-9 h-9 rounded-xl bg-purple-500/30 border border-purple-400/40 flex items-center justify-center text-purple-300 shrink-0 shadow-inner animate-pulse">
                          <BrainCircuit size={20} />
                        </div>
                        <div className="text-left flex-1">
                          <p className="text-xs font-black tracking-wide flex items-center gap-2">
                            <span>🎯 Modo de Treinamento RAG</span>
                            <span className="text-[10px] bg-purple-500/40 border border-purple-300/30 px-2 py-0.5 rounded-md uppercase font-bold">Passo 2 de 2</span>
                          </p>
                          <p className="text-[11px] text-purple-200/90 leading-tight mt-0.5">
                            Clique na mensagem de <strong>Resposta</strong> no chat para formar o par Q&A ou salve apenas a pergunta como conhecimento avulso.
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 w-full sm:w-auto justify-end shrink-0">
                        <button
                          type="button"
                          onClick={handleSaveStandaloneKnowledge}
                          className="px-3.5 py-2 bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold rounded-xl transition-all shadow-md active:scale-95 flex items-center gap-1.5 cursor-pointer min-h-[40px]"
                        >
                          <FileText size={14} />
                          Salvar Conhecimento Avulso
                        </button>
                        <button
                          type="button"
                          onClick={handleCancelRagSelection}
                          className="px-3.5 py-2 bg-black/40 hover:bg-black/60 text-purple-200 hover:text-white text-xs font-bold rounded-xl transition-all active:scale-95 flex items-center gap-1 cursor-pointer min-h-[40px]"
                        >
                          <X size={14} />
                          Cancelar
                        </button>
                      </div>
                    </div>
                  )}



                  {dedupedMsgs.map((msg, index, arr) => {
                    const isMe = msg.sender === 'human' || msg.sender === 'bot';
                    
                    let showDateSeparator = false;
                    let dateSeparatorText = '';
                    
                    if (index === 0) {
                       showDateSeparator = true;
                    } else {
                       const prevMsg = arr[index - 1];
                       const currentDay = format(new Date(msg.timestamp), 'yyyy-MM-dd');
                       const prevDay = format(new Date(prevMsg.timestamp), 'yyyy-MM-dd');
                       if (currentDay !== prevDay) {
                          showDateSeparator = true;
                       }
                    }
                    
                    if (showDateSeparator) {
                       const date = new Date(msg.timestamp);
                       const daysOfWeek = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
                       if (isToday(date)) dateSeparatorText = 'HOJE';
                       else if (isYesterday(date)) dateSeparatorText = 'ONTEM';
                       else dateSeparatorText = `${daysOfWeek[date.getDay()]}, ${format(date, "dd/MM/yyyy")}`;
                    }
                    
                    return (
                      <MessageBubble 
                        key={msg.id}
                        msg={msg}
                        index={index}
                        totalMessages={arr.length}
                        activeChat={activeChat}
                        activeMsgDropdown={activeMsgDropdown}
                        setActiveMsgDropdown={setActiveMsgDropdown}
                        setReplyMessage={setReplyMessage}
                        textareaRef={textareaRef}
                        handleAiReplySuggestion={handleAiReplySuggestion}
                        setMessageToForward={setMessageToForward}
                        setEditingMessage={setEditingMessage}
                        setMessageToDelete={setMessageToDelete}
                        setFullscreenImage={setFullscreenImage}
                        handleTranscribeAudio={handleTranscribeAudio}
                        transcribingIds={transcribingIds}
                        handleAnalyzeImage={handleAnalyzeImage}
                        analyzingImageIds={analyzingImageIds}
                        handleOpenVCardContact={handleOpenVCardContact}
                        renderMessageText={renderMessageText}
                        showDateSeparator={showDateSeparator}
                        dateSeparatorText={dateSeparatorText}
                        onAlterarRaciocinio={handleOpenAlterarRaciocinio}
                        onInspectRagReference={handleOpenRagReferenceInspector}
                        onJumpToRagOriginConversation={(orig, auditedMsg) =>
                          handleJumpToRagOriginConversation(orig, {
                            returnContactId: activeChat?.id || null,
                            returnConversationId: activeChat?.conv_id || null,
                            returnInstanceId: activeChat?.instance_id || null,
                            returnContactName:
                              activeChat?.custom_name ||
                              activeChat?.name ||
                              activeChat?.push_name ||
                              activeChat?.phone ||
                              'Conversa Auditada',
                            returnMessageId: auditedMsg?.id || null
                          })
                        }
                        ticketMode={ticketMode}
                        messageFilter={messageFilter}
                        setMessageFilter={handleToggleMessageFilter}
                        onStartAddToRag={handleStartAddToRag}
                        isRagSelectionMode={isRagSelectionMode}
                        isRagSelectedQuestion={ragQuestionMsg?.id === msg.id}
                        onSelectRagAnswer={handleSelectRagAnswer}
                      />
                    );
                  })}
                </>
              );
            })()}
            <div ref={messagesEndRef} />
          </div>
          )}

          {/* Botão de Rolar para Baixo Premium */}
          {showScrollButton && (
            <button
               onClick={() => scrollToBottom('smooth')}
               className="absolute right-6 bottom-[85px] z-50 w-11 h-11 bg-white/80 dark:bg-[#202c33]/80 backdrop-blur-md rounded-full flex items-center justify-center text-[#54656f] dark:text-[#aebac1] shadow-[0_4px_12px_rgba(0,0,0,0.15)] dark:shadow-[0_4px_12px_rgba(0,0,0,0.4)] border border-white/50 dark:border-white/5 hover:bg-white dark:hover:bg-[#202c33] hover:text-[#00a884] dark:hover:text-[#00a884] transition-all hover:scale-105 active:scale-95 animate-in fade-in slide-in-from-bottom-5 duration-300"
               title="Ir para o fim da conversa"
               aria-label="Ir para o fim da conversa"
            >
               <ChevronDown size={24} />
               {activeChat?.unread > 0 && (
                 <span className="absolute top-0 right-0 w-3 h-3 bg-[#00a884] rounded-full border-2 border-white dark:border-[#202c33]"></span>
               )}
            </button>
          )}

          {/* Input Area */}
          <div className="flex flex-col shrink-0 z-10 w-full bg-[#f0f2f5] dark:bg-[#202c33] shadow-sm border-t border-[#d1d7db] dark:border-[#222d34] relative">
            {audioState === 'recording' ? (
              <div className="min-h-[85px] w-full flex items-center px-6 py-4 gap-4 bg-gradient-to-r from-gray-50/90 to-white/90 dark:from-[#111b21]/95 dark:to-[#202c33]/95 backdrop-blur-xl border-t border-white/20 dark:border-white/5 animate-in slide-in-from-bottom duration-300">
                {/* Botão de Cancelar Gravação e Descartar */}
                <button 
                  type="button"
                  onClick={handleCancelRecording}
                  className="w-11 h-11 flex items-center justify-center text-gray-500 dark:text-gray-400 hover:text-red-500 dark:hover:text-red-400 bg-black/5 dark:bg-white/5 hover:bg-red-50 dark:hover:bg-red-950/20 rounded-full transition-all duration-300 active:scale-90 hover:scale-110 shrink-0 border border-black/5 dark:border-white/5 hover:border-red-200 dark:hover:border-red-900/50 shadow-sm"
                  title="Cancelar Gravação e Descartar"
                >
                  <Trash2 size={20} className="transition-transform duration-300 hover:rotate-12" />
                </button>

                {/* Área do Gravador Ativo */}
                <div className={cn(
                  "flex-1 flex items-center rounded-2xl px-5 py-3 border transition-all duration-500 shadow-inner gap-4 min-w-0 bg-white/50 dark:bg-white/5 backdrop-blur-md",
                  isRecordingPaused 
                    ? "border-gray-300/30 dark:border-gray-700/30 shadow-none" 
                    : "border-red-500/20 dark:border-red-500/10"
                )}>
                  {/* Indicador de Status Gravação / Pausado */}
                  <div className="relative flex items-center justify-center shrink-0">
                    {isRecordingPaused ? (
                      <span className="relative inline-flex rounded-full h-3 w-3 bg-gray-400 dark:bg-gray-500" />
                    ) : (
                      <>
                        <span className="animate-ping absolute inline-flex h-3.5 w-3.5 rounded-full bg-red-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-3 w-3 bg-red-500"></span>
                      </>
                    )}
                  </div>
                  
                  <span className={cn(
                    "text-xs font-bold uppercase tracking-widest shrink-0 select-none hidden md:inline transition-colors duration-300",
                    isRecordingPaused 
                      ? "text-gray-400 dark:text-gray-500" 
                      : "text-red-500 dark:text-red-400"
                  )}>
                    {isRecordingPaused ? "Gravação Pausada" : "Gravando Áudio"}
                  </span>
                  
                  {/* Onda sonora visual de 14 barras com delays e alturas variadas */}
                  <div className="flex-1 flex items-center justify-center gap-1.5 px-3 overflow-hidden h-7">
                    {[
                      { h: 'h-3', delay: '0.1s', dur: '0.8s' },
                      { h: 'h-5', delay: '0.2s', dur: '0.6s' },
                      { h: 'h-2', delay: '0.3s', dur: '1s' },
                      { h: 'h-6', delay: '0.4s', dur: '0.7s' },
                      { h: 'h-4', delay: '0.15s', dur: '0.5s' },
                      { h: 'h-7', delay: '0.5s', dur: '0.9s' },
                      { h: 'h-3', delay: '0.25s', dur: '0.6s' },
                      { h: 'h-5', delay: '0.6s', dur: '0.8s' },
                      { h: 'h-2', delay: '0.35s', dur: '1.1s' },
                      { h: 'h-6', delay: '0.7s', dur: '0.7s' },
                      { h: 'h-4', delay: '0.45s', dur: '0.6s' },
                      { h: 'h-7', delay: '0.8s', dur: '0.9s' },
                      { h: 'h-3', delay: '0.55s', dur: '0.8s' },
                      { h: 'h-5', delay: '0.9s', dur: '0.7s' }
                    ].map((bar, index) => (
                      <div
                        key={index}
                        className={cn(
                          "w-0.75 rounded-full transition-all duration-500",
                          bar.h,
                          isRecordingPaused
                            ? "bg-gray-300 dark:bg-gray-600 scale-y-75"
                            : "bg-gradient-to-t from-red-500 via-pink-500 to-rose-500 animate-bounce"
                        )}
                        style={!isRecordingPaused ? {
                          animationDelay: bar.delay,
                          animationDuration: bar.dur
                        } : undefined}
                      />
                    ))}
                  </div>

                  {/* Cronômetro */}
                  <span className={cn(
                    "font-mono text-sm font-black select-none shrink-0 transition-colors duration-300",
                    isRecordingPaused 
                      ? "text-gray-400 dark:text-gray-500" 
                      : "text-red-500 dark:text-red-400"
                  )}>
                    {formatAudioTime(recordingTime)}
                  </span>
                </div>

                {/* Botão de Pausar / Retomar Gravação */}
                <button 
                  type="button"
                  onClick={isRecordingPaused ? handleResumeRecording : handlePauseRecording}
                  className={cn(
                    "w-11 h-11 flex items-center justify-center rounded-full shadow-md transition-all duration-300 hover:scale-105 active:scale-95 shrink-0 border border-white/20 dark:border-white/5",
                    isRecordingPaused
                      ? "bg-emerald-500 hover:bg-emerald-600 text-white shadow-emerald-500/20"
                      : "bg-gray-200 hover:bg-gray-300 text-gray-700 dark:bg-white/10 dark:hover:bg-white/15 dark:text-gray-200"
                  )}
                  title={isRecordingPaused ? "Retomar Gravação" : "Pausar Gravação"}
                >
                  {isRecordingPaused ? (
                    <Play size={18} className="translate-x-0.5" fill="currentColor" />
                  ) : (
                    <Pause size={18} fill="currentColor" />
                  )}
                </button>

                {/* Botão de Finalizar Gravação */}
                <button 
                  type="button"
                  onClick={handleStopRecording}
                  className="w-11 h-11 flex items-center justify-center bg-red-500 text-white rounded-full shadow-lg shadow-red-500/25 hover:bg-red-600 transition-all hover:scale-105 active:scale-95 shrink-0 border border-white/20 dark:border-white/5 animate-in zoom-in duration-300"
                  title="Concluir Gravação e Revisar"
                >
                  <StopCircle size={20} className={cn("transition-transform duration-300", !isRecordingPaused && "animate-pulse")} />
                </button>
              </div>
            ) : audioState === 'reviewing' ? (
              <div className="min-h-[85px] w-full flex items-center px-6 py-4 gap-4 bg-gradient-to-r from-gray-50/90 to-white/90 dark:from-[#111b21]/95 dark:to-[#202c33]/95 backdrop-blur-xl border-t border-white/20 dark:border-white/5 animate-in slide-in-from-bottom duration-300">
                {/* Elemento de Áudio oculto para o Preview */}
                {recordedAudioUrl && (
                  <audio 
                    ref={reviewAudioRef}
                    src={recordedAudioUrl}
                    onTimeUpdate={handleAudioTimeUpdate}
                    onLoadedMetadata={handleAudioMetadata}
                    onEnded={handleAudioEnded}
                    className="hidden"
                  />
                )}

                {/* Botão de Descartar Áudio (Lixeira) */}
                <button 
                  type="button"
                  onClick={handleDiscardAudio}
                  className="w-11 h-11 flex items-center justify-center text-gray-500 dark:text-gray-400 hover:text-red-500 dark:hover:text-red-400 bg-black/5 dark:bg-white/5 hover:bg-red-50 dark:hover:bg-red-950/20 rounded-full transition-all duration-300 active:scale-90 hover:scale-110 shrink-0 border border-black/5 dark:border-white/5 hover:border-red-200 dark:hover:border-red-900/50 shadow-sm"
                  title="Descartar Gravação"
                >
                  <Trash2 size={20} className="transition-transform duration-300 hover:rotate-12" />
                </button>

                {/* Área do Player de Áudio Premium Glassmorphic */}
                <div className="flex-1 flex items-center bg-white/60 dark:bg-white/5 backdrop-blur-md rounded-2xl px-5 py-2.5 border border-emerald-500/10 dark:border-emerald-500/5 shadow-inner gap-4 min-w-0">
                  {/* Play / Pause */}
                  <button
                    type="button"
                    onClick={togglePlayAudio}
                    className="w-10 h-10 rounded-full flex items-center justify-center bg-emerald-500 hover:bg-emerald-600 text-white shadow-md shadow-emerald-500/25 hover:scale-105 active:scale-95 transition-all duration-300 shrink-0"
                    title={audioPlaying ? "Pausar" : "Ouvir Gravação"}
                  >
                    {audioPlaying ? (
                      <Pause size={16} fill="currentColor" />
                    ) : (
                      <Play size={16} className="translate-x-0.5" fill="currentColor" />
                    )}
                  </button>

                  <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 uppercase tracking-widest shrink-0 select-none hidden md:inline">
                    Revisar
                  </span>

                  {/* Acelerador de Velocidade (Pílula Glassmorphic) */}
                  <button
                    type="button"
                    onClick={changePlaybackRate}
                    className="px-2.5 py-1 rounded-full text-xs font-black bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/15 text-gray-700 dark:text-gray-200 hover:scale-105 active:scale-95 transition-all duration-300 shrink-0 border border-black/5 dark:border-white/5 select-none font-mono min-w-[45px] text-center"
                    title="Alterar Velocidade de Reprodução"
                  >
                    {playbackRate}x
                  </button>

                  {/* Timeline estilizada */}
                  <div className="flex-1 flex items-center relative group min-w-[60px] h-4">
                    <input 
                      type="range"
                      min={0}
                      max={audioDuration || 100}
                      step={0.01}
                      value={audioCurrentTime}
                      onChange={handleAudioSeek}
                      className="w-full h-1 bg-gray-200 dark:bg-gray-700 rounded-lg appearance-none cursor-pointer accent-emerald-500 dark:accent-emerald-500 outline-none transition-all duration-300 group-hover:h-1.5 focus:ring-1 focus:ring-emerald-500/35"
                    />
                  </div>

                  {/* Tempos do player */}
                  <div className="font-mono text-xs font-bold text-gray-500 dark:text-gray-400 shrink-0 select-none whitespace-nowrap bg-black/5 dark:bg-white/5 px-2.5 py-1 rounded-lg border border-black/5 dark:border-white/5">
                    {formatAudioTime(audioCurrentTime)} <span className="opacity-30 mx-0.5">/</span> {formatAudioTime(audioDuration)}
                  </div>
                </div>

                {/* Botão de Enviar Áudio Gravado */}
                <button 
                  type="button"
                  onClick={handleSendRecordedAudio}
                  className="w-11 h-11 flex items-center justify-center bg-gradient-to-tr from-emerald-500 to-teal-500 hover:from-emerald-600 hover:to-teal-600 text-white rounded-full shadow-lg shadow-emerald-500/25 transition-all hover:scale-105 active:scale-95 shrink-0 border border-white/20 dark:border-white/5 animate-in zoom-in duration-300 hover:rotate-2"
                  title="Enviar Áudio"
                >
                  <Send size={16} className="translate-x-0.5" />
                </button>
              </div>
            ) : (
              <>
                {/* Reply Preview Box */}
                {replyMessage && (
                  <div className="flex items-start bg-black/5 dark:bg-black/20 p-3 relative animate-in fade-in slide-in-from-bottom-2 duration-300 rounded-t-xl mx-2 mt-2 group/replybox border border-black/5 dark:border-white/5">
                    <div className="w-1.5 h-full absolute left-0 top-0 bottom-0 bg-[#00a884] rounded-l-xl"></div>
                    <div className="flex flex-col ml-3 flex-1 pr-8">
                      <span className="text-[12px] font-bold text-[#00a884] mb-0.5">{replyMessage.sender === 'human' || replyMessage.sender === 'me' ? 'Você' : getContactDisplayName(activeChat?.custom_name || activeChat?.name, activeChat?.push_name, activeChat?.phone)}</span>
                      <span className="text-[13px] text-[#54656f] dark:text-[#aebac1] line-clamp-2 leading-relaxed">{replyMessage.text}</span>
                    </div>
                    <button 
                      type="button" 
                      onClick={() => setReplyMessage(null)} 
                      className="absolute right-3 top-3 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors bg-white/50 dark:bg-black/20 p-1.5 rounded-full shadow-sm hover:scale-105"
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}

                {/* Banner de Erro no Envio com Restauração Instantânea e Diagnóstico Avançado */}
                {sendErrorBanner && sendErrorBanner.contactId === activeChatId && (
                  <div className="flex flex-col gap-2 bg-rose-500/10 dark:bg-rose-950/40 border border-rose-500/30 rounded-xl p-3 mx-2 mt-2 shadow-sm backdrop-blur-md animate-in fade-in slide-in-from-bottom-2 duration-300 relative z-20">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="w-8 h-8 rounded-xl bg-rose-500/20 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                          <AlertCircle size={18} className="animate-pulse" />
                        </div>
                        <div className="flex flex-col min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-bold text-rose-700 dark:text-rose-300">
                              {sendErrorBanner.diagnostic?.code === 'TIMEOUT' 
                                ? 'Tempo Limite Esgotado' 
                                : sendErrorBanner.diagnostic?.code === 'NETWORK_ERROR'
                                ? 'Servidor Inacessível'
                                : sendErrorBanner.diagnostic?.code === 'INSTANCE_DISCONNECTED'
                                ? 'WhatsApp Desconectado'
                                : 'Falha no Envio da Mensagem'}
                            </span>
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/20">
                              Texto restaurado no campo
                            </span>
                            {sendErrorBanner.diagnostic?.durationMs > 0 && (
                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-500/10 text-slate-600 dark:text-slate-300">
                                {(sendErrorBanner.diagnostic.durationMs / 1000).toFixed(1)}s
                              </span>
                            )}
                          </div>
                          <span className="text-[11px] text-rose-600/90 dark:text-rose-300/80 truncate mt-0.5">
                            {sendErrorBanner.error || 'Falha de comunicação com o WhatsApp. Verifique sua conexão e tente novamente.'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {sendErrorBanner.diagnostic && (
                          <button
                            type="button"
                            onClick={() => setShowSendDiagnosticModal(true)}
                            className="px-2.5 py-1.5 bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-semibold flex items-center gap-1 shadow-sm transition-all cursor-pointer"
                            title="Ver detalhes técnicos do erro"
                          >
                            <Info size={13} />
                            <span>Diagnóstico</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.preventDefault();
                            if (!isSendingRef.current) {
                              handleSendHuman(e);
                            }
                          }}
                          disabled={isSendingMessage}
                          className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 active:bg-rose-800 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all hover:scale-105 active:scale-95 disabled:opacity-50 cursor-pointer"
                          title="Tentar enviar novamente"
                        >
                          <RefreshCw size={13} className={isSendingMessage ? "animate-spin" : ""} />
                          <span>Tentar novamente</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSendViaOutboxDirect(sendErrorBanner.text)}
                          disabled={isSendingViaOutboxFallback}
                          className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1 shadow-sm transition-all cursor-pointer"
                          title="Grava a mensagem na fila do banco Supabase para envio automático pelo servidor"
                        >
                          <Database size={13} />
                          <span>Fila do Banco</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setSendErrorBanner(null)}
                          className="p-1.5 text-rose-500 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-200 hover:bg-rose-500/10 rounded-xl transition-colors cursor-pointer"
                          title="Dispensar aviso"
                        >
                          <X size={15} />
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Modal de Diagnóstico Técnico de Falha de Envio */}
                {showSendDiagnosticModal && sendErrorBanner && (
                  <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
                    <div className="bg-white dark:bg-[#111b21] border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-lg w-full shadow-2xl space-y-4">
                      <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
                        <div className="flex items-center gap-2">
                          <Activity size={20} className="text-amber-500" />
                          <h3 className="text-base font-bold text-slate-800 dark:text-slate-100">
                            Diagnóstico Técnico de Envio
                          </h3>
                        </div>
                        <button
                          onClick={() => setShowSendDiagnosticModal(false)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <X size={18} />
                        </button>
                      </div>

                      <div className="space-y-3 text-xs">
                        <div className="bg-slate-50 dark:bg-slate-900/60 p-3 rounded-xl border border-slate-200/60 dark:border-slate-800/80 space-y-2">
                          <div className="flex justify-between">
                            <span className="text-slate-500 dark:text-slate-400 font-medium">Instância:</span>
                            <span className="font-semibold text-slate-700 dark:text-slate-200">{sendErrorBanner.instanceName || 'Não definida'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-slate-500 dark:text-slate-400 font-medium">Classificação:</span>
                            <span className="font-bold text-amber-600 dark:text-amber-400">
                              {sendErrorBanner.diagnostic?.code || 'UNKNOWN'}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-slate-500 dark:text-slate-400 font-medium">Tempo de Resposta:</span>
                            <span className="font-mono text-slate-700 dark:text-slate-200">
                              {sendErrorBanner.diagnostic?.durationMs ? `${sendErrorBanner.diagnostic.durationMs}ms` : 'N/A'}
                            </span>
                          </div>
                          {sendErrorBanner.diagnostic?.status && (
                            <div className="flex justify-between">
                              <span className="text-slate-500 dark:text-slate-400 font-medium">Status HTTP:</span>
                              <span className="font-mono text-slate-700 dark:text-slate-200">{sendErrorBanner.diagnostic.status}</span>
                            </div>
                          )}
                          <div className="flex flex-col gap-1 pt-1 border-t border-slate-200 dark:border-slate-800">
                            <span className="text-slate-500 dark:text-slate-400 font-medium">Endpoint:</span>
                            <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 break-all bg-slate-100 dark:bg-slate-800/70 p-1.5 rounded">
                              {sendErrorBanner.diagnostic?.url || 'N/A'}
                            </span>
                          </div>
                        </div>

                        <div className="bg-amber-500/10 border border-amber-500/20 p-3 rounded-xl text-amber-800 dark:text-amber-300 space-y-1">
                          <p className="font-bold">Causa Provável e Ação Recomendada:</p>
                          <p className="text-[11px] leading-relaxed">
                            {sendErrorBanner.diagnostic?.code === 'TIMEOUT' &&
                              'O servidor Baileys levou mais de 12 segundos para processar a requisição. Isso costuma ocorrer quando várias instâncias de WhatsApp estão conectando simultaneamente ou há alto processamento no servidor Node.js. Você pode enviar via "Fila do Banco" para garantir entrega assíncrona.'}
                            {sendErrorBanner.diagnostic?.code === 'NETWORK_ERROR' &&
                              'Não foi possível estabelecer contato com a VPS ou o endereço do motor Baileys. Verifique se a sua conexão com a internet está ativa e se o servidor de produção no Coolify está online.'}
                            {sendErrorBanner.diagnostic?.code === 'INSTANCE_DISCONNECTED' &&
                              'O WhatsApp deste chip está desconectado ou teve a sessão fechada pelo aparelho celular. Abra o painel lateral de instâncias e conecte o QR Code novamente.'}
                            {(!sendErrorBanner.diagnostic?.code || sendErrorBanner.diagnostic?.code === 'UNKNOWN' || sendErrorBanner.diagnostic?.code === 'SERVER_ERROR') &&
                              (sendErrorBanner.error || 'Verifique se a sessão do WhatsApp está conectada e tente reenviar.')}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                        <button
                          type="button"
                          onClick={() => {
                            setShowSendDiagnosticModal(false);
                            handleSendViaOutboxDirect(sendErrorBanner.text);
                          }}
                          className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Database size={14} />
                          <span>Enviar via Fila do Banco</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowSendDiagnosticModal(false)}
                          className="px-4 py-2 bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-semibold cursor-pointer"
                        >
                          Fechar
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                
                {/* AI Processing State Box */}
                {isGeminiProcessing && (
                  <div className="flex items-center gap-3 bg-gradient-to-r from-[#00a884]/10 to-teal-500/10 p-3 mx-2 mt-2 rounded-xl border border-[#00a884]/20 animate-in fade-in slide-in-from-bottom-2 duration-300 relative z-10 shadow-sm backdrop-blur-md">
                    <Sparkles size={16} className="text-[#00a884] animate-pulse" />
                    <span className="text-[12px] text-[#111b21] dark:text-[#e9edef] font-medium">A IA está processando sua sugestão de resposta...</span>
                  </div>
                )}
                
                {/* AI Suggestions Box */}
                {aiSuggestionsList.length > 0 && !isGeminiProcessing && (
                  <div className="flex flex-col gap-2 bg-gradient-to-r from-[#00a884]/10 to-teal-500/10 p-3 mx-2 mt-2 rounded-xl border border-[#00a884]/20 animate-in fade-in slide-in-from-bottom-2 duration-300 relative z-10 shadow-sm backdrop-blur-md">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#00a884] uppercase tracking-wide">
                        <Sparkles size={12} className="animate-pulse" /> Escolha uma sugestão da IA:
                      </div>
                      <button onClick={() => setAiSuggestionsList([])} className="text-[#54656f] hover:text-red-500 transition-colors bg-white/50 dark:bg-black/20 p-1 rounded-full"><X size={14}/></button>
                    </div>
                    <div className="flex gap-2 overflow-x-auto custom-scrollbar pb-1">
                      {aiSuggestionsList.map((suggestion, idx) => (
                        <button 
                          key={idx}
                          type="button"
                          onClick={() => {
                            setInputText(suggestion);
                            setAiSuggestionsList([]);
                            setTimeout(() => textareaRef.current?.focus(), 100);
                          }}
                          className="shrink-0 max-w-[280px] bg-white dark:bg-[#2a3942] hover:bg-[#f0f2f5] dark:hover:bg-[#202c33] border border-[#00a884]/30 text-left px-3 py-2 rounded-lg shadow-sm transition-all hover:scale-[1.02] active:scale-95 flex flex-col group"
                        >
                          <span className="text-[12px] text-[#111b21] dark:text-[#e9edef] line-clamp-3 leading-relaxed">"{suggestion}"</span>
                          <span className="text-[10px] text-[#00a884] font-medium mt-1.5 opacity-0 group-hover:opacity-100 transition-opacity">Usar esta →</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                
                {/* Offline Banner Above Input */}
                {resolvedInstanceUuid && instancesStatus[resolvedInstanceUuid] && 
                 instancesStatus[resolvedInstanceUuid] !== 'connected' && 
                 instancesStatus[resolvedInstanceUuid] !== 'connected_local' && (
                  instancesStatus[resolvedInstanceUuid] === 'connecting' ? (
                    <div className="bg-yellow-50/90 dark:bg-[#251f11]/90 backdrop-blur-md border-t border-yellow-200 dark:border-yellow-900/50 p-2.5 flex items-center justify-between z-20 shadow-inner">
                      <div className="flex items-center gap-2.5 text-yellow-600 dark:text-[#f3cd82] mr-2">
                        <div className="bg-yellow-500/10 p-1.5 rounded-lg border border-yellow-500/20">
                          <Loader2 size={16} className="animate-spin text-yellow-500" />
                        </div>
                        <span className="text-[12px] font-medium tracking-wide">
                          A conexão da instância "{chatInstanceNameResolved}" está sendo restabelecida automaticamente em segundo plano.
                        </span>
                      </div>
                      <button 
                        type="button"
                        onClick={() => useChatStore.getState().openQRModal(resolvedInstanceUuid)}
                        className="bg-yellow-600 hover:bg-yellow-700 text-white px-4 py-1.5 rounded-lg text-[11px] font-bold uppercase shadow-sm transition-all hover:scale-105 active:scale-95 flex items-center gap-1.5 shrink-0"
                      >
                        <Power size={14} />
                        Reconectar
                      </button>
                    </div>
                  ) : (
                    <div className="bg-red-50/90 dark:bg-[#2a1314]/90 backdrop-blur-md border-t border-red-200 dark:border-red-900/50 p-2.5 flex items-center justify-between z-20 shadow-inner">
                      <div className="flex items-center gap-2.5 text-red-600 dark:text-[#f48686]">
                        <div className="bg-red-500/10 p-1.5 rounded-lg border border-red-500/20">
                          <ShieldAlert size={16} className="animate-pulse" />
                        </div>
                        <span className="text-[12px] font-medium tracking-wide">
                          Instância "{chatInstanceNameResolved}" offline. Conecte-a para enviar mensagens.
                        </span>
                      </div>
                      <button 
                        type="button"
                        onClick={() => useChatStore.getState().openQRModal(resolvedInstanceUuid)}
                        className="bg-red-500 hover:bg-red-600 text-white px-4 py-1.5 rounded-lg text-[11px] font-bold uppercase shadow-sm transition-all hover:scale-105 active:scale-95 flex items-center gap-1.5"
                      >
                        <Power size={14} />
                        Reconectar
                      </button>
                    </div>
                  )
                )}
                
                {/* Alternador de Modo de Chat Premium (WhatsApp | Anotação CRM | Conversar com IA | Agendar) */}
                {activeChat && (
                  <div className="flex items-center justify-between gap-2 px-3 sm:px-5 py-2.5 border-t border-slate-200/80 dark:border-slate-700/70 bg-slate-100/90 dark:bg-[#111b21] backdrop-blur-xl select-none shrink-0 min-w-0">
                    <div className="flex items-center flex-nowrap overflow-x-auto scrollbar-hide max-w-full min-w-0 bg-slate-200/80 dark:bg-[#192231] p-1 sm:p-1.5 rounded-2xl gap-1 sm:gap-1.5 border border-slate-300/70 dark:border-slate-600/70 shadow-inner">
                      <button
                        type="button"
                        onClick={() => {
                          setChatMode('chat');
                          setIsTaskMode(false);
                          setNotePreviewMode(false);
                        }}
                        className={cn(
                          "flex items-center gap-1.5 px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold transition-all active:scale-95 whitespace-nowrap shrink-0 cursor-pointer border",
                          chatMode === 'chat'
                            ? "bg-white dark:bg-[#243242] text-emerald-700 dark:text-emerald-300 border-emerald-500/35 shadow-sm scale-[1.02]"
                            : "bg-transparent border-transparent text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white hover:bg-white/70 dark:hover:bg-[#243046]"
                        )}
                      >
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" className="shrink-0 text-emerald-600 dark:text-emerald-400">
                          <path d="M12.004 2c-5.51 0-9.99 4.49-9.99 10 0 1.91.53 3.69 1.47 5.23L2.24 21.91c-.13.34-.04.73.23 1 .18.18.42.27.67.27.08 0 .17-.01.25-.03l4.89-1.25c1.47.8 3.12 1.25 4.88 1.25 5.51 0 9.99-4.49 9.99-10s-4.48-10-9.99-10zm.01 17.52c-1.63 0-3.17-.46-4.51-1.32-.15-.1-.34-.13-.51-.09l-3.08.79.82-3.08c.05-.18.01-.37-.1-.52-1.01-.1.44-2.48-1.51-4.09-1.51-1.61 0-3.15.46-4.51 1.32-.15.1-.34.13-.51.09l-3.08.79.82-3.08c.05-.18.01-.37-.1-.52-1.01-.1.44-2.48-1.51-4.09-1.51z" />
                        </svg>
                        <span>WhatsApp</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
                          setShowQuickReplies(false);
                          setChatMode('internal_note');
                        }}
                        title="Anotação privada da equipe interna CRM e checklists (100% invisível ao cliente e sem acionar a IA)"
                        className={cn(
                          "flex items-center gap-1.5 px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold transition-all active:scale-95 whitespace-nowrap shrink-0 cursor-pointer border",
                          chatMode === 'internal_note'
                            ? "bg-gradient-to-r from-amber-500 to-amber-600 text-white border-amber-300/50 shadow-md scale-[1.02]"
                            : "bg-transparent border-transparent text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white hover:bg-white/70 dark:hover:bg-[#243046]"
                        )}
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className={cn("shrink-0", chatMode === 'internal_note' ? "text-white" : "text-amber-600 dark:text-amber-400")}>
                          <path d="M12 20h9"></path>
                          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
                        </svg>
                        <span>Anotação CRM</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
                          setShowQuickReplies(false);
                          setIsTaskMode(false);
                          setNotePreviewMode(false);
                          setChatMode('ai_steering');
                          setTimeout(() => textareaRef.current?.focus(), 30);
                        }}
                        title="Conversar com a IA neste atendimento (orientar rota, informar item esgotado, lançar pedido ou ensinar regra)"
                        className={cn(
                          "flex items-center gap-1.5 px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold transition-all active:scale-95 whitespace-nowrap shrink-0 cursor-pointer border",
                          chatMode === 'ai_steering'
                            ? "bg-gradient-to-r from-violet-600 to-indigo-600 text-white border-violet-300/50 shadow-md scale-[1.02]"
                            : "bg-violet-500/10 dark:bg-violet-500/20 border-violet-400/35 text-violet-800 dark:text-violet-100 hover:text-violet-950 dark:hover:text-white hover:bg-violet-500/20 dark:hover:bg-violet-500/30"
                        )}
                      >
                        {isCrmCopilotThinking ? (
                          <Loader2 size={14} className={cn("shrink-0 animate-spin", chatMode === 'ai_steering' ? "text-white" : "text-violet-600 dark:text-violet-300")} />
                        ) : (
                          <Bot size={14} className={cn("shrink-0", chatMode === 'ai_steering' ? "text-white" : "text-violet-600 dark:text-violet-300")} />
                        )}
                        <span>Conversar com IA</span>
                        <Sparkles size={11} className={cn("shrink-0 -ml-0.5", chatMode === 'ai_steering' ? "text-violet-100 animate-pulse" : "text-violet-600 dark:text-violet-300")} />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setEditingScheduledMessage(null);
                          setIsScheduleMessageModalOpen(true);
                        }}
                        title="Agendar envio de mensagem (escolher dia, hora ou Horário Comercial)"
                        className={cn(
                          "flex items-center gap-1.5 px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl text-[11px] sm:text-xs font-bold transition-all active:scale-95 whitespace-nowrap shrink-0 cursor-pointer border",
                          isScheduleMessageModalOpen
                            ? "bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 border-[#00a884]/40 shadow-sm scale-[1.02]"
                            : "bg-transparent border-transparent text-slate-700 dark:text-slate-200 hover:text-emerald-700 dark:hover:text-emerald-300 hover:bg-white/70 dark:hover:bg-[#243046]"
                        )}
                      >
                        <CalendarClock size={14} className="shrink-0 text-[#00a884] dark:text-emerald-400" />
                        <span>Agendar</span>
                      </button>
                    </div>

                    {activeChat && isCurrentBoxVoipReady && (
                      <button
                        type="button"
                        onClick={() => useWaCallsStore.getState().setIsOpenWidget(!isOpenWidget)}
                        className={cn(
                          "flex items-center justify-center p-2.5 rounded-xl transition-all duration-300 active:scale-95 border shrink-0",
                          isOpenWidget
                            ? "bg-[#00a884] text-white border-[#00a884] shadow-md shadow-emerald-500/20 scale-105"
                            : "bg-[#25d366]/10 border-[#25d366]/20 hover:bg-[#25d366]/25 text-[#00a884] hover:scale-105"
                        )}
                        title="Abrir/Fechar Discador VoIP"
                      >
                        <Phone size={14} className={cn("stroke-[2.5]", isOpenWidget && "animate-pulse")} />
                      </button>
                    )}
                  </div>
                )}
                
                {activeChat && tenantInfo?.id && chatMode === 'chat' && (
                  <ContactScheduledMessagesBar
                    tenantId={tenantInfo.id}
                    contactId={activeChat.id}
                    contactPhone={activeChat.phone}
                    onEditScheduled={(item) => {
                      setEditingScheduledMessage(item);
                      setIsScheduleMessageModalOpen(true);
                    }}
                    onOpenNewSchedule={() => {
                      setEditingScheduledMessage(null);
                      setIsScheduleMessageModalOpen(true);
                    }}
                  />
                )}

                <form 
                  onSubmit={activeChat ? handleSendHuman : handleSendDraftMessage} 
                  className={cn(
                    "min-h-[70px] flex px-3 sm:px-4 py-3 gap-3 relative shrink-0",
                    chatMode !== 'chat'
                      ? "flex-col items-stretch md:flex-row md:items-end md:gap-3"
                      : "flex-row items-end gap-3"
                  )}
                >



                  {chatMode === 'internal_note' && isTaskMode && (
                    <div className="absolute bottom-full left-0 right-0 mb-[-1px] p-6 bg-gradient-to-br from-white/95 to-white/98 dark:from-[#152026]/95 dark:to-[#182229]/98 backdrop-blur-2xl rounded-t-[32px] border-t border-x border-amber-500/25 shadow-[0_-16px_48px_rgba(245,158,11,0.12)] flex flex-col gap-5 animate-in slide-in-from-bottom-3 duration-300 z-40 max-h-[380px] overflow-y-auto scrollbar-thin select-none">
                      
                      {/* Cabeçalho da Gaveta */}
                      <div className="flex items-center justify-between border-b border-amber-500/15 pb-3">
                        <div className="flex items-center gap-2.5 text-amber-750 dark:text-amber-400 font-extrabold text-xs tracking-wider uppercase">
                          <ClipboardList size={16} className="text-amber-500 animate-pulse shrink-0" />
                          <span>Checklist & Agendamento CRM</span>
                          {checklistDraft.length > 0 && (
                            <span className="ml-2 px-2.5 py-0.5 bg-amber-500/10 text-amber-700 dark:text-amber-400 rounded-full font-mono text-[10px] font-black border border-amber-500/10 shadow-sm">
                              {checklistDraft.length} {checklistDraft.length === 1 ? 'item' : 'itens'}
                            </span>
                          )}
                        </div>
                        <button 
                          type="button"
                          onClick={() => setIsTaskMode(false)}
                          className="text-gray-400 hover:text-red-500 hover:bg-red-500/10 rounded-full transition-all p-1.5 hover:scale-105 active:scale-95 shrink-0"
                          title="Fechar Gaveta"
                        >
                          <X size={16} strokeWidth={2.5} />
                        </button>
                      </div>

                      {/* Grade de 2 Colunas */}
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                        
                        {/* Coluna da Esquerda: Checklist */}
                        <div className="lg:col-span-7 flex flex-col gap-3">
                          <div className="flex items-center justify-between select-none">
                            <label className="text-[10px] font-black uppercase tracking-widest text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
                              <span>📋</span> Itens do Checklist
                            </label>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  const raw = prompt("Cole aqui o texto com múltiplas linhas para gerar os itens do checklist:");
                                  if (raw) {
                                    const parsed = parseChecklistText(raw);
                                    if (parsed.length > 0) {
                                      const cleanDraft = checklistDraft.filter(i => i.trim() !== '');
                                      setChecklistDraft([...cleanDraft, ...parsed]);
                                    }
                                  }
                                }}
                                className="text-amber-700 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-300 text-[10px] font-black tracking-wider uppercase flex items-center gap-1.5 hover:underline transition-all hover:scale-105 active:scale-95 bg-amber-500/10 hover:bg-amber-500/15 border border-amber-500/15 rounded-full px-3 py-1 shrink-0 shadow-sm"
                                title="Colar ata de reunião ou lista de tarefas em lote"
                              >
                                <FileText size={11} strokeWidth={2.5} />
                                <span>Colar Múltiplos</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  setChecklistDraft([...checklistDraft, ""]);
                                  setTimeout(() => {
                                    const nextInput = document.getElementById(`checklist-item-${checklistDraft.length}`);
                                    if (nextInput) (nextInput as HTMLInputElement).focus();
                                  }, 50);
                                }}
                                className="text-amber-700 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-300 text-[10px] font-black tracking-wider uppercase flex items-center gap-1.5 hover:underline transition-all hover:scale-105 active:scale-95 bg-amber-500/10 hover:bg-amber-500/15 border border-amber-500/15 rounded-full px-3 py-1 shrink-0 shadow-sm"
                              >
                                <Plus size={11} strokeWidth={3} />
                                <span>Adicionar Item</span>
                              </button>
                            </div>
                          </div>

                          <div className="flex flex-col gap-2 max-h-[180px] overflow-y-auto pr-1 scrollbar-thin">
                            {checklistDraft.map((item, index) => (
                              <div key={index} className="flex items-center gap-2.5 animate-in slide-in-from-left-2 duration-250 group">
                                {/* Círculo de checkbox simulado */}
                                <div className="w-4 h-4 rounded-full border border-dashed border-amber-500/40 hover:border-amber-500/70 transition-colors flex items-center justify-center shrink-0 cursor-pointer" title="Pronto para marcar na conclusão">
                                  <div className="w-1.5 h-1.5 rounded-full bg-amber-500/0 group-hover:bg-amber-500/30 transition-all" />
                                </div>
                                <input
                                  id={`checklist-item-${index}`}
                                  type="text"
                                  value={item}
                                  onChange={(e) => {
                                    const next = [...checklistDraft];
                                    next[index] = e.target.value;
                                    setChecklistDraft(next);
                                  }}
                                  onPaste={(e) => {
                                    const pastedText = e.clipboardData.getData('text');
                                    if (pastedText && (pastedText.includes('\n') || pastedText.includes('\r'))) {
                                      e.preventDefault();
                                      const parsed = parseChecklistText(pastedText);
                                      if (parsed.length > 0) {
                                        const next = [...checklistDraft];
                                        if (!next[index] || next[index].trim() === '') {
                                          next.splice(index, 1, ...parsed);
                                        } else {
                                          next.splice(index + 1, 0, ...parsed);
                                        }
                                        const filtered = next.filter((str, i) => str.trim() !== '' || i === 0);
                                        setChecklistDraft(filtered.length > 0 ? filtered : [""]);
                                      }
                                    }
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      const next = [...checklistDraft];
                                      next.splice(index + 1, 0, "");
                                      setChecklistDraft(next);
                                      
                                      // Foca no novo input criado
                                      setTimeout(() => {
                                        const nextInput = document.getElementById(`checklist-item-${index + 1}`);
                                        if (nextInput) {
                                          (nextInput as HTMLInputElement).focus();
                                        }
                                      }, 50);
                                    } else if (e.key === 'Backspace' && e.currentTarget.value === '' && checklistDraft.length > 1) {
                                      e.preventDefault();
                                      const next = checklistDraft.filter((_, idx) => idx !== index);
                                      setChecklistDraft(next);
                                      
                                      // Foca no input anterior
                                      setTimeout(() => {
                                        const prevId = index > 0 ? index - 1 : 0;
                                        const prevInput = document.getElementById(`checklist-item-${prevId}`);
                                        if (prevInput) {
                                          (prevInput as HTMLInputElement).focus();
                                        }
                                      }, 50);
                                    }
                                  }}
                                  placeholder={`Item ${index + 1}`}
                                  className="flex-1 bg-gray-50/45 dark:bg-[#202c33]/45 border border-amber-500/15 rounded-xl px-3.5 py-2 text-xs text-[#111b21] dark:text-[#e9edef] focus:outline-none focus:border-amber-500/50 focus:ring-2 focus:ring-amber-500/10 transition-all font-medium placeholder:text-gray-400 dark:placeholder:text-gray-500 shadow-inner"
                                />
                                {checklistDraft.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const next = checklistDraft.filter((_, idx) => idx !== index);
                                      setChecklistDraft(next);
                                    }}
                                    className="text-gray-400 hover:text-red-500 transition-colors p-2 hover:bg-red-500/10 rounded-xl active:scale-95 shrink-0"
                                    title="Remover Item"
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* Coluna da Direita: Atribuição e Agendamento */}
                        <div className="lg:col-span-5 border-t lg:border-t-0 lg:border-l border-amber-500/15 pt-5 lg:pt-0 lg:pl-6 flex flex-col gap-4.5 justify-start">
                          
                          {/* Operador Responsável */}
                          <div className="flex flex-col gap-1.5">
                            <label className="text-[10px] font-black uppercase tracking-widest text-gray-500 dark:text-gray-400 flex items-center gap-1.5 select-none">
                              <UserCheck size={13} className="text-amber-500" />
                              <span>Operador Responsável</span>
                            </label>
                            <select
                              value={taskAssignedTo || ""}
                              onChange={(e) => setTaskAssignedTo(e.target.value || null)}
                              className="bg-gray-50/50 dark:bg-[#202c33]/50 border border-amber-500/20 rounded-xl px-3.5 py-2 text-xs text-[#111b21] dark:text-[#e9edef] focus:outline-none focus:border-amber-500/50 focus:ring-2 focus:ring-amber-500/10 transition-all cursor-pointer font-semibold shadow-inner"
                            >
                              <option value="">(Nenhum - Atribuir a todos)</option>
                              {agents.map((agent: any) => (
                                <option key={agent.id} value={agent.id}>
                                  {agent.full_name || agent.email}
                                </option>
                              ))}
                            </select>
                          </div>

                          {/* Switch de Agendar */}
                          <div className="flex flex-col gap-3">
                            <div className="flex items-center justify-between border-t border-dashed border-amber-500/10 pt-3 select-none">
                              <label 
                                onClick={() => setScheduleNote(!scheduleNote)}
                                className="text-[10px] font-black uppercase tracking-widest text-gray-500 dark:text-gray-400 flex items-center gap-1.5 cursor-pointer hover:text-amber-600 dark:hover:text-amber-400 transition-colors"
                              >
                                <CalendarClock size={13} className="text-amber-500" />
                                <span>Agendar na Agenda Interna</span>
                              </label>
                              <button
                                type="button"
                                onClick={() => setScheduleNote(!scheduleNote)}
                                className={cn(
                                  "relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none",
                                  scheduleNote ? "bg-amber-500" : "bg-gray-200 dark:bg-gray-700"
                                )}
                              >
                                <span
                                  className={cn(
                                    "pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out",
                                    scheduleNote ? "translate-x-5" : "translate-x-0"
                                  )}
                                />
                              </button>
                            </div>

                            {scheduleNote && (
                              <div className="flex flex-col gap-3.5 animate-in fade-in slide-in-from-top-2 duration-300 pb-1">
                                <div className="flex flex-col gap-1.5">
                                  <label className="text-[9px] font-black uppercase tracking-wider text-gray-400 dark:text-gray-500">
                                    Assunto do Lembrete
                                  </label>
                                  <input
                                    type="text"
                                    value={scheduleNoteTitle}
                                    onChange={(e) => setScheduleNoteTitle(e.target.value)}
                                    placeholder="Ex: Retorno de orçamento com cliente"
                                    className="bg-gray-50/50 dark:bg-[#202c33]/50 border border-amber-500/20 rounded-xl px-3 py-2 text-xs text-[#111b21] dark:text-[#e9edef] focus:outline-none focus:border-amber-500/50 focus:ring-2 focus:ring-amber-500/10 transition-all font-semibold shadow-inner placeholder:text-gray-400/70"
                                  />
                                </div>
                                
                                <div className="grid grid-cols-2 gap-3.5">
                                  <div className="flex flex-col gap-1.5">
                                    <label className="text-[9px] font-black uppercase tracking-wider text-gray-400 dark:text-gray-500 flex items-center gap-1">
                                      <Calendar size={10} />
                                      <span>Data</span>
                                    </label>
                                    <input
                                      type="date"
                                      value={scheduleNoteDate}
                                      onChange={(e) => setScheduleNoteDate(e.target.value)}
                                      className="bg-gray-50/50 dark:bg-[#202c33]/50 border border-amber-500/20 rounded-xl px-3 py-2 text-xs text-[#111b21] dark:text-[#e9edef] focus:outline-none focus:border-amber-500/50 focus:ring-2 focus:ring-amber-500/10 transition-all font-semibold cursor-pointer shadow-inner"
                                    />
                                  </div>
                                  <div className="flex flex-col gap-1.5">
                                    <label className="text-[9px] font-black uppercase tracking-wider text-gray-400 dark:text-gray-500 flex items-center gap-1">
                                      <Clock size={10} />
                                      <span>Hora</span>
                                    </label>
                                    <input
                                      type="time"
                                      value={scheduleNoteTime}
                                      onChange={(e) => setScheduleNoteTime(e.target.value)}
                                      className="bg-gray-50/50 dark:bg-[#202c33]/50 border border-amber-500/20 rounded-xl px-3 py-2 text-xs text-[#111b21] dark:text-[#e9edef] focus:outline-none focus:border-amber-500/50 focus:ring-2 focus:ring-amber-500/10 transition-all font-semibold cursor-pointer shadow-inner"
                                    />
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {chatMode === 'internal_note' ? (
                    /* Workspace de Anotação CRM Unificado & Glassmorphic */
                    <div className={cn(
                      "flex flex-1 flex-col items-stretch border transition-all duration-300 relative shadow-sm",
                      "p-4 bg-gradient-to-b from-amber-500/[0.025] via-amber-500/[0.015] to-amber-600/[0.05] dark:from-[#201811]/60 dark:via-[#19140f]/50 dark:to-[#241a10]/70 border-amber-500/25 dark:border-amber-500/20 focus-within:border-amber-500/50 dark:focus-within:border-amber-500/40 focus-within:ring-4 focus-within:ring-amber-500/10 shadow-[0_8px_32px_rgba(245,158,11,0.04)] gap-3",
                      isTaskMode ? "rounded-b-[28px] rounded-t-none border-t-transparent" : "rounded-[28px]"
                    )}>
                      {/* Barra Superior de Ferramentas CRM */}
                      <div className="w-full flex items-center justify-between border-b border-amber-500/15 dark:border-amber-500/20 pb-3 select-none flex-wrap gap-2">
                        {/* Botões de Formatação */}
                        <div className="flex items-center gap-1 flex-wrap overflow-x-auto scrollbar-hide py-0.5">
                          <button
                            type="button"
                            onClick={() => insertMarkdownTag('bold')}
                            className="p-1.5 rounded-xl hover:bg-amber-500/15 dark:hover:bg-amber-500/25 text-amber-700 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-300 transition-all hover:scale-105 active:scale-95 border border-transparent hover:border-amber-500/10 flex items-center justify-center shrink-0"
                            title="Negrito (**)"
                          >
                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"></path>
                              <path d="M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"></path>
                            </svg>
                          </button>
                          <button
                            type="button"
                            onClick={() => insertMarkdownTag('italic')}
                            className="p-1.5 rounded-xl hover:bg-amber-500/15 dark:hover:bg-amber-500/25 text-amber-700 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-300 transition-all hover:scale-105 active:scale-95 border border-transparent hover:border-amber-500/10 flex items-center justify-center shrink-0"
                            title="Itálico (*)"
                          >
                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                              <line x1="19" y1="4" x2="10" y2="4"></line>
                              <line x1="14" y1="20" x2="5" y2="20"></line>
                              <line x1="15" y1="4" x2="9" y2="20"></line>
                            </svg>
                          </button>
                          <button
                            type="button"
                            onClick={() => insertMarkdownTag('strikethrough')}
                            className="p-1.5 rounded-xl hover:bg-amber-500/15 dark:hover:bg-amber-500/25 text-amber-700 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-300 transition-all hover:scale-105 active:scale-95 border border-transparent hover:border-amber-500/10 flex items-center justify-center shrink-0"
                            title="Riscado (~~)"
                          >
                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                              <line x1="5" y1="12" x2="19" y2="12"></line>
                              <path d="M16 6C16 6 14.5 4 12 4C9.5 4 7 6 7 8C7 10 9 11.5 12 12C15 12.5 17 14 17 16C17 18 14.5 20 12 20C9.5 20 8 18 8 18"></path>
                            </svg>
                          </button>
                          <button
                            type="button"
                            onClick={() => insertMarkdownTag('code')}
                            className="p-1.5 rounded-xl hover:bg-amber-500/15 dark:hover:bg-amber-500/25 text-amber-700 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-300 transition-all hover:scale-105 active:scale-95 border border-transparent hover:border-amber-500/10 flex items-center justify-center shrink-0"
                            title="Bloco de Código (`)"
                          >
                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                              <polyline points="16 18 22 12 16 6"></polyline>
                              <polyline points="8 6 2 12 8 18"></polyline>
                            </svg>
                          </button>
                          <button
                            type="button"
                            onClick={() => insertMarkdownTag('bullet_list')}
                            className="p-1.5 rounded-xl hover:bg-amber-500/15 dark:hover:bg-amber-500/25 text-amber-700 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-300 transition-all hover:scale-105 active:scale-95 border border-transparent hover:border-amber-500/10 flex items-center justify-center shrink-0"
                            title="Lista Bullet (-)"
                          >
                            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                              <line x1="8" y1="6" x2="21" y2="6"></line>
                              <line x1="8" y1="12" x2="21" y2="12"></line>
                              <line x1="8" y1="18" x2="21" y2="18"></line>
                              <line x1="3" y1="6" x2="3.01" y2="6"></line>
                              <line x1="3" y1="12" x2="3.01" y2="12"></line>
                              <line x1="3" y1="18" x2="3.01" y2="18"></line>
                            </svg>
                          </button>

                          <div className="w-[1px] h-4 bg-amber-500/20 mx-1 shrink-0" />

                          <button
                            type="button"
                            onClick={handleExtractRulesForRag}
                            className="px-3 py-1.5 rounded-xl text-[10px] bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-white shadow-md shadow-amber-500/10 hover:shadow-amber-500/20 transition-all hover:scale-105 active:scale-95 flex items-center gap-1.5 cursor-pointer select-none font-bold shrink-0"
                            title="Mapear Regras de Negócio para o RAG"
                          >
                            <BrainCircuit size={12} className="animate-pulse" />
                            <span>Mapear RAG</span>
                          </button>

                          {/* Seletor de Modelos Rápidos */}
                          <div className="relative group/templates inline-block">
                            <button
                              type="button"
                              className="px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider bg-amber-500/10 hover:bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/15 transition-all active:scale-95 flex items-center gap-1.5 cursor-pointer hover:scale-105 select-none font-bold"
                            >
                              <span>💡 Modelos</span>
                              <ChevronDown size={11} />
                            </button>
                            
                            <div className="absolute left-0 top-full mt-1.5 w-48 bg-white dark:bg-[#202c33] border border-amber-500/15 rounded-2xl shadow-xl hidden group-hover/templates:flex flex-col z-[110] py-1.5 animate-in fade-in slide-in-from-top-1 duration-200">
                              <button
                                type="button"
                                onClick={() => insertMarkdownTag('', '\n### 📅 Ata de Reunião\n- **Data/Hora**: \n- **Pautas Discutidas**:\n  - \n- **Decisões Tomadas**:\n  - \n- **Próximos Passos**:\n  - \n')}
                                className="w-full text-left px-3.5 py-2 text-[11px] text-gray-700 dark:text-gray-200 hover:bg-amber-500/10 transition-colors font-bold flex items-center gap-1.5"
                              >
                                <span>📅</span> Ata de Reunião
                              </button>
                              <button
                                type="button"
                                onClick={() => insertMarkdownTag('', '\n### 👤 Perfil do Lead / Cliente\n- **Dores/Necessidades**: \n- **Potencial de Compra**: \n- **Produtos de Interesse**: \n- **Observações**: \n')}
                                className="w-full text-left px-3.5 py-2 text-[11px] text-gray-700 dark:text-gray-200 hover:bg-amber-500/10 transition-colors font-bold flex items-center gap-1.5"
                              >
                                <span>👤</span> Perfil do Lead
                              </button>
                              <button
                                type="button"
                                onClick={() => insertMarkdownTag('', '\n### 🚨 TAREFA CRÍTICA / URGENTE\n- **Objetivo Principal**: \n- **Prazo Estimado**: \n- **Observação**: \n')}
                                className="w-full text-left px-3.5 py-2 text-[11px] text-gray-700 dark:text-gray-200 hover:bg-amber-500/10 transition-colors font-bold flex items-center gap-1.5"
                              >
                                <span>🚨</span> Tarefa Crítica
                              </button>
                            </div>
                          </div>
                        </div>

                        {/* Alternador de Modo de Escrita / Preview e Tag de Segurança */}
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-bold text-amber-700/80 dark:text-amber-400/70 bg-amber-500/10 px-2.5 py-0.5 rounded-full border border-amber-500/15">
                            <Lock size={10} />
                            <span>Privado CRM</span>
                          </span>

                          <div className="flex items-center bg-amber-500/10 dark:bg-amber-500/15 rounded-xl p-0.5 border border-amber-500/20 shadow-inner">
                            <button
                              type="button"
                              onClick={() => setNotePreviewMode(false)}
                              className={cn(
                                "px-3 py-1 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all select-none font-bold",
                                !notePreviewMode
                                  ? "bg-amber-500 text-white shadow-sm font-black"
                                  : "text-gray-500 dark:text-gray-400 hover:text-amber-700 dark:hover:text-amber-400"
                              )}
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => setNotePreviewMode(true)}
                              className={cn(
                                "px-3 py-1 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all select-none font-bold",
                                notePreviewMode
                                  ? "bg-amber-500 text-white shadow-sm font-black"
                                  : "text-gray-500 dark:text-gray-400 hover:text-amber-700 dark:hover:text-amber-400"
                              )}
                            >
                              Visualizar
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Barra Inline Integrada de Anexo & Mini-Player de Áudio na Anotação CRM */}
                      {noteAttachedFile && (
                        <div className="w-full rounded-2xl border border-amber-400/45 dark:border-amber-400/40 bg-amber-50/95 dark:bg-[#261f15] p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-sm animate-in fade-in duration-200">
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            {noteAttachedType === 'image' && noteAttachedPreview && noteAttachedPreview.startsWith('blob:') ? (
                              <img
                                src={noteAttachedPreview}
                                alt="Anexo da nota"
                                onClick={() => setFullscreenImage(noteAttachedPreview)}
                                className="w-12 h-12 rounded-xl object-cover border border-amber-400/40 cursor-pointer shrink-0 hover:scale-105 transition-transform"
                              />
                            ) : (
                              <div className="w-10 h-10 rounded-xl bg-amber-500/20 dark:bg-amber-500/25 border border-amber-400/35 flex items-center justify-center text-amber-800 dark:text-amber-200 shrink-0">
                                {noteAttachedType === 'audio' ? <Mic size={17} /> : noteAttachedType === 'video' ? <Video size={17} /> : <FileText size={17} />}
                              </div>
                            )}
                            <div className="flex flex-col min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-extrabold text-slate-900 dark:text-amber-50 truncate max-w-[220px]">
                                  {noteAttachedFile.name}
                                </span>
                                <span className="px-2 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider bg-amber-500/20 text-amber-900 dark:text-amber-200 border border-amber-500/30">
                                  {formatAttachmentSizeLabel(noteAttachedFile.size)}
                                </span>
                              </div>
                              {noteAttachedType === 'audio' && noteAttachedPreview && noteAttachedPreview.startsWith('blob:') ? (
                                <audio
                                  controls
                                  preload="metadata"
                                  src={noteAttachedPreview}
                                  className="mt-1.5 h-8 w-full max-w-[320px] rounded-lg"
                                />
                              ) : (
                                <span className="text-[10.5px] text-amber-800 dark:text-amber-200/90 font-semibold mt-0.5">
                                  Pronto para anexar na anotação interna CRM
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                            {noteAttachedType === 'audio' && (
                              <button
                                type="button"
                                onClick={() => {
                                  clearNoteAttachment();
                                  setTimeout(() => startCrmNoteVoiceRecording(), 40);
                                }}
                                className="px-2.5 py-1.5 rounded-xl text-[10.5px] font-bold bg-white dark:bg-[#352b1d] hover:bg-amber-500 hover:text-white text-amber-900 dark:text-amber-100 border border-amber-400/40 transition-all active:scale-95 cursor-pointer flex items-center gap-1"
                                title="Descartar e gravar novo áudio"
                              >
                                <RotateCcw size={12} />
                                <span>Regravar</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={clearNoteAttachment}
                              className="px-2.5 py-1.5 rounded-xl text-[10.5px] font-bold bg-rose-500/15 hover:bg-rose-600 text-rose-700 dark:text-rose-200 hover:text-white border border-rose-500/30 transition-all active:scale-95 cursor-pointer flex items-center gap-1"
                              title="Remover anexo"
                            >
                              <Trash2 size={12} />
                              <span>Remover</span>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Corpo do Editor de Anotações Privadas CRM */}
                      <div className="relative flex-1 min-h-[45px] flex flex-col justify-start">
                        {notePreviewMode ? (
                          <div className="w-full min-h-[45px] bg-transparent pb-1 overflow-y-auto max-h-[260px] select-text text-slate-900 dark:text-amber-50">
                            {renderMarkdownPreview(inputText)}
                          </div>
                        ) : (
                          <textarea 
                            ref={textareaRef}
                            value={inputText}
                            spellCheck={true}
                            lang="pt-BR"
                            onFocus={() => {
                              if (activeChatId) {
                                const activeContact = contacts.find(c => c.id === activeChatId);
                                if (activeContact && (Number(activeContact.unread || 0) > 0 || activeContact.isManuallyUnread)) {
                                  useChatStore.getState().markAsRead(activeChatId);
                                }
                              }
                            }}
                            onChange={e => {
                              const val = e.target.value;
                              setInputText(val);
                              handleUserTyping(val);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                                if (e.repeat) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  return;
                                }
                                e.preventDefault();
                                e.stopPropagation();
                                if ((inputText.trim() || isTaskMode || noteAttachedFile) && !isSendingRef.current) {
                                  handleSendHuman(e as any);
                                }
                              }
                            }}
                            onPaste={(e) => {
                              const items = e.clipboardData?.items;
                              if (items) {
                                for (let i = 0; i < items.length; i++) {
                                  if (items[i].type.indexOf('image') !== -1) {
                                    e.preventDefault();
                                    const file = items[i].getAsFile();
                                    if (file) {
                                      attachFileToNoteOrSteering(file, 'image');
                                    }
                                    return;
                                  }
                                }
                              }
                              const html = e.clipboardData?.getData('text/html') || '';
                              const plain = e.clipboardData?.getData('text/plain') || '';
                              if (html || plain) {
                                const formatted = convertClipboardToWhatsAppFormat(html, plain);
                                const normPlain = plain.replace(/\r\n/g, '\n').trim();
                                if (formatted && (formatted !== normPlain || hasWhatsAppRichFormatting(formatted))) {
                                  e.preventDefault();
                                  const el = e.currentTarget;
                                  const start = el.selectionStart ?? inputText.length;
                                  const end = el.selectionEnd ?? inputText.length;
                                  const nextVal = inputText.substring(0, start) + formatted + inputText.substring(end);
                                  setInputText(nextVal);
                                  handleUserTyping(nextVal);
                                  setTimeout(() => {
                                    if (textareaRef.current) {
                                      textareaRef.current.style.height = 'auto';
                                      textareaRef.current.style.height = `${Math.min(Math.max(textareaRef.current.scrollHeight, 20), 250)}px`;
                                      textareaRef.current.setSelectionRange(start + formatted.length, start + formatted.length);
                                    }
                                  }, 20);
                                }
                              }
                            }}
                            rows={2}
                            placeholder="Escreva uma anotação privada para a equipe interna, ata ou observação de CRM (100% invisível ao cliente)..."
                            className="bg-transparent border-none outline-none w-full text-sm font-sans leading-relaxed resize-none p-0 pb-1 overflow-y-auto max-h-[260px] scrollbar-thin text-slate-900 dark:text-amber-50 placeholder:text-amber-800/65 dark:placeholder:text-amber-200/70"
                          />
                        )}
                      </div>

                      {/* Barra Inferior de Ações Integrada da Anotação CRM */}
                      <div className="w-full flex items-center justify-between border-t border-amber-500/15 dark:border-amber-500/20 pt-3 mt-0.5 gap-2 flex-wrap sm:flex-nowrap select-none">
                        {/* Ações da Esquerda */}
                        <div className="flex items-center gap-1.5 shrink-0">
                          {/* Anexo CRM */}
                          <div className="relative">
                            <button 
                              type="button"
                              onClick={() => {
                                const next = !isAttachmentMenuOpen;
                                setIsAttachmentMenuOpen(next);
                                if (next) {
                                  setShowTemplatesDropdown(false);
                                  setIsGeminiPopoverOpen(false);
                                }
                              }}
                              className={cn(
                                "p-2 rounded-xl transition-all duration-200 border",
                                isAttachmentMenuOpen 
                                  ? "bg-amber-500/20 border-amber-500/30 text-amber-800 dark:text-amber-200 scale-105"
                                  : "bg-transparent border-transparent text-amber-700/80 dark:text-amber-400/80 hover:bg-amber-500/10 hover:text-amber-900 dark:hover:text-amber-200"
                              )}
                              title="Anexar arquivo na anotação"
                            >
                              <Paperclip size={18} />
                            </button>

                            {isAttachmentMenuOpen && (
                              <>
                                <div 
                                  className="fixed inset-0 z-40 bg-transparent" 
                                  onClick={() => setIsAttachmentMenuOpen(false)} 
                                />
                                <div className="absolute bottom-12 left-0 z-50 w-60 p-2 bg-white/95 dark:bg-[#1f2c34]/95 backdrop-blur-xl rounded-2xl shadow-2xl border border-slate-200/80 dark:border-white/10 animate-in fade-in zoom-in-95 duration-150">
                                  <div className="flex items-center justify-between px-2.5 py-1 mb-1 border-b border-slate-100 dark:border-white/5">
                                    <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                                      Anexar
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => setIsAttachmentMenuOpen(false)}
                                      className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-full hover:bg-slate-100 dark:hover:bg-white/5 transition-colors"
                                      title="Fechar"
                                    >
                                      <X size={14} />
                                    </button>
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() => {
                                      setIsAttachmentMenuOpen(false);
                                      fileInputRef.current?.click();
                                    }}
                                    className="flex items-center gap-3 w-full p-2.5 text-sm rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 transition-all group font-medium active:scale-[0.98]"
                                  >
                                    <div className="w-8 h-8 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center group-hover:scale-110 transition-transform shadow-sm">
                                      <ImageIcon size={16} />
                                    </div>
                                    <div className="text-left">
                                      <p className="text-xs font-bold leading-none">Fotos & Arquivos</p>
                                      <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">Imagens, vídeos e documentos</p>
                                    </div>
                                  </button>
                                </div>
                              </>
                            )}
                          </div>

                          <input 
                            type="file" 
                            ref={fileInputRef} 
                            style={{ display: 'none' }} 
                            onChange={handleFileUpload} 
                            multiple
                            accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx"
                          />

                          {/* Toggle de Modo Tarefa / Checklist */}
                          <button 
                            type="button"
                            onClick={() => {
                              const newMode = !isTaskMode;
                              setIsTaskMode(newMode);
                              if (newMode && checklistDraft.length === 0) {
                                setChecklistDraft([""]);
                              }
                            }}
                            className={cn(
                              "flex items-center gap-1.5 px-3 py-1.5 rounded-xl transition-all duration-200 text-xs font-bold border",
                              isTaskMode
                                ? "text-amber-800 dark:text-amber-100 bg-amber-500/25 border-amber-500/40 shadow-sm scale-105"
                                : "text-amber-700/80 dark:text-amber-400/80 hover:bg-amber-500/10 border-transparent"
                            )}
                            title="Tornar Tarefa CRM / Checklist"
                          >
                            <CheckSquare size={16} />
                            <span className="hidden sm:inline">Checklist / Tarefa</span>
                          </button>

                          {/* Modelos de Tarefa CRM */}
                          <div className="relative">
                            <button 
                              type="button"
                              onClick={() => {
                                const next = !showTemplatesDropdown;
                                setShowTemplatesDropdown(next);
                                if (next) {
                                  setIsAttachmentMenuOpen(false);
                                  setIsGeminiPopoverOpen(false);
                                }
                              }}
                              className={cn(
                                "p-2 rounded-xl transition-all duration-200 border",
                                showTemplatesDropdown
                                  ? "text-emerald-700 dark:text-emerald-300 bg-emerald-500/20 border-emerald-500/30 scale-105"
                                  : "text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 border-transparent"
                              )}
                              title="Modelos Pré-prontos de Tarefa CRM"
                            >
                              <Sparkles size={18} className={cn(showTemplatesDropdown ? "" : "animate-pulse")} />
                            </button>

                            {showTemplatesDropdown && (
                              <div className="absolute bottom-full left-0 mb-3.5 p-4 bg-white/95 dark:bg-[#111b21]/95 backdrop-blur-xl rounded-3xl border border-emerald-500/35 shadow-[0_8px_32px_rgba(16,185,129,0.18)] flex flex-col gap-3.5 w-72 z-50 animate-in slide-in-from-bottom-2 duration-300">
                                <div className="flex items-center justify-between border-b border-emerald-500/20 pb-2">
                                  <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-extrabold text-[10px] tracking-widest uppercase">
                                    <Sparkles size={14} className="text-emerald-500 animate-spin duration-3000" />
                                    Modelos de Tarefa CRM
                                  </div>
                                  <button 
                                    type="button"
                                    onClick={() => setShowTemplatesDropdown(false)}
                                    className="text-gray-400 hover:text-red-500 transition-all p-1 hover:scale-110"
                                  >
                                    <X size={14} />
                                  </button>
                                </div>

                                <div className="flex flex-col gap-2">
                                  <button
                                    type="button"
                                    onClick={handleTriggerImplantacaoModel}
                                    className="w-full text-left p-3 rounded-2xl border border-dashed border-emerald-500/25 hover:border-emerald-500/60 bg-emerald-500/5 hover:bg-emerald-500/10 transition-all group flex gap-3 items-start cursor-pointer active:scale-[0.98]"
                                  >
                                    <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 shrink-0 group-hover:scale-110 transition-transform">
                                      <Plus size={16} strokeWidth={3} />
                                    </div>
                                    <div className="flex flex-col min-w-0">
                                      <span className="font-extrabold text-[11px] text-emerald-700 dark:text-emerald-400 uppercase tracking-wider">
                                        Implantação Completa
                                      </span>
                                      <p className="text-[10px] text-gray-500 dark:text-gray-400 leading-relaxed mt-0.5 font-medium">
                                        Gera automaticamente as 5 tarefas diárias de implantação com seus respectivos checklists completos.
                                      </p>
                                    </div>
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Assistente IA Gemini */}
                          <div className="relative">
                            <button 
                              type="button" 
                              onClick={() => {
                                const next = !isGeminiPopoverOpen;
                                setIsGeminiPopoverOpen(next);
                                if (next) {
                                  setIsAttachmentMenuOpen(false);
                                  setShowTemplatesDropdown(false);
                                }
                              }}
                              className={cn(
                                "p-2 rounded-xl transition-all duration-200 border",
                                isGeminiPopoverOpen
                                  ? "text-purple-600 dark:text-purple-400 bg-purple-500/20 border-purple-500/30 scale-105"
                                  : "text-purple-600 dark:text-purple-400 hover:bg-purple-500/10 border-transparent"
                              )}
                              title="Assistente IA Gemini"
                            >
                              <Wand2 size={18} />
                            </button>
                            {/* Popover UI Gemini */}
                            {isGeminiPopoverOpen && (
                              <div className="absolute bottom-full left-0 mb-3 bg-white/95 dark:bg-[#202c33]/95 backdrop-blur-xl border border-black/5 dark:border-white/5 rounded-2xl shadow-xl w-72 p-2 animate-in fade-in zoom-in duration-200 z-50">
                                <div className="flex items-center gap-2 px-3 py-2 border-b border-black/5 dark:border-white/5 mb-2">
                                  <div className="w-6 h-6 rounded-md bg-gradient-to-tr from-[#00a884] to-teal-500 flex items-center justify-center text-white shadow-sm">
                                    <Wand2 size={12} />
                                  </div>
                                  <span className="text-xs font-semibold text-[#111b21] dark:text-[#aebac1]">Magia da IA</span>
                                  <button 
                                    onClick={() => {
                                      setIsGeminiPopoverOpen(false);
                                      setGeminiPopoverSubView('main');
                                    }} 
                                    className="ml-auto text-[#54656f] hover:text-red-500 p-1"
                                  >
                                    <X size={14}/>
                                  </button>
                                </div>
                                
                                {isGeminiProcessing ? (
                                  <div className="flex flex-col items-center justify-center py-6 px-4 gap-3 text-center">
                                      <RefreshCw size={24} className="text-[#00a884] animate-spin" />
                                      <span className="text-xs text-[#111b21] dark:text-[#e9edef] font-medium leading-relaxed animate-pulse">
                                        {transcriptionProgressText || "A IA está processando..."}
                                      </span>
                                  </div>
                                ) : geminiPopoverSubView === 'analyze_period' ? (() => {
                                  const latestAiNote = getLatestAiAnalysisNote(activeChat);
                                  const lastAnalyzedUntilTime = latestAiNote 
                                    ? (latestAiNote.mediaMetadata?.analyzed_until ? new Date(latestAiNote.mediaMetadata.analyzed_until).getTime() : new Date(latestAiNote.timestamp).getTime())
                                    : 0;
                                  const lastAnalyzedDateText = latestAiNote
                                    ? (latestAiNote.mediaMetadata?.analyzed_until_text || new Date(lastAnalyzedUntilTime).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))
                                    : '';
                                  const newMessagesCount = latestAiNote
                                    ? (activeChat.messages || []).filter((m: any) => m.sender !== 'internal_note' && new Date(m.timestamp).getTime() > lastAnalyzedUntilTime).length
                                    : 0;

                                  return (
                                    <div className="flex flex-col gap-2 p-1">
                                      <button 
                                        onClick={() => setGeminiPopoverSubView('main')} 
                                        className="flex items-center gap-1 text-[11px] text-[#54656f] dark:text-[#aebac1] hover:text-[#00a884] transition-colors pb-1 border-b border-black/5 dark:border-white/5 mb-1"
                                      >
                                        <ChevronLeft size={12} /> Voltar para o menu
                                      </button>
                                      
                                      <span className="text-[10px] font-bold text-[#54656f] dark:text-[#aebac1] uppercase tracking-wider px-1 mb-0.5 block">Período de Análise</span>
                                      
                                      <div className="flex flex-col gap-1 max-h-[220px] overflow-y-auto custom-scrollbar">
                                        {latestAiNote && (
                                          <button
                                            onClick={() => setSelectedAnalyzePeriod('incremental')}
                                            className={cn(
                                              "flex flex-col items-start w-full px-2.5 py-1.5 text-xs rounded-xl transition-all border text-left",
                                              selectedAnalyzePeriod === 'incremental'
                                                ? "bg-purple-500/15 border-purple-500/30 text-purple-700 dark:text-purple-300 font-bold shadow-sm"
                                                : "bg-purple-500/5 border-purple-500/15 hover:bg-purple-500/10 text-[#111b21] dark:text-[#e9edef]"
                                            )}
                                          >
                                            <div className="flex items-center justify-between w-full">
                                              <span className="flex items-center gap-1 font-bold text-[11px]">
                                                <Zap size={12} className="text-amber-500 fill-current" />
                                                Continuar da última análise
                                              </span>
                                              {selectedAnalyzePeriod === 'incremental' && <Check size={12} className="stroke-[3] text-purple-600 dark:text-purple-400" />}
                                            </div>
                                            <span className="text-[10px] opacity-75 font-normal ml-4">
                                              Até {lastAnalyzedDateText} • {newMessagesCount} nova(s) msg(s)
                                            </span>
                                          </button>
                                        )}

                                        {[
                                          { id: 'all', label: 'Conversa Toda (Do Início)' },
                                          { id: '24h', label: 'Últimas 24 horas' },
                                          { id: '3d', label: 'Últimos 3 dias' },
                                          { id: '7d', label: 'Últimos 7 dias' },
                                          { id: '2h', label: 'Últimas 2 horas' }
                                        ].map(item => (
                                          <button
                                            key={item.id}
                                            onClick={() => setSelectedAnalyzePeriod(item.id as any)}
                                            className={cn(
                                              "flex items-center justify-between w-full px-2.5 py-1.5 text-xs text-left rounded-lg transition-all",
                                              selectedAnalyzePeriod === item.id 
                                                ? "bg-[#00a884]/15 text-[#00a884] font-bold" 
                                                : "hover:bg-black/5 dark:hover:bg-white/5 text-[#111b21] dark:text-[#e9edef]"
                                            )}
                                          >
                                            {item.label}
                                            {selectedAnalyzePeriod === item.id && <Check size={12} className="stroke-[3]" />}
                                          </button>
                                        ))}
                                      </div>
                                      
                                      <button 
                                        onClick={() => handleGeminiAction('analyze')} 
                                        className="mt-2 flex items-center justify-center gap-2 w-full py-2 bg-gradient-to-r from-purple-600 via-fuchsia-600 to-amber-600 hover:from-purple-700 hover:to-amber-700 text-white font-bold text-xs rounded-xl shadow-md transition-all active:scale-[0.98]"
                                      >
                                        <BrainCircuit size={14} /> Iniciar Análise
                                      </button>
                                    </div>
                                  );
                                })() : (
                                  <div className="flex flex-col gap-1">
                                    <button onClick={() => handleGeminiAction('grammar')} disabled={!inputText.trim()} className="flex items-center gap-3 w-full p-2.5 text-sm text-left hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed text-[#111b21] dark:text-[#e9edef] group">
                                      <CheckCircle2 size={16} className="text-blue-500 group-hover:scale-110 transition-transform" /> Corrigir Gramática & Ortografia
                                    </button>
                                    <button onClick={() => handleGeminiAction('sales')} disabled={!inputText.trim()} className="flex items-center gap-3 w-full p-2.5 text-sm text-left hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed text-[#111b21] dark:text-[#e9edef] group">
                                      <ShoppingBag size={16} className="text-emerald-500 group-hover:scale-110 transition-transform" /> Focar em Vendas
                                    </button>
                                    <button onClick={() => handleGeminiAction('enchant')} disabled={!inputText.trim()} className="flex items-center gap-3 w-full p-2.5 text-sm text-left hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed text-[#111b21] dark:text-[#e9edef] group">
                                      <HeartHandshake size={16} className="text-pink-500 group-hover:scale-110 transition-transform" /> Encantar Cliente
                                    </button>
                                    <button onClick={() => handleGeminiAction('support')} disabled={!inputText.trim()} className="flex items-center gap-3 w-full p-2.5 text-sm text-left hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed text-[#111b21] dark:text-[#e9edef] group">
                                      <LifeBuoy size={16} className="text-orange-500 group-hover:scale-110 transition-transform" /> Melhorar Suporte/Dúvida
                                    </button>
                                    
                                    <div className="my-1 border-t border-black/5 dark:border-white/5"></div>
                                    
                                    <button onClick={() => setGeminiPopoverSubView('analyze_period')} className="flex items-center gap-3 w-full p-2.5 text-sm text-left hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-colors text-[#111b21] dark:text-[#e9edef] group">
                                      <BrainCircuit size={16} className="text-purple-500 group-hover:scale-110 transition-transform" /> Analisar Conversa / Dar Feedback
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Botão de Microfone Multimodal + Salvar/Enviar Anotação CRM à Direita */}
                        <div className="flex items-center gap-2 shrink-0 ml-auto">
                          {isRecordingCrmNoteAudio ? (
                            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-rose-500/15 border border-rose-500/35 text-rose-600 dark:text-rose-300 text-xs font-bold animate-pulse">
                              <span className="w-2 h-2 rounded-full bg-rose-500" />
                              <span>{formatAudioTime(crmNoteRecordingSeconds)}</span>
                              <button
                                type="button"
                                onClick={() => stopCrmNoteVoiceRecording(true)}
                                className="p-1 rounded-lg hover:bg-rose-500/20 text-rose-500"
                                title="Cancelar gravação"
                              >
                                <Trash2 size={13} />
                              </button>
                              <button
                                type="button"
                                onClick={() => stopCrmNoteVoiceRecording(false)}
                                className="px-2 py-0.5 rounded-lg bg-rose-600 text-white text-[10px] font-extrabold hover:bg-rose-700"
                                title="Concluir gravação de áudio interno"
                              >
                                Anexar Áudio
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={startCrmNoteVoiceRecording}
                              className="p-2 rounded-xl border border-amber-500/25 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 transition-all hover:scale-105 active:scale-95 flex items-center gap-1 text-[11px] font-bold cursor-pointer"
                              title="Gravar nota de áudio interna para a equipe no CRM"
                            >
                              <Mic size={15} />
                              <span className="hidden sm:inline">Áudio</span>
                            </button>
                          )}

                          <span className="hidden md:inline text-[10px] text-amber-700/60 dark:text-amber-400/50 font-medium">
                            Ctrl + Enter
                          </span>
                          <button
                            type="submit"
                            disabled={isSendingMessage || (!inputText.trim() && !isTaskMode && !noteAttachedFile)}
                            className={cn(
                              "px-4 py-2 rounded-xl text-xs font-bold transition-all duration-300 flex items-center gap-2 shadow-md",
                              (inputText.trim() || isTaskMode || noteAttachedFile) && !isSendingMessage
                                ? "bg-gradient-to-r from-amber-500 via-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 text-white shadow-amber-500/25 hover:shadow-amber-500/40 hover:scale-105 active:scale-95 border border-amber-400/30 cursor-pointer"
                                : "bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-300 cursor-not-allowed border border-slate-300/80 dark:border-slate-700 shadow-none"
                            )}
                          >
                            {isSendingMessage ? (
                              <>
                                <svg className="animate-spin h-3.5 w-3.5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                                </svg>
                                <span>Salvando...</span>
                              </>
                            ) : (
                              <>
                                <Send size={13} />
                                <span>Salvar Anotação</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : chatMode === 'ai_steering' ? (
                    /* Workspace Dedicado: Conversar com IA neste Atendimento (Orientar Rota / Pedidos / RAG — Alto Contraste WCAG-AAA Light & Dark) */
                    <div className="flex flex-1 flex-col items-stretch border transition-all duration-300 relative rounded-[26px] p-3.5 sm:p-4 gap-3 bg-gradient-to-b from-white via-violet-50/95 to-indigo-50/90 dark:bg-[#192231] dark:from-[#192231] dark:via-[#161f2e] dark:to-[#1d273a] border-violet-300 dark:border-violet-400/45 focus-within:border-violet-500 dark:focus-within:border-violet-400 focus-within:ring-4 focus-within:ring-violet-500/15 shadow-[0_10px_34px_rgba(124,58,237,0.12)] dark:shadow-[0_12px_38px_rgba(2,6,23,0.65)]">
                      {/* Cabeçalho Explicativo + Cliente Alvo + Pílula Contínua de Aprendizado RAG */}
                      <div className="w-full flex flex-col gap-1.5 border-b border-violet-200 dark:border-slate-700/80 pb-2.5 select-none">
                        <div className="flex items-center justify-between flex-wrap gap-2">
                          <div className="flex items-center gap-2 flex-wrap min-w-0">
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white text-[11px] font-extrabold tracking-wide shadow-sm">
                              <Bot size={13} className="shrink-0" />
                              <span>🤖 Conversar com a IA neste Atendimento</span>
                            </span>
                            {activeChat && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-violet-100 dark:bg-[#243046] text-violet-950 dark:text-white border border-violet-300 dark:border-violet-400/40 text-[10.5px] font-bold truncate max-w-[240px]">
                                <User size={11} className="text-violet-700 dark:text-violet-300 shrink-0" />
                                <span className="truncate">
                                  Cliente: {getContactDisplayName(activeChat.custom_name || activeChat.name, activeChat.push_name, activeChat.phone) || formatDisplayPhone(activeChat.phone) || 'Cliente'}
                                </span>
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 flex-wrap">
                            {/* Pílula Tátil de Alimentação Contínua da Base RAG (ON por padrão) */}
                            <button
                              type="button"
                              onClick={() => setAutoLearnRag((prev) => !prev)}
                              aria-pressed={autoLearnRag}
                              title={
                                autoLearnRag
                                  ? 'Ativo: sua orientação resolve este chat E alimenta automaticamente a Base RAG estruturada em Passo 1, Passo 2, Passo 3 (100% anonimizada). Clique para desativar em recados avulsos.'
                                  : 'Desativado para este envio: a orientação atuará apenas nesta conversa, sem gravar na Base RAG. Clique para reativar.'
                              }
                              className={cn(
                                "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10.5px] font-extrabold border transition-all duration-200 active:scale-95 cursor-pointer shadow-xs",
                                autoLearnRag
                                  ? "bg-emerald-50 dark:bg-emerald-500/20 text-emerald-950 dark:text-emerald-100 border-emerald-400/80 dark:border-emerald-400/50 hover:bg-emerald-100 dark:hover:bg-emerald-500/30"
                                  : "bg-slate-100 dark:bg-[#243046] text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-600 hover:bg-slate-200 dark:hover:bg-[#2c3a54]"
                              )}
                            >
                              <span>🧠 Alimentar Base RAG (Passo a Passo)</span>
                              <span
                                className={cn(
                                  "px-1.5 py-0.2 rounded-full text-[9px] font-black uppercase tracking-wider",
                                  autoLearnRag
                                    ? "bg-emerald-600 text-white"
                                    : "bg-slate-500 dark:bg-slate-600 text-white"
                                )}
                              >
                                {autoLearnRag ? 'ON' : 'OFF'}
                              </span>
                            </button>

                            <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-bold text-violet-900 dark:text-slate-100 bg-white dark:bg-[#243046] px-2.5 py-0.5 rounded-full border border-violet-300/80 dark:border-violet-400/35">
                              <Sparkles size={10} className="text-violet-600 dark:text-violet-300" />
                              <span>Invisível ao cliente</span>
                            </span>
                          </div>
                        </div>

                        <p className="text-[11.5px] leading-snug text-slate-700 dark:text-slate-100 font-medium">
                          Combine texto, áudio, múltiplos prints (Ctrl+V), vídeos curtos e PDFs na mesma orientação — a IA resolve o chat e documenta o procedimento no RAG.
                        </p>
                      </div>

                      {/* Indicador de Processamento em Tempo Real */}
                      {isCrmCopilotThinking && (
                        <div className="flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-violet-100 dark:bg-violet-500/25 border border-violet-400/45 text-[11.5px] font-bold text-violet-950 dark:text-white animate-in fade-in duration-200 select-none">
                          <Loader2 size={14} className="animate-spin text-violet-700 dark:text-violet-200 shrink-0" />
                          <span>A IA está transcrevendo e aplicando sua orientação neste atendimento...</span>
                        </div>
                      )}

                      {/* Chips de Ações Rápidas de Alto Contraste para Orientar a IA */}
                      <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap scrollbar-hide py-0.5 select-none">
                        <button
                          type="button"
                          onClick={() => {
                            const tpl = 'Corrija no atendimento com o cliente: ';
                            const safeCurrentInput = typeof inputText === 'string' ? inputText : '';
                            const next = safeCurrentInput.trim().startsWith('Corrija no atendimento') ? safeCurrentInput : tpl;
                            setInputText(next);
                            setTimeout(() => {
                              if (textareaRef.current) {
                                textareaRef.current.focus();
                                textareaRef.current.setSelectionRange(next.length, next.length);
                              }
                            }, 20);
                          }}
                          className="px-3 py-1.5 rounded-xl text-[10.5px] font-bold bg-white dark:bg-[#243046] hover:bg-violet-600 hover:text-white dark:hover:bg-violet-600 dark:hover:text-white text-slate-800 dark:text-slate-100 border border-violet-300/80 dark:border-violet-400/40 shadow-sm transition-all active:scale-95 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          🎯 Corrigir Rota c/ Cliente
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const tpl = 'Analise o histórico desta conversa com o cliente e lance o pedido confirmado no sistema.';
                            setInputText(tpl);
                            setTimeout(() => {
                              if (textareaRef.current) {
                                textareaRef.current.focus();
                                textareaRef.current.setSelectionRange(tpl.length, tpl.length);
                              }
                            }, 20);
                          }}
                          className="px-3 py-1.5 rounded-xl text-[10.5px] font-bold bg-white dark:bg-[#243046] hover:bg-violet-600 hover:text-white dark:hover:bg-violet-600 dark:hover:text-white text-slate-800 dark:text-slate-100 border border-violet-300/80 dark:border-violet-400/40 shadow-sm transition-all active:scale-95 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          🧾 Lançar Pedido da Conversa
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const tpl = 'Despause e retome o atendimento deste cliente agora a partir de onde parou.';
                            setInputText(tpl);
                            setTimeout(() => {
                              if (textareaRef.current) {
                                textareaRef.current.focus();
                                textareaRef.current.setSelectionRange(tpl.length, tpl.length);
                              }
                            }, 20);
                          }}
                          className="px-3 py-1.5 rounded-xl text-[10.5px] font-bold bg-white dark:bg-[#243046] hover:bg-violet-600 hover:text-white dark:hover:bg-violet-600 dark:hover:text-white text-slate-800 dark:text-slate-100 border border-violet-300/80 dark:border-violet-400/40 shadow-sm transition-all active:scale-95 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          ▶️ Retomar Atendimento
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const tpl = 'Salve apenas na Base RAG exclusiva da loja (não envie mensagem ao cliente agora) a seguinte regra: ';
                            setInputText(tpl);
                            setTimeout(() => {
                              if (textareaRef.current) {
                                textareaRef.current.focus();
                                textareaRef.current.setSelectionRange(tpl.length, tpl.length);
                              }
                            }, 20);
                          }}
                          className="px-3 py-1.5 rounded-xl text-[10.5px] font-bold bg-white dark:bg-[#243046] hover:bg-violet-600 hover:text-white dark:hover:bg-violet-600 dark:hover:text-white text-slate-800 dark:text-slate-100 border border-violet-300/80 dark:border-violet-400/40 shadow-sm transition-all active:scale-95 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          🧠 Ensinar Regra p/ Loja (RAG)
                        </button>
                      </div>

                      {/* Bandeja Multimodal 100% Desacoplada: Slot de Voz (Áudio do Técnico + Política RAG) + Grade de Prints, Fotos, Vídeos e Docs */}
                      {(steeringShelf.voice || steeringShelf.visuals.length > 0) && (
                        <div className="w-full flex flex-col gap-2.5 animate-in fade-in duration-200">
                          <div className="flex items-center justify-between px-1 select-none">
                            <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-violet-900 dark:text-violet-200 flex items-center gap-1.5">
                              <Layers size={12} className="text-violet-600 dark:text-violet-300" />
                              <span>
                                Bandeja Multimodal Combinada ({listAllSteeringShelfItems(steeringShelf).length}/{MAX_AI_STEERING_ATTACHMENTS})
                              </span>
                            </span>
                            {listAllSteeringShelfItems(steeringShelf).length > 1 && (
                              <button
                                type="button"
                                onClick={clearSteeringShelf}
                                className="text-[10.5px] font-bold text-rose-700 dark:text-rose-300 hover:underline cursor-pointer"
                              >
                                Limpar todos os anexos
                              </button>
                            )}
                          </div>

                          {/* 1. Slot de Voz Dedicado (Áudio do Técnico — Jamais sobrescreve prints/vídeos/docs!) */}
                          {steeringShelf.voice && (
                            <div className="w-full rounded-2xl border border-violet-300 dark:border-violet-400/45 bg-violet-100/85 dark:bg-[#243046] p-3 flex flex-col gap-2.5 shadow-sm">
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                <div className="flex items-center gap-3 min-w-0 flex-1">
                                  <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-violet-600 to-indigo-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                                    <Mic size={18} />
                                  </div>
                                  <div className="flex flex-col min-w-0 flex-1">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-violet-600 text-white">
                                        🎙️ Áudio do Técnico
                                      </span>
                                      <span className="text-xs font-extrabold text-slate-900 dark:text-white truncate max-w-[220px]">
                                        {steeringShelf.voice.fileName}
                                      </span>
                                      <span className="px-2 py-0.5 rounded-full text-[9.5px] font-black uppercase tracking-wider bg-white/95 dark:bg-[#192231] text-violet-900 dark:text-violet-200 border border-violet-300 dark:border-violet-400/35">
                                        {formatAttachmentSizeLabel(steeringShelf.voice.size)}
                                      </span>
                                    </div>
                                    {steeringShelf.voice.previewUrl && steeringShelf.voice.previewUrl.startsWith('blob:') && (
                                      <audio
                                        controls
                                        preload="metadata"
                                        src={steeringShelf.voice.previewUrl}
                                        className="mt-2 h-8 w-full max-w-[380px] rounded-lg"
                                      />
                                    )}
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      handleClearSteeringVoiceTrack();
                                      setTimeout(() => startCrmNoteVoiceRecording(), 40);
                                    }}
                                    className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-white dark:bg-[#192231] hover:bg-violet-600 hover:text-white dark:hover:bg-violet-600 dark:hover:text-white text-slate-800 dark:text-slate-100 border border-violet-300 dark:border-violet-400/40 transition-all active:scale-95 cursor-pointer flex items-center gap-1"
                                    title="Regravar apenas o áudio mantendo todos os prints, vídeos e arquivos intactos"
                                  >
                                    <RotateCcw size={12} />
                                    <span>Regravar</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={handleClearSteeringVoiceTrack}
                                    className="px-2.5 py-1.5 rounded-xl text-[11px] font-bold bg-rose-500/15 hover:bg-rose-600 text-rose-700 dark:text-rose-200 hover:text-white border border-rose-500/35 transition-all active:scale-95 cursor-pointer flex items-center gap-1"
                                    title="Remover apenas o áudio (mantém prints/vídeos/documentos)"
                                  >
                                    <Trash2 size={12} />
                                    <span>Remover</span>
                                  </button>
                                </div>
                              </div>

                              {/* Seletor Desacoplado: Política de Reuso do Áudio no RAG */}
                              <div className="pt-2 border-t border-violet-300/60 dark:border-slate-600/80 flex flex-col gap-1.5 select-none">
                                <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                                  Política de Reuso do Áudio no RAG:
                                </span>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setAudioReusePolicy('auto')}
                                    className={cn(
                                      "px-2.5 py-1 rounded-xl text-[10.5px] font-bold border transition-all active:scale-95 cursor-pointer",
                                      audioReusePolicy === 'auto'
                                        ? "bg-violet-600 text-white border-violet-500 shadow-sm"
                                        : "bg-white dark:bg-[#192231] text-slate-800 dark:text-slate-100 border-violet-300/80 dark:border-slate-600 hover:border-violet-400"
                                    )}
                                  >
                                    🤖 Auto IA (Reusar Áudio se Score ≥ 85)
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setAudioReusePolicy('force_approve')}
                                    className={cn(
                                      "px-2.5 py-1 rounded-xl text-[10.5px] font-bold border transition-all active:scale-95 cursor-pointer",
                                      audioReusePolicy === 'force_approve'
                                        ? "bg-emerald-600 text-white border-emerald-500 shadow-sm"
                                        : "bg-white dark:bg-[#192231] text-slate-800 dark:text-slate-100 border-violet-300/80 dark:border-slate-600 hover:border-emerald-400"
                                    )}
                                  >
                                    🎙️ Aprovar Áudio p/ Reuso em Clientes
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setAudioReusePolicy('text_only')}
                                    className={cn(
                                      "px-2.5 py-1 rounded-xl text-[10.5px] font-bold border transition-all active:scale-95 cursor-pointer",
                                      audioReusePolicy === 'text_only'
                                        ? "bg-indigo-600 text-white border-indigo-500 shadow-sm"
                                        : "bg-white dark:bg-[#192231] text-slate-800 dark:text-slate-100 border-violet-300/80 dark:border-slate-600 hover:border-indigo-400"
                                    )}
                                  >
                                    📝 Só Texto Passo a Passo (Áudio Interno)
                                  </button>
                                </div>
                              </div>
                            </div>
                          )}

                          {/* 2. Grade de Mídias Visuais e Documentos (Prints, Fotos, Vídeos .mp4/.webm/.mov e PDFs/Docs) */}
                          {steeringShelf.visuals.length > 0 && (
                            <div className="w-full rounded-2xl border border-violet-200 dark:border-slate-600/80 bg-white/90 dark:bg-[#1e293b] p-2.5 flex flex-col gap-2 shadow-xs">
                              <div className="flex items-center justify-between px-1 select-none">
                                <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                                  🖼️ Prints, Fotos, Vídeos e Docs ({steeringShelf.visuals.length})
                                </span>
                                {listAllSteeringShelfItems(steeringShelf).length < MAX_AI_STEERING_ATTACHMENTS && (
                                  <button
                                    type="button"
                                    onClick={() => steeringFileInputRef.current?.click()}
                                    className="text-[10.5px] font-extrabold text-violet-700 dark:text-violet-300 hover:underline cursor-pointer flex items-center gap-1"
                                  >
                                    <Plus size={12} />
                                    <span>Adicionar mais</span>
                                  </button>
                                )}
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                                {steeringShelf.visuals.map((item) => {
                                  const extBadge =
                                    item.fileName.split('.').pop()?.toUpperCase().slice(0, 5) ||
                                    item.mediaType.toUpperCase();
                                  return (
                                    <div
                                      key={item.id}
                                      className="relative flex items-center gap-2.5 p-2 rounded-xl border border-slate-200 dark:border-slate-600/80 bg-slate-50/95 dark:bg-[#0f1724] text-slate-900 dark:text-slate-100 shadow-2xs group/att"
                                    >
                                      {item.mediaType === 'image' && item.previewUrl ? (
                                        <img
                                          src={item.previewUrl}
                                          alt={item.fileName}
                                          onClick={() => setFullscreenImage(item.previewUrl)}
                                          className="w-12 h-12 rounded-lg object-cover border border-violet-400/40 cursor-pointer shrink-0 hover:scale-105 transition-transform"
                                        />
                                      ) : item.mediaType === 'video' && item.previewUrl ? (
                                        <div className="relative w-14 h-12 rounded-lg overflow-hidden border border-violet-400/45 bg-slate-900 shrink-0">
                                          <video
                                            src={item.previewUrl}
                                            muted
                                            playsInline
                                            preload="metadata"
                                            className="w-full h-full object-cover"
                                          />
                                          <span className="absolute bottom-0.5 right-0.5 px-1 py-0.2 rounded bg-black/80 text-white text-[8px] font-black uppercase">
                                            🎬 VÍDEO
                                          </span>
                                        </div>
                                      ) : (
                                        <div className="w-11 h-11 rounded-lg bg-indigo-500/15 dark:bg-indigo-500/25 border border-indigo-400/40 text-indigo-700 dark:text-indigo-200 flex flex-col items-center justify-center shrink-0">
                                          <FileText size={15} />
                                          <span className="text-[8px] font-black uppercase mt-0.5">{extBadge}</span>
                                        </div>
                                      )}

                                      <div className="flex flex-col min-w-0 flex-1 pr-5">
                                        <span
                                          className="text-[11.5px] font-bold text-slate-900 dark:text-white truncate"
                                          title={item.fileName}
                                        >
                                          {item.fileName}
                                        </span>
                                        <div className="flex items-center gap-1.5 mt-0.5">
                                          <span className="text-[9.5px] font-extrabold text-slate-600 dark:text-slate-300">
                                            {formatAttachmentSizeLabel(item.size)}
                                          </span>
                                          <span className="text-[9px] font-black uppercase px-1.5 py-0.2 rounded-full bg-violet-500/15 dark:bg-violet-500/25 text-violet-800 dark:text-violet-200">
                                            {item.mediaType === 'image'
                                              ? 'Visão IA'
                                              : item.mediaType === 'video'
                                                ? 'Vídeo IA'
                                                : 'Doc IA'}
                                          </span>
                                        </div>
                                      </div>

                                      <button
                                        type="button"
                                        onClick={() => handleRemoveSteeringVisualItem(item.id)}
                                        className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full bg-rose-500/15 hover:bg-rose-600 text-rose-700 dark:text-rose-200 hover:text-white border border-rose-500/30 flex items-center justify-center transition-all active:scale-90 cursor-pointer"
                                        title={`Remover ${item.fileName}`}
                                        aria-label={`Remover ${item.fileName}`}
                                      >
                                        <X size={12} />
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Campo Multimodal de Conversa com a IA com Superfície Interna Nítida */}
                      <div className="relative flex-1 min-h-[54px] flex flex-col justify-start rounded-2xl bg-white/95 dark:bg-[#0f1724] border border-violet-200 dark:border-slate-600/80 px-3.5 py-2.5 focus-within:border-violet-500 dark:focus-within:border-violet-400 transition-colors">
                        <textarea
                          ref={textareaRef}
                          value={inputText}
                          spellCheck={true}
                          lang="pt-BR"
                          onFocus={() => {
                            if (activeChatId) {
                              const activeContact = contacts.find(c => c.id === activeChatId);
                              if (activeContact && (Number(activeContact.unread || 0) > 0 || activeContact.isManuallyUnread)) {
                                useChatStore.getState().markAsRead(activeChatId);
                              }
                            }
                          }}
                          onChange={(e) => {
                            const val = e.target.value;
                            setInputText(val);
                            e.currentTarget.style.height = 'auto';
                            e.currentTarget.style.height = `${Math.min(Math.max(e.currentTarget.scrollHeight, 44), 220)}px`;
                          }}
                          onKeyDown={(e) => {
                            const isCtrlOrMetaEnter = e.key === 'Enter' && (e.ctrlKey || e.metaKey);
                            const isPlainDesktopEnter = e.key === 'Enter' && !e.shiftKey && window.innerWidth >= 500;
                            if (isCtrlOrMetaEnter || isPlainDesktopEnter) {
                              if (e.repeat) {
                                e.preventDefault();
                                e.stopPropagation();
                                return;
                              }
                              e.preventDefault();
                              e.stopPropagation();
                              const hasAnySteeringAttachment =
                                Boolean(steeringShelf.voice) || steeringShelf.visuals.length > 0;
                              if ((inputText.trim() || hasAnySteeringAttachment) && !isSendingRef.current && !isCrmCopilotThinking) {
                                handleSendHuman(e as any);
                              }
                            }
                          }}
                          onPaste={(e) => {
                            const items = e.clipboardData?.items;
                            if (items) {
                              const pastedFiles: File[] = [];
                              for (let i = 0; i < items.length; i++) {
                                if (items[i].kind === 'file') {
                                  const rawFile = items[i].getAsFile();
                                  if (rawFile) {
                                    const isUnnamedImage =
                                      rawFile.type.startsWith('image/') &&
                                      (!rawFile.name || rawFile.name === 'image.png' || rawFile.name === 'blob');
                                    const namedFile = isUnnamedImage
                                      ? new File(
                                          [rawFile],
                                          `print_colado_${Date.now()}_${i + 1}.${rawFile.type.split('/')[1] || 'png'}`,
                                          { type: rawFile.type || 'image/png' }
                                        )
                                      : rawFile;
                                    pastedFiles.push(namedFile);
                                  }
                                }
                              }
                              if (pastedFiles.length > 0) {
                                e.preventDefault();
                                handleAddSteeringFiles(pastedFiles);
                              }
                            }
                          }}
                          rows={2}
                          placeholder="Ex: 'Quando a impressão sai pequena, oriente ajustar a escala do Windows para 100% e reabrir o DataDivas' (Enter p/ orientar, Ctrl+V acumula múltiplos prints, Áudio IA não apaga imagens)..."
                          className="bg-transparent border-none outline-none w-full text-sm font-sans leading-relaxed resize-none p-0 overflow-y-auto max-h-[220px] scrollbar-thin text-slate-900 dark:text-white placeholder:text-slate-500 dark:placeholder:text-slate-300/80"
                        />
                      </div>

                      {/* Barra Inferior de Anexos Visuais/Vídeos/Docs, Áudio IA Desacoplado e Envio */}
                      <div className="w-full flex items-center justify-between border-t border-violet-200 dark:border-slate-700/80 pt-2.5 gap-2 flex-wrap sm:flex-nowrap select-none">
                        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                          <button
                            type="button"
                            onClick={() => steeringFileInputRef.current?.click()}
                            disabled={listAllSteeringShelfItems(steeringShelf).length >= MAX_AI_STEERING_ATTACHMENTS}
                            className={cn(
                              "px-3 py-1.5 rounded-xl border transition-all flex items-center gap-1.5 text-[11px] font-bold shadow-xs",
                              listAllSteeringShelfItems(steeringShelf).length >= MAX_AI_STEERING_ATTACHMENTS
                                ? "border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 cursor-not-allowed"
                                : "border-violet-300 dark:border-violet-400/40 bg-white dark:bg-[#243046] hover:bg-violet-600 hover:text-white dark:hover:bg-violet-600 dark:hover:text-white text-slate-800 dark:text-slate-100 hover:scale-105 active:scale-95 cursor-pointer"
                            )}
                            title="Anexar múltiplos prints, fotos, vídeos (.mp4/.webm/.mov) ou documentos (.pdf/.docx/.xlsx) sem apagar seu áudio"
                          >
                            <Paperclip size={15} />
                            <span>+ Print / Foto / Vídeo</span>
                          </button>

                          <input
                            type="file"
                            ref={steeringFileInputRef}
                            style={{ display: 'none' }}
                            onChange={handleSteeringFileInputChange}
                            multiple
                            accept="image/*,video/*,audio/*,.mov,.mp4,.webm,.pdf,.doc,.docx,.xls,.xlsx"
                          />
                        </div>

                        <div className="flex items-center gap-2 shrink-0 ml-auto">
                          {isRecordingCrmNoteAudio ? (
                            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/90 border border-rose-300 dark:border-rose-400/50 text-rose-700 dark:text-rose-100 text-xs font-bold shadow-sm">
                              <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping" />
                              <span className="font-mono">{formatAudioTime(crmNoteRecordingSeconds)}</span>
                              <button
                                type="button"
                                onClick={() => stopCrmNoteVoiceRecording(true)}
                                className="p-1 rounded-lg hover:bg-rose-500/20 text-rose-600 dark:text-rose-200 cursor-pointer"
                                title="Cancelar gravação"
                              >
                                <Trash2 size={13} />
                              </button>
                              <button
                                type="button"
                                onClick={() => stopCrmNoteVoiceRecording(false)}
                                className="px-2.5 py-1 rounded-lg bg-rose-600 text-white text-[10.5px] font-extrabold hover:bg-rose-700 cursor-pointer shadow-xs"
                                title="Concluir gravação de áudio (mantém todos os prints e vídeos anexados)"
                              >
                                Concluir Áudio
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={startCrmNoteVoiceRecording}
                              className="px-3 py-1.5 rounded-xl border border-violet-300 dark:border-violet-400/40 bg-white dark:bg-[#243046] hover:bg-violet-600 hover:text-white dark:hover:bg-violet-600 dark:hover:text-white text-slate-800 dark:text-slate-100 transition-all hover:scale-105 active:scale-95 flex items-center gap-1.5 text-[11px] font-bold cursor-pointer shadow-xs"
                              title="Gravar instrução por voz no Slot de Voz dedicado (não sobrescreve prints nem vídeos)"
                            >
                              <Mic size={15} className="text-violet-600 dark:text-violet-300" />
                              <span>{steeringShelf.voice ? 'Regravar Áudio IA' : 'Áudio IA'}</span>
                            </button>
                          )}

                          <span className="hidden lg:inline text-[10.5px] text-slate-600 dark:text-slate-300 font-semibold">
                            Enter p/ enviar
                          </span>

                          <button
                            type="submit"
                            disabled={
                              isSendingMessage ||
                              isCrmCopilotThinking ||
                              (!inputText.trim() && !steeringShelf.voice && steeringShelf.visuals.length === 0)
                            }
                            className={cn(
                              "px-4 py-2 rounded-xl text-xs font-bold transition-all duration-300 flex items-center gap-2 shadow-md",
                              (inputText.trim() || steeringShelf.voice || steeringShelf.visuals.length > 0) &&
                                !isSendingMessage &&
                                !isCrmCopilotThinking
                                ? "bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 text-white shadow-violet-500/30 hover:shadow-violet-500/45 hover:scale-105 active:scale-95 border border-violet-400/45 cursor-pointer"
                                : "bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-300 cursor-not-allowed border border-slate-300/80 dark:border-slate-700 shadow-none"
                            )}
                          >
                            {isSendingMessage || isCrmCopilotThinking ? (
                              <>
                                <Loader2 size={14} className="animate-spin" />
                                <span>Orientando IA...</span>
                              </>
                            ) : (
                              <>
                                <Bot size={14} />
                                <span>Orientar IA</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    /* Modo WhatsApp Tradicional & Fluido */
                    <>
                      {/* Botão de Anexo WhatsApp */}
                      <div className="flex items-center gap-1.5 shrink-0 relative">
                        <div className="relative">
                          <button 
                            type="button"
                            onClick={() => setIsAttachmentMenuOpen(!isAttachmentMenuOpen)}
                            className={cn(
                              "p-2 rounded-full transition-colors",
                              isAttachmentMenuOpen 
                                ? "bg-black/10 dark:bg-white/10 text-emerald-600 dark:text-emerald-400"
                                : "text-[#54656f] dark:text-[#aebac1] hover:bg-black/5 dark:hover:bg-white/5"
                            )}
                            title="Anexar arquivos ou compartilhar contato"
                          >
                            <Paperclip size={20} />
                          </button>

                          {isAttachmentMenuOpen && (
                            <>
                              <div 
                                className="fixed inset-0 z-40 bg-transparent" 
                                onClick={() => setIsAttachmentMenuOpen(false)} 
                              />
                              <div className="absolute bottom-12 left-0 z-50 w-64 p-2 bg-white/95 dark:bg-[#1f2c34]/95 backdrop-blur-xl rounded-2xl shadow-2xl border border-slate-200/80 dark:border-white/10 animate-in fade-in zoom-in-95 duration-150">
                                <div className="flex items-center justify-between px-2.5 py-1 mb-1 border-b border-slate-100 dark:border-white/5">
                                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                                    Opções de Envio
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setIsAttachmentMenuOpen(false)}
                                    className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-full hover:bg-slate-100 dark:hover:bg-white/5 transition-colors"
                                    title="Fechar (Esc)"
                                  >
                                    <X size={14} />
                                  </button>
                                </div>

                                {/* 0. Agendar Envio de Mensagem (Horário Comercial / Data e Hora) */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setIsAttachmentMenuOpen(false);
                                    setEditingScheduledMessage(null);
                                    setIsScheduleMessageModalOpen(true);
                                  }}
                                  className="flex items-center gap-3 w-full p-2.5 text-sm rounded-xl text-slate-700 dark:text-slate-200 hover:bg-emerald-500/10 dark:hover:bg-emerald-500/10 transition-all group font-medium active:scale-[0.98]"
                                >
                                  <div className="w-8 h-8 rounded-xl bg-[#00a884]/15 text-[#00a884] flex items-center justify-center group-hover:scale-110 transition-transform shadow-sm">
                                    <CalendarClock size={16} />
                                  </div>
                                  <div className="text-left">
                                    <p className="text-xs font-bold leading-none text-[#00a884]">Agendar Mensagem</p>
                                    <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">Programar dia, hora ou Horário Comercial</p>
                                  </div>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => {
                                    setIsAttachmentMenuOpen(false);
                                    fileInputRef.current?.click();
                                  }}
                                  className="flex items-center gap-3 w-full p-2.5 text-sm rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 transition-all group font-medium active:scale-[0.98]"
                                >
                                  <div className="w-8 h-8 rounded-xl bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center group-hover:scale-110 transition-transform shadow-sm">
                                    <ImageIcon size={16} />
                                  </div>
                                  <div className="text-left">
                                    <p className="text-xs font-bold leading-none">Fotos & Arquivos</p>
                                    <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">Imagens, vídeos e documentos</p>
                                  </div>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => {
                                    setIsAttachmentMenuOpen(false);
                                    setContactShareSearch('');
                                    setSelectedContactToShare(null);
                                    setIsShareContactModalOpen(true);
                                  }}
                                  className="flex items-center gap-3 w-full p-2.5 text-sm rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 transition-all group font-medium active:scale-[0.98]"
                                >
                                  <div className="w-8 h-8 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center group-hover:scale-110 transition-transform shadow-sm">
                                    <UserCheck size={16} />
                                  </div>
                                  <div className="text-left">
                                    <p className="text-xs font-bold leading-none">Compartilhar Contato</p>
                                    <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">Enviar cartão vCard oficial</p>
                                  </div>
                                </button>

                                {/* 2. Enviar Enquete Nativa Clicável (Polls) */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setIsAttachmentMenuOpen(false);
                                    setIsPollModalOpen(true);
                                  }}
                                  className="flex items-center gap-3 w-full p-2.5 text-sm rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 transition-all group font-medium active:scale-[0.98]"
                                >
                                  <div className="w-8 h-8 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center group-hover:scale-110 transition-transform shadow-sm">
                                    <CheckSquare size={16} />
                                  </div>
                                  <div className="text-left">
                                    <p className="text-xs font-bold leading-none">Enquete Nativa (Poll)</p>
                                    <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">Menu clicável ou pesquisa NPS</p>
                                  </div>
                                </button>

                                {/* 4. Enviar Álbum de Fotos Agrupado (albumMessage) */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setIsAttachmentMenuOpen(false);
                                    setAlbumFiles([]);
                                    setAlbumCaption('');
                                    setIsAlbumModalOpen(true);
                                  }}
                                  className="flex items-center gap-3 w-full p-2.5 text-sm rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 transition-all group font-medium active:scale-[0.98]"
                                >
                                  <div className="w-8 h-8 rounded-xl bg-purple-500/10 text-purple-600 dark:text-purple-400 flex items-center justify-center group-hover:scale-110 transition-transform shadow-sm">
                                    <Layers size={16} />
                                  </div>
                                  <div className="text-left">
                                    <p className="text-xs font-bold leading-none">Álbum de Fotos Agrupado</p>
                                    <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">4 a 10 fotos em um único balão</p>
                                  </div>
                                </button>

                                {/* 3. Enviar Recado de Vídeo Redondo (PTV / Video Note) */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setIsAttachmentMenuOpen(false);
                                    setSpecialMediaType('ptv');
                                    setTimeout(() => specialMediaInputRef.current?.click(), 50);
                                  }}
                                  className="flex items-center gap-3 w-full p-2.5 text-sm rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 transition-all group font-medium active:scale-[0.98]"
                                >
                                  <div className="w-8 h-8 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center group-hover:scale-110 transition-transform shadow-sm">
                                    <Video size={16} />
                                  </div>
                                  <div className="text-left">
                                    <p className="text-xs font-bold leading-none">Vídeo Redondo (PTV)</p>
                                    <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">Recado circular instantâneo</p>
                                  </div>
                                </button>

                                {/* 5. Enviar Mídia de Visualização Única (viewOnce) */}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setIsAttachmentMenuOpen(false);
                                    setSpecialMediaType('viewOnce');
                                    setTimeout(() => specialMediaInputRef.current?.click(), 50);
                                  }}
                                  className="flex items-center gap-3 w-full p-2.5 text-sm rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 transition-all group font-medium active:scale-[0.98]"
                                >
                                  <div className="w-8 h-8 rounded-xl bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center group-hover:scale-110 transition-transform shadow-sm">
                                    <Lock size={16} />
                                  </div>
                                  <div className="text-left">
                                    <p className="text-xs font-bold leading-none">Visualização Única (1x)</p>
                                    <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">Foto, vídeo ou áudio que abre 1 vez</p>
                                  </div>
                                </button>

                                {/* 7. Enviar Produto do Catálogo / Sincronizar Cardápio (Somente se houver Link do Cardápio nas Variáveis Globais) */}
                                {hasGlobalMenuLink && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setIsAttachmentMenuOpen(false);
                                      setIsBaileysHubOpen(true);
                                    }}
                                    className="flex items-center gap-3 w-full p-2.5 text-sm rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5 transition-all group font-medium active:scale-[0.98]"
                                  >
                                    <div className="w-8 h-8 rounded-xl bg-teal-500/10 text-teal-600 dark:text-teal-400 flex items-center justify-center group-hover:scale-110 transition-transform shadow-sm">
                                      <ShoppingBag size={16} />
                                    </div>
                                    <div className="text-left">
                                      <p className="text-xs font-bold leading-none">Catálogo & Sincronização de Cardápio</p>
                                      <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">Enviar produto ou sincronizar cardápio</p>
                                    </div>
                                  </button>
                                )}
                              </div>
                            </>
                          )}
                        </div>

                        {/* Input oculto para envio direto de Vídeo Redondo (PTV) ou Visualização Única (viewOnce) */}
                        <input
                          type="file"
                          ref={specialMediaInputRef}
                          style={{ display: 'none' }}
                          accept={specialMediaType === 'ptv' ? 'video/*' : 'image/*,video/*,audio/*'}
                          onChange={async (e) => {
                            const inputEl = e.currentTarget;
                            const file = inputEl.files?.[0];
                            if (!file || !activeChat || !activeChatId) {
                              if (inputEl) inputEl.value = '';
                              setSpecialMediaType(null);
                              return;
                            }
                            const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
                            const detectedType = resolveMediaTypeFromFile(file);
                            const mediaType = specialMediaType === 'ptv' ? 'video' : (detectedType === 'document' ? 'image' : detectedType);
                            const isPtv = specialMediaType === 'ptv';
                            const isViewOnce = specialMediaType === 'viewOnce';
                            try {
                              await useChatStore.getState().uploadAndSendMedia(
                                activeChatId,
                                file,
                                mediaType,
                                properTargetInstance as string,
                                false,
                                '',
                                { ptv: isPtv, viewOnce: isViewOnce }
                              );
                              scrollToBottom('smooth');
                            } catch (err: any) {
                              const info = classifyUploadFailure(err);
                              console.warn('[specialMedia] Falha controlada ao enviar mídia especial:', err?.message || err);
                              window.dispatchEvent(new CustomEvent('toast', { detail: { message: info.userMessage, type: 'error', duration: 6000 } }));
                            } finally {
                              if (inputEl) inputEl.value = '';
                              setSpecialMediaType(null);
                            }
                          }}
                        />

                        <input 
                          type="file" 
                          ref={fileInputRef} 
                          style={{ display: 'none' }} 
                          onChange={handleFileUpload} 
                          multiple
                          accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx"
                        />
                      </div>

                      {/* Campo de Texto WhatsApp */}
                      <div className="flex flex-1 flex-row items-end px-4 py-2 bg-white dark:bg-[#2a3942] border border-transparent focus-within:border-[#00a884]/50 gap-3 rounded-[24px] shadow-sm relative">
                        
                        {/* Quick Replies Popover */}
                        {showQuickReplies && quickReplies.length > 0 && (() => {
                          const categories: QuickReplyCategory[] = tenantInfo?.settings?.quickReplyCategories || [];

                          const getCategoryPath = (catId?: string | null): string => {
                            if (!catId) return '';
                            const cat = categories.find(c => c.id === catId);
                            if (!cat) return '';
                            if (cat.parent_id) {
                              const parent = categories.find(c => c.id === cat.parent_id);
                              if (parent) {
                                return `${getCategoryPath(parent.id)} › ${cat.name}`;
                              }
                            }
                            return cat.name;
                          };

                          const hasFilter = !!quickReplyFilter.trim();

                          // Exibir apenas as Respostas Prontas (sem listar pastas ao digitar /)
                          const displayReplies = hasFilter
                            ? quickReplies.filter(qr => 
                                qr.shortcut.toLowerCase().includes(quickReplyFilter) ||
                                qr.content.toLowerCase().includes(quickReplyFilter) ||
                                (qr.category_id && getCategoryPath(qr.category_id).toLowerCase().includes(quickReplyFilter))
                              )
                            : quickReplies;

                          const handleSelectReply = (qr: typeof quickReplies[0]) => {
                            setShowQuickReplies(false);
                            setActiveQuickReplyFolderId(null);
                            setInputText(interpolateClientGlobalVars(qr.content));
                            
                            if (qr.type === 'TUTORIAL') {
                              if (!qr.media_url) {
                                alert('Esta resposta pronta do tipo Tutorial não possui um vídeo configurado. Por favor, adicione o vídeo na tela de Respostas Prontas antes de enviar.');
                                return;
                              }
                              setPendingMediaToSend({
                                url: qr.media_url,
                                type: 'video',
                                name: qr.shortcut,
                                cannedResponseType: 'TUTORIAL'
                              });
                              setQuickReplyToast({ shortcut: qr.shortcut, type: 'applied' });
                              setTimeout(() => setQuickReplyToast(null), 3500);
                            } else if (qr.media_url) {
                              setPendingMediaToSend({
                                url: qr.media_url,
                                type: (qr.media_type as 'image'|'video'|'audio'|'document') || 'image',
                                name: qr.media_url.split('/').pop()?.split('_').slice(1).join('_') || 'Anexo da resposta rápida',
                                cannedResponseType: 'STANDARD'
                              });
                              setQuickReplyToast({ shortcut: qr.shortcut, type: 'applied' });
                              setTimeout(() => setQuickReplyToast(null), 3500);
                            } else {
                              setPendingMediaToSend(null);
                              setQuickReplyToast({ shortcut: qr.shortcut, type: 'applied' });
                              setTimeout(() => setQuickReplyToast(null), 3500);
                            }
                            
                            setTimeout(() => textareaRef.current?.focus(), 10);
                          };

                          return (
                            <div className="absolute bottom-full left-0 mb-2 w-[380px] max-w-[92vw] bg-white dark:bg-[#202c33] rounded-3xl shadow-2xl border border-gray-100 dark:border-white/10 overflow-hidden z-[100] animate-in fade-in zoom-in-95 slide-in-from-bottom-4 backdrop-blur-md">
                              
                              {/* Header de Respostas Prontas */}
                              <div className="p-3 bg-gray-50/90 dark:bg-[#111b21]/90 border-b border-gray-100 dark:border-white/5 flex items-center justify-between text-xs font-bold text-gray-700 dark:text-gray-200">
                                <div className="flex items-center gap-2 min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="text-amber-500">⚡</span>
                                    <span className="text-[11px] font-black uppercase tracking-wider text-gray-500 dark:text-gray-400">
                                      Respostas Prontas ({displayReplies.length})
                                    </span>
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  onClick={() => {
                                    setShowQuickReplies(false);
                                    setActiveQuickReplyFolderId(null);
                                  }}
                                  className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-white rounded-lg transition-colors cursor-pointer"
                                  title="Fechar"
                                >
                                  <X size={14} />
                                </button>
                              </div>

                              {/* Lista de Respostas Prontas */}
                              <div className="max-h-72 overflow-y-auto custom-scrollbar divide-y divide-gray-50 dark:divide-white/5">
                                {displayReplies.length > 0 && (
                                  <div className="p-2 space-y-1">
                                    {displayReplies.map(qr => {
                                      return (
                                        <button
                                          key={qr.id}
                                          type="button"
                                          className="w-full text-left p-3 hover:bg-blue-50 dark:hover:bg-[#2a3942] rounded-2xl transition-all border border-transparent hover:border-blue-500/20 group cursor-pointer active:scale-[0.99]"
                                          onClick={() => handleSelectReply(qr)}
                                        >
                                          <div className="flex items-center justify-between gap-1 mb-1">
                                            <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                                              <span className="font-mono font-black text-blue-600 dark:text-blue-400 text-xs group-hover:text-blue-700 dark:group-hover:text-blue-300 transition-colors">
                                                {qr.shortcut}
                                              </span>

                                              {qr.type === 'TUTORIAL' ? (
                                                <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-wider text-purple-600 dark:text-purple-400 bg-purple-500/10 px-1.5 py-0.2 rounded-md border border-purple-500/15">
                                                  <Video className="w-2.5 h-2.5 text-purple-500" />
                                                  Tutorial
                                                </span>
                                              ) : qr.media_url && (
                                                <span className="flex items-center gap-1 text-[9px] text-gray-500 bg-gray-100 dark:bg-white/10 px-1.5 py-0.2 rounded-md">
                                                  {qr.media_type === 'video' ? <Video className="w-2.5 h-2.5" /> : qr.media_type === 'audio' ? <Mic className="w-2.5 h-2.5" /> : qr.media_type === 'document' ? <FileText className="w-2.5 h-2.5" /> : <ImageIcon className="w-2.5 h-2.5" />}
                                                  Mídia
                                                </span>
                                              )}
                                            </div>

                                            <span className="text-[10px] text-slate-400 group-hover:text-blue-500 font-bold opacity-0 group-hover:opacity-100 transition-opacity">
                                              Inserir ↵
                                            </span>
                                          </div>
                                          <div className="text-gray-600 dark:text-gray-300 text-xs line-clamp-2 leading-relaxed">
                                            {qr.content}
                                          </div>
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}

                                {/* Nenhum resultado */}
                                {displayReplies.length === 0 && (
                                  <div className="p-8 text-center text-gray-500 dark:text-gray-400 text-xs">
                                    <p className="font-semibold mb-2">
                                      Nenhuma resposta pronta encontrada{quickReplyFilter ? ` para "${quickReplyFilter}"` : ''}
                                    </p>
                                    {hasFilter && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setQuickReplyFilter('');
                                          setInputText('/');
                                        }}
                                        className="text-blue-500 hover:underline text-[11px] font-bold cursor-pointer"
                                      >
                                        Ver todas as respostas prontas
                                      </button>
                                    )}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })()}
                        
                        <div className="relative flex-1 min-w-0 min-h-[20px] flex flex-col gap-1.5 justify-end">
                          {pendingMediaToSend && (
                            <div className={`flex items-center gap-2.5 p-2 rounded-2xl self-start max-w-full mb-2 animate-in fade-in slide-in-from-bottom-1 duration-255 select-none shadow-sm ${
                              pendingMediaToSend.cannedResponseType === 'TUTORIAL'
                                ? 'bg-purple-500/10 dark:bg-purple-500/15 border border-purple-500/25'
                                : 'bg-emerald-500/5 dark:bg-emerald-500/10 border border-emerald-500/15'
                            }`}>
                              {pendingMediaToSend.type === 'image' && (
                                <img src={pendingMediaToSend.url} className="w-8 h-8 rounded-lg object-cover border border-emerald-500/10 shadow-sm shrink-0" />
                              )}
                              {pendingMediaToSend.type === 'video' && (
                                <div className={`w-8 h-8 rounded-lg flex items-center justify-center border shrink-0 ${
                                  pendingMediaToSend.cannedResponseType === 'TUTORIAL'
                                    ? 'bg-purple-500/20 border-purple-500/30 text-purple-600 dark:text-purple-400'
                                    : 'bg-black/25 border-emerald-500/10 text-emerald-500'
                                }`}>
                                  <Video size={14} />
                                </div>
                              )}
                              {pendingMediaToSend.type === 'audio' && (
                                <div className="w-8 h-8 rounded-lg bg-blue-500/15 flex items-center justify-center border border-blue-500/10 text-blue-500 shrink-0">
                                  <Mic size={14} />
                                </div>
                              )}
                              {pendingMediaToSend.type === 'document' && (
                                <div className="w-8 h-8 rounded-lg bg-emerald-500/15 flex items-center justify-center border border-emerald-500/10 text-emerald-500 shrink-0">
                                  <FileText size={14} />
                                </div>
                              )}
                              
                              <div className="min-w-0 flex flex-col pr-1">
                                <span className={`text-[9px] uppercase font-black tracking-widest leading-none ${
                                  pendingMediaToSend.cannedResponseType === 'TUTORIAL'
                                    ? 'text-purple-600 dark:text-purple-400'
                                    : 'text-emerald-600 dark:text-emerald-400'
                                }`}>
                                  {pendingMediaToSend.cannedResponseType === 'TUTORIAL' ? 'Vídeo Tutorial Anexado' : 'Mídia Anexada'}
                                </span>
                                <span className="text-[11px] font-semibold text-gray-700 dark:text-gray-200 truncate max-w-[180px] mt-0.5" title={pendingMediaToSend.name}>
                                  {pendingMediaToSend.name}
                                </span>
                              </div>
                              
                              <button
                                type="button"
                                onClick={() => setPendingMediaToSend(null)}
                                className="p-1 hover:bg-red-500/10 text-gray-400 hover:text-red-500 rounded-lg transition-colors shrink-0 active:scale-90 ml-1"
                                title="Remover anexo"
                              >
                                <X className="w-3.5 h-3.5" strokeWidth={2.5} />
                              </button>
                            </div>
                          )}

                          <textarea 
                            ref={textareaRef}
                            value={inputText}
                            spellCheck={true}
                            lang="pt-BR"
                            onFocus={() => {
                              if (activeChatId) {
                                const activeContact = contacts.find(c => c.id === activeChatId);
                                if (activeContact && (Number(activeContact.unread || 0) > 0 || activeContact.isManuallyUnread)) {
                                  useChatStore.getState().markAsRead(activeChatId);
                                }
                              }
                            }}
                            onChange={e => {
                              const val = e.target.value;
                              setInputText(val);
                              if (val.startsWith('/')) {
                                setShowQuickReplies(true);
                                setQuickReplyFilter(val.substring(1).toLowerCase());
                              } else {
                                setShowQuickReplies(false);
                              }
                              handleUserTyping(val);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey) {
                                if (e.repeat) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  return;
                                }
                                const isCompactMobile = window.innerWidth < 500;
                                if (isCompactMobile) {
                                    return;
                                }
                                e.preventDefault();
                                e.stopPropagation();
                                if (inputText.trim() && !isSendingRef.current) {
                                  handleSendHuman(e as any);
                                }
                              }
                            }}
                            onPaste={(e) => {
                              const items = e.clipboardData?.items;
                              if (items) {
                                for (let i = 0; i < items.length; i++) {
                                  if (items[i].type.indexOf('image') !== -1) {
                                    e.preventDefault();
                                    const file = items[i].getAsFile();
                                    if (file) {
                                      setNoteAttachedFile(file);
                                      setNoteAttachedType('image');
                                      setNoteAttachedPreview(URL.createObjectURL(file));
                                    }
                                    return;
                                  }
                                }
                              }
                            }}
                            rows={1}
                            placeholder="Responda como humano e a IA sera pausada automaticamente..."
                            className="bg-transparent border-none outline-none w-full text-sm font-sans leading-relaxed resize-none p-0 pb-0.5 overflow-y-auto max-h-[250px] scrollbar-thin relative z-10 transition-colors duration-200 text-[#111b21] dark:text-[#e9edef] placeholder:text-[#54656f] dark:placeholder:text-[#aebac1]"
                          />
                        </div>

                        <button 
                          type="button" 
                          onClick={() => setIsGeminiPopoverOpen(!isGeminiPopoverOpen)}
                          className="ml-2 mb-0.5 p-1.5 text-[#00a884] hover:bg-[#00a884]/10 rounded-full transition-colors flex-shrink-0"
                          title="Assistente IA"
                        >
                          <Sparkles size={20} />
                        </button>

                        {/* Popover UI Gemini */}
                        {isGeminiPopoverOpen && (
                          <div className="absolute bottom-full right-0 mb-3 bg-white/95 dark:bg-[#202c33]/95 backdrop-blur-xl border border-black/5 dark:border-white/5 rounded-2xl shadow-xl w-72 p-2 animate-in fade-in zoom-in duration-200 z-50">
                            <div className="flex items-center gap-2 px-3 py-2 border-b border-black/5 dark:border-white/5 mb-2">
                              <div className="w-6 h-6 rounded-md bg-gradient-to-tr from-[#00a884] to-teal-500 flex items-center justify-center text-white shadow-sm">
                                <Wand2 size={12} />
                              </div>
                              <span className="text-xs font-semibold text-[#111b21] dark:text-[#aebac1]">Magia da IA</span>
                              <button 
                                onClick={() => {
                                  setIsGeminiPopoverOpen(false);
                                  setGeminiPopoverSubView('main');
                                }} 
                                className="ml-auto text-[#54656f] hover:text-red-500 p-1"
                              >
                                <X size={14}/>
                              </button>
                            </div>
                            
                            {isGeminiProcessing ? (
                              <div className="flex flex-col items-center justify-center py-6 px-4 gap-3 text-center">
                                  <RefreshCw size={24} className="text-[#00a884] animate-spin" />
                                  <span className="text-xs text-[#111b21] dark:text-[#e9edef] font-medium leading-relaxed animate-pulse">
                                    {transcriptionProgressText || "A IA está processando..."}
                                  </span>
                              </div>
                            ) : geminiPopoverSubView === 'analyze_period' ? (() => {
                              const latestAiNote = getLatestAiAnalysisNote(activeChat);
                              const lastAnalyzedUntilTime = latestAiNote 
                                ? (latestAiNote.mediaMetadata?.analyzed_until ? new Date(latestAiNote.mediaMetadata.analyzed_until).getTime() : new Date(latestAiNote.timestamp).getTime())
                                : 0;
                              const lastAnalyzedDateText = latestAiNote
                                ? (latestAiNote.mediaMetadata?.analyzed_until_text || new Date(lastAnalyzedUntilTime).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))
                                : '';
                              const newMessagesCount = latestAiNote
                                ? (activeChat.messages || []).filter((m: any) => m.sender !== 'internal_note' && new Date(m.timestamp).getTime() > lastAnalyzedUntilTime).length
                                : 0;

                              return (
                                <div className="flex flex-col gap-2 p-1">
                                  <button 
                                    onClick={() => setGeminiPopoverSubView('main')} 
                                    className="flex items-center gap-1 text-[11px] text-[#54656f] dark:text-[#aebac1] hover:text-[#00a884] transition-colors pb-1 border-b border-black/5 dark:border-white/5 mb-1"
                                  >
                                    <ChevronLeft size={12} /> Voltar para o menu
                                  </button>
                                  
                                  <span className="text-[10px] font-bold text-[#54656f] dark:text-[#aebac1] uppercase tracking-wider px-1 mb-0.5 block">Período de Análise</span>
                                  
                                  <div className="flex flex-col gap-1 max-h-[220px] overflow-y-auto custom-scrollbar">
                                    {latestAiNote && (
                                      <button
                                        onClick={() => setSelectedAnalyzePeriod('incremental')}
                                        className={cn(
                                          "flex flex-col items-start w-full px-2.5 py-1.5 text-xs rounded-xl transition-all border text-left",
                                          selectedAnalyzePeriod === 'incremental'
                                            ? "bg-purple-500/15 border-purple-500/30 text-purple-700 dark:text-purple-300 font-bold shadow-sm"
                                            : "bg-purple-500/5 border-purple-500/15 hover:bg-purple-500/10 text-[#111b21] dark:text-[#e9edef]"
                                        )}
                                      >
                                        <div className="flex items-center justify-between w-full">
                                          <span className="flex items-center gap-1 font-bold text-[11px]">
                                            <Zap size={12} className="text-amber-500 fill-current" />
                                            Continuar da última análise
                                          </span>
                                          {selectedAnalyzePeriod === 'incremental' && <Check size={12} className="stroke-[3] text-purple-600 dark:text-purple-400" />}
                                        </div>
                                        <span className="text-[10px] opacity-75 font-normal ml-4">
                                          Até {lastAnalyzedDateText} • {newMessagesCount} nova(s) msg(s)
                                        </span>
                                      </button>
                                    )}

                                    {[
                                      { id: 'all', label: 'Conversa Toda (Do Início)' },
                                      { id: '24h', label: 'Últimas 24 horas' },
                                      { id: '3d', label: 'Últimos 3 dias' },
                                      { id: '7d', label: 'Últimos 7 dias' },
                                      { id: '2h', label: 'Últimas 2 horas' }
                                    ].map(item => (
                                      <button
                                        key={item.id}
                                        onClick={() => setSelectedAnalyzePeriod(item.id as any)}
                                        className={cn(
                                          "flex items-center justify-between w-full px-2.5 py-1.5 text-xs text-left rounded-lg transition-all",
                                          selectedAnalyzePeriod === item.id 
                                            ? "bg-[#00a884]/15 text-[#00a884] font-bold" 
                                            : "hover:bg-black/5 dark:hover:bg-white/5 text-[#111b21] dark:text-[#e9edef]"
                                        )}
                                      >
                                        {item.label}
                                        {selectedAnalyzePeriod === item.id && <Check size={12} className="stroke-[3]" />}
                                      </button>
                                    ))}
                                  </div>
                                  
                                  <button 
                                    onClick={() => handleGeminiAction('analyze')} 
                                    className="mt-2 flex items-center justify-center gap-2 w-full py-2 bg-gradient-to-r from-purple-600 via-fuchsia-600 to-amber-600 hover:from-purple-700 hover:to-amber-700 text-white font-bold text-xs rounded-xl shadow-md transition-all active:scale-[0.98]"
                                  >
                                    <BrainCircuit size={14} /> Iniciar Análise
                                  </button>
                                </div>
                              );
                            })() : (
                              <div className="flex flex-col gap-1">
                                <button onClick={() => handleGeminiAction('grammar')} disabled={!inputText.trim()} className="flex items-center gap-3 w-full p-2.5 text-sm text-left hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed text-[#111b21] dark:text-[#e9edef] group">
                                  <CheckCircle2 size={16} className="text-blue-500 group-hover:scale-110 transition-transform" /> Corrigir Gramática & Ortografia
                                </button>
                                <button onClick={() => handleGeminiAction('sales')} disabled={!inputText.trim()} className="flex items-center gap-3 w-full p-2.5 text-sm text-left hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed text-[#111b21] dark:text-[#e9edef] group">
                                  <ShoppingBag size={16} className="text-emerald-500 group-hover:scale-110 transition-transform" /> Focar em Vendas
                                </button>
                                <button onClick={() => handleGeminiAction('enchant')} disabled={!inputText.trim()} className="flex items-center gap-3 w-full p-2.5 text-sm text-left hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed text-[#111b21] dark:text-[#e9edef] group">
                                  <HeartHandshake size={16} className="text-pink-500 group-hover:scale-110 transition-transform" /> Encantar Cliente
                                </button>
                                <button onClick={() => handleGeminiAction('support')} disabled={!inputText.trim()} className="flex items-center gap-3 w-full p-2.5 text-sm text-left hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed text-[#111b21] dark:text-[#e9edef] group">
                                  <LifeBuoy size={16} className="text-orange-500 group-hover:scale-110 transition-transform" /> Melhorar Suporte/Dúvida
                                </button>
                                
                                <div className="my-1 border-t border-black/5 dark:border-white/5"></div>
                                
                                <button onClick={() => setGeminiPopoverSubView('analyze_period')} className="flex items-center gap-3 w-full p-2.5 text-sm text-left hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-colors text-[#111b21] dark:text-[#e9edef] group">
                                  <BrainCircuit size={16} className="text-purple-500 group-hover:scale-110 transition-transform" /> Analisar Conversa / Dar Feedback
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Botão de Enviar WhatsApp / Mic */}
                      <div className="flex items-center shrink-0">
                        {inputText.trim() ? (
                          <button 
                            type="submit"
                            disabled={isSendingMessage}
                            className={cn(
                              "w-10 h-10 flex items-center justify-center text-white rounded-full shadow-md transition-all shrink-0 animate-in fade-in zoom-in-95 duration-200 bg-[#00a884] hover:bg-[#00a884]/90 shadow-emerald-500/20",
                              isSendingMessage ? "opacity-50 cursor-not-allowed" : "hover:scale-105 active:scale-95"
                            )}
                          >
                            {isSendingMessage ? (
                              <svg className="animate-spin h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                              </svg>
                            ) : (
                              <Send size={16} className="translate-x-0.5" />
                            )}
                          </button>
                        ) : (
                          <button 
                            type="button"
                            onClick={handleMicClick}
                            className={cn(
                              "w-10 h-10 flex items-center justify-center rounded-full shadow-md hover:scale-105 transition-all active:scale-95 shrink-0 animate-in fade-in zoom-in-95 duration-200",
                              audioState === 'recording' ? "bg-red-500 text-white animate-pulse" : "bg-transparent text-[#54656f] dark:text-[#aebac1] hover:bg-black/5 dark:hover:bg-white/5 shadow-none"
                            )}
                          >
                            <Mic size={20} />
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </form>
              </>
            )}
          </div>
        </div>
      ) : (availableInstancesList.length === 0 && hasConfirmedZeroInstances && contacts.length === 0 && !isChannelLoading) ? (
        <div className="hidden sm:flex flex-1 flex-col items-center justify-center bg-[#f0f2f5] dark:bg-[#111b21] p-8 border-l border-white/5 relative z-10 text-center animate-in fade-in zoom-in-95 duration-300">
          <div className="w-20 h-20 bg-[#00a884]/15 border border-[#00a884]/30 rounded-3xl flex items-center justify-center mb-5 text-[#00a884] shadow-lg shadow-[#00a884]/10 animate-bounce">
            <Smartphone size={38} />
          </div>
          <h2 className="text-2xl font-bold text-[#111b21] dark:text-white mb-2 tracking-tight">
            Nenhuma Caixa de Entrada Conectada
          </h2>
          <p className="text-sm text-[#54656f] dark:text-[#8696a0] max-w-md mb-6 leading-relaxed">
            Sua conta ainda não possui nenhuma caixa de entrada configurada. Crie e conecte sua primeira caixa do WhatsApp para começar a receber e enviar mensagens.
          </p>

          <div className="flex flex-col sm:flex-row items-center gap-3">
            <button
              onClick={() => setIsCreateInboxModalOpen(true)}
              className="px-6 py-3.5 bg-[#00a884] hover:bg-[#008f6f] text-white font-bold text-sm rounded-2xl transition-all shadow-lg shadow-[#00a884]/25 flex items-center gap-2.5 active:scale-95 cursor-pointer"
            >
              <Plus size={18} />
              <span>Criar e Conectar Primeira Caixa</span>
            </button>
            <button
              onClick={() => navigate('/settings/inboxes')}
              className="px-5 py-3.5 bg-gray-200 dark:bg-[#202c33] hover:bg-gray-300 dark:hover:bg-[#2a3942] text-gray-700 dark:text-white font-semibold text-sm rounded-2xl transition-all border border-gray-300 dark:border-[#2a3942]"
            >
              Gerenciar Caixas
            </button>
          </div>
        </div>
      ) : (
        <div
          className={cn(
            isXPointRemoteOpen && xpointRemoteWidthMode === 'expanded' && !xpointRemoteCustomWidth
              ? "hidden"
              : isXPointRemoteOpen && xpointRemoteWidthMode === 'compact'
              ? "hidden xl:flex min-w-[260px]"
              : "hidden md:flex",
            "flex-1 flex-col items-center justify-center px-6 text-center bg-[#f0f2f5] dark:bg-[#222d34] border-l border-white/5 relative z-10 overflow-hidden"
          )}
        >
          <Bot size={isXPointRemoteOpen ? 64 : 80} className="text-gray-300 dark:text-[#2a3942] mb-5 shrink-0" />
          <h1
            className={cn(
              "font-light text-[#54656f] dark:text-[#8696a0] leading-snug",
              isXPointRemoteOpen ? "text-xl 2xl:text-2xl" : "text-2xl lg:text-3xl"
            )}
          >
            SaaS Multi-Agente Híbrido
          </h1>
          <div className="text-xs sm:text-sm text-[#54656f] dark:text-[#8696a0] mt-2 flex items-center justify-center gap-2 whitespace-nowrap">
            <div className="w-2 h-2 bg-[#00a884] rounded-full animate-pulse shrink-0"></div>
            <span>Conectado com banco de dados</span>
          </div>
        </div>
      )}

      {/* Modal de Tela Cheia para Imagens */}
      {fullscreenImage && (
        <div 
          className="fixed inset-0 z-[99999] bg-black/95 flex items-center justify-center p-4 backdrop-blur-md animate-in fade-in duration-200 overflow-hidden"
          onClick={closeFullscreenImage}
          onContextMenu={(e) => { e.preventDefault(); closeFullscreenImage(); }}
        >
          {/* Barra de Ferramentas Premium de Zoom (Glassmorphism) */}
          <div 
            className="absolute top-6 left-1/2 -translate-x-1/2 flex items-center gap-3 px-4 py-2 bg-black/50 backdrop-blur-md border border-white/10 rounded-full shadow-2xl z-50 animate-in slide-in-from-top-4 duration-300 select-none"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={handleZoomOut}
              disabled={fullscreenZoom <= 1}
              className="text-white hover:text-emerald-400 p-1.5 hover:bg-white/10 active:scale-95 rounded-full transition-all disabled:opacity-40 disabled:hover:text-white disabled:hover:bg-transparent"
              title="Zoom Out"
            >
              <ZoomOut size={18} />
            </button>
            
            <span className="text-white text-xs font-semibold min-w-[2.5rem] text-center font-mono select-none">
              {fullscreenZoom.toFixed(1)}x
            </span>
            
            <button
              onClick={handleZoomIn}
              disabled={fullscreenZoom >= 5}
              className="text-white hover:text-emerald-400 p-1.5 hover:bg-white/10 active:scale-95 rounded-full transition-all disabled:opacity-40 disabled:hover:text-white disabled:hover:bg-transparent"
              title="Zoom In"
            >
              <ZoomIn size={18} />
            </button>

            {fullscreenZoom > 1 && (
              <button
                onClick={handleResetZoom}
                className="text-white hover:text-red-400 p-1.5 hover:bg-white/10 active:scale-95 rounded-full transition-all border-l border-white/10 pl-2.5 ml-1"
                title="Redefinir Foco"
              >
                <RotateCcw size={16} />
              </button>
            )}
          </div>

          <button 
            onClick={closeFullscreenImage}
            className="absolute top-6 right-6 text-white p-2.5 bg-black/50 hover:bg-white/10 active:scale-95 rounded-full transition-all z-50 shadow-lg border border-white/10"
          >
            <X size={20} />
          </button>

          <div 
            className="w-full h-full flex items-center justify-center overflow-hidden"
            onClick={closeFullscreenImage}
          >
            <img 
              src={fullscreenImage} 
              alt="Imagem em Tela Cheia" 
              className="max-w-full max-h-[90vh] object-contain select-none animate-in zoom-in-95 duration-300 shadow-2xl rounded-2xl"
              style={{
                transform: `translate(${fullscreenPan.x}px, ${fullscreenPan.y}px) scale(${fullscreenZoom})`,
                transition: isFullscreenDragging ? 'none' : 'transform 0.15s cubic-bezier(0.16, 1, 0.3, 1)',
                cursor: fullscreenZoom > 1 ? (isFullscreenDragging ? 'grabbing' : 'grab') : 'default',
                touchAction: 'none'
              }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              onTouchCancel={handleTouchEnd}
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.stopPropagation()}
            />
          </div>
        </div>
      )}

      {/* Modal de Edição de Mensagem (Visual Premium) */}
      {editingMessage && (
        <div className="fixed inset-0 z-[99999] bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#111b21] w-full max-w-lg rounded-3xl shadow-2xl overflow-hidden border border-white/20 dark:border-white/10 animate-in zoom-in-95 slide-in-from-bottom-4 duration-300">
            <div className="p-6 border-b border-gray-100 dark:border-[#202c33] bg-gradient-to-r from-blue-50 to-transparent dark:from-blue-900/10">
              <h2 className="text-xl font-semibold text-gray-800 dark:text-gray-100 flex items-center gap-3">
                <Edit2 size={24} className="text-blue-500" /> Editar Mensagem
              </h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">Apenas o texto pode ser editado. Essa alteração refletirá no aparelho do cliente.</p>
            </div>
            <div className="p-6 bg-[#f0f2f5]/30 dark:bg-[#0b141a]/30">
              <textarea
                autoFocus
                className="w-full h-40 p-4 bg-white dark:bg-[#202c33] border border-gray-200 dark:border-[#304046] rounded-2xl resize-none outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500 text-[#111b21] dark:text-[#e9edef] text-[15px] shadow-sm transition-all"
                value={editingMessage.text}
                onChange={(e) => setEditingMessage({ ...editingMessage, text: e.target.value })}
                onPaste={(e) => {
                  const html = e.clipboardData?.getData('text/html') || '';
                  const plain = e.clipboardData?.getData('text/plain') || '';
                  if (html || plain) {
                    const formatted = convertClipboardToWhatsAppFormat(html, plain);
                    const normPlain = plain.replace(/\r\n/g, '\n').trim();
                    if (formatted && (formatted !== normPlain || hasWhatsAppRichFormatting(formatted))) {
                      e.preventDefault();
                      const el = e.currentTarget;
                      const start = el.selectionStart ?? editingMessage.text.length;
                      const end = el.selectionEnd ?? editingMessage.text.length;
                      const nextVal = editingMessage.text.substring(0, start) + formatted + editingMessage.text.substring(end);
                      setEditingMessage({ ...editingMessage, text: nextVal });
                    }
                  }
                }}
                placeholder="Digite a nova mensagem..."
              />
            </div>
            <div className="p-4 bg-gray-50 dark:bg-[#202c33]/50 border-t border-gray-100 dark:border-[#202c33] flex justify-end gap-3">
              <button
                onClick={() => setEditingMessage(null)}
                className="px-5 py-2.5 rounded-xl font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-white/10 transition-colors"
              >
                Cancelar
              </button>
              <button
                onClick={async () => {
                  if (!activeChatId) return;
                  const instanceToUse = activeChat?.instance_id || activeChat?.whatsapp_instance;
                  if (!instanceToUse) return;
                  
                  await editHumanMessage(activeChatId, editingMessage.id, editingMessage.text, instanceToUse);
                  setEditingMessage(null);
                }}
                disabled={!(typeof editingMessage.text === 'string' && editingMessage.text.trim())}
                className="px-6 py-2.5 rounded-xl font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed shadow-md hover:shadow-lg transition-all active:scale-95 flex items-center gap-2"
              >
                <Edit2 size={18} /> Salvar Edição
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Exclusão de Mensagem (Visual Premium) */}
      {messageToDelete && (
        <div className="fixed inset-0 z-[99999] bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-[#111b21] w-full max-w-sm rounded-3xl shadow-2xl overflow-hidden border border-white/20 dark:border-white/10 animate-in zoom-in-95 slide-in-from-bottom-4 duration-300">
            <div className="p-6 bg-gradient-to-br from-red-50 to-white dark:from-red-900/10 dark:to-[#111b21] flex flex-col items-center text-center">
              <div className="w-16 h-16 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center mb-4 border-4 border-white dark:border-[#111b21] shadow-inner">
                <Trash2 size={32} className="text-red-500 dark:text-red-400" />
              </div>
              <h2 className="text-xl font-bold text-gray-800 dark:text-gray-100 mb-2">Apagar Mensagem?</h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-6">
                Esta ação é irreversível e apagará a mensagem para todos na conversa.
              </p>
              
              <div className="flex w-full gap-3">
                <button
                  onClick={() => setMessageToDelete(null)}
                  className="flex-1 py-3 rounded-xl font-medium text-gray-700 dark:text-gray-200 bg-gray-100 dark:bg-[#202c33] hover:bg-gray-200 dark:hover:bg-[#304046] transition-colors"
                >
                  Cancelar
                </button>
                <button
                  onClick={() => {
                    if (!activeChatId) return;
                    const instanceToUse = activeChat?.instance_id || activeChat?.whatsapp_instance;
                    if (!instanceToUse) return;
                    
                    // Executa a deleção em segundo plano e trata erros
                    deleteHumanMessage(activeChatId, messageToDelete, instanceToUse).catch(() => {});
                    // Fecha o modal de confirmação imediatamente
                    setMessageToDelete(null);
                  }}
                  className="flex-1 py-3 rounded-xl font-medium text-white bg-red-600 hover:bg-red-700 shadow-md hover:shadow-lg transition-all active:scale-95"
                >
                  Apagar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Erro Premium para Sincronização de Histórico */}
      {historySyncError && (
        <div className="fixed inset-0 z-[99999] bg-black/40 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white/95 dark:bg-[#111b21]/95 backdrop-blur-md w-full max-w-md rounded-[28px] shadow-2xl overflow-hidden border border-black/5 dark:border-white/10 animate-in zoom-in-95 slide-in-from-bottom-4 duration-300">
            <div className="p-6 bg-gradient-to-br from-amber-500/10 to-transparent dark:from-amber-500/5 flex flex-col items-center text-center">
              <div className="w-16 h-16 rounded-3xl bg-amber-500/15 dark:bg-amber-500/10 flex items-center justify-center mb-4 border border-amber-500/20 shadow-inner animate-pulse">
                <History size={32} className="text-amber-500" />
              </div>
              <h2 className="text-xl font-bold text-gray-800 dark:text-gray-100 mb-2.5">
                {historySyncError.title}
              </h2>
              <p className="text-sm text-gray-600 dark:text-gray-300 leading-relaxed mb-6 whitespace-pre-line px-2">
                {historySyncError.message}
              </p>
              
              <div className="flex w-full gap-3">
                <button
                  onClick={() => setHistorySyncError(null)}
                  className="flex-1 py-3.5 rounded-2xl font-semibold text-white bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 shadow-md hover:shadow-amber-500/25 transition-all hover:scale-[1.02] active:scale-95 duration-200"
                >
                  Entendi
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Monitoramento (Log 48s) */}
      {showLog48Modal && (
        <div className="fixed inset-0 z-[99999] bg-black/60 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white/95 dark:bg-[#1c2730]/95 backdrop-blur-2xl w-full max-w-4xl h-[85vh] rounded-[32px] border border-blue-500/20 dark:border-white/10 shadow-2xl overflow-hidden animate-in zoom-in-95 slide-in-from-bottom-4 duration-300 flex flex-col">
            
            {/* Header */}
            <div className="p-6 border-b border-gray-100 dark:border-white/5 bg-gradient-to-r from-blue-500/10 to-transparent flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-blue-500/20 flex items-center justify-center text-blue-600 dark:text-blue-400 shadow-inner">
                  <Terminal size={20} className="animate-pulse" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-gray-800 dark:text-gray-100">
                    Monitoramento Avançado (Log 48s)
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400 font-sans">
                    Logs pós-conexão para identificação de loops e falhas
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleRefreshLogs}
                  disabled={loadingMonitoringLogs}
                  className="text-gray-500 hover:text-blue-500 dark:text-gray-400 dark:hover:text-blue-400 transition-all p-2 rounded-xl hover:bg-gray-100 dark:hover:bg-white/5 disabled:opacity-50"
                  title="Atualizar Logs"
                >
                  <RefreshCw size={16} className={loadingMonitoringLogs ? "animate-spin" : ""} />
                </button>
                <button 
                  onClick={() => setShowLog48Modal(null)}
                  className="text-gray-400 hover:text-red-500 transition-all p-2 rounded-xl hover:bg-gray-100 dark:hover:bg-white/5"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Main Log List / Content */}
            <div className="flex-1 overflow-y-auto p-6 font-sans flex flex-col gap-4">
              {loadingMonitoringLogs ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-3">
                  <Loader2 size={32} className="text-blue-500 animate-spin" />
                  <p className="text-sm text-gray-500 dark:text-gray-400 font-medium">Carregando logs de rastreamento do Supabase...</p>
                </div>
              ) : monitoringLogs.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center p-8">
                  <Clock size={40} className="text-gray-300 dark:text-gray-600 animate-bounce" />
                  <h3 className="text-base font-bold text-gray-700 dark:text-gray-300">Nenhum log encontrado</h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400 max-w-sm">
                    Não há logs de monitoramento ativos para esta instância. Certifique-se de que a instância foi conectada ou reconectada recentemente para iniciar a janela de 48h.
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <div className="text-xs font-bold text-gray-500 dark:text-gray-400 flex justify-between items-center bg-gray-50 dark:bg-white/5 p-3 rounded-xl border border-gray-100 dark:border-white/5">
                    <span>Exibindo {monitoringLogs.length} eventos registrados</span>
                    <span className="text-blue-600 dark:text-blue-400">Status da Janela: Ativa (48h pós-conexão)</span>
                  </div>
                  
                  <div className="flex flex-col gap-2.5">
                    {monitoringLogs.map((log) => {
                      let badgeColor = "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300";
                      if (log.event_type.includes('error') || log.event_type.includes('failed')) {
                        badgeColor = "bg-rose-100 text-rose-700 dark:bg-rose-950/30 dark:text-rose-400";
                      } else if (log.event_type.includes('success') || log.event_type.includes('established')) {
                        badgeColor = "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400";
                      } else if (log.event_type.includes('start') || log.event_type.includes('processing')) {
                        badgeColor = "bg-blue-100 text-blue-700 dark:bg-blue-950/30 dark:text-blue-400";
                      }

                      return (
                        <div key={log.id} className="p-4 rounded-2xl bg-white dark:bg-[#1a232a]/40 border border-gray-100 dark:border-white/5 flex flex-col gap-2 hover:border-blue-500/20 dark:hover:border-white/10 transition-all">
                          <div className="flex items-center justify-between gap-4">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className={`text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded-md shrink-0 ${badgeColor}`}>
                                {log.event_type}
                              </span>
                              <span className="text-xs font-bold text-gray-800 dark:text-gray-200 truncate">
                                {log.details?.chat_jid || log.details?.jid || 'Sistema'}
                              </span>
                            </div>
                            <span className="text-[10px] text-gray-500 dark:text-gray-400 font-medium shrink-0">
                              {new Date(log.created_at).toLocaleString()}
                            </span>
                          </div>
                          
                          <div className="text-[11px] font-mono bg-gray-50 dark:bg-black/30 p-2.5 rounded-xl text-gray-600 dark:text-gray-300 overflow-x-auto whitespace-pre-wrap leading-relaxed max-h-40 border border-gray-100/50 dark:border-white/5">
                            {JSON.stringify(log.details, null, 2)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            
            {/* Footer */}
            <div className="p-6 border-t border-gray-100 dark:border-white/5 bg-gray-50/50 dark:bg-black/20 flex justify-end shrink-0">
              <button
                type="button"
                onClick={() => setShowLog48Modal(null)}
                className="bg-gray-100 dark:bg-white/5 hover:bg-gray-200 dark:hover:bg-white/10 text-gray-800 dark:text-gray-200 px-6 py-2.5 rounded-2xl text-xs font-bold transition-all"
              >
                Fechar Painel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Premium de Confirmação e Atribuição de Implantação Completa CRM */}
      {showImplantacaoModal && (
        <div className="fixed inset-0 z-[99999] bg-black/60 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white/95 dark:bg-[#1e2b34]/95 backdrop-blur-2xl w-full max-w-md rounded-[32px] border border-emerald-500/20 dark:border-white/10 shadow-2xl overflow-hidden animate-in zoom-in-95 slide-in-from-bottom-4 duration-300 flex flex-col">
            
            {/* Header com gradiente sutil de emerald */}
            <div className="p-6 border-b border-gray-100 dark:border-white/5 bg-gradient-to-r from-emerald-500/10 to-transparent flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shadow-inner">
                  <Sparkles size={20} className="animate-pulse" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-gray-800 dark:text-gray-100">
                    Implantação Completa
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400 font-sans">
                    Geração automática de checklist de 5 dias
                  </p>
                </div>
              </div>
              <button 
                type="button"
                onClick={() => setShowImplantacaoModal(false)}
                className="text-gray-400 hover:text-red-500 transition-all p-1 hover:scale-110"
              >
                <X size={16} />
              </button>
            </div>

            {/* Conteúdo Central do Modal */}
            <div className="p-6 flex flex-col gap-5">
              <p className="text-sm text-gray-600 dark:text-gray-300 leading-relaxed font-sans font-medium">
                Deseja criar automaticamente as 5 tarefas do checklist de <b>'Implantação Completa'</b> para este cliente? As tarefas serão inseridas como anotações internas CRM.
              </p>

              {/* Seletor de Agentes Responsáveis */}
              <div className="flex flex-col gap-2 w-full text-left font-sans">
                <label className="text-xs font-black text-emerald-700 dark:text-emerald-400 uppercase tracking-widest">
                  Atribuir tarefas ao agente:
                </label>
                <div className="relative flex items-center w-full">
                  <select
                    value={implantacaoSelectedAgent || ''}
                    onChange={(e) => setImplantacaoSelectedAgent(e.target.value || null)}
                    className="w-full bg-[#f0f2f5] dark:bg-[#202c33] border border-emerald-500/20 dark:border-white/5 rounded-2xl px-4 py-3.5 text-sm text-gray-800 dark:text-gray-100 outline-none focus:border-emerald-500 transition-all cursor-pointer font-bold appearance-none"
                  >
                    <option value="" className="font-bold text-gray-500 dark:bg-[#202c33]">Qualquer Operador</option>
                    {agents.map((agent: any) => (
                      <option key={agent.id} value={agent.id || agent.user_id} className="font-bold dark:bg-[#202c33]">
                        👤 {agent.full_name || agent.email}
                      </option>
                    ))}
                  </select>
                  <div className="absolute right-4 pointer-events-none text-emerald-600 dark:text-emerald-400">
                    <ChevronDown size={16} />
                  </div>
                </div>
              </div>
            </div>

            {/* Rodapé do Modal */}
            <div className="px-6 py-5 bg-gray-50/50 dark:bg-black/20 border-t border-gray-100 dark:border-white/5 flex gap-3 justify-end shrink-0">
              <button
                type="button"
                onClick={() => setShowImplantacaoModal(false)}
                className="px-5 py-3 rounded-2xl text-sm font-semibold text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-white bg-[#f0f2f5] dark:bg-[#202c33] border border-transparent hover:border-gray-200 dark:hover:border-white/10 transition-all active:scale-95"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmImplantacaoModel}
                className="px-6 py-3 rounded-2xl text-sm font-extrabold text-white bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 shadow-md hover:shadow-emerald-500/20 transition-all active:scale-95 hover:scale-[1.01]"
              >
                Gerar e Atribuir
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Edição de Notas Internas / Tarefas CRM (Design Ultra-Premium) */}
      {editingNote && (
        <div className="fixed inset-0 z-[99999] bg-black/60 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white/95 dark:bg-[#1e2b34]/95 backdrop-blur-2xl w-full max-w-2xl rounded-[32px] border border-amber-500/20 dark:border-white/10 shadow-2xl overflow-hidden animate-in zoom-in-95 slide-in-from-bottom-4 duration-300 flex flex-col max-h-[90vh]">
            
            {/* Header com gradiente sutil e design premium */}
            <div className="p-6 border-b border-gray-100 dark:border-white/5 bg-gradient-to-r from-amber-500/10 to-transparent flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-amber-500/20 flex items-center justify-center text-amber-600 dark:text-amber-400 shadow-inner">
                  <Edit2 size={20} />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-gray-800 dark:text-gray-100">
                    Editar Anotação Interna
                  </h2>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Modifique o texto, checklist ou atribuição da tarefa CRM
                  </p>
                </div>
              </div>
              <button 
                onClick={() => setEditingNote(null)}
                className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 bg-black/5 dark:bg-white/5 hover:bg-black/10 dark:hover:bg-white/10 rounded-full transition-all"
              >
                <X size={18} />
              </button>
            </div>

            {/* Corpo do Modal - Scrollable se necessário */}
            <div className="p-6 flex-1 overflow-y-auto space-y-5 custom-scrollbar bg-gray-50/30 dark:bg-[#0c1317]/30">
              
              {/* Seletor de Tipo de Nota (Anotação Simples vs Tarefa CRM) */}
              <div className="flex items-center justify-between p-4 bg-white/50 dark:bg-[#111b21]/50 backdrop-blur-md rounded-2xl border border-black/5 dark:border-white/5 shadow-sm">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-amber-500/15 flex items-center justify-center text-amber-500">
                    <CheckSquare size={16} />
                  </div>
                  <div>
                    <span className="text-sm font-semibold text-gray-700 dark:text-gray-200">Transformar em Tarefa CRM</span>
                    <p className="text-[11px] text-gray-500 dark:text-gray-400">Habilita checklist e operador responsável</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setEditNoteIsTask(!editNoteIsTask)}
                  className={cn(
                    "w-12 h-6 rounded-full p-0.5 transition-all duration-300 focus:outline-none",
                    editNoteIsTask ? "bg-amber-500" : "bg-gray-300 dark:bg-gray-700"
                  )}
                >
                  <div className={cn(
                    "w-5 h-5 rounded-full bg-white shadow-md transform transition-all duration-300",
                    editNoteIsTask ? "translate-x-6" : "translate-x-0"
                  )} />
                </button>
              </div>

              {/* Seletor de Operador (Apenas se for Tarefa CRM) */}
              {editNoteIsTask && (
                <div className="space-y-2 animate-in slide-in-from-top-3 duration-300">
                  <label className="text-xs font-black uppercase tracking-wider text-gray-500 dark:text-gray-400">Atribuir a um Operador</label>
                  <div className="relative">
                    <select
                      value={editNoteAssignedTo || ''}
                      onChange={(e) => setEditNoteAssignedTo(e.target.value || null)}
                      className="w-full p-3.5 pl-10 bg-white/70 dark:bg-[#202c33]/70 backdrop-blur-md border border-gray-200 dark:border-white/10 rounded-2xl text-sm outline-none focus:ring-2 focus:ring-amber-500/30 text-gray-800 dark:text-gray-100 appearance-none shadow-sm transition-all font-bold"
                    >
                      <option value="" className="bg-white dark:bg-[#192231] text-slate-600 dark:text-slate-300">Nenhum operador atribuído</option>
                      {agents.map(agent => (
                        <option key={agent.id} value={agent.id} className="bg-white dark:bg-[#192231] text-slate-900 dark:text-slate-100 font-bold">
                          {agent.full_name || agent.email}
                        </option>
                      ))}
                    </select>
                    <User size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                    <ChevronDown size={16} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                  </div>
                </div>
              )}

              {/* Editor de Texto Poderoso (Markdown) para o Modal */}
              <div className="space-y-2">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <label className="text-xs font-black uppercase tracking-wider text-gray-500 dark:text-gray-400">Anotação Interna (Markdown)</label>
                  
                  {/* Barra de Ferramentas e Alternador */}
                  <div className="flex flex-wrap items-center gap-2">
                    {!editNotePreviewMode && (
                      <div className="flex items-center bg-black/5 dark:bg-black/20 rounded-xl p-0.5 border border-black/5 dark:border-white/5 shadow-inner">
                        <button
                          type="button"
                          onClick={() => insertMarkdownTagInEdit('bold')}
                          className="p-1.5 text-gray-500 dark:text-gray-400 hover:text-amber-500 dark:hover:text-amber-400 transition-colors"
                          title="Negrito"
                        >
                          <strong className="font-extrabold text-[13px] px-1">B</strong>
                        </button>
                        <button
                          type="button"
                          onClick={() => insertMarkdownTagInEdit('italic')}
                          className="p-1.5 text-gray-500 dark:text-gray-400 hover:text-amber-500 dark:hover:text-amber-400 transition-colors"
                          title="Itálico"
                        >
                          <em className="italic text-[13px] px-1">I</em>
                        </button>
                        <button
                          type="button"
                          onClick={() => insertMarkdownTagInEdit('strikethrough')}
                          className="p-1.5 text-gray-500 dark:text-gray-400 hover:text-amber-500 dark:hover:text-amber-400 transition-colors"
                          title="Tachado"
                        >
                          <span className="line-through text-[13px] px-0.5">S</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => insertMarkdownTagInEdit('code')}
                          className="p-1.5 text-gray-500 dark:text-gray-400 hover:text-amber-500 dark:hover:text-amber-400 transition-colors"
                          title="Bloco de Código"
                        >
                          <Terminal size={14} className="mx-0.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => insertMarkdownTagInEdit('bullet_list')}
                          className="p-1.5 text-gray-500 dark:text-gray-400 hover:text-amber-500 dark:hover:text-amber-400 transition-colors"
                          title="Lista com Marcadores"
                        >
                          <span className="font-black text-[13px] px-1">-</span>
                        </button>
                        
                        <div className="w-px h-4 bg-black/10 dark:bg-white/10 mx-1"></div>
                        
                        {/* Templates rápidos no Modal */}
                        <div className="relative group/edit-tmpl">
                          <button
                            type="button"
                            className="p-1.5 text-xs text-gray-500 dark:text-gray-400 hover:text-amber-500 dark:hover:text-amber-400 flex items-center gap-0.5 font-bold px-2 select-none"
                          >
                            <CalendarClock size={12} /> Templates
                          </button>
                          <div className="absolute bottom-full right-0 mb-1 hidden group-hover/edit-tmpl:block bg-white dark:bg-[#202c33] border border-gray-100 dark:border-white/10 rounded-xl shadow-xl w-44 overflow-hidden z-[110] animate-in fade-in duration-150">
                            <button
                              type="button"
                              onClick={() => insertMarkdownTagInEdit('', '\n### 📅 Ata de Reunião\n- **Data/Hora**: \n- **Pautas Discutidas**:\n  - \n- **Decisões Tomadas**:\n  - \n- **Próximos Passos**:\n  - \n')}
                              className="w-full text-left px-3 py-2 text-[10px] text-gray-700 dark:text-gray-200 hover:bg-amber-500/10 transition-colors font-bold flex items-center gap-1.5"
                            >
                              <span>📅</span> Ata de Reunião
                            </button>
                            <button
                              type="button"
                              onClick={() => insertMarkdownTagInEdit('', '\n### 👤 Perfil do Lead / Cliente\n- **Dores/Necessidades**: \n- **Potencial de Compra**: \n- **Produtos de Interesse**: \n- **Observações**: \n')}
                              className="w-full text-left px-3 py-2 text-[10px] text-gray-700 dark:text-gray-200 hover:bg-amber-500/10 transition-colors font-bold flex items-center gap-1.5"
                            >
                              <span>👤</span> Perfil do Lead
                            </button>
                            <button
                              type="button"
                              onClick={() => insertMarkdownTagInEdit('', '\n### 🚨 TAREFA CRÍTICA / URGENTE\n- **Objetivo Principal**: \n- **Prazo Estimado**: \n- **Observação**: \n')}
                              className="w-full text-left px-3 py-2 text-[10px] text-gray-700 dark:text-gray-200 hover:bg-amber-500/10 transition-colors font-bold flex items-center gap-1.5"
                            >
                              <span>🚨</span> Tarefa Crítica
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                    
                    <div className="flex items-center bg-black/5 dark:bg-black/20 rounded-xl p-0.5 border border-black/5 dark:border-white/5 shadow-inner">
                      <button
                        type="button"
                        onClick={() => setEditNotePreviewMode(false)}
                        className={cn(
                          "px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all select-none font-bold",
                          !editNotePreviewMode
                            ? "bg-amber-500 text-white shadow-sm font-black"
                            : "text-gray-500 dark:text-gray-400 hover:text-amber-700 dark:hover:text-amber-400"
                        )}
                      >
                        Editar
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditNotePreviewMode(true)}
                        className={cn(
                          "px-2.5 py-1 rounded-lg text-[9px] font-black uppercase tracking-wider transition-all select-none font-bold",
                          editNotePreviewMode
                            ? "bg-amber-500 text-white shadow-sm font-black"
                            : "text-gray-500 dark:text-gray-400 hover:text-amber-700 dark:hover:text-amber-400"
                        )}
                      >
                        Visualizar
                      </button>
                    </div>
                  </div>
                </div>
                
                {editNotePreviewMode ? (
                  <div className="w-full min-h-[140px] max-h-[250px] overflow-y-auto p-4 bg-white/50 dark:bg-[#111b21]/50 backdrop-blur-md rounded-2xl border border-gray-200 dark:border-white/10 shadow-inner select-text">
                    {renderMarkdownPreview(editNoteText)}
                  </div>
                ) : (
                  <textarea
                    id="edit-note-textarea"
                    rows={5}
                    value={editNoteText}
                    onChange={(e) => setEditNoteText(e.target.value)}
                    placeholder="Escreva a anotação com formatação Markdown..."
                    className="w-full p-4 bg-white/70 dark:bg-[#202c33]/70 backdrop-blur-md border border-gray-200 dark:border-white/10 rounded-2xl text-sm outline-none focus:ring-2 focus:ring-amber-500/30 text-gray-800 dark:text-gray-100 shadow-sm transition-all resize-none leading-relaxed"
                  />
                )}
              </div>

              {/* Checklist da Tarefa CRM (Apenas se for Tarefa CRM) */}
              {editNoteIsTask && (
                <div className="space-y-3 animate-in slide-in-from-top-3 duration-300">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-black uppercase tracking-wider text-gray-500 dark:text-gray-400 flex items-center gap-1.5">
                      <CheckSquare size={14} className="text-amber-500" /> Itens do Checklist
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setEditNoteChecklist([
                          ...editNoteChecklist,
                          { id: 'temp_' + Date.now(), text: '', completed: false }
                        ]);
                        setTimeout(() => {
                          const idx = editNoteChecklist.length;
                          const input = document.getElementById(`edit-checklist-item-${idx}`) as HTMLInputElement;
                          if (input) input.focus();
                        }, 50);
                      }}
                      className="px-2.5 py-1 bg-amber-500/10 hover:bg-amber-500/20 text-amber-600 dark:text-amber-400 text-xs font-extrabold rounded-lg flex items-center gap-1 transition-all active:scale-95 border border-amber-500/10"
                    >
                      <Plus size={12} /> Adicionar Item
                    </button>
                  </div>
                  
                  {editNoteChecklist.length === 0 ? (
                    <div className="p-6 text-center text-gray-400 dark:text-gray-500 italic text-xs bg-white/30 dark:bg-[#111b21]/30 rounded-2xl border border-dashed border-gray-200 dark:border-white/5">
                      Nenhum item no checklist. Clique em "+ Adicionar Item" ou pressione Enter no teclado.
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-[220px] overflow-y-auto pr-1 custom-scrollbar">
                      {editNoteChecklist.map((item, idx) => (
                        <div 
                          key={item.id || idx} 
                          className="flex items-center gap-3 p-2 bg-white/60 dark:bg-[#111b21]/60 backdrop-blur-md rounded-xl border border-black/5 dark:border-white/5 hover:border-amber-500/15 dark:hover:border-white/10 transition-all shadow-sm group"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              const newChecklist = [...editNoteChecklist];
                              newChecklist[idx].completed = !newChecklist[idx].completed;
                              setEditNoteChecklist(newChecklist);
                            }}
                            className={cn(
                              "w-5 h-5 rounded-md flex items-center justify-center border transition-all active:scale-90",
                              item.completed
                                ? "bg-emerald-500 border-emerald-500 text-white"
                                : "border-gray-300 dark:border-gray-600 hover:border-amber-500"
                            )}
                          >
                            {item.completed && <Check size={12} strokeWidth={3} />}
                          </button>
                          
                          <input
                            id={`edit-checklist-item-${idx}`}
                            type="text"
                            value={item.text}
                            onChange={(e) => {
                              const newChecklist = [...editNoteChecklist];
                              newChecklist[idx].text = e.target.value;
                              setEditNoteChecklist(newChecklist);
                            }}
                            onPaste={(e) => {
                              const pastedText = e.clipboardData.getData('text');
                              if (pastedText && (pastedText.includes('\n') || pastedText.includes('\r'))) {
                                e.preventDefault();
                                const parsed = parseChecklistText(pastedText);
                                if (parsed.length > 0) {
                                  const newItems = parsed.map((t, i) => ({
                                    id: 'temp_' + Date.now() + '_' + i,
                                    text: t,
                                    completed: false
                                  }));
                                  const newChecklist = [...editNoteChecklist];
                                  if (!newChecklist[idx]?.text?.trim()) {
                                    newChecklist.splice(idx, 1, ...newItems);
                                  } else {
                                    newChecklist.splice(idx + 1, 0, ...newItems);
                                  }
                                  setEditNoteChecklist(newChecklist);
                                }
                              }
                            }}
                            onKeyDown={(e) => handleEditChecklistKeyDown(e, idx)}
                            placeholder="Descreva a sub-tarefa..."
                            className={cn(
                              "flex-1 bg-transparent border-none outline-none text-sm text-gray-800 dark:text-gray-100 placeholder:text-gray-400 transition-all font-semibold",
                              item.completed && "line-through opacity-50"
                            )}
                          />

                          <button
                            type="button"
                            onClick={() => {
                              const newChecklist = editNoteChecklist.filter((_, i) => i !== idx);
                              setEditNoteChecklist(newChecklist);
                            }}
                            className="p-1.5 text-gray-400 hover:text-red-500 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/20 rounded-lg opacity-0 group-hover:opacity-100 transition-all"
                            title="Remover Item"
                          >
                            <X size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

            </div>

            {/* Base de Ação com Gradiente Sutil e Lixeira Vermelha */}
            <div className="p-5 bg-gray-50/80 dark:bg-[#111b21]/80 backdrop-blur-md border-t border-gray-100 dark:border-white/5 flex items-center justify-between shrink-0">
              
              {/* Botão de Excluir Nota (Com Confirmação integrada e design de atenção) */}
              {showDeleteConfirm ? (
                <div className="flex items-center gap-2 bg-red-500/10 dark:bg-red-950/20 p-1.5 pl-3 rounded-2xl border border-red-500/20 animate-in slide-in-from-left-3 duration-200">
                  <span className="text-[11px] font-bold text-red-600 dark:text-red-400">Excluir para sempre?</span>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!editingNote || !activeChatId) return;
                      await useChatStore.getState().deleteInternalNote(editingNote.id, activeChatId);
                      setEditingNote(null);
                      setShowDeleteConfirm(false);
                    }}
                    className="px-3 py-1 bg-red-600 hover:bg-red-700 text-white font-bold text-[10px] uppercase rounded-xl transition-all shadow-sm"
                  >
                    Confirmar
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDeleteConfirm(false)}
                    className="px-2.5 py-1 text-gray-500 dark:text-gray-400 font-bold text-[10px] uppercase hover:bg-black/5 dark:hover:bg-white/5 rounded-xl transition-all"
                  >
                    Não
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowDeleteConfirm(true)}
                  className="w-10 h-10 flex items-center justify-center text-gray-400 hover:text-red-500 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/20 border border-transparent hover:border-red-200 dark:hover:border-red-900/40 rounded-2xl transition-all shadow-sm shrink-0 group"
                  title="Excluir Nota Interna"
                >
                  <Trash2 size={18} className="group-hover:scale-110 transition-transform" />
                </button>
              )}

              {/* Botões de Salvar / Cancelar */}
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setEditingNote(null)}
                  className="px-5 py-2.5 rounded-2xl font-bold text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-white/10 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (!editingNote) return;
                    // Filtrar itens em branco de forma inteligente antes de salvar no banco
                    const cleanChecklist = editNoteChecklist.filter(item => typeof item?.text === 'string' && item.text.trim() !== '');
                    await useChatStore.getState().editInternalNote(
                      editingNote.id,
                      editNoteText,
                      editNoteIsTask,
                      editNoteAssignedTo,
                      cleanChecklist
                    );
                    setEditingNote(null);
                  }}
                  className="px-6 py-3 rounded-2xl font-bold text-xs text-white bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-600 hover:to-amber-700 disabled:opacity-50 disabled:cursor-not-allowed shadow-md hover:shadow-lg transition-all active:scale-95 flex items-center gap-2"
                >
                  <Check size={14} /> Salvar Alterações
                </button>
              </div>
            </div>

          </div>
        </div>
      )}

      {/* Modal Premium de Visualização das Tarefas do Contato [CRM] */}
      {selectedContactForTasks && (() => {
        const contact = selectedContactForTasks;
        const getCleanId = (id: string) => id.includes('_') ? id.split('_')[0] : id;
        const contactTasks = globalActiveTasks.filter(t => 
          getCleanId(t.contactId) === getCleanId(contact.id)
        );
        
        return (
          <div className="fixed inset-0 z-[99999] bg-black/60 backdrop-blur-md flex items-center justify-center p-4 animate-in fade-in duration-200">
            <div className="bg-white/95 dark:bg-[#1e2b34]/95 backdrop-blur-2xl w-full max-w-lg rounded-[32px] border border-amber-500/25 dark:border-white/10 shadow-2xl overflow-hidden animate-in zoom-in-95 slide-in-from-bottom-4 duration-300 flex flex-col max-h-[85vh]">
              
              {/* Header com gradiente sutil de âmbar */}
              <div className="p-6 border-b border-gray-100 dark:border-white/5 bg-gradient-to-r from-amber-500/10 to-transparent flex items-center justify-between shrink-0">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-amber-500/20 flex items-center justify-center text-amber-600 dark:text-amber-400 shadow-inner">
                    <ClipboardList size={20} className="animate-pulse" />
                  </div>
                  <div>
                    <h2 className="text-lg font-bold text-gray-800 dark:text-gray-100 font-sans">
                      Tarefas CRM do Contato
                    </h2>
                    <p className="text-xs text-gray-500 dark:text-gray-400 font-sans">
                      Lista de anotações internas ativas
                    </p>
                  </div>
                </div>
                <button 
                  type="button"
                  onClick={() => setSelectedContactForTasks(null)}
                  className="text-gray-400 hover:text-red-500 transition-all p-1 hover:scale-110"
                >
                  <X size={16} />
                </button>
              </div>

              {/* Selo Identificador do Contato */}
              <div className="px-6 pt-4 shrink-0">
                <div className="flex items-center gap-3 bg-amber-500/5 dark:bg-amber-500/10 border border-amber-500/15 p-3.5 rounded-2xl">
                  <img 
                    src={contact.avatar} 
                    className="w-10 h-10 rounded-full object-cover shadow-sm border border-amber-500/10" 
                    onError={(e) => {
                      e.currentTarget.src = `https://ui-avatars.com/api/?name=${encodeURIComponent(getContactDisplayName(contact.custom_name || contact.name, contact.push_name, contact.phone))}&background=random&color=fff`;
                    }}
                  />
                  <div className="flex flex-col min-w-0">
                    <span className="font-bold text-gray-800 dark:text-gray-100 text-sm truncate">
                      {getContactDisplayName(contact.custom_name || contact.name, contact.push_name, contact.phone)}
                    </span>
                    <span className="text-[9px] text-amber-700 dark:text-amber-400 font-black uppercase tracking-widest mt-0.5">
                      {contactTasks.length} {contactTasks.length === 1 ? 'tarefa ativa pendente' : 'tarefas ativas pendentes'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Corpo com a listagem de tarefas ativas */}
              <div className="flex-1 overflow-y-auto p-6 space-y-4 custom-scrollbar">
                {contactTasks.length === 0 ? (
                  <div className="p-10 text-center text-gray-400 dark:text-gray-500 italic text-xs bg-gray-50/50 dark:bg-black/20 rounded-3xl border border-dashed border-gray-200 dark:border-white/5 flex flex-col items-center gap-3 animate-in fade-in duration-300">
                    <span className="text-2xl animate-bounce">🎉</span>
                    <span>Nenhuma tarefa ativa para este contato no momento.</span>
                  </div>
                ) : (
                  contactTasks.map((task) => {
                    return (
                      <div 
                        key={task.noteId} 
                        className="p-4 bg-gray-50/70 dark:bg-[#202c33]/70 backdrop-blur-md rounded-2xl border border-black/5 dark:border-white/5 flex flex-col gap-3 shadow-sm hover:border-amber-500/15 dark:hover:border-white/10 transition-all group/task"
                      >
                        {/* Autor e data */}
                        <div className="flex items-center justify-between border-b border-black/5 dark:border-white/5 pb-2 text-[10px] text-gray-400 font-sans">
                          <span className="font-bold flex items-center gap-1">
                            👤 Criador: {task.createdByName || 'Agente'}
                          </span>
                          <span className="font-medium">
                            {format(new Date(task.timestamp), 'dd/MM/yyyy HH:mm')}
                          </span>
                        </div>

                        {/* Texto descritivo da tarefa */}
                        <div className="text-xs text-gray-700 dark:text-gray-200 font-medium whitespace-pre-wrap leading-relaxed select-text font-sans">
                          {renderMarkdownPreview(task.text)}
                        </div>

                        {/* Checklist da tarefa se houver */}
                        {task.checklistItems && task.checklistItems.length > 0 && (
                          <div className="mt-1 space-y-2 border-t border-black/5 dark:border-white/5 pt-2">
                            <span className="text-[9px] font-black uppercase tracking-wider text-gray-500 dark:text-gray-400 flex items-center gap-1.5 select-none font-sans">
                              <CheckSquare size={11} className="text-amber-500 animate-pulse" /> Checklist CRM ({task.checklistItems.filter((i: any) => i.completed).length}/{task.checklistItems.length})
                            </span>
                            
                            <div className="space-y-1.5 pl-0.5">
                              {task.checklistItems.map((item: any, idx: number) => {
                                return (
                                  <div 
                                    key={idx} 
                                    className="flex items-center gap-2 p-1.5 hover:bg-black/5 dark:hover:bg-white/5 rounded-lg transition-colors select-none font-sans"
                                  >
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        // Modifica o item localmente de forma instantânea para feedback reativo imediato
                                        const updatedChecklist = [...task.checklistItems];
                                        updatedChecklist[idx].completed = !updatedChecklist[idx].completed;
                                        
                                        // Chama a mutação do chatStore
                                        await useChatStore.getState().toggleChecklistItem(
                                          task.contactId,
                                          task.noteId,
                                          idx
                                        );
                                      }}
                                      className={cn(
                                        "w-4.5 h-4.5 rounded flex items-center justify-center border transition-all active:scale-90 shrink-0",
                                        item.completed
                                          ? "bg-emerald-500 border-emerald-500 text-white"
                                          : "border-gray-300 dark:border-gray-600 hover:border-amber-500 bg-transparent"
                                      )}
                                    >
                                      {item.completed && <Check size={10} strokeWidth={3} />}
                                    </button>
                                    <span className={cn(
                                      "text-xs font-semibold text-gray-700 dark:text-gray-200 truncate",
                                      item.completed && "line-through opacity-50 font-normal"
                                    )}>
                                      {item.text}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* Botão de Ir para a conversa e focar na Timeline */}
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedContactForTasks(null);
                            handleSelectTask(task.contactId, task.noteId, task.instanceId);
                          }}
                          className="mt-1 w-full py-2 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-400 font-extrabold text-[10px] uppercase rounded-xl border border-amber-500/10 hover:border-amber-500/30 flex items-center justify-center gap-1.5 shadow-sm active:scale-[0.98] transition-all font-sans"
                        >
                          Ir Para a Conversa & Focar na Timeline 🔍
                        </button>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Rodapé do Modal */}
              <div className="px-6 py-5 bg-gray-50/50 dark:bg-black/20 border-t border-gray-100 dark:border-white/5 flex justify-end shrink-0">
                <button
                  type="button"
                  onClick={() => setSelectedContactForTasks(null)}
                  className="px-6 py-2.5 rounded-2xl text-xs font-bold text-gray-600 dark:text-gray-300 bg-[#f0f2f5] dark:bg-[#202c33] hover:bg-gray-200 dark:hover:bg-white/10 active:scale-95 transition-all shadow-sm font-sans"
                >
                  Fechar
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Toast Premium Flutuante para Feedback de Resposta Pronta */}
      {quickReplyToast && (
        <div className="fixed top-6 right-6 z-[999999] animate-in fade-in slide-in-from-top-4 slide-in-from-right-4 duration-300">
          <div className="bg-white/80 dark:bg-[#111b21]/80 backdrop-blur-xl border border-emerald-500/20 dark:border-emerald-500/30 rounded-3xl p-5 shadow-2xl flex items-center gap-4 max-w-sm transition-all duration-300 hover:shadow-emerald-500/10">
            {/* Ícone Pulsante */}
            <div className="w-12 h-12 bg-emerald-500/10 dark:bg-emerald-500/20 rounded-2xl flex items-center justify-center text-emerald-500 shrink-0 shadow-sm border border-emerald-500/20 animate-pulse">
              <Sparkles className="w-6 h-6 animate-spin" style={{ animationDuration: '3s' }} />
            </div>
            
            {/* Texto Informativo */}
            <div className="flex-1 min-w-0">
              <h4 className="text-xs uppercase font-extrabold tracking-wider text-emerald-600 dark:text-emerald-400">
                Resposta Pronta
              </h4>
              <p className="text-[13px] font-semibold text-gray-800 dark:text-gray-200 mt-1 truncate">
                {quickReplyToast.type === 'sent' 
                  ? `Atalho ${quickReplyToast.shortcut} enviado!` 
                  : `Atalho ${quickReplyToast.shortcut} colado!`}
              </p>
              <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">
                {quickReplyToast.type === 'sent' 
                  ? 'A mídia foi disparada com sucesso.' 
                  : 'Texto inserido no campo de mensagem.'}
              </p>
            </div>
            
            {/* Botão de Fechar Rápido */}
            <button
              onClick={() => setQuickReplyToast(null)}
              className="p-1 hover:bg-gray-100 dark:hover:bg-white/5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg transition-colors shrink-0"
              title="Fechar"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Modal de Compartilhar Contato da Lista */}
      {isShareContactModalOpen && (
        <div 
          className="fixed inset-0 z-[999999] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/70 backdrop-blur-md animate-in fade-in duration-200"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setIsShareContactModalOpen(false);
              setSelectedContactToShare(null);
              setContactShareSearch('');
            } else if (e.key === 'Enter' && selectedContactToShare && !isSendingContact && activeChatId) {
              const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
              setIsSendingContact(true);
              
              const textToSend = inputText.trim();
              const doShare = async () => {
                if (textToSend) {
                  await sendHumanMessage(activeChatId, textToSend, properTargetInstance as string);
                  setInputText('');
                }
                await shareContactMessage(activeChatId, selectedContactToShare, properTargetInstance as string);
              };

              doShare()
                .then(() => {
                  setIsShareContactModalOpen(false);
                  setSelectedContactToShare(null);
                  setContactShareSearch('');
                })
                .catch((err: any) => {
                  console.error('Erro ao compartilhar contato:', err);
                })
                .finally(() => {
                  setIsSendingContact(false);
                });
            }
          }}
        >
          <div className="w-full max-w-lg bg-white dark:bg-[#111b21] rounded-t-[32px] sm:rounded-3xl shadow-2xl border border-slate-200/80 dark:border-white/10 overflow-hidden flex flex-col max-h-[90vh] sm:max-h-[85vh] animate-in slide-in-from-bottom-6 sm:zoom-in-95 duration-200">
            
            {/* Cabeçalho do Modal */}
            <div className="px-6 py-4.5 bg-gradient-to-r from-slate-50 to-slate-100 dark:from-[#202c33] dark:to-[#182229] border-b border-slate-200/80 dark:border-white/10 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3.5">
                <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-emerald-600 to-teal-500 text-white flex items-center justify-center shadow-md shadow-emerald-500/20">
                  <UserCheck size={20} className="stroke-[2.2]" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-slate-100 tracking-tight flex items-center gap-2">
                    Compartilhar Contato
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 uppercase tracking-wider">
                      vCard Oficial
                    </span>
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Selecione um contato para enviar o cartão no WhatsApp
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setIsShareContactModalOpen(false);
                  setSelectedContactToShare(null);
                  setContactShareSearch('');
                }}
                className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-100 rounded-full hover:bg-slate-200/60 dark:hover:bg-white/10 transition-colors"
                title="Fechar (Esc)"
              >
                <X size={20} />
              </button>
            </div>

            {/* Banner de Mensagem Anexa (se houver texto na caixa) */}
            {inputText.trim() && (
              <div className="mx-4 mt-3 p-3 bg-emerald-500/10 dark:bg-emerald-500/15 border border-emerald-500/20 rounded-2xl flex items-center justify-between gap-2.5 animate-in fade-in duration-200 shrink-0">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-7 h-7 rounded-xl bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <MessageSquare size={14} />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300 uppercase tracking-wide">
                      Mensagem anexada ao envio
                    </p>
                    <p className="text-xs text-slate-700 dark:text-slate-200 truncate font-medium mt-0.5">
                      "{inputText.trim()}"
                    </p>
                  </div>
                </div>
                <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/15 px-2 py-0.5 rounded-lg shrink-0">
                  Será enviada junto
                </span>
              </div>
            )}

            {/* Busca de Contatos */}
            <div className="p-4 border-b border-slate-200/80 dark:border-white/5 bg-white dark:bg-[#111b21] shrink-0">
              <div className="relative flex items-center">
                <Search size={18} className="absolute left-3.5 text-slate-400 pointer-events-none" />
                <input
                  ref={contactShareInputRef}
                  type="text"
                  placeholder="Pesquise por nome, empresa ou telefone..."
                  value={contactShareSearch}
                  onChange={(e) => setContactShareSearch(e.target.value)}
                  className="w-full pl-10 pr-24 py-2.5 bg-slate-100/90 dark:bg-[#202c33] text-sm text-slate-800 dark:text-slate-100 rounded-2xl border border-transparent focus:border-emerald-500/40 focus:ring-4 focus:ring-emerald-500/10 focus:outline-none transition-all placeholder:text-slate-400 font-medium"
                />
                <div className="absolute right-3 flex items-center gap-1.5">
                  {contactShareSearch && (
                    <button
                      type="button"
                      onClick={() => setContactShareSearch('')}
                      className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 rounded-full hover:bg-slate-200 dark:hover:bg-white/10 transition-colors"
                      title="Limpar busca"
                    >
                      <X size={14} />
                    </button>
                  )}
                  <span className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 px-1.5 py-0.5 rounded-md bg-slate-200/60 dark:bg-white/5">
                    {filteredShareContacts.length}
                  </span>
                </div>
              </div>
            </div>

            {/* Lista de Contatos Disponíveis */}
            <div className="flex-1 overflow-y-auto p-3 space-y-1.5 custom-scrollbar min-h-[220px]">
              {filteredShareContacts.length === 0 ? (
                <div className="py-14 text-center text-slate-400 dark:text-slate-500 flex flex-col items-center justify-center">
                  <div className="w-14 h-14 rounded-full bg-slate-100 dark:bg-white/5 flex items-center justify-center mb-3 text-slate-400 dark:text-slate-500">
                    <UserCheck size={28} className="opacity-60" />
                  </div>
                  <p className="text-sm font-semibold text-slate-700 dark:text-slate-300">Nenhum contato encontrado</p>
                  <p className="text-xs text-slate-400 dark:text-slate-500 mt-1 max-w-[260px]">
                    {contactShareSearch ? `Nenhum resultado para "${contactShareSearch}". Tente outro termo.` : 'Nenhum contato disponível para compartilhamento.'}
                  </p>
                  {contactShareSearch && (
                    <button
                      type="button"
                      onClick={() => setContactShareSearch('')}
                      className="mt-3 text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
                    >
                      Limpar filtro de busca
                    </button>
                  )}
                </div>
              ) : (
                filteredShareContacts.slice(0, 60).map((c: any) => {
                  const isSelected = selectedContactToShare?.id === c.id;
                  const displayName = getContactDisplayName(c.custom_name || c.name, c.push_name, c.phone);
                  const initialLetters = (displayName || 'C').slice(0, 2).toUpperCase();
                  
                  // Gradiente harmônico para o avatar
                  const avatarGradients = [
                    'from-emerald-600 to-teal-500',
                    'from-blue-600 to-indigo-500',
                    'from-indigo-600 to-violet-500',
                    'from-violet-600 to-purple-500',
                    'from-amber-500 to-orange-500',
                    'from-rose-500 to-pink-500',
                    'from-cyan-600 to-blue-500'
                  ];
                  let charSum = 0;
                  for (let i = 0; i < displayName.length; i++) charSum += displayName.charCodeAt(i);
                  const gradientClass = avatarGradients[charSum % avatarGradients.length];

                  return (
                    <div
                      key={c.id}
                      onClick={() => setSelectedContactToShare(c)}
                      className={cn(
                        "flex items-center justify-between p-3 rounded-2xl cursor-pointer transition-all duration-150 select-none border group active:scale-[0.99]",
                        isSelected
                          ? "bg-emerald-500/10 dark:bg-emerald-500/15 border-emerald-500/40 dark:border-emerald-500/50 shadow-sm ring-1 ring-emerald-500/20"
                          : "bg-transparent hover:bg-slate-100/70 dark:hover:bg-white/[0.04] border-transparent text-slate-800 dark:text-slate-200"
                      )}
                    >
                      <div className="flex items-center gap-3 overflow-hidden">
                        <div className={cn(
                          "w-10 h-10 rounded-2xl font-bold flex items-center justify-center shrink-0 uppercase text-xs text-white shadow-sm transition-transform duration-200 group-hover:scale-105 bg-gradient-to-tr",
                          gradientClass
                        )}>
                          {initialLetters}
                        </div>
                        <div className="overflow-hidden flex-1">
                          <div className="flex items-center gap-2">
                            <p className={cn(
                              "text-sm font-bold truncate tracking-tight",
                              isSelected ? "text-emerald-950 dark:text-emerald-100" : "text-slate-800 dark:text-slate-100"
                            )}>
                              {displayName}
                            </p>
                            {c.fantasy_name && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.2 rounded bg-slate-200/70 dark:bg-white/10 text-slate-600 dark:text-slate-300 truncate max-w-[120px]">
                                {c.fantasy_name}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 mt-0.5">
                            <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tracking-tight flex items-center gap-1">
                              <Phone size={11} className="opacity-70" />
                              {formatPhoneNumber(c.phone)}
                            </p>
                            {c.document_number && (
                              <span className="text-[10px] text-slate-400 dark:text-slate-500 font-mono hidden sm:inline">
                                • {formatDocumentNumber(c.document_number, c.document_type)}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0 ml-2">
                        {isSelected ? (
                          <div className="w-6 h-6 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-md shadow-emerald-500/30 animate-in zoom-in duration-150">
                            <Check size={14} strokeWidth={3} />
                          </div>
                        ) : (
                          <div className="w-6 h-6 rounded-full border-2 border-slate-300 dark:border-slate-700 group-hover:border-emerald-500/50 transition-colors" />
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Rodapé do Modal */}
            <div className="p-4 bg-slate-50/90 dark:bg-[#182229] border-t border-slate-200/80 dark:border-white/10 flex items-center justify-between shrink-0 gap-3">
              <button
                type="button"
                onClick={() => {
                  setIsShareContactModalOpen(false);
                  setSelectedContactToShare(null);
                  setContactShareSearch('');
                }}
                className="px-5 py-2.5 rounded-2xl text-xs font-bold text-slate-600 dark:text-slate-300 bg-slate-200/70 dark:bg-white/5 hover:bg-slate-300/80 dark:hover:bg-white/10 transition-all active:scale-95"
              >
                Cancelar
              </button>

              <button
                type="button"
                disabled={!selectedContactToShare || !activeChatId || isSendingContact}
                onClick={async () => {
                  if (!selectedContactToShare || !activeChatId) return;
                  setIsSendingContact(true);
                  try {
                    const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
                    
                    const textToSend = inputText.trim();
                    if (textToSend) {
                      await sendHumanMessage(activeChatId, textToSend, properTargetInstance as string);
                      setInputText('');
                    }

                    await shareContactMessage(activeChatId, selectedContactToShare, properTargetInstance as string);
                    setIsShareContactModalOpen(false);
                    setSelectedContactToShare(null);
                    setContactShareSearch('');
                  } catch (err: any) {
                    console.error('Erro ao compartilhar contato:', err);
                  } finally {
                    setIsSendingContact(false);
                  }
                }}
                className="px-6 py-2.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs rounded-2xl shadow-lg shadow-emerald-600/25 transition-all flex items-center gap-2 active:scale-95"
              >
                {isSendingContact ? (
                  <>
                    <Loader2 size={16} className="animate-spin" /> Compartilhando...
                  </>
                ) : (
                  <>
                    <Send size={16} /> Compartilhar no Chat
                  </>
                )}
              </button>
            </div>

          </div>
        </div>
      )}

      {companyDetailsOpen && (
        <CompanyDetailsModal 
          isOpen={!!companyDetailsOpen} 
          onClose={() => setCompanyDetailsOpen(null)} 
          contact={companyDetailsOpen}
          onUpdateCompany={(updated) => {
            setAllCompanies(prev => prev.map(c => c.id === updated.id ? { ...c, ...updated } : c));
          }}
        />
      )}

      <CreateInboxModal 
        isOpen={isCreateInboxModalOpen} 
        onClose={() => setIsCreateInboxModalOpen(false)} 
      />

      {/* Modal: Adicionar ao RAG / Q&A Diretamente do Chat */}
      <AddRagModal
        isOpen={isAddRagModalOpen}
        onClose={() => {
          setIsAddRagModalOpen(false);
          setRagQuestionMsg(null);
          setRagAnswerMsg(null);
        }}
        initialQuestion={ragQuestionMsg?.transcription || ragQuestionMsg?.text || ''}
        initialAnswer={ragAnswerMsg?.transcription || ragAnswerMsg?.text || ''}
        initialType={ragModalInitialType}
        sourceMessageIds={[
          ...(ragQuestionMsg?.id ? [ragQuestionMsg.id] : []),
          ...(ragAnswerMsg?.id ? [ragAnswerMsg.id] : [])
        ]}
      />

      {/* Modal: Central Avançada WhatsApp Business & Baileys (18 Funcionalidades) */}
      <BaileysInstanceHubModal
        isOpen={isBaileysHubOpen}
        onClose={() => setIsBaileysHubOpen(false)}
        tenantId={tenantInfo?.id || localStorage.getItem('current_tenant_id') || ''}
        instanceId={activeChat?.instance_id || activeChannelFilter || ''}
        instanceName={connectedInstanceName || ''}
        activeChatJid={activeChat?.whatsapp_jid || activeChat?.phone || ''}
      />
      <InboxDeepAnalysisModal
        isOpen={Boolean(deepAnalysisInbox)}
        onClose={() => setDeepAnalysisInbox(null)}
        tenantId={tenantInfo?.id || localStorage.getItem('current_tenant_id') || ''}
        companyName={tenantInfo?.name}
        instanceId={deepAnalysisInbox?.id || ''}
        instanceName={deepAnalysisInbox?.name || ''}
      />

      {/* Modal 2: Criar e Enviar Enquete Nativa Clicável (Poll) */}
      {isPollModalOpen && activeChat && (
        <div className="fixed inset-0 z-[130] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4 text-white">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400">
                  <CheckSquare size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-bold">Enviar Enquete Nativa no WhatsApp</h3>
                  <p className="text-[11px] text-slate-400">O cliente vota com 1 toque diretamente na conversa</p>
                </div>
              </div>
              <button onClick={() => setIsPollModalOpen(false)} className="text-slate-400 hover:text-white">
                <X size={18} />
              </button>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1">Pergunta / Título da Enquete</label>
              <input
                type="text"
                value={pollQuestion}
                onChange={(e) => setPollQuestion(e.target.value)}
                placeholder="Ex: Como podemos ajudar você hoje?"
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-xs text-white focus:border-amber-500 outline-none"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-300">Opções Clicáveis ({pollOptions.length}/12)</label>
                {pollOptions.length < 12 && (
                  <button
                    type="button"
                    onClick={() => setPollOptions([...pollOptions, `Opção ${pollOptions.length + 1}`])}
                    className="text-[11px] font-bold text-emerald-400 hover:underline"
                  >
                    + Adicionar Opção
                  </button>
                )}
              </div>
              <div className="max-h-48 overflow-y-auto space-y-2 pr-1">
                {pollOptions.map((opt, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="text"
                      value={opt}
                      onChange={(e) => {
                        const next = [...pollOptions];
                        next[idx] = e.target.value;
                        setPollOptions(next);
                      }}
                      className="flex-1 bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                    />
                    {pollOptions.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setPollOptions(pollOptions.filter((_, i) => i !== idx))}
                        className="p-2 text-slate-500 hover:text-rose-400"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1">Quantidade Permitida de Votos</label>
              <select
                value={pollSelectableCount}
                onChange={(e) => setPollSelectableCount(Number(e.target.value))}
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
              >
                <option value={1}>Apenas 1 opção (Escolha única)</option>
                <option value={2}>Até 2 opções</option>
                <option value={3}>Até 3 opções</option>
                <option value={pollOptions.length}>Múltipla escolha livre</option>
              </select>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsPollModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-semibold text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isSendingPoll || !pollQuestion.trim()}
                onClick={async () => {
                  setIsSendingPoll(true);
                  try {
                    const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
                    const resolvedId = await resolveInstanceUuid(tenantInfo?.id || '', properTargetInstance);
                    if (!resolvedId || !tenantInfo?.id) return;
                    const res = await invokeBaileysAction(tenantInfo.id, resolvedId, 'sendPoll', {
                      jid: activeChat.whatsapp_jid || activeChat.phone,
                      name: pollQuestion.trim(),
                      values: pollOptions.filter(Boolean),
                      selectableCount: pollSelectableCount
                    });
                    if (res?.ok) {
                      setIsPollModalOpen(false);
                      setPollQuestion('');
                    } else {
                      alert(res?.error || 'Falha ao enviar enquete.');
                    }
                  } finally {
                    setIsSendingPoll(false);
                  }
                }}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-bold text-white flex items-center gap-2 cursor-pointer"
              >
                {isSendingPoll ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                Disparar Enquete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 4: Enviar Álbum de Fotos Agrupado (albumMessage) */}
      {isAlbumModalOpen && activeChat && (
        <div className="fixed inset-0 z-[130] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4 text-white">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-purple-500/20 border border-purple-500/40 flex items-center justify-center text-purple-400">
                  <Layers size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-bold">Álbum de Mídia Agrupado</h3>
                  <p className="text-[11px] text-slate-400">Agrupa várias fotos/vídeos em um único balão no WhatsApp</p>
                </div>
              </div>
              <button onClick={() => setIsAlbumModalOpen(false)} className="text-slate-400 hover:text-white">
                <X size={18} />
              </button>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1.5">Selecione de 2 a 10 Fotos ou Vídeos</label>
              <input
                type="file"
                multiple
                accept="image/*,video/*"
                onChange={(e) => {
                  const files = Array.from(e.target.files || []).slice(0, 10);
                  setAlbumFiles(files);
                }}
                className="w-full text-xs text-slate-300 file:mr-3 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-bold file:bg-purple-600 file:text-white hover:file:bg-purple-500 cursor-pointer"
              />
              {albumFiles.length > 0 && (
                <p className="text-[11px] text-emerald-400 font-semibold mt-1.5">
                  ✅ {albumFiles.length} arquivos selecionados para o álbum agrupado
                </p>
              )}
            </div>

            <div>
              <label className="text-xs font-bold text-slate-300 block mb-1">Legenda do Álbum (Opcional)</label>
              <input
                type="text"
                value={albumCaption}
                onChange={(e) => setAlbumCaption(e.target.value)}
                placeholder="Ex: Confira nossas promoções de hoje! 🍔🔥"
                className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2.5 text-xs text-white"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsAlbumModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-800 text-xs font-semibold text-slate-300"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isSendingAlbum || albumFiles.length < 2}
                onClick={async () => {
                  setIsSendingAlbum(true);
                  try {
                    const properTargetInstance = getStrictInstance(activeChat) || activeChannelFilter || connectedInstanceName;
                    const resolvedId = await resolveInstanceUuid(tenantInfo?.id || '', properTargetInstance);
                    if (!resolvedId || !tenantInfo?.id) return;
                    const uploadedMedias: { url: string; type: 'image' | 'video' }[] = [];
                    for (const f of albumFiles) {
                      const safeName = `${Date.now()}_${f.name.replace(/[^a-zA-Z0-9.\-]/g, '_')}`;
                      const path = `tenant_${tenantInfo.id}/instance_${resolvedId}/albums/${safeName}`;
                      const { error: upErr } = await supabase.storage.from('chat_media').upload(path, f, {
                        contentType: f.type,
                        upsert: false
                      });
                      if (!upErr) {
                        const { data: pub } = supabase.storage.from('chat_media').getPublicUrl(path);
                        if (pub?.publicUrl) {
                          uploadedMedias.push({
                            url: pub.publicUrl,
                            type: resolveMediaTypeFromFile(f) === 'video' ? 'video' : 'image'
                          });
                        }
                      }
                    }
                    if (uploadedMedias.length > 0) {
                      await invokeBaileysAction(tenantInfo.id, resolvedId, 'sendAlbum', {
                        jid: activeChat.whatsapp_jid || activeChat.phone,
                        medias: uploadedMedias,
                        caption: albumCaption
                      });
                      setIsAlbumModalOpen(false);
                      setAlbumFiles([]);
                      setAlbumCaption('');
                    }
                  } finally {
                    setIsSendingAlbum(false);
                  }
                }}
                className="px-5 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-xs font-bold text-white flex items-center gap-2 cursor-pointer"
              >
                {isSendingAlbum ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                Enviar Álbum ({albumFiles.length})
              </button>
            </div>
          </div>
        </div>
      )}

      {tenantInfo?.id && isScheduleMessageModalOpen && (() => {
        const targetContactForSchedule = scheduleContactOverride || activeChat;
        return (
          <ScheduleMessageModal
            isOpen={isScheduleMessageModalOpen}
            onClose={() => {
              setIsScheduleMessageModalOpen(false);
              setEditingScheduledMessage(null);
              setScheduleContactOverride(null);
            }}
            tenantId={tenantInfo.id}
            initialContact={
              targetContactForSchedule
                ? {
                    id: targetContactForSchedule.id,
                    contactId: targetContactForSchedule.contact_id || getRealContactId(targetContactForSchedule.id),
                    name: targetContactForSchedule.name || targetContactForSchedule.phone || 'Contato',
                    phone: String(targetContactForSchedule.phone || '').replace(/\D/g, ''),
                    whatsappJid:
                      targetContactForSchedule.whatsapp_jid ||
                      `${String(targetContactForSchedule.phone || '').replace(/\D/g, '')}@s.whatsapp.net`,
                    instanceId: targetContactForSchedule.instance_id || null,
                    instanceName:
                      getStrictInstance(targetContactForSchedule) || activeChannelFilter || connectedInstanceName || null
                  }
                : null
            }
            initialMessageText={
              editingScheduledMessage
                ? editingScheduledMessage.message_text
                : scheduleContactOverride && scheduleContactOverride.id !== activeChat?.id
                  ? ''
                  : inputText
            }
            initialMedia={
              pendingMediaToSend && (!scheduleContactOverride || scheduleContactOverride.id === activeChat?.id)
                ? {
                    url: pendingMediaToSend.url,
                    type: pendingMediaToSend.type,
                    name: pendingMediaToSend.name
                  }
                : null
            }
            editingItem={editingScheduledMessage}
            onScheduledSuccess={() => {
              if (!editingScheduledMessage && (!scheduleContactOverride || scheduleContactOverride.id === activeChat?.id)) {
                setInputText('');
                setWhatsappPreviewMode(false);
                setPendingMediaToSend(null);
                if (textareaRef.current) {
                  textareaRef.current.value = '';
                  textareaRef.current.style.height = 'auto';
                }
                if (activeChatId) {
                  draftsRef.current[activeChatId] = '';
                }
              }
              setScheduleContactOverride(null);
            }}
          />
        );
      })()}

      <TicketAutoResolveModal
        isOpen={isTicketAutoResolveModalOpen}
        onClose={() => setIsTicketAutoResolveModalOpen(false)}
        activeInstanceId={
          activeChannelFilter && activeChannelFilter !== 'all'
            ? (instanceCache.getId(activeChannelFilter) || activeChannelFilter)
            : null
        }
      />

      <RagReferenceInspectorModal
        isOpen={Boolean(ragInspectorMessage)}
        onClose={() => setRagInspectorMessage(null)}
        msg={ragInspectorMessage}
        tenantId={tenantInfo?.id}
        instanceId={activeChat?.instance_id || null}
        activeChat={activeChat}
        onJumpToOriginConversation={handleJumpToRagOriginConversation}
        onAlterarRaciocinio={handleOpenAlterarRaciocinio}
      />
    </div>
  );
}
