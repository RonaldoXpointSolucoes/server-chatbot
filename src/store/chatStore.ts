import { create } from 'zustand';
import { supabase, masterSupabase, ContactRow } from '../services/supabase';
import { playNotificationSound } from '../utils/AudioEngine';
import { useDevStore } from './devStore';
import {
  shouldNotifyForEvent,
  NotificationEventType,
  playSoundForBusinessEvent
} from '../services/notificationPreferences';
import { classifyIncomingRealtimeSoundEvent } from '../utils/personalSoundEvents';
import { runAiHealthCheck, AiDiagnosticsReport } from '../services/aiHealthCheckService';
import { clearLegacyGlobalRemoteStorage } from '../utils/remoteAccess.mjs';
import {
  normalizeAllowedCompanyIds,
  normalizeEmailValue,
  resolveStrictlyAuthorizedCompanyIds
} from '../utils/workspaceSwitcher.mjs';
import {
  getActiveTenantIdFromStorage,
  readCachedGlobalAiState,
  writeCachedGlobalAiState,
  resolveHydratedGlobalAiState,
  isPostgrestUpdateConfirmed
} from '../utils/globalAiPersistence.mjs';
import {
  haveTenantFieldsChanged,
  haveInstanceVisualFieldsChanged,
  haveInstanceListsChanged
} from '../utils/realtimeEditStability.mjs';
import {
  generateClientMessageId,
  hasOutboundMessageArrivedAfterAttempt
} from '../utils/mediaUploadResilience.mjs';
import {
  registerTenantContextProvider,
  primeTenantApiKeyCache
} from '../utils/engineAuthHeaders';
import {
  persistCompanySettingsPatch,
  persistCompanyColumnsUpdate
} from '../telemetry/supabaseGuard';
import {
  reportTelemetryEvent,
  globalWakeTransitionTracker,
  globalRealtimeChannelErrorTracker,
  globalProfilePictureNegativeCache,
  buildProfilePictureCacheKey
} from '../telemetry/devTelemetryBus';
import {
  filterTenantScopedUsers,
  hasModulePermission,
  isMasterPlatformAdmin
} from '../utils/rbacEngine.mjs';
import {
  readActiveRbacSession,
  redactSecuritySnapshotJs
} from '../services/rbacService';

const inFlightProfilePictureKeys = new Set<string>();

let isGlobalAiToggleInFlight = false;

const dispatchGlobalAiToast = (
  message: string,
  type: 'success' | 'info' | 'warning' | 'error' = 'info',
  duration = 4000
) => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('toast', { detail: { message, type, duration } }));
};

/**
 * Verifica associação estrita do usuário autenticado à empresa alvo
 * antes de executar fallback via service role quando o RLS negar por corrida de JWT/sessão.
 */
async function resolveVerifiedCompanyAuthorization(targetTenantId: string): Promise<{
  authorized: boolean;
  canToggleAi: boolean;
  companyRow: any | null;
}> {
  if (!targetTenantId) {
    return { authorized: false, canToggleAi: false, companyRow: null };
  }
  try {
    const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
    const sessionEmail = normalizeEmailValue(sessionData?.session?.user?.email);
    const storedEmail = typeof window !== 'undefined'
      ? normalizeEmailValue(localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email'))
      : '';
    const activeEmail = sessionEmail || storedEmail;
    if (!activeEmail) {
      return { authorized: false, canToggleAi: false, companyRow: null };
    }

    const [{ data: userRow }, { data: ownerRows }] = await Promise.all([
      masterSupabase
        .from('tenant_users')
        .select('id, email, role, tenant_id, allowed_companies')
        .ilike('email', activeEmail)
        .maybeSingle(),
      masterSupabase
        .from('companies')
        .select('id, name, email, status, plan_id, global_ai_enabled, settings, evolution_api_instance')
        .ilike('email', activeEmail)
    ]);

    const ownerCompanyIds = (ownerRows || []).map((c: any) => c.id);
    if (!userRow && ownerCompanyIds.length === 0) {
      return { authorized: false, canToggleAi: false, companyRow: null };
    }

    const authorizedIds = resolveStrictlyAuthorizedCompanyIds({
      activeTenantId: targetTenantId,
      userRole: userRow?.role || 'admin',
      allowedFromUser: userRow?.allowed_companies,
      userPrimaryTenantId: userRow?.tenant_id,
      ownerCompanyIds
    });

    const explicitAllowed = normalizeAllowedCompanyIds(userRow?.allowed_companies);
    const isMemberOfTarget =
      authorizedIds.includes(targetTenantId) &&
      (
        ownerCompanyIds.includes(targetTenantId) ||
        userRow?.tenant_id === targetTenantId ||
        explicitAllowed.includes(targetTenantId)
      );

    if (!isMemberOfTarget) {
      return { authorized: false, canToggleAi: false, companyRow: null };
    }

    const roleLower = String(userRow?.role || '').toLowerCase();
    const canToggleAi = roleLower !== 'agent' && roleLower !== 'agente';
    let companyRow = (ownerRows || []).find((c: any) => c.id === targetTenantId) || null;
    if (!companyRow) {
      const { data: targetRow } = await masterSupabase
        .from('companies')
        .select('id, name, email, status, plan_id, global_ai_enabled, settings, evolution_api_instance')
        .eq('id', targetTenantId)
        .maybeSingle();
      companyRow = targetRow || null;
    }

    return { authorized: true, canToggleAi, companyRow };
  } catch (err) {
    console.warn('[GlobalAI] Falha ao verificar autorização da empresa:', err);
    return { authorized: false, canToggleAi: false, companyRow: null };
  }
}
import {
  classifyUploadFailure,
  isOfflineBrowser,
  probeFileReadable,
  resolveMediaTypeFromFile,
  resolveSafeMediaFileName,
  resolveSafeMediaMimeType,
  sendMultipartWithRetry,
  shouldPreferResumableMediaUpload,
  uploadFileViaTusResumable
} from '../utils/mediaUploadResilience.mjs';
import {
  SearchScopeType,
  SearchMatchMeta,
  normalizeSearchText,
  extractSearchDigits,
  sanitizePostgrestTerm,
  extractMatchSnippet,
  isSystemAuditMessage
} from '../utils/chatSearch';
import {
  extractContactNameFromAutomation,
  needsContactName,
  resolvePhoneFallback,
  sanitizeContactNameValue
} from '../utils/contactName.mjs';
import {
  pickHigherMessageStatus,
  shouldReconcileMessageStatus
} from '../utils/messageStatus.mjs';
import {
  resolveOperatorSendAiPauseAction,
  shouldPreserveHumanAiPauseOnResolve,
  resolvePostResolveAiPauseState
} from '../utils/aiPause.mjs';
import {
  buildConversationsDbUpdatePayload,
  resolveValidMessageInstanceUuid,
  shouldEmitSnoozeReopenSystemMessage,
  resolveSystemMessageConversationId,
  areInstanceIdsShared,
  resolveSharedContactBotStatusSync,
  shouldIsolateRealtimeContactBotFields,
  resolveInitialDataMergeFields,
  resolveRealtimeMessageInitialConvStatus,
  reconcileStaleLocalOpenTickets
} from '../utils/conversationFieldUpdate.mjs';
import {
  BulkAiResumeFilterOptions,
  BulkAiResumeScope,
  BulkAiResumeUndoItem,
  ClassifiedPausedConversation,
  PausedConversationsSummary,
  classifyPausedConversationRow,
  summarizePausedConversations,
  filterPausedConversationsForBulkResume,
  buildBulkAiResumePlan,
  buildConversationsBulkUndoGroups,
  applyBulkResumeToLocalContacts,
  applyBulkUndoToLocalContacts
} from '../utils/bulkAiResume.mjs';
import {
  buildTenantInstanceTokenSet,
  isInstanceOwnedByTenantTokens,
  canAcceptIncomingContactForTenant,
  canMergeExistingWithIncomingContact,
  shouldAcceptNotificationForActiveTenant,
  filterInstancesForActiveTenant,
  sanitizeContactsForActiveTenant
} from '../utils/tenantChatIsolation.mjs';
import {
  applyPdvKdsMessageToCustomerProfile,
  mergeIncomingCustomerProfile,
  extractWhatsAppLocationData
} from '../utils/orderLifecycleBadge';

const triggerBackendCancelAiImmediately = (
  tenantId: string | undefined,
  opts: { conversationId?: string; instanceId?: string; contactId?: string; remoteJid?: string; reason?: string }
) => {
  if (!tenantId) return;
  try {
    const API_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';
    fetch(`${API_URL}/api/v1/messages/cancel-ai`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-tenant-id': tenantId
      },
      body: JSON.stringify(opts)
    }).catch(err => console.warn('[ChatStore] Falha ao notificar cancel-ai no backend:', err));
  } catch (err) {
    console.warn('[ChatStore] Erro ao disparar cancel-ai:', err);
  }
};

const autoPauseAiOnOperatorSend = (state: any, contact: any, contactId: string) => {
  if (!contact) return;
  const action = resolveOperatorSendAiPauseAction({
    globalAiEnabled: Boolean(state.globalAiEnabled),
    contact
  });
  if (action.shouldUpdateConversation && action.payload) {
    state.updateConversationField(contactId, action.payload);
    return;
  }
  if (action.shouldCancelBackend) {
    const realContactId = getRealContactId(contactId);
    const instFromContact = getInstanceIdFromContact(contactId);
    const instanceUuid = resolveValidMessageInstanceUuid({
      cachedUuid: instFromContact ? instanceCache.getId(instFromContact) : null,
      instId: instFromContact,
      contactInstanceId: contact?.instance_id
    });
    const validConvId = contact?.conv_id && isValidUuid(contact.conv_id) ? contact.conv_id : undefined;
    triggerBackendCancelAiImmediately(state.tenantInfo?.id, {
      conversationId: validConvId,
      instanceId: instanceUuid || undefined,
      contactId: realContactId,
      remoteJid: contact?.phone ? `${String(contact.phone).replace(/\D/g, '')}@s.whatsapp.net` : undefined,
      reason: 'envio_operador_ui'
    });
  }
};

export const getBrPhoneVariations = (phoneStr: string | null | undefined): string[] => {
  if (!phoneStr) return [];
  const clean = String(phoneStr).replace(/\D/g, '');
  if (!clean) return [];
  const res = [clean];
  if (clean.startsWith('55') && clean.length === 13 && clean.charAt(4) === '9') {
    res.push(clean.substring(0, 4) + clean.substring(5));
  } else if (clean.startsWith('55') && clean.length === 12) {
    res.push(clean.substring(0, 4) + '9' + clean.substring(4));
  }
  return res;
};

export const isSameBrPhone = (phoneA: string | null | undefined, phoneB: string | null | undefined): boolean => {
  if (!phoneA || !phoneB) return false;
  const cleanA = String(phoneA).replace(/\D/g, '');
  const cleanB = String(phoneB).replace(/\D/g, '');
  if (!cleanA || !cleanB) return false;
  if (cleanA === cleanB) return true;
  const varsA = getBrPhoneVariations(cleanA);
  return varsA.includes(cleanB);
};
// Registro de idempotência temporal para impedir envio de mensagens duplicadas (cooldown de 4s)
const recentOutgoingHumanMessages = new Map<string, number>();

export type MessageType = {
  id: string;
  whatsapp_id?: string;
  pseudoId?: string; // ID temporário otimista para reconciliação e deduplicação estrita E2E
  text: string;
  sender: 'client' | 'bot' | 'human' | 'system' | 'internal_note' | 'automation';
  mediaUrl?: string;
  mediaType?: 'image' | 'video' | 'audio' | 'document' | 'contact' | 'location' | 'interactive' | string;
  status?: string; // PENDING, SENT, DELIVERY_ACK, READ
  timestamp: Date;
  quoted?: {
    id: string;
    sender: string;
    text: string;
  };
  buttons?: Array<{ id: string; text: string; url?: string; type: string }>; // Novo campo!
  transcription?: string; // Transcrição de áudio via Gemini
  isIgnored?: boolean; // Flag para mensagens ignoradas por automações
  isIgnoredSilent?: boolean; // Flag para não atualizar posição no chat
  vcardWaid?: string; // WAID (Telefone) extraído de VCard
  payload?: any; // Rastreio de leitura interno e outros metadados

  // Metadados CRM para Tarefas e Checklists
  isTask?: boolean;
  assignedTo?: string | null;
  checklistItems?: Array<{ id: string; text: string; completed: boolean; completed_at?: string | null; completed_by?: string | null }>;
  taskCompleted?: boolean;
  created_by_name?: string;
  mediaMetadata?: any;
  metadata?: any;
  raw_payload?: any;
  uploadProgress?: number;
  errorMessage?: string;
  retryMediaKey?: string;
};

export const normalizeMessageTextForComparison = (txt: any): string => {
  if (!txt) return '';
  let str = String(txt);
  // Remove citações de respostas (> *Mensagem Citada:* ...)
  str = str.replace(/^>\s*\*Mensagem Citada:\*[\s\S]*?\n\n/i, '');
  // Remove prefixos de assinatura (*Nome:*, *Nome*:, *Nome*\n\n, Nome:\n\n)
  str = str.replace(/^\*([^*:]+)(?::\*|\*:\s*|\*\s*\n+)/i, '');
  str = str.replace(/^([A-Za-zÀ-ÿ\s]{2,40}):\s*\n*/i, '');
  // Remove formatações markdown superficiais
  str = str.replace(/[*_~]/g, '');
  // Normaliza quebras e múltiplos espaços
  str = str.replace(/\r\n/g, '\n').replace(/\s+/g, ' ');
  return str.trim().toLowerCase();
};

export const sortMessagesChronologically = (msgs: MessageType[]): MessageType[] => {
  if (!msgs || msgs.length <= 1) return msgs || [];
  return [...msgs].sort((a, b) => {
    const timeA = a.timestamp instanceof Date ? a.timestamp.getTime() : new Date(a.timestamp || 0).getTime();
    const timeB = b.timestamp instanceof Date ? b.timestamp.getTime() : new Date(b.timestamp || 0).getTime();

    // 1. Fator principal: Timestamp cronológico ascendente (mais antiga primeiro, mais recente por último)
    if (timeA !== timeB) {
      return timeA - timeB;
    }

    // 2. Desempate para mensagens otimistas: se 'a' for otimista ('optimistic-...'), fica por último
    const isOptA = String(a.id || '').startsWith('optimistic-') || String(a.pseudoId || '').startsWith('optimistic-');
    const isOptB = String(b.id || '').startsWith('optimistic-') || String(b.pseudoId || '').startsWith('optimistic-');
    if (isOptA && !isOptB) return 1;
    if (!isOptA && isOptB) return -1;

    // 3. Desempate secundário por whatsapp_id ou ID do banco de dados
    const idA = String(a.whatsapp_id || a.id || '');
    const idB = String(b.whatsapp_id || b.id || '');
    return idA.localeCompare(idB);
  });
};

export const getEffectiveContactTime = (c: any): number => {
  if (!c) return 0;

  let maxTime = 0;

  // 1. Mensagens de conversa real no histórico local:
  // Ignora estritamente mensagens de sistema (resolução de ticket individual, encerramento em lote, auditoria, etc.)
  // para que a resolução de tickets NUNCA reordene a lista de chats nem desloque chats pro topo
  if (Array.isArray(c.messages) && c.messages.length > 0) {
    for (let i = c.messages.length - 1; i >= 0; i--) {
      const msg = c.messages[i];
      if (msg && msg.timestamp) {
        const t = msg.timestamp instanceof Date ? msg.timestamp.getTime() : new Date(msg.timestamp).getTime();
        if (!isNaN(t) && t > 0) {
          const isSystem = msg.sender === 'system' || msg.sender_type === 'system' || msg.sender === 'internal_note' ||
            (typeof msg.text === 'string' && (
              msg.text.includes('Resolvido por') || 
              msg.text.includes('Resolvido em lote por') || 
              msg.text.startsWith('✅') ||
              msg.text.includes('Ticket transferido') ||
              msg.text.includes('Conversa reaberta')
            ));
          if (!isSystem) {
            maxTime = Math.max(maxTime, t);
            break;
          }
        }
      }
    }
  }

  if (c.last_message_at) {
    const t = new Date(c.last_message_at).getTime();
    if (!isNaN(t) && t > 0) maxTime = Math.max(maxTime, t);
  }

  if (c.lastMsgTimestamp) {
    const t = typeof c.lastMsgTimestamp === 'number' ? c.lastMsgTimestamp : new Date(c.lastMsgTimestamp).getTime();
    if (!isNaN(t) && t > 0) maxTime = Math.max(maxTime, t);
  }

  if (c.timestamp) {
    const t = typeof c.timestamp === 'number' ? c.timestamp : new Date(c.timestamp).getTime();
    if (!isNaN(t) && t > 0) maxTime = Math.max(maxTime, t);
  }

  if (c.last_interaction_at) {
    const t = new Date(c.last_interaction_at).getTime();
    if (!isNaN(t) && t > 0) maxTime = Math.max(maxTime, t);
  }

  if (c.created_at) {
    const t = new Date(c.created_at).getTime();
    if (!isNaN(t) && t > 0) maxTime = Math.max(maxTime, t);
  }

  return maxTime;
};

const isValidUuid = (val: any): boolean =>
  typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);


export type ContactType = ContactRow & {
  avatar: string;
  messages: MessageType[];
  unread: number;
  lastMsgTimestamp: number; // novo campo para ordernar realista
  is_pinned?: boolean;
  is_favorite?: boolean;
  conv_status?: string;
  snoozed_until?: string | null;
  snoozed_at?: string | null;
  snoozed_by?: string | null;
  priority?: string | null;
  assigned_to?: string | null;
  conv_labels?: any[];
  instance_id?: string | null;
  is_blocked?: boolean;
  conv_id?: string;
  ai_paused?: boolean;
  ai_paused_manually?: boolean;
  isManuallyUnread?: boolean;
  isSearchResult?: boolean;
  searchMatchMeta?: SearchMatchMeta | null;
  customer_profile?: Record<string, any>;
};

export interface ChatTicket {
  id: number;
  tenant_id: string;
  contact_id: string;
  opened_at: string;
  closed_at: string | null;
  status: 'open' | 'resolved';
  problem_description: string | null;
  resolution_summary: string | null;
  metadata: {
    total_messages?: number;
    total_human_messages?: number;
    operators?: Array<{ name: string; count: number; percentage: number }>;
  };
  created_at: string;
  updated_at: string;
}

export interface AppointmentType {
  id: string;
  tenant_id: string;
  contact_id?: string | null;
  title: string;
  notes?: string | null;
  start_time: string;
  end_time: string;
  status: 'scheduled' | 'completed' | 'cancelled';
  checklist_items?: Array<{ id: string; text: string; completed: boolean }>;
  created_at?: string;
}

export const getRealContactId = (id: any) => {
  if (typeof id !== 'string') return id ? String(id) : '';
  return id.includes('_') ? id.split('_')[0] : id;
};
export const getInstanceIdFromContact = (id: any) => {
  if (typeof id !== 'string') return null;
  return id.includes('_') ? id.split('_')[1] : null;
};

export const getUniquePersonKey = (c: any): string => {
  if (!c) return '';
  const phone = c.phone ? String(c.phone).replace(/\D/g, '') : '';
  if (phone && phone.length >= 8) return `phone_${phone}`;

  if (c.whatsapp_jid) {
    const cleanJid = String(c.whatsapp_jid).split('@')[0].replace(/\D/g, '');
    if (cleanJid && cleanJid.length >= 8) return `phone_${cleanJid}`;
  }

  const realId = getRealContactId(c.id);
  if (realId) return `id_${realId}`;

  const name = (c.custom_name || c.name || '').trim().toLowerCase();
  if (name) return `name_${name}`;

  return String(c.id || '');
};

/**
 * Determina a data precisa de resolução do ticket (closed_at):
 * - Se houver interações (mensagens) no dia de hoje: retorna new Date().toISOString() (timestamp exato)
 * - Se NÃO houver interações no dia de hoje: retorna a data da última mensagem trocada com hora zerada em UTC (00:00:00.000Z)
 */
export const getTicketResolutionDate = async (
  supabaseClient: any,
  conversationId: string | null | undefined,
  fallbackLastMessageAt?: string | null
): Promise<string> => {
  try {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    if (conversationId) {
      // Query única leve (LIMIT 1 em índice composto conversation_id + timestamp DESC) evita COUNT(*) pesado em tabelas grandes
      const { data: lastMsgs } = await supabaseClient
        .from('messages')
        .select('timestamp')
        .eq('conversation_id', conversationId)
        .neq('sender_type', 'system')
        .order('timestamp', { ascending: false })
        .limit(1);

      const lastMsgTs = lastMsgs?.[0]?.timestamp || fallbackLastMessageAt;
      if (lastMsgTs) {
        const lastMsgDate = new Date(lastMsgTs);
        if (!isNaN(lastMsgDate.getTime())) {
          if (lastMsgDate.getTime() >= startOfDay.getTime()) {
            return new Date().toISOString();
          }
          lastMsgDate.setUTCHours(0, 0, 0, 0);
          return lastMsgDate.toISOString();
        }
      }
    } else if (fallbackLastMessageAt) {
      const lastMsgDate = new Date(fallbackLastMessageAt);
      if (!isNaN(lastMsgDate.getTime())) {
        if (lastMsgDate.getTime() >= startOfDay.getTime()) {
          return new Date().toISOString();
        }
        lastMsgDate.setUTCHours(0, 0, 0, 0);
        return lastMsgDate.toISOString();
      }
    }
  } catch (err) {
    console.error('[getTicketResolutionDate] Erro ao calcular data de resolução:', err);
  }

  return new Date().toISOString();
};

// Cache em memória para evitar requisições redundantes de rede ao Supabase para instâncias
export const instanceCache = {
  byName: {} as Record<string, string>,   // display_name.toLowerCase() -> id
  byId: {} as Record<string, string>,     // id -> display_name
  apiKeys: {} as Record<string, string>,  // id -> api_key
  phoneNumbers: {} as Record<string, string>, // id -> phone_number
  settings: {} as Record<string, any>,   // id -> settings
  ticketConfig: {} as Record<string, { ticket_mode: boolean; hide_ticket_modal: boolean }>,

  set(
    id: string,
    name: string,
    apiKey: string,
    phoneNumber?: string,
    settings?: any,
    ticketCfg?: { ticket_mode?: boolean; hide_ticket_modal?: boolean }
  ) {
    if (name) {
      this.byName[name.toLowerCase()] = id;
      this.byId[id] = name;
    }
    if (apiKey) this.apiKeys[id] = apiKey;
    if (phoneNumber) this.phoneNumbers[id] = phoneNumber;
    if (settings !== undefined) this.settings[id] = settings;
    if (ticketCfg && (ticketCfg.ticket_mode !== undefined || ticketCfg.hide_ticket_modal !== undefined)) {
      const prev = this.ticketConfig[id] || { ticket_mode: false, hide_ticket_modal: false };
      this.ticketConfig[id] = {
        ticket_mode: ticketCfg.ticket_mode !== undefined ? Boolean(ticketCfg.ticket_mode) : prev.ticket_mode,
        hide_ticket_modal: ticketCfg.hide_ticket_modal !== undefined ? Boolean(ticketCfg.hide_ticket_modal) : prev.hide_ticket_modal
      };
    }
  },

  getId(name: string | any): string | null {
    if (!name) return null;
    const strName = typeof name === 'string' ? name : (name.finalTargetInstance || name.expectedInstance || '');
    if (!strName || typeof strName !== 'string') return null;
    return this.byName[strName.toLowerCase()] || null;
  },

  getName(id: string): string | null {
    return this.byId[id] || null;
  },

  getApiKey(id: string): string | null {
    return this.apiKeys[id] || null;
  },

  getPhoneNumber(id: string): string | null {
    return this.phoneNumbers[id] || null;
  },

  getSettings(idOrName?: string | null): any {
    if (!idOrName) return null;
    const resolvedId = this.getId(idOrName) || idOrName;
    return this.settings[resolvedId] || null;
  },

  getTicketConfig(idOrName?: string | null): { ticket_mode: boolean; hide_ticket_modal: boolean } | null {
    if (!idOrName) return null;
    const resolvedId = this.getId(idOrName) || idOrName;
    return this.ticketConfig[resolvedId] || null;
  },

  isAssociateCompanyEnabled(idOrName?: string | null): boolean {
    if (!idOrName) return true;
    const resolvedId = this.getId(idOrName) || idOrName;
    const instSettings = this.settings[resolvedId];
    if (!instSettings) return true;
    return instSettings.enable_associate_company !== false;
  },

  getUuid(identifier: string): string | null {
    if (!identifier) return null;
    if (identifier.includes('-')) return identifier;
    return this.byName[identifier.toLowerCase()] || null;
  },

  clear() {
    this.byName = {};
    this.byId = {};
    this.apiKeys = {};
    this.phoneNumbers = {};
    this.settings = {};
    this.ticketConfig = {};
  }
};

const collectLocalContactInstanceIds = (contactsList: any[], realContactId: string): string[] => {
  const ids: string[] = [];
  for (const item of contactsList || []) {
    if (!item || getRealContactId(item.id) !== realContactId) continue;
    const inst = item.instance_id || getInstanceIdFromContact(item.id);
    const resolved = (inst ? instanceCache.getId(inst) : null) || (inst && isValidUuid(inst) ? inst : null);
    if (resolved) ids.push(resolved);
  }
  return ids;
};

const isContactSharedInStoreOrDb = async (
  tenantId: string | undefined,
  realContactId: string,
  currentInstanceUuid: string | null,
  contactsList: any[]
): Promise<boolean> => {
  const localIds = collectLocalContactInstanceIds(contactsList, realContactId);
  if (areInstanceIdsShared({ knownInstanceIds: localIds, currentInstanceId: currentInstanceUuid })) {
    return true;
  }
  if (!tenantId) return false;
  try {
    const { data: siblingConvs } = await supabase
      .from('conversations')
      .select('instance_id')
      .eq('tenant_id', tenantId)
      .eq('contact_id', realContactId)
      .limit(10);
    const dbIds = (siblingConvs || []).map((c: any) => c?.instance_id).filter(Boolean);
    return areInstanceIdsShared({
      knownInstanceIds: [...localIds, ...dbIds],
      currentInstanceId: currentInstanceUuid
    });
  } catch {
    return localIds.length > 1;
  }
};

// Cache em memória de mensagens históricas para carregamento instantâneo (0ms) ao trocar de chat
export const messagesMemoryCache = new Map<string, any[]>();
// Mapa de promessas em voo para evitar requisições concorrentes duplicadas ao Supabase
export const inFlightMessagesLoad = new Map<string, Promise<void>>();
// Cache de mapeamento de telefone / realId -> UUID do contato no banco
export const contactUuidCache = new Map<string, string>();
// Cache de mapeamento de conversation_id -> { contact_id, instance_id } para Realtime instantâneo (0ms)
export const conversationMetadataCache = new Map<string, { contact_id: string; instance_id: string }>();
// Controle anti-tempestade de restore de unread_count (máx 1 tentativa por mensagem real recebida)
const spuriousZeroRestoredForMsgTs = new Map<string, number>();
// Blindagem contra eco tardio de Realtime após resolução otimista (evita card voltar para 'open')
const recentlyResolvedConvAt = new Map<string, number>();
// Lock em voo para impedir cliques duplicados simultâneos em Resolver
const resolvingContactLocks = new Set<string>();
// Controle de sequência (cancelamento lógico) e cache LRU da busca global
let latestGlobalSearchSeq = 0;
const globalSearchCache = new Map<string, { timestamp: number; contacts: ContactType[] }>();
const GLOBAL_SEARCH_CACHE_TTL_MS = 45000;

export const getOrFetchApiKey = async (instanceId: string | null | undefined): Promise<string> => {
  if (!instanceId) return '';
  const cachedKey = instanceCache.getApiKey(instanceId);
  if (cachedKey) return cachedKey;

  try {
    const { data: instDataDB } = await supabase
      .from('whatsapp_instances')
      .select('api_key, display_name, phone_number')
      .eq('id', instanceId)
      .single();
    if (instDataDB) {
      instanceCache.set(instanceId, instDataDB.display_name || '', instDataDB.api_key || '', instDataDB.phone_number || '');
      return instDataDB.api_key || '';
    }
  } catch (e) {
    console.error('[getOrFetchApiKey] Error fetching API Key:', e);
  }
  return '';
};

export const isWhatsAppNumberNotRegisteredError = (errOrRes: any): boolean => {
  if (!errOrRes || typeof errOrRes !== 'object') return false;
  const status = Number(
    errOrRes.status ??
    errOrRes.httpStatus ??
    errOrRes.diagnostic?.status ??
    0
  );
  const code = String(
    errOrRes.code ||
    errOrRes.errorCode ||
    errOrRes.diagnostic?.code ||
    ''
  ).trim();
  if (code === 'WHATSAPP_NUMBER_NOT_REGISTERED') return true;
  if (errOrRes.existsOnWhatsApp === false) return true;
  if (status === 422) return true;
  const combinedText = `${errOrRes.message || ''} ${errOrRes.error || ''} ${errOrRes.diagnostic?.reason || ''}`;
  return /WHATSAPP_NUMBER_NOT_REGISTERED|n[aã]o possui conta ativa no WhatsApp|Status(?:\s+HTTP)?:\s*422|\bHTTP\s+422\b/i.test(combinedText);
};

export const getContactJid = (
  contact: {
    whatsapp_jid?: string | null;
    phone?: string | null;
    id?: string | null;
    metadata?: any;
    lid_jid?: string | null;
  } | null | undefined
): string => {
  if (!contact) return '';

  const repairDupBr55 = (digits: string): string => {
    const dup = digits.match(/^55(55[1-9]{2}9?\d{8})$/);
    return dup ? dup[1] : digits;
  };
  const isValidBr55 = (digits: string): boolean => /^55[1-9]{2}9?\d{8}$/.test(digits);
  const normalizeLid = (val: any): string => {
    if (typeof val !== 'string') return '';
    const trimmed = val.trim();
    if (!trimmed) return '';
    const lidDigits = trimmed.split('@')[0].split(':')[0].replace(/\D/g, '');
    return lidDigits ? `${lidDigits}@lid` : '';
  };
  const isUuidStr = (val: string): boolean =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);

  const rawJid = typeof contact.whatsapp_jid === 'string' ? contact.whatsapp_jid.trim() : '';
  const lidFromMeta = normalizeLid(contact.metadata?.lid_jid || contact.lid_jid);
  const rawPhone = typeof contact.phone === 'string' ? contact.phone.trim() : '';

  if (rawJid.endsWith('@g.us')) {
    return rawJid;
  }
  if (rawJid.endsWith('@lid')) {
    return normalizeLid(rawJid) || rawJid;
  }

  if (rawPhone.endsWith('@g.us')) {
    return rawPhone;
  }
  if (rawPhone.endsWith('@lid')) {
    return normalizeLid(rawPhone) || rawPhone;
  }

  const rawPhoneDigits = rawPhone.startsWith('NO_PHONE_')
    ? ''
    : repairDupBr55(rawPhone.split('@')[0].split(':')[0].replace(/\D/g, ''));
  const isPhoneMissingOrUnresolvedLid =
    !rawPhoneDigits || (rawPhoneDigits.length >= 14 && !isValidBr55(rawPhoneDigits));

  if (rawJid.includes('@s.whatsapp.net')) {
    const jidDigits = repairDupBr55(rawJid.split('@')[0].split(':')[0].replace(/\D/g, ''));
    if (lidFromMeta && isPhoneMissingOrUnresolvedLid && jidDigits.length >= 14 && !isValidBr55(jidDigits)) {
      return lidFromMeta;
    }
    if (jidDigits) {
      return `${jidDigits}@s.whatsapp.net`;
    }
  }

  if (lidFromMeta && isPhoneMissingOrUnresolvedLid) {
    return lidFromMeta;
  }

  if (rawPhoneDigits) {
    if (rawPhoneDigits.length === 10 || rawPhoneDigits.length === 11) {
      return `55${rawPhoneDigits}@s.whatsapp.net`;
    }
    return `${rawPhoneDigits}@s.whatsapp.net`;
  }

  const rawId = typeof contact.id === 'string' ? String(getRealContactId(contact.id)).trim() : '';
  if (!rawId || isUuidStr(rawId) || rawId.startsWith('NO_PHONE_') || rawId.startsWith('temp_') || rawId.startsWith('temp-')) {
    return lidFromMeta || '';
  }
  if (rawId.endsWith('@g.us')) return rawId;
  if (rawId.endsWith('@lid')) return normalizeLid(rawId) || rawId;

  const idDigits = repairDupBr55(rawId.split('@')[0].split(':')[0].replace(/\D/g, ''));
  if (!idDigits) return '';
  if (idDigits.length === 10 || idDigits.length === 11) {
    return `55${idDigits}@s.whatsapp.net`;
  }
  return `${idDigits}@s.whatsapp.net`;
};

export const resolveInstanceUuid = async (tenantId: string, rawIdentifier: string | any | null | undefined): Promise<string | null> => {
  const identifier = typeof rawIdentifier === 'string'
    ? rawIdentifier
    : (rawIdentifier && typeof rawIdentifier === 'object' ? (rawIdentifier.finalTargetInstance || rawIdentifier.expectedInstance || null) : null);
  if (!identifier || typeof identifier !== 'string' || identifier === 'default' || identifier === 'all') return null;
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (uuidRegex.test(identifier)) return identifier;

  const cachedId = instanceCache.getId(identifier);
  if (cachedId) return cachedId;

  try {
    let instQuery = supabase
      .from('whatsapp_instances')
      .select('id, display_name, whatsapp_name, api_key, phone_number')
      .or(`display_name.eq.${identifier},whatsapp_name.eq.${identifier}`);
    if (tenantId) {
      instQuery = instQuery.eq('tenant_id', tenantId);
    }
    const { data } = await instQuery.limit(1);
    if (data && data.length > 0) {
      const inst = data[0];
      instanceCache.set(inst.id, inst.display_name || inst.whatsapp_name || '', inst.api_key || '', inst.phone_number || '');
      return inst.id;
    }
  } catch (e) {
    console.error('[resolveInstanceUuid] Error:', e);
  }
  return null;
};

export const findContactByIdAndInstance = (
  contacts: any[],
  contactId: string | null | undefined,
  preferredInstance?: string | null
) => {
  if (!contactId || !Array.isArray(contacts)) return undefined;
  // 1. Prioridade absoluta: match exato de ID (incluindo sufixo _instanceId) ou conv_id
  const exact = contacts.find(c => c.id === contactId || (c.conv_id && c.conv_id === contactId));
  if (exact) return exact;

  const realId = getRealContactId(contactId);
  const instFromId = getInstanceIdFromContact(contactId);
  const targetInst = (instFromId && instFromId !== 'default' && instFromId !== 'all' ? instFromId : null) ||
    (preferredInstance && preferredInstance !== 'all' && preferredInstance !== 'default' ? preferredInstance : null);
  const resolvedTargetInst = targetInst ? (instanceCache.getId(targetInst) || targetInst) : null;

  // 2. Segunda prioridade: match por realContactId E mesma instância (caixa)
  if (resolvedTargetInst) {
    const byInstance = contacts.find(c => {
      if (!c?.id || getRealContactId(c.id) !== realId) return false;
      const cInst = getInstanceIdFromContact(c.id) || c.instance_id;
      const resolvedCInst = cInst ? (instanceCache.getId(cInst) || cInst) : null;
      return resolvedCInst === resolvedTargetInst || cInst === targetInst;
    });
    if (byInstance) return byInstance;
  }

  // 3. Fallback: apenas se não houver instância específica ou nenhuma entrada daquela caixa existir ainda
  return contacts.find(c => c?.id && getRealContactId(c.id) === realId);
};

export const isContactMatchingTarget = (
  c: any,
  contactId: string | null | undefined,
  preferredInstance?: string | null
): boolean => {
  if (!c || !contactId) return false;
  if (c.id === contactId || (c.conv_id && c.conv_id === contactId)) return true;

  const realId = getRealContactId(contactId);
  if (!c.id || getRealContactId(c.id) !== realId) return false;

  const instFromId = getInstanceIdFromContact(contactId);
  const targetInst = (instFromId && instFromId !== 'default' && instFromId !== 'all' ? instFromId : null) ||
    (preferredInstance && preferredInstance !== 'all' && preferredInstance !== 'default' ? preferredInstance : null);
  if (!targetInst) return true;

  const resolvedTargetInst = instanceCache.getId(targetInst) || targetInst;
  const cInst = getInstanceIdFromContact(c.id) || c.instance_id;
  if (!cInst || cInst === 'default') return true;
  const resolvedCInst = instanceCache.getId(cInst) || cInst;
  return resolvedCInst === resolvedTargetInst || cInst === targetInst;
};

export const resolveStrictOutboundInstance = (
  contactId: string | null | undefined,
  instanceName: string | null | undefined,
  activeChannelFilter: string | null | undefined,
  contact: any,
  connectedInstanceName: string | null | undefined
): { expectedInstance: string | null; finalTargetInstance: string | null } => {
  const extractSafeCompositeInstance = (rawId: any): string | null => {
    if (typeof rawId !== 'string' || !rawId.includes('_')) return null;
    const trimmed = rawId.trim();
    if (trimmed.startsWith('temp_') || trimmed.startsWith('temp-')) {
      const parts = trimmed.split('_');
      if (parts.length < 3) return null;
      const suffix = parts.slice(2).join('_').trim();
      return suffix && suffix !== 'default' && suffix !== 'all' ? suffix : null;
    }
    const inst = getInstanceIdFromContact(trimmed);
    return inst && inst !== 'default' && inst !== 'all' ? inst : null;
  };

  let tenantRawInstances: any[] = [];
  try {
    tenantRawInstances = typeof useChatStore?.getState === 'function'
      ? (useChatStore.getState()?.rawInstances || [])
      : [];
  } catch {
    tenantRawInstances = [];
  }
  const validTenantTokens = buildTenantInstanceTokenSet(tenantRawInstances);

  const sanitizeValidTenantInstance = (candidate: any): string | null => {
    if (typeof candidate !== 'string') return null;
    const clean = candidate.trim();
    if (!clean || clean === 'default' || clean === 'all' || clean === 'undefined' || clean === 'null') {
      return null;
    }
    if (
      validTenantTokens.size > 0 &&
      !isInstanceOwnedByTenantTokens(clean, validTenantTokens, (name: string) => instanceCache.getId(name))
    ) {
      return null;
    }
    return clean;
  };

  const validFromContactId = sanitizeValidTenantInstance(extractSafeCompositeInstance(contactId));
  const validInstanceName = instanceName && instanceName !== 'default' && instanceName !== 'all' ? instanceName : null;
  const validActiveFilter = activeChannelFilter && activeChannelFilter !== 'default' && activeChannelFilter !== 'all' ? activeChannelFilter : null;

  const validContactInstance = sanitizeValidTenantInstance(contact?.instance_id);
  const validContactComposite = sanitizeValidTenantInstance(extractSafeCompositeInstance(contact?.id));
  const boundConversationInstance = validContactInstance || validContactComposite || null;

  const expectedInstance =
    validFromContactId ||
    boundConversationInstance ||
    validInstanceName ||
    validActiveFilter ||
    null;
  const finalTargetInstance = expectedInstance || connectedInstanceName || null;

  return { expectedInstance, finalTargetInstance };
};

export const hasUserAccessToInstance = (sessionId: string | null | undefined): boolean => {
  if (!sessionId || sessionId === 'default' || sessionId === 'all') return true;

  const loggedEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')) : null;
  const roleStr = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_role') || localStorage.getItem('current_user_role')) : null;
  const allowedStr = typeof window !== 'undefined' ? (sessionStorage.getItem('allowed_instances') || localStorage.getItem('allowed_instances')) : null;

  const isRonaldo = loggedEmail?.toLowerCase() === 'ronaldo.xpointsolucoes@gmail.com';

  const targetUuid = instanceCache.getUuid(sessionId) || (sessionId.includes('-') ? sessionId : null);
  const targetName = instanceCache.getName(sessionId) || (sessionId.includes('-') ? null : sessionId);

  // Proteção da caixa Ronaldo-Web (ID: 5c78d358-d449-41c4-b396-a04ab20a39e4)
  const isRonaldoWebInstance =
    sessionId === '5c78d358-d449-41c4-b396-a04ab20a39e4' ||
    sessionId === 'Ronaldo-Web' ||
    targetUuid === '5c78d358-d449-41c4-b396-a04ab20a39e4' ||
    targetName === 'Ronaldo-Web';

  if (isRonaldoWebInstance && !isRonaldo) {
    if (allowedStr) {
      try {
        const allowedArr = JSON.parse(allowedStr);
        if (Array.isArray(allowedArr)) {
          const hasExplicit = allowedArr.some((inst: string) =>
            inst === '5c78d358-d449-41c4-b396-a04ab20a39e4' || inst === 'Ronaldo-Web'
          );
          if (!hasExplicit) return false;
        } else {
          return false;
        }
      } catch (e) {
        return false;
      }
    } else {
      return false;
    }
  }

  const roleNorm = (roleStr || '').trim().toLowerCase();
  const rbacSession = readActiveRbacSession();
  const isMasterAdmin =
    isRonaldo ||
    Boolean(rbacSession?.isMasterAdmin) ||
    isMasterPlatformAdmin(loggedEmail, roleStr);
  const isCompanyOwner = Boolean(rbacSession?.isCompanyOwner) || roleNorm === 'owner';
  const hasFullAdminInstanceAccess =
    isMasterAdmin ||
    isCompanyOwner ||
    (rbacSession
      ? rbacSession.rbacProfileId === 'system_admin' ||
        (hasModulePermission(rbacSession.permissions, 'users_rbac', 'delete_manage') &&
          hasModulePermission(rbacSession.permissions, 'instances', 'delete_manage')) ||
        ((roleNorm === 'admin' || roleNorm === 'company_admin') &&
          hasModulePermission(rbacSession.permissions, 'instances', 'delete_manage'))
      : roleNorm === 'admin' || roleNorm === 'company_admin');

  // Se o usuário possui allowed_instances configurado (lista restrita de caixas)
  if (allowedStr) {
    try {
      const allowedArr = JSON.parse(allowedStr);
      if (Array.isArray(allowedArr) && allowedArr.length > 0) {
        const hasAccess = allowedArr.some((inst: string) =>
          inst === sessionId ||
          (targetUuid && inst === targetUuid) ||
          (targetName && inst === targetName) ||
          instanceCache.getId(inst) === sessionId ||
          instanceCache.getName(inst) === sessionId ||
          (targetUuid && instanceCache.getId(inst) === targetUuid) ||
          (targetName && instanceCache.getName(inst) === targetName)
        );
        return hasAccess;
      }
      if (!hasFullAdminInstanceAccess) {
        return false;
      }
    } catch (e) {
      if (!hasFullAdminInstanceAccess) return false;
    }
  }

  return hasFullAdminInstanceAccess;
};


export function stringToDeterministicUUID(str: string): string {
  const hashString = (s: string, seed: number) => {
    let hash = seed + 5381;
    for (let i = 0; i < s.length; i++) {
      hash = ((hash << 5) + hash) + s.charCodeAt(i);
      hash = hash & hash;
    }
    return Math.abs(hash);
  };

  const padZeroHex = (num: number) => {
    let hex = num.toString(16);
    while (hex.length < 8) {
      hex = '0' + hex;
    }
    return hex.substring(0, 8);
  };

  const h1 = hashString(str, 1);
  const h2 = hashString(str, 2);
  const h3 = hashString(str, 3);
  const h4 = hashString(str, 4);

  const rawHex = padZeroHex(h1) + padZeroHex(h2) + padZeroHex(h3) + padZeroHex(h4);
  return `${rawHex.substring(0, 8)}-${rawHex.substring(8, 12)}-${rawHex.substring(12, 16)}-${rawHex.substring(16, 20)}-${rawHex.substring(20, 32)}`;
}

export interface AgentType {
  id: string;
  tenant_id: string;
  user_id: string;
  role: string;
  full_name?: string | null;
  signature?: string | null;
  use_signature?: boolean;
  email?: string | null;
}

export interface ContactGroup {
  id: string;
  name: string;
  color?: string;
  icon?: string;
}

export interface TenantInfo {
  id: string;
  name: string;
  evolution_api_instance: string | null;
  settings?: any; // Novo campo
}

interface ChatState {
  contacts: ContactType[];
  activeChatId: string | null;
  evolutionConnected: boolean;
  rawInstances: any[];
  instancesStatus: Record<string, string>;
  setInstanceStatus: (id: string, status: string) => void;
  connectedInstanceName: string | null;
  tenantInfo: TenantInfo | null;
  agents: AgentType[];
  modalReason: string | null;
  isSubscribed: boolean;
  isSyncingHistory: Record<string, boolean>;
  pictureFetchLocks: Record<string, number>;
  activeChannelFilter: string | null;
  activeChannelName: string | null; // Adicionado para suportar old e nova engines comparations
  isChannelLoading: boolean; // Estado de carregamento ao trocar de caixa
  isQRModalOpen: boolean;
  qrModalTargetInstance: string | null;
  automations: any[];
  tenantLabels: any[];
  appVersion: { version: string, deploy_date: string } | null;
  isSearchingGlobally: boolean;
  isSearchingMessages: boolean;
  realtimeStatus: 'connected' | 'connecting' | 'disconnected';
  hasRealtimeConnectedOnce: boolean;
  isOffline: boolean;
  setOfflineStatus: (status: boolean) => void;
  globalAiEnabled: boolean;
  setGlobalAiEnabled: (enabled: boolean) => void;
  globalAiAuditInfo: {
    status: 'active' | 'inactive';
    updated_by: string;
    updated_at: string;
  } | null;
  setGlobalAiAuditInfo: (audit: any) => void;
  aiDiagnosticsReport: AiDiagnosticsReport | null;
  isAiValidating: boolean;
  showAiDiagnosticsModal: boolean;
  setShowAiDiagnosticsModal: (show: boolean) => void;
  runAiDiagnostics: (tenantId?: string) => Promise<AiDiagnosticsReport | null>;
  toggleGlobalAi: (forceState?: boolean) => Promise<void>;
  toggleInboxAi: (instanceId: string, instanceName?: string, forceState?: boolean) => Promise<void>;
  clearInboxSandboxFilter: (instanceId: string, instanceName?: string) => Promise<boolean>;
  syncMissedMessages: () => Promise<void>;

  searchGlobalContacts: (term: string, scope?: SearchScopeType, options?: { companyIdsHint?: string[] }) => Promise<void>;
  clearGlobalSearchLoading: () => void;
  dismissContactSearchMatchMeta: (contactOrConvId: string) => void;
  openQRModal: (instanceId?: string | null) => void;
  closeQRModal: () => void;

  selectedChannelFilters: string[];
  setSelectedChannelFilters: (channelIds: string[]) => void;
  toggleChannelFilter: (channelId: string, channelName?: string | null) => void;
  clearChannelFilters: () => void;
  setActiveChannelFilter: (channelId: string | null, channelName?: string) => void;
  setEvolutionConnection: (status: boolean, instanceName?: string | null) => void;
  setActiveChat: (id: string | null) => void;
  isOpeningNotificationChat: boolean;
  notificationJumpToast: { contactName: string; instanceName: string; timestamp: number } | null;
  setNotificationJumpToast: (toast: { contactName: string; instanceName: string; timestamp: number } | null) => void;
  openConversationFromNotification: (payload: {
    tenantId?: string | null;
    conversationId?: string | null;
    instanceId?: string | null;
    instanceName?: string | null;
    contactId?: string | null;
    contactPhone?: string | null;
    contactName?: string | null;
  }) => Promise<boolean>;
  setBotStatus: (contactId: string, status: 'active' | 'paused') => Promise<void>;

  // Real DB actions
  fetchTenantConfig: () => Promise<void>;
  setModalReason: (reason: string | null) => void;
  updateTenantInstance: (newInstance: string) => Promise<void>;
  updateTenantSettings: (newSettings: any) => Promise<void>; // Novo campo
  fetchInitialData: () => Promise<void>;
  crmBoards: any[];
  fetchCrmBoards: () => Promise<void>;
  subscribeToNewMessages: (force?: boolean) => void;
  // Historical Sync
  syncEvolutionContacts: (instanceName: string) => Promise<void>;
  loadHistoricalMessages: (contactId: string, instanceName: string, forceSync?: boolean) => Promise<void>;
  loadMessagesAroundTimestamp: (contactId: string, conversationId: string, timestampIso: string) => Promise<boolean>;

  // Local state updaters
  addMessageLocally: (contactId: string, msg: MessageType, options?: any) => void;
  removeMessageLocally: (contactId: string, messageId: string) => void;
  updateMessageStatusLocally: (identifier: { whatsapp_id?: string; mock_id?: string; id?: string; text?: string }, newStatus: string, newWhatsappId?: string, errorMessage?: string) => void;
  updateMessageLocally: (identifier: { whatsapp_id?: string; mock_id?: string; id?: string }, updates: Partial<MessageType>) => void;
  scheduleStatusReconciliation: (contactId: string, waId: string, text: string) => void;
  upsertContactLocally: (contact: ContactRow) => void;
  sendPresenceUpdate: (contactId: string, presence: 'composing' | 'recording' | 'paused' | 'available' | 'unavailable', instanceName?: string) => Promise<void>;
  sendHumanMessage: (
    contactId: string,
    text: string,
    instanceName: string,
    options?: { clientMessageId?: string; isRetry?: boolean; attemptStartedAtMs?: number }
  ) => Promise<any>;
  shareContactMessage: (contactId: string, selectedContact: Partial<ContactRow>, instanceName: string) => Promise<void>;
  editHumanMessage: (contactId: string, messageId: string, newText: string, instanceName: string) => Promise<void>;
  deleteHumanMessage: (contactId: string, messageId: string, instanceName: string) => Promise<void>;
  forwardMessage: (target: string | any | any[], message: MessageType, instanceName: string) => Promise<void>;
  sendMediaFromUrl: (contactId: string, mediaUrl: string, mediaType: 'image' | 'video' | 'audio' | 'document', instanceName: string, caption?: string, fileName?: string, responseType?: CannedResponseType, isPtt?: boolean) => Promise<void>;
  uploadAndSendMedia: (
    contactId: string,
    file: File,
    mediaType: 'image' | 'video' | 'audio' | 'document',
    instanceName: string,
    isPtt?: boolean,
    caption?: string,
    options?: { ptv?: boolean; viewOnce?: boolean; retryPseudoId?: string }
  ) => Promise<void>;
  retryFailedMediaUpload: (contactId: string, retryKey: string) => Promise<void>;
  updateContactCRM: (contactId: string, payload: Partial<ContactRow>) => Promise<void>;
  deleteContact: (contactId: string) => Promise<void>;
  togglePinContact: (contactId: string, instanceId?: string) => Promise<void>;
  toggleFavorite: (contactId: string) => Promise<void>;
  toggleBlockContact: (contactId: string) => Promise<void>;
  markAllAsRead: () => Promise<void>;
  fetchContactPicture: (contactId: string, jid: string, instanceName: string) => Promise<void>;

  // Omnichannel Actions
  fetchTenantAgents: () => Promise<void>;
  createAgent: (payload: { full_name: string; email: string; role: string; password?: string; allowed_instances?: string[]; allowed_companies?: string[]; signature?: string; use_signature?: boolean; }) => Promise<void>;
  updateAgent: (id: string, payload: { full_name: string; email: string; role: string; password?: string; allowed_instances?: string[]; allowed_companies?: string[]; signature?: string; use_signature?: boolean; }) => Promise<void>;
  deleteAgent: (id: string) => Promise<void>;
  updateConversationField: (contactId: string, payload: Record<string, any>) => Promise<void>;
  updateAgentProfile: (fullName: string, signature: string, use_signature: boolean) => Promise<void>;
  updateInstanceEnabledGroups: (instanceId: string, groupJids: string[], activeGroupItems?: any[]) => Promise<void>;

  // Gemini Actions
  // Automations
  automations: any[];
  fetchAutomations: () => Promise<void>;

  // User Settings
  userSettings: any;
  filterType: string;
  setFilterType: (filter: string) => Promise<void>;

  // Labels
  fetchTenantLabels: () => Promise<void>;
  assignLabelToConversation: (contactId: string, labelId: string) => Promise<void>;
  removeLabelFromConversation: (contactId: string, labelId: string) => Promise<void>;
  syncConversationLabelsWithTags: (realContactId: string, tags: string[]) => Promise<void>;

  // Quick Replies
  quickReplies: QuickReply[];
  fetchQuickReplies: () => Promise<void>;
  addQuickReply: (shortcut: string, content: string, mediaUrl?: string, mediaType?: string, type?: CannedResponseType, categoryId?: string | null) => Promise<void>;
  updateQuickReply: (id: string, shortcut: string, content: string, mediaUrl?: string, mediaType?: string, type?: CannedResponseType, categoryId?: string | null) => Promise<void>;
  deleteQuickReply: (id: string) => Promise<void>;

  // Quick Reply Categories (Pastas e Subcategorias)
  addQuickReplyCategory: (category: Omit<QuickReplyCategory, 'id' | 'created_at'>) => Promise<void>;
  updateQuickReplyCategory: (id: string, updates: Partial<QuickReplyCategory>) => Promise<void>;
  deleteQuickReplyCategory: (id: string) => Promise<void>;

  // Contact Groups (Grupos Empresariais)
  addContactGroup: (group: Omit<ContactGroup, 'id'>) => Promise<void>;
  updateContactGroup: (id: string, group: Partial<ContactGroup>) => Promise<void>;
  deleteContactGroup: (id: string) => Promise<void>;

  // Theme Global
  theme: 'light' | 'dark';
  setTheme: (theme: 'light' | 'dark') => void;

  // Operations Logs
  logOperation: (action: 'INSERT' | 'UPDATE' | 'DELETE', tableName: string, recordId: string, beforeState: any, afterState: any) => Promise<void>;
  undoOperation: (logId: string, password: string) => Promise<{ success: boolean; error?: string }>;
  toggleUnread: (contactId: string, currentUnread: number) => Promise<void>;
  markAsRead: (contactId: string) => Promise<void>;
  ticketMode: boolean;
  setTicketMode: (active: boolean) => void;
  reopenConversation: (contactId: string) => Promise<void>;
  resolveConversation: (
    contactId: string,
    reactivateAi?: boolean,
    options?: { nextActiveChatId?: string | null; forceReactivateAi?: boolean }
  ) => Promise<{ closedTicket?: any } | void>;

  // Detalhes de Tickets e Histórico
  activeTicket: ChatTicket | null;
  contactTickets: ChatTicket[];
  loadTicketsForContact: (contactId: string) => Promise<void>;
  openTicketForContact: (contactId: string, problemDescription?: string) => Promise<ChatTicket | null>;
  updateActiveTicketDescription: (ticketId: number, description: string) => Promise<void>;
  resolveActiveTicket: (ticketId: number, problemDescription: string, resolutionSummary: string, metadata: any) => Promise<void>;

  lastBatchResolvedConversations: { conversationId: string, contactId: string, previousStatus: string, assignedTo: string | null, instanceId?: string | null }[] | null;
  resolveAllConversations: (onlyMine?: boolean) => Promise<{ success: boolean, count: number }>;
  undoLastBatchResolve: () => Promise<boolean>;

  // Despausar I.A em Lote (Bulk AI Resume)
  bulkResumeModalConfig: { open: boolean; instanceIds?: string[] | null; initialScope?: BulkAiResumeScope } | null;
  openBulkResumeAiModal: (config?: { instanceIds?: string[] | null; initialScope?: BulkAiResumeScope }) => void;
  closeBulkResumeAiModal: () => void;
  lastBulkResumeUndoItems: BulkAiResumeUndoItem[] | null;
  bulkResumeUndoToast: { count: number; timestamp: number } | null;
  dismissBulkResumeUndoToast: () => void;
  previewPausedAiConversations: (options?: BulkAiResumeFilterOptions) => Promise<{
    summary: PausedConversationsSummary;
    items: ClassifiedPausedConversation[];
    allPausedRows: ClassifiedPausedConversation[];
  }>;
  bulkResumeAiConversations: (
    options?: BulkAiResumeFilterOptions & { clearAssignedTo?: boolean }
  ) => Promise<{ success: boolean; count: number; error?: string }>;
  undoLastBulkResumeAi: () => Promise<boolean>;
  clearStore: () => void;
  reopenedTicketToast: { contactName: string; reason?: string } | null;
  setReopenedTicketToast: (toast: { contactName: string; reason?: string } | null) => void;
  historySyncError: { title: string; message: string; details?: string } | null;
  setHistorySyncError: (error: { title: string; message: string; details?: string } | null) => void;

  // Ações de Anotações Internas e CRM
  createInternalNote: (
    contactId: string,
    text: string,
    mediaUrl?: string,
    mediaType?: string,
    mediaMetadata?: any,
    isTask?: boolean,
    assignedTo?: string | null,
    checklistItems?: any[]
  ) => Promise<any>;

  editInternalNote: (
    noteId: string,
    text: string,
    isTask?: boolean,
    assignedTo?: string | null,
    checklistItems?: any[]
  ) => Promise<void>;

  deleteInternalNote: (
    noteId: string,
    contactId: string
  ) => Promise<void>;

  toggleChecklistItem: (
    noteId: string,
    itemId: string,
    completed: boolean
  ) => Promise<void>;

  requestTranscription: (messageId: string, mediaUrl: string) => Promise<void>;
  requestImageAnalysis: (messageId: string, mediaUrl: string, caption?: string) => Promise<void>;

  appointments: AppointmentType[];
  fetchAppointments: () => Promise<void>;
  createAppointment: (appointment: Omit<AppointmentType, 'id' | 'created_at' | 'tenant_id'>) => Promise<void>;
  updateAppointment: (id: string, payload: Partial<AppointmentType>) => Promise<void>;
  deleteAppointment: (id: string) => Promise<void>;
}

export type CannedResponseType = 'STANDARD' | 'TUTORIAL';

export interface QuickReplyCategory {
  id: string;
  name: string;
  shortcut?: string;
  parent_id?: string | null;
  color?: string;
  icon?: string;
  description?: string;
  order?: number;
  created_at?: string;
}

export interface QuickReply {
  id: string;
  tenant_id: string;
  shortcut: string;
  content: string;
  type?: CannedResponseType;
  media_url?: string;
  media_type?: string;
  category_id?: string | null;
  created_at?: string;
}

function parseAdvancedMsgMetadata(m: any) {
  let derivedType = m.message_type;
  let derivedText = m.text_content;
  let derivedQuoted: any = undefined;
  let vcardWaid: string | undefined = undefined;

  try {
    const payloadMessage = m.raw_payload?.message;
    if (payloadMessage) {
      let contextInfo = null;
      if (payloadMessage.extendedTextMessage?.contextInfo) {
        contextInfo = payloadMessage.extendedTextMessage.contextInfo;
      } else if (payloadMessage.imageMessage?.contextInfo) {
        contextInfo = payloadMessage.imageMessage.contextInfo;
      } else if (payloadMessage.videoMessage?.contextInfo) {
        contextInfo = payloadMessage.videoMessage.contextInfo;
      } else if (payloadMessage.documentMessage?.contextInfo) {
        contextInfo = payloadMessage.documentMessage.contextInfo;
      } else if (payloadMessage.audioMessage?.contextInfo) {
        contextInfo = payloadMessage.audioMessage.contextInfo;
      } else if (payloadMessage.contactMessage?.contextInfo) {
        contextInfo = payloadMessage.contactMessage.contextInfo;
      }

      if (contextInfo && contextInfo.quotedMessage) {
        const qm = contextInfo.quotedMessage;
        let qText = '📎 Mídia';
        if (qm.conversation) qText = qm.conversation;
        else if (qm.extendedTextMessage?.text) qText = qm.extendedTextMessage.text;
        else if (qm.imageMessage) qText = qm.imageMessage.caption || '📸 Imagem';
        else if (qm.videoMessage) qText = qm.videoMessage.caption || '🎥 Vídeo';
        else if (qm.audioMessage) qText = '🎵 Áudio';
        else if (qm.documentMessage) qText = '📁 Documento';

        derivedQuoted = {
          id: contextInfo.stanzaId,
          sender: contextInfo.participant,
          text: qText
        };
      }

      const extractedLocation = extractWhatsAppLocationData({
        mediaType: m.message_type,
        text: m.text_content,
        raw_payload: m.raw_payload
      });
      if (extractedLocation && (extractedLocation.hasNativeLocationPayload || m.message_type === 'location')) {
        derivedType = 'location';
        if (extractedLocation.formattedCoords) {
          const locLabel = extractedLocation.name || extractedLocation.address || extractedLocation.caption || extractedLocation.subtitle;
          const locPrefix = extractedLocation.isLiveLocation ? '📍 Localização em tempo real' : '📍 Localização';
          derivedText = `${locPrefix} (${extractedLocation.formattedCoords})${locLabel ? ` — ${locLabel}` : ''}`;
        }
      } else if (payloadMessage.contactMessage) {
        derivedType = 'contact';
        derivedText = payloadMessage.contactMessage.displayName || payloadMessage.contactMessage.vcard?.match(/FN:(.+)/)?.[1] || 'Contato';
        const waidMatch = payloadMessage.contactMessage.vcard?.match(/waid=(\d+)/);
        if (waidMatch) {
          vcardWaid = waidMatch[1];
        }
      } else if (payloadMessage.contactsArrayMessage) {
        derivedType = 'contact';
        derivedText = payloadMessage.contactsArrayMessage.displayName || 'Vários Contatos';
      }
    }
  } catch (e) { }

  // Extração resiliente para mensagens de Contato / vCard
  if (m.message_type === 'contact' || derivedType === 'contact') {
    derivedType = 'contact';
    const vcardCandidate =
      m.raw_payload?.message?.contactMessage?.vcard ||
      m.raw_payload?.contacts?.contacts?.[0]?.vcard ||
      m.raw_payload?.vcard ||
      (typeof m.raw_payload === 'string' && m.raw_payload.includes('BEGIN:VCARD') ? m.raw_payload : '');

    if (vcardCandidate) {
      const waidMatch = vcardCandidate.match(/waid=(\d+)/) || vcardCandidate.match(/TEL.*?[:=]\s*([+\d\s\-()]+)/i);
      if (waidMatch && !vcardWaid) {
        vcardWaid = waidMatch[1].replace(/\D/g, '');
      }
      const fnMatch = vcardCandidate.match(/FN:(.+)/i);
      if (fnMatch && (!derivedText || derivedText.startsWith('👤'))) {
        derivedText = fnMatch[1].trim();
      }
    }
    if (!derivedText && m.raw_payload?.contacts?.displayName) {
      derivedText = m.raw_payload.contacts.displayName;
    }
  }

  let buttons: any[] = [];

  try {
    const payloadMessage = m.raw_payload?.message;
    if (payloadMessage) {
      let targetMsg = payloadMessage;
      if (targetMsg?.viewOnceMessageV2?.message) targetMsg = targetMsg.viewOnceMessageV2.message;
      else if (targetMsg?.viewOnceMessage?.message) targetMsg = targetMsg.viewOnceMessage.message;
      else if (targetMsg?.documentWithCaptionMessage?.message) targetMsg = targetMsg.documentWithCaptionMessage.message;

      if (targetMsg?.templateMessage?.interactiveMessageTemplate) {
        const imt = targetMsg.templateMessage.interactiveMessageTemplate;
        const full = [];
        if (imt.header?.title) full.push(`*${imt.header.title.trim()}*`);
        if (imt.body?.text) full.push(imt.body.text.trim());
        if (imt.footer?.text) full.push(`_${imt.footer.text.trim()}_`);
        if (full.length > 0) derivedText = full.join('\n\n');
        derivedType = 'interactive';

        if (imt.nativeFlowMessage?.buttons) {
          buttons = imt.nativeFlowMessage.buttons.map((b: any, i: number) => {
            let dt = b.name;
            let url;
            try { if (b.buttonParamsJson) { const pj = JSON.parse(b.buttonParamsJson); dt = pj.display_text || dt; url = pj.url; } } catch (e) { }
            return { id: `btn_${i}`, text: dt, url, type: 'action' };
          });
        }
      } else if (targetMsg?.interactiveMessage) {
        const im = targetMsg.interactiveMessage;
        const full = [];
        if (im.header?.title) full.push(`*${im.header.title.trim()}*`);
        else if (im.header?.subtitle) full.push(`*${im.header.subtitle.trim()}*`);
        if (im.body?.text) full.push(im.body.text.trim());
        if (im.footer?.text) full.push(`_${im.footer.text.trim()}_`);
        if (full.length > 0) derivedText = full.join('\n\n');
        derivedType = 'interactive';

        if (im.nativeFlowMessage?.buttons) {
          buttons = im.nativeFlowMessage.buttons.map((b: any, i: number) => {
            let dt = b.name;
            let url;
            try { if (b.buttonParamsJson) { const pj = JSON.parse(b.buttonParamsJson); dt = pj.display_text || dt; url = pj.url; } } catch (e) { }
            return { id: `btn_${i}`, text: dt, url, type: 'action' };
          });
        }
      } else if (targetMsg?.templateMessage?.hydratedTemplate) {
        const ht = targetMsg.templateMessage.hydratedTemplate;
        const full = [];
        if (ht.hydratedTitleText) full.push(`*${ht.hydratedTitleText.trim()}*`);
        if (ht.hydratedContentText) full.push(ht.hydratedContentText.trim());
        if (ht.hydratedFooterText) full.push(`_${ht.hydratedFooterText.trim()}_`);
        if (full.length > 0) derivedText = full.join('\n\n');
        derivedType = 'template';

        if (ht.hydratedButtons) {
          buttons = ht.hydratedButtons.map((b: any, i: number) => {
            const btn = b.quickReplyButton || b.urlButton || b.callButton;
            return { id: `btn_${i}`, text: btn?.displayText || btn?.text || 'Botão', url: btn?.url, type: 'action' };
          });
        }
      } else if (targetMsg?.buttonsMessage) {
        const bm = targetMsg.buttonsMessage;
        const full = [];
        if (bm.contentText) full.push(bm.contentText.trim());
        if (bm.footerText) full.push(`_${bm.footerText.trim()}_`);
        if (full.length > 0) derivedText = full.join('\n\n');
        derivedType = 'buttons';

        if (bm.buttons) {
          buttons = bm.buttons.map((b: any, i: number) => ({
            id: b.buttonId || `btn_${i}`, text: b.buttonText?.displayText || 'Botão', type: 'action'
          }));
        }
      } else if (targetMsg?.listMessage) {
        const lm = targetMsg.listMessage;
        const full = [];
        if (lm.title) full.push(`*${lm.title.trim()}*`);
        if (lm.description) full.push(lm.description.trim());
        if (lm.footerText) full.push(`_${lm.footerText.trim()}_`);
        if (full.length > 0) derivedText = full.join('\n\n');
        derivedType = 'list';

        buttons = [{ id: 'list_btn', text: lm.buttonText || 'Ver Opções', type: 'action' }];
      }
    }
  } catch (e) { }

  return { mediaType: derivedType, text: derivedText, quoted: derivedQuoted, buttons: buttons.length > 0 ? buttons : undefined, vcardWaid };
}

function sanitizeContactName(targetName: string | null | undefined, fallbackPhone: string | null | undefined, tenantName: string | null | undefined): string | null {
  return sanitizeContactNameValue(targetName, fallbackPhone, tenantName ? [tenantName] : []);
}
const instanceStatusTimeouts: Record<string, ReturnType<typeof setTimeout>> = {};
let inFlightInitialDataPromise: Promise<void> | null = null;
let inFlightInitialDataKey = '';
let inFlightTenantConfigPromise: Promise<void> | null = null;
let lastSupportFetchAt = 0;

export const useChatStore = create<ChatState>((set, get) => ({
  contacts: [],
  activeChatId: null,
  evolutionConnected: false,
  instancesStatus: {},
  realtimeStatus: 'disconnected',
  hasRealtimeConnectedOnce: false,
  setInstanceStatus: (id, status) => {
    const existingStatus = get().instancesStatus[id];
    if (status === 'connected' || status === 'connected_local') {
      if (instanceStatusTimeouts[id]) {
        clearTimeout(instanceStatusTimeouts[id]);
        delete instanceStatusTimeouts[id];
      }
      if ((window as any)[`_offline_checks_${id}`]) {
        clearInterval((window as any)[`_offline_checks_${id}`]);
        delete (window as any)[`_offline_checks_${id}`];
      }
      if (existingStatus === status) return;
      set(state => ({ instancesStatus: { ...state.instancesStatus, [id]: status } }));
    } else {
      const currentState = existingStatus;
      // Se a instância já estava conectada, não rebaixa visualmente de imediato (tolerância de 35s contra falsos positivos de oscilação transitória)
      if (currentState === 'connected' || currentState === 'connected_local') {
        if ((window as any)[`_offline_checks_${id}`] || instanceStatusTimeouts[id]) {
          return;
        }

        let checkCount = 0;
        const maxChecks = 2;
        const checkIntervalMs = 18000; // 18s por verificação (total ~36s de carência)

        const intervalId = setInterval(async () => {
          checkCount++;
          try {
            const { data } = await supabase.from('whatsapp_instances').select('status').eq('id', id).maybeSingle();
            const dbStatus = data?.status || 'offline';

            if (dbStatus === 'connected' || dbStatus === 'connected_local') {
              if (get().instancesStatus[id] !== dbStatus) {
                set(state => ({ instancesStatus: { ...state.instancesStatus, [id]: dbStatus } }));
              }
              clearInterval(intervalId);
              delete (window as any)[`_offline_checks_${id}`];
              return;
            }

            if (checkCount >= maxChecks) {
              if (get().instancesStatus[id] !== dbStatus) {
                set(state => ({ instancesStatus: { ...state.instancesStatus, [id]: dbStatus } }));
              }
              clearInterval(intervalId);
              delete (window as any)[`_offline_checks_${id}`];
            }
          } catch (err) {
            console.error(`[Status Debounce] Erro ao checar status da instância ${id}:`, err);
          }
        }, checkIntervalMs);

        (window as any)[`_offline_checks_${id}`] = intervalId;
      } else {
        if (existingStatus !== status) {
          set(state => ({ instancesStatus: { ...state.instancesStatus, [id]: status } }));
        }
        // Se o status for transitório (connecting/reconnecting), agenda revalidação e timeout de segurança
        if (status === 'connecting' || status === 'reconnecting' || status === 'reconnecting_local') {
          if (instanceStatusTimeouts[id]) {
            clearTimeout(instanceStatusTimeouts[id]);
          }
          instanceStatusTimeouts[id] = setTimeout(async () => {
            delete instanceStatusTimeouts[id];
            try {
              const { data } = await supabase.from('whatsapp_instances').select('status').eq('id', id).maybeSingle();
              if (data?.status && data.status !== 'connecting' && data.status !== 'reconnecting') {
                set(state => ({ instancesStatus: { ...state.instancesStatus, [id]: data.status } }));
              } else {
                // Se após 18 segundos a instância ainda não conectou, assume 'disconnected' localmente para liberar reconexão
                console.warn(`[chatStore] Instância ${id} não confirmou conexão em 18s. Assumindo status 'disconnected' localmente.`);
                set(state => ({ instancesStatus: { ...state.instancesStatus, [id]: 'disconnected' } }));
              }
            } catch (e) {
              set(state => ({ instancesStatus: { ...state.instancesStatus, [id]: 'disconnected' } }));
            }
          }, 18000);
        }
      }
    }
  },
  connectedInstanceName: null,
  rawInstances: [],
  tenantInfo: (() => {
    if (typeof window === 'undefined') return null;
    const tid = localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
    const tname = localStorage.getItem('current_tenant_name') || sessionStorage.getItem('current_tenant_name');
    if (tid) {
      return {
        id: tid,
        name: (tname && tname !== 'Carregando...') ? tname : 'X-Point Soluções'
      } as any;
    }
    return null;
  })(),
  agents: [],
  crmBoards: [],
  modalReason: null,
  isSubscribed: false,
  isSyncingHistory: {},
  pictureFetchLocks: {},
  appVersion: null,
  activeChannelFilter: localStorage.getItem('activeChannelFilter') || null,
  activeChannelName: localStorage.getItem('activeChannelName') || null,
  selectedChannelFilters: (() => {
    try {
      const saved = localStorage.getItem('selectedChannelFilters');
      if (saved) return JSON.parse(saved);
      const single = localStorage.getItem('activeChannelFilter');
      return single ? [single] : [];
    } catch (e) {
      return [];
    }
  })(),
  isChannelLoading: false,
  isQRModalOpen: false,
  qrModalTargetInstance: null,
  automations: [],
  tenantLabels: [],
  isSearchingGlobally: false,
  isSearchingMessages: false,
  quickReplies: [],
  appointments: [],
  filterType: (typeof window !== 'undefined' ? localStorage.getItem('chat_filter_preference') : null) || 'all',
  theme:
    typeof window !== 'undefined' &&
    (localStorage.getItem('theme') === 'dark' ||
      (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')) ||
      (!localStorage.getItem('theme') &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches))
      ? 'dark'
      : 'light',
  ticketMode: typeof window !== 'undefined' ? localStorage.getItem('chatboot_ticket_mode') === 'true' : false,
  lastBatchResolvedConversations: null,
  bulkResumeModalConfig: null,
  openBulkResumeAiModal: (config) => set({
    bulkResumeModalConfig: {
      open: true,
      instanceIds: config?.instanceIds ?? null,
      initialScope: config?.initialScope ?? 'all'
    }
  }),
  closeBulkResumeAiModal: () => set({ bulkResumeModalConfig: null }),
  lastBulkResumeUndoItems: null,
  bulkResumeUndoToast: null,
  dismissBulkResumeUndoToast: () => set({ bulkResumeUndoToast: null }),
  activeTicket: null,
  contactTickets: [],
  reopenedTicketToast: null,
  setReopenedTicketToast: (toast) => set({ reopenedTicketToast: toast }),
  isOpeningNotificationChat: false,
  notificationJumpToast: null,
  setNotificationJumpToast: (toast) => set({ notificationJumpToast: toast }),
  historySyncError: null,
  setHistorySyncError: (error) => set({ historySyncError: error }),
  isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
  setOfflineStatus: (status) => set({ isOffline: status }),
  globalAiEnabled: (() => {
    const cached = readCachedGlobalAiState(getActiveTenantIdFromStorage());
    return cached ? cached.enabled : true;
  })(),
  setGlobalAiEnabled: (enabled) => set({ globalAiEnabled: enabled }),
  globalAiAuditInfo: (() => {
    const cached = readCachedGlobalAiState(getActiveTenantIdFromStorage());
    return cached ? cached.audit : null;
  })(),
  setGlobalAiAuditInfo: (audit) => set({ globalAiAuditInfo: audit }),
  aiDiagnosticsReport: null,
  isAiValidating: false,
  showAiDiagnosticsModal: false,
  setShowAiDiagnosticsModal: (show) => set({ showAiDiagnosticsModal: show }),

  runAiDiagnostics: async (customTenantId?: string) => {
    const tenantId = customTenantId || get().tenantInfo?.id;
    if (!tenantId) return null;
    set({ isAiValidating: true });
    try {
      const report = await runAiHealthCheck(tenantId);
      set({ aiDiagnosticsReport: report, isAiValidating: false });
      return report;
    } catch (err) {
      console.error('[chatStore] Erro ao executar diagnóstico de IA:', err);
      set({ isAiValidating: false });
      return null;
    }
  },

  toggleGlobalAi: async (forceState?: boolean) => {
    if (isGlobalAiToggleInFlight) return;
    const existingTenant = get().tenantInfo;
    const targetTenantId = existingTenant?.id || getActiveTenantIdFromStorage();
    if (!targetTenantId) {
      dispatchGlobalAiToast('Não foi possível identificar a empresa ativa para salvar o Robô I.A.', 'warning', 4000);
      return;
    }
    const tenant = existingTenant?.id ? existingTenant : ({ id: targetTenantId } as any);
    isGlobalAiToggleInFlight = true;
    try {
      const prevValue = get().globalAiEnabled;
      const prevAudit = get().globalAiAuditInfo;
      const newValue = typeof forceState === 'boolean' ? forceState : !prevValue;

    // Se estiver ativando o Robô I.A, disparar validação de prontidão
    if (newValue) {
      window.dispatchEvent(new CustomEvent('toast', {
        detail: {
          message: 'Validando prontidão e componentes do Robô I.A...',
          type: 'info',
          duration: 3500
        }
      }));

      // Executa validação de saúde do Robô IA
      get().runAiDiagnostics(tenant.id).then((report) => {
        if (!report) return;

        if (report.hasErrors) {
          window.dispatchEvent(new CustomEvent('toast', {
            detail: {
              message: '⚠️ Atenção: Falhas de configuração detectadas no Robô I.A! Verifique o diagnóstico.',
              type: 'error',
              duration: 7000
            }
          }));
          set({ showAiDiagnosticsModal: true });
        } else if (report.hasWarnings) {
          window.dispatchEvent(new CustomEvent('toast', {
            detail: {
              message: '⚡ Robô I.A ativo com avisos de configuração. Clique no ícone (i) para ver o diagnóstico.',
              type: 'warning',
              duration: 5000
            }
          }));
        } else {
          window.dispatchEvent(new CustomEvent('toast', {
            detail: {
              message: '🤖 Robô I.A validado com 100% de sucesso! Motor ativo e pronto para responder.',
              type: 'success',
              duration: 5000
            }
          }));
        }
      });
    }

    // Identificar o nome do operador atual
    const currentUserEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')) : null;
    const currentUserName = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_name') || localStorage.getItem('current_user_name')) : null;
    const me = get().agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail?.toLowerCase());

    let operatorName = currentUserName || me?.full_name || currentUserEmail?.split('@')[0] || 'Usuário';
    if (operatorName.includes('@')) {
      operatorName = operatorName.split('@')[0];
    }
    operatorName = operatorName.trim();

    const nowIso = new Date().toISOString();
    const auditData = {
      status: (newValue ? 'active' : 'inactive') as 'active' | 'inactive',
      updated_by: operatorName,
      updated_at: nowIso
    };

    set({
      globalAiEnabled: newValue,
      globalAiAuditInfo: auditData
    });
    writeCachedGlobalAiState(tenant.id, { enabled: newValue, audit: auditData });

    try {
      // Buscar settings atuais no Supabase para não sobrescrever outros campos do JSONB
      const { data: comp } = await supabase.from('companies').select('id, settings').eq('id', tenant.id).maybeSingle();
      let preVerifiedAuth: Awaited<ReturnType<typeof resolveVerifiedCompanyAuthorization>> | null = null;
      if (!comp) {
        preVerifiedAuth = await resolveVerifiedCompanyAuthorization(tenant.id);
      }

      const currentSettings =
        (comp?.settings && typeof comp.settings === 'object')
          ? comp.settings
          : (preVerifiedAuth?.companyRow?.settings && typeof preVerifiedAuth.companyRow.settings === 'object')
            ? preVerifiedAuth.companyRow.settings
            : (tenant?.settings && typeof tenant.settings === 'object' ? tenant.settings : {});

      const updatedSettings = {
        ...currentSettings,
        global_ai_audit: auditData,
        inbox_ai_overrides: {}
      };

      const { data: updatedRow, error: updateErr } = await supabase
        .from('companies')
        .update({
          global_ai_enabled: newValue,
          settings: updatedSettings
        })
        .eq('id', tenant.id)
        .select('id, global_ai_enabled, settings')
        .maybeSingle();

      let confirmedRow: any = updatedRow;
      let finalSettings = updatedSettings;

      // PostgREST retorna HTTP 204 (updatedRow=null, error=null) quando RLS bloqueia UPDATE (0 linhas alteradas).
      if (!isPostgrestUpdateConfirmed({ updatedRow, error: updateErr })) {
        const authCheck = preVerifiedAuth || await resolveVerifiedCompanyAuthorization(tenant.id);
        if (!authCheck.authorized || !authCheck.canToggleAi) {
          throw updateErr || new Error('Sessão expirada ou sem permissão RLS para atualizar companies.global_ai_enabled');
        }

        const baseSettings =
          (authCheck.companyRow?.settings && typeof authCheck.companyRow.settings === 'object')
            ? authCheck.companyRow.settings
            : currentSettings;
        finalSettings = {
          ...baseSettings,
          global_ai_audit: auditData,
          inbox_ai_overrides: {}
        };

        const { data: fallbackRow, error: fallbackErr } = await masterSupabase
          .from('companies')
          .update({
            global_ai_enabled: newValue,
            settings: finalSettings
          })
          .eq('id', tenant.id)
          .select('id, global_ai_enabled, settings')
          .maybeSingle();

        if (!isPostgrestUpdateConfirmed({ updatedRow: fallbackRow, error: fallbackErr })) {
          throw fallbackErr || new Error('Banco não confirmou gravação em companies.global_ai_enabled');
        }
        confirmedRow = fallbackRow;
      }

      const persistedEnabled =
        typeof confirmedRow?.global_ai_enabled === 'boolean' ? confirmedRow.global_ai_enabled : newValue;
      const persistedAudit = confirmedRow?.settings?.global_ai_audit || auditData;

      writeCachedGlobalAiState(tenant.id, { enabled: persistedEnabled, audit: persistedAudit });

      set(s => ({
        globalAiEnabled: persistedEnabled,
        globalAiAuditInfo: persistedAudit,
        tenantInfo: s.tenantInfo
          ? { ...s.tenantInfo, global_ai_enabled: persistedEnabled, settings: confirmedRow?.settings || finalSettings }
          : (preVerifiedAuth?.companyRow
              ? { ...preVerifiedAuth.companyRow, global_ai_enabled: persistedEnabled, settings: confirmedRow?.settings || finalSettings }
              : s.tenantInfo)
      }));

      get().logOperation(
        'UPDATE',
        'companies',
        tenant.id,
        { global_ai_enabled: prevValue, global_ai_audit: prevAudit },
        { global_ai_enabled: persistedEnabled, global_ai_audit: persistedAudit }
      );

      if (!persistedEnabled) {
        dispatchGlobalAiToast('⏸️ Robô I.A desativado e salvo para esta empresa.', 'info', 3500);
      }
    } catch (e) {
      console.error("Erro ao atualizar status global do IA:", e);
      writeCachedGlobalAiState(tenant.id, { enabled: prevValue, audit: prevAudit });
      set({ globalAiEnabled: prevValue, globalAiAuditInfo: prevAudit }); // Reverter
      dispatchGlobalAiToast('Não foi possível salvar o status do Robô I.A no banco. Alteração revertida.', 'error', 5000);
    }
    } finally {
      isGlobalAiToggleInFlight = false;
    }
  },

  toggleInboxAi: async (instanceId: string, instanceName?: string, forceState?: boolean) => {
    if (!instanceId) return;
    const existingTenant = get().tenantInfo;
    const targetTenantId = existingTenant?.id || getActiveTenantIdFromStorage();
    if (!targetTenantId) {
      dispatchGlobalAiToast('Não foi possível identificar a empresa ativa para atualizar a IA desta caixa.', 'warning', 4000);
      return;
    }

    const globalEnabled = get().globalAiEnabled;
    const prevSettings = (existingTenant?.settings && typeof existingTenant.settings === 'object')
      ? existingTenant.settings
      : {};
    const prevOverrides = (prevSettings.inbox_ai_overrides && typeof prevSettings.inbox_ai_overrides === 'object')
      ? prevSettings.inbox_ai_overrides
      : {};

    const currentEffective = typeof prevOverrides[instanceId] === 'boolean'
      ? prevOverrides[instanceId]
      : Boolean(globalEnabled);
    const nextValue = typeof forceState === 'boolean' ? forceState : !currentEffective;

    const optimisticOverrides = {
      ...prevOverrides,
      [instanceId]: nextValue
    };
    const optimisticSettings = {
      ...prevSettings,
      inbox_ai_overrides: optimisticOverrides
    };

    if (existingTenant) {
      set(s => ({
        tenantInfo: s.tenantInfo ? { ...s.tenantInfo, settings: optimisticSettings } : s.tenantInfo
      }));
    }

    try {
      const { data: comp } = await supabase.from('companies').select('id, settings').eq('id', targetTenantId).maybeSingle();
      let preVerifiedAuth: Awaited<ReturnType<typeof resolveVerifiedCompanyAuthorization>> | null = null;
      if (!comp) {
        preVerifiedAuth = await resolveVerifiedCompanyAuthorization(targetTenantId);
      }

      const dbBaseSettings =
        (comp?.settings && typeof comp.settings === 'object')
          ? comp.settings
          : (preVerifiedAuth?.companyRow?.settings && typeof preVerifiedAuth.companyRow.settings === 'object')
            ? preVerifiedAuth.companyRow.settings
            : prevSettings;

      const updatedSettings = {
        ...dbBaseSettings,
        inbox_ai_overrides: {
          ...(dbBaseSettings?.inbox_ai_overrides && typeof dbBaseSettings.inbox_ai_overrides === 'object'
            ? dbBaseSettings.inbox_ai_overrides
            : {}),
          [instanceId]: nextValue
        }
      };

      const { data: updatedRow, error: updateErr } = await supabase
        .from('companies')
        .update({ settings: updatedSettings })
        .eq('id', targetTenantId)
        .select('id, global_ai_enabled, settings')
        .maybeSingle();

      let confirmedRow: any = updatedRow;
      if (!isPostgrestUpdateConfirmed({ updatedRow, error: updateErr })) {
        const { data: fallbackRow, error: fallbackErr } = await masterSupabase
          .from('companies')
          .update({ settings: updatedSettings })
          .eq('id', targetTenantId)
          .select('id, global_ai_enabled, settings')
          .maybeSingle();

        if (!isPostgrestUpdateConfirmed({ updatedRow: fallbackRow, error: fallbackErr })) {
          throw fallbackErr || updateErr || new Error('Falha ao gravar status da IA da caixa no banco.');
        }
        confirmedRow = fallbackRow;
      }

      set(s => ({
        tenantInfo: s.tenantInfo
          ? { ...s.tenantInfo, settings: confirmedRow?.settings || updatedSettings }
          : s.tenantInfo
      }));

      const label = instanceName || 'caixa selecionada';
      if (nextValue) {
        // Auto-auditoria instantânea da caixa ao ativar IA individualmente:
        // 1. Garante que settings.bot_active na instância não esteja desligado
        // 2. Habilita autoReply: true nos robôs ativos vinculados a essa caixa caso estivessem com Escuta Ativa OFF
        // 3. Detecta Filtro de Teste / Sandbox (bot_test_numbers) e oferece liberação imediata para todos os clientes
        try {
          const [{ data: instRow }, { data: tenantBots }] = await Promise.all([
            supabase.from('whatsapp_instances').select('id, settings').eq('id', instanceId).maybeSingle(),
            supabase.from('bots').select('id, name, status, autoReply, channels').eq('tenant_id', targetTenantId)
          ]);

          const instSettings = (instRow?.settings && typeof instRow.settings === 'object') ? instRow.settings : {};
          const instPatch: Record<string, any> = { ...instSettings };
          let instNeedsSave = false;

          if (instSettings.bot_active === false) {
            instPatch.bot_active = true;
            instNeedsSave = true;
          }

          const sandboxNums = String(instSettings.bot_test_numbers || '').trim();
          if (sandboxNums.length > 0 && typeof window !== 'undefined') {
            const shouldClearSandbox = window.confirm(
              `⚠️ Atenção: A caixa "${label}" está em Modo Teste (Sandbox) e responde APENAS ao número: ${sandboxNums}.\n\nClientes reais estão sendo silenciados enquanto este filtro existir.\n\nDeseja REMOVER o filtro de teste agora para liberar a I.A. para TODOS os clientes?`
            );
            if (shouldClearSandbox) {
              instPatch.bot_test_numbers = '';
              instNeedsSave = true;
            }
          }

          if (instNeedsSave) {
            await supabase
              .from('whatsapp_instances')
              .update({ settings: instPatch })
              .eq('id', instanceId);

            set(s => ({
              availableInstancesList: s.availableInstancesList.map(inst =>
                inst.id === instanceId ? { ...inst, settings: instPatch } : inst
              )
            }));
          }

          const allBots = Array.isArray(tenantBots) ? tenantBots : [];
          const linkedActiveBots = allBots.filter(
            (b: any) => b.status === 'active' && Array.isArray(b.channels) && b.channels.includes(instanceId)
          );
          const botsWithAutoReplyOff = linkedActiveBots.filter((b: any) => b.autoReply === false);

          if (botsWithAutoReplyOff.length > 0) {
            await supabase
              .from('bots')
              .update({ autoReply: true })
              .in('id', botsWithAutoReplyOff.map((b: any) => b.id));
          }

          if (linkedActiveBots.length === 0) {
            dispatchGlobalAiToast(
              `⚠️ I.A. ativada na caixa "${label}", porém nenhum Robô I.A. ativo está vinculado a esta caixa em Configurações > Robôs.`,
              'warning',
              6000
            );
          } else if (sandboxNums.length > 0 && !instPatch.bot_test_numbers) {
            dispatchGlobalAiToast(
              `🤖 Robô I.A liberado para TODOS os clientes na caixa "${label}" (filtro de teste removido)!`,
              'success',
              5000
            );
          } else if (sandboxNums.length > 0 && instPatch.bot_test_numbers) {
            dispatchGlobalAiToast(
              `🤖 I.A. ativada na caixa "${label}" em Modo Sandbox (só responde p/ ${sandboxNums}).`,
              'warning',
              5500
            );
          } else {
            dispatchGlobalAiToast(
              globalEnabled
                ? `🤖 Robô I.A ativado na caixa "${label}"!`
                : `🤖 Robô I.A ativado exclusivamente para a caixa "${label}" (${linkedActiveBots.length} robô(s) ativo(s))!`,
              'success',
              4500
            );
          }
        } catch (auditErr) {
          console.warn('[toggleInboxAi] Aviso na auto-auditoria da caixa:', auditErr);
          dispatchGlobalAiToast(
            globalEnabled
              ? `🤖 Robô I.A ativado na caixa "${label}"!`
              : `🤖 Robô I.A ativado exclusivamente para a caixa "${label}"!`,
            'success',
            4500
          );
        }
      } else {
        dispatchGlobalAiToast(
          `⏸️ Robô I.A pausado na caixa "${label}".`,
          'info',
          3500
        );
      }
    } catch (err) {
      console.error('[toggleInboxAi] Erro ao salvar status de IA da caixa:', err);
      set(s => ({
        tenantInfo: s.tenantInfo ? { ...s.tenantInfo, settings: prevSettings } : s.tenantInfo
      }));
      dispatchGlobalAiToast('Não foi possível salvar o status do Robô I.A para esta caixa.', 'error', 4500);
    }
  },

  clearInboxSandboxFilter: async (instanceId: string, instanceName?: string) => {
    if (!instanceId) return false;
    try {
      const { data: instRow, error: selErr } = await supabase
        .from('whatsapp_instances')
        .select('id, settings')
        .eq('id', instanceId)
        .maybeSingle();
      if (selErr || !instRow) throw selErr || new Error('Caixa não encontrada.');

      const currentSettings = (instRow.settings && typeof instRow.settings === 'object') ? instRow.settings : {};
      const nextSettings = {
        ...currentSettings,
        bot_active: true,
        bot_test_numbers: ''
      };

      const { error: updErr } = await supabase
        .from('whatsapp_instances')
        .update({ settings: nextSettings })
        .eq('id', instanceId);
      if (updErr) throw updErr;

      set(s => ({
        availableInstancesList: s.availableInstancesList.map(inst =>
          inst.id === instanceId ? { ...inst, settings: nextSettings } : inst
        )
      }));
      window.dispatchEvent(new CustomEvent('inbox-settings-updated', { detail: { instanceId, settings: nextSettings } }));
      dispatchGlobalAiToast(
        `🔓 Filtro de teste removido da caixa "${instanceName || 'selecionada'}"! A I.A. agora responde a todos os clientes.`,
        'success',
        4500
      );
      return true;
    } catch (err: any) {
      console.error('[clearInboxSandboxFilter] Erro ao remover sandbox:', err);
      dispatchGlobalAiToast('Não foi possível remover o filtro Sandbox desta caixa.', 'error', 4000);
      return false;
    }
  },

  clearStore: () => {
    if (get().isSubscribed) {
      supabase.removeAllChannels();
    }
    if (typeof window !== 'undefined') {
      clearLegacyGlobalRemoteStorage(localStorage);
    }
    set({
      contacts: [],
      activeChatId: null,
      activeTicket: null,
      contactTickets: [],
      evolutionConnected: false,
      instancesStatus: {},
      realtimeStatus: 'disconnected',
      connectedInstanceName: null,
      tenantInfo: null,
      agents: [],
      modalReason: null,
      isSubscribed: false,
      isSyncingHistory: {},
      historySyncError: null,
      pictureFetchLocks: {},
      activeChannelFilter: null,
      activeChannelName: null,
      isChannelLoading: false,
      isQRModalOpen: false,
      qrModalTargetInstance: null,
      automations: [],
      tenantLabels: [],
      isSearchingGlobally: false,
      isSearchingMessages: false,
      quickReplies: [],
      appVersion: null,
      userSettings: {},
      filterType: 'all',
      bulkResumeModalConfig: null,
      lastBulkResumeUndoItems: null,
      bulkResumeUndoToast: null
    });
  },

  setFilterType: async (filter) => {
    localStorage.setItem('chat_filter_preference', filter);
    set({ filterType: filter });
    try {
      const email = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
      const state = get();
      if (email && state.tenantInfo) {
        const newSettings = { ...state.userSettings, filterType: filter };
        const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
        const dbClient = session ? supabase : masterSupabase;
        const { error } = await dbClient.from('tenant_users')
          .update({ settings: newSettings })
          .eq('email', email)
          .eq('tenant_id', state.tenantInfo.id);

        if (error) {
          console.error("Erro ao salvar filtro no Supabase:", error);
        } else {
          set({ userSettings: newSettings });
        }
      }
    } catch (e) {
      console.error('[setFilterType] Exceção:', e);
    }
  },

  setTheme: (theme) => {
    localStorage.setItem('theme', theme);
    const isDark = theme === 'dark';
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    const currentColor = isDark ? '#202c33' : '#f0f2f5';
    document.querySelectorAll('meta[name="theme-color"]').forEach(el => el.setAttribute('content', currentColor));
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', isDark ? 'dark' : 'light');
    document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.setAttribute('content', isDark ? 'black-translucent' : 'default');
    set({ theme });
  },

  setTicketMode: (active) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('chatboot_ticket_mode', String(active));
    }
    set({ ticketMode: active });
  },

  resolveAllConversations: async (onlyMine?: boolean) => {
    try {
      const state = get();
      const tenantInfo = state.tenantInfo;
      if (!tenantInfo) return { success: false, count: 0 };

      const currentUserEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')) : null;
      let agentName = 'Agente';
      let agentId: string | null = null;
      if (currentUserEmail) {
        const agent = state.agents.find(a => a.email === currentUserEmail);
        if (agent) {
          if (agent.full_name) agentName = agent.full_name;
          agentId = agent.id;
        }
      }

      const activeChannel = state.activeChannelFilter;
      const resolvedActiveChannel = await resolveInstanceUuid(tenantInfo.id, activeChannel);

      let query = supabase.from('conversations')
        .select('id, contact_id, status, assigned_to, instance_id, last_message_at')
        .eq('tenant_id', tenantInfo.id)
        .neq('status', 'resolved');

      if (resolvedActiveChannel) {
        query = query.eq('instance_id', resolvedActiveChannel);
      }

      if (onlyMine && agentId) {
        query = query.ilike('assigned_to', `%${agentId}%`);
      }

      const { data: convsToResolve, error } = await query;

      if (error || !convsToResolve || convsToResolve.length === 0) {
        return { success: true, count: 0 };
      }

      const undoData = convsToResolve.map(c => ({
        conversationId: c.id,
        contactId: c.contact_id,
        previousStatus: c.status,
        assignedTo: c.assigned_to,
        instanceId: c.instance_id
      }));

      const systemMessages = undoData.map(c => ({
        conversation_id: c.conversationId,
        tenant_id: tenantInfo.id,
        text_content: `✅ Resolvido em lote por ${agentName} dia ${new Date().toLocaleString('pt-BR')}`,
        sender_type: 'system',
        direction: 'outgoing',
        instance_id: c.instanceId
      }));

      await supabase.from('messages').insert(systemMessages);

      const convIds = undoData.map(c => c.conversationId);

      // Processamento em lotes (chunks) de no máximo 100 para evitar Bad Request no PostgREST
      const chunkSize = 100;
      for (let i = 0; i < convIds.length; i += chunkSize) {
        const chunk = convIds.slice(i, i + chunkSize);
        await supabase.from('conversations')
          .update({
            assigned_to: null,
            status: 'resolved',
            snoozed_until: null,
            snoozed_at: null,
            snoozed_by: null,
            unread_count: 0
          })
          .in('id', chunk);
      }

      // Fecha em lote também qualquer registro aberto na tabela chat_tickets sem disparar análise de I.A
      const contactIdsForTickets = undoData.map(c => getRealContactId(c.contactId)).filter(Boolean);
      if (contactIdsForTickets.length > 0) {
        for (let i = 0; i < contactIdsForTickets.length; i += chunkSize) {
          const chunk = contactIdsForTickets.slice(i, i + chunkSize);

          const { data: openChunkTickets } = await supabase
            .from('chat_tickets')
            .select('id, contact_id, opened_at')
            .eq('tenant_id', tenantInfo.id)
            .eq('status', 'open')
            .in('contact_id', chunk);

          if (openChunkTickets && openChunkTickets.length > 0) {
            await Promise.all(
              openChunkTickets.map(async (t) => {
                const matchedConv = convsToResolve.find(c => c.contact_id === t.contact_id);
                const closedAt = await getTicketResolutionDate(supabase, matchedConv?.id, matchedConv?.last_message_at);
                let effOpenedAt = t.opened_at;
                if (effOpenedAt && new Date(effOpenedAt).getTime() > new Date(closedAt).getTime()) {
                  effOpenedAt = closedAt;
                }

                await supabase.from('chat_tickets')
                  .update({
                    status: 'resolved',
                    opened_at: effOpenedAt,
                    closed_at: closedAt,
                    resolution_summary: 'Encerrado em lote (análise I.A ignorada)',
                    metadata: { skip_ai_analysis: true, closed_in_batch: true }
                  })
                  .eq('id', t.id);
              })
            );
          }
        }
      }

      set((s) => ({
        lastBatchResolvedConversations: undoData,
        contacts: s.contacts.map((c) => {
          const realId = getRealContactId(c.id);
          const matchedUndo = undoData.find(u => getRealContactId(u.contactId) === realId);
          if (matchedUndo) {
            const msgTypeObj: MessageType = {
              id: 'batch-sys-' + Math.random().toString(),
              text: `✅ Resolvido em lote por ${agentName} dia ${new Date().toLocaleString('pt-BR')}`,
              sender: 'system',
              timestamp: new Date()
            };
            return {
              ...c,
              assigned_to: null,
              conv_status: 'resolved',
              unread: 0,
              snoozed_until: null,
              snoozed_at: null,
              snoozed_by: null,
              last_message_preview: msgTypeObj.text,
              messages: [...c.messages, msgTypeObj].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())
            };
          }
          return c;
        })
      }));

      // 1) Gravar logs de auditoria de forma eficiente e otimizada em lote (Bulk Insert)
      const logTenantId = tenantInfo.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
      if (logTenantId) {
        const userStr = typeof window !== 'undefined' ? localStorage.getItem('user_info') : null;
        const storedEmail = typeof window !== 'undefined' ? (localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email')) : null;
        const storedName = typeof window !== 'undefined' ? (localStorage.getItem('current_user_name') || sessionStorage.getItem('current_user_name')) : null;

        let userName = 'Sistema';
        if (storedEmail) {
          userName = storedEmail;
        } else if (storedName) {
          userName = storedName;
        } else if (userStr) {
          try {
            const user = JSON.parse(userStr);
            userName = user.email || user.name || 'Sistema';
          } catch (e) { }
        }

        const logsToInsert = convsToResolve.map(conv => ({
          tenant_id: logTenantId,
          user_name: userName,
          action: 'UPDATE',
          table_name: 'conversations',
          record_id: conv.id,
          before_state: { status: conv.status, assigned_to: conv.assigned_to },
          after_state: { status: 'resolved', assigned_to: null }
        }));

        if (logsToInsert.length > 0) {
          await supabase.from('operation_logs').insert(logsToInsert);
        }
      }

      return { success: true, count: convsToResolve.length };
    } catch (e) {
      console.error('Erro ao resolver conversas em lote:', e);
      return { success: false, count: 0 };
    }
  },

  undoLastBatchResolve: async () => {
    const state = get();
    const undoData = state.lastBatchResolvedConversations;
    if (!undoData || undoData.length === 0) return false;

    try {
      const tenantInfo = state.tenantInfo;
      if (!tenantInfo) return false;

      // 1) Agrupar e atualizar conversas em lote por status/atribuição para máxima performance
      const groups: Record<string, { status: string, assignedTo: string | null, ids: string[] }> = {};
      for (const item of undoData) {
        const key = `${item.previousStatus}_${item.assignedTo || 'null'}`;
        if (!groups[key]) {
          groups[key] = {
            status: item.previousStatus,
            assignedTo: item.assignedTo,
            ids: []
          };
        }
        groups[key].ids.push(item.conversationId);
      }

      // Executa os updates em lote (divididos em chunks de no máximo 100)
      for (const key of Object.keys(groups)) {
        const { status, assignedTo, ids } = groups[key];
        const chunkSize = 100;
        for (let i = 0; i < ids.length; i += chunkSize) {
          const chunk = ids.slice(i, i + chunkSize);
          await supabase.from('conversations')
            .update({ status, assigned_to: assignedTo })
            .in('id', chunk);
        }
      }

      set((s) => ({
        lastBatchResolvedConversations: null,
        contacts: s.contacts.map((c) => {
          const realId = getRealContactId(c.id);
          const matchedUndo = undoData.find(u => getRealContactId(u.contactId) === realId);
          if (matchedUndo) {
            const msgTypeObj: MessageType = {
              id: 'batch-undo-' + Math.random().toString(),
              text: `🔄 Ação desfeita. Ticket restaurado para o status anterior.`,
              sender: 'system',
              timestamp: new Date()
            };
            return {
              ...c,
              assigned_to: matchedUndo.assignedTo,
              conv_status: matchedUndo.previousStatus,
              messages: [...c.messages, msgTypeObj].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())
            };
          }
          return c;
        })
      }));

      // 2) Registrar logs de auditoria de forma eficiente em lote (Bulk Insert)
      const logTenantId = tenantInfo.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
      if (logTenantId) {
        const userStr = typeof window !== 'undefined' ? localStorage.getItem('user_info') : null;
        const storedEmail = typeof window !== 'undefined' ? (localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email')) : null;
        const storedName = typeof window !== 'undefined' ? (localStorage.getItem('current_user_name') || sessionStorage.getItem('current_user_name')) : null;

        let userName = 'Sistema';
        if (storedEmail) {
          userName = storedEmail;
        } else if (storedName) {
          userName = storedName;
        } else if (userStr) {
          try {
            const user = JSON.parse(userStr);
            userName = user.email || user.name || 'Sistema';
          } catch (e) { }
        }

        const logsToInsert = undoData.map(item => ({
          tenant_id: logTenantId,
          user_name: userName,
          action: 'UPDATE',
          table_name: 'conversations',
          record_id: item.conversationId,
          before_state: { status: 'resolved', assigned_to: null },
          after_state: { status: item.previousStatus, assigned_to: item.assignedTo }
        }));

        if (logsToInsert.length > 0) {
          await supabase.from('operation_logs').insert(logsToInsert);
        }
      }

      return true;
    } catch (e) {
      console.error('Erro ao desfazer encerramento em lote:', e);
      return false;
    }
  },

  previewPausedAiConversations: async (options = {}) => {
    const emptyResult = {
      summary: summarizePausedConversations([], options),
      items: [] as ClassifiedPausedConversation[],
      allPausedRows: [] as ClassifiedPausedConversation[]
    };

    try {
      const state = get();
      const tenantId = options.tenantId || state.tenantInfo?.id || getActiveTenantIdFromStorage();
      if (!tenantId) return emptyResult;

      const resolvedInstanceIds: string[] = [];
      if (Array.isArray(options.instanceIds) && options.instanceIds.length > 0) {
        for (const rawInst of options.instanceIds) {
          const resolved = (await resolveInstanceUuid(tenantId, rawInst)) || rawInst;
          if (resolved && isValidUuid(resolved)) resolvedInstanceIds.push(resolved);
        }
      }

      const rawRowsByConvId = new Map<string, any>();
      const pageSize = 1000;

      // 1. Pagina todas as conversas pausadas ou em status 'open' da empresa
      for (let page = 0; page < 20; page++) {
        const from = page * pageSize;
        const to = from + pageSize - 1;
        const { data, error } = await supabase
          .from('conversations')
          .select(
            'id, tenant_id, instance_id, contact_id, status, ai_paused, ai_paused_manually, assigned_to, last_message_at, updated_at, contacts(id, name, custom_name, phone, whatsapp_jid, bot_status, bot_paused_until, is_blocked)'
          )
          .eq('tenant_id', tenantId)
          .or('ai_paused.eq.true,status.eq.open')
          .range(from, to);

        if (error) {
          console.error('[BulkResumeAI] Erro ao consultar conversas pausadas:', error.message);
          break;
        }
        for (const row of data || []) {
          if (row?.id) rawRowsByConvId.set(row.id, row);
        }
        if (!data || data.length < pageSize) break;
      }

      // 2. Complementa com contatos cujo bloqueio esteja apenas na tabela `contacts` (bot_status='paused' ou bot_paused_until)
      const { data: lockedContacts } = await supabase
        .from('contacts')
        .select('id')
        .eq('tenant_id', tenantId)
        .or('bot_status.eq.paused,bot_paused_until.not.is.null')
        .limit(1000);

      const missingContactIds = (lockedContacts || [])
        .map((c: any) => c.id)
        .filter((cid: string) => {
          for (const existing of rawRowsByConvId.values()) {
            if (existing.contact_id === cid) return false;
          }
          return true;
        });

      const chunkSize = 100;
      for (let i = 0; i < missingContactIds.length; i += chunkSize) {
        const chunk = missingContactIds.slice(i, i + chunkSize);
        const { data: extraConvs } = await supabase
          .from('conversations')
          .select(
            'id, tenant_id, instance_id, contact_id, status, ai_paused, ai_paused_manually, assigned_to, last_message_at, updated_at, contacts(id, name, custom_name, phone, whatsapp_jid, bot_status, bot_paused_until, is_blocked)'
          )
          .eq('tenant_id', tenantId)
          .in('contact_id', chunk);

        for (const row of extraConvs || []) {
          if (row?.id && !rawRowsByConvId.has(row.id)) {
            rawRowsByConvId.set(row.id, row);
          }
        }
      }

      const nowMs = Date.now();
      const allPausedRows = Array.from(rawRowsByConvId.values())
        .map((row) => classifyPausedConversationRow(row, nowMs))
        .filter((item): item is ClassifiedPausedConversation => Boolean(item));

      const normalizedOpts: BulkAiResumeFilterOptions = {
        ...options,
        instanceIds: resolvedInstanceIds.length > 0 ? resolvedInstanceIds : null
      };

      const summary = summarizePausedConversations(allPausedRows, normalizedOpts);
      const items = filterPausedConversationsForBulkResume(allPausedRows, normalizedOpts);

      return { summary, items, allPausedRows };
    } catch (err) {
      console.error('[BulkResumeAI] Erro no preview de conversas pausadas:', err);
      return emptyResult;
    }
  },

  bulkResumeAiConversations: async (options = {}) => {
    try {
      const state = get();
      const tenantId = options.tenantId || state.tenantInfo?.id || getActiveTenantIdFromStorage();
      const isSameStoreTenant = Boolean(tenantId && (!options.tenantId || options.tenantId === state.tenantInfo?.id));
      if (!tenantId) {
        return { success: false, count: 0, error: 'Empresa ativa não identificada.' };
      }

      const preview = await get().previewPausedAiConversations({
        tenantId,
        scope: options.scope ?? 'all',
        instanceIds: options.instanceIds ?? null,
        includeOpenHuman: options.includeOpenHuman ?? false,
        includeAssignedConversations: options.includeAssignedConversations ?? true
      });

      if (!preview.items || preview.items.length === 0) {
        return { success: true, count: 0 };
      }

      const currentUserEmail =
        typeof window !== 'undefined'
          ? sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')
          : null;
      const currentUserName =
        typeof window !== 'undefined'
          ? sessionStorage.getItem('current_user_name') || localStorage.getItem('current_user_name')
          : null;
      const me = state.agents.find((a) => a.email && currentUserEmail && a.email.toLowerCase() === currentUserEmail.toLowerCase());
      const operatorName = currentUserName || me?.full_name || me?.email || 'Atendente';
      const fallbackInstanceId = state.rawInstances?.[0]?.id || null;

      const plan = buildBulkAiResumePlan({
        targetItems: preview.items,
        allPausedRowsInTenant: preview.allPausedRows,
        tenantId,
        operatorName,
        fallbackInstanceId: fallbackInstanceId && isValidUuid(fallbackInstanceId) ? fallbackInstanceId : null,
        clearAssignedTo: Boolean(options.clearAssignedTo),
        nowMs: Date.now()
      });

      const chunkSize = 100;

      // 1. Atualiza conversas que voltam para status 'bot'
      for (let i = 0; i < plan.conversationIdsToBot.length; i += chunkSize) {
        const chunk = plan.conversationIdsToBot.slice(i, i + chunkSize);
        const convPayload: Record<string, any> = {
          status: 'bot',
          ai_paused: false,
          ai_paused_manually: false,
          updated_at: plan.nowIso
        };
        if (plan.clearAssignedTo) convPayload.assigned_to = null;
        const { error } = await supabase.from('conversations').update(convPayload).in('id', chunk);
        if (error) throw error;
      }

      // 2. Atualiza conversas arquivadas/adiadas preservando status ('resolved', 'closed', 'snoozed')
      for (const convIds of Object.values(plan.keepStatusBuckets)) {
        for (let i = 0; i < convIds.length; i += chunkSize) {
          const chunk = convIds.slice(i, i + chunkSize);
          const convPayload: Record<string, any> = {
            ai_paused: false,
            ai_paused_manually: false,
            updated_at: plan.nowIso
          };
          if (plan.clearAssignedTo) convPayload.assigned_to = null;
          const { error } = await supabase.from('conversations').update(convPayload).in('id', chunk);
          if (error) throw error;
        }
      }

      // 3. Limpa travas globais na tabela `contacts` apenas para contatos sem pausa pendente em outra caixa
      for (let i = 0; i < plan.contactIdsToResetBotStatus.length; i += chunkSize) {
        const chunk = plan.contactIdsToResetBotStatus.slice(i, i + chunkSize);
        await supabase
          .from('contacts')
          .update({ bot_status: 'active', bot_paused_until: null })
          .in('id', chunk);
      }

      // 4. Encerra sessões FlowEngine HANDOFF_HUMAN / PAUSED_BY_HUMAN em lote
      const flowJidsSet = new Set<string>();
      for (const target of plan.ramTargets) {
        if (target.jid && !target.jid.includes('@lid')) {
          flowJidsSet.add(target.jid);
        }
        const digits = String(target.phone || target.jid || '').split('@')[0].split(':')[0].replace(/\D/g, '');
        if (digits) {
          for (const v of getBrPhoneVariations(digits)) {
            flowJidsSet.add(`${v}@s.whatsapp.net`);
          }
        }
      }
      const flowJids = Array.from(flowJidsSet);
      for (let i = 0; i < flowJids.length; i += 150) {
        const jidChunk = flowJids.slice(i, i + 150);
        await supabase
          .from('conversation_states')
          .update({ status: 'FINISHED', updated_at: plan.nowIso })
          .eq('tenant_id', tenantId)
          .in('status', ['HANDOFF_HUMAN', 'PAUSED_BY_HUMAN'])
          .in('remote_jid', jidChunk);
      }

      // 5. Insere mensagens de sistema `IA Luna Retomada em Lote` (anula guarda de 30m no DB)
      for (let i = 0; i < plan.systemMessages.length; i += chunkSize) {
        const msgChunk = plan.systemMessages.slice(i, i + chunkSize);
        const { error: msgErr } = await supabase.from('messages').insert(msgChunk);
        if (msgErr) {
          console.warn('[BulkResumeAI] Aviso ao gravar mensagens de sistema em lote:', msgErr.message);
        }
      }

      // 6. Limpa cache em RAM no servidor Node.js (endpoint único /resume-ai-bulk com fallback seguro)
      const API_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';
      const targetInstIds = Array.from(
        new Set(plan.ramTargets.map((t) => t.instanceId).filter(Boolean) as string[])
      );

      let bulkRamCleared = false;
      try {
        const bulkResp = await fetch(`${API_URL}/api/v1/messages/resume-ai-bulk`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-tenant-id': tenantId
          },
          body: JSON.stringify({
            targets: plan.ramTargets,
            instanceIds: targetInstIds
          })
        });
        bulkRamCleared = bulkResp.ok;
      } catch (_) {}

      if (!bulkRamCleared && plan.recentRamConversationIds.length > 0) {
        for (let i = 0; i < plan.recentRamConversationIds.length; i += 5) {
          const convSlice = plan.recentRamConversationIds.slice(i, i + 5);
          await Promise.all(
            convSlice.map((convId) =>
              fetch(`${API_URL}/api/v1/messages/resume-ai`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-tenant-id': tenantId
                },
                body: JSON.stringify({ conversationId: convId, clearOnly: true })
              }).catch(() => {})
            )
          );
        }
      }

      // 7. Atualiza estado otimista no Zustand apenas se for a empresa ativa e grava auditoria
      if (isSameStoreTenant) {
        set((s) => ({
          contacts: applyBulkResumeToLocalContacts(s.contacts, plan, Date.now()),
          lastBulkResumeUndoItems: plan.undoItems,
          bulkResumeUndoToast: { count: plan.undoItems.length, timestamp: Date.now() }
        }));
      }

      const auditLogs = plan.undoItems.map((u) => ({
        tenant_id: tenantId,
        user_name: currentUserEmail || operatorName,
        action: 'UPDATE',
        table_name: 'conversations',
        record_id: u.conversationId,
        before_state: {
          status: u.previousStatus,
          ai_paused: u.previousAiPaused,
          ai_paused_manually: u.previousAiPausedManually,
          bot_status: u.previousBotStatus,
          bot_paused_until: u.previousBotPausedUntil
        },
        after_state: {
          status:
            u.previousStatus === 'resolved' || u.previousStatus === 'closed' || u.previousStatus === 'snoozed'
              ? u.previousStatus
              : 'bot',
          ai_paused: false,
          ai_paused_manually: false,
          bot_status: 'active',
          bot_paused_until: null
        }
      }));
      for (let i = 0; i < auditLogs.length; i += chunkSize) {
        await supabase.from('operation_logs').insert(auditLogs.slice(i, i + chunkSize));
      }

      return { success: true, count: plan.undoItems.length };
    } catch (err: any) {
      console.error('[BulkResumeAI] Falha crítica ao despausar conversas em lote:', err);
      return { success: false, count: 0, error: err?.message || String(err) };
    }
  },

  undoLastBulkResumeAi: async () => {
    const state = get();
    const undoItems = state.lastBulkResumeUndoItems;
    const tenantId = state.tenantInfo?.id || getActiveTenantIdFromStorage();
    if (!undoItems || undoItems.length === 0 || !tenantId) return false;

    try {
      const chunkSize = 100;
      const convGroups = buildConversationsBulkUndoGroups(undoItems);

      for (const group of convGroups) {
        for (let i = 0; i < group.ids.length; i += chunkSize) {
          const chunk = group.ids.slice(i, i + chunkSize);
          await supabase.from('conversations').update(group.payload).in('id', chunk);
        }
      }

      // Restaura estado anterior de bot_status / bot_paused_until nos contatos afetados
      const contactBuckets = new Map<string, { payload: { bot_status: string; bot_paused_until: string | null }; ids: string[] }>();
      for (const item of undoItems) {
        if (!item.contactId) continue;
        const botStatus = item.previousBotStatus || 'active';
        const botPausedUntil = item.previousBotPausedUntil || null;
        const key = `${botStatus}|${botPausedUntil ?? 'null'}`;
        let entry = contactBuckets.get(key);
        if (!entry) {
          entry = {
            payload: { bot_status: botStatus, bot_paused_until: botPausedUntil },
            ids: []
          };
          contactBuckets.set(key, entry);
        }
        if (!entry.ids.includes(item.contactId)) {
          entry.ids.push(item.contactId);
        }
      }

      for (const bucket of contactBuckets.values()) {
        for (let i = 0; i < bucket.ids.length; i += chunkSize) {
          await supabase
            .from('contacts')
            .update(bucket.payload)
            .in('id', bucket.ids.slice(i, i + chunkSize));
        }
      }

      set((s) => ({
        contacts: applyBulkUndoToLocalContacts(s.contacts, undoItems, Date.now()),
        lastBulkResumeUndoItems: null,
        bulkResumeUndoToast: null
      }));

      return true;
    } catch (err) {
      console.error('[BulkResumeAI] Erro ao desfazer retomada em lote da IA:', err);
      return false;
    }
  },

  reopenConversation: async (contactId) => {
    try {
      const tenantInfo = get().tenantInfo;
      if (!tenantInfo) return;

      const currentUserEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')) : null;
      let agentName = 'Agente';
      if (currentUserEmail) {
        const agent = get().agents.find(a => a.email === currentUserEmail);
        if (agent && agent.full_name) agentName = agent.full_name;
      }

      const realContactId = getRealContactId(contactId);
      const instId = getInstanceIdFromContact(contactId) || (get().activeChannelFilter !== 'all' ? get().activeChannelFilter : null);
      const cachedInstUuid = instId ? (instanceCache.getId(instId) || (/^[0-9a-f-]{36}$/i.test(instId) ? instId : null)) : null;
      const targetContact = findContactByIdAndInstance(get().contacts, contactId, cachedInstUuid || instId);
      const isDefinitivelyPaused = targetContact?.bot_status === 'paused' || (targetContact?.ai_paused_manually && !targetContact?.bot_paused_until);
      const knownConvId = targetContact?.conv_id && isValidUuid(targetContact.conv_id) ? targetContact.conv_id : null;

      // Limpa proteção anti-eco de resolução recente
      if (knownConvId) recentlyResolvedConvAt.delete(knownConvId);
      recentlyResolvedConvAt.delete(`${realContactId}_${cachedInstUuid || instId || 'default'}`);

      const msgText = `🔓 Reaberta por ${agentName} dia ${new Date().toLocaleString('pt-BR')}`;
      const optimisticId = `optimistic-reopen-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      // Atualização otimista imediata (< 1ms) na UI
      set((state) => ({
        contacts: state.contacts.map((c) => {
          if (!isContactMatchingTarget(c, contactId, cachedInstUuid || instId)) return c;
          const optMsg: MessageType = {
            id: optimisticId,
            pseudoId: optimisticId,
            conversation_id: c.conv_id,
            text: msgText,
            sender: 'system',
            timestamp: new Date()
          };
          return {
            ...c,
            conv_status: 'open',
            ai_paused: isDefinitivelyPaused ? true : c.ai_paused,
            ai_paused_manually: isDefinitivelyPaused ? true : c.ai_paused_manually,
            bot_status: isDefinitivelyPaused ? 'paused' : c.bot_status,
            messages: sortMessagesChronologically([...(c.messages || []), optMsg])
          };
        })
      }));

      const resolvedInstId = cachedInstUuid || (await resolveInstanceUuid(tenantInfo.id, instId));
      const { data: convs } = await supabase
        .from('conversations')
        .select('id, instance_id')
        .eq('contact_id', realContactId)
        .eq('tenant_id', tenantInfo.id)
        .order('last_message_at', { ascending: false });

      const matchingConvs = resolvedInstId && convs?.some(c => c.instance_id === resolvedInstId)
        ? convs.filter(c => c.instance_id === resolvedInstId)
        : (convs || []);
      const conv = matchingConvs.length > 0 ? matchingConvs[0] : (knownConvId ? { id: knownConvId, instance_id: resolvedInstId } : null);
      const allConvIds = matchingConvs.length > 0 ? matchingConvs.map(c => c.id) : (knownConvId ? [knownConvId] : []);

      allConvIds.forEach(cid => recentlyResolvedConvAt.delete(cid));

      const updatePayload: any = { status: 'open' };
      if (isDefinitivelyPaused) {
        updatePayload.ai_paused = true;
        updatePayload.ai_paused_manually = true;
      }

      const [msgRes] = await Promise.all([
        conv
          ? supabase.from('messages').insert({
              conversation_id: conv.id,
              tenant_id: tenantInfo.id,
              text_content: msgText,
              sender_type: 'system',
              direction: 'outgoing',
              instance_id: conv.instance_id || resolvedInstId
            }).select().single()
          : Promise.resolve({ data: null, error: null }),
        allConvIds.length > 0
          ? supabase.from('conversations').update(updatePayload).in('id', allConvIds)
          : Promise.resolve({ error: null })
      ]);

      if (!msgRes?.error && msgRes?.data) {
        get().addMessageLocally(contactId, {
          id: msgRes.data.id,
          pseudoId: optimisticId,
          conversation_id: conv?.id,
          text: msgRes.data.text_content,
          sender: 'system',
          timestamp: new Date(msgRes.data.timestamp || msgRes.data.created_at || Date.now())
        });
      }
    } catch (e) {
      console.error('Erro ao reabrir conversa:', e);
    }
  },

  fetchAutomations: async () => {
    try {
      const state = get();
      if (!state.tenantInfo) return;

      const { data, error } = await supabase
        .from('tenant_automations')
        .select('*')
        .eq('tenant_id', state.tenantInfo.id)
        .eq('is_active', true);

      if (error) {
        console.error('Error fetching automations:', error);
        return;
      }

      set({ automations: data || [] });
    } catch (err) {
      console.error('Failed to fetch automations:', err);
    }
  },

  fetchQuickReplies: async () => {
    try {
      const state = get();
      if (!state.tenantInfo) return;

      const { data, error } = await supabase
        .from('quick_replies')
        .select('*')
        .eq('tenant_id', state.tenantInfo.id)
        .order('created_at', { ascending: false });

      if (error) {
        console.error('Error fetching quick replies:', error);
        return;
      }

      set({ quickReplies: data || [] });
    } catch (err) {
      console.error('Failed to fetch quick replies:', err);
    }
  },

  addQuickReply: async (shortcut: string, content: string, mediaUrl?: string, mediaType?: string, type?: CannedResponseType, categoryId?: string | null) => {
    const state = get();
    if (!state.tenantInfo) throw new Error('Tenant não encontrado');
    const finalType = type || 'STANDARD';
    const payload: any = {
      tenant_id: state.tenantInfo.id,
      shortcut,
      content,
      media_url: mediaUrl,
      media_type: mediaType,
      type: finalType
    };
    if (categoryId !== undefined && categoryId !== null) {
      payload.category_id = categoryId;
    }

    let data: any = null;
    try {
      const res = await supabase.from('quick_replies').insert(payload).select().single();
      if (res.error) throw res.error;
      data = res.data;
    } catch (err: any) {
      if (err?.message?.includes('category_id') || err?.code === 'PGRST204') {
        delete payload.category_id;
        const res = await supabase.from('quick_replies').insert(payload).select().single();
        if (res.error) throw res.error;
        data = res.data ? { ...res.data, category_id: categoryId || null } : null;
      } else {
        throw err;
      }
    }

    if (data) {
      set({ quickReplies: [{ ...data, category_id: categoryId || data.category_id || null }, ...state.quickReplies] });
    }
  },

  updateQuickReply: async (id: string, shortcut: string, content: string, mediaUrl?: string, mediaType?: string, type?: CannedResponseType, categoryId?: string | null) => {
    const finalType = type || 'STANDARD';
    const payload: any = {
      shortcut,
      content,
      media_url: mediaUrl,
      media_type: mediaType,
      type: finalType
    };
    if (categoryId !== undefined) {
      payload.category_id = categoryId;
    }

    try {
      const { error } = await supabase.from('quick_replies').update(payload).eq('id', id);
      if (error) throw error;
    } catch (err: any) {
      if (err?.message?.includes('category_id') || err?.code === 'PGRST204') {
        delete payload.category_id;
        const { error } = await supabase.from('quick_replies').update(payload).eq('id', id);
        if (error) throw error;
      } else {
        throw err;
      }
    }

    set(s => ({
      quickReplies: s.quickReplies.map(q => q.id === id ? {
        ...q,
        shortcut,
        content,
        media_url: mediaUrl,
        media_type: mediaType,
        type: finalType,
        category_id: categoryId !== undefined ? categoryId : q.category_id
      } : q)
    }));
  },

  deleteQuickReply: async (id: string) => {
    const { error } = await supabase.from('quick_replies').delete().eq('id', id);

    if (error) throw error;
    set(s => ({
      quickReplies: s.quickReplies.filter(q => q.id !== id)
    }));
  },

  addQuickReplyCategory: async (category: Omit<QuickReplyCategory, 'id' | 'created_at'>) => {
    const state = get();
    if (!state.tenantInfo) return;
    const currentCategories: QuickReplyCategory[] = state.tenantInfo.settings?.quickReplyCategories || [];
    const newCategory: QuickReplyCategory = {
      ...category,
      id: crypto.randomUUID(),
      created_at: new Date().toISOString()
    };
    const updated = [...currentCategories, newCategory];
    await state.updateTenantSettings({ quickReplyCategories: updated });
  },

  updateQuickReplyCategory: async (id: string, updates: Partial<QuickReplyCategory>) => {
    const state = get();
    if (!state.tenantInfo) return;
    const currentCategories: QuickReplyCategory[] = state.tenantInfo.settings?.quickReplyCategories || [];
    const updated = currentCategories.map(cat => cat.id === id ? { ...cat, ...updates } : cat);
    await state.updateTenantSettings({ quickReplyCategories: updated });
  },

  deleteQuickReplyCategory: async (id: string) => {
    const state = get();
    if (!state.tenantInfo) return;
    const currentCategories: QuickReplyCategory[] = state.tenantInfo.settings?.quickReplyCategories || [];

    // Identificar recursivamente todos os IDs de subcategorias a deletar
    const idsToDelete = new Set<string>([id]);
    let added = true;
    while (added) {
      added = false;
      for (const cat of currentCategories) {
        if (cat.parent_id && idsToDelete.has(cat.parent_id) && !idsToDelete.has(cat.id)) {
          idsToDelete.add(cat.id);
          added = true;
        }
      }
    }
    const updated = currentCategories.filter(cat => !idsToDelete.has(cat.id));
    await state.updateTenantSettings({ quickReplyCategories: updated });

    // Atualizar localmente as respostas prontas que estavam vinculadas a essas categorias
    set(s => ({
      quickReplies: s.quickReplies.map(q => q.category_id && idsToDelete.has(q.category_id) ? { ...q, category_id: null } : q)
    }));
  },

  addContactGroup: async (group) => {
    const state = get();
    if (!state.tenantInfo) return;
    const currentGroups: ContactGroup[] = state.tenantInfo.settings?.contactGroups || [];
    const newGroup = { ...group, id: crypto.randomUUID() };
    await state.updateTenantSettings({ contactGroups: [...currentGroups, newGroup] });
  },

  updateContactGroup: async (id, payload) => {
    const state = get();
    if (!state.tenantInfo) return;
    const currentGroups: ContactGroup[] = state.tenantInfo.settings?.contactGroups || [];
    const updated = currentGroups.map(g => g.id === id ? { ...g, ...payload } : g);
    await state.updateTenantSettings({ contactGroups: updated });
  },

  deleteContactGroup: async (id) => {
    const state = get();
    if (!state.tenantInfo) return;
    const currentGroups: ContactGroup[] = state.tenantInfo.settings?.contactGroups || [];
    const updated = currentGroups.filter(g => g.id !== id);
    await state.updateTenantSettings({ contactGroups: updated });
  },

  logOperation: async (action, tableName, recordId, beforeState, afterState) => {
    try {
      const tenantId = get().tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
      if (!tenantId) return;

      const userStr = localStorage.getItem('user_info');
      const storedEmail = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
      const storedName = localStorage.getItem('current_user_name') || sessionStorage.getItem('current_user_name');

      let userName = 'Sistema';

      if (storedEmail) {
        userName = storedEmail;
      } else if (storedName) {
        userName = storedName;
      } else if (userStr) {
        try {
          const user = JSON.parse(userStr);
          userName = user.email || user.name || 'Sistema';
        } catch (e) { }
      }

      const shouldRedactSecrets =
        tableName === 'tenant_users' || tableName === 'companies' || tableName === 'face_auth';
      const safeBeforeState =
        shouldRedactSecrets && beforeState && typeof beforeState === 'object'
          ? redactSecuritySnapshotJs(beforeState)
          : beforeState;
      const safeAfterState =
        shouldRedactSecrets && afterState && typeof afterState === 'object'
          ? redactSecuritySnapshotJs(afterState)
          : afterState;

      await supabase.from('operation_logs').insert({
        tenant_id: tenantId,
        user_name: userName,
        action,
        table_name: tableName,
        record_id: recordId,
        before_state: safeBeforeState,
        after_state: safeAfterState
      });
    } catch (e) {
      console.error('Falha ao gerar log de operação:', e);
    }
  },

  undoOperation: async (logId, password) => {
    const activeTenantId =
      get().tenantInfo?.id ||
      (typeof window !== 'undefined'
        ? localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')
        : null);

    if (!activeTenantId || activeTenantId === 'undefined' || activeTenantId === 'null') {
      return { success: false, error: 'Empresa ativa não identificada para reverter operação.' };
    }

    const rbacSession = readActiveRbacSession();
    const perms = rbacSession?.permissions;
    const isMaster = Boolean(rbacSession?.isMasterAdmin);
    if (!isMaster && !hasModulePermission(perms, 'audit_logs', 'delete_manage')) {
      return {
        success: false,
        error: 'Acesso negado: seu perfil não possui permissão para desfazer operações auditadas.'
      };
    }

    const UNDO_PASSWORD = import.meta.env.VITE_UNDO_PASSWORD || 'xpoint2025undo';
    if (password !== UNDO_PASSWORD) {
      return { success: false, error: 'Senha master incorreta.' };
    }

    try {
      const scopedTenantId = String(activeTenantId).trim();
      const { data: log, error: logError } = await supabase
        .from('operation_logs')
        .select('*')
        .eq('id', logId)
        .eq('tenant_id', scopedTenantId)
        .single();
      if (logError || !log || String(log.tenant_id || '').trim() !== scopedTenantId) {
        return { success: false, error: 'Log não encontrado no escopo desta empresa.' };
      }

      const { action, table_name, record_id, before_state } = log;

      if (table_name === 'tenant_security_audit_logs') {
        return { success: false, error: 'Logs de auditoria de segurança são imutáveis.' };
      }

      if (action === 'DELETE') {
        // Re-insert
        if (!before_state) return { success: false, error: 'Não há estado anterior para restaurar.' };
        const { error } = await supabase.from(table_name).insert(before_state);
        if (error) throw error;
      } else if (action === 'UPDATE') {
        // Restore before_state
        if (!before_state) return { success: false, error: 'Não há estado anterior para restaurar.' };
        const { error } = await supabase.from(table_name).update(before_state).eq('id', record_id);
        if (error) throw error;
      } else if (action === 'INSERT') {
        // Delete record
        if (!record_id) return { success: false, error: 'ID do registro não encontrado para desfazer a inserção.' };
        const { error } = await supabase.from(table_name).delete().eq('id', record_id);
        if (error) throw error;
      }

      await get().logOperation(
        'INSERT',
        'operation_logs',
        logId,
        null,
        { status: 'UNDONE', original_action: action }
      );

      return { success: true };
    } catch (err: any) {
      console.error('Erro ao desfazer:', err);
      return { success: false, error: err.message };
    }
  },

  requestTranscription: async (messageId: string, mediaUrl: string) => {
    try {
      const tenantId = get().tenantInfo?.id;
      const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim();
      let text = '';

      if (ENGINE_URL && tenantId) {
        try {
          const resp = await fetch(`${ENGINE_URL}/api/v1/knowledge/transcribe-audio`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-tenant-id': tenantId
            },
            body: JSON.stringify({ messageId, mediaUrl })
          });
          if (resp.ok) {
            const payload = await resp.json().catch(() => ({}));
            if (payload?.transcription) text = payload.transcription;
          }
        } catch (_) {}
      }

      if (!text) {
        const { geminiService } = await import('../services/geminiService');
        text = await geminiService.transcribeAudio(mediaUrl);

        // Save to Supabase
        const transQuery = supabase.from('messages').update({ transcription: text });
        const { error } = await (isValidUuid(messageId)
          ? transQuery.eq('id', messageId)
          : transQuery.eq('whatsapp_message_id', messageId));
        if (error) {
          console.error('Erro ao salvar transcrição:', error);
        }
      }

      if (text) {
        set(state => ({
          contacts: state.contacts.map(c => ({
            ...c,
            messages: c.messages.map(m => (m.id === messageId || m.whatsapp_id === messageId) ? { ...m, transcription: text } : m)
          }))
        }));
      }
    } catch (e) {
      console.error('Erro na transcrição de áudio:', e);
      throw e;
    }
  },

  requestImageAnalysis: async (messageId: string, mediaUrl: string, caption?: string) => {
    try {
      const tenantId = get().tenantInfo?.id;
      const ENGINE_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim();
      if (!ENGINE_URL || !tenantId) {
        throw new Error('Servidor de I.A. não configurado para análise visual.');
      }

      const resp = await fetch(`${ENGINE_URL}/api/v1/knowledge/analyze-image`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        },
        body: JSON.stringify({ messageId, mediaUrl, caption: caption || '' })
      });
      const payload = await resp.json().catch(() => ({}));
      if (!resp.ok || !payload?.analysis) {
        throw new Error(payload?.error || 'Não foi possível analisar a imagem no momento.');
      }

      const mergedMeta = payload.media_metadata || {
        image_analysis: payload.analysis,
        image_analysis_model: payload.modelUsed || 'gemini-3.8-flash'
      };

      set(state => ({
        contacts: state.contacts.map(c => ({
          ...c,
          messages: c.messages.map(m =>
            (m.id === messageId || m.whatsapp_id === messageId)
              ? { ...m, mediaMetadata: { ...(m.mediaMetadata || {}), ...mergedMeta } }
              : m
          )
        }))
      }));
    } catch (e) {
      console.error('Erro na análise visual da imagem:', e);
      throw e;
    }
  },

  openQRModal: (instanceId) => set({ isQRModalOpen: true, qrModalTargetInstance: instanceId || null, evolutionConnected: false, modalReason: 'reconnect' }),
  closeQRModal: () => set({ isQRModalOpen: false, qrModalTargetInstance: null }),

  setActiveChannelFilter: (id, name) => {
    if (id) {
      localStorage.setItem('activeChannelFilter', id);
    } else {
      localStorage.removeItem('activeChannelFilter');
    }
    if (name) {
      localStorage.setItem('activeChannelName', name);
    } else {
      localStorage.removeItem('activeChannelName');
    }

    const updatedList = id ? [id] : [];
    try {
      localStorage.setItem('selectedChannelFilters', JSON.stringify(updatedList));
    } catch (e) {}

    // Mantém os contatos atuais exibidos durante o carregamento dos novos contatos para transição suave
    set({ 
      activeChannelFilter: id, 
      activeChannelName: name || null, 
      selectedChannelFilters: updatedList,
      activeChatId: null, 
      isChannelLoading: true 
    });

    // Timer de segurança para desativar isChannelLoading em caso de oscilação de rede
    setTimeout(() => {
      if (get().isChannelLoading) {
        set({ isChannelLoading: false });
      }
    }, 5000);

    // Recarrega os contatos baseados no novo filtro de canal de imediato
    get().fetchInitialData();
  },

  setSelectedChannelFilters: (ids: string[]) => {
    try {
      localStorage.setItem('selectedChannelFilters', JSON.stringify(ids));
    } catch (e) {}

    const singleId = ids.length === 1 ? ids[0] : null;
    if (singleId) {
      localStorage.setItem('activeChannelFilter', singleId);
    } else {
      localStorage.removeItem('activeChannelFilter');
      localStorage.removeItem('activeChannelName');
    }

    set({ 
      selectedChannelFilters: ids, 
      activeChannelFilter: singleId, 
      activeChannelName: singleId ? get().activeChannelName : null,
      activeChatId: null, 
      isChannelLoading: true 
    });

    setTimeout(() => {
      if (get().isChannelLoading) {
        set({ isChannelLoading: false });
      }
    }, 4000);

    get().fetchInitialData();
  },

  toggleChannelFilter: (channelId: string, channelName?: string | null) => {
    const current = get().selectedChannelFilters || [];
    let updated: string[];
    if (current.includes(channelId)) {
      updated = current.filter(id => id !== channelId);
    } else {
      updated = [...current, channelId];
    }

    try {
      localStorage.setItem('selectedChannelFilters', JSON.stringify(updated));
    } catch (e) {}

    const singleId = updated.length === 1 ? updated[0] : null;
    if (singleId) {
      localStorage.setItem('activeChannelFilter', singleId);
      if (channelName) localStorage.setItem('activeChannelName', channelName);
    } else {
      localStorage.removeItem('activeChannelFilter');
      localStorage.removeItem('activeChannelName');
    }

    set({ 
      selectedChannelFilters: updated, 
      activeChannelFilter: singleId, 
      activeChannelName: singleId ? (channelName || null) : null,
      activeChatId: null, 
      isChannelLoading: true 
    });

    setTimeout(() => {
      if (get().isChannelLoading) {
        set({ isChannelLoading: false });
      }
    }, 4000);

    get().fetchInitialData();
  },

  clearChannelFilters: () => {
    try {
      localStorage.setItem('selectedChannelFilters', JSON.stringify([]));
      localStorage.removeItem('activeChannelFilter');
      localStorage.removeItem('activeChannelName');
      sessionStorage.removeItem('selectedChannelFilters');
      sessionStorage.removeItem('activeChannelFilter');
      sessionStorage.removeItem('activeChannelName');
      localStorage.setItem('chat_filter_preference', 'all');
    } catch (e) {}

    set({ 
      selectedChannelFilters: [], 
      activeChannelFilter: null, 
      activeChannelName: null,
      activeChatId: null, 
      filterType: 'all',
      isChannelLoading: true 
    });

    setTimeout(() => {
      if (get().isChannelLoading) {
        set({ isChannelLoading: false });
      }
    }, 4000);

    get().fetchInitialData();
  },
  setActiveChat: (id) => {
    if (get().activeChatId !== id) {
      set({ activeChatId: id });
    }
    if (id) {
      // Hidratação instantânea da memória local (0ms) se houver cache de mensagens prévio daquela caixa específica
      const hasCompositeInst = id.includes('_') && !id.endsWith('_default');
      const cachedMsgs = messagesMemoryCache.get(id) || (!hasCompositeInst ? messagesMemoryCache.get(getRealContactId(id)) : undefined);
      if (cachedMsgs && cachedMsgs.length > 0) {
        set((s) => {
          const updated = [...s.contacts];
          let idx = updated.findIndex(c => c.id === id || c.conv_id === id);
          if (idx === -1 && !hasCompositeInst) {
            idx = updated.findIndex(c => c.id && getRealContactId(c.id) === getRealContactId(id));
          }
          if (idx !== -1 && (!updated[idx].messages || updated[idx].messages.length === 0)) {
            updated[idx] = { ...updated[idx], messages: cachedMsgs };
            return { contacts: updated };
          }
          return s;
        });
      }
      get().loadTicketsForContact(id);
    } else {
      set({ activeTicket: null, contactTickets: [] });
    }
  },

  openConversationFromNotification: async (payload) => {
    const {
      tenantId: payloadTenantId,
      conversationId,
      instanceId: rawInstanceId,
      contactId: rawContactId,
      contactPhone,
      contactName
    } = payload || {};

    if (!conversationId && !rawContactId && !contactPhone) return false;

    const initialState = get();
    const activeTenantId =
      initialState.tenantInfo?.id ||
      (typeof window !== 'undefined'
        ? (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id'))
        : null);
    const initialValidTokens = buildTenantInstanceTokenSet(initialState.rawInstances || []);

    if (
      !shouldAcceptNotificationForActiveTenant({
        activeTenantId,
        payloadTenantId,
        targetInstanceId: rawInstanceId,
        validTenantInstanceTokens: initialValidTokens,
        resolveCachedId: (id) => instanceCache.getId(id)
      })
    ) {
      console.warn('[openConversationFromNotification] Bloqueando notificação pertencente a outra empresa/caixa fora do workspace ativo.', {
        activeTenantId,
        payloadTenantId,
        rawInstanceId
      });
      return false;
    }

    set({ isOpeningNotificationChat: true });

    try {
      const state = get();
      const tenantId =
        state.tenantInfo?.id ||
        activeTenantId ||
        (typeof window !== 'undefined'
          ? (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id'))
          : null);
      let resolvedConv: any = null;
      let resolvedContact: any = null;
      let targetInstanceId: string | null = rawInstanceId || null;
      let targetContactId: string | null = rawContactId ? getRealContactId(rawContactId) : null;

      // 1. Se temos conversationId, buscamos a conversa no Supabase estritamente escopada ao tenantId ativo
      if (conversationId) {
        let convByIdQuery = supabase
          .from('conversations')
          .select('*, conversation_labels(tenant_labels(*)), contact:contacts(*)')
          .eq('id', conversationId);
        if (tenantId) {
          convByIdQuery = convByIdQuery.eq('tenant_id', tenantId);
        }
        const { data: convData } = await convByIdQuery.maybeSingle();

        if (convData) {
          resolvedConv = convData;
          targetInstanceId = convData.instance_id || targetInstanceId;
          targetContactId = convData.contact_id || targetContactId;
          if (convData.contact) {
            resolvedContact = Array.isArray(convData.contact) ? convData.contact[0] : convData.contact;
          }
        } else if (!rawContactId && !contactPhone) {
          // Conversa não pertence à empresa ativa
          set({ isOpeningNotificationChat: false });
          return false;
        }
      }

      // 2. Se ainda não temos o contato completo do banco, buscamos por targetContactId ou contactPhone (escopado ao tenantId)
      if (!resolvedContact && targetContactId) {
        let contactByIdQuery = supabase
          .from('contacts')
          .select('*')
          .eq('id', targetContactId);
        if (tenantId) {
          contactByIdQuery = contactByIdQuery.eq('tenant_id', tenantId);
        }
        const { data: cData } = await contactByIdQuery.maybeSingle();
        if (cData) {
          resolvedContact = cData;
          targetInstanceId = targetInstanceId || cData.instance_id || null;
        } else {
          // targetContactId informado na notificação pertence a outra empresa: zera para não injetar registro cruzado
          targetContactId = null;
        }
      }

      if (!resolvedContact && contactPhone && tenantId) {
        const cleanDigits = contactPhone.replace(/\D/g, '');
        if (cleanDigits.length >= 8) {
          const last8 = cleanDigits.slice(-8);
          const { data: cList } = await supabase
            .from('contacts')
            .select('*')
            .eq('tenant_id', tenantId)
            .ilike('phone', `%${last8}%`)
            .limit(5);
          if (cList && cList.length > 0) {
            const validTokensNow = buildTenantInstanceTokenSet(get().rawInstances || []);
            const safeTargetInst =
              targetInstanceId && isInstanceOwnedByTenantTokens(targetInstanceId, validTokensNow, (id) => instanceCache.getId(id))
                ? targetInstanceId
                : null;
            targetInstanceId = safeTargetInst;
            resolvedContact = cList.find((c: any) => !safeTargetInst || c.instance_id === safeTargetInst) || cList[0];
            targetContactId = resolvedContact.id;
            targetInstanceId = targetInstanceId || resolvedContact.instance_id || null;
          }
        }
      }

      // 3. Se tínhamos contato mas não tínhamos a conversa, busca a conversa mais recente na empresa ativa
      if (!resolvedConv && targetContactId) {
        let convQ = supabase
          .from('conversations')
          .select('*, conversation_labels(tenant_labels(*))')
          .eq('contact_id', targetContactId)
          .order('last_message_at', { ascending: false })
          .limit(1);
        if (tenantId) {
          convQ = convQ.eq('tenant_id', tenantId);
        }
        if (targetInstanceId) {
          convQ = convQ.eq('instance_id', targetInstanceId);
        }
        const { data: convFallback } = await convQ.maybeSingle();
        if (convFallback) {
          resolvedConv = convFallback;
          targetInstanceId = convFallback.instance_id || targetInstanceId;
        }
      }

      // Validação final de fronteira Multi-Tenant antes de injetar qualquer contato/caixa no estado ativo
      const finalValidTokens = buildTenantInstanceTokenSet(get().rawInstances || []);
      if (
        !shouldAcceptNotificationForActiveTenant({
          activeTenantId: tenantId,
          payloadTenantId,
          conversationTenantId: resolvedConv?.tenant_id,
          contactTenantId: resolvedContact?.tenant_id,
          targetInstanceId,
          validTenantInstanceTokens: finalValidTokens,
          resolveCachedId: (id) => instanceCache.getId(id)
        })
      ) {
        console.warn('[openConversationFromNotification] Conversa/caixa resolvida não pertence à empresa ativa. Abortando injeção.', {
          tenantId,
          convTenant: resolvedConv?.tenant_id,
          contactTenant: resolvedContact?.tenant_id,
          targetInstanceId
        });
        set({ isOpeningNotificationChat: false });
        return false;
      }

      // Fallback local caso offline ou falha de rede
      if (!targetContactId && conversationId) {
        const localMatch = get().contacts.find(c => c.conv_id === conversationId || c.id === conversationId);
        if (localMatch) {
          targetContactId = getRealContactId(localMatch.id);
          targetInstanceId = targetInstanceId || localMatch.instance_id || getInstanceIdFromContact(localMatch.id);
        }
      }

      if (!targetContactId) {
        set({ isOpeningNotificationChat: false });
        return false;
      }

      // 4. Resolve o nome e UUID da Caixa (whatsapp_instances)
      let resolvedInstanceUuid = targetInstanceId ? (instanceCache.getId(targetInstanceId) || targetInstanceId) : null;
      let resolvedInstanceName = resolvedInstanceUuid ? (instanceCache.getName(resolvedInstanceUuid) || null) : null;

      if (resolvedInstanceUuid && !resolvedInstanceName) {
        const rawInst = (get().rawInstances || []).find((i: any) => i.id === resolvedInstanceUuid || i.display_name === resolvedInstanceUuid);
        if (rawInst) {
          resolvedInstanceUuid = rawInst.id;
          resolvedInstanceName = rawInst.display_name || rawInst.whatsapp_name || null;
        } else {
          const { data: instDb } = await supabase
            .from('whatsapp_instances')
            .select('id, display_name, api_key, phone_number, settings')
            .eq('id', resolvedInstanceUuid)
            .maybeSingle();
          if (instDb) {
            resolvedInstanceUuid = instDb.id;
            resolvedInstanceName = instDb.display_name || null;
            instanceCache.set(instDb.id, instDb.display_name || '', instDb.api_key || '', instDb.phone_number || '', instDb.settings || {});
          }
        }
      }

      const finalInstanceId = resolvedInstanceUuid || targetInstanceId || 'default';
      const compositeId = `${targetContactId}_${finalInstanceId}`;

      // 5. Atualiza o filtro de Caixa (activeChannelFilter & selectedChannelFilters) no storage
      if (finalInstanceId && finalInstanceId !== 'default') {
        try {
          localStorage.setItem('activeChannelFilter', finalInstanceId);
          if (resolvedInstanceName) {
            localStorage.setItem('activeChannelName', resolvedInstanceName);
          }
          localStorage.setItem('selectedChannelFilters', JSON.stringify([finalInstanceId]));
        } catch (e) {}
      }

      // 6. Injeta ou atualiza o contato imediatamente no estado para que activeChat resolva no mesmo frame (0ms)
      const tname = get().tenantInfo?.name || '';
      const phoneMatch = resolvePhoneFallback(resolvedContact?.phone, resolvedContact?.whatsapp_jid) || contactPhone || '';
      const rawCandidateName = resolvedContact?.custom_name || resolvedContact?.name || resolvedContact?.push_name || contactName || '';
      const sanitizedName = resolvedContact?.custom_name
        ? resolvedContact.custom_name
        : (sanitizeContactName(rawCandidateName, phoneMatch, tname) || phoneMatch || 'Contato');
      const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(sanitizedName)}&background=random&color=fff`;
      const ts = resolvedConv?.last_message_at
        ? new Date(resolvedConv.last_message_at).getTime()
        : (resolvedContact?.created_at ? new Date(resolvedContact.created_at).getTime() : Date.now());

      set((s) => {
        const existingContacts = [...s.contacts];
        const idx = existingContacts.findIndex(c =>
          c.id === compositeId ||
          (resolvedConv?.id && c.conv_id === resolvedConv.id) ||
          (getRealContactId(c.id) === targetContactId && (c.instance_id === finalInstanceId || finalInstanceId === 'default'))
        );

        const baseContact: any = idx !== -1 ? existingContacts[idx] : {};
        const mergedContact: ContactType = {
          ...baseContact,
          ...(resolvedContact || {}),
          id: compositeId,
          custom_name: resolvedContact?.custom_name ?? baseContact.custom_name,
          name: sanitizedName,
          phone: resolvedContact?.phone || baseContact.phone || phoneMatch,
          whatsapp_jid: resolvedContact?.whatsapp_jid || baseContact.whatsapp_jid || (phoneMatch ? `${phoneMatch.replace(/\D/g, '')}@s.whatsapp.net` : ''),
          avatar: resolvedContact?.profile_picture_url || baseContact.avatar || fallbackAvatar,
          messages: baseContact.messages && baseContact.messages.length > 0
            ? baseContact.messages
            : (resolvedConv?.last_message_preview ? [{
                id: 'preview-' + (resolvedConv.id || compositeId),
                text: resolvedConv.last_message_preview,
                sender: 'client',
                timestamp: new Date(ts)
              }] : []),
          unread: resolvedConv?.unread_count ?? baseContact.unread ?? 0,
          is_favorite: resolvedConv?.is_favorite ?? baseContact.is_favorite ?? false,
          is_pinned: resolvedConv?.is_pinned ?? baseContact.is_pinned ?? false,
          lastMsgTimestamp: Math.max(ts, baseContact.lastMsgTimestamp || 0),
          conv_status: resolvedConv?.status || baseContact.conv_status || 'open',
          snoozed_until: resolvedConv?.snoozed_until ?? baseContact.snoozed_until,
          snoozed_at: resolvedConv?.snoozed_at ?? baseContact.snoozed_at,
          snoozed_by: resolvedConv?.snoozed_by ?? baseContact.snoozed_by,
          priority: resolvedConv?.priority ?? baseContact.priority,
          assigned_to: resolvedConv?.assigned_to ?? baseContact.assigned_to,
          conv_labels: resolvedConv?.conversation_labels
            ? resolvedConv.conversation_labels.map((cl: any) => cl.tenant_labels).filter(Boolean)
            : (baseContact.conv_labels || []),
          instance_id: finalInstanceId !== 'default' ? finalInstanceId : (baseContact.instance_id || null),
          conv_id: resolvedConv?.id || baseContact.conv_id || conversationId,
          ai_paused: resolvedContact?.bot_status === 'paused' ? true : (resolvedConv?.ai_paused ?? baseContact.ai_paused ?? false),
          ai_paused_manually: resolvedContact?.bot_status === 'paused' ? true : (resolvedConv?.ai_paused_manually ?? baseContact.ai_paused_manually ?? false),
          bot_status: resolvedContact?.bot_status || (resolvedConv?.ai_paused ? 'paused' : (baseContact.bot_status || 'active')),
          bot_paused_until: resolvedContact?.bot_paused_until ?? baseContact.bot_paused_until ?? null
        };

        if (idx !== -1) {
          existingContacts[idx] = mergedContact;
        } else {
          existingContacts.unshift(mergedContact);
        }

        const nextFilterType = ['resolved', 'snoozed', 'unread', 'mine', 'favorites', 'bot'].includes(s.filterType)
          ? 'all'
          : s.filterType;
        if (nextFilterType !== s.filterType) {
          try { localStorage.setItem('chat_filter_preference', nextFilterType); } catch (e) {}
        }

        return {
          contacts: existingContacts,
          ...(finalInstanceId !== 'default' ? {
            activeChannelFilter: finalInstanceId,
            activeChannelName: resolvedInstanceName || s.activeChannelName,
            selectedChannelFilters: [finalInstanceId]
          } : {}),
          filterType: nextFilterType,
          activeChatId: compositeId
        };
      });

      // 7. Exibe o toast indicando a Caixa e o Contato abertos via notificação
      const toastConvId = resolvedConv?.id || conversationId || compositeId;
      set({
        notificationJumpToast: {
          contactName: sanitizedName,
          instanceName: resolvedInstanceName || 'Caixa Principal',
          conversationId: toastConvId
        }
      });
      setTimeout(() => {
        if (get().notificationJumpToast?.conversationId === toastConvId) {
          set({ notificationJumpToast: null });
        }
      }, 4500);

      // 8. Carrega o histórico completo da conversa, tickets e marca como lida
      get().loadTicketsForContact(compositeId);
      await get().loadHistoricalMessages(compositeId, resolvedInstanceName || finalInstanceId, true);
      get().markAsRead(compositeId);

      // Recarrega a lista da caixa em background
      get().fetchInitialData();

      return true;
    } catch (err) {
      console.error('[openConversationFromNotification] Erro ao abrir conversa da notificação:', err);
      return false;
    } finally {
      setTimeout(() => {
        set({ isOpeningNotificationChat: false });
      }, 1000);
    }
  },

  updateInstanceEnabledGroups: async (instanceId: string, groupJids: string[], activeGroupItems?: any[]) => {
    try {
      const { data: instData } = await supabase
        .from('whatsapp_instances')
        .select('settings')
        .eq('id', instanceId)
        .single();

      const currentSettings = instData?.settings || {};
      const updatedSettings = {
        ...currentSettings,
        enabled_groups: groupJids
      };

      const { error } = await supabase
        .from('whatsapp_instances')
        .update({ settings: updatedSettings, updated_at: new Date().toISOString() })
        .eq('id', instanceId);

      if (error) throw error;

      const state = get();
      const updatedRawInstances = (state.rawInstances || []).map((inst: any) =>
        inst.id === instanceId ? { ...inst, settings: updatedSettings } : inst
      );

      // Garante a injeção instantânea na memória e no banco Supabase de todos os grupos marcados como ativos
      const tenantId = state.tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id') || '';
      if (Array.isArray(activeGroupItems) && activeGroupItems.length > 0 && tenantId) {
        const activeJids = activeGroupItems.filter(g => g.enabled && (g.jid || g.whatsapp_jid)).map(g => g.jid || g.whatsapp_jid);

        if (activeJids.length > 0) {
          const { data: existingDbContacts } = await supabase
            .from('contacts')
            .select('id, whatsapp_jid')
            .eq('tenant_id', tenantId)
            .in('whatsapp_jid', activeJids);

          const existingJidToUuidMap = new Map<string, string>();
          if (existingDbContacts) {
            existingDbContacts.forEach(c => {
              if (c.whatsapp_jid && c.id) existingJidToUuidMap.set(c.whatsapp_jid, c.id);
            });
          }

          const contactsToUpsertDb: any[] = [];

          activeGroupItems.forEach((g: any) => {
            if (!g.enabled) return;
            const groupJid = g.jid || g.whatsapp_jid;
            if (!groupJid) return;

            const groupName = g.name || g.subject || 'Grupo de WhatsApp';
            const uuid = existingJidToUuidMap.get(groupJid) || crypto.randomUUID();
            const compositeId = `${uuid}_${instanceId}`;

            const existingLocal = state.contacts.find(c => c.whatsapp_jid === groupJid || c.phone === groupJid || c.id === compositeId || c.id === uuid);

            const groupContactObj = {
              id: existingLocal ? existingLocal.id : compositeId,
              instance_id: instanceId,
              whatsapp_jid: groupJid,
              phone: groupJid,
              name: groupName,
              custom_name: groupName,
              push_name: groupName,
              avatar: g.avatar_url || existingLocal?.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(groupName)}&background=00a884&color=fff`,
              avatar_url: g.avatar_url || existingLocal?.avatar_url,
              bot_status: 'active',
              conv_status: existingLocal?.conv_status || 'bot',
              unread: existingLocal?.unread || 0,
              messages: existingLocal?.messages || []
            };

            state.upsertContactLocally(groupContactObj as any);

            contactsToUpsertDb.push({
              id: uuid,
              tenant_id: tenantId,
              instance_id: instanceId,
              whatsapp_jid: groupJid,
              name: groupName,
              custom_name: groupName,
              phone: groupJid,
              bot_status: 'active'
            });
          });

          if (contactsToUpsertDb.length > 0) {
            const { error: dbErr } = await supabase.from('contacts').upsert(contactsToUpsertDb, { onConflict: 'id' });
            if (dbErr) console.warn('[updateInstanceEnabledGroups] Upsert contacts:', dbErr);
          }
        }
      }

      set({ rawInstances: updatedRawInstances });
      await state.fetchInitialData();
    } catch (err: any) {
      console.error('[updateInstanceEnabledGroups] Erro ao salvar grupos ativos:', err);
      throw err;
    }
  },

  sendHumanMessage: async (contactId, text, instanceName, options) => {
    const cleanText = (text || '').trim();
    if (!cleanText) return;

    // Trava Estrita de Idempotência: Impede envio duplo idêntico em janela de 4 segundos
    const dedupKey = `${contactId}_${cleanText}`;
    const now = Date.now();
    const lastSentAt = recentOutgoingHumanMessages.get(dedupKey) || 0;
    if (now - lastSentAt < 4000) {
      console.warn(`[sendHumanMessage] Bloqueado envio duplicado detectado para ${contactId} há menos de 4s (${now - lastSentAt}ms).`);
      return;
    }
    recentOutgoingHumanMessages.set(dedupKey, now);

    // Limpeza de cache antigo para poupar memória
    if (recentOutgoingHumanMessages.size > 150) {
      for (const [k, ts] of recentOutgoingHumanMessages.entries()) {
        if (now - ts > 30000) recentOutgoingHumanMessages.delete(k);
      }
    }

    console.log("[sendHumanMessage] Called with:", { contactId, text, instanceName });
    const state = get();
    const realContactId = getRealContactId(contactId);
    const contact = findContactByIdAndInstance(state.contacts, contactId, instanceName || state.activeChannelFilter);
    if (!contact) {
      console.warn("[sendHumanMessage] Contact not found in store!", contactId);
      return;
    }

    // Injeção Mágica de Assinatura Síncrona (Signature) + Identificação Nominal do Atendente
    let finalMessageText = text;
    let resolvedOperatorName = '';
    let resolvedOperatorId = '';
    try {
      const currentUserEmail = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
      if (currentUserEmail) {
        let agent = state.agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail.toLowerCase());
        let useSignature = false;
        let signature = '';

        if (agent) {
          useSignature = !!agent.use_signature;
          signature = agent.signature || '';
          resolvedOperatorName = (agent.full_name || '').trim();
          resolvedOperatorId = agent.id || '';
        } else {
          // Fallback síncrono do cache no localStorage
          useSignature = localStorage.getItem('current_user_use_signature') === 'true';
          signature = localStorage.getItem('current_user_signature') || '';
          resolvedOperatorName = (localStorage.getItem('current_user_full_name') || '').trim();
          resolvedOperatorId = localStorage.getItem('current_user_agent_id') || '';
        }

        const effectiveSignature = signature.trim() || (useSignature && resolvedOperatorName ? `${resolvedOperatorName}:` : '');
        if (useSignature && effectiveSignature.length > 0 && !text.startsWith(`*${effectiveSignature}*`)) {
          finalMessageText = `*${effectiveSignature}*\n\n${text}`;
        }

        // Se o agente não está mapeado no cache local de forma alguma,
        // disparamos uma query em background para popular o localStorage para futuros envios,
        // mas SEM usar await para não bloquear o render do chat atual.
        if (!agent && !signature && state.tenantInfo) {
          supabase.from('tenant_users')
            .select('id, full_name, use_signature, signature')
            .eq('email', currentUserEmail)
            .eq('tenant_id', state.tenantInfo.id)
            .limit(1)
            .maybeSingle()
            .then(({ data: agentData }) => {
              if (agentData) {
                localStorage.setItem('current_user_signature', agentData.signature || '');
                localStorage.setItem('current_user_use_signature', String(!!agentData.use_signature));
                if (agentData.full_name) localStorage.setItem('current_user_full_name', agentData.full_name);
                if (agentData.id) localStorage.setItem('current_user_agent_id', agentData.id);
              }
            })
            .catch(e => console.warn('[sendHumanMessage] Falha ao recuperar assinatura em background:', e));
        }
      }
    } catch (e) {
      console.error("Erro na injeção de assinatura síncrona:", e);
    }

    // Atualiza otimista UI imediatamente com status 'pending' (reloginho animado) e metadados do operador
    const pseudoId = 'optimistic-' + Date.now() + '-' + Math.random().toString(36).substring(2, 9);
    state.addMessageLocally(contactId, {
      id: pseudoId,
      pseudoId: pseudoId,
      text: finalMessageText,
      sender: 'human',
      status: 'pending',
      timestamp: new Date(),
      payload: resolvedOperatorName ? { operator_name: resolvedOperatorName, operator_id: resolvedOperatorId || undefined } : undefined
    });

    // Pausa a IA imediatamente sempre que o operador envia mensagem manual (preservando pausa definitiva se já ativa)
    autoPauseAiOnOperatorSend(state, contact, contactId);

    // Auto-atribuição do agente quando envia mensagem
    try {
      const currentUserEmail = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
      if (currentUserEmail) {
        const agent = state.agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail.toLowerCase());
        if (agent) {
          const assignedIds = contact.assigned_to ? contact.assigned_to.split(',') : [];
          if (!assignedIds.includes(agent.id)) {
            const newAssigned = [...assignedIds, agent.id].join(',');
            state.updateConversationField(contactId, { assigned_to: newAssigned });
          }
        }
      }
    } catch (e) {
      console.warn('Erro ao auto-atribuir agente:', e);
    }

    try {
      // RESOLUÇÃO DE FALHA GRAVE DE SEGURANÇA: Extrai com 100% de segurança a instância vinculada ao contato/caixa ativa
      const { expectedInstance, finalTargetInstance } = resolveStrictOutboundInstance(
        contactId,
        instanceName,
        state.activeChannelFilter,
        contact,
        state.connectedInstanceName
      );

      const resolvedInstanceIdRaw = await resolveInstanceUuid(state.tenantInfo?.id || '', finalTargetInstance);
      const resolvedExpectedInstance = await resolveInstanceUuid(state.tenantInfo?.id || '', expectedInstance);
      const resolvedInstanceId = resolvedExpectedInstance || resolvedInstanceIdRaw;

      if (!resolvedInstanceId) {
        throw new Error('Instância do WhatsApp não configurada ou não encontrada para envio.');
      }

      // VALIDAÇÃO IMPETRANTE DE SEGURANÇA: Bloqueia vazamentos forçando a instância estrita da conversa aberta
      if (resolvedExpectedInstance && resolvedInstanceIdRaw && resolvedInstanceIdRaw !== resolvedExpectedInstance) {
        console.warn(`[Security Guard] Bloqueada tentativa de envio por canal incorreto! Esperado: ${resolvedExpectedInstance}, Recebido: ${resolvedInstanceIdRaw}. Forçando canal da conversa.`);
      }

      // Verifica a conexão da instância específica da conversa: bloqueia apenas se explicitamente offline
      if (state.instancesStatus[resolvedInstanceId] === 'offline') {
        set({ modalReason: 'A instância do WhatsApp atrelada a esta conversa está offline. Por favor, reconecte para enviar mensagens.' });
        throw new Error('whatsapp_offline');
      }

      const { sendTextMessage } = await import('../services/whatsappEngine');
      if (!state.tenantInfo) {
        throw new Error('Sessão do tenant expirada ou inválida.');
      }

      const apiKey = resolvedInstanceId ? await getOrFetchApiKey(resolvedInstanceId) : '';

      const targetJid = getContactJid(contact);
      if (!targetJid) {
        throw new Error('Número de telefone do contato inválido ou incompleto.');
      }

      let res: any = null;
      let sendError: any = null;
      const clientMessageId = options?.clientMessageId || generateClientMessageId();
      const isRetry = Boolean(options?.isRetry);
      const attemptStartedAtMs = options?.attemptStartedAtMs || Date.now();

      try {
        res = await sendTextMessage(
          state.tenantInfo.id,
          resolvedInstanceId,
          targetJid,
          finalMessageText,
          apiKey,
          25000,
          {
            clientMessageId,
            isRetry,
            ...(resolvedOperatorName ? { operatorName: resolvedOperatorName, operatorId: resolvedOperatorId || undefined } : {})
          }
        );
      } catch (callErr: any) {
        sendError = callErr;
      }

      if (res && (res.result?.key?.id || res.key?.id)) {
        const officialMsgId = res.result?.key?.id || res.key?.id;
        const isQueuedFastPath = Boolean(res.queued || res.enqueued || String(officialMsgId || '').startsWith('EDGE_'));
        set((s) => ({
          contacts: s.contacts.map(c => {
            if (isContactMatchingTarget(c, contactId, resolvedInstanceId)) {
              return {
                ...c,
                messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId || (officialMsgId && m.whatsapp_id === officialMsgId)) ? {
                  ...m,
                  id: m.id === pseudoId ? officialMsgId : m.id,
                  whatsapp_id: officialMsgId,
                  status: isQueuedFastPath ? 'pending' : 'sent'
                } : m)
              };
            }
            return c;
          })
        }));

        // Reconciliação reativa (<2.5s) para garantir transição imediata caso o receipt venha rápido
        get().scheduleStatusReconciliation(contactId, officialMsgId, finalMessageText);

        return { success: true, messageId: officialMsgId, enqueued: isQueuedFastPath };
      }

      // Se o backend retornar erro definitivo de destinatário sem WhatsApp (HTTP 422 / WHATSAPP_NUMBER_NOT_REGISTERED),
      // NUNCA enfileira no Outbox e marca imediatamente a bolha como erro visível ao operador!
      if (isWhatsAppNumberNotRegisteredError(sendError) || isWhatsAppNumberNotRegisteredError(res)) {
        const notRegisteredMsg = 'Este número não possui conta ativa no WhatsApp.';
        recentOutgoingHumanMessages.delete(dedupKey);
        set((s) => ({
          contacts: s.contacts.map(c => {
            if (isContactMatchingTarget(c, contactId, resolvedInstanceId)) {
              return {
                ...c,
                messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId) ? {
                  ...m,
                  status: 'error',
                  errorMessage: notRegisteredMsg,
                  metadata: {
                    ...(m.metadata || {}),
                    error_message: notRegisteredMsg,
                    delivery_error_code: 'WHATSAPP_NUMBER_NOT_REGISTERED'
                  },
                  payload: {
                    ...(m.payload || {}),
                    error_message: notRegisteredMsg,
                    delivery_error_code: 'WHATSAPP_NUMBER_NOT_REGISTERED'
                  }
                } : m)
              };
            }
            return c;
          })
        }));
        window.dispatchEvent(new CustomEvent('toast', {
          detail: { message: notRegisteredMsg, type: 'error', duration: 7000 }
        }));
        return {
          success: false,
          status: 'error',
          code: 'WHATSAPP_NUMBER_NOT_REGISTERED',
          errorMessage: notRegisteredMsg
        };
      }

      // Se o envio direto pela API HTTP falhou (Timeout, Falha de Rede ou Servidor Ocupado 5xx),
      // ativamos o Fallback Resiliente Idempotente via Outbox Queue do Supabase usando `id: clientMessageId`:
      const errHttpStatus = Number(sendError?.diagnostic?.status || 0);
      const isDefinitiveClientErr =
        isWhatsAppNumberNotRegisteredError(sendError) ||
        sendError?.diagnostic?.code === 'INSTANCE_DISCONNECTED' ||
        (errHttpStatus >= 400 && errHttpStatus < 500 && errHttpStatus !== 408 && errHttpStatus !== 429);
      const isRecoverableViaOutbox = Boolean(sendError) && !isDefinitiveClientErr && (
        sendError?.diagnostic?.code === 'TIMEOUT' ||
        sendError?.diagnostic?.code === 'NETWORK_ERROR' ||
        sendError?.diagnostic?.code === 'SERVER_ERROR' ||
        (sendError?.diagnostic?.code === 'GATEWAY_ERROR' && (!errHttpStatus || errHttpStatus >= 500 || errHttpStatus === 408 || errHttpStatus === 429)) ||
        sendError?.name === 'TimeoutError' ||
        sendError?.message?.includes('Failed to fetch') ||
        sendError?.message?.includes('Tempo limite') ||
        sendError?.message?.includes('Connection Closed') ||
        sendError?.message?.includes('Status HTTP 5') ||
        sendError?.message?.includes('Status: 5')
      );

      if (isRecoverableViaOutbox) {
        // 1. Verificação instantânea de chegada Realtime antes mesmo do fallback Outbox:
        // Se o servidor concluiu o Fast-Path logo após o corte de timeout HTTP do cliente, a bolha já chegou na store via Realtime!
        const latestContactNow = findContactByIdAndInstance(get().contacts, contactId, resolvedInstanceId);
        const realtimeArrival = hasOutboundMessageArrivedAfterAttempt({
          messages: latestContactNow?.messages || [],
          targetText: finalMessageText,
          attemptStartedAtMs,
          clientMessageId
        });
        if (realtimeArrival.arrived && realtimeArrival.messageId) {
          console.log('[sendHumanMessage] Entrega confirmada via Realtime após timeout HTTP. Cancelando falso erro!', {
            clientMessageId,
            whatsappMessageId: realtimeArrival.messageId
          });
          state.removeMessageLocally(contactId, pseudoId);
          return { success: true, messageId: realtimeArrival.messageId, confirmedViaRealtime: true };
        }

        console.log('[sendHumanMessage] Gateway HTTP ocupado/lento. Ativando envio resiliente idempotente via Outbox do Supabase...', { clientMessageId });
        try {
          // Upsert idempotente com ignoreDuplicates=true (`ON CONFLICT (id) DO NOTHING`):
          // 1) Se o servidor já enviou pelo Fast-Path com `id = clientMessageId` (`status = 'sent'`), NÃO sobrescreve nem duplica!
          // 2) Se o customFetch retentar em oscilação de rede, todas as tentativas usam o MESMO `id` e `on_conflict=id`, criando no máximo 1 linha!
          const { error: outboxUpsertErr } = await supabase
            .from('wa_outgoing_messages')
            .upsert({
              id: clientMessageId,
              tenant_id: state.tenantInfo.id,
              instance_id: resolvedInstanceId,
              chat_jid: targetJid,
              message_type: 'text',
              body: finalMessageText,
              status: 'pending',
              priority: 1,
              options: {
                clientMessageId,
                ...(resolvedOperatorName ? { operatorName: resolvedOperatorName, operatorId: resolvedOperatorId || undefined } : {})
              }
            }, { onConflict: 'id', ignoreDuplicates: true });

          const { data: outboxMsg } = !outboxUpsertErr
            ? await supabase
                .from('wa_outgoing_messages')
                .select('id, status, options')
                .eq('id', clientMessageId)
                .maybeSingle()
            : { data: null };

          if (!outboxUpsertErr) {
            const effectiveOutboxId = outboxMsg?.id || clientMessageId;
            const alreadySentWaId = outboxMsg?.status === 'sent' ? outboxMsg?.options?.messageId : null;
            const resolvedMsgId = alreadySentWaId || `EDGE_${effectiveOutboxId.replace(/-/g, '')}`;

            // Só grava placeholder 'pending' se o servidor ainda não tiver confirmado o envio no Fast-Path
            const targetConvId = contact.conv_id || contactId;
            if (targetConvId && !alreadySentWaId) {
              supabase.from('messages').upsert({
                conversation_id: targetConvId,
                tenant_id: state.tenantInfo.id,
                instance_id: resolvedInstanceId,
                direction: 'outbound',
                message_type: 'text',
                text_content: finalMessageText,
                sender_type: 'human',
                status: 'pending',
                whatsapp_message_id: resolvedMsgId,
                raw_payload: {
                  outbox_id: effectiveOutboxId,
                  client_message_id: clientMessageId,
                  enqueued_at: new Date().toISOString(),
                  fallback_reason: sendError?.diagnostic?.reason || sendError?.message || 'gateway_fallback'
                },
                timestamp: new Date().toISOString()
              }, { onConflict: 'whatsapp_message_id' });
            }

            // Atualiza a mensagem na UI com ID oficial (se já enviado no servidor) ou ID do outbox (mantendo 'pending' até confirmação real)
            set((s) => ({
              contacts: s.contacts.map(c => {
                if (isContactMatchingTarget(c, contactId, resolvedInstanceId)) {
                  return {
                    ...c,
                    messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId) ? {
                      ...m,
                      id: resolvedMsgId,
                      whatsapp_id: resolvedMsgId,
                      status: alreadySentWaId ? 'sent' : 'pending'
                    } : m)
                  };
                }
                return c;
              })
            }));

            // Reconciliação reativa automática para capturar a entrega assim que o worker despachar
            get().scheduleStatusReconciliation(contactId, resolvedMsgId, finalMessageText);

            if (!alreadySentWaId) {
              window.dispatchEvent(new CustomEvent('toast', { 
                detail: { 
                  message: 'Mensagem na fila de envio prioritário. Concluindo disparo com o WhatsApp...', 
                  type: 'info', 
                  duration: 3500 
                } 
              }));
            }

            return { success: true, messageId: resolvedMsgId, enqueued: !alreadySentWaId };
          }
        } catch (fallbackCatch) {
          console.error('[sendHumanMessage] Fallback resiliente via Supabase também falhou:', fallbackCatch);
        }
      }

      // Se não foi possível recuperar via Outbox, preserva clientMessageId e attemptStartedAtMs no diagnóstico antes de lançar
      const finalError: any = sendError || new Error(res?.error || res?.message || 'Servidor não confirmou o envio da mensagem.');
      finalError.diagnostic = {
        ...(finalError.diagnostic || {}),
        clientMessageId,
        attemptStartedAtMs
      };
      throw finalError;

    } catch (err: any) {
      console.error('[sendHumanMessage] Erro:', err);

      // Libera trava de idempotência imediatamente para permitir novo envio
      recentOutgoingHumanMessages.delete(dedupKey);

      // Remove a mensagem otimista que falhou do feed local para evitar estado fantasma e sumiço posterior
      state.removeMessageLocally(contactId, pseudoId);

      const diag = err?.diagnostic;
      if (err.message === 'whatsapp_offline' || diag?.code === 'INSTANCE_DISCONNECTED') {
        window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'A instância do WhatsApp está desconectada. Clique em Conectar para restaurar.', type: 'warning', duration: 7000 } }));
      } else if (diag?.code === 'TIMEOUT') {
        window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Tempo limite esgotado: o servidor demorou mais de 25s para responder. Verifique sua conexão.', type: 'warning', duration: 7000 } }));
      } else if (diag?.code === 'NETWORK_ERROR' || err.message === 'Failed to fetch') {
        window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Falha de comunicação com o servidor WhatsApp (VPS offline ou rede instável). O texto foi restaurado.', type: 'error', duration: 7000 } }));
      } else if (err.message && err.message.includes('Connection Closed')) {
        window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Conexão instável com o WhatsApp (Connection Closed). O texto foi restaurado no campo.', type: 'warning', duration: 7000 } }));
      } else {
        window.dispatchEvent(new CustomEvent('toast', { detail: { message: `Não foi possível enviar a mensagem: ${err.message || 'Erro desconhecido'}. O texto foi restaurado.`, type: 'error', duration: 7000 } }));
      }

      // Re-lança o erro para o chamador (handleSendHuman) restaurar no textarea e exibir o banner com diagnóstico
      throw err;
    }
  },

  shareContactMessage: async (contactId, selectedContact, instanceName) => {
    console.log("[shareContactMessage] Called with:", { contactId, selectedContact, instanceName });
    const state = get();
    const contact = findContactByIdAndInstance(state.contacts, contactId, instanceName || state.activeChannelFilter);
    if (!contact) {
      console.warn("[shareContactMessage] Contact not found in store!", contactId);
      return;
    }

    const contactName = selectedContact.custom_name || selectedContact.name || selectedContact.push_name || selectedContact.phone || 'Contato';
    const contactPhone = selectedContact.phone || '';
    if (!contactPhone) {
      throw new Error('Telefone do contato inválido');
    }
    const cleanPhone = contactPhone.replace(/\D/g, '');

    const pseudoId = 'optimistic-' + Math.random().toString();
    state.addMessageLocally(contactId, {
      id: pseudoId,
      pseudoId: pseudoId,
      text: contactName,
      sender: 'human',
      mediaType: 'contact',
      vcardWaid: cleanPhone,
      status: 'pending',
      timestamp: new Date()
    });

    autoPauseAiOnOperatorSend(state, contact, contactId);

    try {
      const { finalTargetInstance } = resolveStrictOutboundInstance(
        contactId,
        instanceName,
        state.activeChannelFilter,
        contact,
        state.connectedInstanceName
      );

      const resolvedInstanceId = await resolveInstanceUuid(state.tenantInfo?.id || '', finalTargetInstance);

      if (!resolvedInstanceId) {
        throw new Error('Instância do WhatsApp não encontrada para envio.');
      }

      if (state.instancesStatus[resolvedInstanceId] && state.instancesStatus[resolvedInstanceId] !== 'connected' && state.instancesStatus[resolvedInstanceId] !== 'connected_local') {
        set({ modalReason: 'A instância do WhatsApp atrelada a esta conversa está offline. Por favor, reconecte para enviar contatos.' });
        throw new Error('whatsapp_offline');
      }

      const apiKey = await getOrFetchApiKey(resolvedInstanceId);
      const targetJid = getContactJid(contact);
      if (!targetJid) {
        throw new Error('Número de telefone do contato destino inválido.');
      }

      const { sendContactMessage } = await import('../services/whatsappEngine');
      const contactRes = await sendContactMessage(state.tenantInfo?.id || '', resolvedInstanceId, targetJid, contactName, contactPhone, apiKey);
      const contactWaId = contactRes?.result?.key?.id || contactRes?.key?.id;
      const isContactQueued = Boolean(contactRes?.queued || String(contactWaId || '').startsWith('EDGE_'));

      set((s) => ({
        contacts: s.contacts.map(c => {
          if (isContactMatchingTarget(c, contactId, resolvedInstanceId)) {
            return {
              ...c,
              messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId) ? {
                ...m,
                ...(contactWaId ? { id: contactWaId, whatsapp_id: contactWaId } : {}),
                status: isContactQueued ? 'pending' : 'sent'
              } : m)
            };
          }
          return c;
        })
      }));

      window.dispatchEvent(new CustomEvent('toast', { detail: { message: `Contato "${contactName}" compartilhado com sucesso!`, type: 'success' } }));
    } catch (err: any) {
      console.error('[shareContactMessage] Erro:', err);
      if (isWhatsAppNumberNotRegisteredError(err)) {
        const notRegisteredMsg = 'Este número não possui conta ativa no WhatsApp.';
        set((s) => ({
          contacts: s.contacts.map(c => isContactMatchingTarget(c, contactId) ? {
            ...c,
            messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId) ? {
              ...m,
              status: 'error',
              errorMessage: notRegisteredMsg,
              metadata: { ...(m.metadata || {}), error_message: notRegisteredMsg }
            } : m)
          } : c)
        }));
        window.dispatchEvent(new CustomEvent('toast', { detail: { message: notRegisteredMsg, type: 'error', duration: 7000 } }));
        return;
      }
      state.removeMessageLocally(contactId, pseudoId);
      if (err.message !== 'whatsapp_offline') {
        window.dispatchEvent(new CustomEvent('toast', { detail: { message: `Falha ao compartilhar contato: ${err.message}`, type: 'error' } }));
      }
      throw err;
    }
  },

  sendPresenceUpdate: async (contactId, presence, instanceName) => {
    const state = get();
    const contact = findContactByIdAndInstance(state.contacts, contactId, instanceName || state.activeChannelFilter);
    if (!contact || !state.tenantInfo) return;

    const { finalTargetInstance } = resolveStrictOutboundInstance(
      contactId,
      instanceName,
      state.activeChannelFilter,
      contact,
      state.connectedInstanceName
    );

    try {
      const resolvedInstanceId = await resolveInstanceUuid(state.tenantInfo.id, finalTargetInstance);
      if (!resolvedInstanceId) return;

      const instStatus = state.instancesStatus[resolvedInstanceId];
      if (instStatus && instStatus !== 'connected' && instStatus !== 'connected_local') {
        return;
      }

      const apiKey = await getOrFetchApiKey(resolvedInstanceId);
      const jid = getContactJid(contact);

      const { sendEnginePresenceUpdate } = await import('../services/whatsappEngine');
      await sendEnginePresenceUpdate(state.tenantInfo.id, resolvedInstanceId, jid, presence, apiKey);
    } catch (err: any) {
      // Falha inofensiva de presença
    }
  },

  editHumanMessage: async (contactId, messageId, newText, instanceName) => {
    const state = get();
    const preferredInst = getInstanceIdFromContact(contactId) || instanceName || state.activeChannelFilter;
    const contact = findContactByIdAndInstance(state.contacts, contactId, preferredInst);
    if (!contact || !state.tenantInfo) return;

    const { finalTargetInstance } = resolveStrictOutboundInstance(
      contactId,
      instanceName,
      state.activeChannelFilter,
      contact,
      state.connectedInstanceName
    );
    const resolvedInstanceId = await resolveInstanceUuid(state.tenantInfo.id, finalTargetInstance);

    if (!resolvedInstanceId || !state.instancesStatus[resolvedInstanceId] || (state.instancesStatus[resolvedInstanceId] !== 'connected' && state.instancesStatus[resolvedInstanceId] !== 'connected_local')) {
      set({ modalReason: 'A instância do WhatsApp atrelada a esta conversa está offline. Por favor, reconecte para editar mensagens.' });
      return;
    }

    const msgToEdit = contact.messages.find(m => m.id === messageId || m.whatsapp_id === messageId);
    if (!msgToEdit || (!msgToEdit.whatsapp_id && !isValidUuid(messageId))) {
      window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Não é possível editar esta mensagem pois a chave nativa não foi encontrada.', type: 'warning' } }));
      return;
    }

    try {
      const { editNativeMessage } = await import('../services/whatsappEngine');

      const apiKey = await getOrFetchApiKey(resolvedInstanceId);
      const targetJid = getContactJid(contact);
      const nativeWaId = msgToEdit.whatsapp_id || messageId;

      const messageKey = {
        remoteJid: targetJid,
        fromMe: true,
        id: nativeWaId
      };

      const isUnconfirmed = String(nativeWaId).startsWith('EDGE_') || String(nativeWaId).startsWith('optimistic-');

      try {
        await editNativeMessage(state.tenantInfo.id, resolvedInstanceId, targetJid, newText, messageKey, apiKey);
      } catch (nativeErr: any) {
        if (!isUnconfirmed) {
          throw nativeErr;
        }
        console.log('[chatStore] Mensagem pendente editada localmente antes da entrega oficial no WhatsApp.');
      }

      const originalText = msgToEdit.raw_payload?.original_text || (msgToEdit as any).original_text || (msgToEdit.text || '').replace(/\s*\*\(Editado\)\*$/, '') || '';
      const updatedPayload = {
        ...(msgToEdit.raw_payload || msgToEdit.payload || {}),
        is_edited: true,
        original_text: originalText,
        edited_text: newText,
        edited_at: new Date().toISOString()
      };

      // Update Database (usa id quando for UUID válido, ou whatsapp_message_id quando o ID local ainda for o ID nativo do Baileys)
      let updateQuery = supabase
        .from('messages')
        .update({
          text_content: newText,
          status: 'edited',
          raw_payload: updatedPayload
        });

      if (isValidUuid(messageId)) {
        updateQuery = updateQuery.eq('id', messageId);
      } else if (isValidUuid(msgToEdit.id)) {
        updateQuery = updateQuery.eq('id', msgToEdit.id);
      } else {
        updateQuery = updateQuery.eq('whatsapp_message_id', nativeWaId);
      }

      const { error: dbError } = await updateQuery;
      if (dbError) throw dbError;

      // Update Local State Optimistically
      set((s) => ({
        contacts: s.contacts.map(c => {
          if (isContactMatchingTarget(c, contactId, resolvedInstanceId || preferredInst)) {
            return {
              ...c,
              messages: c.messages.map(m => (m.id === messageId || (nativeWaId && m.whatsapp_id === nativeWaId)) ? {
                ...m,
                text: newText,
                status: 'edited',
                raw_payload: updatedPayload
              } : m)
            };
          }
          return c;
        })
      }));

    } catch (err: any) {
      console.warn('[chatStore] Aviso ao editar mensagem:', err?.message || err);
      window.dispatchEvent(new CustomEvent('toast', { detail: { message: `Não foi possível editar no WhatsApp: ${err.message}`, type: 'warning' } }));
    }
  },

  deleteHumanMessage: async (contactId, messageId, instanceName) => {
    const state = get();
    const preferredInst = getInstanceIdFromContact(contactId) || instanceName || state.activeChannelFilter;
    const contact = findContactByIdAndInstance(state.contacts, contactId, preferredInst);
    if (!contact || !state.tenantInfo) return;

    const { finalTargetInstance } = resolveStrictOutboundInstance(
      contactId,
      instanceName,
      state.activeChannelFilter,
      contact,
      state.connectedInstanceName
    );
    const resolvedInstanceId = await resolveInstanceUuid(state.tenantInfo.id, finalTargetInstance);

    if (!resolvedInstanceId || !state.instancesStatus[resolvedInstanceId] || (state.instancesStatus[resolvedInstanceId] !== 'connected' && state.instancesStatus[resolvedInstanceId] !== 'connected_local')) {
      set({ modalReason: 'A instância do WhatsApp atrelada a esta conversa está offline. Por favor, reconecte para apagar mensagens.' });
      return;
    }

    const msgToDelete = contact.messages.find(m => m.id === messageId);
    if (!msgToDelete) return;

    if (String(messageId).startsWith('optimistic-')) {
      // Mensagem otimista: apenas define status deletado localmente sem tentar DB
      set((s) => ({
        contacts: s.contacts.map(c => {
          if (isContactMatchingTarget(c, contactId, resolvedInstanceId || preferredInst)) {
            return {
              ...c,
              messages: c.messages.map(m => m.id === messageId ? {
                ...m,
                status: 'deleted'
              } : m)
            };
          }
          return c;
        })
      }));
      return;
    }

    const waId = msgToDelete.whatsapp_id || (msgToDelete as any).whatsapp_message_id;

    if (!waId) {
      window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Não é possível apagar remotamente esta mensagem no WhatsApp (chave ID de envio ausente). Ela será marcada apenas localmente.', type: 'warning' } }));
    }

    const originalStatus = msgToDelete.status;

    // Atualização otimista imediata do estado local
    set((s) => ({
      contacts: s.contacts.map(c => {
        if (isContactMatchingTarget(c, contactId, resolvedInstanceId || preferredInst)) {
          return {
            ...c,
            messages: c.messages.map(m => m.id === messageId ? {
              ...m,
              status: 'deleted'
            } : m)
          };
        }
        return c;
      })
    }));

    try {
      if (msgToDelete && waId) {
        const { deleteNativeMessage } = await import('../services/whatsappEngine');

        const apiKey = await getOrFetchApiKey(resolvedInstanceId);
        const targetJid = getContactJid(contact);
        const isFromMe = msgToDelete.from_me !== false && (msgToDelete as any).sender_type !== 'client';

        const messageKey = {
          remoteJid: targetJid,
          fromMe: isFromMe,
          id: waId
        };

        await deleteNativeMessage(state.tenantInfo.id, resolvedInstanceId, targetJid, messageKey, apiKey);
      }

      // Update Database (usa id quando for UUID válido, ou whatsapp_message_id quando o ID local for o ID nativo do Baileys)
      let delQuery = supabase
        .from('messages')
        .update({
          status: 'deleted'
        });

      if (isValidUuid(messageId)) {
        delQuery = delQuery.eq('id', messageId);
      } else if (isValidUuid(msgToDelete.id)) {
        delQuery = delQuery.eq('id', msgToDelete.id);
      } else {
        delQuery = delQuery.eq('whatsapp_message_id', waId || messageId);
      }

      const { error: dbError } = await delQuery;

      if (dbError) throw dbError;

    } catch (err: any) {
      console.error('Erro ao apagar mensagem:', err);

      // Reversão para o status original em caso de erro nas chamadas assíncronas
      set((s) => ({
        contacts: s.contacts.map(c => {
          if (isContactMatchingTarget(c, contactId, resolvedInstanceId || preferredInst)) {
            return {
              ...c,
              messages: c.messages.map(m => m.id === messageId ? {
                ...m,
                status: originalStatus
              } : m)
            };
          }
          return c;
        })
      }));

      window.dispatchEvent(new CustomEvent('toast', { detail: { message: `Falha ao apagar a mensagem: ${err.message}`, type: 'error' } }));
    }
  },

  uploadAndSendMedia: async (contactId, file, mediaType, instanceName, isPtt, caption, options) => {
    const state = get();
    const preferredInst = getInstanceIdFromContact(contactId) || instanceName || state.activeChannelFilter;
    const contact = findContactByIdAndInstance(state.contacts, contactId, preferredInst);
    if (!contact || !state.tenantInfo) return;

    const effectiveMediaType = mediaType === 'document' || !mediaType
      ? resolveMediaTypeFromFile(file)
      : mediaType;

    // RESOLUÇÃO DE FALHA GRAVE DE SEGURANÇA: Extrai com 100% de segurança a instância vinculada ao contato e à caixa ativa
    const { finalTargetInstance } = resolveStrictOutboundInstance(
      contactId,
      instanceName,
      state.activeChannelFilter,
      contact,
      state.connectedInstanceName
    );
    const resolvedInstanceId = await resolveInstanceUuid(state.tenantInfo.id, finalTargetInstance);

    if (!resolvedInstanceId || state.instancesStatus[resolvedInstanceId] === 'offline') {
      set({ modalReason: 'A instância do WhatsApp está offline. Por favor, reconecte para enviar arquivos.' });
      throw new Error('whatsapp_offline');
    }

    if (isOfflineBrowser()) {
      const offlineInfo = classifyUploadFailure(null, { isOffline: true });
      console.warn('[uploadAndSendMedia] Envio bloqueado: navegador sem conexão com a internet.');
      window.dispatchEvent(new CustomEvent('toast', { detail: { message: offlineInfo.userMessage, type: 'error', duration: 6000 } }));
      return;
    }

    try {
      await probeFileReadable(file);
    } catch (readErr: any) {
      const readInfo = classifyUploadFailure(readErr, { isOffline: false });
      console.warn('[uploadAndSendMedia] Arquivo selecionado não pôde ser lido:', readErr?.message || readErr);
      window.dispatchEvent(new CustomEvent('toast', { detail: { message: readInfo.userMessage, type: 'error', duration: 6000 } }));
      return;
    }

    // Injeção Mágica de Assinatura Síncrona na mídia para evitar atrasos na UI
    let finalCaption = caption?.trim() ? caption.trim() : (effectiveMediaType === 'image' || effectiveMediaType === 'video' ? '' : (file.name || ''));

    if (!isPtt) {
      try {
        const currentUserEmail = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
        if (currentUserEmail) {
          let agent = state.agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail.toLowerCase());
          let useSignature = false;
          let signature = '';

          if (agent) {
            useSignature = !!agent.use_signature;
            signature = agent.signature || '';
          } else {
            // Fallback síncrono do cache no localStorage
            useSignature = localStorage.getItem('current_user_use_signature') === 'true';
            signature = localStorage.getItem('current_user_signature') || '';
          }

          if (useSignature && signature.trim().length > 0) {
            finalCaption = finalCaption ? `*${signature}*\n\n${finalCaption}` : `*${signature}*`;
          }

          // Se o agente não está mapeado no cache local de forma alguma,
          // disparamos uma query em background para popular o localStorage para futuros envios.
          if (!agent && !signature && state.tenantInfo) {
            supabase.from('tenant_users')
              .select('use_signature, signature')
              .eq('email', currentUserEmail)
              .eq('tenant_id', state.tenantInfo.id)
              .limit(1)
              .maybeSingle()
              .then(({ data: agentData }) => {
                if (agentData) {
                  localStorage.setItem('current_user_signature', agentData.signature || '');
                  localStorage.setItem('current_user_use_signature', String(!!agentData.use_signature));
                }
              })
              .catch(e => console.warn('[uploadAndSendMedia] Falha ao recuperar assinatura em background:', e));
          }
        }
      } catch (e) {
        console.error("Erro na injeção de assinatura síncrona na mídia:", e);
      }
    }

    // Atualiza otimista (Render Instantâneo Premium) ou reutiliza bolha ao tentar reenviar
    const pseudoId = options?.retryPseudoId || ('optimistic-media-' + Date.now() + '-' + Math.random().toString(36).substring(2, 9));
    const retryStore: Map<string, any> = ((globalThis as any).__chatbootPendingRetryMediaFiles ||= new Map());
    retryStore.set(pseudoId, {
      contactId,
      file,
      mediaType: effectiveMediaType,
      instanceName,
      isPtt,
      caption,
      ptv: Boolean(options?.ptv),
      viewOnce: Boolean(options?.viewOnce)
    });
    if (retryStore.size > 30) {
      const oldestKey = retryStore.keys().next().value;
      if (oldestKey && oldestKey !== pseudoId) retryStore.delete(oldestKey);
    }

    const preferResumable = shouldPreferResumableMediaUpload(file, effectiveMediaType);

    if (options?.retryPseudoId) {
      set((s) => ({
        contacts: s.contacts.map(c => isContactMatchingTarget(c, contactId, resolvedInstanceId || preferredInst) ? {
          ...c,
          messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId || m.retryMediaKey === pseudoId) ? {
            ...m,
            status: 'pending',
            errorMessage: undefined,
            uploadProgress: preferResumable ? 0 : undefined
          } : m)
        } : c)
      }));
    } else {
      const tempUrl = URL.createObjectURL(file);
      state.addMessageLocally(contactId, {
        id: pseudoId,
        pseudoId: pseudoId,
        text: options?.ptv ? '🎥 Vídeo Redondo (PTV)' : finalCaption,
        sender: 'human',
        mediaType: effectiveMediaType,
        mediaUrl: tempUrl,
        status: 'pending',
        uploadProgress: preferResumable ? 0 : undefined,
        timestamp: new Date(),
        ...(options?.ptv ? { payload: { ptv: true } } : {})
      });
    }

    // Pausa a IA imediatamente sempre que o operador envia áudio/imagem/vídeo/documento manual
    autoPauseAiOnOperatorSend(state, contact, contactId);

    // Auto-atribuição do agente quando envia mensagem
    try {
      const currentUserEmail = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
      if (currentUserEmail) {
        const agent = state.agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail.toLowerCase());
        if (agent) {
          const assignedIds = contact.assigned_to ? contact.assigned_to.split(',') : [];
          if (!assignedIds.includes(agent.id)) {
            const newAssigned = [...assignedIds, agent.id].join(',');
            state.updateConversationField(contactId, { assigned_to: newAssigned });
          }
        }
      }
    } catch (e) {
      console.warn('Erro ao auto-atribuir agente:', e);
    }

    const jid = getContactJid(contact);
    const safeMime = resolveSafeMediaMimeType(file, effectiveMediaType);
    const safeFileName = resolveSafeMediaFileName(file, effectiveMediaType);
    let lastReportedProgress = -1;

    const patchOptimisticProgress = (percent: number) => {
      if (percent !== 100 && lastReportedProgress >= 0 && (percent - lastReportedProgress) < 8) {
        return;
      }
      lastReportedProgress = percent;
      set((s) => ({
        contacts: s.contacts.map(c => isContactMatchingTarget(c, contactId, resolvedInstanceId || preferredInst) ? {
          ...c,
          messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId) ? {
            ...m,
            uploadProgress: percent
          } : m)
        } : c)
      }));
    };

    const promoteOptimisticSuccess = ({
      mediaUrl,
      officialMsgId,
      isQueued
    }: { mediaUrl?: string; officialMsgId?: string; isQueued?: boolean }) => {
      retryStore.delete(pseudoId);
      set((s) => ({
        contacts: s.contacts.map(c => isContactMatchingTarget(c, contactId, resolvedInstanceId || preferredInst) ? {
          ...c,
          messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId) ? {
            ...m,
            id: officialMsgId || m.id,
            pseudoId: pseudoId,
            ...(mediaUrl && { mediaUrl }),
            ...(officialMsgId && { whatsapp_id: officialMsgId }),
            uploadProgress: undefined,
            errorMessage: undefined,
            retryMediaKey: undefined,
            status: isQueued ? 'pending' : 'sent'
          } : m)
        } : c)
      }));
    };

    const uploadViaTusAndDispatchUrl = async () => {
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim() || '';
      const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() || '';
      let authToken = anonKey;
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.access_token) {
          authToken = sessionData.session.access_token;
        }
      } catch {}

      const storagePath = `tenant_${state.tenantInfo!.id}/instance_${resolvedInstanceId}/${jid}/${Date.now()}_${safeFileName}`;
      const { publicUrl } = await uploadFileViaTusResumable({
        file,
        storagePath,
        bucketName: 'chat_media',
        supabaseUrl,
        authToken,
        anonKey,
        contentType: safeMime,
        onProgress: ({ percent }) => patchOptimisticProgress(percent)
      });

      const { getInstanceApiUrl } = await import('../services/whatsappEngine');
      const API_URL = getInstanceApiUrl(resolvedInstanceId);
      const apiKey = await getOrFetchApiKey(resolvedInstanceId);

      // Gateway Node via JSON pequeno (< 1KB): jamais sofre abort de upload multipart no celular!
      let urlDispatchData: any = null;
      let urlDispatchErr: any = null;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30000);
      try {
        const res = await fetch(`${API_URL}/api/v1/instances/${resolvedInstanceId}/send-media-url`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-tenant-id': state.tenantInfo!.id,
            'apikey': apiKey
          },
          body: JSON.stringify({
            mediaUrl: publicUrl,
            mimetype: safeMime,
            fileName: safeFileName,
            jid,
            caption: finalCaption,
            messageType: effectiveMediaType,
            ptt: Boolean(isPtt || effectiveMediaType === 'audio'),
            ptv: Boolean(options?.ptv),
            viewOnce: Boolean(options?.viewOnce),
            responseType: 'STANDARD'
          }),
          signal: controller.signal
        });
        urlDispatchData = await res.json().catch(() => ({}));
        if (!res.ok) {
          const urlHttpErr: any = new Error(urlDispatchData.error || `HTTP ${res.status}`);
          urlHttpErr.status = res.status;
          urlHttpErr.code = urlDispatchData.code;
          urlHttpErr.existsOnWhatsApp = urlDispatchData.existsOnWhatsApp;
          throw urlHttpErr;
        }
      } catch (err) {
        urlDispatchErr = err;
      } finally {
        clearTimeout(timer);
      }

      if (isWhatsAppNumberNotRegisteredError(urlDispatchErr) || isWhatsAppNumberNotRegisteredError(urlDispatchData)) {
        const nrErr: any = new Error('Este número não possui conta ativa no WhatsApp.');
        nrErr.status = 422;
        nrErr.code = 'WHATSAPP_NUMBER_NOT_REGISTERED';
        throw nrErr;
      }

      if (urlDispatchData && (urlDispatchData.media_url || urlDispatchData.result?.key?.id)) {
        const mediaMsgId = urlDispatchData.result?.key?.id;
        const isQueued = Boolean(urlDispatchData.queued || String(mediaMsgId || '').startsWith('EDGE_'));
        promoteOptimisticSuccess({
          mediaUrl: urlDispatchData.media_url || publicUrl,
          officialMsgId: mediaMsgId,
          isQueued
        });
        if (mediaMsgId) {
          get().scheduleStatusReconciliation(contactId, mediaMsgId, finalCaption);
        }
        return;
      }

      // Contingência sem perda: arquivo já está no Storage; garante entrega idempotente via tabela wa_outgoing_messages
      const mediaClientMsgId = generateClientMessageId();
      const { error: outboxErr } = await supabase
        .from('wa_outgoing_messages')
        .upsert({
          id: mediaClientMsgId,
          instance_id: resolvedInstanceId,
          tenant_id: state.tenantInfo!.id,
          chat_jid: jid,
          message_type: 'media',
          body: finalCaption || '',
          media_url: publicUrl,
          options: {
            clientMessageId: mediaClientMsgId,
            mimetype: safeMime,
            fileName: safeFileName,
            messageType: effectiveMediaType,
            ptt: Boolean(isPtt || effectiveMediaType === 'audio'),
            ptv: Boolean(options?.ptv),
            viewOnce: Boolean(options?.viewOnce),
            responseType: 'STANDARD'
          },
          status: 'pending',
          priority: 1
        }, { onConflict: 'id', ignoreDuplicates: true });

      if (outboxErr) {
        throw urlDispatchErr || outboxErr || new Error('Falha ao enfileirar mídia para envio.');
      }

      const mockId = `EDGE_${mediaClientMsgId.replace(/-/g, '')}`;
      promoteOptimisticSuccess({
        mediaUrl: publicUrl,
        officialMsgId: mockId,
        isQueued: true
      });
      window.dispatchEvent(new CustomEvent('toast', {
        detail: { message: 'Mídia carregada e enfileirada para entrega prioritária!', type: 'info', duration: 4000 }
      }));
    };

    try {
      // Todos os vídeos e arquivos > 4MB usam upload TUS em chunks de 6MB + /send-media-url
      if (preferResumable) {
        await uploadViaTusAndDispatchUrl();
        return;
      }

      const buildMediaFormData = () => {
        const formData = new FormData();
        formData.append('media', file);
        formData.append('jid', jid);
        formData.append('messageType', effectiveMediaType);
        if (finalCaption) formData.append('caption', finalCaption);
        if (isPtt) formData.append('ptt', 'true');
        if (options?.ptv) formData.append('ptv', 'true');
        if (options?.viewOnce) formData.append('viewOnce', 'true');
        return formData;
      };

      const { getInstanceApiUrl } = await import('../services/whatsappEngine');
      const API_URL = getInstanceApiUrl(resolvedInstanceId);
      const apiKey = await getOrFetchApiKey(resolvedInstanceId);

      const res = await sendMultipartWithRetry({
        url: `${API_URL}/api/v1/instances/${resolvedInstanceId}/send-media`,
        headers: {
          'x-tenant-id': state.tenantInfo.id,
          'apikey': apiKey
        },
        buildFormData: buildMediaFormData,
        timeoutMs: 60000,
        maxRetries: 1,
        retryDelayMs: 600
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 413) {
          throw new Error('Arquivo excedeu o limite máximo suportado pelo servidor (HTTP 413).');
        }
        const mediaHttpErr: any = new Error(data.error || `Erro ao processar mídia no servidor (HTTP ${res.status})`);
        mediaHttpErr.status = res.status;
        mediaHttpErr.code = data.code;
        mediaHttpErr.existsOnWhatsApp = data.existsOnWhatsApp;
        throw mediaHttpErr;
      }

      console.log('[uploadAndSendMedia] Resposta do server:', data);

      if (data.media_url || (data.result?.key?.id)) {
        const officialMediaId = data.result?.key?.id;
        promoteOptimisticSuccess({
          mediaUrl: data.media_url,
          officialMsgId: officialMediaId,
          isQueued: Boolean(data.queued || String(officialMediaId || '').startsWith('EDGE_'))
        });
        if (officialMediaId) {
          get().scheduleStatusReconciliation(contactId, officialMediaId, finalCaption);
        }
      }
    } catch (err: any) {
      if (isWhatsAppNumberNotRegisteredError(err)) {
        const notRegisteredMsg = 'Este número não possui conta ativa no WhatsApp.';
        set((s) => ({
          contacts: s.contacts.map(c => isContactMatchingTarget(c, contactId, resolvedInstanceId || preferredInst) ? {
            ...c,
            messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId) ? {
              ...m,
              status: 'error',
              uploadProgress: undefined,
              errorMessage: notRegisteredMsg,
              metadata: {
                ...(m.metadata || {}),
                error_message: notRegisteredMsg,
                delivery_error_code: 'WHATSAPP_NUMBER_NOT_REGISTERED'
              },
              retryMediaKey: pseudoId
            } : m)
          } : c)
        }));
        window.dispatchEvent(new CustomEvent('toast', { detail: { message: notRegisteredMsg, type: 'error', duration: 7000 } }));
        return;
      }

      let fallbackFailure: any = null;
      const errClassification = classifyUploadFailure(err, { isOffline: isOfflineBrowser() });

      // Se falhou o multipart para arquivo pequeno (ex: <= 4MB) e estamos online, tenta upload resumável TUS + fila!
      if (
        !preferResumable &&
        state.tenantInfo?.id &&
        resolvedInstanceId &&
        err?.message !== 'whatsapp_offline' &&
        errClassification.kind !== 'offline' &&
        errClassification.kind !== 'file_unreadable'
      ) {
        try {
          await uploadViaTusAndDispatchUrl();
          return;
        } catch (fallbackMediaErr) {
          fallbackFailure = fallbackMediaErr;
          console.warn('[uploadAndSendMedia] Fallback TUS + Outbox também falhou:', fallbackMediaErr);
        }
      }

      const finalErr = fallbackFailure || err;
      const finalClassification = classifyUploadFailure(finalErr, { isOffline: isOfflineBrowser() });
      if (finalClassification.logLevel === 'warn') {
        console.warn(
          '[uploadAndSendMedia] Falha de transporte/rede ao enviar mídia:',
          err?.message || err,
          fallbackFailure ? `(Fallback TUS: ${fallbackFailure?.message || fallbackFailure})` : ''
        );
      } else {
        console.error('[uploadAndSendMedia] Falha crítica:', finalErr);
      }

      // Não apaga a bolha de vídeo/mídia da tela: marca como error com ação de reenvio em 1 toque
      const resolvedMediaErrMsg = isWhatsAppNumberNotRegisteredError(finalErr)
        ? 'Este número não possui conta ativa no WhatsApp.'
        : finalClassification.userMessage;
      set((s) => ({
        contacts: s.contacts.map(c => isContactMatchingTarget(c, contactId, resolvedInstanceId || preferredInst) ? {
          ...c,
          messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId) ? {
            ...m,
            status: 'error',
            uploadProgress: undefined,
            errorMessage: resolvedMediaErrMsg,
            metadata: { ...(m.metadata || {}), error_message: resolvedMediaErrMsg },
            retryMediaKey: pseudoId
          } : m)
        } : c)
      }));

      window.dispatchEvent(new CustomEvent('toast', { detail: { message: resolvedMediaErrMsg, type: 'error', duration: 7000 } }));
    }
  },

  retryFailedMediaUpload: async (contactId, retryKey) => {
    const retryStore: Map<string, any> | undefined = (globalThis as any).__chatbootPendingRetryMediaFiles;
    const entry = retryStore?.get(retryKey);
    if (!entry) {
      window.dispatchEvent(new CustomEvent('toast', {
        detail: { message: 'Arquivo original não está mais na memória da sessão. Selecione o vídeo novamente.', type: 'warning', duration: 5000 }
      }));
      return;
    }
    await get().uploadAndSendMedia(
      entry.contactId || contactId,
      entry.file,
      entry.mediaType,
      entry.instanceName,
      entry.isPtt,
      entry.caption,
      { ptv: entry.ptv, viewOnce: entry.viewOnce, retryPseudoId: retryKey }
    );
  },

  forwardMessage: async (targetInput, message, instanceName) => {
    const state = get();
    if (!state.tenantInfo?.id) {
      throw new Error('Sessão da empresa expirada. Recarregue a página e tente novamente.');
    }
    if (!message) {
      throw new Error('Mensagem inválida para encaminhamento.');
    }

    const targetsList = Array.isArray(targetInput) ? targetInput : [targetInput];
    if (targetsList.length === 0) return;

    // Monta assinatura do atendente uma única vez (sem duplicar se a mensagem já contiver)
    let agentSignature = '';
    try {
      const currentUserEmail = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
      if (currentUserEmail) {
        const agent = state.agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail.toLowerCase());
        const useSig = agent ? !!agent.use_signature : localStorage.getItem('current_user_use_signature') === 'true';
        const sigText = (agent ? (agent.signature || '') : (localStorage.getItem('current_user_signature') || '')).trim();
        if (useSig && sigText.length > 0) {
          agentSignature = sigText;
        }
      }
    } catch {}

    const rawText = (message.text || '').trim();
    const withSignature = (baseText: string) => {
      if (!agentSignature) return baseText;
      const prefix = `*${agentSignature}*`;
      if (baseText.startsWith(prefix)) return baseText;
      return baseText ? `${prefix}\n\n${baseText}` : prefix;
    };

    const { getInstanceApiUrl, sendTextMessage } = await import('../services/whatsappEngine');

    let successCount = 0;
    let lastRecipientLabel = '';
    let usedInstanceLabel = '';
    const errors: string[] = [];

    for (const item of targetsList) {
      const isObj = item && typeof item === 'object';
      const targetId = isObj ? String(item.id || item.contactId || '') : String(item || '');
      const explicitSendInst = isObj && item.targetInstanceId && item.targetInstanceId !== 'all' && item.targetInstanceId !== 'default'
        ? String(item.targetInstanceId)
        : null;
      const fallbackActiveInst = (instanceName && instanceName !== 'all' && instanceName !== 'default' ? instanceName : null) ||
        (state.activeChannelFilter && state.activeChannelFilter !== 'all' && state.activeChannelFilter !== 'default' ? state.activeChannelFilter : null) ||
        state.connectedInstanceName ||
        getInstanceIdFromContact(targetId);

      const candidateInstance = explicitSendInst || fallbackActiveInst;
      const resolvedInstanceId = await resolveInstanceUuid(state.tenantInfo.id, candidateInstance);

      if (!resolvedInstanceId) {
        errors.push('Nenhuma caixa de WhatsApp ativa selecionada para enviar.');
        continue;
      }
      if (state.instancesStatus[resolvedInstanceId] === 'offline') {
        set({ modalReason: 'A caixa de WhatsApp selecionada está offline. Reconecte ou selecione outra caixa conectada.' });
        errors.push('Caixa de WhatsApp offline.');
        continue;
      }

      const instMeta = state.rawInstances?.find((ri: any) => ri.id === resolvedInstanceId);
      usedInstanceLabel = instMeta?.display_name || instMeta?.whatsapp_name || instanceCache.getName(resolvedInstanceId) || '';

      // Localiza conversa existente na caixa de envio (se houver) ou usa dados diretos do destinatário
      const existingContactOnSendingBox = findContactByIdAndInstance(state.contacts, targetId, resolvedInstanceId);
      const anyExistingContact = existingContactOnSendingBox || findContactByIdAndInstance(state.contacts, targetId);

      let targetJid = '';
      if (isObj && item.whatsapp_jid && String(item.whatsapp_jid).includes('@')) {
        targetJid = String(item.whatsapp_jid).trim();
      } else if (isObj && item.phone) {
        const cleanDigits = String(item.phone).replace(/\D/g, '');
        if (cleanDigits.length >= 10) {
          const normalizedDigits = (cleanDigits.length === 10 || cleanDigits.length === 11) ? `55${cleanDigits}` : cleanDigits;
          targetJid = `${normalizedDigits}@s.whatsapp.net`;
        }
      }
      if (!targetJid && anyExistingContact) {
        targetJid = getContactJid(anyExistingContact);
      }
      if (!targetJid) {
        errors.push(`Telefone inválido para ${isObj ? (item.name || targetId) : targetId}`);
        continue;
      }

      lastRecipientLabel = (isObj && (item.custom_name || item.name)) ||
        anyExistingContact?.custom_name ||
        anyExistingContact?.name ||
        targetJid.split('@')[0];

      const apiUrl = getInstanceApiUrl(resolvedInstanceId);
      const apiKey = await getOrFetchApiKey(resolvedInstanceId);
      const rawPayload = (message as any).raw_payload;
      const mediaUrl = message.mediaUrl || '';
      const isPublicHttpMedia = /^https?:\/\//i.test(mediaUrl) && !mediaUrl.includes('mmg.whatsapp.net');
      const hasMedia = Boolean(mediaUrl) || ['image', 'video', 'audio', 'document'].includes(String(message.mediaType || ''));

      try {
        if (existingContactOnSendingBox) {
          autoPauseAiOnOperatorSend(state, existingContactOnSendingBox, existingContactOnSendingBox.id);
        }
        if (!hasMedia) {
          const finalText = withSignature(rawText || 'Mensagem encaminhada');
          const res = await sendTextMessage(state.tenantInfo.id, resolvedInstanceId, targetJid, finalText, apiKey);
          const msgWaId = res?.result?.key?.id || res?.key?.id || `FWD_${Date.now()}`;
          const isFwdQueued = Boolean(res?.queued || String(msgWaId || '').startsWith('EDGE_'));
          if (existingContactOnSendingBox) {
            state.addMessageLocally(existingContactOnSendingBox.id, {
              id: msgWaId,
              whatsapp_id: msgWaId,
              text: finalText,
              sender: 'human',
              status: isFwdQueued ? 'pending' : 'sent',
              timestamp: new Date()
            });
          }
          successCount++;
          continue;
        }

        const resolvedMediaType: 'image' | 'video' | 'audio' | 'document' =
          (message.mediaType === 'image' || message.mediaType === 'video' || message.mediaType === 'audio' || message.mediaType === 'document')
            ? message.mediaType
            : 'document';
        const finalCaption = resolvedMediaType === 'audio' ? '' : withSignature(rawText);
        let mediaDelivered = false;
        let deliveredUrl = mediaUrl;
        let deliveredWaId = '';

        // TIER 1: Fast-Path Direto no Servidor via URL pública (Supabase Storage / CDN pública) — Zero re-upload pelo navegador!
        if (isPublicHttpMedia) {
          try {
            let guessedMime = 'application/octet-stream';
            if (resolvedMediaType === 'image') guessedMime = mediaUrl.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
            else if (resolvedMediaType === 'video') guessedMime = 'video/mp4';
            else if (resolvedMediaType === 'audio') guessedMime = 'audio/ogg';
            else if (resolvedMediaType === 'document') guessedMime = mediaUrl.toLowerCase().includes('.pdf') ? 'application/pdf' : 'application/octet-stream';

            const urlCtrl = new AbortController();
            const urlTimer = setTimeout(() => urlCtrl.abort(), 20000);
            const urlRes = await fetch(`${apiUrl}/api/v1/instances/${resolvedInstanceId}/send-media-url`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-tenant-id': state.tenantInfo.id,
                'apikey': apiKey
              },
              body: JSON.stringify({
                jid: targetJid,
                messageType: resolvedMediaType,
                mimetype: guessedMime,
                caption: finalCaption,
                mediaUrl,
                fileName: `encaminhado_${Date.now()}`,
                ptt: resolvedMediaType === 'audio',
                responseType: 'STANDARD'
              }),
              signal: urlCtrl.signal
            }).finally(() => clearTimeout(urlTimer));

            const urlJson = await urlRes.json().catch(() => ({}));
            if (urlRes.ok && (urlJson.ok || urlJson.result?.key?.id)) {
              mediaDelivered = true;
              deliveredUrl = urlJson.media_url || mediaUrl;
              deliveredWaId = urlJson.result?.key?.id || `FWDURL_${Date.now()}`;
            }
          } catch (tier1Err) {
            console.warn('[forwardMessage] Tier 1 (send-media-url) oscilou, tentando Tier 2 (Blob upload):', tier1Err);
          }
        }

        // TIER 2: Download do Blob no navegador + Upload Multipart para /send-media
        if (!mediaDelivered && mediaUrl) {
          try {
            const blobRes = await fetch(mediaUrl);
            if (blobRes.ok) {
              const blob = await blobRes.blob();
              const mime = blob.type || (resolvedMediaType === 'image' ? 'image/jpeg' : resolvedMediaType === 'video' ? 'video/mp4' : resolvedMediaType === 'audio' ? 'audio/ogg' : 'application/pdf');
              let ext = (mime.split('/')[1] || 'bin').split(';')[0];
              if (ext === 'jpeg') ext = 'jpg';
              const file = new File([blob], `encaminhado_${Date.now()}.${ext}`, { type: mime });

              const formData = new FormData();
              formData.append('media', file);
              formData.append('jid', targetJid);
              formData.append('messageType', resolvedMediaType);
              if (finalCaption) formData.append('caption', finalCaption);
              if (resolvedMediaType === 'audio') formData.append('ptt', 'true');

              const upRes = await fetch(`${apiUrl}/api/v1/instances/${resolvedInstanceId}/send-media`, {
                method: 'POST',
                headers: {
                  'x-tenant-id': state.tenantInfo.id,
                  'apikey': apiKey
                },
                body: formData
              });
              const upJson = await upRes.json().catch(() => ({}));
              if (upRes.ok && (upJson.ok || upJson.result?.key?.id)) {
                mediaDelivered = true;
                deliveredUrl = upJson.media_url || mediaUrl;
                deliveredWaId = upJson.result?.key?.id || `FWDBLOB_${Date.now()}`;
              }
            }
          } catch (tier2Err) {
            console.warn('[forwardMessage] Tier 2 (send-media multipart) oscilou, tentando Tier 3:', tier2Err);
          }
        }

        // TIER 3: Encaminhamento Nativo Baileys via raw_payload (para mídias antigas sem media_url no Storage)
        if (!mediaDelivered && rawPayload && rawPayload.message) {
          try {
            const invRes = await fetch(`${apiUrl}/api/v1/instances/${resolvedInstanceId}/invoke`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-tenant-id': state.tenantInfo.id,
                'apikey': apiKey
              },
              body: JSON.stringify({
                method: 'sendMessage',
                args: [targetJid, { forward: rawPayload }]
              })
            });
            const invJson = await invRes.json().catch(() => ({}));
            if (invRes.ok && (invJson.ok || invJson.result?.key?.id)) {
              mediaDelivered = true;
              deliveredWaId = invJson.result?.key?.id || `FWDRAW_${Date.now()}`;
            }
          } catch (tier3Err) {
            console.warn('[forwardMessage] Tier 3 (native raw forward) falhou:', tier3Err);
          }
        }

        // TIER 4: Contingência Direta Idempotente no Outbox (wa_outgoing_messages) caso o motor HTTP esteja reiniciando
        if (!mediaDelivered && isPublicHttpMedia) {
          const fwdClientMsgId = generateClientMessageId();
          const { error: outboxErr } = await supabase
            .from('wa_outgoing_messages')
            .upsert({
              id: fwdClientMsgId,
              tenant_id: state.tenantInfo.id,
              instance_id: resolvedInstanceId,
              chat_jid: targetJid,
              message_type: 'media',
              body: finalCaption,
              media_url: mediaUrl,
              options: {
                clientMessageId: fwdClientMsgId,
                messageType: resolvedMediaType,
                ptt: resolvedMediaType === 'audio',
                responseType: 'STANDARD'
              },
              status: 'pending',
              priority: 1
            }, { onConflict: 'id', ignoreDuplicates: true });

          if (!outboxErr) {
            mediaDelivered = true;
            deliveredWaId = `EDGE_${fwdClientMsgId.replace(/-/g, '')}`;
          }
        }

        if (!mediaDelivered) {
          throw new Error('Não foi possível encaminhar esta mídia. Verifique se o arquivo ainda está disponível.');
        }

        if (existingContactOnSendingBox) {
          const isFwdMediaQueued = String(deliveredWaId || '').startsWith('EDGE_');
          state.addMessageLocally(existingContactOnSendingBox.id, {
            id: deliveredWaId || `FWD_${Date.now()}`,
            whatsapp_id: deliveredWaId || undefined,
            text: finalCaption,
            sender: 'human',
            mediaType: resolvedMediaType,
            mediaUrl: deliveredUrl,
            status: isFwdMediaQueued ? 'pending' : 'sent',
            timestamp: new Date()
          });
        }
        successCount++;
      } catch (err: any) {
        console.warn('[forwardMessage] Erro ao encaminhar para', targetJid, err);
        errors.push(err?.message || 'Falha no envio');
      }
    }

    if (successCount > 0) {
      const boxSuffix = usedInstanceLabel ? ` via ${usedInstanceLabel}` : '';
      const msgToast = successCount === 1
        ? `Mensagem encaminhada para ${lastRecipientLabel}${boxSuffix}!`
        : `Mensagem encaminhada para ${successCount} contatos${boxSuffix}!`;
      window.dispatchEvent(new CustomEvent('toast', {
        detail: { message: msgToast, type: 'success', duration: 4000 }
      }));
    }

    if (successCount === 0 && errors.length > 0) {
      const errText = errors[0];
      window.dispatchEvent(new CustomEvent('toast', {
        detail: { message: `Falha ao encaminhar: ${errText}`, type: 'error', duration: 5000 }
      }));
      throw new Error(errText);
    }
  },

  sendMediaFromUrl: async (contactId, mediaUrl, mediaType, instanceName, caption, fileName, responseType, isPtt) => {
    const state = get();
    const preferredInst = getInstanceIdFromContact(contactId) || instanceName || state.activeChannelFilter;
    const contact = findContactByIdAndInstance(state.contacts, contactId, preferredInst);
    if (!contact || !state.tenantInfo) return;

    const effectiveIsPtt = Boolean(
      isPtt ?? (mediaType === 'audio' && /\bptt\b|scheduled_ptt/i.test(`${fileName || ''} ${mediaUrl || ''}`))
    );

    // Injeção Mágica de Assinatura Síncrona na mídia para evitar atrasos na UI (exceto em notas de voz PTT)
    let finalCaption = effectiveIsPtt ? '' : (caption?.trim() ? caption.trim() : '');

    if (!effectiveIsPtt) {
      try {
        const currentUserEmail = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
        if (currentUserEmail) {
          let agent = state.agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail.toLowerCase());
          let useSignature = false;
          let signature = '';

          if (agent) {
            useSignature = !!agent.use_signature;
            signature = agent.signature || '';
          } else {
            // Fallback síncrono do cache no localStorage
            useSignature = localStorage.getItem('current_user_use_signature') === 'true';
            signature = localStorage.getItem('current_user_signature') || '';
          }

          if (useSignature && signature.trim().length > 0) {
            finalCaption = finalCaption ? `*${signature}*\n\n${finalCaption}` : `*${signature}*`;
          }

          // Se o agente não está mapeado no cache local de forma alguma,
          // disparamos uma query em background para popular o localStorage para futuros envios.
          if (!agent && !signature && state.tenantInfo) {
            supabase.from('tenant_users')
              .select('use_signature, signature')
              .eq('email', currentUserEmail)
              .eq('tenant_id', state.tenantInfo.id)
              .limit(1)
              .maybeSingle()
              .then(({ data: agentData }) => {
                if (agentData) {
                  localStorage.setItem('current_user_signature', agentData.signature || '');
                  localStorage.setItem('current_user_use_signature', String(!!agentData.use_signature));
                }
              })
              .catch(e => console.warn('[sendMediaFromUrl] Falha ao recuperar assinatura em background:', e));
          }
        }
      } catch (e) {
        console.warn("Erro ao injetar assinatura síncrona na midia por URL:", e);
      }
    }

    // 1) Otimistic render - Criamos a bolha de mensagem simulando carregamento
    const pseudoId = 'optimistic-media-' + Math.random().toString();
    const isLocalUrl = mediaUrl.startsWith('blob:') || mediaUrl.startsWith('data:');

    state.addMessageLocally(contactId, {
      id: pseudoId,
      pseudoId: pseudoId,
      text: finalCaption,
      sender: 'human',
      mediaType: mediaType,
      mediaUrl: mediaUrl, // Always keep the mediaUrl so it renders the video properly
      status: 'pending',
      timestamp: new Date()
    });

    // Pausa a IA imediatamente sempre que o operador envia mensagem manual (preservando pausa definitiva se já ativa)
    autoPauseAiOnOperatorSend(state, contact, contactId);

    // Auto-atribuição do agente quando envia mensagem
    try {
      const currentUserEmail = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
      if (currentUserEmail) {
        const agent = state.agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail.toLowerCase());
        if (agent) {
          const assignedIds = contact.assigned_to ? contact.assigned_to.split(',') : [];
          if (!assignedIds.includes(agent.id)) {
            const newAssigned = [...assignedIds, agent.id].join(',');
            state.updateConversationField(contactId, { assigned_to: newAssigned });
          }
        }
      }
    } catch (e) {
      console.warn('Erro ao auto-atribuir agente:', e);
    }

    try {
      // RESOLUÇÃO DE FALHA GRAVE DE SEGURANÇA: Extrai com 100% de segurança a instância vinculada ao contato e à caixa ativa
      const { finalTargetInstance } = resolveStrictOutboundInstance(
        contactId,
        instanceName,
        state.activeChannelFilter,
        contact,
        state.connectedInstanceName
      );
      const resolvedInstanceId = await resolveInstanceUuid(state.tenantInfo.id, finalTargetInstance);

      if (!resolvedInstanceId || state.instancesStatus[resolvedInstanceId] === 'offline') {
        set({ modalReason: 'A instância do WhatsApp está offline. Por favor, reconecte para enviar mídias.' });
        throw new Error('whatsapp_offline');
      }

      const jid = getContactJid(contact);
      const { getInstanceApiUrl } = await import('../services/whatsappEngine');
      const API_URL = getInstanceApiUrl(resolvedInstanceId);
      const apiKey = await getOrFetchApiKey(resolvedInstanceId);

      let mimetype = 'application/octet-stream';
      if (mediaType === 'video') mimetype = 'video/mp4';
      else if (mediaType === 'image') mimetype = 'image/jpeg';
      else if (mediaType === 'audio') {
        const lowerRef = `${fileName || ''} ${mediaUrl || ''}`.toLowerCase();
        if (lowerRef.includes('.mp3')) mimetype = 'audio/mpeg';
        else if (lowerRef.includes('.wav')) mimetype = 'audio/wav';
        else if (lowerRef.includes('.m4a') || lowerRef.includes('.mp4')) mimetype = 'audio/mp4';
        else if (lowerRef.includes('.aac')) mimetype = 'audio/aac';
        else mimetype = 'audio/ogg; codecs=opus';
      }
      else if (mediaType === 'document') mimetype = 'application/pdf';

      // Preserva o nome do arquivo original se enviado, higienizando-o de caracteres especiais
      const cleanFileName = fileName
        ? fileName.replace(/[^a-zA-Z0-9.\-_]/g, '_')
        : `canned_media_${Date.now()}`;

      console.log(`[sendMediaFromUrl] Disparando webhook para URL: ${mediaUrl} com nome: ${cleanFileName}, ptt: ${effectiveIsPtt} e responseType: ${responseType || 'STANDARD'}`);

      let data: any = null;
      let mediaError: any = null;
      const controller = new AbortController();
      const mediaTimeout = setTimeout(() => controller.abort(), 20000);

      try {
        const res = await fetch(`${API_URL}/api/v1/instances/${resolvedInstanceId}/send-media-url`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-tenant-id': state.tenantInfo.id,
            'apikey': apiKey
          },
          body: JSON.stringify({
            jid: jid,
            messageType: mediaType,
            mimetype: mimetype,
            caption: finalCaption,
            mediaUrl: mediaUrl,
            fileName: cleanFileName,
            ptt: effectiveIsPtt,
            responseType: responseType || 'STANDARD'
          }),
          signal: controller.signal
        });
        clearTimeout(mediaTimeout);

        data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const urlMediaErr: any = new Error(data.error || `Erro ao processar mídia via URL no motor (HTTP ${res.status})`);
          urlMediaErr.status = res.status;
          urlMediaErr.code = data.code;
          urlMediaErr.existsOnWhatsApp = data.existsOnWhatsApp;
          throw urlMediaErr;
        }
      } catch (fErr: any) {
        clearTimeout(mediaTimeout);
        mediaError = fErr;
      }

      if (isWhatsAppNumberNotRegisteredError(mediaError) || isWhatsAppNumberNotRegisteredError(data)) {
        const notRegisteredMsg = 'Este número não possui conta ativa no WhatsApp.';
        set((s) => ({
          contacts: s.contacts.map(c => isContactMatchingTarget(c, contactId, resolvedInstanceId || preferredInst) ? {
            ...c,
            messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId) ? {
              ...m,
              status: 'error',
              errorMessage: notRegisteredMsg,
              metadata: {
                ...(m.metadata || {}),
                error_message: notRegisteredMsg,
                delivery_error_code: 'WHATSAPP_NUMBER_NOT_REGISTERED'
              }
            } : m)
          } : c)
        }));
        window.dispatchEvent(new CustomEvent('toast', {
          detail: { message: notRegisteredMsg, type: 'error', duration: 7000 }
        }));
        return;
      }

      if (data && (data.media_url || (data.result?.key?.id))) {
        const officialMsgId = data.result?.key?.id;
        const isQueued = Boolean(data.queued || String(officialMsgId || '').startsWith('EDGE_'));
        set((s) => ({
          contacts: s.contacts.map(c => isContactMatchingTarget(c, contactId, resolvedInstanceId || preferredInst) ? {
            ...c,
            messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId || (officialMsgId && m.whatsapp_id === officialMsgId)) ? {
              ...m,
              id: m.id.startsWith('optimistic-') && officialMsgId ? officialMsgId : m.id,
              pseudoId: pseudoId,
              ...(data.media_url && { mediaUrl: data.media_url }),
              ...(officialMsgId && { whatsapp_id: officialMsgId }),
              status: isQueued ? 'pending' : 'sent'
            } : m)
          } : c)
        }));
        if (officialMsgId) {
          get().scheduleStatusReconciliation(contactId, officialMsgId, finalCaption);
        }
        return;
      }

      // Fallback idempotente para Outbox Queue do Supabase para mídias públicas
      if (mediaError && mediaUrl && !mediaUrl.startsWith('blob:') && !mediaUrl.startsWith('data:')) {
        console.warn('[sendMediaFromUrl] Gateway de mídia lento/inacessível. Salvando mídia na outbox queue...');
        try {
          const urlMediaClientMsgId = generateClientMessageId();
          const { error: outboxErr } = await supabase
            .from('wa_outgoing_messages')
            .upsert({
              id: urlMediaClientMsgId,
              tenant_id: state.tenantInfo.id,
              instance_id: resolvedInstanceId,
              chat_jid: jid,
              message_type: 'media',
              body: finalCaption,
              media_url: mediaUrl,
              options: {
                clientMessageId: urlMediaClientMsgId,
                messageType: mediaType,
                mimetype,
                fileName: cleanFileName,
                ptt: effectiveIsPtt
              },
              status: 'pending',
              priority: 1
            }, { onConflict: 'id', ignoreDuplicates: true });

          if (!outboxErr) {
            const mockId = `EDGE_${urlMediaClientMsgId.replace(/-/g, '')}`;
            set((s) => ({
              contacts: s.contacts.map(c => isContactMatchingTarget(c, contactId, resolvedInstanceId || preferredInst) ? {
                ...c,
                messages: c.messages.map(m => (m.id === pseudoId || m.pseudoId === pseudoId) ? {
                  ...m,
                  id: mockId,
                  whatsapp_id: mockId,
                  mediaUrl: mediaUrl,
                  status: 'pending'
                } : m)
              } : c)
            }));
            window.dispatchEvent(new CustomEvent('toast', {
              detail: { message: 'Mídia salva na fila de envio do banco com sucesso.', type: 'info', duration: 5000 }
            }));
            return;
          }
        } catch (eFallback) {}
      }

      if (mediaError) throw mediaError;

    } catch (err: any) {
      console.error('[sendMediaFromUrl] Falha:', err);

      // Reverter mídia otimista
      state.removeMessageLocally(contactId, pseudoId);

      if (err.message === 'whatsapp_offline') {
        throw err;
      }

      window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Falha ao enviar mídia: ' + err.message, type: 'error' } }));
      throw err;
    }
  },

  fetchContactPicture: async (contactId, jid, instanceName) => {
    const cleanJid = typeof jid === 'string' ? jid.trim() : '';
    if (!cleanJid) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const state = get();
    const now = Date.now();
    const lastFetch = state.pictureFetchLocks[contactId];

    // Bloqueia e impede um novo fetch se tiver ocorrido nos últimos 60 minutos (3600000ms)
    // Isso evita o loop infinito de tentar puxar um avatar que realmente não existe ou a engine não conseguiu
    if (lastFetch && (now - lastFetch) < 3600000) {
      console.debug(`[Anti-Spam/Loop] Fetch picture para ${cleanJid} (${contactId}) ignorado. Último sync foi há menos de 1h.`);
      return;
    }

    if (!state.tenantInfo) return;
    const resolvedInstanceId = await resolveInstanceUuid(state.tenantInfo.id, instanceName);

    if (!resolvedInstanceId || !state.instancesStatus[resolvedInstanceId] || (state.instancesStatus[resolvedInstanceId] !== 'connected' && state.instancesStatus[resolvedInstanceId] !== 'connected_local')) {
      return; // Previne requisições 400 previsiveis caso o socket esteja offline
    }

    // Cache negativo em memória por 30 minutos (instanceId:jid) para contatos sem foto pública ou privacidade restrita
    if (globalProfilePictureNegativeCache.isCachedEmpty(resolvedInstanceId, cleanJid, Date.now())) {
      return;
    }

    const picCacheKey = buildProfilePictureCacheKey(resolvedInstanceId, cleanJid);
    if (inFlightProfilePictureKeys.has(picCacheKey)) {
      return;
    }

    // Atualiza o lock provisoriamente
    set((s) => ({ pictureFetchLocks: { ...s.pictureFetchLocks, [contactId]: now } }));
    inFlightProfilePictureKeys.add(picCacheKey);

    const maxRetries = 2;
    let success = false;
    let isNetworkError = false;

    try {
      for (let attempt = 0; attempt < maxRetries; attempt++) {
        let timeoutId: any = null;
        try {
          const apiKey = await getOrFetchApiKey(resolvedInstanceId);
          const { getInstanceApiUrl } = await import('../services/whatsappEngine');
          const API_URL = getInstanceApiUrl(resolvedInstanceId);

          const controller = new AbortController();
          timeoutId = setTimeout(() => controller.abort(), 8000);

          const res = await fetch(`${API_URL}/api/v1/instances/${resolvedInstanceId}/invoke`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-tenant-id': state.tenantInfo.id, 'apikey': apiKey },
            body: JSON.stringify({ method: 'profilePictureUrl', args: [cleanJid, 'image'] }),
            signal: controller.signal
          });
          clearTimeout(timeoutId);

          if (!res.ok) {
            if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
              globalProfilePictureNegativeCache.markEmpty(resolvedInstanceId, cleanJid, Date.now());
              success = true;
              isNetworkError = false;
              break;
            }
            throw new Error(`HTTP ${res.status}: ${res.statusText}`);
          }

          const data = await res.json();
          if (data?.ok && typeof data.result === 'string' && data.result.trim().length > 0) {
            globalProfilePictureNegativeCache.clear(resolvedInstanceId, cleanJid);
            const baileysUrl = data.result.trim();
            let finalUrl = baileysUrl;

            try {
              // Tenta baixar a imagem diretamente para contornar expirações futuras (WhatsApp CDN expiry)
              const imgRes = await fetch(baileysUrl);
              if (imgRes.ok) {
                const blob = await imgRes.blob();
                const fileName = `avatars/${state.tenantInfo.id}/${contactId}-${Date.now()}.jpg`;

                const { data: uploadData, error: uploadError } = await supabase.storage
                  .from('chat_media')
                  .upload(fileName, blob, { upsert: true, contentType: blob.type || 'image/jpeg' });

                if (!uploadError && uploadData) {
                  const { data: publicUrlData } = supabase.storage.from('chat_media').getPublicUrl(fileName);
                  finalUrl = publicUrlData.publicUrl;
                } else {
                  console.warn("[fetchContactPicture] Erro no upload para o Supabase Storage:", uploadError);
                }
              }
            } catch (dlErr) {
              console.debug("[fetchContactPicture] Falha ao baixar a imagem CDN (possível CORS ou expiração). Usando URL original Baileys.", dlErr);
            }

            await supabase.from('contacts').update({ profile_picture_url: finalUrl }).eq('id', getRealContactId(contactId));
            set((s) => ({
              contacts: s.contacts.map(c => c.id === contactId ? { ...c, avatar: finalUrl } : c)
            }));
          } else {
            // Contato sem foto de perfil pública ou privacidade restrita: armazena no cache negativo por 30 minutos
            globalProfilePictureNegativeCache.markEmpty(resolvedInstanceId, cleanJid, Date.now());
          }
          success = true;
          isNetworkError = false;
          break; // Sucesso na requisição à engine
        } catch (err: any) {
          if (timeoutId) clearTimeout(timeoutId);
          const isAbort = err?.name === 'AbortError';
          const isFetchFail = err?.name === 'TypeError' || (err?.message && err.message.includes('Failed to fetch'));

          if (isAbort) {
            // Contato sem resposta de avatar dentro de 8s: registra no cache negativo por 30m sem martelar novas tentativas
            globalProfilePictureNegativeCache.markEmpty(resolvedInstanceId, cleanJid, Date.now());
            isNetworkError = false;
            console.debug(`[fetchContactPicture] Requisição para ${cleanJid} cancelada por timeout de 8s (cache negativo 30m aplicado).`);
            break;
          }

          isNetworkError = isFetchFail;

          if (attempt < maxRetries - 1 && isFetchFail) {
            const backoffDelay = 800 * Math.pow(2, attempt);
            console.debug(`[fetchContactPicture] Instabilidade de rede ao obter avatar de ${cleanJid} (tentativa ${attempt + 1}/${maxRetries}). Retentando em ${backoffDelay}ms...`);
            await new Promise(r => setTimeout(r, backoffDelay));
          } else if (isFetchFail) {
            console.info(`[fetchContactPicture] Servidor temporariamente inacessível para avatar de ${cleanJid} após ${attempt + 1} tentativas (rede instável). Fallback ativo.`);
          } else {
            globalProfilePictureNegativeCache.markEmpty(resolvedInstanceId, cleanJid, Date.now());
            console.debug(`[fetchContactPicture] Retorno sem avatar para ${cleanJid}:`, err?.message || err);
          }
        }
      }
    } finally {
      inFlightProfilePictureKeys.delete(picCacheKey);
    }

    // Se falhou por erro de rede transitória, reduz o lock para 3 minutos em vez de 60 minutos
    if (!success && isNetworkError) {
      set((s) => ({
        pictureFetchLocks: {
          ...s.pictureFetchLocks,
          // Permite tentar novamente após 3 minutos (3600000 - 180000 = 3420000)
          [contactId]: now - 3420000
        }
      }));
    }
  },

  setBotStatus: async (contactId, status) => {
    const prevSnapshot = get().contacts.find((c) => c.id === contactId);
    // Atualiza otimista
    set((state) => ({
      contacts: state.contacts.map((c) => c.id === contactId ? { ...c, bot_status: status, ai_paused: status === 'paused' } : c)
    }));

    try {
      const realContactId = getRealContactId(contactId);
      const instId = getInstanceIdFromContact(contactId);
      const tenant = get().tenantInfo;
      const resolvedInstId = tenant ? await resolveInstanceUuid(tenant.id, instId) : null;
      const effectiveInstUuid = resolveValidMessageInstanceUuid({
        cachedUuid: resolvedInstId,
        instId,
        contactInstanceId: prevSnapshot?.instance_id
      });
      const isSharedAcrossInstances = await isContactSharedInStoreOrDb(
        tenant?.id,
        realContactId,
        effectiveInstUuid,
        get().contacts
      );
      const syncPlan = resolveSharedContactBotStatusSync({
        aiPaused: status === 'paused',
        aiPausedUntil: null,
        isSharedAcrossInstances,
        prevBotStatus: prevSnapshot?.bot_status,
        prevBotPausedUntil: prevSnapshot?.bot_paused_until
      });
      if (syncPlan.shouldUpdateContact && syncPlan.botStatusPayload) {
        await supabase.from('contacts').update({ bot_status: syncPlan.botStatusPayload.bot_status }).eq('id', realContactId);
      }
      if (tenant) {
        let query = supabase.from('conversations').select('id').eq('contact_id', realContactId).eq('tenant_id', tenant.id);
        if (resolvedInstId) query = query.eq('instance_id', resolvedInstId);
        const { data: conv } = await query.order('last_message_at', { ascending: false }).limit(1).single();
        if (conv) {
          await supabase.from('conversations').update({ ai_paused: status === 'paused' }).eq('id', conv.id);
        }
      }
    } catch (e) {
      console.error('Erro ao sincronizar ai_paused na conversa pelo setBotStatus:', e);
    }
  },

  removeMessageLocally: (contactId, messageId) => {
    const rawTargetId = contactId ? getRealContactId(contactId) : null;
    const targetInstance = contactId && contactId.includes('_') ? contactId.split('_')[1] : null;

    set((state) => ({
      contacts: state.contacts.map((c) => {
        const isMatch = c.id === contactId ||
          Boolean(c.conv_id && c.conv_id === contactId) ||
          Boolean(rawTargetId && getRealContactId(c.id) === rawTargetId && (!targetInstance || targetInstance === 'default' || c.instance_id === targetInstance));

        if (isMatch) {
          return {
            ...c,
            messages: (c.messages || []).filter(m => m.id !== messageId && m.whatsapp_id !== messageId)
          };
        }
        return c;
      })
    }));
  },

  updateMessageStatusLocally: (identifier, newStatus, newWhatsappId, errorMessage) => {
    if (!newStatus) return;
    const normalizedTargetText = identifier.text ? normalizeMessageTextForComparison(identifier.text) : '';
    const incomingErrorMessage = typeof errorMessage === 'string' && errorMessage.trim()
      ? errorMessage.trim()
      : undefined;

    set((state) => {
      let anyChanged = false;
      const updatedContacts = state.contacts.map((c) => {
        if (!c.messages || c.messages.length === 0) return c;

        let contactChanged = false;
        const newMsgs = c.messages.map((m) => {
          let isMatch = false;

          // 1. Match direto por whatsapp_id
          if (identifier.whatsapp_id && (m.whatsapp_id === identifier.whatsapp_id || m.id === identifier.whatsapp_id)) {
            isMatch = true;
          }
          // 2. Match direto por id do banco
          else if (identifier.id && m.id === identifier.id) {
            isMatch = true;
          }
          // 3. Match direto por mock_id (EDGE_...)
          else if (identifier.mock_id && (m.id === identifier.mock_id || m.whatsapp_id === identifier.mock_id || m.pseudoId === identifier.mock_id)) {
            isMatch = true;
          }
          // 4. Match por texto se a mensagem local estiver pendente/otimista/EDGE_
          else if (normalizedTargetText && (m.status === 'pending' || String(m.id).startsWith('optimistic-') || String(m.id).startsWith('EDGE_'))) {
            const mNorm = normalizeMessageTextForComparison(m.text);
            if (mNorm && mNorm === normalizedTargetText) {
              isMatch = true;
            }
          }

          if (isMatch) {
            // Evita regressão de status (ex: não regredir de read/delivered para SERVER_ACK/sent ou error)
            const finalStatus = pickHigherMessageStatus(m.status, newStatus) || m.status;
            const resolvedId = (!isValidUuid(m.id) && isValidUuid(identifier.id))
              ? identifier.id!
              : ((String(m.id).startsWith('optimistic-') || String(m.id).startsWith('EDGE_')) && (newWhatsappId || identifier.whatsapp_id) 
                ? (newWhatsappId || identifier.whatsapp_id) 
                : m.id);
            const resolvedWhatsappId = newWhatsappId || identifier.whatsapp_id || m.whatsapp_id;

            const isFinalError = finalStatus === 'error' || finalStatus === 'failed';
            const wasError = m.status === 'error' || m.status === 'failed';
            const resolvedErrorMsg = isFinalError
              ? (incomingErrorMessage || m.errorMessage)
              : (wasError ? undefined : m.errorMessage);
            const nextMetadata = isFinalError && resolvedErrorMsg
              ? { ...(m.metadata || {}), error_message: resolvedErrorMsg }
              : m.metadata;

            if (
              m.status !== finalStatus ||
              m.id !== resolvedId ||
              m.whatsapp_id !== resolvedWhatsappId ||
              m.errorMessage !== resolvedErrorMsg
            ) {
              contactChanged = true;
              anyChanged = true;
              return {
                ...m,
                id: resolvedId,
                whatsapp_id: resolvedWhatsappId,
                status: finalStatus,
                errorMessage: resolvedErrorMsg,
                ...(nextMetadata ? { metadata: nextMetadata } : {})
              };
            }
          }
          return m;
        });

        if (contactChanged) {
          return { ...c, messages: newMsgs };
        }
        return c;
      });

      return anyChanged ? { contacts: updatedContacts } : state;
    });
  },

  updateMessageLocally: (identifier, updates) => {
    if (!identifier || !updates) return;
    set((state) => {
      let anyChanged = false;
      const updatedContacts = state.contacts.map((c) => {
        if (!c.messages || c.messages.length === 0) return c;

        let contactChanged = false;
        const newMsgs = c.messages.map((m) => {
          let isMatch = false;
          if (identifier.whatsapp_id && (m.whatsapp_id === identifier.whatsapp_id || m.id === identifier.whatsapp_id)) {
            isMatch = true;
          } else if (identifier.id && (m.id === identifier.id || m.whatsapp_id === identifier.id)) {
            isMatch = true;
          } else if (identifier.mock_id && (m.id === identifier.mock_id || m.whatsapp_id === identifier.mock_id || m.pseudoId === identifier.mock_id)) {
            isMatch = true;
          }

          if (isMatch) {
            contactChanged = true;
            anyChanged = true;
            const safeStatus = updates.status !== undefined
              ? (pickHigherMessageStatus(m.status, updates.status) || m.status)
              : m.status;
            const isSafeError = safeStatus === 'error' || safeStatus === 'failed';
            const candidateErrorMsg =
              updates.errorMessage ||
              updates.metadata?.error_message ||
              updates.payload?.error_message ||
              updates.payload?.metadata?.error_message;
            const resolvedErrorMessage = isSafeError
              ? (candidateErrorMsg || m.errorMessage)
              : ((m.status === 'error' || m.status === 'failed') ? undefined : m.errorMessage);
            const resolvedMetadata = (updates.metadata || (isSafeError && resolvedErrorMessage))
              ? {
                  ...(m.metadata || {}),
                  ...(updates.metadata || {}),
                  ...(isSafeError && resolvedErrorMessage ? { error_message: resolvedErrorMessage } : {})
                }
              : m.metadata;

            return {
              ...m,
              ...updates,
              status: safeStatus,
              errorMessage: resolvedErrorMessage,
              ...(resolvedMetadata ? { metadata: resolvedMetadata } : {}),
              id: updates.id || (!isValidUuid(m.id) && isValidUuid(identifier.id) ? identifier.id! : m.id),
              whatsapp_id: updates.whatsapp_id || m.whatsapp_id || identifier.whatsapp_id,
              mediaUrl: updates.mediaUrl !== undefined ? updates.mediaUrl : m.mediaUrl,
              mediaMetadata: updates.mediaMetadata ? { ...(m.mediaMetadata || {}), ...updates.mediaMetadata } : m.mediaMetadata
            };
          }
          return m;
        });

        if (contactChanged) {
          return { ...c, messages: newMsgs };
        }
        return c;
      });

      return anyChanged ? { contacts: updatedContacts } : state;
    });
  },

  scheduleStatusReconciliation: (contactId, waId, text) => {
    [2500, 6000].forEach((delay) => {
      setTimeout(async () => {
        try {
          const currentState = get();
          const preferredInst = getInstanceIdFromContact(contactId) || currentState.activeChannelFilter;
          const contact = findContactByIdAndInstance(currentState.contacts, contactId, preferredInst);
          if (!contact) return;

          const msg = contact.messages?.find(m => 
            (waId && (m.whatsapp_id === waId || m.id === waId)) ||
            (m.status === 'pending' && normalizeMessageTextForComparison(m.text) === normalizeMessageTextForComparison(text))
          );

          if (msg && shouldReconcileMessageStatus(msg.status)) {
            const cleanText = (text || '').trim();
            let query = supabase.from('messages').select('id, whatsapp_message_id, status, raw_payload');
            if (waId && !waId.startsWith('EDGE_')) {
              query = isValidUuid(msg.id)
                ? query.or(`whatsapp_message_id.eq.${waId},id.eq.${msg.id}`)
                : query.eq('whatsapp_message_id', waId);
            } else if (contact.conv_id) {
              query = query.eq('conversation_id', contact.conv_id).order('timestamp', { ascending: false }).limit(5);
            }

            const { data: dbMsgs } = await query;
            if (dbMsgs && dbMsgs.length > 0) {
              const matched = dbMsgs.find(dm => 
                (waId && dm.whatsapp_message_id === waId) || 
                (dm.id === msg.id) ||
                (waId && waId.startsWith('EDGE_') && dm.status !== 'pending')
              );
              if (matched && matched.status && matched.status !== msg.status) {
                const reconciledErrorMsg =
                  matched.raw_payload?.error_message ||
                  matched.raw_payload?.metadata?.error_message ||
                  undefined;
                get().updateMessageStatusLocally(
                  { whatsapp_id: matched.whatsapp_message_id, id: matched.id, mock_id: waId, text: cleanText },
                  matched.status,
                  matched.whatsapp_message_id,
                  reconciledErrorMsg
                );
              }
            }
          }
        } catch (e) {
          // Silencioso em caso de oscilação transitória
        }
      }, delay);
    });
  },

  addMessageLocally: (contactId, msg, options) => {
    if (options?.isIgnored) msg.isIgnored = true;
    if (options?.isIgnoredSilent) msg.isIgnoredSilent = true;

    const rawTargetId = contactId ? getRealContactId(contactId) : null;
    const targetInstance = contactId && contactId.includes('_') ? contactId.split('_')[1] : null;

    // 1. Avalia se precisa acordar (Wake Up) a conversa antes do set
    const currentState = get();
    const targetContact = findContactByIdAndInstance(currentState.contacts, contactId, targetInstance) ||
      currentState.contacts.find(c => Boolean(c.conv_id && msg.conversation_id && c.conv_id === msg.conversation_id));
    let shouldWakeUp = false;

    const isAiPaused = targetContact ? (targetContact.ai_paused === true || shouldPreserveHumanAiPauseOnResolve(targetContact)) : false;
    if (targetContact && msg.sender === 'client' && targetContact.conv_status !== 'open' && !targetContact.is_blocked && isAiPaused) {
      shouldWakeUp = true;
    }

    // 2. Dispara a atualização no banco (se necessário) fora do escopo do set síncrono
    if (shouldWakeUp) {
      setTimeout(() => {
        get().updateConversationField(contactId, { status: 'open', snoozed_until: null });
      }, 100);
    }

    // 3. Executa a atualização de estado puramente síncrona
    set((state) => ({
      contacts: state.contacts.map((c) => {
        const isMatch = c.id === contactId ||
          Boolean(c.conv_id && msg.conversation_id && c.conv_id === msg.conversation_id) ||
          Boolean(rawTargetId && getRealContactId(c.id) === rawTargetId && (!targetInstance || targetInstance === 'default' || getInstanceIdFromContact(c.id) === targetInstance || c.instance_id === targetInstance));

        if (isMatch) {
          let updatedStatus = c.conv_status;
          let updatedSnooze = c.snoozed_until;
          if (shouldWakeUp) {
            updatedStatus = 'open';
            updatedSnooze = undefined;
          } else if (msg.sender === 'client' && !c.is_blocked && (c.conv_status === 'resolved' || c.conv_status === 'closed' || c.conv_status === 'snoozed' || !c.conv_status)) {
            const cPaused = c.ai_paused === true || shouldPreserveHumanAiPauseOnResolve(c);
            updatedStatus = cPaused ? 'open' : 'bot';
            updatedSnooze = undefined;
          }

          // 1. Previne duplicados exatos por ID do DB, whatsapp_id ou pseudoId
          const existingIndex = c.messages.findIndex(m => 
            (msg.id && m.id === msg.id) ||
            (msg.whatsapp_id && (m.whatsapp_id === msg.whatsapp_id || m.id === msg.whatsapp_id)) ||
            (m.whatsapp_id && m.whatsapp_id === msg.id) ||
            (msg.pseudoId && (m.id === msg.pseudoId || m.pseudoId === msg.pseudoId))
          );

          if (existingIndex !== -1) {
            // Atualiza os metadados da mensagem existente (ex: status, whatsapp_id, mediaUrl) sem duplicá-la
            const existingMsg = c.messages[existingIndex];
            const updatedExisting: MessageType = {
              ...existingMsg,
              ...msg,
              id: (!isValidUuid(existingMsg.id) && isValidUuid(msg.id))
                ? msg.id
                : (existingMsg.id.startsWith('optimistic-') && msg.id && !msg.id.startsWith('optimistic-') ? msg.id : existingMsg.id),
              whatsapp_id: msg.whatsapp_id || existingMsg.whatsapp_id,
              status: msg.status || existingMsg.status,
              mediaUrl: msg.mediaUrl || existingMsg.mediaUrl,
              text: msg.text || existingMsg.text
            };
            const updatedMsgs = [...c.messages];
            updatedMsgs[existingIndex] = updatedExisting;
            const pdvUpdatedProfile = applyPdvKdsMessageToCustomerProfile(
              c.customer_profile,
              updatedExisting.text,
              updatedExisting.timestamp
            );
            return {
              ...c,
              ...(pdvUpdatedProfile ? { customer_profile: pdvUpdatedProfile } : {}),
              messages: updatedMsgs,
              conv_status: updatedStatus,
              snoozed_until: updatedSnooze
            };
          }

          // 2. Reconciliação de mensagens de saída:
          // Se 'msg' for uma nova mensagem OTIMISTA (msg.id inicia com 'optimistic-'), ela é uma nova
          // mensagem criada pelo usuário e NUNCA deve reconciliar nem sobrescrever mensagens anteriores existentes!
          const isOptimisticMsg = String(msg.id || '').startsWith('optimistic-') || String(msg.pseudoId || '').startsWith('optimistic-');
          const isOutboundMsg = ['human', 'agent', 'bot', 'automation', 'system'].includes(msg.sender);

          if (!isOptimisticMsg && isOutboundMsg) {
            const normMsg = normalizeMessageTextForComparison(msg.text);
            const msgTime = msg.timestamp instanceof Date ? msg.timestamp.getTime() : new Date(msg.timestamp || 0).getTime();

            const optIndex = c.messages.findIndex(m => {
              // Só pode reconciliar se 'm' for de fato uma mensagem PENDENTE / OTIMISTA!
              // Mensagens já salvas/confirmadas no banco NUNCA devem ser sobrescritas por outras mensagens!
              const isPendingOrOptimistic = String(m.id).startsWith('optimistic-') || String(m.id).startsWith('EDGE_') || m.status === 'pending';
              if (!isPendingOrOptimistic) return false;

              // Match direto por pseudoId
              if (msg.pseudoId && (m.id === msg.pseudoId || m.pseudoId === msg.pseudoId)) {
                return true;
              }

              // Match direto por whatsapp_id caso tenha sido associado antes
              if (msg.whatsapp_id && (m.whatsapp_id === msg.whatsapp_id || m.id === msg.whatsapp_id)) {
                return true;
              }

              // Se 'm' já possui um whatsapp_id oficial (não sintético) diferente de msg.whatsapp_id, são mensagens distintas!
              const mHasOfficialWaId = m.whatsapp_id &&
                !String(m.whatsapp_id).startsWith('optimistic-') &&
                !String(m.whatsapp_id).startsWith('EDGE_') &&
                !String(m.whatsapp_id).startsWith('OUT_');
              if (mHasOfficialWaId && msg.whatsapp_id && m.whatsapp_id !== msg.whatsapp_id) {
                return false;
              }

              // Se ambas já possuem mediaUrl real (não blob) e são diferentes, são mídias distintas!
              if (m.mediaUrl && msg.mediaUrl && !m.mediaUrl.startsWith('blob:') && !msg.mediaUrl.startsWith('blob:') && m.mediaUrl !== msg.mediaUrl) {
                return false;
              }

              const mTime = m.timestamp instanceof Date ? m.timestamp.getTime() : new Date(m.timestamp || 0).getTime();
              const isRecent = Math.abs(msgTime - mTime) < 60000; // Janela de segurança de 60s
              if (!isRecent) return false;

              // Se ambas forem mídia do mesmo tipo (só reconcilia bolhas genuinamente otimistas locais)
              if (m.mediaType && msg.mediaType && m.mediaType === msg.mediaType) {
                if (!String(m.id).startsWith('optimistic-') && !String(m.id).startsWith('EDGE_')) {
                  return false;
                }
                // Se ambas possuem mediaUrl e não são blobs locais, checa URL idêntica
                if (m.mediaUrl && msg.mediaUrl && !m.mediaUrl.startsWith('blob:') && m.mediaUrl === msg.mediaUrl) {
                  return true;
                }
                // Se ambas possuem texto/nome do arquivo, checa igualdade estrita
                const normM = normalizeMessageTextForComparison(m.text);
                if (normM && normMsg && normM === normMsg) {
                  return true;
                }
                // Se nenhuma possui texto (ex: foto sem legenda), reconcilia a primeira pendente correspondente
                if (!normM && !normMsg) {
                  return true;
                }
                return false;
              }

              // Se ambas forem texto simples (sem mediaType)
              if (!m.mediaType && !msg.mediaType) {
                const normM = normalizeMessageTextForComparison(m.text);
                if (normM && normMsg && normM === normMsg) {
                  return true;
                }
              }

              return false;
            });

            if (optIndex !== -1) {
              const matchedOptimisticId = c.messages[optIndex].id;
              const matchedPseudoId = c.messages[optIndex].pseudoId;

              // Substitui pelo registro do Realtime com UUID real mantendo status e metadados preservados
              const updatedItem: MessageType = { 
                ...c.messages[optIndex],
                ...msg,
                id: msg.id,
                pseudoId: matchedPseudoId || msg.pseudoId,
                whatsapp_id: msg.whatsapp_id || c.messages[optIndex].whatsapp_id,
                status: msg.status || 'sent',
                sender: c.messages[optIndex].sender === 'human' || msg.sender === 'human' || msg.sender === 'agent' ? 'human' : msg.sender
              };

              // Limpa também qualquer mensagem otimista residual que tenha ficado órfã com mesmo pseudoId
              let updatedMsgs = c.messages.map((m, idx) => idx === optIndex ? updatedItem : m)
                .filter((m, idx) => {
                  if (idx === optIndex) return true;
                  if (matchedOptimisticId && m.id === matchedOptimisticId) return false;
                  if (matchedPseudoId && m.pseudoId === matchedPseudoId) return false;
                  return true;
                });

              updatedMsgs = sortMessagesChronologically(updatedMsgs);
              const pdvReconciledProfile = applyPdvKdsMessageToCustomerProfile(
                c.customer_profile,
                updatedItem.text,
                updatedItem.timestamp
              );
              return { 
                ...c, 
                ...(pdvReconciledProfile ? { customer_profile: pdvReconciledProfile } : {}),
                conv_id: c.conv_id || msg.conversation_id,
                messages: updatedMsgs, 
                conv_status: updatedStatus, 
                snoozed_until: updatedSnooze 
              };
            }
          }

          // Prevenção de Bug de Ordenação Otimista: se for uma mensagem otimista, garante que ela vá para o fim
          if (String(msg.id).startsWith('optimistic-') && c.messages.length > 0) {
            const lastMsg = c.messages[c.messages.length - 1];
            const lastTimestamp = lastMsg.timestamp instanceof Date ? lastMsg.timestamp.getTime() : new Date(lastMsg.timestamp || Date.now()).getTime();
            const msgTs = msg.timestamp instanceof Date ? msg.timestamp.getTime() : new Date(msg.timestamp || Date.now()).getTime();
            if (msgTs <= lastTimestamp) {
              msg.timestamp = new Date(lastTimestamp + 100);
            }
          }

          const newMessages = sortMessagesChronologically([...c.messages, msg]);
          const isChatCurrentlyFocused = (state.activeChatId === c.id || state.activeChatId === contactId || (c.conv_id && state.activeChatId === c.conv_id)) && (typeof document !== 'undefined' ? document.hasFocus() : true);

          const msgTs = msg.timestamp ? new Date(msg.timestamp).getTime() : Date.now();
          const isHistoricalMsg = (Date.now() - msgTs) > (5 * 60000);
          const alreadySyncedByConv = Boolean((c as any).lastConvUnreadSyncAt && (Date.now() - (c as any).lastConvUnreadSyncAt) < 3000 && (c.unread || 0) >= ((c as any).lastConvUnreadCount || 1));

          let newUnread = c.unread || 0;
          if (msg.sender === 'client' && !isChatCurrentlyFocused && !isHistoricalMsg && !msg.isIgnored && !alreadySyncedByConv) {
            newUnread = (c.unread || 0) + 1;
          }

          const previewText = msg.text || (msg.mediaType === 'image' ? '📸 Imagem' : msg.mediaType === 'video' ? '🎥 Vídeo' : msg.mediaType === 'audio' ? '🎵 Áudio' : msg.mediaType === 'document' ? '📁 Documento' : 'Mensagem');

          const isSysResolution = msg.sender === 'system' || msg.sender_type === 'system' || msg.sender === 'internal_note' ||
            (typeof msg.text === 'string' && (
              msg.text.includes('Resolvido por') || 
              msg.text.includes('Resolvido em lote por') || 
              msg.text.startsWith('✅') ||
              msg.text.includes('Ticket transferido') ||
              msg.text.includes('Conversa reaberta')
            ));
          const currentConvTs = c.lastMsgTimestamp || (c.last_message_at ? new Date(c.last_message_at).getTime() : 0);
          const effectiveLastMsgTs = isSysResolution ? currentConvTs : Math.max(currentConvTs, msgTs);
          const pdvNewMsgProfile = applyPdvKdsMessageToCustomerProfile(
            c.customer_profile,
            msg.text,
            msg.timestamp
          );

          return {
            ...c,
            ...(pdvNewMsgProfile ? { customer_profile: pdvNewMsgProfile } : {}),
            conv_id: c.conv_id || msg.conversation_id,
            messages: newMessages,
            conv_status: updatedStatus,
            snoozed_until: updatedSnooze,
            unread: newUnread,
            ...(msg.sender === 'client' && !isChatCurrentlyFocused && !isHistoricalMsg && !msg.isIgnored ? { lastClientMsgAt: Date.now(), lastRealClientMsgAt: Date.now() } : {}),
            lastMsgTimestamp: effectiveLastMsgTs,
            last_message_preview: previewText
          };
        }
        return c;
      })
    }));
  },

  upsertContactLocally: (contact) => {
    // ISOLAMENTO MULTI-TENANT ESTRITO: Impede que contatos/conversas de outra empresa ou caixa estrangeira entrem ou mesclem na store
    const currentSnapshot = get();
    const activeTenantId =
      currentSnapshot.tenantInfo?.id ||
      (typeof window !== 'undefined'
        ? (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id'))
        : null);
    const validTenantTokens = buildTenantInstanceTokenSet(currentSnapshot.rawInstances || []);
    if (
      !canAcceptIncomingContactForTenant(contact as any, {
        activeTenantId,
        validTenantInstanceTokens: validTenantTokens,
        resolveCachedId: (id) => instanceCache.getId(id)
      })
    ) {
      return;
    }

    // RBAC: Se o usuário não possui acesso à caixa (instance_id), ignora o contato
    if (contact.instance_id && !hasUserAccessToInstance(contact.instance_id)) {
      return;
    }

    // VALIDAÇÃO INTELIGENTE APPWEB (Realtime Barreira)
    if (contact.whatsapp_jid && (contact.whatsapp_jid.includes('undefined') || contact.whatsapp_jid.includes('null'))) return;
    if (contact.phone === 'undefined' || contact.phone === 'null' || !contact.phone) return;
    const isGroup = contact.whatsapp_jid?.endsWith('@g.us');
    if (contact.phone && contact.phone.length > 15 && !contact.phone.includes('+') && !isGroup) return;


    set((state) => {
      const stateActiveTenantId =
        state.tenantInfo?.id ||
        activeTenantId;
      // 1. Resolvemos os dois principais identificadores unicos independentes (JID ou Telefone Formatado/Puro)
      const contactPhoneMatch = contact.phone || (contact.whatsapp_jid ? contact.whatsapp_jid.split('@')[0] : null);
      const realContactId = getRealContactId(contact.id);
      const isCompositePayload = String(contact.id || '').includes('_') || Boolean(contact.conv_id);
      const isSharedInStore = areInstanceIdsShared({
        knownInstanceIds: collectLocalContactInstanceIds(state.contacts, realContactId)
      });
      const isolateGenericBotFields = shouldIsolateRealtimeContactBotFields({
        isCompositePayload,
        isSharedAcrossInstances: isSharedInStore,
        incomingContact: contact
      });

      let foundAny = false;
      const updatedContacts = state.contacts.map((c) => {
        if (!canMergeExistingWithIncomingContact(c as any, contact as any, stateActiveTenantId)) {
          return c;
        }
        const cRealId = getRealContactId(c.id);
        const cCompositeInst = (c.id && c.id.includes('_') && c.id.split('_')[1] !== 'default') ? c.id.split('_')[1] : null;
        const cInst = cCompositeInst || c.instance_id;
        const targetInst = (contact.id && contact.id.includes('_') && contact.id.split('_')[1] !== 'default')
          ? contact.id.split('_')[1]
          : contact.instance_id;
        // Se for um UPDATE genérico da tabela `contacts` (sem ID composto e sem conv_id), atualiza os metadados do contato
        // em todas as caixas existentes dele NA MESMA EMPRESA, MAS preservando estritamente o `instance_id` e `tenant_id`!
        const sameInst = !isCompositePayload || !cInst || !targetInst || cInst === 'default' || targetInst === 'default' || cInst === targetInst;

        const isMatch = sameInst && (
          cRealId === realContactId ||
          (c.whatsapp_jid && contact.whatsapp_jid && c.whatsapp_jid === contact.whatsapp_jid) ||
          (c.phone && contactPhoneMatch && isSameBrPhone(c.phone, contactPhoneMatch)) ||
          (c.whatsapp_jid && contact.whatsapp_jid && isSameBrPhone(c.whatsapp_jid.split('@')[0], contact.whatsapp_jid.split('@')[0]))
        );

        if (isMatch) {
          foundAny = true;
          const isExistingTemp = c.id.includes('temp-');
          const isNewTemp = contact.id.includes('temp-');

          const baseId = (!isExistingTemp) ? getRealContactId(c.id) : (!isNewTemp ? getRealContactId(contact.id) : c.id);
          // Preserva o composite ID e a instância original daquela caixa (NUNCA deixa `contacts.instance_id` sobrescrever outra caixa)
          const preservedBoxInstanceId = cCompositeInst || c.instance_id || contact.instance_id || 'default';
          const finalId = c.id.includes('_') ? c.id : (baseId.includes('temp-') ? baseId : `${baseId}_${preservedBoxInstanceId}`);

          const finalCustomName = c.custom_name || contact.custom_name;
          const fallbackName = c.name !== c.phone && c.name ? c.name : contact.name;

          const tname = get().tenantInfo?.name || '';
          let finalName = finalCustomName || fallbackName;
          if (!finalCustomName) {
            finalName = sanitizeContactName(finalName, contactPhoneMatch || contact.phone, tname) || finalName;
          }

          // Converter a coluna tags (array de IDs) em conv_labels usando tenantLabels da store
          const updatedTags = Array.isArray(contact.tags) ? contact.tags : (Array.isArray(c.tags) ? c.tags : []);
          const conv_labels = get().tenantLabels.filter(tl => updatedTags.includes(tl.id));

          return {
            ...c,
            ...contact,
            customer_profile: mergeIncomingCustomerProfile(c.customer_profile, contact.customer_profile),
            id: finalId,
            tenant_id: c.tenant_id || contact.tenant_id || stateActiveTenantId || undefined,
            instance_id: preservedBoxInstanceId !== 'default' ? preservedBoxInstanceId : (contact.instance_id || c.instance_id || null),
            custom_name: finalCustomName,
            name: finalName,
            avatar: contact.profile_picture_url || contact.avatar || c.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(finalName || contactPhoneMatch || 'U')}&background=random&color=fff`,
            conv_labels: conv_labels,
            ...(isolateGenericBotFields ? {
              bot_status: c.bot_status,
              bot_paused_until: c.bot_paused_until
            } : {}),
            // PROTEÇÃO CRÍTICA DE UNREAD E CONVERSA: A tabela `public.contacts` possui uma coluna legada `unread: 0`.
            // Nunca permitir que um UPDATE genérico da tabela `contacts` zere `c.unread` ou apague o estado da conversa!
            unread: isCompositePayload && typeof contact.unread === 'number'
              ? Math.max(c.unread || 0, contact.unread)
              : (c.unread || 0),
            conv_id: contact.conv_id || c.conv_id,
            conv_status: contact.conv_status || c.conv_status,
            lastMsgTimestamp: contact.lastMsgTimestamp || c.lastMsgTimestamp,
            last_message_preview: (contact as any).last_message_preview ?? c.last_message_preview,
            last_message_at: (contact as any).last_message_at ?? c.last_message_at,
            assigned_to: contact.assigned_to !== undefined ? contact.assigned_to : c.assigned_to,
            is_pinned: contact.is_pinned !== undefined ? contact.is_pinned : c.is_pinned,
            is_favorite: contact.is_favorite !== undefined ? contact.is_favorite : c.is_favorite,
            snoozed_until: contact.snoozed_until !== undefined ? contact.snoozed_until : c.snoozed_until,
            messages: Array.isArray(contact.messages) && contact.messages.length > 0 ? contact.messages : (c.messages || [])
          };
        }
        return c;
      });

      if (!foundAny) {
        // Se for apenas um UPDATE genérico da tabela `contacts` (sem ID composto e sem conv_id), não cria card fantasma sem conversa
        if (!isCompositePayload) {
          return { contacts: updatedContacts };
        }
        // Contato novinho folha
        const effectiveInstanceId = contact.instance_id || 'default';
        const compositeId = contact.id.includes('_') ? contact.id : `${contact.id}_${effectiveInstanceId}`;
        const tname = get().tenantInfo?.name || '';
        let finalName = contact.custom_name || contact.name;
        if (!contact.custom_name) {
          finalName = sanitizeContactName(finalName, contactPhoneMatch || contact.phone, tname) || finalName;
        }

        const updatedTags = Array.isArray(contact.tags) ? contact.tags : [];
        const conv_labels = get().tenantLabels.filter(tl => updatedTags.includes(tl.id));

        const newContact: ContactType = {
          ...contact,
          id: compositeId,
          name: finalName,
          avatar: `https://ui-avatars.com/api/?name=${encodeURIComponent(finalName || contact.phone)}&background=random&color=fff`,
          messages: contact.messages || [],
          unread: contact.unread || 0,
          conv_id: contact.conv_id || undefined,
          conv_status: contact.conv_status || 'open',
          instance_id: contact.instance_id || null,
          lastMsgTimestamp: contact.lastMsgTimestamp || ((contact as any).last_message_at ? new Date((contact as any).last_message_at).getTime() : new Date(contact.created_at || Date.now()).getTime()),
          conv_labels: conv_labels
        };
        updatedContacts.push(newContact);
      }

      // DEDUPLICAÇÃO RÍGIDA DE SEGURANÇA: Garante que NUNCA existam dois contatos com o mesmo ID
      const seen = new Set();
      const deduped: any[] = [];

      updatedContacts.forEach(c => {
        const key = c.id;
        if (!seen.has(key)) {
          seen.add(key);
          deduped.push(c);
        } else {
          console.warn(`[upsertContactLocally] Removendo duplicata rígida de contato detectada no state:`, c.id);
        }
      });

      return { contacts: deduped };
    });
  },

  updateContactCRM: async (contactId, payload) => {
    const realContactId = getRealContactId(contactId);

    // Validação de CNPJ único para evitar cadastros duplicados via CRM
    if (payload.document_type === 'cnpj' && payload.document_number) {
      const tenantId = (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id'));
      if (tenantId) {
        const rawDocNum = payload.document_number.replace(/\D/g, '');
        if (rawDocNum) {
          const formattedCnpj = rawDocNum.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
          let query = supabase.from('contacts')
            .select('id, name')
            .eq('tenant_id', tenantId)
            .neq('id', realContactId)
            .or(`document_number.eq.${rawDocNum},document_number.eq.${formattedCnpj}`);

          const { data: duplicates } = await query;
          if (duplicates && duplicates.length > 0) {
            const dupeName = duplicates[0].name || 'Empresa/Contato existente';
            const msg = `CNPJ já cadastrado no contato/empresa "${dupeName}". Por favor, verifique o contato existente ou utilize um CNPJ diferente.`;
            console.warn(`[FRONTEND] ${msg}`);
            const err = new Error(msg);
            (err as any).code = 'CNPJ_DUPLICATE';
            (err as any).duplicateContactName = dupeName;
            throw err;
          }
        }
      }
    }

    const currentState = findContactByIdAndInstance(get().contacts, contactId, getInstanceIdFromContact(contactId) || get().activeChannelFilter);
    const beforeState = currentState ? { ...currentState } : null;

    // UI Otimista: atualiza todas as caixas/conversas correspondentes a este contato no state
    const targetPhone = currentState?.phone;
    set((state) => ({
      contacts: state.contacts.map((c) => {
        const isSameId = getRealContactId(c.id) === realContactId;
        const isSamePhone = targetPhone && c.phone && isSameBrPhone(c.phone, targetPhone);
        if (isSameId || isSamePhone) {
          const customNameUpdate = payload.name ? { custom_name: payload.name, name: payload.name } : {};
          return { ...c, ...payload, ...customNameUpdate };
        }
        return c;
      })
    }));

    try {
      const dbPayload = { ...payload } as any;
      if (payload.name) {
        dbPayload.custom_name = payload.name; // Proteção para a trigger DB e lógica interna
      }

      // Omit values that do not exist strictly in the Supabase Schema to prevent PGRST204 errors
      delete dbPayload.bot_status;
      delete dbPayload.assigned_to;
      delete dbPayload.conv_status;

      // Recupera o estado original puro do banco para o log
      let rawBeforeState = null;
      try {
        const { data } = await supabase.from('contacts').select('*').eq('id', realContactId).single();
        if (data) rawBeforeState = data;
      } catch (e) { }

      const { error } = await supabase.from('contacts').update(dbPayload).eq('id', realContactId);
      if (error) throw error;

      // Propaga a atualização para variações do mesmo telefone (8/9 dígitos) no tenant,
      // omitindo campos de chave única (phone, whatsapp_jid, id, instance_id) para prevenir HTTP 409 Conflict
      const effectivePhone = rawBeforeState?.phone || targetPhone;
      if (effectivePhone) {
        const phoneVars = getBrPhoneVariations(effectivePhone);
        const tenantId = rawBeforeState?.tenant_id || (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id'));
        const variationPayload = { ...dbPayload };
        delete variationPayload.phone;
        delete variationPayload.whatsapp_jid;
        delete variationPayload.id;
        delete variationPayload.instance_id;
        if (phoneVars.length > 0 && tenantId && Object.keys(variationPayload).length > 0) {
          await supabase.from('contacts')
            .update(variationPayload)
            .eq('tenant_id', tenantId)
            .neq('id', realContactId)
            .in('phone', phoneVars);
        }
      }

      // Log Operation
      if (rawBeforeState) {
        const rawAfterState = { ...rawBeforeState, ...dbPayload };
        await get().logOperation('UPDATE', 'contacts', realContactId, rawBeforeState, rawAfterState);
      }
    } catch (e) {
      console.error('Erro ao editar contato no DB (CRM):', e);
      throw e;
    }
  },

  resolveConversation: async (contactId, reactivateAi, options) => {
    const tenantInfo = get().tenantInfo;
    if (!tenantInfo) return;

    const realContactId = getRealContactId(contactId);
    const instId = getInstanceIdFromContact(contactId) || get().activeChannelFilter;
    const cachedInstUuid = instId
      ? (instanceCache.getId(instId) || (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(instId) ? instId : null))
      : null;

    const lockKey = `${realContactId}_${cachedInstUuid || instId || 'default'}`;
    if (resolvingContactLocks.has(lockKey)) {
      return;
    }
    resolvingContactLocks.add(lockKey);

    const currentUserEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')) : null;
    const currentUserName = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_name') || localStorage.getItem('current_user_name')) : null;
    let agentName = 'Agente';
    if (currentUserEmail) {
      const agent = get().agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail.toLowerCase());
      if (agent && agent.full_name) {
        agentName = agent.full_name;
      } else if (currentUserName && currentUserName.trim()) {
        agentName = currentUserName.trim();
      }
    } else if (currentUserName && currentUserName.trim()) {
      agentName = currentUserName.trim();
    }

    const targetContact = findContactByIdAndInstance(get().contacts, contactId, cachedInstUuid || instId);
    const hadRecentHumanCooldown = shouldPreserveHumanAiPauseOnResolve(targetContact);
    const pauseDecision = resolvePostResolveAiPauseState({
      contact: targetContact,
      reactivateAi,
      forceReactivateAi: Boolean(options?.forceReactivateAi)
    });
    const {
      nextAiPaused,
      nextAiPausedManually,
      nextBotStatus,
      nextBotPausedUntil
    } = pauseDecision;

    const knownConvId = targetContact?.conv_id && isValidUuid(targetContact.conv_id) ? targetContact.conv_id : null;
    const preResolveLastMsgAt = targetContact?.last_message_at || null;
    const msgText = `✅ Resolvido por ${agentName} dia ${new Date().toLocaleString('pt-BR')}`;
    const optimisticId = `optimistic-resolve-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    // Marca proteção anti-eco tardio ANTES do optimistic update
    const resolveTimestamp = Date.now();
    recentlyResolvedConvAt.set(lockKey, resolveTimestamp);
    if (knownConvId) recentlyResolvedConvAt.set(knownConvId, resolveTimestamp);

    // Captura snapshot para rollback em caso de falha crítica na persistência
    const prevContactSnapshot = targetContact ? {
      id: targetContact.id,
      assigned_to: targetContact.assigned_to,
      conv_status: targetContact.conv_status,
      ai_paused: targetContact.ai_paused,
      ai_paused_manually: targetContact.ai_paused_manually,
      bot_status: targetContact.bot_status,
      bot_paused_until: targetContact.bot_paused_until,
      snoozed_until: targetContact.snoozed_until,
      snoozed_at: targetContact.snoozed_at,
      snoozed_by: targetContact.snoozed_by,
      unread: targetContact.unread,
      last_message_preview: targetContact.last_message_preview
    } : null;
    const prevActiveChatId = get().activeChatId;

    // 1. Atualização OTIMISTA e ATÔMICA na UI (< 1ms): tira da fila e avança pro próximo chat em 1 único render
    set((state) => {
      const targetActiveId = (options && 'nextActiveChatId' in options)
        ? (options.nextActiveChatId ?? null)
        : ((state.activeChatId === contactId || (!cachedInstUuid && state.activeChatId && getRealContactId(state.activeChatId) === realContactId)) ? null : state.activeChatId);

      const didChangeActive = targetActiveId !== state.activeChatId;

      return {
        contacts: state.contacts.map((c) => {
          if (!isContactMatchingTarget(c, contactId, cachedInstUuid || instId)) return c;
          const hasSysMsg = Boolean(knownConvId);
          const optMsg: MessageType | null = hasSysMsg ? {
            id: optimisticId,
            pseudoId: optimisticId,
            conversation_id: c.conv_id,
            text: msgText,
            sender: 'system',
            timestamp: new Date()
          } : null;

          return {
            ...c,
            assigned_to: null,
            conv_status: 'resolved',
            ai_paused: nextAiPaused,
            ai_paused_manually: nextAiPausedManually,
            bot_status: nextBotStatus,
            bot_paused_until: nextBotPausedUntil,
            snoozed_until: null,
            snoozed_at: null,
            snoozed_by: null,
            unread: 0,
            lastClientMsgAt: 0,
            ...(optMsg ? {
              last_message_preview: msgText,
              messages: sortMessagesChronologically([...(c.messages || []), optMsg])
            } : {})
          };
        }),
        activeChatId: targetActiveId,
        ...(didChangeActive ? { activeTicket: null, contactTickets: [] } : {})
      };
    });

    try {
      const resolvedInstId = cachedInstUuid || (await resolveInstanceUuid(tenantInfo.id, instId));
      if (resolvedInstId) {
        recentlyResolvedConvAt.set(`${realContactId}_${resolvedInstId}`, resolveTimestamp);
      }

      // Usa conv_id já em memória quando disponível para evitar SELECT bloqueante extra
      let conv: { id: string; instance_id: string | null; last_message_at: string | null } | null = knownConvId
        ? { id: knownConvId, instance_id: resolvedInstId || targetContact?.instance_id || null, last_message_at: preResolveLastMsgAt }
        : null;
      let allConvIds: string[] = knownConvId ? [knownConvId] : [];

      if (!conv) {
        let convsQuery = supabase
          .from('conversations')
          .select('id, instance_id, last_message_at')
          .eq('contact_id', realContactId)
          .eq('tenant_id', tenantInfo.id);
        if (resolvedInstId) {
          convsQuery = convsQuery.eq('instance_id', resolvedInstId);
        }
        const { data: convs } = await convsQuery.order('last_message_at', { ascending: false });
        conv = convs && convs.length > 0 ? convs[0] : null;
        allConvIds = convs ? convs.map(c => c.id) : [];
        if (conv?.id) recentlyResolvedConvAt.set(conv.id, resolveTimestamp);
      }

      // 2. Dispara INSERT da mensagem + UPDATE contact + UPDATE conversation(s) em PARALELO (1 único RTT)
      let convUpdatePromise: PromiseLike<any>;
      if (allConvIds.length > 0 && (!resolvedInstId || allConvIds.length > 1)) {
        convUpdatePromise = supabase.from('conversations').update({
          assigned_to: null,
          status: 'resolved',
          ai_paused: nextAiPaused,
          ai_paused_manually: nextAiPausedManually,
          unread_count: 0,
          snoozed_until: null,
          snoozed_at: null,
          snoozed_by: null
        }).in('id', allConvIds);
      } else {
        let updQuery = supabase.from('conversations').update({
          assigned_to: null,
          status: 'resolved',
          ai_paused: nextAiPaused,
          ai_paused_manually: nextAiPausedManually,
          unread_count: 0,
          snoozed_until: null,
          snoozed_at: null,
          snoozed_by: null
        })
          .eq('tenant_id', tenantInfo.id)
          .eq('contact_id', realContactId);
        if (resolvedInstId) {
          updQuery = updQuery.eq('instance_id', resolvedInstId);
        } else if (conv?.id) {
          updQuery = updQuery.eq('id', conv.id);
        }
        convUpdatePromise = updQuery;
      }

      const explicitResumeOnResolve = Boolean(options?.forceReactivateAi && reactivateAi && hadRecentHumanCooldown && !nextAiPaused && conv?.id);
      const effectiveResolveInstUuid = resolveValidMessageInstanceUuid({
        cachedUuid: resolvedInstId,
        instId,
        contactInstanceId: conv?.instance_id || targetContact?.instance_id
      });
      const isSharedAcrossInstances = await isContactSharedInStoreOrDb(
        tenantInfo.id,
        realContactId,
        effectiveResolveInstUuid,
        get().contacts
      );
      const contactBotSync = resolveSharedContactBotStatusSync({
        aiPaused: nextBotStatus === 'paused' || Boolean(nextBotPausedUntil),
        aiPausedUntil: nextBotPausedUntil,
        isSharedAcrossInstances,
        prevBotStatus: prevContactSnapshot?.bot_status,
        prevBotPausedUntil: prevContactSnapshot?.bot_paused_until
      });

      const [msgRes, contactUpdRes, convUpdRes] = await Promise.all([
        conv
          ? supabase.from('messages').insert({
              conversation_id: conv.id,
              tenant_id: tenantInfo.id,
              text_content: msgText,
              sender_type: 'system',
              direction: 'outgoing',
              instance_id: conv.instance_id || resolvedInstId
            }).select().single()
          : Promise.resolve({ data: null, error: null }),
        contactBotSync.shouldUpdateContact && contactBotSync.botStatusPayload
          ? supabase
              .from('contacts')
              .update(contactBotSync.botStatusPayload)
              .eq('id', realContactId)
          : Promise.resolve({ error: null }),
        convUpdatePromise
      ]);

      if (explicitResumeOnResolve && conv?.id) {
        try {
          await supabase.from('messages').insert({
            conversation_id: conv.id,
            tenant_id: tenantInfo.id,
            text_content: `▶️ IA Luna Retomada por ${agentName} ao encerrar ticket`,
            sender_type: 'system',
            direction: 'outgoing',
            instance_id: conv.instance_id || resolvedInstId,
            raw_payload: { ai_resumed: true }
          });
          const API_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';
          fetch(`${API_URL}/api/v1/messages/resume-ai`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-tenant-id': tenantInfo.id
            },
            body: JSON.stringify({ conversationId: conv.id, clearOnly: true })
          }).catch(() => {});
        } catch (resumeClearErr) {
          console.warn('[resolveConversation] Aviso ao limpar trava de pausa humana na retomada explícita:', resumeClearErr);
        }
      }

      if (convUpdRes?.error) {
        throw convUpdRes.error;
      }
      if (contactUpdRes?.error) {
        console.warn('[resolveConversation] Aviso ao atualizar contato:', contactUpdRes.error);
      }

      if (!msgRes?.error && msgRes?.data) {
        get().addMessageLocally(contactId, {
          id: msgRes.data.id,
          pseudoId: optimisticId,
          conversation_id: conv?.id,
          text: msgRes.data.text_content,
          sender: 'system',
          timestamp: new Date(msgRes.data.timestamp || msgRes.data.created_at || Date.now())
        });
      }

      // 3. Sincronização de chat_tickets em paralelo (select + resolutionDate em 1 RTT)
      let closedTicket: any = null;
      try {
        const [{ data: openTickets }, closedAt] = await Promise.all([
          supabase.from('chat_tickets')
            .select('id, opened_at')
            .eq('tenant_id', tenantInfo.id)
            .eq('status', 'open')
            .eq('contact_id', realContactId),
          getTicketResolutionDate(supabase, conv?.id, conv?.last_message_at || preResolveLastMsgAt)
        ]);

        if (openTickets && openTickets.length > 0) {
          const updatedTickets = await Promise.all(
            openTickets.map(async (t) => {
              let effOpenedAt = t.opened_at;
              if (effOpenedAt && new Date(effOpenedAt).getTime() > new Date(closedAt).getTime()) {
                effOpenedAt = closedAt;
              }
              const { data: updT } = await supabase.from('chat_tickets')
                .update({
                  status: 'resolved',
                  opened_at: effOpenedAt,
                  closed_at: closedAt,
                  resolution_summary: `Resolvido por ${agentName}`
                })
                .eq('id', t.id)
                .select()
                .maybeSingle();
              return updT || { ...t, status: 'resolved', opened_at: effOpenedAt, closed_at: closedAt };
            })
          );
          closedTicket = updatedTickets[0] || null;
        } else {
          const { data: insT } = await supabase.from('chat_tickets').insert({
            tenant_id: tenantInfo.id,
            contact_id: realContactId,
            status: 'resolved',
            opened_at: conv?.last_message_at || preResolveLastMsgAt || closedAt,
            closed_at: closedAt,
            problem_description: 'Atendimento finalizado pelo atendente',
            resolution_summary: `Resolvido por ${agentName}`,
            metadata: { closed_by: agentName, instance_id: conv?.instance_id || resolvedInstId }
          }).select().maybeSingle();
          closedTicket = insT || null;
        }
      } catch (err) {
        console.error('Erro ao sincronizar chat_tickets:', err);
      }

      return { closedTicket };
    } catch (e) {
      console.error('Erro ao resolver conversa (executando rollback):', e);
      recentlyResolvedConvAt.delete(lockKey);
      if (knownConvId) recentlyResolvedConvAt.delete(knownConvId);
      if (prevContactSnapshot) {
        set((state) => ({
          contacts: state.contacts.map((c) => c.id === prevContactSnapshot.id ? {
            ...c,
            assigned_to: prevContactSnapshot.assigned_to,
            conv_status: prevContactSnapshot.conv_status,
            ai_paused: prevContactSnapshot.ai_paused,
            ai_paused_manually: prevContactSnapshot.ai_paused_manually,
            bot_status: prevContactSnapshot.bot_status,
            bot_paused_until: prevContactSnapshot.bot_paused_until,
            snoozed_until: prevContactSnapshot.snoozed_until,
            snoozed_at: prevContactSnapshot.snoozed_at,
            snoozed_by: prevContactSnapshot.snoozed_by,
            unread: prevContactSnapshot.unread,
            last_message_preview: prevContactSnapshot.last_message_preview,
            messages: (c.messages || []).filter(m => m.id !== optimisticId && m.pseudoId !== optimisticId)
          } : c),
          activeChatId: prevActiveChatId
        }));
      }
      throw e;
    } finally {
      resolvingContactLocks.delete(lockKey);
    }
  },

  deleteContact: async (contactId) => {
    set((state) => ({
      contacts: state.contacts.filter((c) => c.id !== contactId),
      activeChatId: state.activeChatId === contactId ? null : state.activeChatId
    }));

    try {
      const realId = getRealContactId(contactId);
      // Garantimos exclusão forte apagando mensagens via conversa antes de contatos, prevenindo falta de CASCADE
      const { data: convs } = await supabase.from('conversations').select('id').eq('contact_id', realId);
      if (convs && convs.length > 0) {
        const convIds = convs.map(c => c.id);
        await supabase.from('messages').delete().in('conversation_id', safeConvIds);
        await supabase.from('conversations').delete().in('id', convIds);
      }
      await supabase.from('contacts').delete().eq('id', realId);
    } catch (e) {
      console.error('Erro ao excluir contato no DB:', e);
    }
  },

  togglePinContact: async (contactId, instanceId) => {
    const contact = get().contacts.find(c => c.id === contactId);
    if (!contact) return;

    const tenant = get().tenantInfo;
    const state = get();
    // Resolvemos a instancia alvo para array
    const currentBox = state.activeChannelFilter || contact.instance_id || state.connectedInstanceName;
    const effectiveInstanceId = instanceId || currentBox;

    let newPinned = [...(contact.pinned_instances || [])];
    const isCurrentlyPinned = contact.is_pinned || (effectiveInstanceId && newPinned.includes(effectiveInstanceId));
    const newStatus = !isCurrentlyPinned;

    if (effectiveInstanceId) {
      if (newStatus) {
        if (!newPinned.includes(effectiveInstanceId)) newPinned.push(effectiveInstanceId);
      } else {
        newPinned = newPinned.filter(id => id !== effectiveInstanceId);
      }
    }

    // Atualiza otimista UI
    set((state) => ({
      contacts: state.contacts.map((c) => c.id === contactId ? {
        ...c,
        is_pinned: newStatus,
        pinned_instances: newPinned
      } : c)
    }));

    try {
      // 1. Atualiza na tabela Contacts (Legacy & Arrays)
      await supabase.from('contacts').update({
        is_pinned: newStatus,
        pinned_instances: newPinned
      }).eq('id', getRealContactId(contactId));

      // 2. Atualiza na tabela Conversations (Nova Arquitetura)
      if (tenant) {
        const realContactId = getRealContactId(contactId);
        const instId = getInstanceIdFromContact(contactId);
        const resolvedInstId = await resolveInstanceUuid(tenant.id, instId);
        let query = supabase.from('conversations')
          .select('id')
          .eq('contact_id', realContactId)
          .eq('tenant_id', tenant.id);

        if (resolvedInstId) query = query.eq('instance_id', resolvedInstId);

        const { data: conv } = await query
          .order('last_message_at', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (conv) {
          await supabase.from('conversations').update({ is_pinned: newStatus }).eq('id', conv.id);
        }
      }
    } catch (e) {
      console.error('Erro ao fixar contato no DB:', e);
      // Reverter alteração otimista
      set((state) => ({
        contacts: state.contacts.map((c) => c.id === contactId ? {
          ...c,
          is_pinned: contact.is_pinned,
          pinned_instances: contact.pinned_instances
        } : c)
      }));
    }
  },

  toggleFavorite: async (contactId) => {
    const contact = get().contacts.find(c => c.id === contactId);
    if (!contact) return;
    const newStatus = !contact.is_favorite;

    // Otimista
    set((state) => ({
      contacts: state.contacts.map((c) => c.id === contactId ? { ...c, is_favorite: newStatus } : c)
    }));

    // Obter conversation. Pq favorites fica na conversation
    const tenant = get().tenantInfo;
    if (tenant) {
      try {
        const realContactId = getRealContactId(contactId);
        const instId = getInstanceIdFromContact(contactId);
        const resolvedInstId = await resolveInstanceUuid(tenant.id, instId);
        let query = supabase.from('conversations').select('id').eq('contact_id', realContactId).eq('tenant_id', tenant.id);
        if (resolvedInstId) query = query.eq('instance_id', resolvedInstId);
        const { data: conv } = await query.order('last_message_at', { ascending: false }).limit(1).maybeSingle();
        if (conv) {
          await supabase.from('conversations').update({ is_favorite: newStatus }).eq('id', conv.id);
        }
      } catch (e) {
        console.error('Erro no Favorite:', e);
        set((state) => ({
          contacts: state.contacts.map((c) => c.id === contactId ? { ...c, is_favorite: !newStatus } : c)
        }));
      }
    }
  },

  toggleBlockContact: async (contactId) => {
    const contact = get().contacts.find(c => c.id === contactId);
    if (!contact) return;
    const newBlockedState = !contact.is_blocked;

    // Recupera o estado original puro do banco para o log de auditoria
    let rawBeforeState = null;
    try {
      const { data } = await supabase.from('contacts').select('*').eq('id', getRealContactId(contactId)).single();
      if (data) rawBeforeState = data;
    } catch (e) { }

    // Atualização otimista local
    set((state) => ({
      contacts: state.contacts.map((c) => c.id === contactId ? { ...c, is_blocked: newBlockedState } : c)
    }));

    try {
      const { error } = await supabase.from('contacts').update({ is_blocked: newBlockedState }).eq('id', getRealContactId(contactId));
      if (error) throw error;

      // Log Operation para auditoria
      if (rawBeforeState) {
        const rawAfterState = { ...rawBeforeState, is_blocked: newBlockedState };
        await get().logOperation('UPDATE', 'contacts', getRealContactId(contactId), rawBeforeState, rawAfterState);
      }
    } catch (e) {
      console.error('Erro ao bloquear contato:', e);
      // Reverter atualização otimista
      set((state) => ({
        contacts: state.contacts.map((c) => c.id === contactId ? { ...c, is_blocked: !newBlockedState } : c)
      }));
    }
  },

  markAllAsRead: async () => {
    const { activeChannelFilter, activeChannelName } = get();

    // UI Otimista
    set((state) => ({
      contacts: state.contacts.map(c => {
        let isMatch = true;
        if (activeChannelFilter) {
          const currentBox = c.instance_id || state.connectedInstanceName;
          if (currentBox !== activeChannelFilter && currentBox !== activeChannelName) {
            // tenta fallback para url de evolution
            const isEvoUrlMatch = c.instance_id && c.instance_id.includes(activeChannelFilter);
            if (!isEvoUrlMatch) {
              isMatch = false;
            }
          }
        }
        return isMatch ? { ...c, unread: 0, lastClientMsgAt: 0 } as any : c;
      })
    }));

    const tenant = get().tenantInfo;
    if (tenant) {
      try {
        let query = supabase.from('conversations').update({ unread_count: 0 }).eq('tenant_id', tenant.id).gt('unread_count', 0);

        const resolvedActiveChannel = await resolveInstanceUuid(tenant.id, activeChannelFilter);
        if (resolvedActiveChannel) {
          query = query.eq('instance_id', resolvedActiveChannel);
        }

        await query;
      } catch (e) {
        console.error('Erro ao marcar_todas_lidas: ', e);
      }
    }
  },

  toggleUnread: async (contactId: string, currentUnread: number) => {
    const newUnread = currentUnread > 0 ? 0 : 1; // Alterna entre 0 (lida) e 1 (não lida)

    // UI Otimista
    set((state) => ({
      contacts: state.contacts.map(c => c.id === contactId ? { ...c, unread: newUnread, isManuallyUnread: newUnread > 0, ...(newUnread === 0 ? { lastClientMsgAt: 0 } : {}) } as any : c)
    }));

    try {
      const realContactId = getRealContactId(contactId);
      const instId = getInstanceIdFromContact(contactId);
      const resolvedInstId = await resolveInstanceUuid(get().tenantInfo?.id || '', instId);
      let query = supabase.from('conversations').update({ unread_count: newUnread }).eq('contact_id', realContactId);
      if (resolvedInstId) query = query.eq('instance_id', resolvedInstId);
      const { error } = await query;
      if (error) throw error;
    } catch (e) {
      console.error('Erro ao alternar unread:', e);
      // Reverter atualização otimista
      set((state) => ({
        contacts: state.contacts.map(c => c.id === contactId ? { ...c, unread: currentUnread, isManuallyUnread: currentUnread > 0 } : c)
      }));
    }
  },

  markAsRead: async (contactId: string) => {
    const state = get();
    const contact = state.contacts.find(c => c.id === contactId);
    if (!contact || (contact.unread === 0 && !contact.isManuallyUnread)) return;

    const unreadCount = contact.unread;

    const currentUserEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email') || 'Agente') : 'Agente';
    const currentUserName = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_name') || localStorage.getItem('current_user_name') || currentUserEmail) : 'Agente';

    const clientMsgs = contact.messages.filter(m => m.sender === 'client');
    const unreadMsgs = clientMsgs.slice(-unreadCount);
    const unreadIds = unreadMsgs
      .map(m => m.id)
      .filter(id =>
        typeof id === 'string' &&
        /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(id)
      );

    const readReceipt = {
      read_by_name: currentUserName,
      read_by_email: currentUserEmail,
      read_at: new Date().toISOString()
    };

    set((s) => ({
      contacts: s.contacts.map(c => c.id === contactId ? {
        ...c,
        unread: 0,
        isManuallyUnread: false,
        lastClientMsgAt: 0,
        messages: c.messages.map(m => unreadIds.includes(m.id) ? {
          ...m,
          payload: { ...(m.payload || {}), read_receipt: readReceipt }
        } : m)
      } as any : c)
    }));

    try {
      const realContactId = getRealContactId(contactId);
      const instId = getInstanceIdFromContact(contactId);
      const resolvedInstId = await resolveInstanceUuid(get().tenantInfo?.id || '', instId);
      let query = supabase.from('conversations').update({ unread_count: 0 }).eq('contact_id', realContactId);
      if (resolvedInstId) query = query.eq('instance_id', resolvedInstId);
      await query;

      if (unreadIds.length > 0) {
        const { data: currentRecords } = await supabase.from('messages').select('id, raw_payload').in('id', unreadIds);
        if (currentRecords) {
          for (const record of currentRecords) {
            const newPayload = { ...((record as any).raw_payload || {}), read_receipt: readReceipt };
            await supabase.from('messages').update({ raw_payload: newPayload }).eq('id', record.id);
          }
        }
      }
    } catch (e) {
      console.error('Erro ao marcar como lida:', e);
    }
  },

  fetchTenantLabels: async () => {
    const tenant = get().tenantInfo;
    if (!tenant) return;
    try {
      const { data, error } = await supabase.from('tenant_labels').select('*').eq('tenant_id', tenant.id);
      if (!error && data) {
        set({ tenantLabels: data });
      }
    } catch (e) {
      console.error('Erro ao buscar labels do tenant', e);
    }
  },

  syncConversationLabelsWithTags: async (realContactId: string, tags: string[]) => {
    const state = get();
    const tenant = state.tenantInfo;
    if (!tenant) return;
    try {
      const { data: convs } = await supabase
        .from('conversations')
        .select('id')
        .eq('contact_id', realContactId)
        .eq('tenant_id', tenant.id);

      if (convs && convs.length > 0) {
        const convIds = convs.map(c => c.id);

        await supabase
          .from('conversation_labels')
          .delete()
          .in('conversation_id', convIds);

        if (tags && tags.length > 0) {
          const insertRows = convIds.flatMap(convId =>
            tags.map(tagId => ({
              conversation_id: convId,
              label_id: tagId
            }))
          );
          if (insertRows.length > 0) {
            await supabase.from('conversation_labels').insert(insertRows);
          }
        }
      }
    } catch (e) {
      console.error('Erro ao sincronizar labels de conversas', e);
    }
  },

  assignLabelToConversation: async (contactId: string, labelId: string) => {
    const state = get();
    const tenant = state.tenantInfo;
    if (!tenant) return;
    const conv = state.contacts.find(c => c.id === contactId);
    if (!conv) return;

    const realContactId = getRealContactId(contactId);

    const { data: contactData } = await supabase
      .from('contacts')
      .select('tags')
      .eq('id', realContactId)
      .single();

    let currentTags: string[] = [];
    if (contactData && Array.isArray(contactData.tags)) {
      currentTags = contactData.tags;
    }

    if (!currentTags.includes(labelId)) {
      currentTags = [...currentTags, labelId];
      await supabase
        .from('contacts')
        .update({ tags: currentTags })
        .eq('id', realContactId);

      await state.syncConversationLabelsWithTags(realContactId, currentTags);
    }

    await state.fetchInitialData();
  },

  removeLabelFromConversation: async (contactId: string, labelId: string) => {
    const state = get();
    const tenant = state.tenantInfo;
    if (!tenant) return;

    const realContactId = getRealContactId(contactId);

    const { data: contactData } = await supabase
      .from('contacts')
      .select('tags')
      .eq('id', realContactId)
      .single();

    if (contactData && Array.isArray(contactData.tags)) {
      const currentTags = contactData.tags;
      if (currentTags.includes(labelId)) {
        const updatedTags = currentTags.filter((t: string) => t !== labelId);
        await supabase
          .from('contacts')
          .update({ tags: updatedTags })
          .eq('id', realContactId);

        await state.syncConversationLabelsWithTags(realContactId, updatedTags);
      }
    }

    await state.fetchInitialData();
  },

  clearGlobalSearchLoading: () => {
    latestGlobalSearchSeq += 1;
    set((s) => {
      const hasAnySearchMeta = s.contacts.some((c) => Boolean(c.searchMatchMeta));
      if (!hasAnySearchMeta && !s.isSearchingGlobally && !s.isSearchingMessages) {
        return s;
      }
      return {
        isSearchingGlobally: false,
        isSearchingMessages: false,
        ...(hasAnySearchMeta
          ? {
              contacts: s.contacts.map((c) =>
                c.searchMatchMeta ? { ...c, searchMatchMeta: null } : c
              )
            }
          : {})
      };
    });
  },

  dismissContactSearchMatchMeta: (contactOrConvId: string) => {
    const targetId = String(contactOrConvId || '').trim();
    if (!targetId) return;
    const targetRealId = getRealContactId(targetId);

    // Higieniza também o cache em memória da busca global para não reinjetar banner dispensado
    globalSearchCache.forEach((entry) => {
      if (!Array.isArray(entry?.contacts)) return;
      entry.contacts = entry.contacts.map((c) => {
        if (
          c &&
          c.searchMatchMeta?.source === 'message' &&
          (c.id === targetId ||
            c.conv_id === targetId ||
            (targetRealId && getRealContactId(c.id) === targetRealId))
        ) {
          return { ...c, searchMatchMeta: null };
        }
        return c;
      });
    });

    set((s) => {
      let changed = false;
      const nextContacts = s.contacts.map((c) => {
        if (
          c.searchMatchMeta?.source === 'message' &&
          (c.id === targetId ||
            c.conv_id === targetId ||
            (targetRealId && getRealContactId(c.id) === targetRealId))
        ) {
          changed = true;
          return { ...c, searchMatchMeta: null };
        }
        return c;
      });
      return changed ? { contacts: nextContacts } : s;
    });
  },

  searchGlobalContacts: async (term: string, scope: SearchScopeType = 'all', options?: { companyIdsHint?: string[] }) => {
    const state = get();
    const tenantId = state.tenantInfo?.id || (typeof window !== 'undefined' ? (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')) : null);
    const trimmed = String(term || '').trim();
    const normTerm = normalizeSearchText(trimmed);

    if (!tenantId || !trimmed || normTerm.length < 2) {
      get().clearGlobalSearchLoading();
      return;
    }

    const requestSeq = ++latestGlobalSearchSeq;
    const activeFilter = state.activeChannelFilter;
    const selectedFilters = Array.isArray(state.selectedChannelFilters) ? state.selectedChannelFilters : [];
    const hasSpecificSingleFilter = Boolean(activeFilter && activeFilter !== 'all');
    const channelScopeKey = hasSpecificSingleFilter
      ? activeFilter!
      : (selectedFilters.length > 0 ? [...selectedFilters].sort().join(',') : 'ALL');

    const cacheKey = `${tenantId}|${scope}|${normTerm}|${channelScopeKey}`;
    const cachedHit = globalSearchCache.get(cacheKey);
    if (cachedHit && (Date.now() - cachedHit.timestamp) < GLOBAL_SEARCH_CACHE_TTL_MS) {
      set((s) => {
        const existingContacts = [...s.contacts];
        const byIdIndex = new Map<string, number>();
        existingContacts.forEach((c, idx) => byIdIndex.set(c.id, idx));

        let changed = false;
        cachedHit.contacts.forEach(nc => {
          const existingIdx = byIdIndex.get(nc.id);
          if (existingIdx === undefined) {
            existingContacts.push(nc);
            byIdIndex.set(nc.id, existingContacts.length - 1);
            changed = true;
          } else {
            const cur = existingContacts[existingIdx];
            const isIncomingAuditMsg = Boolean(
              nc.searchMatchMeta?.source === 'message' &&
                isSystemAuditMessage({
                  id: nc.searchMatchMeta.matchedMessageId,
                  sender_type: nc.searchMatchMeta.matchedSenderType,
                  text: nc.searchMatchMeta.matchedText
                })
            );
            const keepHigherPriorityDirectMatch = Boolean(
              scope === 'all' &&
                cur.searchMatchMeta?.normalizedTerm === nc.searchMatchMeta?.normalizedTerm &&
                (cur.searchMatchMeta?.source === 'contact' || cur.searchMatchMeta?.source === 'company') &&
                (nc.searchMatchMeta?.source === 'message' || nc.searchMatchMeta?.source === 'note')
            );
            if (nc.searchMatchMeta && !isIncomingAuditMsg && !keepHigherPriorityDirectMatch) {
              existingContacts[existingIdx] = {
                ...cur,
                searchMatchMeta: nc.searchMatchMeta,
                conv_id: cur.conv_id || nc.conv_id
              };
              changed = true;
            }
          }
        });
        return changed
          ? { contacts: existingContacts, isSearchingGlobally: false, isSearchingMessages: false }
          : { isSearchingGlobally: false, isSearchingMessages: false };
      });
      return;
    }

    const shouldSearchContactsOrCompanies = scope !== 'messages';
    const shouldSearchDeepMessages = scope === 'messages' || (scope === 'all' && normTerm.length >= 3);

    set({
      isSearchingGlobally: true,
      isSearchingMessages: shouldSearchDeepMessages
    });

    const roleStr = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_role') || localStorage.getItem('current_user_role')) : null;
    let allowedInstances: string[] = [];
    const allowedStr = typeof window !== 'undefined' ? (sessionStorage.getItem('allowed_instances') || localStorage.getItem('allowed_instances')) : null;
    if (allowedStr) {
      try { allowedInstances = JSON.parse(allowedStr); } catch (_) {}
    }
    const loggedEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')) : null;
    const isRonaldo = loggedEmail?.toLowerCase() === 'ronaldo.xpointsolucoes@gmail.com';
    const isGlobalAdmin = isRonaldo || roleStr === 'owner' || roleStr === 'admin';

    const isAllowedInstance = (instId: string | null | undefined): boolean => {
      if (!instId) return true;
      if (!isRonaldo && instId === '5c78d358-d449-41c4-b396-a04ab20a39e4') return false;
      if (isGlobalAdmin) return true;
      if (Array.isArray(allowedInstances) && allowedInstances.length > 0) {
        return allowedInstances.some(inst =>
          inst === instId ||
          instanceCache.getId(inst) === instId ||
          instanceCache.getName(inst) === instId
        );
      }
      return !(roleStr === 'agent' || roleStr === 'Agente');
    };

    const resolveSelectedFilterUuidSet = (): Set<string> | null => {
      if (hasSpecificSingleFilter && activeFilter) {
        const uuid = instanceCache.getId(activeFilter) || activeFilter;
        return new Set([activeFilter, uuid]);
      }
      if (selectedFilters.length > 0) {
        const tokens = new Set<string>();
        selectedFilters.forEach(fid => {
          tokens.add(fid);
          const uuid = instanceCache.getId(fid);
          if (uuid) tokens.add(uuid);
        });
        return tokens;
      }
      return null;
    };
    const channelFilterSet = resolveSelectedFilterUuidSet();

    const matchesSelectedChannel = (instId: string | null | undefined): boolean => {
      if (!channelFilterSet) return true;
      if (!instId) return false;
      const uuid = instanceCache.getId(instId) || instId;
      return channelFilterSet.has(instId) || channelFilterSet.has(uuid);
    };

    const isValidSearchContact = (dbC: any, hasRealConv: boolean): boolean => {
      const jid = dbC.whatsapp_jid || '';
      const phone = dbC.phone || '';
      if (jid.includes('undefined') || jid.includes('null')) return false;
      if (jid.includes('@lid') && !hasRealConv && !dbC.name && !dbC.custom_name) return false;
      if (!hasRealConv && (phone === 'undefined' || phone === 'null' || !phone)) return false;
      const isGroup = jid.endsWith('@g.us');
      if (!hasRealConv && phone.length > 15 && !phone.includes('+') && !isGroup) return false;
      return true;
    };

    const mergeBatchIntoStore = (
      batchContacts: ContactType[],
      flags: { isSearchingGlobally?: boolean; isSearchingMessages?: boolean }
    ) => {
      if (requestSeq !== latestGlobalSearchSeq) return;
      set((s) => {
        const existingContacts = [...s.contacts];
        const byIdIndex = new Map<string, number>();
        const byConvIdIndex = new Map<string, number>();
        existingContacts.forEach((c, idx) => {
          byIdIndex.set(c.id, idx);
          if (c.conv_id) byConvIdIndex.set(c.conv_id, idx);
        });

        let changed = false;
        batchContacts.forEach(nc => {
          const existingIdx = byIdIndex.get(nc.id) ?? (nc.conv_id ? byConvIdIndex.get(nc.conv_id) : undefined);
          if (existingIdx === undefined) {
            existingContacts.push(nc);
            byIdIndex.set(nc.id, existingContacts.length - 1);
            if (nc.conv_id) byConvIdIndex.set(nc.conv_id, existingContacts.length - 1);
            changed = true;
          } else {
            const cur = existingContacts[existingIdx];
            const hasFullExistingHistory = Array.isArray(cur.messages) && cur.messages.length > (nc.messages?.length || 0);
            const nextMsgs = hasFullExistingHistory ? cur.messages : (nc.messages?.length ? nc.messages : cur.messages);
            const isIncomingAuditMsg = Boolean(
              nc.searchMatchMeta?.source === 'message' &&
                isSystemAuditMessage({
                  id: nc.searchMatchMeta.matchedMessageId,
                  sender_type: nc.searchMatchMeta.matchedSenderType,
                  text: nc.searchMatchMeta.matchedText
                })
            );
            const keepHigherPriorityDirectMatch = Boolean(
              scope === 'all' &&
                cur.searchMatchMeta?.normalizedTerm === nc.searchMatchMeta?.normalizedTerm &&
                (cur.searchMatchMeta?.source === 'contact' || cur.searchMatchMeta?.source === 'company') &&
                (nc.searchMatchMeta?.source === 'message' || nc.searchMatchMeta?.source === 'note')
            );
            const effectiveIncomingMeta =
              isIncomingAuditMsg || keepHigherPriorityDirectMatch ? null : nc.searchMatchMeta;
            const shouldAttachMeta = Boolean(
              effectiveIncomingMeta &&
              (cur.searchMatchMeta?.normalizedTerm !== effectiveIncomingMeta.normalizedTerm ||
                cur.searchMatchMeta?.source !== effectiveIncomingMeta.source ||
                cur.searchMatchMeta?.matchedMessageId !== effectiveIncomingMeta.matchedMessageId)
            );
            if (shouldAttachMeta || (!hasFullExistingHistory && nc.messages?.length > 0)) {
              existingContacts[existingIdx] = {
                ...cur,
                fantasy_name: cur.fantasy_name || nc.fantasy_name,
                document_number: cur.document_number || nc.document_number,
                company_ids: (cur.company_ids && cur.company_ids.length > 0) ? cur.company_ids : nc.company_ids,
                conv_id: cur.conv_id || nc.conv_id,
                conv_labels: (cur.conv_labels && cur.conv_labels.length > 0) ? cur.conv_labels : nc.conv_labels,
                messages: nextMsgs,
                searchMatchMeta: effectiveIncomingMeta || cur.searchMatchMeta
              };
              changed = true;
            }
          }
        });

        if (changed) {
          existingContacts.sort((a, b) => getEffectiveContactTime(b) - getEffectiveContactTime(a));
        }

        return {
          ...(changed ? { contacts: existingContacts } : {}),
          ...flags
        };
      });
    };

    const buildContactEntries = (
      dbContactsList: any[],
      dbConvsList: any[],
      dbMsgsList: any[],
      metaResolver: (dbC: any, conv: any) => SearchMatchMeta
    ): ContactType[] => {
      const convsByContact = new Map<string, any[]>();
      (dbConvsList || []).forEach((cv: any) => {
        if (!cv?.contact_id) return;
        const arr = convsByContact.get(cv.contact_id) || [];
        arr.push(cv);
        convsByContact.set(cv.contact_id, arr);
      });

      const msgsByConv = new Map<string, any[]>();
      (dbMsgsList || []).forEach((m: any) => {
        if (!m?.conversation_id) return;
        const arr = msgsByConv.get(m.conversation_id) || [];
        arr.push(m);
        msgsByConv.set(m.conversation_id, arr);
      });

      const results: ContactType[] = [];
      const emittedIds = new Set<string>();

      for (const dbC of dbContactsList) {
        const rawConvs = convsByContact.get(dbC.id) || [];
        const allowedConvs = rawConvs.filter((cv: any) =>
          isAllowedInstance(cv.instance_id) && matchesSelectedChannel(cv.instance_id)
        );

        // NUNCA usar 'all' como ID de instância; quando 'Todas as Caixas', preservar instância real da conversa
        const targetConvs: Array<any | null> = [];
        if (hasSpecificSingleFilter && activeFilter) {
          const singleUuid = instanceCache.getId(activeFilter) || activeFilter;
          const exactSingleConv = allowedConvs.find((cv: any) => cv.instance_id === singleUuid || cv.instance_id === activeFilter);
          if (exactSingleConv) {
            targetConvs.push(exactSingleConv);
          } else if (scope !== 'messages') {
            targetConvs.push(null);
          }
        } else if (allowedConvs.length > 0) {
          // Em "Todas as Caixas" ou multi-seleção, mantém a conversa mais relevante por instância permitida
          const seenInsts = new Set<string>();
          for (const cv of allowedConvs) {
            const instKey = cv.instance_id || 'default';
            if (!seenInsts.has(instKey)) {
              seenInsts.add(instKey);
              targetConvs.push(cv);
            }
          }
        } else if (rawConvs.length === 0 && !hasSpecificSingleFilter && selectedFilters.length === 0) {
          if (isAllowedInstance(dbC.instance_id)) {
            targetConvs.push(null);
          }
        } else if (scope !== 'messages' && selectedFilters.length > 0) {
          // Multi-seleção de caixas: permite encontrar contatos da agenda mesmo que ainda não tenham conversa aberta nas caixas filtradas
          targetConvs.push(null);
        }

        for (const conv of targetConvs) {
          const realConvInst = conv?.instance_id || null;
          const fallbackSingleInst = (hasSpecificSingleFilter && activeFilter)
            ? (instanceCache.getId(activeFilter) || activeFilter)
            : (selectedFilters.length > 0
                ? (instanceCache.getId(selectedFilters[0]) || selectedFilters[0])
                : (dbC.instance_id && dbC.instance_id !== 'all' ? dbC.instance_id : null));
          const resolvedInstId = realConvInst || fallbackSingleInst;

          if (!isValidSearchContact(dbC, Boolean(conv))) continue;
          if (!isAllowedInstance(resolvedInstId)) continue;

          const compositeId = resolvedInstId ? `${dbC.id}_${resolvedInstId}` : dbC.id;
          if (emittedIds.has(compositeId)) continue;
          emittedIds.add(compositeId);

          const rawMsgs = conv ? (msgsByConv.get(conv.id) || []) : [];
          const mappedMessages: MessageType[] = rawMsgs.map((m: any) => {
            const dbErrMsg = m.metadata?.error_message || m.raw_payload?.error_message || m.raw_payload?.metadata?.error_message || undefined;
            return {
              id: m.id || Math.random().toString(),
              whatsapp_id: m.whatsapp_message_id,
              text: m.text_content,
              sender: m.sender_type,
              timestamp: new Date(m.timestamp),
              mediaUrl: m.media_url,
              mediaType: m.message_type,
              mediaMetadata: m.media_metadata || undefined,
              status: m.status,
              errorMessage: dbErrMsg,
              ...(m.metadata || dbErrMsg ? { metadata: { ...(m.metadata || {}), ...(dbErrMsg ? { error_message: dbErrMsg } : {}) } } : {}),
              transcription: m.transcription,
              payload: m.raw_payload || m.payload,
              raw_payload: m.raw_payload || m.payload
            };
          }).sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

          const mappedLabels = Array.isArray(conv?.conversation_labels)
            ? conv.conversation_labels.map((cl: any) => cl?.tenant_labels || cl).filter((l: any) => l && l.name)
            : [];

          const lastActivityIso = conv?.last_message_at || conv?.updated_at || dbC.created_at;
          const matchMeta = metaResolver(dbC, conv);

          results.push({
            ...dbC,
            id: compositeId,
            conv_id: conv?.id || undefined,
            avatar: dbC.profile_picture_url || '',
            messages: mappedMessages,
            unread: conv?.unread_count || 0,
            last_message_at: lastActivityIso,
            lastMsgTimestamp: lastActivityIso ? new Date(lastActivityIso).getTime() : new Date(dbC.created_at).getTime(),
            is_pinned: conv?.is_pinned || false,
            is_favorite: conv?.is_favorite || false,
            conv_status: conv?.status || (mappedMessages.length > 0 ? 'pending' : 'no_conversation'),
            bot_status: dbC.bot_status || (conv?.ai_paused ? 'paused' : 'active'),
            ai_paused: dbC.bot_status === 'paused' || Boolean(conv?.ai_paused),
            ai_paused_manually: dbC.bot_status === 'paused' || Boolean(conv?.ai_paused_manually),
            snoozed_until: conv?.snoozed_until,
            snoozed_at: conv?.snoozed_at,
            snoozed_by: conv?.snoozed_by,
            priority: conv?.priority,
            assigned_to: conv?.assigned_to,
            conv_labels: mappedLabels,
            instance_id: resolvedInstId,
            isSearchResult: true,
            searchMatchMeta: matchMeta
          } as ContactType);
        }
      }

      return results;
    };

    const accumulatedForCache: ContactType[] = [];

    try {
      const safeTerm = sanitizePostgrestTerm(trimmed);
      const digitsTerm = extractSearchDigits(trimmed);

      // FASE 1 (Rápida ~120ms): Contatos e Empresas vinculadas
      if (shouldSearchContactsOrCompanies && safeTerm.length >= 2) {
        const contactClauses: string[] = [];
        if (scope === 'contact' || scope === 'all') {
          contactClauses.push(
            `name.ilike.%${safeTerm}%`,
            `custom_name.ilike.%${safeTerm}%`,
            `fantasy_name.ilike.%${safeTerm}%`,
            `phone.ilike.%${safeTerm}%`,
            `whatsapp_jid.ilike.%${safeTerm}%`,
            `document_number.ilike.%${safeTerm}%`
          );
        } else {
          // scope === 'company'
          contactClauses.push(
            `fantasy_name.ilike.%${safeTerm}%`,
            `document_number.ilike.%${safeTerm}%`,
            `name.ilike.%${safeTerm}%`,
            `custom_name.ilike.%${safeTerm}%`
          );
        }
        if (digitsTerm.length >= 4 && digitsTerm !== safeTerm) {
          contactClauses.push(`phone.ilike.%${digitsTerm}%`, `document_number.ilike.%${digitsTerm}%`);
        }

        const directQuery = supabase
          .from('contacts')
          .select('*')
          .eq('tenant_id', tenantId)
          .or(contactClauses.join(','))
          .limit(50);

        const hintCompanyIds = (scope === 'company' || scope === 'all') && Array.isArray(options?.companyIdsHint)
          ? options!.companyIdsHint.filter(id => isValidUuid(id)).slice(0, 30)
          : [];

        const linkedByHintPromise = hintCompanyIds.length > 0
          ? supabase.from('contacts').select('*').eq('tenant_id', tenantId).overlaps('company_ids', hintCompanyIds).limit(50)
          : Promise.resolve({ data: [] as any[], error: null });

        const [{ data: directRows }, { data: hintLinkedRows }] = await Promise.all([directQuery, linkedByHintPromise]);
        if (requestSeq !== latestGlobalSearchSeq) return;

        // Se achou registros de empresa direta ainda não presentes em hintCompanyIds, busca contatos vinculados via company_ids
        const directCompanyIds = (scope === 'company' || scope === 'all')
          ? (directRows || [])
              .filter((r: any) => r.document_type === 'cnpj' || Boolean(r.fantasy_name))
              .map((r: any) => r.id)
              .filter((id: string) => isValidUuid(id) && !hintCompanyIds.includes(id))
              .slice(0, 25)
          : [];

        let extraLinkedRows: any[] = [];
        if (directCompanyIds.length > 0) {
          const { data: exLinked } = await supabase
            .from('contacts')
            .select('*')
            .eq('tenant_id', tenantId)
            .overlaps('company_ids', directCompanyIds)
            .limit(40);
          extraLinkedRows = exLinked || [];
          if (requestSeq !== latestGlobalSearchSeq) return;
        }

        const mergedContactMap = new Map<string, any>();
        [...(directRows || []), ...(hintLinkedRows || []), ...extraLinkedRows].forEach((r: any) => {
          if (r?.id && !mergedContactMap.has(r.id)) {
            if (scope === 'company') {
              const allMatchedCompIds = new Set([...hintCompanyIds, ...directCompanyIds]);
              const isDirectCompany = r.document_type === 'cnpj' || Boolean(r.fantasy_name);
              const isLinkedToMatchedCompany = Array.isArray(r.company_ids) && r.company_ids.some((cid: string) => allMatchedCompIds.has(cid));
              if (!isDirectCompany && !isLinkedToMatchedCompany) return;
            }
            mergedContactMap.set(r.id, r);
          }
        });

        const phase1Contacts = Array.from(mergedContactMap.values());
        if (phase1Contacts.length > 0) {
          const cIds = phase1Contacts.map(c => c.id);
          const { data: dbConvs } = await supabase
            .from('conversations')
            .select('*, conversation_labels(label_id, tenant_labels(*))')
            .eq('tenant_id', tenantId)
            .in('contact_id', cIds)
            .order('last_message_at', { ascending: false })
            .limit(120);

          if (requestSeq !== latestGlobalSearchSeq) return;

          const convIds = (dbConvs || []).map(cv => cv.id).slice(0, 80);
          const { data: dbMsgs } = convIds.length > 0
            ? await supabase
                .from('messages')
                .select('id, whatsapp_message_id, conversation_id, text_content, transcription, message_type, timestamp, sender_type, status')
                .in('conversation_id', convIds)
                .order('timestamp', { ascending: false })
                .limit(150)
            : { data: [] };

          if (requestSeq !== latestGlobalSearchSeq) return;

          const builtPhase1 = buildContactEntries(phase1Contacts, dbConvs || [], dbMsgs || [], (dbC) => ({
            normalizedTerm: normTerm,
            rawTerm: trimmed,
            source: scope === 'company' || Boolean(dbC.fantasy_name && normalizeSearchText(dbC.fantasy_name).includes(normTerm))
              ? 'company'
              : 'contact'
          }));

          accumulatedForCache.push(...builtPhase1);
          mergeBatchIntoStore(builtPhase1, {
            isSearchingGlobally: false,
            isSearchingMessages: shouldSearchDeepMessages
          });
        } else if (!shouldSearchDeepMessages) {
          set((s) => (requestSeq === latestGlobalSearchSeq ? { isSearchingGlobally: false, isSearchingMessages: false } : s));
        } else {
          set((s) => (requestSeq === latestGlobalSearchSeq ? { isSearchingGlobally: false } : s));
        }
      }

      // FASE 2 (Profunda e Resiliente): Full-Text Search indexado em todo o histórico (~130ms) + Janela curta (14d) com ILIKE para substrings exatas (elimina Timeout HTTP 8000ms em tenants de alto volume)
      if (shouldSearchDeepMessages && safeTerm.length >= 3) {
        if (requestSeq !== latestGlobalSearchSeq) return;

        const since14DaysIso = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
        const canRunFts = /[a-zA-ZÀ-ÿ0-9]{3,}/.test(safeTerm);

        const ftsMsgQuery = canRunFts
          ? supabase
              .from('messages')
              .select('id, whatsapp_message_id, conversation_id, text_content, transcription, message_type, timestamp, sender_type, status, instance_id')
              .eq('tenant_id', tenantId)
              .neq('sender_type', 'system')
              .textSearch('text_content', safeTerm, { config: 'portuguese', type: 'plain' })
              .order('timestamp', { ascending: false })
              .limit(30)
          : Promise.resolve({ data: [] as any[], error: null });

        const recentMsgQuery = supabase
          .from('messages')
          .select('id, whatsapp_message_id, conversation_id, text_content, transcription, message_type, timestamp, sender_type, status, instance_id')
          .eq('tenant_id', tenantId)
          .neq('sender_type', 'system')
          .gte('timestamp', since14DaysIso)
          .ilike('text_content', `%${safeTerm}%`)
          .order('timestamp', { ascending: false })
          .limit(25);

        const notesQuery = supabase
          .from('contact_notes')
          .select('id, contact_id, content, created_at')
          .eq('tenant_id', tenantId)
          .ilike('content', `%${safeTerm}%`)
          .order('created_at', { ascending: false })
          .limit(15);

        const [{ data: ftsMsgs, error: ftsErr }, { data: recentMsgs, error: msgErr }, { data: matchedNotes }] = await Promise.all([
          ftsMsgQuery,
          recentMsgQuery,
          notesQuery
        ]);
        if (requestSeq !== latestGlobalSearchSeq) return;
        if (msgErr && ftsErr) {
          console.warn('[searchGlobalContacts] Erro na busca recente de mensagens:', msgErr.message || msgErr);
        }

        const seenMsgIds = new Set<string>();
        const matchedMsgs: any[] = [];
        for (const m of [...(recentMsgs || []), ...(ftsMsgs || [])]) {
          if (m?.id && !seenMsgIds.has(m.id) && !isSystemAuditMessage(m)) {
            seenMsgIds.add(m.id);
            matchedMsgs.push(m);
          }
        }
        matchedMsgs.sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());

        const bestMsgByConv = new Map<string, any>();
        (matchedMsgs || []).forEach((m: any) => {
          if (m?.conversation_id && !bestMsgByConv.has(m.conversation_id)) {
            bestMsgByConv.set(m.conversation_id, m);
          }
        });

        const bestNoteByContact = new Map<string, any>();
        (matchedNotes || []).forEach((n: any) => {
          if (n?.contact_id && !bestNoteByContact.has(n.contact_id)) {
            bestNoteByContact.set(n.contact_id, n);
          }
        });

        const msgConvIds = Array.from(bestMsgByConv.keys());
        const noteContactIds = Array.from(bestNoteByContact.keys());

        if (msgConvIds.length > 0 || noteContactIds.length > 0) {
          const [convsByMsgRes, convsByNoteRes] = await Promise.all([
            msgConvIds.length > 0
              ? supabase
                  .from('conversations')
                  .select('*, conversation_labels(label_id, tenant_labels(*))')
                  .eq('tenant_id', tenantId)
                  .in('id', msgConvIds)
              : Promise.resolve({ data: [] as any[] }),
            noteContactIds.length > 0
              ? supabase
                  .from('conversations')
                  .select('*, conversation_labels(label_id, tenant_labels(*))')
                  .eq('tenant_id', tenantId)
                  .in('contact_id', noteContactIds)
                  .order('last_message_at', { ascending: false })
              : Promise.resolve({ data: [] as any[] })
          ]);

          if (requestSeq !== latestGlobalSearchSeq) return;

          const allPhase2ConvsMap = new Map<string, any>();
          [...(convsByMsgRes.data || []), ...(convsByNoteRes.data || [])].forEach((cv: any) => {
            if (cv?.id && !allPhase2ConvsMap.has(cv.id)) {
              allPhase2ConvsMap.set(cv.id, cv);
            }
          });
          const phase2Convs = Array.from(allPhase2ConvsMap.values()).filter((cv: any) =>
            isAllowedInstance(cv.instance_id) && matchesSelectedChannel(cv.instance_id)
          );

          const phase2ContactIds = Array.from(new Set([
            ...phase2Convs.map((cv: any) => cv.contact_id).filter(Boolean),
            ...noteContactIds
          ]));

          if (phase2ContactIds.length > 0) {
            const { data: phase2Contacts } = await supabase
              .from('contacts')
              .select('*')
              .eq('tenant_id', tenantId)
              .in('id', phase2ContactIds);

            if (requestSeq !== latestGlobalSearchSeq) return;

            const builtPhase2 = buildContactEntries(
              phase2Contacts || [],
              phase2Convs,
              matchedMsgs || [],
              (dbC, conv) => {
                const msgHit = conv ? bestMsgByConv.get(conv.id) : null;
                if (msgHit) {
                  const textSource = normalizeSearchText(msgHit.text_content).includes(normTerm)
                    ? msgHit.text_content
                    : (msgHit.transcription || msgHit.text_content);
                  return {
                    normalizedTerm: normTerm,
                    rawTerm: trimmed,
                    source: 'message',
                    matchedText: extractMatchSnippet(textSource, trimmed, 78),
                    matchedTimestamp: msgHit.timestamp || null,
                    matchedMessageId: msgHit.id || null,
                    matchedConversationId: conv?.id || null,
                    matchedSenderType: msgHit.sender_type || null
                  };
                }
                const noteHit = bestNoteByContact.get(dbC.id);
                return {
                  normalizedTerm: normTerm,
                  rawTerm: trimmed,
                  source: 'note',
                  matchedText: extractMatchSnippet(noteHit?.content || '', trimmed, 78),
                  matchedTimestamp: noteHit?.created_at || null,
                  matchedMessageId: noteHit?.id || null,
                  matchedConversationId: conv?.id || null
                };
              }
            );

            accumulatedForCache.push(...builtPhase2);
            mergeBatchIntoStore(builtPhase2, { isSearchingGlobally: false, isSearchingMessages: false });
          }
        }
      }

      if (requestSeq === latestGlobalSearchSeq) {
        if (globalSearchCache.size >= 40) {
          const oldestKey = globalSearchCache.keys().next().value;
          if (oldestKey) globalSearchCache.delete(oldestKey);
        }
        globalSearchCache.set(cacheKey, { timestamp: Date.now(), contacts: accumulatedForCache });
        set({ isSearchingGlobally: false, isSearchingMessages: false });
      }
    } catch (e) {
      console.error('Global search failed', e);
      if (requestSeq === latestGlobalSearchSeq) {
        set({ isSearchingGlobally: false, isSearchingMessages: false });
      }
    }
  },

  fetchInitialData: async () => {
    let tenant = get().tenantInfo;
    const resolvedTenantId = tenant?.id || (typeof window !== 'undefined' ? (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')) : null);
    if (!resolvedTenantId) {
      set({ isChannelLoading: false });
      return;
    }
    if (!tenant) {
      const cachedName = typeof window !== 'undefined' ? (localStorage.getItem('current_tenant_name') || sessionStorage.getItem('current_tenant_name')) : null;
      tenant = {
        id: resolvedTenantId,
        name: (cachedName && cachedName !== 'Carregando...') ? cachedName : 'X-Point Soluções'
      } as any;
      set({ tenantInfo: tenant });
    }

    const activeChannel = get().activeChannelFilter;
    const currentFetchKey = `${tenant.id}_${activeChannel || 'ALL'}`;
    if (inFlightInitialDataPromise && inFlightInitialDataKey === currentFetchKey) {
      return inFlightInitialDataPromise;
    }

    const contactsCacheKey = `cached_contacts_snapshot_${currentFetchKey}`;
    if (typeof window !== 'undefined' && get().contacts.length === 0) {
      try {
        const rawSnapshot = localStorage.getItem(contactsCacheKey);
        const parsedSnapshot = rawSnapshot ? JSON.parse(rawSnapshot) : null;
        if (Array.isArray(parsedSnapshot) && parsedSnapshot.length > 0) {
          const snapshotValidTokens = buildTenantInstanceTokenSet(get().rawInstances || []);
          const hydratedSnapshot = sanitizeContactsForActiveTenant(
            parsedSnapshot.map((c: any) => ({
              ...c,
              isSearchResult: false,
              searchMatchMeta: null,
              messages: Array.isArray(c.messages)
                ? c.messages.map((m: any) => ({
                    ...m,
                    timestamp: m?.timestamp ? new Date(m.timestamp) : new Date()
                  }))
                : []
            })),
            {
              activeTenantId: tenant.id,
              validTenantInstanceTokens: snapshotValidTokens,
              resolveCachedId: (id) => instanceCache.getId(id)
            }
          );
          if (hydratedSnapshot.length > 0) {
            set({ contacts: hydratedSnapshot });
          }
        }
      } catch (_) {}
    }

    // Safety fallback timeout to prevent infinite skeleton loader state if network fails
    const safetyTimer = setTimeout(() => {
      if (get().isChannelLoading) {
        console.warn('[fetchInitialData] Fallback safety timeout reached. Clearing loading state.');
        set({ isChannelLoading: false });
      }
    }, 12000);

    const runFetch = (async () => {
    try {
      // Disparar buscas auxiliares de forma concorrente e não-bloqueante em background (cooldown de 120s para evitar sobrecarga)
      const nowSupport = Date.now();
      if (nowSupport - lastSupportFetchAt > 120000) {
        lastSupportFetchAt = nowSupport;
        Promise.allSettled([
          get().fetchAutomations(),
          get().fetchTenantLabels(),
          get().fetchQuickReplies(),
          get().fetchAppointments(),
          get().fetchCrmBoards(),
          (async () => {
            try {
              const email = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
              if (email) {
                const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
                const dbClient = session ? supabase : masterSupabase;
                const { data: userData } = await dbClient.from('tenant_users')
                  .select('settings')
                  .eq('email', email)
                  .eq('tenant_id', tenant.id)
                  .maybeSingle();

                if (userData && userData.settings) {
                  set({ userSettings: userData.settings });
                }
              }
            } catch (err) {
              console.warn('Erro ao carregar settings do usuario:', err);
            }
          })(),
          (async () => {
            try {
              const { data: appVersionData } = await supabase.from('app_version').select('*').order('deploy_date', { ascending: false }).limit(1).maybeSingle();
              if (appVersionData) {
                set({ appVersion: { version: appVersionData.version, deploy_date: appVersionData.deploy_date } });
              }
            } catch (err) {
              console.warn('Erro ao carregar versao do app:', err);
            }
          })()
        ]);
      }

      // 1. Puxa as conversas recentes, garantindo a mesma ordem do WhatsApp Web
      let convQuery = supabase.from('conversations')
        .select('*, conversation_labels(tenant_labels(*))')
        .eq('tenant_id', tenant.id);

      if (activeChannel) {
        const resolvedChannelUuid = instanceCache.getId(activeChannel) || (await resolveInstanceUuid(tenant.id, activeChannel)) || activeChannel;
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resolvedChannelUuid);
        if (isUuid) {
          convQuery = convQuery.eq('instance_id', resolvedChannelUuid);
        }
      }

      // Puxa até 300 conversas mais recentes + conjunto autoritativo completo de tickets não resolvidos de TODAS as caixas + tarefas CRM ativas em paralelo
      const [activeConvsRes, openTenantConvsRes, activeTasksRes] = await Promise.all([
        convQuery
          .order('is_pinned', { ascending: false })
          .order('last_message_at', { ascending: false })
          .limit(300),
        supabase.from('conversations')
          .select('*, conversation_labels(tenant_labels(*))')
          .eq('tenant_id', tenant.id)
          .neq('status', 'resolved')
          .neq('status', 'closed')
          .order('last_message_at', { ascending: false })
          .limit(500),
        supabase.from('contact_notes')
          .select('*')
          .eq('tenant_id', tenant.id)
          .eq('is_task', true)
          .eq('task_completed', false)
      ]);

      const authoritativeOpenRows = openTenantConvsRes?.data || [];
      const isAuthoritativeOpenSetComplete = !openTenantConvsRes?.error && authoritativeOpenRows.length < 500;
      const authoritativeOpenConvIds = new Set<string>(
        authoritativeOpenRows.map((cv: any) => cv?.id).filter(Boolean)
      );

      const rawDbConvs = [
        ...(activeConvsRes.data || []),
        ...authoritativeOpenRows
      ];
      const seenConvIds = new Set<string>();
      const dbConvs = rawDbConvs.filter(cv => {
        if (!cv || !cv.id || seenConvIds.has(cv.id)) return false;
        seenConvIds.add(cv.id);
        return true;
      });

      if (!dbConvs || dbConvs.length === 0) {
        set({ isChannelLoading: false });
        return;
      }

      const contactIds = dbConvs.map(cv => cv.contact_id);

      // 2. Puxa os contatos em Lotes (Chunks) PARALELIZADOS com Promise.all para máxima performance
      const chunkSize = 150;
      const chunkPromises = [];
      for (let i = 0; i < contactIds.length; i += chunkSize) {
        const chunk = contactIds.slice(i, i + chunkSize);
        chunkPromises.push(
          supabase.from('contacts')
            .select('*')
            .eq('tenant_id', tenant.id)
            .in('id', chunk)
        );
      }

      const chunkResults = await Promise.all(chunkPromises);
      let dbContacts: any[] = [];
      for (const res of chunkResults) {
        if (res.data) {
          dbContacts = dbContacts.concat(res.data);
        }
        if (res.error) {
          console.warn('Erro ao buscar dbContacts chunk', res.error);
        }
      }

      // Puxar também contatos de todos os grupos de WhatsApp ativados nas caixas
      const rawInstsForGroups = get().rawInstances || [];
      const enabledGroupJids = new Set<string>();
      rawInstsForGroups.forEach((inst: any) => {
        if (Array.isArray(inst.settings?.enabled_groups)) {
          inst.settings.enabled_groups.forEach((jid: string) => {
            if (jid && jid.endsWith('@g.us')) enabledGroupJids.add(jid);
          });
        }
      });

      if (enabledGroupJids.size > 0) {
        try {
          const { data: grpContacts } = await supabase
            .from('contacts')
            .select('*')
            .eq('tenant_id', tenant.id)
            .in('whatsapp_jid', Array.from(enabledGroupJids));

          if (grpContacts && grpContacts.length > 0) {
            grpContacts.forEach(gc => {
              if (!dbContacts.some(c => c.id === gc.id || c.whatsapp_jid === gc.whatsapp_jid)) {
                dbContacts.push(gc);
              }
            });
          }
        } catch (e) {
          console.warn('Erro ao carregar contatos de grupos habilitados:', e);
        }
      }

      // Tarefas CRM ativas já carregadas no Promise.all inicial
      const dbActiveTasks: any[] = activeTasksRes?.data || [];

      if (dbContacts && dbContacts.length > 0) {
        // RBAC: Se for agente, só carrega contatos de instâncias permitidas
        let allowedInstances: string[] = [];
        const roleStr = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_role') || localStorage.getItem('current_user_role')) : null;
        const allowedStr = typeof window !== 'undefined' ? (sessionStorage.getItem('allowed_instances') || localStorage.getItem('allowed_instances')) : null;
        const loggedEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')) : null;
        const isRonaldo = loggedEmail?.toLowerCase() === 'ronaldo.xpointsolucoes@gmail.com';
        if (allowedStr) {
          try { allowedInstances = JSON.parse(allowedStr); } catch (e) { }
        }

        // VALIDAÇÃO INTELIGENTE APPWEB: Filtra contatos que não tem telefone válido ou são LIDs de sistema (fantasma)
        const validContacts = dbContacts.filter(c => {
          const jid = c.whatsapp_jid || '';
          const phone = c.phone || '';
          if (jid.includes('@lid') || jid.includes('undefined') || jid.includes('null')) return false; // Bloqueia LIDs e undefined/null
          if (phone === 'undefined' || phone === 'null' || !phone) return false;
          const isGroup = jid.endsWith('@g.us');
          if (phone.length > 15 && !phone.includes('+') && !isGroup) return false; // Provável ID mascarado
          return true;
        });

        // RBAC: Filtra as conversas pela instância permitida
        const isGlobalAdmin = roleStr === 'owner' || roleStr === 'admin';
        const validConvs = dbConvs.filter(conv => {
          const dbC = validContacts.find(c => c.id === conv.contact_id);
          if (!dbC) return false; // Ignora se perder integridade ou for LID bloqueado

          const effectiveInstanceId = conv.instance_id || dbC.instance_id;

          // --- FILTRO DE CONVERSAS FANTASMAS ---
          // Ignorar conversas vazias (sem mensagens nem data de interacao) no carregamento inicial para evitar poluição no painel.
          const isEmpty = !conv.last_message_preview && !conv.last_message_at && (conv.unread_count === 0 || !conv.unread_count);
          if (isEmpty) {
            return false;
          }
          // --- RBAC CENTRALIZADO E PROTEÇÃO DE CAIXAS ---
          if (effectiveInstanceId && !hasUserAccessToInstance(effectiveInstanceId)) {
            return false;
          }
          return true;
        });

        set((s) => {
          const validTenantTokens = buildTenantInstanceTokenSet(s.rawInstances || []);
          const newContacts = sanitizeContactsForActiveTenant([...s.contacts], {
            activeTenantId: tenant?.id,
            validTenantInstanceTokens: validTenantTokens,
            resolveCachedId: (id) => instanceCache.getId(id)
          });

          validConvs.forEach(conv => {
            const dbC = validContacts.find(c => c.id === conv.contact_id);
            if (!dbC) return; // Segurança extra
            if (validTenantTokens.size > 0 && conv.instance_id && !isInstanceOwnedByTenantTokens(conv.instance_id, validTenantTokens, (id) => instanceCache.getId(id))) {
              return;
            }

            const phoneMatch = dbC.phone || (dbC.whatsapp_jid ? dbC.whatsapp_jid.split('@')[0] : null);
            const effectiveInst = conv.instance_id || dbC.instance_id || 'default';
            const compositeId = dbC.id + '_' + effectiveInst;

            const idx = newContacts.findIndex(c => {
              if (!canMergeExistingWithIncomingContact(c as any, dbC, tenant?.id)) return false;
              if (c.id === compositeId) return true;
              const cInst = c.instance_id || (c.id.includes('_') ? c.id.split('_')[1] : null);
              if (cInst && effectiveInst && cInst !== 'default' && effectiveInst !== 'default' && cInst !== effectiveInst) {
                return false;
              }
              return getRealContactId(c.id) === dbC.id || (c.phone && phoneMatch && isSameBrPhone(c.phone, phoneMatch));
            });

            const tname = tenant?.name || '';
            let finalName = dbC.custom_name || dbC.name || dbC.push_name || phoneMatch || dbC.phone;
            if (!dbC.custom_name) {
              finalName = sanitizeContactName(finalName, phoneMatch || dbC.phone, tname) || finalName;
            }

            const fallbackAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(finalName)}&background=random&color=fff`;

            const preview = conv.last_message_preview || '';
            const unread = conv.unread_count || 0;
            const isFavorite = conv.is_favorite || false;
            // Garante a prioridade absoluta pro is_pinned da conversa (já que WA fixa conversas, não contatos globalmente)
            const isPinned = conv.is_pinned !== undefined ? conv.is_pinned : dbC.is_pinned;
            // Se não tiver last_message_at (muito raro), usa a data de criação do contato
            const ts = conv.last_message_at ? new Date(conv.last_message_at).getTime() : new Date(dbC.created_at).getTime();

            if (idx !== -1) {
              const existing = newContacts[idx];
              const finalCustomName = dbC.custom_name || existing.custom_name;
              let finalName = finalCustomName || dbC.name || existing.name;
              if (!finalCustomName) {
                finalName = sanitizeContactName(finalName, phoneMatch || dbC.phone, tname) || finalName;
              }

              const avatarFallback = `https://ui-avatars.com/api/?name=${encodeURIComponent(finalName || dbC.phone)}&background=random&color=fff`;

              const recentResolvedTs = Math.max(
                conv.id ? (recentlyResolvedConvAt.get(conv.id) || 0) : 0,
                recentlyResolvedConvAt.get(`${dbC.id}_${effectiveInst}`) || 0
              );
              const mergedFields = resolveInitialDataMergeFields({
                existing,
                dbContact: dbC,
                conv,
                ts,
                recentResolvedAt: recentResolvedTs
              });

              newContacts[idx] = {
                ...existing,
                ...dbC,
                customer_profile: mergeIncomingCustomerProfile(existing.customer_profile, dbC.customer_profile),
                id: existing.id || compositeId,
                custom_name: finalCustomName,
                name: finalName,
                avatar: dbC.profile_picture_url || (existing.avatar?.includes('ui-avatars') ? avatarFallback : (existing.avatar || avatarFallback)),
                unread: mergedFields.unread,
                is_favorite: mergedFields.is_favorite,
                is_pinned: mergedFields.is_pinned,
                lastMsgTimestamp: mergedFields.lastMsgTimestamp,
                messages: existing.messages || [],
                conv_status: mergedFields.conv_status,
                snoozed_until: mergedFields.snoozed_until,
                snoozed_at: mergedFields.snoozed_at,
                snoozed_by: mergedFields.snoozed_by,
                priority: mergedFields.priority,
                assigned_to: mergedFields.assigned_to,
                conv_labels: (() => {
                  if (mergedFields.keepExistingMetadata) return existing.conv_labels || [];
                  const fromConv = Array.isArray(conv.conversation_labels)
                    ? conv.conversation_labels.map((cl: any) => cl?.tenant_labels).filter(Boolean)
                    : [];
                  const fromTags = Array.isArray(dbC.tags) && Array.isArray(s.tenantLabels)
                    ? s.tenantLabels.filter((tl: any) => dbC.tags.includes(tl.id))
                    : [];
                  const mergedMap = new Map<string, any>();
                  for (const lbl of [...fromConv, ...fromTags]) {
                    if (lbl?.id && !mergedMap.has(lbl.id)) mergedMap.set(lbl.id, lbl);
                  }
                  return mergedMap.size > 0 ? Array.from(mergedMap.values()) : (existing.conv_labels || []);
                })(),
                instance_id: conv.instance_id || dbC.instance_id || existing.instance_id || null,
                conv_id: mergedFields.conv_id,
                ai_paused: mergedFields.ai_paused,
                ai_paused_manually: mergedFields.ai_paused_manually,
                bot_status: dbC.bot_status || (conv.ai_paused ? 'paused' : 'active'),
                bot_paused_until: dbC.bot_paused_until || null
              };

              // Injeta um preview fake se messages tiver vazio e tem preview no banco 
              if (newContacts[idx].messages.length === 0 && preview) {
                newContacts[idx].messages = [{
                  id: 'preview-' + conv.id,
                  text: preview,
                  sender: 'client',
                  timestamp: new Date(ts)
                }];
              }
            } else {
              const finalCustomName = dbC.custom_name;
              let finalName = finalCustomName || dbC.name || dbC.push_name || phoneMatch || dbC.phone;
              if (!finalCustomName) {
                finalName = sanitizeContactName(finalName, phoneMatch || dbC.phone, tname) || finalName;
              }
              const avatarFallback = `https://ui-avatars.com/api/?name=${encodeURIComponent(finalName || dbC.phone)}&background=random&color=fff`;

              const initialConvLabels = (() => {
                const fromConv = Array.isArray(conv.conversation_labels)
                  ? conv.conversation_labels.map((cl: any) => cl?.tenant_labels).filter(Boolean)
                  : [];
                const fromTags = Array.isArray(dbC.tags) && Array.isArray(s.tenantLabels)
                  ? s.tenantLabels.filter((tl: any) => dbC.tags.includes(tl.id))
                  : [];
                const mergedMap = new Map<string, any>();
                for (const lbl of [...fromConv, ...fromTags]) {
                  if (lbl?.id && !mergedMap.has(lbl.id)) mergedMap.set(lbl.id, lbl);
                }
                return Array.from(mergedMap.values());
              })();

              newContacts.push({
                ...dbC,
                id: compositeId,
                custom_name: finalCustomName,
                name: finalName,
                avatar: dbC.profile_picture_url || avatarFallback,
                messages: preview ? [{ id: 'preview-' + conv.id, text: preview, sender: 'client', timestamp: new Date(ts) }] : [],
                unread: unread,
                is_favorite: isFavorite,
                is_pinned: isPinned,
                lastMsgTimestamp: ts,
                timestamp: ts,
                conv_status: conv.status,
                snoozed_until: conv.snoozed_until,
                snoozed_at: conv.snoozed_at,
                snoozed_by: conv.snoozed_by,
                priority: conv.priority,
                assigned_to: conv.assigned_to,
                conv_labels: initialConvLabels,
                instance_id: conv.instance_id || dbC.instance_id || null,
                conv_id: conv.id,
                ai_paused: dbC.bot_status === 'paused' ? true : (conv.ai_paused || false),
                ai_paused_manually: dbC.bot_status === 'paused' ? true : (conv.ai_paused_manually || false),
                bot_status: dbC.bot_status || (conv.ai_paused ? 'paused' : 'active'),
                bot_paused_until: dbC.bot_paused_until || null
              });
            }
          });

          // CRM: Injeta mensagens das tarefas ativas carregadas no início para manter as badges da sidebar reativas de imediato
          newContacts.forEach(c => {
            const rawContactId = getRealContactId(c.id);
            const contactTasks = dbActiveTasks.filter(t => t.contact_id === rawContactId);

            contactTasks.forEach(task => {
              const alreadyHasTask = c.messages.some(m => m.id === task.id);
              if (!alreadyHasTask) {
                c.messages.push({
                  id: task.id,
                  text: task.text || '',
                  sender: 'internal_note',
                  mediaUrl: task.media_url || undefined,
                  mediaType: task.media_type || undefined,
                  mediaMetadata: task.media_metadata || undefined,
                  isTask: true,
                  assignedTo: task.assigned_to || undefined,
                  checklistItems: task.checklist_items || [],
                  taskCompleted: task.task_completed || false,
                  timestamp: new Date(task.created_at)
                });
              }
            });
          });

          const deduplicated: any[] = [];
          const seenIds = new Set();

          // Auto-cura multi-computador: reconcilia qualquer ticket local fantasma contra o conjunto autoritativo de conversas abertas no PostgreSQL
          const reconciledContacts = reconcileStaleLocalOpenTickets({
            contacts: newContacts,
            authoritativeOpenConvIds,
            isAuthoritativeComplete: isAuthoritativeOpenSetComplete,
            nowMs: Date.now()
          });

          // Força que todos os contatos no estado tenham ID composto, para evitar bugs de state antigo
          const normalizedContacts = reconciledContacts.map(c => {
            if (!String(c.id).includes('_')) {
              return { ...c, id: `${c.id}_${c.instance_id || 'default'}` };
            }
            return c;
          });

          // Mantém a ordem decrescente pra pegar sempre o mais recente em caso de duplicatas
          normalizedContacts.sort((a, b) => {
            return getEffectiveContactTime(b) - getEffectiveContactTime(a);
          });

          for (const c of normalizedContacts) {
            if (!seenIds.has(c.id)) {
              seenIds.add(c.id);
              deduplicated.push(c);
            }
          }

          if (typeof window !== 'undefined' && deduplicated.length > 0) {
            try {
              const compactSnapshot = deduplicated
                .filter((c) => !c?.isSearchResult)
                .slice(0, 60)
                .map(({ searchMatchMeta: _omitMeta, isSearchResult: _omitSearchFlag, ...c }) => ({
                  ...c,
                  messages: Array.isArray(c.messages) && c.messages.length > 0 ? [c.messages[c.messages.length - 1]] : []
                }));
              localStorage.setItem(contactsCacheKey, JSON.stringify(compactSnapshot));
            } catch (_) {}
          }

          return { contacts: deduplicated };
        });

        // Gatilho Automático: Busca capa na instância caso falte (após popular o state)
        const instanceName = tenant.evolution_instance_name;
        if (instanceName) {
          const missingDataContacts = dbContacts.filter(c =>
            !c.profile_picture_url
          );

          if (missingDataContacts.length > 0) {
            // Processa em background para não travar a UI
            setTimeout(() => {
              if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
              if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
              const storeState = get();
              missingDataContacts.forEach(c => {
                const jid = c.whatsapp_jid || (c.phone ? `${c.phone}@s.whatsapp.net` : null);
                if (jid) {
                  storeState.fetchContactPicture(c.id, jid, instanceName);
                }
              });
            }, 3000);
          }
        }
      }
    } catch (e) {
      console.error("Erro ao puxar initialDBContacts", e);
    } finally {
      clearTimeout(safetyTimer);
      set({ isChannelLoading: false });
      if (inFlightInitialDataKey === currentFetchKey) {
        inFlightInitialDataPromise = null;
        inFlightInitialDataKey = '';
      }
    }
    })();

    inFlightInitialDataPromise = runFetch;
    inFlightInitialDataKey = currentFetchKey;
    return runFetch;
  },

  fetchTenantConfig: async () => {
    if (inFlightTenantConfigPromise) {
      return inFlightTenantConfigPromise;
    }

    const runFetchTenantConfig = (async () => {
    try {
      let currentTenantId = (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id'));

      // Dispara busca imediata da empresa ativa em background apenas se tenantId ainda não foi hidratado no store
      if (currentTenantId && currentTenantId !== 'undefined' && currentTenantId !== 'null') {
        const existingTenant = get().tenantInfo;
        const needsEarlyHydration = !existingTenant || existingTenant.id !== currentTenantId || !existingTenant.settings;
        const cachedEarlyState = readCachedGlobalAiState(currentTenantId);
        if (cachedEarlyState && needsEarlyHydration) {
          set({
            globalAiEnabled: cachedEarlyState.enabled,
            globalAiAuditInfo: cachedEarlyState.audit
          });
        }
        if (needsEarlyHydration) {
          supabase.from('companies').select('*').eq('id', currentTenantId).maybeSingle().then(({ data: earlyTenantData }) => {
            if (earlyTenantData) {
              const resolvedEarly = resolveHydratedGlobalAiState({
                dbCompany: earlyTenantData,
                cachedState: readCachedGlobalAiState(earlyTenantData.id)
              });
              writeCachedGlobalAiState(earlyTenantData.id, resolvedEarly);
              const cur = get();
              const patch: any = {};
              if (haveTenantFieldsChanged(cur.tenantInfo, earlyTenantData)) {
                patch.tenantInfo = earlyTenantData;
              }
              const nextConnectedInst = earlyTenantData.evolution_api_instance || null;
              if (cur.connectedInstanceName !== nextConnectedInst) patch.connectedInstanceName = nextConnectedInst;
              if (cur.globalAiEnabled !== resolvedEarly.enabled) patch.globalAiEnabled = resolvedEarly.enabled;
              if (JSON.stringify(cur.globalAiAuditInfo || null) !== JSON.stringify(resolvedEarly.audit || null)) {
                patch.globalAiAuditInfo = resolvedEarly.audit;
              }
              if (Object.keys(patch).length > 0) set(patch);
              if (earlyTenantData.name && earlyTenantData.name !== 'Carregando...') {
                localStorage.setItem('current_tenant_name', earlyTenantData.name);
              }
            }
          }).catch(() => {});
        }
      }

      const { data: userData } = await supabase.auth.getUser();
      if (userData?.user?.id) {
        const userEmail = userData.user.email || localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
        let tuQuery = supabase
          .from('tenant_users')
          .select('tenant_id, allowed_companies')
          .eq('user_id', userData.user.id);

        if (userEmail) {
          tuQuery = tuQuery.ilike('email', userEmail);
        }

        const { data: tuList } = await tuQuery.limit(1);
        const tu = tuList && tuList.length > 0 ? tuList[0] : null;

        if (tu) {
          const allowedCompanies = Array.isArray(tu.allowed_companies) ? tu.allowed_companies : [];
          const allAllowed = Array.from(new Set([tu.tenant_id, ...allowedCompanies].filter(Boolean)));

          if (currentTenantId && allAllowed.includes(currentTenantId)) {
            // Mantém a empresa selecionada no dropdown
          } else if (allAllowed.length > 0) {
            currentTenantId = (tu.tenant_id && allAllowed.includes(tu.tenant_id)) ? tu.tenant_id : allAllowed[0];
            localStorage.setItem('current_tenant_id', currentTenantId);
            if (sessionStorage.getItem('current_tenant_id')) {
              sessionStorage.setItem('current_tenant_id', currentTenantId);
            }
          }
        }
      }

      if (!currentTenantId) return;

      let { data: tenantData } = await supabase.from('companies').select('*').eq('id', currentTenantId).maybeSingle();

      if (!tenantData) {
        const verified = await resolveVerifiedCompanyAuthorization(currentTenantId);
        if (verified.authorized && verified.companyRow) {
          tenantData = verified.companyRow;
        }
      }

      const cachedTenantAi = readCachedGlobalAiState(currentTenantId);
      const resolvedTenantAi = resolveHydratedGlobalAiState({
        dbCompany: tenantData,
        cachedState: cachedTenantAi
      });

      if (!tenantData && cachedTenantAi) {
        set({
          globalAiEnabled: resolvedTenantAi.enabled,
          globalAiAuditInfo: resolvedTenantAi.audit
        });
      }

      if (tenantData) {
        const previousTenantId = get().tenantInfo?.id;
        if (previousTenantId && previousTenantId !== tenantData.id) {
          instanceCache.clear();
          messagesMemoryCache.clear();
          contactUuidCache.clear();
          conversationMetadataCache.clear();
          globalSearchCache.clear();
        }
        const hadContactsLoaded = previousTenantId === tenantData.id && (get().contacts || []).length > 0;
        writeCachedGlobalAiState(tenantData.id, resolvedTenantAi);
        const curState = get();
        const tenantPatch: any = {};
        if (previousTenantId && previousTenantId !== tenantData.id) {
          tenantPatch.contacts = sanitizeContactsForActiveTenant(curState.contacts || [], {
            activeTenantId: tenantData.id
          });
          tenantPatch.rawInstances = [];
          tenantPatch.activeChatId = null;
        }
        if (haveTenantFieldsChanged(curState.tenantInfo, tenantData)) {
          tenantPatch.tenantInfo = tenantData;
        }
        const nextConnectedName = tenantData.evolution_api_instance || null;
        if (curState.connectedInstanceName !== nextConnectedName) {
          tenantPatch.connectedInstanceName = nextConnectedName;
        }
        if (curState.globalAiEnabled !== resolvedTenantAi.enabled) {
          tenantPatch.globalAiEnabled = resolvedTenantAi.enabled;
        }
        if (JSON.stringify(curState.globalAiAuditInfo || null) !== JSON.stringify(resolvedTenantAi.audit || null)) {
          tenantPatch.globalAiAuditInfo = resolvedTenantAi.audit;
        }
        if (Object.keys(tenantPatch).length > 0) {
          set(tenantPatch);
        }
        if (tenantData.name && tenantData.name !== 'Carregando...') {
          localStorage.setItem('current_tenant_name', tenantData.name);
        }

        // Pré-popular cache com todas as instâncias do tenant para máxima performance de mensagens
        try {
          let instQuery = supabase
            .from('whatsapp_instances')
            .select('id, display_name, api_key, status, phone_number, settings, tenant_id, ticket_mode, hide_ticket_modal');

          if (tenantData.evolution_api_instance) {
            instQuery = instQuery.or(`tenant_id.eq.${currentTenantId},id.eq.${tenantData.evolution_api_instance}`);
          } else {
            instQuery = instQuery.eq('tenant_id', currentTenantId);
          }

          const { data: rawFetchedInstances } = await instQuery;
          const instances = rawFetchedInstances
            ? filterInstancesForActiveTenant(rawFetchedInstances, currentTenantId, tenantData.evolution_api_instance)
            : null;

          if (instances) {
            const statusUpdates: Record<string, string> = {};
            instances.forEach(inst => {
              instanceCache.set(
                inst.id,
                inst.display_name || '',
                inst.api_key || '',
                inst.phone_number || '',
                inst.settings || {},
                { ticket_mode: Boolean(inst.ticket_mode), hide_ticket_modal: Boolean(inst.hide_ticket_modal) }
              );
              if (inst.status === 'connected') {
                statusUpdates[inst.id] = 'connected';
              } else if (inst.status) {
                // Aciona a checagem inteligente para instâncias offline inicialmente
                get().setInstanceStatus(inst.id, inst.status);
              }
            });
            const loadedTenantTokens = buildTenantInstanceTokenSet(instances);
            set(s => {
              const nextPatch: any = {};
              if (haveInstanceListsChanged(s.rawInstances || [], instances)) {
                nextPatch.rawInstances = instances;
              }
              // Auto-cura imediata: assim que rawInstances da empresa ativa é carregado,
              // remove qualquer card em memória/cache que pertença a uma caixa de outra empresa
              if (Array.isArray(s.contacts) && s.contacts.length > 0 && loadedTenantTokens.size > 0) {
                const sanitized = sanitizeContactsForActiveTenant(s.contacts, {
                  activeTenantId: currentTenantId,
                  validTenantInstanceTokens: loadedTenantTokens,
                  resolveCachedId: (id) => instanceCache.getId(id)
                });
                if (sanitized.length !== s.contacts.length) {
                  nextPatch.contacts = sanitized;
                  if (s.activeChatId && !sanitized.some((c: any) => c.id === s.activeChatId || c.conv_id === s.activeChatId)) {
                    nextPatch.activeChatId = null;
                  }
                }
              }
              const hasStatusDiff = Object.entries(statusUpdates).some(
                ([instId, st]) => s.instancesStatus[instId] !== st
              );
              if (hasStatusDiff) {
                nextPatch.instancesStatus = { ...s.instancesStatus, ...statusUpdates };
              }
              return Object.keys(nextPatch).length > 0 ? nextPatch : {};
            });

            // Se a caixa primária (evolution_api_instance) estiver offline ou vazia, mas existir outra caixa conectada no tenant, promove-a automaticamente
            const primaryInst = instances.find(i => i.id === tenantData.evolution_api_instance);
            const anyConnectedInst = instances.find(i => i.status === 'connected');
            if (anyConnectedInst && (!primaryInst || primaryInst.status !== 'connected')) {
              tenantData.evolution_api_instance = anyConnectedInst.id;
              if (get().connectedInstanceName !== anyConnectedInst.id) {
                set({ connectedInstanceName: anyConnectedInst.id });
              }
            }

            // Higienização multi-tenant: valida se activeChannelFilter ou selectedChannelFilters pertencem ao tenant ativo
            const validInstanceIds = new Set(instances.map(inst => inst.id));
            const curActive = get().activeChannelFilter;
            const curSelected = get().selectedChannelFilters || [];
            const hasOrphanActive = curActive && curActive !== 'all' && !validInstanceIds.has(curActive) && !instances.some(i => i.display_name === curActive);
            const hasOrphanSelected = curSelected.length > 0 && curSelected.some(id => !validInstanceIds.has(id));

            if (hasOrphanActive || hasOrphanSelected) {
              console.debug('[chatStore] Filtro de canal órfão de outro tenant detectado. Higienizando para Todas as Caixas...');
              get().clearChannelFilters();
            }
          }
        } catch (cacheErr) {
          console.warn("[fetchTenantConfig] Falha ao pré-popular cache de instâncias:", cacheErr);
        }

        if (tenantData.evolution_api_instance) {
          const { fetchEngineStatus } = await import('../services/whatsappEngine');

          const { data: instDataDB } = await supabase.from('whatsapp_instances').select('api_key, status').eq('id', tenantData.evolution_api_instance).maybeSingle();
          const apiKey = instDataDB?.api_key || '';

          try {
            const res = await fetchEngineStatus(currentTenantId, tenantData.evolution_api_instance, apiKey);
            const realSt = res?.data?.status || instDataDB?.status;
            const isConnected = realSt === 'connected' || realSt === 'connected_local';

            if (isConnected) {
              const wasConnected = get().evolutionConnected;
              if (!wasConnected || get().modalReason !== null || get().isOffline) {
                set({ evolutionConnected: true, modalReason: null, isOffline: false });
              }
              get().setInstanceStatus(tenantData.evolution_api_instance, realSt);
              if (!hadContactsLoaded || previousTenantId !== tenantData.id || !wasConnected) {
                get().fetchInitialData();
              }
            } else if (realSt === 'connecting') {
              if (get().evolutionConnected || get().isOffline) {
                set({ evolutionConnected: false, isOffline: false });
              }
              get().setInstanceStatus(tenantData.evolution_api_instance, 'connecting');
            } else {
              if (get().evolutionConnected || get().isOffline) {
                set({ evolutionConnected: false, isOffline: false });
              }
              get().setInstanceStatus(tenantData.evolution_api_instance, 'offline');
            }
          } catch (e: any) {
            if (e.message === 'Failed to fetch' || e.message?.includes('network') || e.message?.includes('fetch') || (typeof navigator !== 'undefined' && !navigator.onLine)) {
              if (!get().isOffline) set({ isOffline: true });
            } else {
              set({ evolutionConnected: false, modalReason: 'Servidor Node Offline - A API principal não está respondendo. O serviço pode estar em manutenção ou reiniciando.' });
            }
          }
        } else if (get().evolutionConnected) {
          set({ evolutionConnected: false });
        }
      }
    } catch (e) {
      console.error(e);
      set({ evolutionConnected: false, modalReason: 'Houve uma falha fatal na validação da sua empresa. Entre em contato com o suporte.' });
    } finally {
      if (inFlightTenantConfigPromise === runFetchTenantConfig) {
        inFlightTenantConfigPromise = null;
      }
    }
    })();

    inFlightTenantConfigPromise = runFetchTenantConfig;
    return runFetchTenantConfig;
  },

  updateTenantSettings: async (newSettings: any) => {
    const tenant = get().tenantInfo;
    if (!tenant) return;

    try {
      const { settings: confirmedSettings, previousSettings } = await persistCompanySettingsPatch(
        tenant.id,
        newSettings || {},
        tenant.settings || {}
      );

      // Redige chaves de API nos logs de auditoria para nunca gravar segredos em texto puro
      const redactSettingsForAudit = (obj: any) => {
        if (!obj || typeof obj !== 'object') return obj;
        const copy = { ...obj };
        if (copy.gemini_api_key) {
          copy.gemini_api_key = '[COFRE_AES256_PROTEGIDO]';
        }
        return copy;
      };

      await get().logOperation(
        'UPDATE',
        'companies',
        tenant.id,
        redactSettingsForAudit(previousSettings),
        redactSettingsForAudit(confirmedSettings)
      );

      set((state) => ({
        tenantInfo: state.tenantInfo && state.tenantInfo.id === tenant.id
          ? { ...state.tenantInfo, settings: confirmedSettings }
          : { ...tenant, settings: confirmedSettings }
      }));
    } catch (error) {
      console.error('Erro ao atualizar configurações da conta:', error);
      throw error;
    }
  },

  updateTenantInstance: async (newInst: string) => {
    await get().setEvolutionConnection(true, newInst);
  },

  setEvolutionConnection: async (_status, newInst) => {
    const tenant = get().tenantInfo;
    if (!tenant) return;

    await persistCompanyColumnsUpdate(tenant.id, { evolution_api_instance: newInst || null });

    set({
      connectedInstanceName: newInst || null,
      tenantInfo: { ...tenant, evolution_api_instance: newInst || null },
      modalReason: null
    });
  },

  setModalReason: (reason) => {
    set({ modalReason: reason });
  },

  syncEvolutionContacts: async (_instanceName) => {
    get().fetchInitialData();
  },

  loadHistoricalMessages: async (contactId, instanceName, forceSync = false) => {
    const loadKey = `${contactId}_${instanceName}_${forceSync}`;
    if (!forceSync && inFlightMessagesLoad.has(loadKey)) {
      return inFlightMessagesLoad.get(loadKey);
    }

    const loadPromise = (async () => {
      try {
        const tenant = get().tenantInfo;
        if (!tenant) return;

        const isUuid = (val: any) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);
        const realContactId = getRealContactId(contactId);

        // Determina a instância alvo antecipadamente (a partir do composite ID, parâmetro ou filtro)
        const activeFilter = get().activeChannelFilter;
        let targetInstanceId: string | null = (contactId && contactId.includes('_')) ? contactId.split('_')[1] : null;
        if (!targetInstanceId && instanceName) {
          targetInstanceId = instanceCache.getId(instanceName) || (await resolveInstanceUuid(tenant.id, instanceName)) || instanceName;
        }
        if (!targetInstanceId && activeFilter && activeFilter !== 'all' && activeFilter !== 'default') {
          targetInstanceId = instanceCache.getId(activeFilter) || (await resolveInstanceUuid(tenant.id, activeFilter)) || activeFilter;
        }

        const activeContactObj = findContactByIdAndInstance(get().contacts, contactId, targetInstanceId);

        if (!targetInstanceId && activeContactObj?.instance_id) {
          targetInstanceId = activeContactObj.instance_id;
        }
        const hasValidInstanceId = targetInstanceId && isUuid(targetInstanceId);

        // ISOLAMENTO MULTI-TENANT ESTRITO: Impede carregamento de histórico de caixa ou contato de outra empresa
        const tenantTokensForHistory = buildTenantInstanceTokenSet(get().rawInstances || []);
        if (
          (activeContactObj?.tenant_id && activeContactObj.tenant_id !== tenant.id) ||
          (hasValidInstanceId &&
            tenantTokensForHistory.size > 0 &&
            !isInstanceOwnedByTenantTokens(targetInstanceId, tenantTokensForHistory, (id) => instanceCache.getId(id)))
        ) {
          console.warn('[loadHistoricalMessages] Bloqueando carregamento de mensagens de conversa/caixa fora da empresa ativa:', {
            activeTenant: tenant.id,
            contactTenant: activeContactObj?.tenant_id,
            targetInstanceId
          });
          return;
        }

        // Se knownConvId pertence a outra instância que não a alvo, ignora-o
        const activeContactInst = getInstanceIdFromContact(activeContactObj?.id || '') || activeContactObj?.instance_id;
        const isConvSameInstance = !hasValidInstanceId || !activeContactInst || activeContactInst === targetInstanceId;
        const knownConvId = isConvSameInstance ? activeContactObj?.conv_id : null;

        // Hidratação imediata da RAM (0ms) se houver mensagens em cache e o contato estiver sem histórico completo (vazio ou apenas preview)
        const memoryCacheKey = (targetInstanceId && targetInstanceId !== 'default') ? `${realContactId || contactId}_${targetInstanceId}` : (contactId || realContactId);
        const memoryCached = (memoryCacheKey ? messagesMemoryCache.get(memoryCacheKey) : null) || messagesMemoryCache.get(contactId);
        const hasOnlyPreviewOrEmpty = !activeContactObj?.messages || activeContactObj.messages.length === 0 || (activeContactObj.messages.length === 1 && String(activeContactObj.messages[0]?.id).startsWith('preview-'));
        if (memoryCached && memoryCached.length > 0 && hasOnlyPreviewOrEmpty) {
          set((s) => {
            const updated = [...s.contacts];
            const idx = updated.findIndex(c =>
              c.id === contactId ||
              (c.conv_id && c.conv_id === contactId) ||
              (c.id && getRealContactId(c.id) === realContactId && (!hasValidInstanceId || c.instance_id === targetInstanceId))
            );
            if (idx !== -1) {
              updated[idx] = { ...updated[idx], messages: memoryCached };
            }
            return { contacts: updated };
          });
        }

        // 1. Determinar o UUID do contato (contact_id) e da instância alvo
        let targetContactUuid: string | null = null;
        if (isUuid(contactId)) {
          targetContactUuid = contactId;
        } else if (isUuid(realContactId)) {
          targetContactUuid = realContactId;
        } else if (activeContactObj?.id && isUuid(getRealContactId(activeContactObj.id))) {
          targetContactUuid = getRealContactId(activeContactObj.id);
        } else if (realContactId && contactUuidCache.has(realContactId)) {
          targetContactUuid = contactUuidCache.get(realContactId) || null;
        }

        // Se ainda não temos o UUID do contato, busca no banco pelo número de telefone e salva no cache
        if (!targetContactUuid && realContactId) {
          const cleanPhone = realContactId.replace(/\D/g, '');
          if (cleanPhone) {
            const { data: dbContact } = await supabase
              .from('contacts')
              .select('id')
              .eq('tenant_id', tenant.id)
              .or(`phone.eq.${cleanPhone},whatsapp_jid.ilike.%${cleanPhone}%`)
              .limit(1)
              .maybeSingle();

            if (dbContact?.id && isUuid(dbContact.id)) {
              targetContactUuid = dbContact.id;
              contactUuidCache.set(realContactId, dbContact.id);
            }
          }
        }

        // 2. Montar queries paralelizadas
        let convsQuery = supabase.from('conversations')
          .select('id, status, last_message_at, updated_at, instance_id, unread_count')
          .eq('tenant_id', tenant.id);

        if (knownConvId && isUuid(knownConvId)) {
          convsQuery = convsQuery.eq('id', knownConvId);
        } else if (targetContactUuid) {
          convsQuery = convsQuery.eq('contact_id', targetContactUuid);
          if (hasValidInstanceId) {
            convsQuery = convsQuery.eq('instance_id', targetInstanceId);
          }
        }

        const notesQuery = targetContactUuid
          ? supabase.from('contact_notes')
            .select('id, content, media_url, media_type, media_metadata, is_task, assigned_to, checklist_items, task_completed, created_by_name, created_at')
            .eq('tenant_id', tenant.id)
            .eq('contact_id', targetContactUuid)
            .order('created_at', { ascending: true })
          : Promise.resolve({ data: [] });

        // Query direta e antecipada de mensagens se knownConvId já for conhecido e da mesma instância (sempre escopada por tenant_id para isolamento estrito)
        const directMsgPromise = (knownConvId && isUuid(knownConvId))
          ? supabase.from('messages')
            .select('id, whatsapp_message_id, text_content, sender_type, media_url, message_type, status, timestamp, transcription, media_metadata, raw_payload')
            .eq('tenant_id', tenant.id)
            .eq('conversation_id', knownConvId)
            .order('timestamp', { ascending: false })
            .limit(80)
          : Promise.resolve({ data: null });

        // 3. Executa TODAS as buscas simultaneamente em um único Round-Trip Time
        const [notesRes, resolvedInstanceId, allConvsRes, directMsgRes] = await Promise.all([
          notesQuery,
          resolveInstanceUuid(tenant.id, instanceName),
          convsQuery.order('updated_at', { ascending: false }),
          directMsgPromise
        ]);

        let dbNotes: any[] = notesRes.data || [];
        const allConvs = (allConvsRes.data || []).filter(c => !hasValidInstanceId || c.instance_id === targetInstanceId);
        const conv = allConvs.length > 0 ? allConvs[0] : null;
        const convIds = Array.from(new Set([
          ...allConvs.map(c => c.id),
          ...(knownConvId ? [knownConvId] : [])
        ])).filter(id => isUuid(id));

        const mappedNotes = dbNotes.map(n => ({
          id: n.id,
          whatsapp_id: undefined,
          text: n.content || n.text || '',
          sender: 'internal_note' as const,
          mediaUrl: n.media_url || undefined,
          mediaType: n.media_type || undefined,
          mediaMetadata: n.media_metadata || undefined,
          isTask: n.is_task || false,
          assignedTo: n.assigned_to || null,
          checklistItems: n.checklist_items || [],
          taskCompleted: n.task_completed || false,
          created_by_name: n.created_by_name || null,
          timestamp: new Date(n.created_at)
        }));

        const handleMapping = (messagesArray: any[]) => {
          const mappedMsgs = messagesArray.map(m => {
            const advanced = parseAdvancedMsgMetadata(m);
            const realTimestamp = new Date(m.timestamp);
            const hydratedErrMsg = m.metadata?.error_message || m.raw_payload?.error_message || m.raw_payload?.metadata?.error_message || undefined;

            return {
              id: m.id,
              whatsapp_id: m.whatsapp_message_id,
              text: advanced.text || m.text_content,
              sender: m.sender_type,
              mediaUrl: m.media_url,
              mediaType: advanced.mediaType,
              mediaMetadata: m.media_metadata || undefined,
              status: m.status,
              errorMessage: hydratedErrMsg,
              ...(m.metadata || hydratedErrMsg ? { metadata: { ...(m.metadata || {}), ...(hydratedErrMsg ? { error_message: hydratedErrMsg } : {}) } } : {}),
              timestamp: realTimestamp,
              quoted: advanced.quoted,
              buttons: advanced.buttons,
              transcription: m.transcription,
              vcardWaid: advanced.vcardWaid,
              payload: m.raw_payload || m.payload,
              raw_payload: m.raw_payload || m.payload
            };
          });

          const combinedMsgs = sortMessagesChronologically([...mappedMsgs, ...mappedNotes]);

          const rawUniqueMsgs: any[] = [];
          const seenIds = new Set();
          for (const m of combinedMsgs) {
            const checkId = m.whatsapp_id || m.id;
            if (checkId) {
              if (seenIds.has(checkId)) continue;
              seenIds.add(checkId);
            }
            rawUniqueMsgs.push(m);
          }

          // Colapsa ecos duplicados adjacentes de boas-vindas (ex: retry legado de socket em <15s que gravou bot + human idênticos)
          const uniqueMsgs: any[] = [];
          const normWelcomeCompare = (txt: any) =>
            String(txt || '')
              .replace(/^\*([^*:]+):\*\s*/, '')
              .replace(/\s+/g, ' ')
              .trim()
              .toLowerCase();
          const isOutboundWelcomeSender = (s: any) =>
            s === 'bot' || s === 'human' || s === 'automation' || s === 'me' || s === 'agent';

          for (const m of rawUniqueMsgs) {
            const prev = uniqueMsgs.length > 0 ? uniqueMsgs[uniqueMsgs.length - 1] : null;
            if (prev && !m.mediaUrl && !prev.mediaUrl && isOutboundWelcomeSender(prev.sender) && isOutboundWelcomeSender(m.sender)) {
              const normCurr = normWelcomeCompare(m.text);
              const normPrev = normWelcomeCompare(prev.text);
              const tsCurr = m.timestamp instanceof Date ? m.timestamp.getTime() : new Date(m.timestamp || 0).getTime();
              const tsPrev = prev.timestamp instanceof Date ? prev.timestamp.getTime() : new Date(prev.timestamp || 0).getTime();
              if (
                normCurr.length >= 60 &&
                normCurr === normPrev &&
                /bem[- ]vind[oa]/i.test(normCurr) &&
                Math.abs(tsCurr - tsPrev) <= 15000
              ) {
                if (prev.sender !== 'bot' && m.sender === 'bot') {
                  uniqueMsgs[uniqueMsgs.length - 1] = m;
                }
                continue;
              }
            }
            uniqueMsgs.push(m);
          }

          // Grava no cache em memória isolado por instância
          messagesMemoryCache.set(contactId, uniqueMsgs);
          if (targetInstanceId && targetInstanceId !== 'default' && realContactId) {
            messagesMemoryCache.set(`${realContactId}_${targetInstanceId}`, uniqueMsgs);
          } else if (realContactId) {
            messagesMemoryCache.set(realContactId, uniqueMsgs);
          }

          set((s) => {
            const updated = [...s.contacts];
            const idx = updated.findIndex(c =>
              c.id === contactId ||
              (c.conv_id && c.conv_id === contactId) ||
              (c.id && getRealContactId(c.id) === realContactId && (!hasValidInstanceId || c.instance_id === targetInstanceId))
            );
            if (idx !== -1) {
              const currentMsgs = updated[idx].messages || [];
              const optimisticMsgs = currentMsgs.filter(m => String(m.id).startsWith('optimistic-'));

              const normalizeTextForCompare = (txt: any) => {
                if (!txt) return '';
                return String(txt).replace(/^\*([^*:]+):\*\s*/, '').trim().toLowerCase();
              };

              const nowMs = Date.now();
              const pendingOptimistic = optimisticMsgs.filter(opt => {
                const optTime = opt.timestamp instanceof Date ? opt.timestamp.getTime() : new Date(opt.timestamp || 0).getTime();
                const isActiveUploadOrFailed = opt.status === 'failed' || typeof opt.uploadProgress === 'number';
                const maxLifetimeMs = isActiveUploadOrFailed ? 15 * 60 * 1000 : 5 * 60 * 1000;
                const isExpired = (nowMs - optTime) > maxLifetimeMs;
                if (isExpired) return false;

                const optNormText = normalizeTextForCompare(opt.text);
                const alreadyInDb = uniqueMsgs.some(dbMsg => {
                  if (opt.whatsapp_id && dbMsg.whatsapp_id === opt.whatsapp_id) return true;
                  if (opt.pseudoId && dbMsg.pseudoId === opt.pseudoId) return true;
                  if (opt.mediaType && dbMsg.mediaType && opt.mediaType !== dbMsg.mediaType) return false;
                  if (opt.mediaType) {
                    if (opt.mediaUrl && dbMsg.mediaUrl && !opt.mediaUrl.startsWith('blob:') && opt.mediaUrl === dbMsg.mediaUrl) return true;
                    return false;
                  }
                  const dbNormText = normalizeTextForCompare(dbMsg.text);
                  if (optNormText && dbNormText && optNormText === dbNormText) return true;
                  return false;
                });

                return !alreadyInDb;
              });

              const finalMsgs = sortMessagesChronologically([...uniqueMsgs, ...pendingOptimistic]);
              const histInstKey = targetInstanceId || updated[idx].instance_id || 'default';
              const recentResolveTs = Math.max(
                conv?.id ? (recentlyResolvedConvAt.get(conv.id) || 0) : 0,
                realContactId ? (recentlyResolvedConvAt.get(`${realContactId}_${histInstKey}`) || 0) : 0
              );
              const convLastTs = (conv as any)?.last_message_at ? new Date((conv as any).last_message_at).getTime() : 0;
              const keepOptimisticResolve = Boolean(
                recentResolveTs > 0 &&
                (Date.now() - recentResolveTs) < 6000 &&
                conv?.status !== 'resolved' &&
                conv?.status !== 'closed' &&
                (!convLastTs || convLastTs <= recentResolveTs + 500)
              );

              let enrichedProfile = updated[idx].customer_profile;
              for (const fm of finalMsgs) {
                if (!fm || fm.sender === 'internal_note' || fm.sender === 'system') continue;
                const nextProf = applyPdvKdsMessageToCustomerProfile(enrichedProfile, fm.text, fm.timestamp);
                if (nextProf) enrichedProfile = nextProf;
              }

              updated[idx] = {
                ...updated[idx],
                ...(enrichedProfile ? { customer_profile: enrichedProfile } : {}),
                conv_id: conv?.id || updated[idx].conv_id,
                ...(conv?.status && !keepOptimisticResolve ? { conv_status: conv.status } : {}),
                unread: 0,
                isManuallyUnread: false,
                lastClientMsgAt: 0,
                messages: finalMsgs
              } as any;
            }
            return { contacts: updated };
          });
        };

        // 4. Se a query direta antecipada já trouxe mensagens, usa imediatamente
        let rawFetchedMsgs: any[] = (directMsgRes?.data && Array.isArray(directMsgRes.data)) ? directMsgRes.data : [];

        if (
          conv?.id &&
          (Number((conv as any).unread_count || 0) > 0 || Number(activeContactObj?.unread || 0) > 0 || Boolean(activeContactObj?.isManuallyUnread))
        ) {
          supabase.from('conversations').update({ unread_count: 0 }).eq('id', conv.id).then(({ error }) => {
            if (error) console.error("[loadHistoricalMessages] Erro ao limpar unread_count:", error);
          });
        }

        const safeConvIds = convIds.filter(id => isUuid(id));
        if (rawFetchedMsgs.length === 0 && safeConvIds.length > 0) {
          let msgQuery = supabase.from('messages')
            .select('id, whatsapp_message_id, text_content, sender_type, media_url, message_type, status, timestamp, transcription, media_metadata, raw_payload')
            .eq('tenant_id', tenant.id)
            .in('conversation_id', convIds);

          if (hasValidInstanceId) {
            msgQuery = msgQuery.eq('instance_id', targetInstanceId);
          }

          const { data, error: msgErr } = await msgQuery
            .order('timestamp', { ascending: false })
            .limit(80);

          if (msgErr) {
            console.error("[loadHistoricalMessages] Erro ao buscar mensagens por conversation_id:", msgErr);
          }
          rawFetchedMsgs = data || [];
        }

        // Fallback defensivo: Se a busca por conversation_id trouxer 0 mensagens, busca as conversas do contato pelo contact_id UUID e instância
        if (rawFetchedMsgs.length === 0 && targetContactUuid) {
          let contactConvsQuery = supabase.from('conversations')
            .select('id')
            .eq('tenant_id', tenant.id)
            .eq('contact_id', targetContactUuid);

          if (hasValidInstanceId) {
            contactConvsQuery = contactConvsQuery.eq('instance_id', targetInstanceId);
          }

          const { data: contactConvs } = await contactConvsQuery;

          const allContactConvIds = (contactConvs || []).map(c => c.id).filter(id => isUuid(id));
          if (allContactConvIds.length > 0) {
            let fallbackMsgQuery = supabase.from('messages')
              .select('id, whatsapp_message_id, text_content, sender_type, media_url, message_type, status, timestamp, transcription, media_metadata, raw_payload')
              .eq('tenant_id', tenant.id)
              .in('conversation_id', allContactConvIds);

            if (hasValidInstanceId) {
              fallbackMsgQuery = fallbackMsgQuery.eq('instance_id', targetInstanceId);
            }

            const { data, error: msgErr } = await fallbackMsgQuery
              .order('timestamp', { ascending: false })
              .limit(150);

            if (msgErr) {
              console.error("[loadHistoricalMessages] Erro ao buscar mensagens do contato:", msgErr);
            } else if (data && data.length > 0) {
              rawFetchedMsgs = data;
            }
          }
        }

        const msgs = rawFetchedMsgs ? [...rawFetchedMsgs].reverse() : [];
        handleMapping(msgs);

        if (forceSync) {
          // Conversa tem base, prossegue com o sync on demand
          if (!get().isSyncingHistory[contactId]) {
            set((s) => ({ isSyncingHistory: { ...s.isSyncingHistory, [contactId]: true } }));

            window.dispatchEvent(new CustomEvent('toast', {
              detail: {
                message: 'Buscando histórico com o WhatsApp... Aguarde alguns instantes.',
                type: 'info'
              }
            }));

            try {
              const { getInstanceApiUrl, getInstanceFallbackApiUrl } = await import('../services/whatsappEngine');
              const { buildEngineAuthHeaders } = await import('../utils/engineAuthHeaders');
              const syncInstanceId = resolvedInstanceId || targetInstanceId || conv?.instance_id || activeContactObj?.instance_id || '';
              const primaryApiUrl = getInstanceApiUrl(syncInstanceId);
              const fallbackApiUrl = getInstanceFallbackApiUrl(syncInstanceId);
              const fetchedKey = syncInstanceId ? await getOrFetchApiKey(syncInstanceId) : '';
              const syncHeaders = await buildEngineAuthHeaders(tenant.id, {
                explicitApiKey: fetchedKey || null
              });
              const targetConvId = conv?.id || targetContactUuid || contactId;

              const performSyncFetch = (baseUrl: string) =>
                fetch(`${baseUrl}/api/v1/conversations/${targetConvId}/sync-history`, {
                  method: 'POST',
                  headers: syncHeaders,
                  body: JSON.stringify({ instanceId: syncInstanceId, count: 50, limit: 50 })
                });

              let res = await performSyncFetch(primaryApiUrl);
              if (!res.ok && fallbackApiUrl && fallbackApiUrl !== primaryApiUrl) {
                try {
                  const fallbackRes = await performSyncFetch(fallbackApiUrl);
                  if (fallbackRes.ok) {
                    res = fallbackRes;
                  }
                } catch (_fallbackErr) {}
              }

              const result = await res.json();
              if (!res.ok) {
                useDevStore.getState().addLog({
                  type: 'error',
                  message: `[History Sync] Erro no gateway ao solicitar histórico da API (Status ${res.status}).`,
                  source: 'ChatStore',
                  details: result
                });

                let errorMessage = 'Falha técnica ao solicitar histórico. Verifique se o servidor está online.';
                let errorTitle = 'Falha na Sincronização';

                if (result?.error) {
                  errorMessage = result.error;
                }

                set({
                  historySyncError: {
                    title: errorTitle,
                    message: errorMessage,
                    details: JSON.stringify(result)
                  }
                });
              } else {
                // O gateway do Node despacha a History Sync que entra numa fila assíncrona.
                // Fazemos 2 checagens progressivas (em 3.5s e 7s) para carregar as mensagens conforme chegam do Baileys
                await new Promise(r => setTimeout(r, 3500));

                const currentMsgsLength = (msgs && msgs.length) || 0;
                const newLimit = currentMsgsLength + 100;
                const validConvIds = (convIds.length > 0 ? convIds : (conv?.id ? [conv.id] : [])).filter(id => isUuid(id));

                // 1ª checagem intermediária
                if (validConvIds.length > 0) {
                  const { data: firstBatch } = await supabase.from('messages')
                    .select('id, whatsapp_message_id, text_content, sender_type, media_url, media_metadata, message_type, status, timestamp, transcription, raw_payload')
                    .eq('tenant_id', tenant.id)
                    .in('conversation_id', validConvIds)
                    .order('timestamp', { ascending: false })
                    .limit(newLimit);
                  if (firstBatch && firstBatch.length > currentMsgsLength) {
                    handleMapping(firstBatch);
                  }
                }

                // Aguarda mais 3.5s para consolidação total
                await new Promise(r => setTimeout(r, 3500));

                // 2ª checagem final
                let fetchNewMsgs: any[] | null = null;
                if (validConvIds.length > 0) {
                  const { data: finalBatch } = await supabase.from('messages')
                    .select('id, whatsapp_message_id, text_content, sender_type, media_url, media_metadata, message_type, status, timestamp, transcription, raw_payload')
                    .eq('tenant_id', tenant.id)
                    .in('conversation_id', validConvIds)
                    .order('timestamp', { ascending: false })
                    .limit(newLimit);
                  fetchNewMsgs = finalBatch;
                }

                const newMsgsLength = fetchNewMsgs ? fetchNewMsgs.length : 0;
                const initialIds = new Set((msgs || []).map(m => m.id));
                const addedCount = (fetchNewMsgs || []).filter(m => !initialIds.has(m.id)).length;

                if (addedCount > 0) {
                  useDevStore.getState().addLog({
                    type: 'success',
                    message: `[History Sync] Sincronização concluída! ${addedCount} novas mensagens carregadas.`,
                    source: 'ChatStore',
                    details: { fetchCount: newMsgsLength, addedCount }
                  });
                  window.dispatchEvent(new CustomEvent('toast', {
                    detail: {
                      message: `Sincronização concluída! ${addedCount} novas mensagens carregadas.`,
                      type: 'success'
                    }
                  }));
                } else {
                  useDevStore.getState().addLog({
                    type: 'info',
                    message: `[History Sync] O WhatsApp concluiu a consulta para este contato.`,
                    source: 'ChatStore',
                    details: {
                      mensagensRetornadas: newMsgsLength,
                      mensagensAtuais: currentMsgsLength,
                      instancia: instanceName
                    }
                  });
                  window.dispatchEvent(new CustomEvent('toast', {
                    detail: {
                      message: 'Histórico verificado. Todas as conversas disponíveis já estão carregadas.',
                      type: 'info'
                    }
                  }));
                }

                if (fetchNewMsgs && fetchNewMsgs.length > 0) handleMapping(fetchNewMsgs);
              }
            } catch (err: any) {
              useDevStore.getState().addLog({
                type: 'error',
                message: `[History Sync] Exceção crítica ao tentar carregar histórico. Possível falha de rede/proxy no VITE_WHATSAPP_ENGINE_URL.`,
                source: 'ChatStore',
                details: err?.message || String(err)
              });
              console.error("Falha ao sincronizar histórico da Baileys (on demand):", err);
            } finally {
              set((s) => ({ isSyncingHistory: { ...s.isSyncingHistory, [contactId]: false } }));
            }
          }
        }
      } catch (err: any) {
        console.error('[loadHistoricalMessages] Erro ao carregar mensagens:', err);
      } finally {
        inFlightMessagesLoad.delete(loadKey);
      }
    })();

    inFlightMessagesLoad.set(loadKey, loadPromise);
    return loadPromise;
  },

  loadMessagesAroundTimestamp: async (contactId: string, conversationId: string, timestampIso: string): Promise<boolean> => {
    try {
      const tenant = get().tenantInfo;
      if (!tenant || !isValidUuid(conversationId) || !timestampIso) return false;

      const [beforeRes, afterRes] = await Promise.all([
        supabase.from('messages')
          .select('id, whatsapp_message_id, text_content, sender_type, media_url, media_metadata, message_type, status, timestamp, transcription, raw_payload')
          .eq('tenant_id', tenant.id)
          .eq('conversation_id', conversationId)
          .lte('timestamp', timestampIso)
          .order('timestamp', { ascending: false })
          .limit(30),
        supabase.from('messages')
          .select('id, whatsapp_message_id, text_content, sender_type, media_url, media_metadata, message_type, status, timestamp, transcription, raw_payload')
          .eq('tenant_id', tenant.id)
          .eq('conversation_id', conversationId)
          .gt('timestamp', timestampIso)
          .order('timestamp', { ascending: true })
          .limit(25)
      ]);

      const fetched = [...(beforeRes.data || []), ...(afterRes.data || [])];
      if (fetched.length === 0) return false;

      const mappedContext: MessageType[] = fetched.map((m: any) => {
        const advanced = parseAdvancedMsgMetadata(m);
        return {
          id: m.id,
          whatsapp_id: m.whatsapp_message_id,
          text: advanced.text || m.text_content,
          sender: m.sender_type,
          mediaUrl: m.media_url,
          mediaType: advanced.mediaType,
          mediaMetadata: m.media_metadata || undefined,
          status: m.status,
          timestamp: new Date(m.timestamp),
          quoted: advanced.quoted,
          buttons: advanced.buttons,
          transcription: m.transcription,
          vcardWaid: advanced.vcardWaid,
          payload: m.raw_payload || m.payload,
          raw_payload: m.raw_payload || m.payload
        };
      });

      set((s) => {
        const updated = [...s.contacts];
        const realContactId = getRealContactId(contactId);
        const idx = updated.findIndex(c =>
          c.id === contactId ||
          c.conv_id === conversationId ||
          getRealContactId(c.id) === realContactId
        );
        if (idx === -1) return s;

        const existing = updated[idx].messages || [];
        const byKey = new Map<string, MessageType>();
        existing.forEach((m: MessageType) => {
          const k = m.whatsapp_id || m.id;
          if (k) byKey.set(k, m);
        });
        mappedContext.forEach((m: MessageType) => {
          const k = m.whatsapp_id || m.id;
          if (k) byKey.set(k, m);
        });

        const merged = sortMessagesChronologically(Array.from(byKey.values()));
        updated[idx] = {
          ...updated[idx],
          conv_id: updated[idx].conv_id || conversationId,
          messages: merged
        };
        return { contacts: updated };
      });
      return true;
    } catch (e) {
      console.warn('[loadMessagesAroundTimestamp] Falha ao carregar janela de contexto:', e);
      return false;
    }
  },

  syncMissedMessages: async () => {
    const tenant = get().tenantInfo;
    if (!tenant) return;

    console.log('[Realtime Sync] Iniciando sincronização reativa de mensagens perdidas (Catch-up Sync)...');

    try {
      // 1. Recarrega as conversas atuais (atualiza status, visualizações de mensagens, unread, etc)
      await get().fetchInitialData();

      // 2. Se houver um chat ativo, recarrega as mensagens dele para preencher lacunas
      const activeId = get().activeChatId;
      if (activeId) {
        const activeChannelName = localStorage.getItem('activeChannelName') || 'default';
        await get().loadHistoricalMessages(activeId, activeChannelName, false);
        console.log(`[Realtime Sync] Mensagens do chat ativo (${activeId}) sincronizadas com sucesso.`);
      }

      console.log('[Realtime Sync] Sincronização reativa finalizada com sucesso.');
    } catch (err) {
      console.error('[Realtime Sync] Falha ao sincronizar mensagens perdidas:', err);
    }
  },

  fetchTenantAgents: async () => {
    const tenantId = get().tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
    if (!tenantId) return;
    try {
      const { data: { session } } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
      const dbClient = session ? supabase : masterSupabase;
      const { data: agentsData, error } = await dbClient.from('tenant_users').select('*').eq('tenant_id', tenantId).order('created_at', { ascending: true });
      if (error) throw error;

      const scopedAgents = filterTenantScopedUsers(agentsData || [], tenantId).map(
        (row: any) => (redactSecuritySnapshotJs(row) || row) as AgentType
      );
      set({ agents: scopedAgents });

      // Cache de Assinatura do Usuário Logado para evitar queries bloqueantes no envio de mensagens
      const currentUserEmail = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
      if (currentUserEmail && scopedAgents.length > 0) {
        const myAgent = scopedAgents.find((a: any) => a.email && a.email.toLowerCase() === currentUserEmail.toLowerCase());
        if (myAgent) {
          localStorage.setItem('current_user_signature', myAgent.signature || '');
          localStorage.setItem('current_user_use_signature', String(!!myAgent.use_signature));
          if (myAgent.full_name) localStorage.setItem('current_user_full_name', myAgent.full_name);
          if (myAgent.id) localStorage.setItem('current_user_agent_id', myAgent.id);
        }
      }
    } catch (e) {
      console.error('Erro ao buscar agentes:', e);
    }
  },

  createAgent: async (payload) => {
    const tenantId = get().tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
    if (!tenantId) return;
    try {
      // Gera um UUID local para o user_id provisório
      const { v4: uuidv4 } = await import('uuid');
      const tempUserId = uuidv4();
      const agentPayload = {
        tenant_id: tenantId,
        user_id: tempUserId,
        role: payload.role,
        full_name: payload.full_name,
        email: payload.email,
        password: payload.password,
        allowed_instances: payload.allowed_instances || [],
        allowed_companies: payload.allowed_companies || [],
        signature: payload.signature || null,
        use_signature: payload.use_signature || false
      };
      const { data, error } = await supabase.from('tenant_users').insert([agentPayload]).select().single();
      if (error) throw error;

      const rawInserted = data || { ...agentPayload, id: tempUserId };
      const scopedInserted = filterTenantScopedUsers([rawInserted], tenantId)[0] || rawInserted;
      const safeInsertedSnapshot = redactSecuritySnapshotJs(scopedInserted);
      await get().logOperation('INSERT', 'tenant_users', scopedInserted.id, null, safeInsertedSnapshot);

      await get().fetchTenantAgents();
    } catch (e) {
      console.error('Erro ao criar agente:', e);
      throw e;
    }
  },

  updateAgent: async (id, payload) => {
    const tenantId = get().tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
    if (!tenantId) return;
    try {
      const scopedCurrentAgents = filterTenantScopedUsers(get().agents, tenantId);
      const agentBefore = scopedCurrentAgents.find(a => a.id === id);

      const updateFields: Record<string, any> = {
        role: payload.role,
        full_name: payload.full_name,
        email: payload.email,
        allowed_instances: payload.allowed_instances || [],
        allowed_companies: payload.allowed_companies || [],
        signature: payload.signature !== undefined ? payload.signature : null,
        use_signature: payload.use_signature !== undefined ? payload.use_signature : false
      };
      if (typeof payload.password === 'string' && payload.password.trim().length > 0) {
        updateFields.password = payload.password;
      }

      const { error } = await supabase.from('tenant_users').update(updateFields).eq('id', id).eq('tenant_id', tenantId);

      if (error) throw error;

      const safeBefore = agentBefore ? redactSecuritySnapshotJs(agentBefore as unknown as Record<string, unknown>) : null;
      const safeAfter = redactSecuritySnapshotJs({
        ...(agentBefore || {}),
        ...payload,
        tenant_id: tenantId
      });
      await get().logOperation('UPDATE', 'tenant_users', id, safeBefore, safeAfter);

      // Update storage if the updated agent is the currently logged in user
      const currentEmail = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
      if (currentEmail && payload.email && currentEmail.toLowerCase() === String(payload.email).toLowerCase()) {
        const allowedStr = JSON.stringify(payload.allowed_instances || []);
        if (localStorage.getItem('current_user_email')) {
          localStorage.setItem('allowed_instances', allowedStr);
        }
        if (sessionStorage.getItem('current_user_email')) {
          sessionStorage.setItem('allowed_instances', allowedStr);
        }
        window.location.reload();
      }

      await get().fetchTenantAgents();
    } catch (e) {
      console.error('Erro ao atualizar agente:', e);
      throw e;
    }
  },

  deleteAgent: async (id) => {
    const tenantId = get().tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
    if (!tenantId) return;
    try {
      const scopedCurrentAgents = filterTenantScopedUsers(get().agents, tenantId);
      const agentBefore = scopedCurrentAgents.find(a => a.id === id);
      const { error } = await supabase.from('tenant_users').delete()
        .eq('id', id).eq('tenant_id', tenantId);

      if (error) throw error;
      const safeBefore = agentBefore ? redactSecuritySnapshotJs(agentBefore as unknown as Record<string, unknown>) : null;
      await get().logOperation('DELETE', 'tenant_users', id, safeBefore, null);
      await get().fetchTenantAgents();
    } catch (e) {
      console.error('Erro ao deletar agente:', e);
      throw e;
    }
  },

  updateAgentProfile: async (fullName, signature, use_signature) => {
    const tenantId = get().tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
    if (!tenantId) return;
    try {
      const currentUserEmail = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email');
      if (!currentUserEmail) return;

      let me = get().agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail.toLowerCase());

      if (!me) {
        const { data: dbMe } = await supabase.from('tenant_users')
          .select('id')
          .eq('email', currentUserEmail)
          .eq('tenant_id', tenantId)
          .limit(1)
          .maybeSingle();
        if (dbMe) me = dbMe as any;
      }

      if (!me) {
        // Criar on the fly para o Owner (Company Admin)
        const { v4: uuidv4 } = await import('uuid');
        const tempUserId = uuidv4();
        const newAgentPayload = {
          tenant_id: tenantId,
          user_id: tempUserId,
          role: 'admin',
          full_name: fullName,
          email: currentUserEmail,
          signature: signature,
          use_signature: use_signature
        };
        const { data: newMe, error: insertErr } = await supabase.from('tenant_users').insert([newAgentPayload]).select().single();

        if (insertErr) throw insertErr;
        me = newMe as any;
        await get().logOperation('INSERT', 'tenant_users', me.id, null, me);
      } else {
        const agentBefore = { ...me };
        const { error } = await supabase.from('tenant_users')
          .update({ full_name: fullName, signature: signature, use_signature: use_signature })
          .eq('tenant_id', tenantId)
          .eq('id', me.id);

        if (error) throw error;
        const agentAfter = { ...me, full_name: fullName, signature: signature, use_signature: use_signature };
        await get().logOperation('UPDATE', 'tenant_users', me.id, agentBefore, agentAfter);
      }

      // Sincroniza no cache do localStorage local
      localStorage.setItem('current_user_signature', signature || '');
      localStorage.setItem('current_user_use_signature', String(use_signature));

      await get().fetchTenantAgents(); // Sincroniza localmente
    } catch (e) {
      console.error('Erro ao atualizar perfil do agente:', e);
      throw e;
    }
  },

  updateConversationField: async (contactId, payload) => {
    const tenant = get().tenantInfo;
    if (!tenant) return;

    const realContactId = getRealContactId(contactId);
    const prevContactSnapshot =
      get().contacts.find(c => c.id === contactId) ||
      get().contacts.find(c => getRealContactId(c.id) === realContactId);
    const prevAiPaused = Boolean(prevContactSnapshot?.ai_paused);
    const prevConvStatus = prevContactSnapshot?.conv_status || null;
    const prevAssignedTo = prevContactSnapshot?.assigned_to ?? null;
    const knownConvId = prevContactSnapshot?.conv_id && isValidUuid(prevContactSnapshot.conv_id)
      ? prevContactSnapshot.conv_id
      : null;
    const earlyInstId = getInstanceIdFromContact(contactId);
    const earlyCachedInstUuid = earlyInstId ? instanceCache.getId(earlyInstId) : null;
    const earlyInstUuid = resolveValidMessageInstanceUuid({
      cachedUuid: earlyCachedInstUuid,
      instId: earlyInstId,
      contactInstanceId: prevContactSnapshot?.instance_id
    });

    // Cancela IA imediatamente na memória do servidor (0ms, sem aguardar roundtrip no Supabase)
    if (payload.ai_paused) {
      triggerBackendCancelAiImmediately(tenant.id, {
        conversationId: knownConvId || undefined,
        instanceId: earlyInstUuid || undefined,
        contactId: realContactId,
        remoteJid: prevContactSnapshot?.phone ? `${String(prevContactSnapshot.phone).replace(/\D/g, '')}@s.whatsapp.net` : undefined,
        reason: payload.ai_paused_until ? 'pausa_temporaria_ui' : 'pausa_definitiva_ui'
      });
    }

    // UI Otimista (filtra estritamente colunas válidas de `conversations`)
    const { snoozed_by_system } = payload as any;
    const dbPayload = buildConversationsDbUpdatePayload(payload);

    set((state) => ({
      contacts: state.contacts.map((c) => {
        if (c.id === contactId || (contactId === realContactId && getRealContactId(c.id) === realContactId)) {
          const stateUpdates: any = {};
          if ('status' in payload) stateUpdates.conv_status = payload.status;
          if ('snoozed_until' in payload) stateUpdates.snoozed_until = payload.snoozed_until;
          if ('snoozed_at' in payload) stateUpdates.snoozed_at = payload.snoozed_at;
          if ('snoozed_by' in payload) stateUpdates.snoozed_by = payload.snoozed_by;
          if ('priority' in payload) stateUpdates.priority = payload.priority;
          if ('assigned_to' in payload) stateUpdates.assigned_to = payload.assigned_to;
          if ('ai_paused' in payload) {
            stateUpdates.ai_paused = payload.ai_paused;
            stateUpdates.ai_paused_manually = payload.ai_paused_manually;

            if (payload.ai_paused_until) {
              // Pausa temporária: status do contato continua active (o backend lida com bot_paused_until)
              // Mas marcamos ai_paused no app para refletir a UI
              stateUpdates.bot_paused_until = payload.ai_paused_until;
              stateUpdates.bot_status = 'active';
            } else if (payload.ai_paused === false) {
              // Retomada: limpa data e volta pra active
              stateUpdates.bot_paused_until = null;
              stateUpdates.bot_status = 'active';
            } else {
              // Pausa definitiva
              stateUpdates.bot_paused_until = null;
              stateUpdates.bot_status = 'paused';
            }
            stateUpdates.conv_status = payload.ai_paused ? 'open' : 'bot';
          }
          return { ...c, ...stateUpdates };
        }
        return c;
      })
    }));

    try {
      const instId = getInstanceIdFromContact(contactId);
      const cachedInstUuid = instId ? instanceCache.getId(instId) : null;
      let resolvedInstId: string | null = cachedInstUuid || (instId && isValidUuid(instId) ? instId : null);
      let queriedConvId: string | null = null;

      if (!knownConvId) {
        resolvedInstId = resolvedInstId || (await resolveInstanceUuid(tenant.id, instId));
        let query = supabase.from('conversations').select('id').eq('contact_id', realContactId).eq('tenant_id', tenant.id);
        if (resolvedInstId) query = query.eq('instance_id', resolvedInstId);
        const { data: queriedConv, error: convErr } = await query.order('last_message_at', { ascending: false }).limit(1).maybeSingle();

        if (convErr) {
          console.error('Erro ao buscar conversa no Supabase:', convErr.message);
          throw convErr;
        }
        queriedConvId = queriedConv?.id || null;
      }

      const convId = resolveSystemMessageConversationId({ knownConvId, queriedConvId });
      if (!convId) {
        console.warn('Nenhuma conversa encontrada para o contato:', realContactId);
        return;
      }

      if (Object.keys(dbPayload).length > 0) {
        const { error } = await supabase.from('conversations').update(dbPayload).eq('id', convId);
        if (error) throw error;
      }

      const currentContacts = get().contacts;
      const contact =
        currentContacts.find(c => c.id === contactId) ||
        prevContactSnapshot;
      const safeMsgInstanceId = resolveValidMessageInstanceUuid({
        cachedUuid: resolvedInstId,
        instId,
        contactInstanceId: contact?.instance_id
      });

      const emitConversationSystemMessage = async (pseudoPrefix: string, msgText: string) => {
        try {
          const dbMsg = {
            conversation_id: convId,
            tenant_id: tenant.id,
            text_content: msgText,
            sender_type: 'system',
            direction: 'outgoing',
            timestamp: new Date().toISOString(),
            status: 'sent',
            instance_id: safeMsgInstanceId
          };
          const { error: msgErr } = await supabase.from('messages').insert(dbMsg);
          if (msgErr) {
            console.warn('[updateConversationField] Aviso ao gravar mensagem de sistema:', msgErr.message);
          }
          get().addMessageLocally(contactId, {
            id: `${pseudoPrefix}-${Date.now()}`,
            text: msgText,
            sender: 'system',
            timestamp: new Date()
          });
        } catch (auditMsgErr: any) {
          console.warn('[updateConversationField] Falha não bloqueante na mensagem de sistema:', auditMsgErr?.message || auditMsgErr);
        }
      };

      if ('ai_paused' in payload) {
        const isSharedAcrossInstances = await isContactSharedInStoreOrDb(
          tenant.id,
          realContactId,
          safeMsgInstanceId || earlyInstUuid,
          currentContacts
        );
        const contactBotSync = resolveSharedContactBotStatusSync({
          aiPaused: Boolean(payload.ai_paused),
          aiPausedUntil: payload.ai_paused_until || null,
          isSharedAcrossInstances,
          prevBotStatus: prevContactSnapshot?.bot_status,
          prevBotPausedUntil: prevContactSnapshot?.bot_paused_until
        });
        if (contactBotSync.shouldUpdateContact && contactBotSync.botStatusPayload) {
          const { error: contactUpdErr } = await supabase.from('contacts').update(contactBotSync.botStatusPayload).eq('id', realContactId);
          if (contactUpdErr) {
            console.warn('[updateConversationField] Aviso ao atualizar status de bot no contato:', contactUpdErr.message);
          }
        }

        // Insere log/mensagem de sistema apenas quando há mudança real de estado
        const isStateChanging = !prevContactSnapshot || prevAiPaused !== Boolean(payload.ai_paused);

        if (isStateChanging) {
          const currentUserEmail = typeof window !== 'undefined' ? (localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email')) : null;
          const currentUserName = typeof window !== 'undefined' ? (localStorage.getItem('current_user_name') || sessionStorage.getItem('current_user_name')) : null;
          const me = get().agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail?.toLowerCase());
          const operatorName = currentUserName || me?.full_name || me?.email || 'Atendente';

          let statusText = '▶️ IA Luna Retomada';
          if (payload.ai_paused) {
            if (payload.ai_paused_until) {
              const minutes = Math.round((new Date(payload.ai_paused_until).getTime() - Date.now()) / 60000);
              statusText = `⏸️ IA Luna Pausada (${minutes}m)`;
            } else {
              statusText = '⏸️ IA Luna Pausada Definitivamente';
            }
          }
          await emitConversationSystemMessage('system-aipaused', `${statusText} por ${operatorName}`);
        }

        if (payload.ai_paused && !knownConvId) {
          triggerBackendCancelAiImmediately(tenant.id, {
            conversationId: convId,
            instanceId: safeMsgInstanceId || earlyInstUuid || undefined,
            contactId: realContactId,
            remoteJid: contact?.phone ? `${String(contact.phone).replace(/\D/g, '')}@s.whatsapp.net` : undefined,
            reason: payload.ai_paused_until ? 'pausa_temporaria_ui' : 'pausa_definitiva_ui'
          });
        } else if (payload.ai_paused === false) {
          try {
            // Limpa eventuais sessões HANDOFF_HUMAN do FlowEngine para este contato voltar a entrar no fluxo
            const cleanDigits = String(contact?.phone || '').replace(/\D/g, '');
            if (cleanDigits) {
              const jidCandidates = getBrPhoneVariations(cleanDigits).map(v => `${v}@s.whatsapp.net`);
              await supabase
                .from('conversation_states')
                .update({ status: 'FINISHED', updated_at: new Date().toISOString() })
                .eq('tenant_id', tenant.id)
                .in('status', ['HANDOFF_HUMAN', 'PAUSED_BY_HUMAN'])
                .in('remote_jid', jidCandidates);
            }

            const API_URL = import.meta.env.VITE_WHATSAPP_ENGINE_URL?.trim() || 'http://localhost:9000';
            // 1. Limpa imediatamente o lock de 30min em RAM no servidor (funciona mesmo quando a empresa usa apenas Typebot e 0 bots de IA)
            await fetch(`${API_URL}/api/v1/messages/resume-ai`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-tenant-id': tenant.id
              },
              body: JSON.stringify({
                conversationId: convId,
                clearOnly: true
              })
            }).catch(() => {});

            // 2. Aciona retomada ativa caso haja mensagem pendente recente
            fetch(`${API_URL}/api/v1/messages/resume-ai`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-tenant-id': tenant.id
              },
              body: JSON.stringify({
                conversationId: convId
              })
            }).catch(err => console.warn('[ChatStore] Falha ao notificar resume-ai no backend:', err));
          } catch (resumeErr) {
            console.warn('[ChatStore] Erro ao disparar resume-ai:', resumeErr);
          }
        }
      }

      // 1. Identificar se foi uma reabertura de atendimento reagendado/adiado (snoozed -> open)
      if (shouldEmitSnoozeReopenSystemMessage({ prevStatus: prevConvStatus, payload })) {
        const currentUserEmail = typeof window !== 'undefined' ? (localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email')) : null;
        const currentUserName = typeof window !== 'undefined' ? (localStorage.getItem('current_user_name') || sessionStorage.getItem('current_user_name')) : null;
        const me = get().agents.find(a => a.email && a.email.toLowerCase() === currentUserEmail?.toLowerCase());
        const operatorName = currentUserName || me?.full_name || me?.email || 'Sistema';

        const formatDateSystem = (dateInput: any) => {
          if (!dateInput) return 'Data Indisponível';
          const d = new Date(dateInput);
          return d.toLocaleString('pt-BR', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          });
        };

        const dateSnoozeStr = formatDateSystem(prevContactSnapshot?.snoozed_at || prevContactSnapshot?.created_at);
        const dateReopenStr = formatDateSystem(new Date());
        const rebuilderName = snoozed_by_system ? 'Sistema (Prazo Expirado)' : operatorName;
        await emitConversationSystemMessage(
          'system-reopen',
          `🔄 Esta conversa foi reagendada dia ${dateSnoozeStr} e reaberta hoje, ${dateReopenStr} por ${rebuilderName}`
        );
      }

      // 2. Identificar se foi uma atribuição de agente real (com mudança de atribuído)
      if ('assigned_to' in payload && payload.assigned_to && payload.assigned_to !== prevAssignedTo) {
        const lastAgentId = String(payload.assigned_to).split(',').filter(Boolean).pop();
        let agentName = 'Agente';
        const agent = get().agents.find(a => a.id === payload.assigned_to || a.id === lastAgentId);
        if (agent && agent.full_name) agentName = agent.full_name;
        await emitConversationSystemMessage(
          'system-assign',
          `🎫 Atribuído para ${agentName} dia ${new Date().toLocaleString('pt-BR')}`
        );
      }
    } catch (e: any) {
      const errDetail = e?.message || (typeof e === 'object' ? JSON.stringify(e) : String(e || 'Falha desconhecida'));
      console.warn('Erro ao atualizar campo da conversa:', errDetail);
    }
  },

  fetchCrmBoards: async () => {
    const tenant = get().tenantInfo;
    if (!tenant) return;
    try {
      const { data, error } = await supabase
        .from('crm_boards')
        .select('*')
        .eq('tenant_id', tenant.id)
        .order('created_at', { ascending: true });
      if (error) throw error;

      if (!data || data.length === 0) {
        const defaultBoard = {
          tenant_id: tenant.id,
          name: 'Funil de Vendas',
          config: {
            description: 'Funil comercial padrão para captação de clientes',
            features: {
              agenda: true,
              aiSummary: true,
              probability: true,
              associateCompany: false,
              chatwootInboxId: null
            },
            stages: [
              { id: 'new', label: 'Novo Lead', subtitle: 'Primeiro contato', color: 'bg-blue-500' },
              { id: 'qualified', label: 'Qualificado', subtitle: 'Informações coletadas', color: 'bg-yellow-500' },
              { id: 'scheduled', label: 'Agendado', subtitle: 'Reunião agendada', color: 'bg-emerald-500' },
              { id: 'won', label: 'Ganho', subtitle: 'Negócio fechado', color: 'bg-purple-500' }
            ]
          }
        };
        const { data: inserted, error: insertErr } = await supabase
          .from('crm_boards')
          .insert([defaultBoard])
          .select()
          .single();
        if (!insertErr && inserted) {
          set({ crmBoards: [inserted] });
        }
      } else {
        set({ crmBoards: data });
      }
    } catch (err) {
      console.error('Erro ao buscar quadros de CRM:', err);
    }
  },

  loadTicketsForContact: async (contactId) => {
    const tenantInfo = get().tenantInfo;
    if (!tenantInfo) return;
    const realContactId = getRealContactId(contactId);

    const contact = get().contacts.find(c => c.id === contactId);
    if (!contact) return;

    const instId = contact.instance_id || tenantInfo.evolution_api_instance;
    if (!instId) {
      set({ contactTickets: [], activeTicket: null });
      return;
    }

    try {
      const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const resolvedUuid = uuidRegex.test(instId)
        ? instId
        : (instanceCache.getId(instId) || (await resolveInstanceUuid(tenantInfo.id, instId)));
      const targetInstId = resolvedUuid || instId;

      let ticketModeEnabled: boolean | null = null;
      const cachedCfg = instanceCache.getTicketConfig(targetInstId);
      if (cachedCfg) {
        ticketModeEnabled = cachedCfg.ticket_mode;
      } else {
        const rawInst = (get().rawInstances || []).find(
          (i: any) => i.id === targetInstId || i.display_name === targetInstId || i.whatsapp_name === targetInstId
        );
        if (rawInst && rawInst.ticket_mode !== undefined) {
          ticketModeEnabled = Boolean(rawInst.ticket_mode);
          instanceCache.set(
            rawInst.id,
            rawInst.display_name || '',
            rawInst.api_key || '',
            rawInst.phone_number || '',
            rawInst.settings,
            { ticket_mode: Boolean(rawInst.ticket_mode), hide_ticket_modal: Boolean(rawInst.hide_ticket_modal) }
          );
        }
      }

      if (ticketModeEnabled === null) {
        let instQuery = supabase
          .from('whatsapp_instances')
          .select('id, display_name, api_key, ticket_mode, hide_ticket_modal');

        if (uuidRegex.test(targetInstId)) {
          instQuery = instQuery.eq('id', targetInstId);
        } else {
          instQuery = instQuery.eq('tenant_id', tenantInfo.id).or(`display_name.eq.${targetInstId},whatsapp_name.eq.${targetInstId}`);
        }

        const { data: instData } = await instQuery.maybeSingle();
        ticketModeEnabled = Boolean(instData?.ticket_mode);
        if (instData?.id) {
          instanceCache.set(
            instData.id,
            instData.display_name || '',
            instData.api_key || '',
            undefined,
            undefined,
            { ticket_mode: Boolean(instData.ticket_mode), hide_ticket_modal: Boolean(instData.hide_ticket_modal) }
          );
        }
      }

      if (!ticketModeEnabled) {
        set({ contactTickets: [], activeTicket: null });
        return;
      }

      const { data: tickets, error } = await supabase
        .from('chat_tickets')
        .select('*')
        .eq('contact_id', realContactId)
        .eq('tenant_id', tenantInfo.id)
        .order('opened_at', { ascending: false });

      if (error) throw error;

      const active = tickets?.find(t => t.status === 'open') || null;
      set({
        contactTickets: tickets || [],
        activeTicket: active
      });

      // Se o contato está ativo (não resolvido/bloqueado) e não tem ticket ativo, abre um automaticamente
      if (contact.conv_status !== 'resolved' && contact.conv_status !== 'closed' && !active) {
        await get().openTicketForContact(contactId);
      }
    } catch (e) {
      console.error('Erro ao carregar tickets:', e);
    }
  },

  openTicketForContact: async (contactId, problemDescription = '') => {
    const tenantInfo = get().tenantInfo;
    if (!tenantInfo) return null;
    const realContactId = getRealContactId(contactId);

    try {
      // 1. Identificar a conversa correspondente
      let convId = '';
      const contact = get().contacts.find(c => c.id === contactId);
      if (contact?.conv_id) {
        convId = contact.conv_id;
      } else {
        const { data: convData } = await supabase
          .from('conversations')
          .select('id')
          .eq('contact_id', realContactId)
          .maybeSingle();
        if (convData) convId = convData.id;
      }

      // 2. Buscar a data do último chamado resolvido para saber a fronteira
      const { data: lastResolved } = await supabase
        .from('chat_tickets')
        .select('closed_at')
        .eq('contact_id', realContactId)
        .eq('status', 'resolved')
        .order('closed_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      // 3. Determinar o opened_at ideal baseado na primeira mensagem da sessão ativa atual (cluster sem gapped > 24h)
      let openedAt = new Date().toISOString();
      if (convId) {
        let msgQuery = supabase
          .from('messages')
          .select('timestamp')
          .eq('conversation_id', convId);

        if (lastResolved?.closed_at) {
          msgQuery = msgQuery.gt('timestamp', lastResolved.closed_at);
        }

        const { data: msgs } = await msgQuery
          .order('timestamp', { ascending: true })
          .limit(300);

        if (msgs && msgs.length > 0) {
          // Identifica o início do atendimento recente procurando por um gap de inatividade > 24h (86.400.000 ms)
          const GAP_MS = 24 * 60 * 60 * 1000;
          let sessionStartIndex = 0;

          for (let i = 1; i < msgs.length; i++) {
            const prevTs = new Date(msgs[i - 1].timestamp).getTime();
            const currTs = new Date(msgs[i].timestamp).getTime();
            if (currTs - prevTs > GAP_MS) {
              sessionStartIndex = i; // Reinicia para o primeiro registro do novo atendimento pós-inatividade
            }
          }

          const sessionStart = new Date(msgs[sessionStartIndex].timestamp);
          const now = new Date();

          // Proteção extra: se a mensagem mais antiga da sessão tiver mais de 7 dias, limita para no máximo 7 dias antes ou o horário atual
          if (now.getTime() - sessionStart.getTime() > 7 * 24 * 60 * 60 * 1000) {
            openedAt = msgs[msgs.length - 1]?.timestamp || now.toISOString();
          } else {
            openedAt = sessionStart.toISOString();
          }
        }
      }

      const { data: newTicket, error } = await supabase
        .from('chat_tickets')
        .insert({
          tenant_id: tenantInfo.id,
          contact_id: realContactId,
          status: 'open',
          problem_description: problemDescription || null,
          opened_at: openedAt,
          metadata: {}
        })
        .select()
        .single();

      if (error) throw error;

      // Update state
      set((state) => ({
        activeTicket: newTicket,
        contactTickets: [newTicket, ...state.contactTickets]
      }));

      return newTicket;
    } catch (e) {
      console.error('Erro ao abrir ticket:', e);
      return null;
    }
  },

  updateActiveTicketDescription: async (ticketId, description) => {
    try {
      const { error } = await supabase
        .from('chat_tickets')
        .update({ problem_description: description })
        .eq('id', ticketId);

      if (error) throw error;

      set((state) => {
        const updatedTickets = state.contactTickets.map(t =>
          t.id === ticketId ? { ...t, problem_description: description } : t
        );
        const updatedActive = state.activeTicket && state.activeTicket.id === ticketId
          ? { ...state.activeTicket, problem_description: description }
          : state.activeTicket;

        return {
          contactTickets: updatedTickets,
          activeTicket: updatedActive
        };
      });
    } catch (e) {
      console.error('Erro ao atualizar descrição do ticket:', e);
    }
  },

  resolveActiveTicket: async (ticketId, problemDescription, resolutionSummary, metadata) => {
    try {
      // Obter o ticket atual para calcular a duração e obter o tenant_id
      const { data: ticket, error: fetchErr } = await supabase
        .from('chat_tickets')
        .select('*')
        .eq('id', ticketId)
        .single();

      if (fetchErr) throw fetchErr;

      // Buscar conversa associada ao contato para verificar mensagens
      let convId = '';
      let convLastMsgAt: string | null = null;
      if (ticket.contact_id) {
        const { data: convData } = await supabase
          .from('conversations')
          .select('id, last_message_at')
          .eq('contact_id', ticket.contact_id)
          .order('last_message_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (convData) {
          convId = convData.id;
          convLastMsgAt = convData.last_message_at;
        }
      }

      // Calcula a data de resolução precisa (hoje ou data da última mensagem com hora zerada)
      const closedAt = await getTicketResolutionDate(supabase, convId, convLastMsgAt);

      // Ajusta opened_at se for posterior ao closed_at (ex: ticket aberto hoje para conversa antiga)
      let effectiveOpenedAt = ticket.opened_at;
      if (effectiveOpenedAt && new Date(effectiveOpenedAt).getTime() > new Date(closedAt).getTime()) {
        effectiveOpenedAt = closedAt;
      }

      // Sincronizar problemas resolvidos do checklist com a base unificada ticket_problems_master
      const checklist = metadata?.checklist || [];
      if (checklist.length > 0 && ticket) {
        const openedAt = new Date(effectiveOpenedAt);
        const closedAtDate = new Date(closedAt);
        const ticketDurationMs = Math.max(0, closedAtDate.getTime() - openedAt.getTime());
        const tenantId = ticket.tenant_id;

        // Buscar todos os problemas mestre existentes desse tenant
        const { data: masterProblems } = await supabase
          .from('ticket_problems_master')
          .select('*')
          .eq('tenant_id', tenantId);

        const normalizedMasterProblems = masterProblems || [];

        // Função de similaridade híbrida (Jaccard de palavras + Sørensen-Dice de bigramas)
        const getSimilarityScore = (s1: string, s2: string): number => {
          const norm1 = s1.toLowerCase().replace(/[^\w\s]/g, '').split(/\s+/).filter(w => w.length > 2);
          const norm2 = s2.toLowerCase().replace(/[^\w\s]/g, '').split(/\s+/).filter(w => w.length > 2);

          if (norm1.length === 0 || norm2.length === 0) return 0.0;

          const set1 = new Set(norm1);
          const set2 = new Set(norm2);

          let intersection = 0;
          set2.forEach(w => {
            if (set1.has(w)) intersection++;
          });

          const wordSimilarity = intersection / Math.max(set1.size, set2.size);

          const clean1 = s1.toLowerCase().replace(/[^\w\s]/g, '').trim();
          const clean2 = s2.toLowerCase().replace(/[^\w\s]/g, '').trim();
          if (clean1 === clean2) return 1.0;
          if (clean1.length < 2 || clean2.length < 2) return 0.0;

          const bigrams1 = new Set<string>();
          for (let i = 0; i < clean1.length - 1; i++) {
            bigrams1.add(clean1.substring(i, i + 2));
          }
          const bigrams2 = new Set<string>();
          for (let i = 0; i < clean2.length - 1; i++) {
            bigrams2.add(clean2.substring(i, i + 2));
          }

          let bigramIntersection = 0;
          bigrams2.forEach(b => {
            if (bigrams1.has(b)) bigramIntersection++;
          });

          const bigramSimilarity = (2.0 * bigramIntersection) / (bigrams1.size + bigrams2.size);

          return 0.4 * wordSimilarity + 0.6 * bigramSimilarity;
        };

        for (const item of checklist) {
          if (!item.text || !item.resolved) continue;

          let matchedProblem: any = null;
          let bestScore = 0;

          for (const mp of normalizedMasterProblems) {
            const score = getSimilarityScore(item.text, mp.problem_title);
            if (score >= 0.70 && score > bestScore) {
              bestScore = score;
              matchedProblem = mp;
            }
          }

          if (matchedProblem) {
            // Incrementar frequência e somar tempo de resolução
            const newFreq = (matchedProblem.frequency || 0) + 1;
            const newTime = Number(matchedProblem.total_resolution_time_ms || 0) + ticketDurationMs;

            await supabase
              .from('ticket_problems_master')
              .update({
                frequency: newFreq,
                total_resolution_time_ms: newTime,
                updated_at: new Date().toISOString()
              })
              .eq('id', matchedProblem.id);
          } else {
            // Inserir novo problema mestre único
            const { data: newRow, error: insertErr } = await supabase
              .from('ticket_problems_master')
              .insert({
                tenant_id: tenantId,
                problem_title: item.text.trim(),
                frequency: 1,
                total_resolution_time_ms: ticketDurationMs
              })
              .select()
              .single();

            if (!insertErr && newRow) {
              normalizedMasterProblems.push(newRow);
            }
          }
        }
      }

      const { error } = await supabase
        .from('chat_tickets')
        .update({
          status: 'resolved',
          opened_at: effectiveOpenedAt,
          closed_at: closedAt,
          problem_description: problemDescription,
          resolution_summary: resolutionSummary,
          metadata: metadata
        })
        .eq('id', ticketId);

      if (error) throw error;

      set((state) => {
        const updatedTickets = state.contactTickets.map(t =>
          t.id === ticketId ? {
            ...t,
            status: 'resolved' as const,
            opened_at: effectiveOpenedAt,
            closed_at: closedAt,
            problem_description: problemDescription,
            resolution_summary: resolutionSummary,
            metadata: metadata
          } : t
        );
        const updatedActive = state.activeTicket && state.activeTicket.id === ticketId ? null : state.activeTicket;

        return {
          contactTickets: updatedTickets,
          activeTicket: updatedActive
        };
      });
    } catch (e) {
      console.error('Erro ao resolver ticket:', e);
    }
  },

  subscribeToNewMessages: (force?: boolean) => {
    const state = get() as any;
    let tenantId = state.tenantInfo?.id;
    if (!tenantId && typeof window !== 'undefined') {
      tenantId = (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id'));
    }
    if (!tenantId || tenantId === 'undefined' || tenantId === 'null' || !tenantId.trim()) {
      // Tenant em resolução ou usuário em processo de boot/autenticação. Retorna silenciosamente.
      return;
    }

    const expectedMainTopic = `realtime:realtime_chat_${tenantId}`;
    const expectedInboxTopic = `realtime:tenant:${tenantId}:inbox`;
    const activeChannels = supabase.getChannels();
    const mainCh = activeChannels.find(c => c.topic === expectedMainTopic) as any;
    const inboxCh = activeChannels.find(c => c.topic === expectedInboxTopic) as any;
    const areChannelsHealthy =
      state.isSubscribed &&
      state.realtimeStatus === 'connected' &&
      mainCh && (mainCh.state === 'joined' || mainCh.state === 'joining') &&
      inboxCh && (inboxCh.state === 'joined' || inboxCh.state === 'joining');

    if (areChannelsHealthy && !force) return; // React 18 protection + validação real do socket

    set({ isSubscribed: true, realtimeStatus: 'connecting' } as any);

    // Inicia monitor Keep-Alive do Realtime
    if (typeof window !== 'undefined') {
      const win = window as any;
      if (!win._realtimeCheckInterval) {
        win._realtimeCheckInterval = setInterval(() => {
          if (window.navigator?.onLine === false) return;
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
          const currentTenantId = get().tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
          if (!currentTenantId || currentTenantId === 'undefined' || currentTenantId === 'null' || !currentTenantId.trim()) {
            return;
          }
          const currentStatus = get().realtimeStatus;
          const chs = supabase.getChannels();
          const mCh = chs.find(c => c.topic === `realtime:realtime_chat_${currentTenantId}`) as any;
          const iCh = chs.find(c => c.topic === `realtime:tenant:${currentTenantId}:inbox`) as any;
          const isDeadSocket = !mCh || (mCh.state !== 'joined' && mCh.state !== 'joining') || !iCh || (iCh.state !== 'joined' && iCh.state !== 'joining');

          if (currentStatus === 'disconnected' || isDeadSocket) {
            console.debug('[Realtime Monitor] Detectado canal desconectado ou inativo. Forçando auto-reparo do realtime...');
            get().subscribeToNewMessages(true);
          }
        }, 10000); // Checa a cada 10 segundos para reconexão super rápida
      }

      if (!win._hasRealtimeListeners) {
        win._hasRealtimeListeners = true;

        const triggerRepair = () => {
          if (window.navigator?.onLine === false) return;
          const currentTenantId = get().tenantInfo?.id || localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id');
          if (!currentTenantId || currentTenantId === 'undefined' || currentTenantId === 'null' || !currentTenantId.trim()) {
            return;
          }
          const currentStatus = get().realtimeStatus;
          const chs = supabase.getChannels();
          const mCh = chs.find(c => c.topic === `realtime:realtime_chat_${currentTenantId}`) as any;
          const isDeadSocket = !mCh || (mCh.state !== 'joined' && mCh.state !== 'joining');
          // Se estiver offline ou se não houver canais saudáveis no cliente Supabase
          if (currentStatus === 'disconnected' || chs.length === 0 || isDeadSocket) {
            console.debug('[Realtime Window Events] Foco ou rede restabelecidos, mas Realtime inativo. Reparando...');
            get().subscribeToNewMessages(true);
          }
        };

        window.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            globalWakeTransitionTracker.recordTransition('visibility_visible');
            triggerRepair();
          }
        });
        window.addEventListener('online', () => {
          globalWakeTransitionTracker.recordTransition('network_online');
          triggerRepair();
        });
        window.addEventListener('focus', triggerRepair);
      }
    }

    const scheduleCoalescedRealtimeReconnect = (delayMs: number) => {
      if (typeof window === 'undefined') return;
      const win = window as any;
      if (win._realtimeReconnectTimer) return;
      win._realtimeReconnectTimer = setTimeout(() => {
        win._realtimeReconnectTimer = null;
        if (window.navigator?.onLine === false) return;
        const curTenant =
          get().tenantInfo?.id ||
          localStorage.getItem('current_tenant_id') ||
          sessionStorage.getItem('current_tenant_id');
        if (!curTenant || curTenant === 'undefined' || curTenant === 'null' || !curTenant.trim()) {
          return;
        }
        get().subscribeToNewMessages(true);
      }, delayMs);
    };

    const inboxChannelName = `tenant:${tenantId}:inbox`;
    const channelName = `realtime_chat_${tenantId}`;
    const auxChannelName = `realtime_aux_${tenantId}`;
    const auxNotesChannelName = `realtime_aux_notes_${tenantId}`;
    const auxAppointmentsChannelName = `realtime_aux_appointments_${tenantId}`;
    const labelsChannelName = `realtime_labels_${tenantId}`;
    let isIntentionalTeardown = false;
    try {
      if (typeof window !== 'undefined') {
        const win = window as any;
        if (win._realtimeReconnectTimer) {
          clearTimeout(win._realtimeReconnectTimer);
          win._realtimeReconnectTimer = null;
        }
        if (Array.isArray(win._realtimeAuxTimers)) {
          for (const t of win._realtimeAuxTimers) clearTimeout(t);
        }
        win._realtimeAuxTimers = [];
      }
      // Remove tanto canais duplicados do mesmo tenant quanto eventuais canais órfãos de empresas anteriores
      for (const ch of [...supabase.getChannels()]) {
        if (
          ch.topic === `realtime:${inboxChannelName}` ||
          ch.topic === `realtime:${channelName}` ||
          ch.topic === `realtime:${auxChannelName}` ||
          ch.topic === `realtime:${auxNotesChannelName}` ||
          ch.topic === `realtime:${auxAppointmentsChannelName}` ||
          ch.topic === `realtime:${labelsChannelName}` ||
          ch.topic.startsWith('realtime:realtime_chat_') ||
          ch.topic.startsWith('realtime:realtime_aux_') ||
          ch.topic.startsWith('realtime:realtime_labels_') ||
          (ch.topic.startsWith('realtime:tenant:') && ch.topic.endsWith(':inbox'))
        ) {
          (ch as any)._intentionalTeardown = true;
          supabase.removeChannel(ch);
        }
      }
    } catch (e) {
      console.debug('[Realtime] Erro ao limpar canais anteriores:', e);
    }

    const inboxChannel = supabase.channel(inboxChannelName);
    inboxChannel
      .on('broadcast', { event: 'message.update' }, (payload: any) => {
        const data = payload?.payload;
        if (!data) return;
        console.log('[Realtime Broadcast] message.update recebido:', data);
        const resolvedErrorMsg =
          data.errorMessage ||
          data.error_message ||
          data.metadata?.error_message ||
          data.raw_payload?.error_message ||
          data.message?.metadata?.error_message ||
          data.message?.raw_payload?.error_message ||
          undefined;
        const resolvedMockId =
          data.mock_id ||
          (data.outbox_id ? `EDGE_${String(data.outbox_id).replace(/-/g, '')}` : undefined) ||
          (data.client_message_id ? `EDGE_${String(data.client_message_id).replace(/-/g, '')}` : undefined);

        if (data.status) {
          get().updateMessageStatusLocally(
            {
              whatsapp_id: data.whatsapp_message_id,
              mock_id: resolvedMockId,
              id: data.id,
              text: data.text_content
            },
            data.status,
            data.whatsapp_message_id,
            resolvedErrorMsg
          );
          if (data.status === 'error' || data.status === 'failed' || data.status === 'ERROR' || data.status === 'FAILED') {
            useDevStore.getState().addLog({
              type: 'error',
              source: 'Baileys Outbox',
              message: `[Falha de Envio WhatsApp${data.delivery_error_code ? ` • ${data.delivery_error_code}` : ''}] ${resolvedErrorMsg || 'Não foi possível entregar a mensagem no WhatsApp.'}`,
              details: {
                whatsapp_message_id: data.whatsapp_message_id,
                mock_id: resolvedMockId,
                chat_jid: data.chat_jid,
                delivery_error_code: data.delivery_error_code || data.metadata?.delivery_error_code,
                reason: resolvedErrorMsg
              }
            });
          }
        }
        if (
          data.media_url ||
          data.media_metadata ||
          data.transcription ||
          data.text_content !== undefined ||
          data.raw_payload ||
          data.metadata ||
          data.message ||
          resolvedErrorMsg
        ) {
          const nextTranscription = data.transcription ?? data.message?.transcription;
          const nextMediaMetadata = data.media_metadata ?? data.message?.media_metadata;
          const nextPayload = data.raw_payload ?? data.message?.raw_payload;
          const isFailureStatus = data.status === 'error' || data.status === 'failed' || data.status === 'ERROR' || data.status === 'FAILED';
          get().updateMessageLocally(
            {
              whatsapp_id: data.whatsapp_message_id,
              id: data.id,
              mock_id: resolvedMockId
            },
            {
              ...(data.media_url ? { mediaUrl: data.media_url } : {}),
              ...(nextMediaMetadata ? { mediaMetadata: nextMediaMetadata } : {}),
              ...(nextTranscription ? { transcription: nextTranscription } : {}),
              ...(data.text_content !== undefined ? { text: data.text_content } : {}),
              ...(data.status ? { status: data.status } : {}),
              ...(nextPayload ? { payload: nextPayload, raw_payload: nextPayload } : {}),
              ...(resolvedErrorMsg ? { errorMessage: resolvedErrorMsg } : {}),
              ...((data.metadata || (isFailureStatus && resolvedErrorMsg))
                ? {
                    metadata: {
                      ...(data.metadata || {}),
                      ...(resolvedErrorMsg ? { error_message: resolvedErrorMsg } : {})
                    }
                  }
                : {})
            }
          );
        }
      })
      .on('broadcast', { event: 'contact.updated' }, (payload: any) => {
        const data = payload?.payload;
        if (!data) return;
        const incomingContact = data.contact && typeof data.contact === 'object' ? data.contact : data;
        const targetContactUuid = incomingContact.id || data.contact_id;
        const targetConvId = data.conversation_id || incomingContact.conv_id;
        const targetPhone = incomingContact.phone || data.contact_phone || data.phone;
        const incomingProfile = incomingContact.customer_profile ?? data.customer_profile;
        const incomingTags = Array.isArray(incomingContact.tags)
          ? incomingContact.tags
          : Array.isArray(data.tags)
          ? data.tags
          : null;

        if (!targetContactUuid && !targetConvId && !targetPhone) return;

        set((s) => {
          let changed = false;
          const nextContacts = s.contacts.map((c) => {
            const cRealId = getRealContactId(c.id);
            const matched =
              (targetContactUuid && cRealId === getRealContactId(targetContactUuid)) ||
              (targetConvId && c.conv_id && c.conv_id === targetConvId) ||
              (targetPhone && c.phone && isSameBrPhone(c.phone, targetPhone));
            if (!matched) return c;

            changed = true;
            const nextProfile = mergeIncomingCustomerProfile(c.customer_profile, incomingProfile);
            const nextLabels =
              incomingTags && Array.isArray(s.tenantLabels) && s.tenantLabels.length > 0
                ? s.tenantLabels.filter((tl: any) => incomingTags.includes(tl.id))
                : c.conv_labels;
            return {
              ...c,
              ...(incomingProfile !== undefined ? { customer_profile: nextProfile } : {}),
              ...(incomingTags ? { tags: incomingTags, conv_labels: nextLabels } : {})
            };
          });
          return changed ? { contacts: nextContacts } : s;
        });
      })
      .on('broadcast', { event: 'message.new' }, (payload: any) => {
        const data = payload?.payload;
        if (!data) return;
        const rawMsg = data.message && typeof data.message === 'object' ? data.message : data;
        const msgText = rawMsg?.text_content ?? rawMsg?.text ?? '';
        const msgTs = rawMsg?.timestamp ?? data.timestamp ?? Date.now();
        const targetConvId = data.conversation_id || rawMsg?.conversation_id;
        const targetContactUuid = rawMsg?.contact_id || data.contact_id;
        const targetPhone = data.contact_phone || rawMsg?.phone;
        const incomingProfile = data.customer_profile;

        const testDerived = applyPdvKdsMessageToCustomerProfile(null, msgText, msgTs);
        if (!testDerived && !incomingProfile) return;

        set((s) => {
          let changed = false;
          const msgTsMs = new Date(msgTs).getTime();
          const nextContacts = s.contacts.map((c) => {
            const matched =
              (targetConvId && c.conv_id && c.conv_id === targetConvId) ||
              (targetContactUuid && getRealContactId(c.id) === getRealContactId(targetContactUuid)) ||
              (targetPhone && c.phone && isSameBrPhone(c.phone, targetPhone));
            if (!matched) return c;

            let nextProfile = mergeIncomingCustomerProfile(c.customer_profile, incomingProfile);
            const pdvProfile = applyPdvKdsMessageToCustomerProfile(nextProfile, msgText, msgTs);
            if (pdvProfile) nextProfile = pdvProfile;
            if (!nextProfile) return c;

            changed = true;
            const prevTs = c.lastMsgTimestamp || 0;
            const isNewer = Number.isFinite(msgTsMs) && msgTsMs >= prevTs;
            return {
              ...c,
              customer_profile: nextProfile,
              ...(isNewer && msgText
                ? {
                    lastMsgTimestamp: msgTsMs,
                    last_message_preview: msgText
                  }
                : {})
            };
          });
          return changed ? { contacts: nextContacts } : s;
        });
      })
      .on('broadcast', { event: 'message.new_outbound' }, (payload: any) => {
        const data = payload?.payload;
        if (!data) return;
        const rawMsg = data.message && typeof data.message === 'object' ? data.message : data;
        const msgText = rawMsg?.text_content ?? rawMsg?.text ?? '';
        const msgTs = rawMsg?.timestamp ?? data.timestamp ?? Date.now();
        const targetConvId = data.conversation_id || rawMsg?.conversation_id;
        const targetContactUuid = rawMsg?.contact_id || data.contact_id;
        const targetPhone = data.contact_phone || rawMsg?.phone;
        const incomingProfile = data.customer_profile;

        const testDerived = applyPdvKdsMessageToCustomerProfile(null, msgText, msgTs);
        if (!testDerived && !incomingProfile) return;

        set((s) => {
          let changed = false;
          const msgTsMs = new Date(msgTs).getTime();
          const nextContacts = s.contacts.map((c) => {
            const matched =
              (targetConvId && c.conv_id && c.conv_id === targetConvId) ||
              (targetContactUuid && getRealContactId(c.id) === getRealContactId(targetContactUuid)) ||
              (targetPhone && c.phone && isSameBrPhone(c.phone, targetPhone));
            if (!matched) return c;

            let nextProfile = mergeIncomingCustomerProfile(c.customer_profile, incomingProfile);
            const pdvProfile = applyPdvKdsMessageToCustomerProfile(nextProfile, msgText, msgTs);
            if (pdvProfile) nextProfile = pdvProfile;
            if (!nextProfile) return c;

            changed = true;
            const prevTs = c.lastMsgTimestamp || 0;
            const isNewer = Number.isFinite(msgTsMs) && msgTsMs >= prevTs;
            return {
              ...c,
              customer_profile: nextProfile,
              ...(isNewer && msgText
                ? {
                    lastMsgTimestamp: msgTsMs,
                    last_message_preview: msgText
                  }
                : {})
            };
          });
          return changed ? { contacts: nextContacts } : s;
        });
      })
      .on('broadcast', { event: 'conversation.resolved' }, (rawPayload: any) => {
        const data = rawPayload?.payload && typeof rawPayload.payload === 'object' ? rawPayload.payload : rawPayload;
        if (!data) return;

        const activeRealtimeTenantId =
          get().tenantInfo?.id ||
          (typeof window !== 'undefined'
            ? (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id'))
            : tenantId);
        const eventTenantId = data.tenantId || data.tenant_id;
        if (eventTenantId && activeRealtimeTenantId && eventTenantId !== activeRealtimeTenantId) {
          return;
        }

        const targetConvId: string | null = data.conversationId || data.conversation_id || null;
        const targetContactUuid: string | null = data.contactId || data.contact_id || null;
        const targetInstanceId: string | null = data.instanceId || data.instance_id || null;
        if (!targetConvId && !targetContactUuid) return;

        // Registra trava anti-eco tardio (<6s) para evitar falsos toasts de "Ticket Reaberto" caso um WAL antigo chegue fora de ordem
        const resolveTs = Date.now();
        if (targetConvId) {
          recentlyResolvedConvAt.set(targetConvId, resolveTs);
        }
        if (targetContactUuid) {
          const instKey = targetInstanceId
            ? (instanceCache.getId(targetInstanceId) || targetInstanceId)
            : 'default';
          recentlyResolvedConvAt.set(`${getRealContactId(targetContactUuid)}_${instKey}`, resolveTs);
        }

        const incomingSysMsg = data.systemMessage || data.system_message || null;
        const shouldUnpauseAi = data.aiPaused === false || data.ai_paused === false;

        set((s) => {
          let changed = false;
          const targetInstUuid = targetInstanceId
            ? (instanceCache.getId(targetInstanceId) || targetInstanceId)
            : null;

          const nextContacts = s.contacts.map((c) => {
            const matchesConv = Boolean(targetConvId && c.conv_id && c.conv_id === targetConvId);
            const cRealId = getRealContactId(c.id);
            const contactInstRaw =
              c.id && c.id.includes('_') && c.id.split('_')[1] !== 'default'
                ? c.id.split('_')[1]
                : (c.instance_id || 'default');
            const cInstUuid = instanceCache.getId(contactInstRaw) || contactInstRaw;
            const isSameInst =
              !targetInstUuid ||
              contactInstRaw === 'default' ||
              cInstUuid === targetInstUuid ||
              c.instance_id === targetInstanceId;
            const matchesContactAndInst = Boolean(
              targetContactUuid &&
                cRealId === getRealContactId(targetContactUuid) &&
                isSameInst
            );

            if (!matchesConv && !matchesContactAndInst) return c;

            changed = true;
            let nextMessages = c.messages || [];
            let sysPreviewText: string | null = null;

            if (incomingSysMsg && typeof incomingSysMsg === 'object') {
              const msgId = String(incomingSysMsg.id || '');
              const msgText = String(incomingSysMsg.text_content ?? incomingSysMsg.text ?? '').trim();
              if (msgText) {
                sysPreviewText = msgText;
              }
              if (msgId && msgText) {
                const normalizedSysMsg: MessageType = {
                  id: msgId,
                  text: msgText,
                  sender: (incomingSysMsg.sender_type || incomingSysMsg.sender || 'system') as MessageType['sender'],
                  status: incomingSysMsg.status || 'sent',
                  timestamp: incomingSysMsg.timestamp
                    ? new Date(incomingSysMsg.timestamp)
                    : new Date(data.resolvedAt || Date.now())
                };
                const existingIdx = nextMessages.findIndex((m) => m.id === msgId);
                if (existingIdx !== -1) {
                  const copy = [...nextMessages];
                  copy[existingIdx] = { ...copy[existingIdx], ...normalizedSysMsg };
                  nextMessages = copy;
                } else {
                  nextMessages = sortMessagesChronologically([...nextMessages, normalizedSysMsg]);
                }
              }
            }

            const resolvedContact: ContactType = {
              ...c,
              ...(targetConvId && !c.conv_id ? { conv_id: targetConvId } : {}),
              conv_status: 'resolved',
              unread: 0,
              assigned_to: null,
              snoozed_until: null,
              snoozed_at: null,
              snoozed_by: null,
              ...(shouldUnpauseAi
                ? {
                    ai_paused: false,
                    ai_paused_manually: false,
                    bot_status: 'active' as const,
                    bot_paused_until: null
                  }
                : {}),
              ...(sysPreviewText ? { last_message_preview: sysPreviewText } : {}),
              messages: nextMessages
            };
            (resolvedContact as any).lastClientMsgAt = 0;
            return resolvedContact;
          });

          return changed ? { contacts: nextContacts } : s;
        });
      })
      .subscribe((subStatus) => {
        const wasIntentional = isIntentionalTeardown || Boolean((inboxChannel as any)?._intentionalTeardown);
        if (wasIntentional && subStatus !== 'SUBSCRIBED') return;

        if (subStatus === 'SUBSCRIBED') {
          console.log('[Realtime Broadcast] Canal inbox status:', subStatus);
          globalRealtimeChannelErrorTracker.recordSubscribed(`inbox:${tenantId}`);
          return;
        }

        if (subStatus === 'CHANNEL_ERROR' || subStatus === 'TIMED_OUT') {
          const decision = globalRealtimeChannelErrorTracker.recordFailure({
            channelKey: `inbox:${tenantId}`,
            channelLabel: 'Realtime Inbox Broadcast',
            topicName: inboxChannelName,
            status: subStatus,
            tenantId,
            isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
            visibilityState: typeof document !== 'undefined' ? document.visibilityState : 'visible',
            isInWakeGrace: globalWakeTransitionTracker.isInGraceWindow()
          });
          if (decision.shouldEmit) {
            reportTelemetryEvent(decision.telemetryEvent);
          } else {
            console.debug(
              `[Realtime Inbox Broadcast] Oscilação transitória (${subStatus}, tentativa ${decision.consecutiveErrors}/3) em ${inboxChannelName}. Reconectando em 4s...`
            );
          }
          scheduleCoalescedRealtimeReconnect(4000);
        }
      });

    const channel = supabase.channel(channelName);

    // Escuta novas mensagens e atualizações em tempo real (ex: término de upload de mídia em background)
    channel
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages', filter: `tenant_id=eq.${tenantId}` }, (payload) => {
        const updated = payload.new as any;
        if (!updated) return;
        const walErrMsg =
          updated.error_message ||
          updated.metadata?.error_message ||
          updated.raw_payload?.error_message ||
          updated.raw_payload?.metadata?.error_message ||
          undefined;
        get().updateMessageLocally(
          {
            id: updated.id,
            whatsapp_id: updated.whatsapp_message_id
          },
          {
            mediaUrl: updated.media_url || undefined,
            mediaMetadata: updated.media_metadata || undefined,
            transcription: updated.transcription || undefined,
            status: updated.status || undefined,
            text: updated.text_content || undefined,
            payload: updated.raw_payload || undefined,
            raw_payload: updated.raw_payload || undefined,
            ...(walErrMsg ? { errorMessage: walErrMsg } : {}),
            ...((updated.metadata || walErrMsg)
              ? { metadata: { ...(updated.metadata || {}), ...(walErrMsg ? { error_message: walErrMsg } : {}) } }
              : {})
          }
        );
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `tenant_id=eq.${tenantId}` }, async (payload) => {
        const m = payload.new as any;
        const activeRealtimeTenantId =
          get().tenantInfo?.id ||
          (typeof window !== 'undefined'
            ? (localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id'))
            : tenantId);
        if (m?.tenant_id && activeRealtimeTenantId && m.tenant_id !== activeRealtimeTenantId) {
          return;
        }
        // Allow system and automation messages to sync in realtime so they display on screen

        let targetContactId = null;
        let convInstanceId = m.instance_id || null;
        let fetchedConvMeta: any = null;
        const CONV_REALTIME_META_SELECT = 'id, contact_id, instance_id, tenant_id, status, ai_paused, ai_paused_manually, snoozed_until, snoozed_at, snoozed_by, assigned_to, unread_count, is_pinned, is_favorite, priority';

        const currentState = get();

        // 0. Cache em memória para resolução instantânea (0ms) sem bater no Supabase
        if (m.conversation_id && conversationMetadataCache.has(m.conversation_id)) {
          const cachedConv = conversationMetadataCache.get(m.conversation_id)!;
          targetContactId = cachedConv.contact_id;
          convInstanceId = m.instance_id || cachedConv.instance_id;
        }

        // 1. Tenta achar o contato localmente pelo conv_id
        let targetContactLocally = m.conversation_id
          ? currentState.contacts.find((c: any) => c.conv_id === m.conversation_id)
          : null;

        if (targetContactLocally) {
          targetContactId = targetContactLocally.id.split('_')[0];
          convInstanceId = m.instance_id || targetContactLocally.instance_id;
          if (m.conversation_id && targetContactId) {
            conversationMetadataCache.set(m.conversation_id, { contact_id: targetContactId, instance_id: convInstanceId });
          }
        }

        // 2. Se não achou localmente, busca metadados completos (incluindo status real) na tabela conversations (escopado ao tenantId)
        if (!targetContactId && m.conversation_id) {
          try {
            const { data: conv } = await supabase
              .from('conversations')
              .select(CONV_REALTIME_META_SELECT)
              .eq('tenant_id', tenantId)
              .eq('id', m.conversation_id)
              .maybeSingle();
            if (conv) {
              fetchedConvMeta = conv;
              targetContactId = conv.contact_id;
              convInstanceId = conv.instance_id;
              conversationMetadataCache.set(m.conversation_id, { contact_id: conv.contact_id, instance_id: conv.instance_id });
            }
          } catch (err) {
            console.error('[Realtime] Erro ao buscar conversa:', err);
          }
        }

        // 3. Concorrência: se ainda não achou a conversa, aguarda 300ms e tenta novamente
        if (!targetContactId && m.conversation_id) {
          await new Promise(resolve => setTimeout(resolve, 300));
          try {
            const { data: conv } = await supabase
              .from('conversations')
              .select(CONV_REALTIME_META_SELECT)
              .eq('tenant_id', tenantId)
              .eq('id', m.conversation_id)
              .maybeSingle();
            if (conv) {
              fetchedConvMeta = conv;
              targetContactId = conv.contact_id;
              convInstanceId = conv.instance_id;
              conversationMetadataCache.set(m.conversation_id, { contact_id: conv.contact_id, instance_id: conv.instance_id });
            }
          } catch (err) {
            console.error('[Realtime Retry] Erro ao buscar conversa:', err);
          }
        }

        // Se realmente não tem contato associado, ignora
        if (!targetContactId) {
          console.warn('[Realtime] Ignorando msg INSERT por falta de contact_id mapeado:', m);
          return;
        }

        // Resolução antecipada do contato local por realContactId e instância estrita
        if (!targetContactLocally && targetContactId) {
          targetContactLocally = currentState.contacts.find((c: any) =>
            getRealContactId(c.id) === targetContactId &&
            (!convInstanceId || convInstanceId === 'default' || c.instance_id === convInstanceId)
          );

          if (targetContactLocally && !targetContactLocally.conv_id && m.conversation_id) {
            targetContactLocally.conv_id = m.conversation_id;
          }
        }

        const expectedCompositeId = targetContactId + '_' + (convInstanceId || 'default');

        // Re-verifica localmente com o targetContactId e expectedCompositeId
        if (!targetContactLocally) {
          targetContactLocally = currentState.contacts.find((c: any) =>
            c.id === expectedCompositeId ||
            (c.conv_id && m.conversation_id && c.conv_id === m.conversation_id)
          );
        }

        let cData = null;
        if (!targetContactLocally) {
          try {
            const { data } = await supabase
              .from('contacts')
              .select('*')
              .eq('tenant_id', tenantId)
              .eq('id', targetContactId)
              .maybeSingle();
            cData = data;
            if (!cData) return;
          } catch (err) {
            console.error('[Realtime] Erro ao buscar contato no Supabase:', err);
            return;
          }
        } else {
          cData = { ...targetContactLocally };
          cData.id = targetContactId;
          if (cData.conv_id === undefined || cData.conv_id === null) {
            cData.conv_id = m.conversation_id;
          }
        }

        // Determina a instância efetiva da mensagem
        const effectiveInstanceId = convInstanceId || m.instance_id || cData.instance_id;
        cData.instance_id = effectiveInstanceId;

        // RBAC RIGOROSO: Verifica se a caixa (effectiveInstanceId) é permitida para o usuário logado
        if (effectiveInstanceId && !hasUserAccessToInstance(effectiveInstanceId)) {
          console.log(`[Realtime RBAC] Bloqueando mensagem da caixa sem permissão: ${effectiveInstanceId}`);
          return;
        }

        const expectedCompositeIdRefined = targetContactId + '_' + (effectiveInstanceId || 'default');

        if (!targetContactLocally) {
          targetContactLocally = currentState.contacts.find((c: any) =>
            c.id === expectedCompositeIdRefined ||
            (
              ((c.whatsapp_jid && c.whatsapp_jid === cData.whatsapp_jid) || (c.phone && c.phone === cData.phone)) &&
              (c.instance_id === effectiveInstanceId || (!c.instance_id && effectiveInstanceId === 'default'))
            )
          );
        }

        const wasAbsentLocallyBeforeMessage = !targetContactLocally;
        let preInsertConvStatus = targetContactLocally?.conv_status ?? fetchedConvMeta?.status ?? null;
        const startOfTodayLocalMs = (() => {
          const d = new Date();
          d.setHours(0, 0, 0, 0);
          return d.getTime();
        })();
        const prevClientTsCandidate = Number(
          (targetContactLocally as any)?.lastRealClientMsgAt ||
          (targetContactLocally as any)?.lastClientMsgAt ||
          targetContactLocally?.lastMsgTimestamp ||
          0
        );
        const hadActiveClientMsgTodayBeforeMessage =
          !wasAbsentLocallyBeforeMessage &&
          prevClientTsCandidate >= startOfTodayLocalMs &&
          preInsertConvStatus !== 'resolved' &&
          preInsertConvStatus !== 'closed' &&
          preInsertConvStatus !== 'snoozed';

        if (!targetContactLocally) {
          // Se o contact_id veio do conversationMetadataCache sem consultar o status atual da conversa, busca o status real do banco antes de injetar
          if (!fetchedConvMeta && m.conversation_id) {
            try {
              const { data: convMeta } = await supabase
                .from('conversations')
                .select(CONV_REALTIME_META_SELECT)
                .eq('tenant_id', tenantId)
                .eq('id', m.conversation_id)
                .maybeSingle();
              if (convMeta) {
                fetchedConvMeta = convMeta;
                if (!preInsertConvStatus && convMeta.status) preInsertConvStatus = convMeta.status;
              }
            } catch (err) {
              console.warn('[Realtime] Falha ao consultar status da conversa para novo card local:', err);
            }
          }

          const msgTsForInit = m.timestamp ? new Date(m.timestamp).getTime() : Date.now();
          const isHistoricalForInit = Number.isFinite(msgTsForInit) && (Date.now() - msgTsForInit) > (5 * 60000);
          const initialConvStatus = resolveRealtimeMessageInitialConvStatus({
            dbConvStatus: fetchedConvMeta?.status ?? null,
            dbConvAiPaused: Boolean(fetchedConvMeta?.ai_paused),
            contactBotStatus: cData.bot_status ?? null,
            senderType: m.sender_type ?? null,
            direction: m.direction ?? null,
            fromMe: Boolean(m.from_me || m.raw_payload?.key?.fromMe),
            isHistorical: isHistoricalForInit
          });

          cData.id = expectedCompositeIdRefined;
          cData.conv_id = m.conversation_id;
          cData.conv_status = initialConvStatus;
          cData.ai_paused = Boolean(fetchedConvMeta?.ai_paused || cData.bot_status === 'paused');
          cData.ai_paused_manually = Boolean(fetchedConvMeta?.ai_paused_manually || cData.bot_status === 'paused');
          cData.snoozed_until = fetchedConvMeta?.snoozed_until ?? null;
          cData.snoozed_at = fetchedConvMeta?.snoozed_at ?? null;
          cData.snoozed_by = fetchedConvMeta?.snoozed_by ?? null;
          cData.assigned_to = fetchedConvMeta?.assigned_to ?? null;
          if (fetchedConvMeta?.is_pinned !== undefined) cData.is_pinned = fetchedConvMeta.is_pinned;
          if (fetchedConvMeta?.is_favorite !== undefined) cData.is_favorite = fetchedConvMeta.is_favorite;
          if (fetchedConvMeta?.priority !== undefined) cData.priority = fetchedConvMeta.priority;
          cData.unread = Number(fetchedConvMeta?.unread_count || 0);
          get().upsertContactLocally(cData as any);
        }

        const cid = targetContactLocally ? targetContactLocally.id : expectedCompositeIdRefined;
        const prevUnreadBeforeAdd = get().contacts.find(c =>
          c.id === cid ||
          (c.conv_id && m.conversation_id && c.conv_id === m.conversation_id)
        )?.unread || 0;

        const isBlocked = cData.is_blocked || (targetContactLocally && targetContactLocally.is_blocked);
        if (isBlocked) {
          console.log(`[Realtime] Mensagem ignorada silenciosamente (Contato Bloqueado). CID: ${cid}`);
          return;
        }

        const advanced = parseAdvancedMsgMetadata(m);

        // Verifica automações
        let isIgnored = false;
        let isIgnoredSilent = false;

        const activeAutomations = get().automations.filter((auto: any) => auto.is_active && m.text_content);

        for (const auto of activeAutomations) {
          const patternText = auto.condition_text || auto.keyword || '';
          if (!patternText) continue;

          if (auto.action_type === 'extract_contact_name') {
            const stateSnapshot = get();
            const blockedNames = [
              stateSnapshot.tenantInfo?.name,
              ...((stateSnapshot.rawInstances || []).map((inst: { display_name?: string | null }) => inst?.display_name))
            ].filter(Boolean);

            const extractedName = extractContactNameFromAutomation({
              textContent: m.text_content,
              conditionText: patternText,
              senderType: m.sender_type,
              direction: m.direction,
              fromMe: Boolean(m.raw_payload?.key?.fromMe),
              existingContact: targetContactLocally || cData,
              blockedNames
            });

            if (extractedName && cid) {
              const realId = getRealContactId(cid);
              setTimeout(async () => {
                try {
                  const { data: latestDbContact } = await supabase
                    .from('contacts')
                    .select('id, name, custom_name, phone')
                    .eq('id', realId)
                    .maybeSingle();

                  // Evita corrida multi-aba e nunca sobrescreve contato que já possui nome real ou custom_name (nem injeta snapshot antigo de conv_status)
                  if (!latestDbContact || !needsContactName(latestDbContact)) {
                    if (latestDbContact?.name && latestDbContact.name !== targetContactLocally?.name) {
                      get().upsertContactLocally({
                        id: cid,
                        tenant_id: cData.tenant_id || tenantId,
                        instance_id: effectiveInstanceId,
                        phone: latestDbContact.phone || cData.phone,
                        whatsapp_jid: cData.whatsapp_jid,
                        custom_name: latestDbContact.custom_name,
                        name: latestDbContact.name
                      } as ContactRow);
                    }
                    return;
                  }

                  console.log(`[Automation] Extraindo e salvando nome do contato: ${extractedName}`);
                  const { error: updErr } = await supabase
                    .from('contacts')
                    .update({ name: extractedName })
                    .eq('id', realId)
                    .is('custom_name', null);

                  if (!updErr) {
                    get().upsertContactLocally({
                      id: cid,
                      tenant_id: cData.tenant_id || tenantId,
                      instance_id: effectiveInstanceId,
                      phone: latestDbContact?.phone || cData.phone,
                      whatsapp_jid: cData.whatsapp_jid,
                      custom_name: latestDbContact?.custom_name ?? null,
                      name: extractedName
                    } as ContactRow);
                  }
                } catch (err) {
                  console.warn('[Automation] Falha ao aplicar extração segura de nome:', err);
                }
              }, 250);
            }
            continue;
          }

          // Escapa caracteres especiais de regex para regras de ignorar/silenciar
          const escapedPattern = patternText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const finalPattern = escapedPattern.replace(/\\\(X\\\)/ig, '(.*)');
          const regex = new RegExp(finalPattern, 'im');
          const match = m.text_content.match(regex);

          if (match && ['ignore', 'ignore_message', 'ignore_message_silent'].includes(auto.action_type)) {
            isIgnored = true;
            if (auto.action_type === 'ignore_message_silent') isIgnoredSilent = true;
          }
        }

        get().addMessageLocally(cid, {
          id: m.id,
          whatsapp_id: m.whatsapp_message_id,
          conversation_id: m.conversation_id,
          text: advanced.text || m.text_content,
          sender: m.sender_type || 'client',
          mediaUrl: m.media_url,
          mediaType: advanced.mediaType,
          mediaMetadata: m.media_metadata || undefined,
          status: m.status,
          timestamp: new Date(m.timestamp),
          quoted: advanced.quoted,
          buttons: advanced.buttons,
          transcription: m.transcription,
          vcardWaid: advanced.vcardWaid,
          isIgnored: isIgnored,
          isIgnoredSilent: isIgnoredSilent,
          payload: m.raw_payload || m.payload,
          raw_payload: m.raw_payload || m.payload
        });

        // Reordena o card pra cima e joga notificação +1 Unread caso a aba não seja ele
        set((s) => {
          const u = [...s.contacts];
          const i = u.findIndex(c =>
            c.id === cid ||
            (c.conv_id && m.conversation_id && c.conv_id === m.conversation_id) ||
            (targetContactId && getRealContactId(c.id) === targetContactId && (!effectiveInstanceId || effectiveInstanceId === 'default' || c.instance_id === effectiveInstanceId))
          );
          if (i !== -1) {
            const updatedContact = { ...u[i] };

            // MEMORY LEAK PROTECTION: Limita o número de mensagens locais mantidas em contatos inativos para prevenir congelamento da aba do browser
            if (s.activeChatId !== cid && updatedContact.messages && updatedContact.messages.length > 100) {
              updatedContact.messages = updatedContact.messages.slice(-100);
            }

            if (!isIgnored) {
              const msgTimestamp = new Date(m.timestamp).getTime();
              const isHistorical = (Date.now() - msgTimestamp) > (5 * 60000); // Mais de 5 minutos = histórico
              const currentLastMsgTs = updatedContact.lastMsgTimestamp || 0;

              const isSysResolution = m.sender_type === 'system' || m.sender === 'system' || m.sender_type === 'internal_note' ||
                (typeof m.text_content === 'string' && (
                  m.text_content.includes('Resolvido por') || 
                  m.text_content.includes('Resolvido em lote por') || 
                  m.text_content.startsWith('✅') ||
                  m.text_content.includes('Ticket transferido') ||
                  m.text_content.includes('Conversa reaberta')
                ));

              if (msgTimestamp > currentLastMsgTs) {
                if (!isSysResolution) {
                  updatedContact.lastMsgTimestamp = msgTimestamp;
                  updatedContact.last_message_at = m.timestamp;
                  updatedContact.last_message_sender_type = m.sender_type;
                }
                updatedContact.last_message_preview = advanced.text || m.text_content || updatedContact.last_message_preview;
              }
              if (m.conversation_id && !updatedContact.conv_id) {
                updatedContact.conv_id = m.conversation_id;
              }

              const isOutbound = m.from_me === true || m.sender_type === 'agent' || m.sender_type === 'bot' || m.sender_type === 'system' || m.sender_type === 'automation' || m.sender_type === 'human';
              const isHumanOperatorOutbound = !isHistorical && (m.sender_type === 'human' || m.sender_type === 'agent') && (m.direction === 'outbound' || m.from_me === true);
              if (isHumanOperatorOutbound) {
                updatedContact.conv_status = 'open';
                updatedContact.ai_paused = true;
                updatedContact.ai_paused_manually = true;
              }
              const isClient = !isOutbound && (m.sender_type === 'client' || !m.sender_type);

              // Disparo sonoro de Novo Pedido Confirmado ("⭐ Segue seu pedido ⭐") conforme perfil individual do usuário logado
              if (
                !isClient &&
                !isHistorical &&
                !updatedContact.is_blocked &&
                !isIgnoredSilent &&
                m.sender_type === 'automation' &&
                hasUserAccessToInstance(effectiveInstanceId)
              ) {
                const orderSoundEv = classifyIncomingRealtimeSoundEvent({
                  isClient: false,
                  senderType: m.sender_type,
                  textContent: m.text_content || advanced.text || '',
                  wasAbsentLocally: wasAbsentLocallyBeforeMessage,
                  prevConvStatus: preInsertConvStatus,
                  hadActiveClientMsgToday: hadActiveClientMsgTodayBeforeMessage
                });
                if (orderSoundEv) {
                  const isFocusedNow = typeof document !== 'undefined' && document.hasFocus();
                  playSoundForBusinessEvent(orderSoundEv, {
                    instanceId: effectiveInstanceId,
                    isCurrentActiveFocusedChat: Boolean(isFocusedNow && s.activeChatId === cid)
                  });
                }
              }

              // Impede notificação/Unread em mensagens antigas de sincronismo de histórico
              if (isClient && !isHistorical && !updatedContact.is_blocked) {
                const prevStatusForSound = preInsertConvStatus || updatedContact.conv_status || null;
                if (updatedContact.conv_status === 'resolved' || updatedContact.conv_status === 'closed' || updatedContact.conv_status === 'snoozed' || !updatedContact.conv_status) {
                  updatedContact.conv_status = (updatedContact.ai_paused || updatedContact.bot_status === 'paused') ? 'open' : 'bot';
                }
                const isFocused = typeof document !== 'undefined' && document.hasFocus();
                if (s.activeChatId !== cid || !isFocused) {
                  updatedContact.unread = Math.max(updatedContact.unread || 0, prevUnreadBeforeAdd + 1);
                  const clientMsgNow = Date.now();
                  (updatedContact as any).lastClientMsgAt = clientMsgNow;
                  (updatedContact as any).lastRealClientMsgAt = clientMsgNow;
                } else {
                  updatedContact.isManuallyUnread = false;
                }

                if (!isIgnoredSilent && hasUserAccessToInstance(effectiveInstanceId)) {
                  const curUserEmail = localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email') || '';
                  const curUserId = localStorage.getItem('current_user_id') || sessionStorage.getItem('current_user_id') || curUserEmail;
                  const isAssignedToMe = updatedContact.assigned_to ? updatedContact.assigned_to.split(',').some((id: string) => id.trim() === curUserId || id.trim() === curUserEmail) : false;
                  const msgTxtForCheck = String(m.text_content || m.content || advanced.text || '');
                  const isMention = Boolean(msgTxtForCheck && (msgTxtForCheck.includes('@') && ((curUserId && msgTxtForCheck.includes(curUserId)) || (curUserEmail && msgTxtForCheck.toLowerCase().includes(curUserEmail.toLowerCase())))));

                  let evType: NotificationEventType = 'unassigned_message';
                  if (isMention) {
                    evType = 'mention';
                  } else if (isAssignedToMe) {
                    evType = 'new_message';
                  }

                  if (shouldNotifyForEvent(effectiveInstanceId, evType, 'sound')) {
                    const businessSoundEvent = classifyIncomingRealtimeSoundEvent({
                      isClient: true,
                      senderType: m.sender_type || 'client',
                      textContent: msgTxtForCheck,
                      wasAbsentLocally: wasAbsentLocallyBeforeMessage,
                      prevConvStatus: prevStatusForSound,
                      hadActiveClientMsgToday: hadActiveClientMsgTodayBeforeMessage,
                      isAssignedToMe,
                      isMention,
                      isAiPaused: Boolean(updatedContact.ai_paused || updatedContact.bot_status === 'paused')
                    });
                    if (businessSoundEvent) {
                      playSoundForBusinessEvent(businessSoundEvent, {
                        instanceId: effectiveInstanceId,
                        isCurrentActiveFocusedChat: Boolean(isFocused && s.activeChatId === cid)
                      });
                    }
                  }

                  if (!isFocused && shouldNotifyForEvent(effectiveInstanceId, evType, 'push') && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
                    try {
                      const instName = (effectiveInstanceId ? instanceCache.getName(effectiveInstanceId) : null)
                        || (s.rawInstances || []).find((inst: any) => inst.id === effectiveInstanceId)?.display_name
                        || s.activeChannelName
                        || '';
                      const fallbackPhoneLabel = resolvePhoneFallback(updatedContact.phone, updatedContact.whatsapp_jid);
                      const contactDisplayName = updatedContact.custom_name
                        || sanitizeContactNameValue(updatedContact.name || updatedContact.push_name, fallbackPhoneLabel)
                        || fallbackPhoneLabel
                        || 'Novo Contato';
                      const notifTitle = instName ? `${contactDisplayName} • 📥 ${instName}` : contactDisplayName;

                      const rawText = (advanced.text || m.text_content || '').trim();
                      const mType = (advanced.mediaType || m.message_type || 'text').toLowerCase();
                      let msgLine = '';

                      if (mType === 'image') {
                        msgLine = rawText && !['[image]', '[imagem]', '📷 imagem', '📷 foto'].includes(rawText.toLowerCase())
                          ? `📷 Foto: ${rawText}`
                          : '📷 Enviou uma foto';
                      } else if (mType === 'audio' || mType === 'ptt' || mType === 'voice') {
                        msgLine = m.transcription
                          ? `🎤 Áudio: "${m.transcription}"`
                          : '🎤 Mensagem de voz recebida';
                      } else if (mType === 'video') {
                        msgLine = rawText && !['[video]', '[vídeo]'].includes(rawText.toLowerCase())
                          ? `🎥 Vídeo: ${rawText}`
                          : '🎥 Enviou um vídeo';
                      } else if (mType === 'document') {
                        msgLine = rawText ? `📄 Documento: ${rawText}` : '📄 Enviou um documento';
                      } else if (mType === 'sticker') {
                        msgLine = '💟 Enviou uma figurinha';
                      } else if (mType === 'location') {
                        msgLine = '📍 Compartilhou localização';
                      } else if (mType === 'vcard' || mType === 'contact') {
                        msgLine = `👤 Cartão de contato${rawText ? `: ${rawText}` : ''}`;
                      } else {
                        msgLine = rawText || '💬 Nova mensagem recebida';
                      }

                      if (msgLine.length > 260) {
                        msgLine = msgLine.substring(0, 257) + '...';
                      }

                      const rawPhoneDigits = String(updatedContact.phone || '').replace(/\D/g, '');
                      let formattedPhone = '';
                      if (rawPhoneDigits.length >= 10 && rawPhoneDigits.length <= 15) {
                        const local = rawPhoneDigits.startsWith('55') && rawPhoneDigits.length >= 12 ? rawPhoneDigits.slice(2) : rawPhoneDigits;
                        if (local.length === 11) {
                          formattedPhone = `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
                        } else if (local.length === 10) {
                          formattedPhone = `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
                        } else {
                          formattedPhone = `+${rawPhoneDigits}`;
                        }
                      }

                      const metaParts: string[] = [];
                      if (instName) metaParts.push(`📦 Caixa: ${instName}`);
                      if (formattedPhone) metaParts.push(`📱 ${formattedPhone}`);
                      const notifBody = metaParts.length > 0 ? `${msgLine}\n${metaParts.join(' • ')}` : msgLine;

                      const deepParams = new URLSearchParams();
                      if (m.conversation_id) deepParams.set('conversation', m.conversation_id);
                      if (effectiveInstanceId) deepParams.set('instance', effectiveInstanceId);
                      if (targetContactId) deepParams.set('contactId', targetContactId);
                      if (rawPhoneDigits) deepParams.set('phone', rawPhoneDigits);
                      if (contactDisplayName) deepParams.set('contactName', contactDisplayName);
                      const deepUrl = `/?${deepParams.toString()}`;

                      const notifData = {
                        url: deepUrl,
                        tenantId,
                        conversationId: m.conversation_id,
                        instanceId: effectiveInstanceId,
                        instanceName: instName || null,
                        contactId: targetContactId,
                        contactPhone: rawPhoneDigits || null,
                        contactName: contactDisplayName
                      };

                      const notifIcon = updatedContact.profile_picture_url || updatedContact.avatar || '/pwa-192x192.png';
                      const notifOptions: any = {
                        body: notifBody,
                        icon: notifIcon,
                        badge: '/pwa-192x192.png',
                        tag: m.conversation_id ? `conv_${m.conversation_id}` : `chat_${cid}`,
                        renotify: true,
                        vibrate: [200, 100, 200],
                        data: notifData,
                        actions: [
                          { action: 'open_chat', title: instName ? `Abrir ${instName}` : 'Abrir Conversa' }
                        ]
                      };

                      if (mType === 'image' && m.media_url && String(m.media_url).startsWith('http')) {
                        notifOptions.image = m.media_url;
                      }

                      if ('serviceWorker' in navigator) {
                        navigator.serviceWorker.ready.then((reg) => {
                          reg.showNotification(notifTitle, notifOptions).catch(() => {});
                        }).catch(() => {});
                      }
                    } catch (notifErr) {
                      console.warn('[Realtime Notification] Falha ao exibir notificação rica:', notifErr);
                    }
                  }
                }
              }
            }

            u[i] = updatedContact;
          }

          u.sort((a, b) => {
            return getEffectiveContactTime(b) - getEffectiveContactTime(a);
          });

          return { contacts: u };
        });
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages', filter: `tenant_id=eq.${tenantId}` }, async (payload) => {
        const m = payload.new as any;

        const walStatusError =
          m.error_message ||
          m.metadata?.error_message ||
          m.raw_payload?.error_message ||
          m.raw_payload?.metadata?.error_message ||
          undefined;

        // Disparo imediato via método dedicado de atualização de status (funciona mesmo com payload parcial do Postgres WAL)
        if (m.status) {
          get().updateMessageStatusLocally(
            {
              whatsapp_id: m.whatsapp_message_id,
              id: m.id,
              text: m.text_content
            },
            m.status,
            m.whatsapp_message_id,
            walStatusError
          );
        }

        // BARREIRA DE INSTÂNCIA: Bloqueia UPDATEs irrelevantes
        const currentActiveFilter = get().activeChannelFilter;
        if (currentActiveFilter && currentActiveFilter !== 'default' && currentActiveFilter !== 'all') {
          if (m.instance_id && m.instance_id !== currentActiveFilter) {
            return;
          }
        }

        console.log('[Realtime] Message UPDATE:', m);
        set((s) => {
          const updatedContacts = [...s.contacts];
          const normUpdateText = normalizeMessageTextForComparison(m.text_content);

          // Tenta achar primeiro por identificador exato (UUID, whatsapp_id ou pseudoId)
          for (let i = 0; i < updatedContacts.length; i++) {
            if (!updatedContacts[i].messages) continue;
            let msgIndex = updatedContacts[i].messages.findIndex(msg => {
              if (msg.id === m.id) return true;
              if (m.whatsapp_message_id && (msg.whatsapp_id === m.whatsapp_message_id || msg.id === m.whatsapp_message_id)) return true;
              if (msg.pseudoId && (m.id === msg.pseudoId || m.whatsapp_message_id === msg.pseudoId)) return true;
              return false;
            });

            // Fallback apenas para mensagens genuinamente otimistas (optimistic- / EDGE_) sem ID oficial conflitante
            if (msgIndex === -1) {
              msgIndex = updatedContacts[i].messages.findIndex(msg => {
                if (!String(msg.id).startsWith('optimistic-') && !String(msg.id).startsWith('EDGE_')) return false;
                if (msg.whatsapp_id && m.whatsapp_message_id && !String(msg.whatsapp_id).startsWith('optimistic-') && !String(msg.whatsapp_id).startsWith('EDGE_') && msg.whatsapp_id !== m.whatsapp_message_id) return false;
                const normMsgText = normalizeMessageTextForComparison(msg.text);
                return Boolean(normUpdateText && normMsgText && normUpdateText === normMsgText);
              });
            }
            if (msgIndex !== -1) {
              const newMessages = [...updatedContacts[i].messages];
              const existingMsg = newMessages[msgIndex];
              const advanced = parseAdvancedMsgMetadata(m);
              const mergedStatus = m.status
                ? (pickHigherMessageStatus(existingMsg.status, m.status) || existingMsg.status)
                : existingMsg.status;
              const isMergedErr = mergedStatus === 'error' || mergedStatus === 'failed';
              const nextErrMsg = isMergedErr
                ? (walStatusError || existingMsg.errorMessage)
                : ((existingMsg.status === 'error' || existingMsg.status === 'failed') ? undefined : existingMsg.errorMessage);
              newMessages[msgIndex] = {
                ...existingMsg,
                id: m.id,
                whatsapp_id: m.whatsapp_message_id || existingMsg.whatsapp_id,
                status: mergedStatus,
                errorMessage: nextErrMsg,
                ...((m.metadata || (isMergedErr && nextErrMsg))
                  ? { metadata: { ...(existingMsg.metadata || {}), ...(m.metadata || {}), ...(isMergedErr && nextErrMsg ? { error_message: nextErrMsg } : {}) } }
                  : {}),
                raw_payload: m.raw_payload || existingMsg.raw_payload,
                ...(m.text_content !== undefined && { text: advanced.text || m.text_content }),
                ...(m.media_url !== undefined && { media_url: m.media_url }),
                ...(advanced.mediaType !== undefined && { mediaType: advanced.mediaType }),
                ...(advanced.quoted !== undefined && { quoted: advanced.quoted }),
                ...(advanced.buttons !== undefined && { buttons: advanced.buttons })
              };
              updatedContacts[i] = { ...updatedContacts[i], messages: newMessages };
              break;
            }
          }
          return { contacts: updatedContacts };
        });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'contacts', filter: `tenant_id=eq.${tenantId}` }, (payload) => {
        if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
          get().upsertContactLocally(payload.new as ContactRow);
        }
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'conversations', filter: `tenant_id=eq.${tenantId}` }, async (payload) => {
        const conv = payload.new as any;
        const activeRealtimeTenantId = get().tenantInfo?.id || tenantId;
        if (conv?.tenant_id && activeRealtimeTenantId && conv.tenant_id !== activeRealtimeTenantId) return;
        console.log('[Realtime] Conversation INSERT:', conv);
        if (!conv || !conv.contact_id) return;
        try {
          const { data: dbContact } = await supabase
            .from('contacts')
            .select('*')
            .eq('tenant_id', tenantId)
            .eq('id', conv.contact_id)
            .maybeSingle();
          if (dbContact) {
            const instanceId = conv.instance_id || dbContact.instance_id || 'default';
            const compositeId = `${dbContact.id}_${instanceId}`;
            const formattedContact: ContactType = {
              ...dbContact,
              id: compositeId,
              conv_id: conv.id,
              conv_status: conv.status || 'open',
              assigned_to: conv.assigned_to,
              unread: conv.unread_count || 0,
              is_pinned: conv.is_pinned,
              is_favorite: conv.is_favorite,
              snoozed_until: conv.snoozed_until,
              snoozed_at: conv.snoozed_at,
              snoozed_by: conv.snoozed_by,
              priority: conv.priority,
              instance_id: instanceId,
              ai_paused: Boolean(conv.ai_paused),
              ai_paused_manually: Boolean(conv.ai_paused_manually),
              last_message_preview: conv.last_message_preview ?? dbContact.last_message_preview,
              last_message_at: conv.last_message_at ?? dbContact.last_message_at,
              messages: [],
              lastMsgTimestamp: conv.last_message_at ? new Date(conv.last_message_at).getTime() : Date.now()
            };
            get().upsertContactLocally(formattedContact);
          }
        } catch (err) {
          console.error('[Realtime] Erro ao sincronizar nova conversa inserida:', err);
        }
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'conversations', filter: `tenant_id=eq.${tenantId}` }, async (payload) => {
        const conv = payload.new as any;
        const activeRealtimeTenantId = get().tenantInfo?.id || tenantId;
        if (conv?.tenant_id && activeRealtimeTenantId && conv.tenant_id !== activeRealtimeTenantId) {
          return;
        }
        const activeTenantTokens = buildTenantInstanceTokenSet(get().rawInstances || []);
        if (
          conv?.instance_id &&
          activeTenantTokens.size > 0 &&
          !isInstanceOwnedByTenantTokens(conv.instance_id, activeTenantTokens, (id) => instanceCache.getId(id))
        ) {
          return;
        }

        // RBAC RIGOROSO: Verifica se o usuário tem acesso a esta caixa antes de exibir/atualizar
        if (conv.instance_id && !hasUserAccessToInstance(conv.instance_id)) {
          return;
        }

        const convInstKey = instanceCache.getId(conv.instance_id || 'default') || conv.instance_id || 'default';
        const recentResolvedTs = Math.max(
          conv.id ? (recentlyResolvedConvAt.get(conv.id) || 0) : 0,
          conv.contact_id ? (recentlyResolvedConvAt.get(`${conv.contact_id}_${convInstKey}`) || 0) : 0
        );
        const convLastMsgTs = conv.last_message_at ? new Date(conv.last_message_at).getTime() : 0;
        const isRecentResolveStaleEcho = Boolean(
          recentResolvedTs &&
          (Date.now() - recentResolvedTs) < 6000 &&
          conv.status !== 'resolved' &&
          conv.status !== 'closed' &&
          (!convLastMsgTs || convLastMsgTs <= recentResolvedTs + 500)
        );

        // 1. Coleta e avalia o status antes do update, fora do set, para decidir se deve disparar o toast
        const currentContacts = get().contacts;
        let shouldToast = false;
        let toastType: 'reopen' | 'snooze' | null = null;
        let contactName = '';
        let foundMatchingContact = false;

        for (const c of currentContacts) {
          const realId = getRealContactId(c.id);
          const contactInstance = (c.id && c.id.includes('_') && c.id.split('_')[1] !== 'default') ? c.id.split('_')[1] : (c.instance_id || 'default');
          const convInstance = conv.instance_id || 'default';

          const cUuid = instanceCache.getId(contactInstance) || contactInstance;
          const convUuid = instanceCache.getId(convInstance) || convInstance;
          const isSameInstance = (c.conv_id && conv.id && c.conv_id === conv.id) || contactInstance === 'default' || convInstance === 'default' || contactInstance === convInstance || cUuid === convUuid;

          if (realId === conv.contact_id && isSameInstance) {
            foundMatchingContact = true;
            contactName = c.custom_name || c.name || c.phone;
            if (!isRecentResolveStaleEcho && (c.conv_status === 'resolved' || c.conv_status === 'closed') && (conv.status === 'open' || conv.status === 'bot')) {
              shouldToast = true;
              toastType = 'reopen';
              break; // Achou o contato correspondente
            } else if (c.conv_status === 'snoozed' && (conv.status === 'open' || conv.status === 'bot')) {
              shouldToast = true;
              toastType = 'snooze';
              break;
            }
          }
        }

        // Se a conversa atualizada pertence a uma caixa que ainda não estava carregada em state.contacts
        // (ex: usuário está vendo Ronaldo-Web e chega mensagem na FoodNext), busca o contato e insere na store!
        // GUARDIÃO HISTÓRICO: Nunca injeta conversas resolvidas/fechadas ou conversas dormentes (>24h sem mensagem nova e sem unread)
        // em caso de atualizações administrativas em background.
        const isDormantHistoricalConv = Boolean(
          convLastMsgTs > 0 &&
          (Date.now() - convLastMsgTs) > 24 * 60 * 60 * 1000 &&
          !(Number(conv.unread_count) > 0)
        );
        const shouldInjectMissingContact = Boolean(
          !foundMatchingContact &&
          conv.contact_id &&
          !isRecentResolveStaleEcho &&
          conv.status !== 'resolved' &&
          conv.status !== 'closed' &&
          !isDormantHistoricalConv
        );

        if (shouldInjectMissingContact) {
          try {
            const { data: dbContact } = await supabase
              .from('contacts')
              .select('*')
              .eq('tenant_id', tenantId)
              .eq('id', conv.contact_id)
              .maybeSingle();
            if (dbContact) {
              const instanceId = conv.instance_id || dbContact.instance_id || 'default';
              const compositeId = `${dbContact.id}_${instanceId}`;
              const formattedContact: any = {
                ...dbContact,
                id: compositeId,
                conv_id: conv.id,
                conv_status: isRecentResolveStaleEcho ? 'resolved' : (conv.status || 'open'),
                assigned_to: isRecentResolveStaleEcho ? null : conv.assigned_to,
                unread: conv.unread_count || 0,
                is_pinned: conv.is_pinned,
                is_favorite: conv.is_favorite,
                snoozed_until: conv.snoozed_until,
                snoozed_at: conv.snoozed_at,
                snoozed_by: conv.snoozed_by,
                instance_id: instanceId,
                ai_paused: conv.ai_paused,
                ai_paused_manually: conv.ai_paused_manually,
                last_message_preview: conv.last_message_preview ?? dbContact.last_message_preview,
                last_message_at: conv.last_message_at ?? dbContact.last_message_at,
                lastConvUnreadSyncAt: (conv.unread_count || 0) > 0 ? Date.now() : 0,
                lastConvUnreadCount: conv.unread_count || 0,
                messages: [],
                lastMsgTimestamp: conv.last_message_at ? new Date(conv.last_message_at).getTime() : Date.now()
              };
              get().upsertContactLocally(formattedContact);
              return;
            }
          } catch (err) {
            console.error('[Realtime] Erro ao buscar contato para Conversation UPDATE:', err);
          }
        }

        // 2. Dispara o toast e o log de auditoria de reabertura (fora do set síncrono da store)
        if (shouldToast && contactName && toastType) {
          const nameToUse = contactName;
          const typeToUse = toastType;

          // Disparar o Toast informativo do cabeçalho
          setTimeout(() => {
            get().setReopenedTicketToast({
              contactName: nameToUse,
              ...(typeToUse === 'snooze' && { reason: 'snooze' })
            });
            // Fecha o toast automaticamente após 4 segundos
            setTimeout(() => {
              get().setReopenedTicketToast(null);
            }, 4000);
          }, 100);
        }

        // 3. Atualiza o estado síncrono dos contatos e coleta eventual restauração única de unread FORA do set
        let pendingUnreadRestore: { convId: string; unread: number; realMsgTs: number } | null = null;
        set((s: any) => {
          const updatedContacts = s.contacts.map((c: any) => {
            const realId = getRealContactId(c.id);
            const contactInstance = (c.id && c.id.includes('_') && c.id.split('_')[1] !== 'default') ? c.id.split('_')[1] : (c.instance_id || 'default');
            const convInstance = conv.instance_id || 'default';

            const cUuid = instanceCache.getId(contactInstance) || contactInstance;
            const convUuid = instanceCache.getId(convInstance) || convInstance;
            const isSameInstance = (c.conv_id && conv.id && c.conv_id === conv.id) || contactInstance === 'default' || convInstance === 'default' || contactInstance === convInstance || cUuid === convUuid;

            if (realId === conv.contact_id && isSameInstance) {
              const stillManuallyUnread = c.isManuallyUnread && conv.unread_count === 1;
              const isChatCurrentlyOpen = s.activeChatId === c.id;
              const realMsgTs = Number(c.lastRealClientMsgAt || 0);
              const recentRealClientMsgAge = realMsgTs > 0 ? (Date.now() - realMsgTs) : Infinity;
              const notYetRestoredForMsg = Boolean(conv.id && realMsgTs > 0 && spuriousZeroRestoredForMsgTs.get(conv.id) !== realMsgTs);
              const isSpuriousZeroUnread =
                !isRecentResolveStaleEcho &&
                conv.unread_count === 0 &&
                !isChatCurrentlyOpen &&
                (c.unread || 0) > 0 &&
                recentRealClientMsgAge < 12000 &&
                notYetRestoredForMsg &&
                conv.status !== 'resolved' &&
                conv.status !== 'closed';

              if (isSpuriousZeroUnread && conv.id) {
                pendingUnreadRestore = { convId: conv.id, unread: c.unread, realMsgTs };
              }

              const nextUnread = isSpuriousZeroUnread
                ? c.unread
                : (typeof conv.unread_count === 'number'
                    ? (conv.unread_count > 0 && !isChatCurrentlyOpen ? Math.max(conv.unread_count, c.unread || 0) : conv.unread_count)
                    : c.unread);

              return {
                ...c,
                conv_id: conv.id || c.conv_id,
                conv_status: isRecentResolveStaleEcho ? 'resolved' : (conv.status || c.conv_status),
                assigned_to: isRecentResolveStaleEcho ? null : conv.assigned_to,
                unread: isRecentResolveStaleEcho ? 0 : nextUnread,
                lastConvUnreadSyncAt: (conv.unread_count || 0) > 0 ? Date.now() : c.lastConvUnreadSyncAt,
                lastConvUnreadCount: typeof conv.unread_count === 'number' ? conv.unread_count : c.lastConvUnreadCount,
                isManuallyUnread: stillManuallyUnread,
                is_pinned: conv.is_pinned,
                is_favorite: conv.is_favorite,
                snoozed_until: isRecentResolveStaleEcho ? null : conv.snoozed_until,
                snoozed_at: isRecentResolveStaleEcho ? null : conv.snoozed_at,
                snoozed_by: isRecentResolveStaleEcho ? null : conv.snoozed_by,
                instance_id: conv.instance_id || c.instance_id,
                ai_paused: conv.ai_paused,
                ai_paused_manually: conv.ai_paused_manually,
                last_message_preview: conv.last_message_preview ?? c.last_message_preview,
                last_message_at: conv.last_message_at ?? c.last_message_at,
                lastMsgTimestamp: conv.last_message_at ? new Date(conv.last_message_at).getTime() : c.lastMsgTimestamp
              };
            }
            return c;
          });
          return { contacts: updatedContacts };
        });

        // Dispara no máximo 1 restauração por mensagem real recebida fora do set(), evitando tempestade HTTP
        if (pendingUnreadRestore) {
          const { convId, unread, realMsgTs } = pendingUnreadRestore as { convId: string; unread: number; realMsgTs: number };
          spuriousZeroRestoredForMsgTs.set(convId, realMsgTs);
          supabase.from('conversations').update({ unread_count: unread }).eq('id', convId).then(() => {});
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'whatsapp_instances', filter: `tenant_id=eq.${tenantId}` }, async (payload) => {
        const t = get().tenantInfo;
        if (!t || !t.evolution_api_instance) return;

        if (payload.eventType === 'DELETE') {
          const deletedInstId = payload.old.id;
          if (deletedInstId === t.evolution_api_instance) {
            if ((window as any)._disconnectTimer) {
              clearInterval((window as any)._disconnectTimer);
              (window as any)._disconnectTimer = null;
            }
            (window as any)._failCheckCount = 0;
            set({ evolutionConnected: false, modalReason: 'A instância do WhatsApp foi excluída.' });
          }
          return;
        }

        const inst = payload.new as any;
        const cachedRawInst = (get().rawInstances || []).find((r: any) => r.id === inst?.id) || null;
        if (
          payload.eventType === 'UPDATE' &&
          !haveInstanceVisualFieldsChanged({
            eventType: 'UPDATE',
            oldRecord: payload.old,
            newRecord: inst,
            cachedRecord: cachedRawInst
          })
        ) {
          return;
        }
        if (inst.id) {
          instanceCache.set(
            inst.id,
            inst.display_name || '',
            inst.api_key || '',
            inst.phone_number,
            inst.settings,
            ('ticket_mode' in inst || 'hide_ticket_modal' in inst)
              ? { ticket_mode: Boolean(inst.ticket_mode), hide_ticket_modal: Boolean(inst.hide_ticket_modal) }
              : undefined
          );
          set((s) => ({
            rawInstances: (s.rawInstances || []).some((r: any) => r.id === inst.id)
              ? (s.rawInstances || []).map((r: any) => r.id === inst.id ? { ...r, ...inst } : r)
              : [...(s.rawInstances || []), inst]
          }));
        }
        get().setInstanceStatus(inst.id, inst.status);

        // Sincroniza estado de conexao com o banco via Realtime
        if (inst.id === t.evolution_api_instance) {
          console.log('[Realtime] Instance Status Changed:', inst.status);
          if (inst.status === 'connected') {
            if ((window as any)._disconnectTimer) {
              clearInterval((window as any)._disconnectTimer);
              (window as any)._disconnectTimer = null;
            }
            (window as any)._failCheckCount = 0;

            if (!get().evolutionConnected) {
              set({ evolutionConnected: true, modalReason: null });
              get().fetchInitialData();
            }
          } else if (inst.status === 'offline' || inst.status === 'connecting') {
            if (get().evolutionConnected) {
              if (!(window as any)._disconnectTimer) {
                (window as any)._failCheckCount = 0;
                (window as any)._disconnectTimer = setInterval(async () => {
                  (window as any)._failCheckCount++;

                  // Faz uma verificação de segurança no banco
                  const { data, error } = await supabase.from('whatsapp_instances').select('status').eq('id', inst.id).single();

                  if (error || !data) {
                    clearInterval((window as any)._disconnectTimer);
                    (window as any)._disconnectTimer = null;
                    (window as any)._failCheckCount = 0;
                    return;
                  }

                  if (data && data.status === 'connected') {
                    clearInterval((window as any)._disconnectTimer);
                    (window as any)._disconnectTimer = null;
                    (window as any)._failCheckCount = 0;
                  } else if ((window as any)._failCheckCount >= 2) {
                    clearInterval((window as any)._disconnectTimer);
                    (window as any)._disconnectTimer = null;
                    (window as any)._failCheckCount = 0;

                    // Check if the backend is actually down or if it's just WhatsApp disconnected
                    try {
                      const { fetchEngineStatus } = await import('../services/whatsappEngine');
                      await fetchEngineStatus(t.id, inst.id, inst.api_key || '');
                      set({ evolutionConnected: false, modalReason: 'A conexão com seu WhatsApp caiu. Escaneie o QR Code novamente para reconectar.' });
                    } catch (err) {
                      set({ evolutionConnected: false, modalReason: 'Servidor Node Offline - A API principal parou de responder. Tentando reconectar...' });
                    }
                  }
                }, 10000);
              }
            }
          }
        }
      })
      .on('system', {}, (sysPayload: any) => {
        if (sysPayload?.status === 'error') {
          console.error('[Realtime Core Channel] Erro reportado pelo Postgres Realtime:', sysPayload);
        }
      })
      .subscribe(async (status, err) => {
        const wasIntentional = isIntentionalTeardown || Boolean((channel as any)?._intentionalTeardown);
        if (wasIntentional && status !== 'SUBSCRIBED') return;

        if (err) {
          const errMsg = typeof err === 'string' ? err : ((err as any)?.message || JSON.stringify(err));
          const isJwtExpired = errMsg.includes('InvalidJWTToken') || errMsg.includes('Token has expired') || errMsg.includes('expired') || errMsg.includes('JWT');

          if (isJwtExpired) {
            console.log("[Realtime] Renovando sessão JWT na subscrição Realtime...");
            set({ realtimeStatus: 'connecting' });
            try {
              const { data: refreshData, error: refreshErr } = await supabase.auth.refreshSession();
              if (!refreshErr && refreshData?.session?.access_token) {
                console.log("[Realtime] Sessão Supabase renovada com sucesso! Atualizando setAuth no Realtime...");
                await supabase.realtime.setAuth(refreshData.session.access_token);
                scheduleCoalescedRealtimeReconnect(1000);
                return;
              } else {
                console.warn("[Realtime] Falha ao renovar sessão:", refreshErr);
              }
            } catch (authErr) {
              console.error("[Realtime] Erro ao revalidar credenciais JWT:", authErr);
            }
          }

          const isHardBindingOrAuthError =
            /mismatch between server and client bindings|column .* does not exist|syntax error|permission denied|unauthorized|forbidden/i.test(
              errMsg
            );

          if (isHardBindingOrAuthError) {
            reportTelemetryEvent({
              level: 'error',
              subsystem: 'REALTIME',
              code: `REALTIME_SUBSCRIPTION_${status}`,
              source: 'Supabase Realtime',
              tenantId,
              requiresAction: true,
              message: `[Realtime Main Channel] Falha estrutural na subscrição (${status}): ${err?.message || String(err)}`,
              details: { channelName, status, error: err?.message || String(err) }
            });
          } else {
            const decision = globalRealtimeChannelErrorTracker.recordFailure({
              channelKey: `main:${tenantId}`,
              channelLabel: 'Realtime Main Channel',
              topicName: channelName,
              status,
              tenantId,
              errorDetail: err?.message || String(err),
              isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
              visibilityState: typeof document !== 'undefined' ? document.visibilityState : 'visible',
              isInWakeGrace: globalWakeTransitionTracker.isInGraceWindow()
            });
            if (decision.shouldEmit) {
              reportTelemetryEvent(decision.telemetryEvent);
            } else {
              console.debug(
                `[Realtime Main Channel] Oscilação transitória (${status}, tentativa ${decision.consecutiveErrors}/3): ${errMsg}. Auto-reparo agendado em 5s...`
              );
            }
          }
          set({ isSubscribed: false, realtimeStatus: 'disconnected' } as any);
          scheduleCoalescedRealtimeReconnect(5000);
        } else {
          console.log(`[Realtime status]: ${status}`);
          if (status === 'SUBSCRIBED') {
            globalRealtimeChannelErrorTracker.recordSubscribed(`main:${tenantId}`);
            const connectedOnce = get().hasRealtimeConnectedOnce;
            set({ isSubscribed: true, realtimeStatus: 'connected', hasRealtimeConnectedOnce: true } as any);
            if (connectedOnce) {
              console.log('[Realtime] Conexão WebSocket restabelecida. Sincronizando mensagens perdidas durante a desconexão...');
              get().syncMissedMessages().catch(e => console.error('[Realtime Sync] Falha no syncMissedMessages:', e));
            }
          } else if (status === 'CLOSED') {
            set({ isSubscribed: false, realtimeStatus: 'disconnected' } as any);
            if (!wasIntentional) {
              const decision = globalRealtimeChannelErrorTracker.recordFailure({
                channelKey: `main:${tenantId}`,
                channelLabel: 'Realtime Main Channel',
                topicName: channelName,
                status,
                tenantId,
                isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
                visibilityState: typeof document !== 'undefined' ? document.visibilityState : 'visible',
                isInWakeGrace: globalWakeTransitionTracker.isInGraceWindow()
              });
              if (decision.shouldEmit) {
                reportTelemetryEvent(decision.telemetryEvent);
              } else {
                console.debug(
                  `[Realtime Main Channel] Canal ${channelName} fechado em transição (${decision.consecutiveErrors}/3); reconectando em 3s...`
                );
              }
              scheduleCoalescedRealtimeReconnect(3000);
            }
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            const decision = globalRealtimeChannelErrorTracker.recordFailure({
              channelKey: `main:${tenantId}`,
              channelLabel: 'Realtime Main Channel',
              topicName: channelName,
              status,
              tenantId,
              isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
              visibilityState: typeof document !== 'undefined' ? document.visibilityState : 'visible',
              isInWakeGrace: globalWakeTransitionTracker.isInGraceWindow()
            });
            if (decision.shouldEmit) {
              reportTelemetryEvent(decision.telemetryEvent);
            } else {
              console.debug(
                `[Realtime Main Channel] Oscilação transitória (${status}, tentativa ${decision.consecutiveErrors}/3) em ${channelName}. Auto-reparo em 5s...`
              );
            }
            set({ isSubscribed: false, realtimeStatus: 'disconnected' } as any);
            scheduleCoalescedRealtimeReconnect(5000);
          }
        }
      });

    // Canais Auxiliares Isolados (Blast-Radius Zero): Anotações CRM (contact_notes) e Agendamentos (appointments)
    // Separados em tópicos independentes com join escalonado pós-canal principal e auto-reparo silencioso (console.debug),
    // evitando contenção de phx_join/phx_leave no despertar de aba e jamais inundando DevLogger/system_logs com WARN.
    const registerAuxTimer = (handle: ReturnType<typeof setTimeout>) => {
      if (typeof window !== 'undefined') {
        const win = window as any;
        if (!Array.isArray(win._realtimeAuxTimers)) win._realtimeAuxTimers = [];
        win._realtimeAuxTimers.push(handle);
      }
    };

    const mountIsolatedAuxChannel = (
      tableLabel: 'contact_notes' | 'appointments',
      topicName: string,
      attachBinding: (ch: ReturnType<typeof supabase.channel>) => ReturnType<typeof supabase.channel>,
      attempt = 0,
      initialDelayMs = 180
    ) => {
      const waitMs = attempt === 0 ? initialDelayMs : Math.min(4000 * Math.pow(2, attempt - 1), 20000);
      const timer = setTimeout(() => {
        if (isIntentionalTeardown) return;
        const activeTenant =
          get().tenantInfo?.id ||
          (typeof window !== 'undefined'
            ? localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')
            : null);
        if (activeTenant !== tenantId) return;

        // Se o navegador estiver offline ou com aba oculta em retry, aguarda próximo ciclo/focus
        if (attempt > 0 && typeof window !== 'undefined') {
          if (window.navigator?.onLine === false) return;
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        }

        for (const existing of [...supabase.getChannels()]) {
          if (existing.topic === `realtime:${topicName}`) {
            (existing as any)._intentionalTeardown = true;
            supabase.removeChannel(existing);
          }
        }

        const subCh = attachBinding(supabase.channel(topicName));
        subCh.subscribe((auxStatus) => {
          const wasIntentional = isIntentionalTeardown || Boolean((subCh as any)?._intentionalTeardown);
          if (wasIntentional) return;

          if (auxStatus === 'CHANNEL_ERROR' || auxStatus === 'TIMED_OUT') {
            console.debug(
              `[Realtime Aux Channel] Canal secundário (${tableLabel}) retornou ${auxStatus}; canal principal de mensagens permanece 100% ativo.`
            );
            (subCh as any)._intentionalTeardown = true;
            supabase.removeChannel(subCh);
            if (attempt < 3) {
              mountIsolatedAuxChannel(tableLabel, topicName, attachBinding, attempt + 1, initialDelayMs);
            }
          }
        });
      }, waitMs);
      registerAuxTimer(timer);
    };

    mountIsolatedAuxChannel(
      'contact_notes',
      auxNotesChannelName,
      (ch) =>
        ch.on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'contact_notes', filter: `tenant_id=eq.${tenantId}` },
          (payload) => {
            const { eventType, new: newRec, old: oldRec } = payload as any;
            if (eventType === 'DELETE' && oldRec?.id) {
              set((s) => ({
                contacts: s.contacts.map((c) =>
                  Array.isArray(c.messages) && c.messages.some((m) => m.id === oldRec.id)
                    ? { ...c, messages: c.messages.filter((m) => m.id !== oldRec.id) }
                    : c
                )
              }));
              return;
            }
            const dbNote = newRec as any;
            if (!dbNote || !dbNote.id || !dbNote.contact_id) return;

            const msgObj: MessageType = {
              id: dbNote.id,
              text: dbNote.content || '',
              sender: 'internal_note',
              mediaUrl: dbNote.media_url || undefined,
              mediaType: dbNote.media_type || undefined,
              mediaMetadata: dbNote.media_metadata || undefined,
              isTask: Boolean(dbNote.is_task),
              assignedTo: dbNote.assigned_to || null,
              checklistItems: dbNote.checklist_items || [],
              taskCompleted: Boolean(dbNote.task_completed),
              created_by_name: dbNote.created_by_name || null,
              timestamp: new Date(dbNote.created_at || Date.now())
            };

            set((s) => ({
              contacts: s.contacts.map((c) => {
                if (getRealContactId(c.id) !== dbNote.contact_id) return c;
                if (s.activeChatId !== c.id && (!Array.isArray(c.messages) || c.messages.length === 0)) return c;
                if (eventType === 'UPDATE' && c.messages.some((m) => m.id === msgObj.id)) {
                  return {
                    ...c,
                    messages: c.messages.map((m) => (m.id === msgObj.id ? { ...m, ...msgObj } : m))
                  };
                }
                if (c.messages.some((m) => m.id === msgObj.id)) return c;
                const newMsgs = [...c.messages, msgObj].sort(
                  (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
                );
                return { ...c, messages: newMsgs };
              })
            }));

            if (dbNote.is_task && typeof window !== 'undefined' && (window as any).refreshGlobalActiveTasks) {
              (window as any).refreshGlobalActiveTasks();
            }
          }
        ),
      0,
      160
    );

    mountIsolatedAuxChannel(
      'appointments',
      auxAppointmentsChannelName,
      (ch) =>
        ch.on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'appointments', filter: `tenant_id=eq.${tenantId}` },
          (payload) => {
            const { eventType, new: newRecord, old: oldRecord } = payload as any;
            set((s: any) => {
              let nextAppointments = [...(s.appointments || [])];
              if (eventType === 'INSERT') {
                const alreadyHas = nextAppointments.some((a) => a.id === newRecord.id);
                if (!alreadyHas) nextAppointments.push(newRecord as any);
              } else if (eventType === 'UPDATE') {
                nextAppointments = nextAppointments.map((a) =>
                  a.id === newRecord.id ? (newRecord as any) : a
                );
              } else if (eventType === 'DELETE') {
                nextAppointments = nextAppointments.filter((a) => a.id !== oldRecord.id);
              }
              return { appointments: nextAppointments };
            });
          }
        ),
      0,
      260
    );

    // Canal Isolado Exclusivo para Etiquetas (tenant_labels):
    // Jamais compartilha canal com contact_notes/appointments para que ausência em supabase_realtime nunca degrade notas ou agenda.
    const mountIsolatedLabelsChannel = (attempt = 0) => {
      const waitMs = attempt === 0 ? 0 : Math.min(4000 * Math.pow(2, attempt - 1), 20000);
      const attachLabels = () => {
        if (isIntentionalTeardown) return;
        const activeTenant =
          get().tenantInfo?.id ||
          (typeof window !== 'undefined'
            ? localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')
            : null);
        if (activeTenant !== tenantId) return;
        if (attempt > 0 && typeof window !== 'undefined') {
          if (window.navigator?.onLine === false) return;
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        }

        for (const existing of [...supabase.getChannels()]) {
          if (existing.topic === `realtime:${labelsChannelName}`) {
            (existing as any)._intentionalTeardown = true;
            supabase.removeChannel(existing);
          }
        }

        const labelsChannel = supabase.channel(labelsChannelName);
        labelsChannel
          .on('postgres_changes', { event: '*', schema: 'public', table: 'tenant_labels', filter: `tenant_id=eq.${tenantId}` }, (payload) => {
            const { eventType, new: newLbl, old: oldLbl } = payload as any;
            set((s: any) => {
              let nextLabels = [...(s.tenantLabels || [])];
              if (eventType === 'INSERT' && newLbl?.id) {
                if (!nextLabels.some((l: any) => l.id === newLbl.id)) nextLabels.push(newLbl);
              } else if (eventType === 'UPDATE' && newLbl?.id) {
                nextLabels = nextLabels.map((l: any) => (l.id === newLbl.id ? newLbl : l));
              } else if (eventType === 'DELETE' && oldLbl?.id) {
                nextLabels = nextLabels.filter((l: any) => l.id !== oldLbl.id);
              }
              const updatedContacts = (s.contacts || []).map((c: any) => {
                if (!Array.isArray(c.tags) || c.tags.length === 0) return c;
                const resolved = nextLabels.filter((tl: any) => c.tags.includes(tl.id));
                return { ...c, conv_labels: resolved };
              });
              return { tenantLabels: nextLabels, contacts: updatedContacts };
            });
          })
          .subscribe((labelsStatus) => {
            const wasIntentional = isIntentionalTeardown || Boolean((labelsChannel as any)?._intentionalTeardown);
            if (wasIntentional && labelsStatus !== 'SUBSCRIBED') return;

            if (labelsStatus === 'SUBSCRIBED') {
              globalRealtimeChannelErrorTracker.recordSubscribed(`labels:${tenantId}`);
              return;
            }

            if (labelsStatus === 'CHANNEL_ERROR' || labelsStatus === 'TIMED_OUT') {
              const decision = globalRealtimeChannelErrorTracker.recordFailure({
                channelKey: `labels:${tenantId}`,
                channelLabel: 'Realtime Labels Channel',
                topicName: labelsChannelName,
                status: labelsStatus,
                tenantId,
                isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
                visibilityState: typeof document !== 'undefined' ? document.visibilityState : 'visible',
                isInWakeGrace: globalWakeTransitionTracker.isInGraceWindow()
              });
              if (decision.shouldEmit) {
                reportTelemetryEvent(decision.telemetryEvent);
              } else {
                console.debug(
                  `[Realtime Labels Channel] Oscilação transitória (${labelsStatus}, tentativa ${decision.consecutiveErrors}/3) em ${labelsChannelName}. Auto-reparo agendado...`
                );
              }
              (labelsChannel as any)._intentionalTeardown = true;
              supabase.removeChannel(labelsChannel);
              mountIsolatedLabelsChannel(attempt + 1);
            }
          });
      };

      if (waitMs === 0) {
        attachLabels();
      } else {
        const timer = setTimeout(attachLabels, waitMs);
        registerAuxTimer(timer);
      }
    };

    mountIsolatedLabelsChannel(0);
  },

  createInternalNote: async (contactId, text, mediaUrl, mediaType, mediaMetadata, isTask = false, assignedTo = null, checklistItems = []) => {
    const tenant = get().tenantInfo;
    if (!tenant) return;

    try {
      const currentUserEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')) : null;
      let agentName = 'Agente';
      if (currentUserEmail) {
        const agent = get().agents.find(a => a.email === currentUserEmail);
        if (agent && agent.full_name) agentName = agent.full_name;
      }

      const rawContactId = getRealContactId(contactId);
      const safeCleanMediaUrl =
        typeof mediaUrl === 'string' && /^https?:\/\//i.test(mediaUrl.trim())
          ? mediaUrl.trim()
          : null;

      // 1. Inserir no Supabase (contact_notes) com fallback resiliente para masterSupabase caso sessão anon não possua JWT Auth
      const notePayload = {
        tenant_id: tenant.id,
        contact_id: rawContactId,
        content: text,
        created_by_name: agentName,
        media_url: safeCleanMediaUrl,
        media_type: mediaType || null,
        media_metadata: mediaMetadata || {},
        is_task: isTask,
        assigned_to: assignedTo || null,
        checklist_items: checklistItems,
        task_completed: false
      };

      let { data: dbNote, error } = await supabase
        .from('contact_notes')
        .insert(notePayload)
        .select()
        .single();

      if (error && masterSupabase) {
        const fallbackRes = await masterSupabase
          .from('contact_notes')
          .insert(notePayload)
          .select()
          .single();
        dbNote = fallbackRes.data;
        error = fallbackRes.error;
      }

      if (error) throw error;
      if (!dbNote) return;

      // 2. Atualizar localmente de forma instantânea
      const msgObj: MessageType = {
        id: dbNote.id,
        text: dbNote.content || '',
        sender: 'internal_note',
        mediaUrl: dbNote.media_url || undefined,
        mediaType: dbNote.media_type || undefined,
        mediaMetadata: dbNote.media_metadata || undefined,
        isTask: dbNote.is_task,
        assignedTo: dbNote.assigned_to,
        checklistItems: dbNote.checklist_items || [],
        taskCompleted: dbNote.task_completed,
        created_by_name: dbNote.created_by_name,
        timestamp: new Date(dbNote.created_at)
      };

      set((s) => ({
        contacts: s.contacts.map(c => {
          if (c.id === contactId) {
            const alreadyHas = c.messages.some(m => m.id === msgObj.id);
            if (alreadyHas) return c;
            const newMsgs = [...c.messages, msgObj].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
            return { ...c, messages: newMsgs };
          }
          return c;
        })
      }));

      if (typeof window !== 'undefined' && (window as any).refreshGlobalActiveTasks) {
        (window as any).refreshGlobalActiveTasks();
      }

      return dbNote;
    } catch (e) {
      console.error('[createInternalNote] Erro ao criar nota interna:', e);
      window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Erro ao salvar a anotação interna no banco de dados.', type: 'error' } }));
      return null;
    }
  },

  editInternalNote: async (noteId, text, isTask = false, assignedTo = null, checklistItems = []) => {
    const tenant = get().tenantInfo;
    if (!tenant) return;

    try {
      const taskCompleted = isTask ? (checklistItems.length > 0 && checklistItems.every(i => i.completed)) : false;

      const updatePayload = {
        content: text,
        is_task: isTask,
        assigned_to: assignedTo,
        checklist_items: checklistItems,
        task_completed: taskCompleted
      };

      const { data: dbNote, error } = await supabase
        .from('contact_notes')
        .update(updatePayload)
        .eq('id', noteId)
        .eq('tenant_id', tenant.id)
        .select()
        .single();

      if (error) throw error;
      if (!dbNote) return;

      set((s) => ({
        contacts: s.contacts.map(c => {
          const hasNote = c.messages.some(m => m.id === noteId);
          if (hasNote) {
            const newMsgs = c.messages.map(m => {
              if (m.id === noteId) {
                return {
                  ...m,
                  text: dbNote.content || '',
                  isTask: dbNote.is_task,
                  assignedTo: dbNote.assigned_to,
                  checklistItems: dbNote.checklist_items || [],
                  taskCompleted: dbNote.task_completed
                };
              }
              return m;
            });
            return { ...c, messages: newMsgs };
          }
          return c;
        })
      }));

      if (typeof window !== 'undefined' && (window as any).refreshGlobalActiveTasks) {
        (window as any).refreshGlobalActiveTasks();
      }

    } catch (e) {
      console.error('[editInternalNote] Erro ao editar nota interna:', e);
      window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Erro ao atualizar a anotação no banco de dados.', type: 'error' } }));
    }
  },

  toggleChecklistItem: async (noteId, itemId, completed) => {
    const tenant = get().tenantInfo;
    if (!tenant) return;

    try {
      let targetNote: MessageType | null = null;
      let targetContactId: string | null = null;

      const currentContacts = get().contacts;
      for (const c of currentContacts) {
        const note = c.messages.find(m => m.id === noteId);
        if (note) {
          targetNote = note;
          targetContactId = c.id;
          break;
        }
      }

      if (!targetNote || !targetContactId) {
        console.warn('[toggleChecklistItem] Nota não encontrada localmente.');
        return;
      }

      const updatedChecklist = (targetNote.checklistItems || []).map(item => {
        if (item.id === itemId) {
          const currentUserEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')) : null;
          let agentName = 'Agente';
          if (currentUserEmail) {
            const agent = get().agents.find(a => a.email === currentUserEmail);
            if (agent && agent.full_name) agentName = agent.full_name;
          }
          return {
            ...item,
            completed,
            completed_at: completed ? new Date().toISOString() : null,
            completed_by: completed ? agentName : null
          };
        }
        return item;
      });

      const taskCompleted = updatedChecklist.length > 0 && updatedChecklist.every(i => i.completed);

      set((s) => ({
        contacts: s.contacts.map(c => {
          if (c.id === targetContactId) {
            const newMsgs = c.messages.map(m => {
              if (m.id === noteId) {
                return {
                  ...m,
                  checklistItems: updatedChecklist,
                  taskCompleted
                };
              }
              return m;
            });
            return { ...c, messages: newMsgs };
          }
          return c;
        })
      }));

      const { error } = await supabase
        .from('contact_notes')
        .update({
          checklist_items: updatedChecklist,
          task_completed: taskCompleted
        })
        .eq('id', noteId)
        .eq('tenant_id', tenant.id);

      if (error) throw error;

      if (typeof window !== 'undefined' && (window as any).refreshGlobalActiveTasks) {
        (window as any).refreshGlobalActiveTasks();
      }

    } catch (e) {
      console.error('[toggleChecklistItem] Erro ao marcar checklist item:', e);
      window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Erro ao salvar alteração do checklist no banco de dados.', type: 'error' } }));
    }
  },

  deleteInternalNote: async (noteId, contactId) => {
    const tenant = get().tenantInfo;
    if (!tenant) return;

    try {
      const currentUserEmail = typeof window !== 'undefined' ? (sessionStorage.getItem('current_user_email') || localStorage.getItem('current_user_email')) : null;
      let agentName = 'Agente';
      if (currentUserEmail) {
        const agent = get().agents.find(a => a.email === currentUserEmail);
        if (agent && agent.full_name) agentName = agent.full_name;
      }

      const deletedMetadata = {
        is_deleted: true,
        deleted_by: agentName,
        deleted_at: new Date().toISOString()
      };

      const { data: dbNote, error } = await supabase
        .from('contact_notes')
        .update({
          content: '',
          media_url: null,
          media_type: null,
          is_task: false,
          checklist_items: [],
          task_completed: false,
          media_metadata: deletedMetadata
        })
        .eq('id', noteId)
        .eq('tenant_id', tenant.id)
        .select()
        .single();

      if (error) throw error;
      if (!dbNote) return;

      set((s) => ({
        contacts: s.contacts.map(c => {
          if (c.id === contactId) {
            const newMsgs = c.messages.map(m => {
              if (m.id === noteId) {
                return {
                  ...m,
                  text: '',
                  mediaUrl: undefined,
                  mediaType: undefined,
                  isTask: false,
                  checklistItems: [],
                  taskCompleted: false,
                  mediaMetadata: deletedMetadata
                };
              }
              return m;
            });
            return { ...c, messages: newMsgs };
          }
          return c;
        })
      }));

      if (typeof window !== 'undefined' && (window as any).refreshGlobalActiveTasks) {
        (window as any).refreshGlobalActiveTasks();
      }

    } catch (e) {
      console.error('[deleteInternalNote] Erro ao excluir nota interna:', e);
      window.dispatchEvent(new CustomEvent('toast', { detail: { message: 'Erro ao excluir a anotação interna no banco de dados.', type: 'error' } }));
    }
  },

  fetchAppointments: async () => {
    const tenant = get().tenantInfo;
    if (!tenant) return;
    try {
      const { data, error } = await supabase
        .from('appointments')
        .select('*')
        .eq('tenant_id', tenant.id)
        .order('start_time', { ascending: true });
      if (error) throw error;
      set({ appointments: data || [] });
    } catch (e) {
      console.error('[fetchAppointments] Erro:', e);
    }
  },

  createAppointment: async (appointment) => {
    const tenant = get().tenantInfo;
    if (!tenant) return;
    try {
      const newAppointment = {
        ...appointment,
        tenant_id: tenant.id,
        status: appointment.status || 'scheduled'
      };
      const { data, error } = await supabase
        .from('appointments')
        .insert(newAppointment)
        .select()
        .single();
      if (error) throw error;
      if (data) {
        set((s) => ({
          appointments: [...s.appointments, data].sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime())
        }));
        await get().logOperation('INSERT', 'appointments', data.id, null, data);
      }
    } catch (e) {
      console.error('[createAppointment] Erro:', e);
      throw e;
    }
  },

  updateAppointment: async (id, payload) => {
    try {
      const apptBefore = get().appointments.find(a => a.id === id);
      const { data, error } = await supabase
        .from('appointments')
        .update(payload)
        .eq('id', id)
        .select()
        .single();
      if (error) throw error;
      if (data) {
        set((s) => ({
          appointments: s.appointments.map(a => a.id === id ? data : a)
        }));
        await get().logOperation('UPDATE', 'appointments', id, apptBefore, data);
      }
    } catch (e) {
      console.error('[updateAppointment] Erro:', e);
      throw e;
    }
  },

  deleteAppointment: async (id) => {
    try {
      const apptBefore = get().appointments.find(a => a.id === id);
      const { error } = await supabase
        .from('appointments')
        .delete()
        .eq('id', id);
      if (error) throw error;
      set((s) => ({
        appointments: s.appointments.filter(a => a.id !== id)
      }));
      await get().logOperation('DELETE', 'appointments', id, apptBefore, null);
    } catch (e) {
      console.error('[deleteAppointment] Erro:', e);
      throw e;
    }
  }
}));

registerTenantContextProvider(() => {
  const st = useChatStore.getState();
  const t = st.tenantInfo as any;
  if (t?.id && typeof t?.global_api_key === 'string' && t.global_api_key) {
    primeTenantApiKeyCache(t.id, t.global_api_key);
  }
  return {
    id: t?.id || null,
    name: t?.name || null,
    global_api_key: t?.global_api_key || null,
    evolution_api_key: t?.evolution_api_key || null,
    rawInstances: st.rawInstances
  };
});
