import { useEffect, useCallback, useMemo } from 'react';
import { create } from 'zustand';
import { supabase } from '../services/supabase';
import { useChatStore, getRealContactId } from '../store/chatStore';
import { formatDocumentNumber } from '../utils/format';
import { persistCompanySettingsPatch } from '../telemetry/supabaseGuard';
import {
  DEFAULT_REMOTE_ADMIN_EMAIL,
  normalizeRemoteEmail,
  normalizeRemoteTenantId,
  isRemoteAccessEnabledForCompany,
  readScopedAllowedGoogleEmails,
  writeScopedAllowedGoogleEmails,
  clearLegacyGlobalRemoteStorage,
  clearScopedRemoteStorageForTenant,
  isContactOwnedByTenant,
  filterRecordsByTenant,
  normalizeRustDeskId,
  formatRustDeskId,
  normalizeCompanyRelayConfig,
  buildRustDeskLaunchUri,
  sanitizeCompanyRemoteMachine,
  parseBulkRemoteMachinesInput,
  mergeCompanyRemoteMachines,
  getScopedCompanyRemoteConfig,
  canManageCompanyRemoteMachines,
  type CompanyRemoteMachine,
  type CompanyRemoteMachineRole,
  type CompanyRemoteRelayConfig,
  type CompanyRemoteMachinesConfig,
} from '../utils/remoteAccess.mjs';

export type {
  CompanyRemoteMachine,
  CompanyRemoteMachineRole,
  CompanyRemoteRelayConfig,
  CompanyRemoteMachinesConfig,
};

export interface XPointRemoteDevice {
  id: string;
  displayName: string;
  hostname: string;
  rustdeskId: string;
  organizationId: string;
  organizationName: string;
  status: 'ONLINE' | 'OFFLINE';
  cnpj?: string;
  nomeFantasia?: string;
  razaoSocial?: string;
  funcao?: string;
  ipMaq?: string;
}

export interface XPointRemoteResolvedInfo {
  cnpj: string;
  formattedCnpj: string;
  contactName?: string;
  contactId?: string;
  conversationId?: string;
  companyName: string | null;
  totalDevices: number;
  onlineDevices: number;
  offlineDevices: number;
  devices: XPointRemoteDevice[];
  timestamp: string;
}

export interface XPointRemoteActiveSession {
  protocolNumber: string;
  deviceId: string;
  displayName: string;
  hostname: string;
  rustdeskId: string;
  organizationName: string;
  cnpj?: string;
  contactId?: string;
  conversationId?: string;
  startedAt: string;
}

export interface ActiveContactRemoteContext {
  contactId: string | null;
  realContactId: string | null;
  conversationId: string | null;
  contactName: string | null;
  contactPhone: string | null;
  cnpj: string | null;
  rawCnpj: string | null;
  formattedCnpj: string | null;
  companyName: string | null;
  tenantId?: string | null;
}

export type XPointDrawerWidthMode = 'fullscreen' | 'expanded' | 'compact';

export const DEFAULT_ALLOWED_GOOGLE_EMAILS = [DEFAULT_REMOTE_ADMIN_EMAIL];
const SCOPED_LAST_LAUNCH_PREFIX = 'xpoint_remote_machine_launches_v1_';
const SCOPED_FAVORITES_PREFIX = 'xpoint_remote_machine_favs_v1_';

export function getActiveRemoteTenantId(): string | null {
  const storeTenantId = normalizeRemoteTenantId(useChatStore.getState().tenantInfo?.id);
  if (storeTenantId) return storeTenantId;
  if (typeof window === 'undefined') return null;
  return normalizeRemoteTenantId(
    localStorage.getItem('current_tenant_id') || sessionStorage.getItem('current_tenant_id')
  );
}

export function isCurrentTenantRemoteAccessEnabled(): boolean {
  return isRemoteAccessEnabledForCompany(useChatStore.getState().tenantInfo);
}

export function normalizeEmail(email?: string | null): string {
  return normalizeRemoteEmail(email);
}

export function getStoredAllowedGoogleEmails(tenantIdOverride?: string | null): string[] {
  const storage = typeof window !== 'undefined' ? localStorage : null;
  clearLegacyGlobalRemoteStorage(storage);
  const activeTenantId = normalizeRemoteTenantId(tenantIdOverride) || getActiveRemoteTenantId();
  return readScopedAllowedGoogleEmails(storage, activeTenantId);
}

export function saveStoredAllowedGoogleEmails(emails: string[], tenantIdOverride?: string | null): string[] {
  const storage = typeof window !== 'undefined' ? localStorage : null;
  clearLegacyGlobalRemoteStorage(storage);
  const activeTenantId = normalizeRemoteTenantId(tenantIdOverride) || getActiveRemoteTenantId();
  return writeScopedAllowedGoogleEmails(storage, activeTenantId, emails);
}

export function isEmailInAllowedList(
  email?: string | null,
  allowedList?: string[],
  tenantIdOverride?: string | null
): boolean {
  const clean = normalizeRemoteEmail(email);
  if (!clean || !clean.includes('@')) return false;
  const list = allowedList && allowedList.length > 0 ? allowedList : getStoredAllowedGoogleEmails(tenantIdOverride);
  return list.some((item) => normalizeRemoteEmail(item) === clean);
}

export function normalizeCnpjDigits(value?: string | null): string {
  if (!value) return '';
  return String(value).replace(/\D/g, '');
}

function createEmptyRemoteContext(tenantId?: string | null): ActiveContactRemoteContext {
  return {
    contactId: null,
    realContactId: null,
    conversationId: null,
    contactName: null,
    contactPhone: null,
    cnpj: null,
    rawCnpj: null,
    formattedCnpj: null,
    companyName: null,
    tenantId: normalizeRemoteTenantId(tenantId),
  };
}

function createEmptyCompanyRemoteConfig(tenantId?: string | null, companyName?: string | null): CompanyRemoteMachinesConfig {
  const cleanId = normalizeRemoteTenantId(tenantId);
  return {
    tenantId: cleanId,
    groupLabel: companyName ? `Grupo ${companyName}` : 'Grupo da Empresa',
    relay: normalizeCompanyRelayConfig(null),
    machines: [],
    updatedAt: null,
    updatedBy: null,
  };
}

function readCurrentOperatorIdentity(): {
  email: string;
  name: string;
  role: string;
  isSuperAdmin: boolean;
} {
  if (typeof window === 'undefined') {
    return { email: '', name: 'Operador', role: 'agent', isSuperAdmin: false };
  }
  const email = normalizeRemoteEmail(
    localStorage.getItem('current_user_email') || sessionStorage.getItem('current_user_email') || ''
  );
  const rawName =
    localStorage.getItem('current_user_name') ||
    sessionStorage.getItem('current_user_name') ||
    (email ? email.split('@')[0] : 'Operador');
  const role = String(
    localStorage.getItem('current_user_role') || sessionStorage.getItem('current_user_role') || 'agent'
  )
    .trim()
    .toLowerCase();
  const isSuperAdmin =
    Boolean(sessionStorage.getItem('admin_token') || sessionStorage.getItem('saas_admin')) ||
    email === normalizeRemoteEmail(DEFAULT_REMOTE_ADMIN_EMAIL);

  return {
    email,
    name: String(rawName || 'Operador').trim(),
    role,
    isSuperAdmin,
  };
}

function readScopedLocalMap<T>(prefix: string, tenantId?: string | null): Record<string, T> {
  const cleanId = normalizeRemoteTenantId(tenantId);
  if (!cleanId || typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(`${prefix}${cleanId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

function writeScopedLocalMap<T>(prefix: string, tenantId: string | null | undefined, data: Record<string, T>) {
  const cleanId = normalizeRemoteTenantId(tenantId);
  if (!cleanId || typeof window === 'undefined') return;
  try {
    localStorage.setItem(`${prefix}${cleanId}`, JSON.stringify(data));
  } catch (_) {
    // ignora erro de storage
  }
}

function ensureRustDeskHiddenLaunchFrame(): HTMLIFrameElement | null {
  if (typeof document === 'undefined' || !document.body) return null;
  let frame = document.querySelector<HTMLIFrameElement>('iframe[name="chatboot-rustdesk-launch-frame"]');
  if (!frame) {
    frame = document.createElement('iframe');
    frame.name = 'chatboot-rustdesk-launch-frame';
    frame.style.display = 'none';
    frame.setAttribute('aria-hidden', 'true');
    document.body.appendChild(frame);
  }
  return frame;
}

export function triggerRustDeskProtocolUri(rawUri: string): void {
  if (!rawUri || typeof window === 'undefined') return;

  let targetUri = rawUri;
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (/Android/i.test(ua) && rawUri.startsWith('rustdesk://')) {
    try {
      const parsed = new URL(rawUri);
      targetUri = `intent://${parsed.hostname}${parsed.pathname}${parsed.search}#Intent;scheme=rustdesk;package=com.carriez.flutter_hbb;end`;
    } catch (_) {
      targetUri = rawUri;
    }
  }

  if (typeof document === 'undefined' || !document.body) {
    window.location.assign(targetUri);
    return;
  }

  const launchFrame = targetUri.startsWith('rustdesk:') ? ensureRustDeskHiddenLaunchFrame() : null;
  const anchor = document.createElement('a');
  try {
    anchor.href = targetUri;
    if (launchFrame) {
      anchor.target = 'chatboot-rustdesk-launch-frame';
    } else {
      anchor.rel = 'noopener noreferrer';
    }
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.removeAttribute('href');
    anchor.remove();
  }
}

function enrichMachinesWithLocalPreferences(
  config: CompanyRemoteMachinesConfig,
  tenantId: string | null
): CompanyRemoteMachinesConfig {
  const cleanId = normalizeRemoteTenantId(tenantId);
  if (!cleanId || config.machines.length === 0) return config;

  const localLaunches = readScopedLocalMap<{ at: string; by: string }>(SCOPED_LAST_LAUNCH_PREFIX, cleanId);
  const localFavs = readScopedLocalMap<boolean>(SCOPED_FAVORITES_PREFIX, cleanId);

  return {
    ...config,
    machines: config.machines.map((m) => {
      const launch = localLaunches[m.rustdeskId];
      const hasLocalFav = Object.prototype.hasOwnProperty.call(localFavs, m.rustdeskId);
      const dbTime = m.lastConnectedAt ? Date.parse(m.lastConnectedAt) : 0;
      const localTime = launch?.at ? Date.parse(launch.at) : 0;
      const useLocalLaunch = localTime > dbTime;

      return {
        ...m,
        isFavorite: hasLocalFav ? Boolean(localFavs[m.rustdeskId]) : Boolean(m.isFavorite),
        lastConnectedAt: useLocalLaunch ? launch.at : m.lastConnectedAt,
        lastConnectedBy: useLocalLaunch ? launch.by : m.lastConnectedBy,
      };
    }),
  };
}

/**
 * Resolve metadados opcionais do contato ativo no chat, mantendo isolamento estrito por tenant.
 */
export function resolveContactRemoteContext(
  contact: any | null | undefined,
  allCompanies: any[] = [],
  allContacts: any[] = [],
  tenantIdOverride?: string | null
): ActiveContactRemoteContext {
  const activeTenantId = normalizeRemoteTenantId(tenantIdOverride) || getActiveRemoteTenantId();
  if (!contact || (activeTenantId && !isContactOwnedByTenant(contact, activeTenantId))) {
    return createEmptyRemoteContext(activeTenantId);
  }

  const scopedCompanies = activeTenantId ? filterRecordsByTenant(allCompanies, activeTenantId) : allCompanies;
  const scopedContacts = activeTenantId ? filterRecordsByTenant(allContacts, activeTenantId) : allContacts;

  const realContactId = getRealContactId(contact.id);
  const conversationId = contact.conv_id || null;
  const contactName =
    contact.custom_name ||
    contact.fantasy_name ||
    contact.name ||
    contact.push_name ||
    contact.phone ||
    'Contato';
  const contactPhone = contact.phone ? String(contact.phone).split('@')[0] : '';

  const pool = [...scopedCompanies, ...scopedContacts];
  let linkedCompanies: any[] = [];
  if (Array.isArray(contact.company_ids) && contact.company_ids.length > 0) {
    linkedCompanies = contact.company_ids
      .map((id: string) => pool.find((c: any) => c && (c.id === id || getRealContactId(c.id) === id)))
      .filter(Boolean);
  }

  const directDigits = normalizeCnpjDigits(contact.document_number);
  const linkedWithCnpj =
    linkedCompanies.find((c: any) => normalizeCnpjDigits(c?.document_number).length === 14) ||
    linkedCompanies.find((c: any) => !!c?.document_number);

  let chosenRawDoc = '';
  let companyName: string | null = contact.fantasy_name || null;

  if (directDigits.length === 14 || (contact.document_type === 'cnpj' && directDigits.length > 0)) {
    chosenRawDoc = directDigits;
    if (!companyName && (contact.custom_name || contact.name)) {
      companyName = contact.fantasy_name || contact.custom_name || contact.name;
    }
  } else if (linkedWithCnpj?.document_number) {
    chosenRawDoc = normalizeCnpjDigits(linkedWithCnpj.document_number);
    companyName =
      linkedWithCnpj.fantasy_name ||
      linkedWithCnpj.custom_name ||
      linkedWithCnpj.name ||
      companyName;
  }

  const hasValidCnpj = chosenRawDoc.length === 14;
  const formattedCnpj = hasValidCnpj ? formatDocumentNumber(chosenRawDoc, 'cnpj') : null;

  return {
    contactId: contact.id,
    realContactId,
    conversationId,
    contactName,
    contactPhone,
    cnpj: hasValidCnpj ? chosenRawDoc : null,
    rawCnpj: hasValidCnpj ? chosenRawDoc : null,
    formattedCnpj,
    companyName,
    tenantId: activeTenantId,
  };
}

export interface XPointRemoteToast {
  id: string;
  message: string;
  type: 'success' | 'info' | 'warning' | 'error';
}

export interface UpsertCompanyMachineInput {
  id?: string;
  name: string;
  rustdeskId: string;
  groupName?: string;
  machineRole?: CompanyRemoteMachineRole;
  hostname?: string;
  localIp?: string;
  unattendedPassword?: string;
  notes?: string;
  isFavorite?: boolean;
}

interface XPointRemoteStoreState {
  isOpen: boolean;
  hasMountedOnce: boolean;
  activeTenantId: string | null;
  widthMode: XPointDrawerWidthMode;
  customWidthPx: number | null;
  activeContext: ActiveContactRemoteContext;
  resolvedByCnpj: Record<string, XPointRemoteResolvedInfo>;
  activeSessionsByContact: Record<string, XPointRemoteActiveSession>;
  currentActiveSession: XPointRemoteActiveSession | null;
  toast: XPointRemoteToast | null;

  // Grupo exclusivo de máquinas RustDesk da empresa logada
  companyRemoteConfig: CompanyRemoteMachinesConfig;
  isLoadingMachines: boolean;
  isSavingMachines: boolean;
  lastSyncedTenantId: string | null;

  openDrawer: (options?: { mode?: XPointDrawerWidthMode }) => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  resetForTenantChange: (nextTenantId?: string | null) => void;
  setWidthMode: (mode: XPointDrawerWidthMode) => void;
  setCustomWidthPx: (width: number | null) => void;
  setActiveContext: (ctx: ActiveContactRemoteContext) => void;
  showToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
  clearToast: () => void;

  hydrateFromTenantObject: (company: any, activeTenantId?: string | null) => void;
  syncCompanyMachinesFromSupabase: (force?: boolean) => Promise<CompanyRemoteMachinesConfig>;
  persistCompanyRemoteConfigPatch: (
    nextConfig: CompanyRemoteMachinesConfig,
    successMessage?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  upsertCompanyMachine: (input: UpsertCompanyMachineInput) => Promise<{ ok: boolean; error?: string }>;
  deleteCompanyMachine: (machineId: string) => Promise<{ ok: boolean; error?: string }>;
  importBulkCompanyMachines: (
    rawText: string,
    options?: { mode?: 'merge' | 'replace'; defaultGroupName?: string; groupLabel?: string }
  ) => Promise<{
    ok: boolean;
    importedCount: number;
    totalCount: number;
    skippedCount: number;
    errors: string[];
    error?: string;
  }>;
  toggleFavoriteCompanyMachine: (machineId: string) => Promise<void>;
  updateCompanyGroupGovernance: (input: {
    groupLabel?: string;
    relay?: Partial<CompanyRemoteRelayConfig>;
  }) => Promise<{ ok: boolean; error?: string }>;
  recordMachineConnectionLaunch: (machineId: string) => void;
}

const initialTenantInfo = useChatStore.getState().tenantInfo;
const initialTenantId = getActiveRemoteTenantId();
if (typeof window !== 'undefined') {
  clearLegacyGlobalRemoteStorage(localStorage);
}

const initialRemoteConfig = enrichMachinesWithLocalPreferences(
  getScopedCompanyRemoteConfig(initialTenantInfo, initialTenantId),
  initialTenantId
);

export const useXPointRemoteStore = create<XPointRemoteStoreState>((set, get) => ({
  isOpen: false,
  hasMountedOnce: false,
  activeTenantId: initialTenantId,
  widthMode: 'expanded',
  customWidthPx: null,
  activeContext: createEmptyRemoteContext(initialTenantId),
  resolvedByCnpj: {},
  activeSessionsByContact: {},
  currentActiveSession: null,
  toast: null,

  companyRemoteConfig: initialRemoteConfig,
  isLoadingMachines: false,
  isSavingMachines: false,
  lastSyncedTenantId: null,

  openDrawer: (options) => {
    if (!isCurrentTenantRemoteAccessEnabled()) {
      set({ isOpen: false, hasMountedOnce: false });
      return;
    }

    set({
      isOpen: true,
      hasMountedOnce: true,
      ...(options?.mode ? { widthMode: options.mode, customWidthPx: null } : {}),
    });

    get().syncCompanyMachinesFromSupabase(true);
  },

  closeDrawer: () => {
    set({ isOpen: false });
  },

  toggleDrawer: () => {
    if (!isCurrentTenantRemoteAccessEnabled()) {
      set({ isOpen: false, hasMountedOnce: false });
      return;
    }
    const state = get();
    if (state.isOpen) {
      state.closeDrawer();
    } else {
      state.openDrawer();
    }
  },

  resetForTenantChange: (nextTenantId) => {
    const cleanNextId = normalizeRemoteTenantId(nextTenantId);
    const storage = typeof window !== 'undefined' ? localStorage : null;
    clearLegacyGlobalRemoteStorage(storage);

    const chatTenant = useChatStore.getState().tenantInfo;
    const matchingCompany =
      chatTenant && normalizeRemoteTenantId(chatTenant.id) === cleanNextId ? chatTenant : null;

    if (matchingCompany && !isRemoteAccessEnabledForCompany(matchingCompany)) {
      clearScopedRemoteStorageForTenant(storage, cleanNextId);
    }

    const scopedCfg = matchingCompany
      ? enrichMachinesWithLocalPreferences(getScopedCompanyRemoteConfig(matchingCompany, cleanNextId), cleanNextId)
      : createEmptyCompanyRemoteConfig(cleanNextId, null);

    set({
      isOpen: false,
      hasMountedOnce: false,
      activeTenantId: cleanNextId,
      activeContext: createEmptyRemoteContext(cleanNextId),
      resolvedByCnpj: {},
      activeSessionsByContact: {},
      currentActiveSession: null,
      toast: null,
      companyRemoteConfig: scopedCfg,
      isLoadingMachines: false,
      isSavingMachines: false,
      lastSyncedTenantId: null,
    });
  },

  setWidthMode: (mode) => {
    set({ widthMode: mode, customWidthPx: null });
  },

  setCustomWidthPx: (width) => {
    set({ customWidthPx: width });
  },

  setActiveContext: (ctx) => {
    if (!isCurrentTenantRemoteAccessEnabled()) {
      set({ activeContext: createEmptyRemoteContext(getActiveRemoteTenantId()) });
      return;
    }
    set({ activeContext: ctx });
  },

  showToast: (message, type = 'success') => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set({ toast: { id, message, type } });
    setTimeout(() => {
      if (get().toast?.id === id) {
        set({ toast: null });
      }
    }, 4500);
  },

  clearToast: () => set({ toast: null }),

  hydrateFromTenantObject: (company, activeTenantId) => {
    const cleanId = normalizeRemoteTenantId(activeTenantId || company?.id);
    if (!cleanId || !company) return;
    if (normalizeRemoteTenantId(company.id) !== cleanId) return;

    const scopedCfg = enrichMachinesWithLocalPreferences(
      getScopedCompanyRemoteConfig(company, cleanId),
      cleanId
    );
    set({
      activeTenantId: cleanId,
      companyRemoteConfig: scopedCfg,
    });
  },

  syncCompanyMachinesFromSupabase: async (force = false) => {
    const tenantId = getActiveRemoteTenantId();
    if (!tenantId) {
      const empty = createEmptyCompanyRemoteConfig(null, null);
      set({ companyRemoteConfig: empty, isLoadingMachines: false });
      return empty;
    }

    if (!force && get().lastSyncedTenantId === tenantId && !get().isLoadingMachines) {
      return get().companyRemoteConfig;
    }

    set({ isLoadingMachines: true });
    try {
      const { data: comp, error } = await supabase
        .from('companies')
        .select('id, name, settings')
        .eq('id', tenantId)
        .maybeSingle();

      // Garante que o usuário não trocou de empresa durante a requisição assíncrona
      if (getActiveRemoteTenantId() !== tenantId) {
        set({ isLoadingMachines: false });
        return get().companyRemoteConfig;
      }

      if (!error && comp && normalizeRemoteTenantId(comp.id) === tenantId) {
        if (!isRemoteAccessEnabledForCompany(comp)) {
          set({
            isOpen: false,
            hasMountedOnce: false,
            isLoadingMachines: false,
            companyRemoteConfig: createEmptyCompanyRemoteConfig(tenantId, comp.name),
            lastSyncedTenantId: tenantId,
          });
          return get().companyRemoteConfig;
        }

        const scopedCfg = enrichMachinesWithLocalPreferences(
          getScopedCompanyRemoteConfig(comp, tenantId),
          tenantId
        );

        // Sincroniza settings atualizado no tenantInfo global sem sobrescrever outras chaves em memória
        useChatStore.setState((s) => {
          if (normalizeRemoteTenantId(s.tenantInfo?.id) !== tenantId) return s;
          return {
            tenantInfo: {
              ...s.tenantInfo,
              settings: {
                ...(s.tenantInfo?.settings || {}),
                ...(comp.settings || {}),
              },
            },
          };
        });

        set({
          companyRemoteConfig: scopedCfg,
          isLoadingMachines: false,
          lastSyncedTenantId: tenantId,
        });
        return scopedCfg;
      }
    } catch (err) {
      console.warn('[CompanyRemoteAccess] Aviso ao sincronizar grupo de máquinas da empresa:', err);
    }

    const fallbackCompany = useChatStore.getState().tenantInfo;
    const fallbackCfg = enrichMachinesWithLocalPreferences(
      getScopedCompanyRemoteConfig(fallbackCompany, tenantId),
      tenantId
    );
    set({
      companyRemoteConfig: fallbackCfg,
      isLoadingMachines: false,
      lastSyncedTenantId: tenantId,
    });
    return fallbackCfg;
  },

  persistCompanyRemoteConfigPatch: async (nextConfig, successMessage) => {
    const tenantId = getActiveRemoteTenantId();
    if (!tenantId) {
      return { ok: false, error: 'Empresa ativa não identificada.' };
    }

    const operator = readCurrentOperatorIdentity();
    const canManage = canManageCompanyRemoteMachines({
      userEmail: operator.email,
      userRole: operator.role,
      isSuperAdmin: operator.isSuperAdmin,
      allowCompanyAdminManage: get().companyRemoteConfig.relay.allowCompanyAdminManage,
    });

    if (!canManage) {
      return {
        ok: false,
        error: 'Apenas administradores autorizados podem alterar o grupo de máquinas desta empresa.',
      };
    }

    const previousConfig = get().companyRemoteConfig;
    const sanitizedMachines = nextConfig.machines
      .map((m) => sanitizeCompanyRemoteMachine(m, tenantId, { forceAdoptTenant: true }))
      .filter(Boolean) as CompanyRemoteMachine[];

    const payloadToSave: CompanyRemoteMachinesConfig = {
      tenantId,
      groupLabel:
        String(nextConfig.groupLabel || previousConfig.groupLabel || 'Grupo da Empresa').trim() ||
        'Grupo da Empresa',
      relay: normalizeCompanyRelayConfig(nextConfig.relay),
      machines: sanitizedMachines,
      updatedAt: new Date().toISOString(),
      updatedBy: operator.name || operator.email || 'Admin',
    };

    const enrichedOptimistic = enrichMachinesWithLocalPreferences(payloadToSave, tenantId);
    set({ companyRemoteConfig: enrichedOptimistic, isSavingMachines: true });

    try {
      const currentTenantInfo = useChatStore.getState().tenantInfo;
      const currentSettings =
        normalizeRemoteTenantId(currentTenantInfo?.id) === tenantId
          ? currentTenantInfo?.settings || {}
          : {};

      const persisted = await persistCompanySettingsPatch(
        tenantId,
        {
          remote_access_enabled: true,
          remote_machines_config: payloadToSave,
        },
        currentSettings
      );

      useChatStore.setState((s) => {
        if (normalizeRemoteTenantId(s.tenantInfo?.id) !== tenantId) return s;
        return {
          tenantInfo: {
            ...s.tenantInfo,
            settings: persisted.settings,
          },
        };
      });

      set({
        companyRemoteConfig: enrichMachinesWithLocalPreferences(payloadToSave, tenantId),
        isSavingMachines: false,
        lastSyncedTenantId: tenantId,
      });

      if (successMessage) {
        get().showToast(successMessage, 'success');
      }
      return { ok: true };
    } catch (err: any) {
      set({ companyRemoteConfig: previousConfig, isSavingMachines: false });
      const msg = err?.message || 'Falha ao salvar grupo de máquinas no banco de dados.';
      get().showToast(msg, 'error');
      return { ok: false, error: msg };
    }
  },

  upsertCompanyMachine: async (input) => {
    const tenantId = getActiveRemoteTenantId();
    if (!tenantId) {
      return { ok: false, error: 'Empresa ativa não identificada.' };
    }

    const cleanRustId = normalizeRustDeskId(input.rustdeskId);
    if (!cleanRustId) {
      return {
        ok: false,
        error: 'Informe um ID RustDesk numérico válido (6 a 15 dígitos, ex: 123 456 789).',
      };
    }

    const cleanName = String(input.name || '').trim();
    if (!cleanName) {
      return { ok: false, error: 'Informe um nome de identificação para o computador.' };
    }

    const currentConfig = get().companyRemoteConfig;
    const duplicateOther = currentConfig.machines.find(
      (m) => m.rustdeskId === cleanRustId && (!input.id || m.id !== input.id)
    );
    if (duplicateOther && !input.id) {
      return {
        ok: false,
        error: `O ID RustDesk ${formatRustDeskId(cleanRustId)} já está cadastrado nesta empresa como "${duplicateOther.name}".`,
      };
    }

    const existing = input.id
      ? currentConfig.machines.find((m) => m.id === input.id)
      : currentConfig.machines.find((m) => m.rustdeskId === cleanRustId);

    const candidate = sanitizeCompanyRemoteMachine(
      {
        ...(existing || {}),
        ...input,
        id: existing?.id || input.id || `rm_${tenantId.slice(0, 8)}_${cleanRustId}`,
        tenantId,
        name: cleanName,
        rustdeskId: cleanRustId,
        unattendedPassword:
          input.unattendedPassword !== undefined
            ? input.unattendedPassword
            : existing?.unattendedPassword,
        isFavorite: input.isFavorite ?? existing?.isFavorite ?? false,
        createdAt: existing?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      tenantId,
      { forceAdoptTenant: true }
    );

    if (!candidate) {
      return { ok: false, error: 'Não foi possível validar os dados do computador informado.' };
    }

    const nextMachines = existing
      ? currentConfig.machines.map((m) => (m.id === existing.id ? candidate : m))
      : [...currentConfig.machines, candidate];

    return get().persistCompanyRemoteConfigPatch(
      {
        ...currentConfig,
        machines: nextMachines,
      },
      existing
        ? `Computador "${candidate.name}" atualizado no grupo da empresa!`
        : `Computador "${candidate.name}" adicionado ao grupo da empresa!`
    );
  },

  deleteCompanyMachine: async (machineId) => {
    const currentConfig = get().companyRemoteConfig;
    const target = currentConfig.machines.find((m) => m.id === machineId);
    if (!target) {
      return { ok: false, error: 'Computador não encontrado no grupo desta empresa.' };
    }

    const nextMachines = currentConfig.machines.filter((m) => m.id !== machineId);
    return get().persistCompanyRemoteConfigPatch(
      {
        ...currentConfig,
        machines: nextMachines,
      },
      `Computador "${target.name}" removido do grupo da empresa.`
    );
  },

  importBulkCompanyMachines: async (rawText, options = {}) => {
    const tenantId = getActiveRemoteTenantId();
    if (!tenantId) {
      return {
        ok: false,
        importedCount: 0,
        totalCount: 0,
        skippedCount: 0,
        errors: [],
        error: 'Empresa ativa não identificada.',
      };
    }

    const parsed = parseBulkRemoteMachinesInput(rawText, {
      tenantId,
      defaultGroupName: options.defaultGroupName,
    });

    if (parsed.machines.length === 0) {
      return {
        ok: false,
        importedCount: 0,
        totalCount: get().companyRemoteConfig.machines.length,
        skippedCount: parsed.skippedCount,
        errors: parsed.errors,
        error:
          'Nenhum computador válido com ID RustDesk foi encontrado no texto informado. Verifique o formato (ex: Caixa 01 | 123 456 789 | PDV).',
      };
    }

    const currentConfig = get().companyRemoteConfig;
    const mergedMachines = mergeCompanyRemoteMachines(currentConfig.machines, parsed.machines, {
      tenantId,
      mode: options.mode === 'replace' ? 'replace' : 'merge',
    });

    const saveRes = await get().persistCompanyRemoteConfigPatch(
      {
        ...currentConfig,
        groupLabel: options.groupLabel?.trim() || currentConfig.groupLabel,
        machines: mergedMachines,
      },
      `Automação concluída: ${parsed.machines.length} ${
        parsed.machines.length === 1 ? 'computador processado' : 'computadores processados'
      } no grupo exclusivo da empresa!`
    );

    return {
      ok: saveRes.ok,
      importedCount: parsed.machines.length,
      totalCount: mergedMachines.length,
      skippedCount: parsed.skippedCount,
      errors: parsed.errors,
      error: saveRes.error,
    };
  },

  toggleFavoriteCompanyMachine: async (machineId) => {
    const tenantId = getActiveRemoteTenantId();
    if (!tenantId) return;
    const currentConfig = get().companyRemoteConfig;
    const target = currentConfig.machines.find((m) => m.id === machineId);
    if (!target) return;

    const nextFav = !target.isFavorite;
    const localFavs = readScopedLocalMap<boolean>(SCOPED_FAVORITES_PREFIX, tenantId);
    localFavs[target.rustdeskId] = nextFav;
    writeScopedLocalMap(SCOPED_FAVORITES_PREFIX, tenantId, localFavs);

    const nextMachines = currentConfig.machines.map((m) =>
      m.id === machineId ? { ...m, isFavorite: nextFav } : m
    );
    set({
      companyRemoteConfig: {
        ...currentConfig,
        machines: nextMachines,
      },
    });

    // Se o usuário atual for gestor/admin, persiste também no banco silenciosamente
    const operator = readCurrentOperatorIdentity();
    if (
      canManageCompanyRemoteMachines({
        userEmail: operator.email,
        userRole: operator.role,
        isSuperAdmin: operator.isSuperAdmin,
        allowCompanyAdminManage: currentConfig.relay.allowCompanyAdminManage,
      })
    ) {
      const currentTenantInfo = useChatStore.getState().tenantInfo;
      const currentSettings =
        normalizeRemoteTenantId(currentTenantInfo?.id) === tenantId
          ? currentTenantInfo?.settings || {}
          : {};
      persistCompanySettingsPatch(
        tenantId,
        {
          remote_machines_config: {
            ...currentConfig,
            machines: nextMachines,
          },
        },
        currentSettings
      ).catch(() => null);
    }
  },

  updateCompanyGroupGovernance: async (input) => {
    const currentConfig = get().companyRemoteConfig;
    const nextRelay = normalizeCompanyRelayConfig({
      ...currentConfig.relay,
      ...(input.relay || {}),
    });
    const nextGroupLabel =
      input.groupLabel !== undefined
        ? String(input.groupLabel).trim() || currentConfig.groupLabel
        : currentConfig.groupLabel;

    return get().persistCompanyRemoteConfigPatch(
      {
        ...currentConfig,
        groupLabel: nextGroupLabel,
        relay: nextRelay,
      },
      'Configurações do grupo RustDesk da empresa salvas com sucesso!'
    );
  },

  recordMachineConnectionLaunch: (machineId) => {
    const tenantId = getActiveRemoteTenantId();
    if (!tenantId) return;

    const currentConfig = get().companyRemoteConfig;
    const target = currentConfig.machines.find((m) => m.id === machineId);
    if (!target || normalizeRemoteTenantId(target.tenantId) !== tenantId) return;

    const operator = readCurrentOperatorIdentity();
    const nowIso = new Date().toISOString();

    const localLaunches = readScopedLocalMap<{ at: string; by: string }>(
      SCOPED_LAST_LAUNCH_PREFIX,
      tenantId
    );
    localLaunches[target.rustdeskId] = {
      at: nowIso,
      by: operator.name || operator.email || 'Operador',
    };
    writeScopedLocalMap(SCOPED_LAST_LAUNCH_PREFIX, tenantId, localLaunches);

    const nextMachines = currentConfig.machines.map((m) =>
      m.id === machineId
        ? {
            ...m,
            lastConnectedAt: nowIso,
            lastConnectedBy: operator.name || operator.email || 'Operador',
          }
        : m
    );

    set({
      companyRemoteConfig: {
        ...currentConfig,
        machines: nextMachines,
      },
    });

    get().showToast(
      `Iniciando RustDesk para "${target.name}" (ID: ${formatRustDeskId(target.rustdeskId)})...`,
      'info'
    );
  },
}));

/**
 * Hook principal para consumo nos componentes do ChatBoot (MainLayout, ChatDashboard, MainSidebar, XPointRemoteSidePanel).
 */
export function useXPointRemoteBridge() {
  const tenantInfo = useChatStore((s) => s.tenantInfo);
  const activeTenantIdFromChat = normalizeRemoteTenantId(tenantInfo?.id) || getActiveRemoteTenantId();
  const isRemoteAccessEnabled = isRemoteAccessEnabledForCompany(tenantInfo);

  useEffect(() => {
    const storeState = useXPointRemoteStore.getState();
    if (storeState.activeTenantId !== activeTenantIdFromChat) {
      storeState.resetForTenantChange(activeTenantIdFromChat);
    }

    if (isRemoteAccessEnabled && tenantInfo && normalizeRemoteTenantId(tenantInfo.id) === activeTenantIdFromChat) {
      storeState.hydrateFromTenantObject(tenantInfo, activeTenantIdFromChat);
      if (storeState.lastSyncedTenantId !== activeTenantIdFromChat) {
        storeState.syncCompanyMachinesFromSupabase(false);
      }
    } else if (!isRemoteAccessEnabled && (storeState.isOpen || storeState.hasMountedOnce)) {
      useXPointRemoteStore.setState({ isOpen: false, hasMountedOnce: false });
    }
  }, [activeTenantIdFromChat, isRemoteAccessEnabled, tenantInfo]);

  const isOpen = useXPointRemoteStore((s) => s.isOpen);
  const hasMountedOnce = useXPointRemoteStore((s) => s.hasMountedOnce);
  const widthMode = useXPointRemoteStore((s) => s.widthMode);
  const customWidthPx = useXPointRemoteStore((s) => s.customWidthPx);
  const activeContext = useXPointRemoteStore((s) => s.activeContext);
  const resolvedByCnpj = useXPointRemoteStore((s) => s.resolvedByCnpj);
  const currentActiveSession = useXPointRemoteStore((s) => s.currentActiveSession);
  const toast = useXPointRemoteStore((s) => s.toast);

  const companyRemoteConfig = useXPointRemoteStore((s) => s.companyRemoteConfig);
  const isLoadingMachines = useXPointRemoteStore((s) => s.isLoadingMachines);
  const isSavingMachines = useXPointRemoteStore((s) => s.isSavingMachines);

  const openDrawer = useXPointRemoteStore((s) => s.openDrawer);
  const closeDrawer = useXPointRemoteStore((s) => s.closeDrawer);
  const toggleDrawer = useXPointRemoteStore((s) => s.toggleDrawer);
  const resetForTenantChange = useXPointRemoteStore((s) => s.resetForTenantChange);
  const setWidthMode = useXPointRemoteStore((s) => s.setWidthMode);
  const setCustomWidthPx = useXPointRemoteStore((s) => s.setCustomWidthPx);
  const setActiveContext = useXPointRemoteStore((s) => s.setActiveContext);
  const clearToast = useXPointRemoteStore((s) => s.clearToast);
  const showToast = useXPointRemoteStore((s) => s.showToast);

  const syncCompanyMachinesFromSupabase = useXPointRemoteStore((s) => s.syncCompanyMachinesFromSupabase);
  const upsertCompanyMachine = useXPointRemoteStore((s) => s.upsertCompanyMachine);
  const deleteCompanyMachine = useXPointRemoteStore((s) => s.deleteCompanyMachine);
  const importBulkCompanyMachines = useXPointRemoteStore((s) => s.importBulkCompanyMachines);
  const toggleFavoriteCompanyMachine = useXPointRemoteStore((s) => s.toggleFavoriteCompanyMachine);
  const updateCompanyGroupGovernance = useXPointRemoteStore((s) => s.updateCompanyGroupGovernance);
  const recordMachineConnectionLaunch = useXPointRemoteStore((s) => s.recordMachineConnectionLaunch);

  const scopedMachines = useMemo(() => {
    if (!isRemoteAccessEnabled || !activeTenantIdFromChat) return [];
    if (normalizeRemoteTenantId(companyRemoteConfig.tenantId) !== activeTenantIdFromChat) return [];
    return companyRemoteConfig.machines.filter(
      (m) => normalizeRemoteTenantId(m.tenantId) === activeTenantIdFromChat
    );
  }, [isRemoteAccessEnabled, activeTenantIdFromChat, companyRemoteConfig]);

  const canManageMachines = useMemo(() => {
    if (!isRemoteAccessEnabled) return false;
    const operator = readCurrentOperatorIdentity();
    return canManageCompanyRemoteMachines({
      userEmail: operator.email,
      userRole: operator.role,
      isSuperAdmin: operator.isSuperAdmin,
      allowCompanyAdminManage: companyRemoteConfig.relay.allowCompanyAdminManage,
    });
  }, [isRemoteAccessEnabled, companyRemoteConfig.relay.allowCompanyAdminManage]);

  const togglePanel = useCallback((ctx?: Partial<ActiveContactRemoteContext>) => {
    if (!isCurrentTenantRemoteAccessEnabled()) {
      useXPointRemoteStore.setState({ isOpen: false, hasMountedOnce: false });
      return;
    }
    if (ctx) {
      useXPointRemoteStore.getState().setActiveContext({
        ...createEmptyRemoteContext(getActiveRemoteTenantId()),
        ...ctx,
      });
    }
    useXPointRemoteStore.getState().toggleDrawer();
  }, []);

  const buildMachineLaunchUri = useCallback(
    (machine: CompanyRemoteMachine, action: 'connect' | 'file-transfer' = 'connect') =>
      buildRustDeskLaunchUri(machine, companyRemoteConfig.relay, {
        action,
        alias: `${machine.name} (${tenantInfo?.name || 'Empresa'})`,
      }),
    [companyRemoteConfig.relay, tenantInfo?.name]
  );

  const launchMachineViaRustDesk = useCallback(
    (machine: CompanyRemoteMachine, action: 'connect' | 'file-transfer' = 'connect') => {
      if (!machine || normalizeRemoteTenantId(machine.tenantId) !== activeTenantIdFromChat) {
        showToast('Acesso bloqueado: computador não pertence à empresa ativa.', 'error');
        return;
      }
      const uri = buildMachineLaunchUri(machine, action);
      if (!uri) {
        showToast('ID RustDesk inválido para iniciar a conexão.', 'error');
        return;
      }
      recordMachineConnectionLaunch(machine.id);
      triggerRustDeskProtocolUri(uri);
    },
    [activeTenantIdFromChat, buildMachineLaunchUri, recordMachineConnectionLaunch, showToast]
  );

  return {
    isRemoteAccessEnabled,
    isOpen: isRemoteAccessEnabled ? isOpen : false,
    hasMountedOnce: isRemoteAccessEnabled ? hasMountedOnce : false,
    widthMode,
    customWidthPx,
    activeContext,
    activeResolvedInfo: null as XPointRemoteResolvedInfo | null,
    resolvedByCnpj: isRemoteAccessEnabled ? resolvedByCnpj : {},
    activeContactSession: isRemoteAccessEnabled ? currentActiveSession : null,
    currentActiveSession: isRemoteAccessEnabled ? currentActiveSession : null,
    toast: isRemoteAccessEnabled ? toast : null,

    // Novo Hub de Máquinas Exclusivas da Empresa Logada (RustDesk)
    activeTenantId: activeTenantIdFromChat,
    activeCompanyName: tenantInfo?.name || 'Empresa Atual',
    companyRemoteConfig,
    companyMachines: scopedMachines,
    canManageMachines,
    isLoadingMachines,
    isSavingMachines,
    buildMachineLaunchUri,
    launchMachineViaRustDesk,

    openDrawer,
    closeDrawer,
    toggleDrawer,
    togglePanel,
    resetForTenantChange,
    setWidthMode,
    setCustomWidthPx,
    setActiveContext,
    clearToast,
    showToast,
    syncCompanyMachinesFromSupabase,
    upsertCompanyMachine,
    deleteCompanyMachine,
    importBulkCompanyMachines,
    toggleFavoriteCompanyMachine,
    updateCompanyGroupGovernance,
    recordMachineConnectionLaunch,
  };
}
