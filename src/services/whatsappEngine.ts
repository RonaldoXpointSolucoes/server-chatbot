import { supabase } from './supabase';
import { getCurrentEnvironment, ENVIRONMENTS } from './environmentService';
import { generateClientMessageId } from '../utils/mediaUploadResilience.mjs';
import { buildEngineAuthHeaders } from '../utils/engineAuthHeaders';

export { generateClientMessageId };

const ALPHA_OWNED_INSTANCES = new Set([
  'cc4efe36-f391-4b3d-a24c-ddcd8a293cf6', // FoodNext
  '5c78d358-d449-41c4-b396-a04ab20a39e4' // Ronaldo-Web
]);

export const getInstanceApiUrl = (instanceId?: string): string => {
  if (instanceId && ALPHA_OWNED_INSTANCES.has(instanceId)) {
    return ENVIRONMENTS.alpha.url || 'https://wh1ss8sy848ufj6zh8t492y7.69.62.92.212.sslip.io';
  }
  return getCurrentEnvironment().url;
};

export const getInstanceFallbackApiUrl = (instanceId?: string): string | null => {
  const primary = getInstanceApiUrl(instanceId);
  const prodUrl =
    ENVIRONMENTS.production.url || 'https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io';
  const alphaUrl =
    ENVIRONMENTS.alpha.url || 'https://wh1ss8sy848ufj6zh8t492y7.69.62.92.212.sslip.io';
  if (primary === alphaUrl) return prodUrl;
  return null;
};

export const getApiUrl = () => {
  return getCurrentEnvironment().url;
};

export const API_URL = getApiUrl();

async function buildInstanceHeaders(
  tenantId: string,
  apiKey?: string,
  includeContentType = true
): Promise<Record<string, string>> {
  const effectiveKey =
    !apiKey || apiKey === 'INTERNAL_KEY'
      ? (import.meta as any)?.env?.VITE_EVOLUTION_GLOBAL_API_KEY ||
        '356c087d9-4073-4ceb-986a-09083992518c'
      : apiKey;
  return buildEngineAuthHeaders(tenantId, {
    includeContentType,
    explicitApiKey: effectiveKey,
    extraHeaders: { apikey: effectiveKey }
  });
}

export const createInstance = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  forceNew = false,
  forceReset = false
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  if (!apiUrl) throw new Error('URL do motor Antigravity não definida (.env)');

  const shouldForceNew = Boolean(forceNew || forceReset);
  const url = `${apiUrl}/api/v1/instances/${instanceId}/connect${shouldForceNew ? '?force_new=true' : ''}`;
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      forceNew: shouldForceNew,
      resetSession: shouldForceNew,
      forceReset: Boolean(forceReset)
    })
  });

  if (!res.ok) {
    let errMsg = 'Falha ao acionar a ignição do motor do Whatsapp.';
    try {
      const errJson = await res.json();
      if (errJson?.error) errMsg = errJson.error;
    } catch {}
    throw new Error(errMsg);
  }
  return res.json();
};

export interface MessageSendDiagnostic {
  code:
    | 'TIMEOUT'
    | 'NETWORK_ERROR'
    | 'INSTANCE_DISCONNECTED'
    | 'SERVER_ERROR'
    | 'GATEWAY_ERROR'
    | 'UNKNOWN';
  reason: string;
  durationMs: number;
  status?: number;
  url: string;
  instanceId: string;
  targetNumber: string;
  timestamp: string;
  clientMessageId?: string;
}

export class EngineMessageError extends Error {
  diagnostic: MessageSendDiagnostic;

  constructor(message: string, diagnostic: MessageSendDiagnostic) {
    super(message);
    this.name = 'EngineMessageError';
    this.diagnostic = diagnostic;
  }
}

export const sendNativeMessage = async (
  tenantId: string,
  instanceId: string,
  number: string,
  text: string,
  apiKey: string,
  timeoutMs = 25000,
  meta?: { operatorName?: string; operatorId?: string; clientMessageId?: string; isRetry?: boolean }
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const startTime = Date.now();
  const targetUrl = `${apiUrl}/api/v1/instances/${instanceId}/invoke`;
  const fallbackUrl = getInstanceFallbackApiUrl(instanceId);
  const clientMessageId = meta?.clientMessageId || generateClientMessageId();
  const effectiveMeta = { ...(meta || {}), clientMessageId };
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);

  let res: Response;
  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    res = await fetch(targetUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ method: 'sendMessage', args: [number, { text }], meta: effectiveMeta }),
      signal: controller.signal
    });
  } catch (fetchErr: any) {
    clearTimeout(timeoutTimer);
    const durationMs = Date.now() - startTime;
    const isTimeout = fetchErr?.name === 'AbortError' || fetchErr?.name === 'TimeoutError';
    // Nunca dispara segundo POST ao fallbackUrl em caso de TIMEOUT (o servidor primário já pode estar enviando a mensagem em voo)
    if (fallbackUrl && !isTimeout) {
      try {
        const fbRes = await fetch(`${fallbackUrl}/api/v1/instances/${instanceId}/invoke`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            method: 'sendMessage',
            args: [number, { text }],
            meta: effectiveMeta
          })
        });
        if (fbRes.ok) {
          return await fbRes.json();
        }
      } catch {
        // segue erro original
      }
    }

    const diagnostic: MessageSendDiagnostic = {
      code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
      reason: isTimeout
        ? `Tempo limite esgotado (${timeoutMs / 1000}s). O servidor Baileys demorou para responder à requisição.`
        : `Falha de conexão com a VPS/Gateway (${fetchErr?.message || 'Failed to fetch'}). Verifique a conexão de rede ou status do servidor.`,
      durationMs,
      url: targetUrl,
      instanceId,
      targetNumber: number,
      timestamp: new Date().toISOString(),
      clientMessageId
    };

    throw new EngineMessageError(
      isTimeout
        ? `Tempo limite excedido (${timeoutMs / 1000}s) ao comunicar com o servidor.`
        : `Falha de rede ao conectar com o servidor WhatsApp: ${fetchErr?.message || 'Falha de conexão'}`,
      diagnostic
    );
  } finally {
    clearTimeout(timeoutTimer);
  }

  const durationMs = Date.now() - startTime;
  let resJson: any = {};
  try {
    resJson = await res.json();
  } catch {
    resJson = {};
  }

  if (!res.ok || resJson.ok === false) {
    const isDisconnected =
      resJson.code === 'INSTANCE_DISCONNECTED' ||
      (res.status === 400 &&
        typeof resJson.error === 'string' &&
        resJson.error.includes('desconectada'));
    let errorDetail = resJson.error || resJson.message || `Status HTTP ${res.status}`;
    if (errorDetail && typeof errorDetail === 'object') {
      errorDetail = errorDetail.message || errorDetail.error || JSON.stringify(errorDetail);
    }

    const diagnostic: MessageSendDiagnostic = {
      code: isDisconnected
        ? 'INSTANCE_DISCONNECTED'
        : res.status >= 500
          ? 'SERVER_ERROR'
          : 'GATEWAY_ERROR',
      reason: isDisconnected
        ? 'A instância do WhatsApp está desconectada ou requer novo pareamento QR Code.'
        : `Servidor retornou erro: ${errorDetail}`,
      durationMs,
      status: res.status,
      url: targetUrl,
      instanceId,
      targetNumber: number,
      timestamp: new Date().toISOString(),
      clientMessageId
    };

    throw new EngineMessageError(
      isDisconnected
        ? typeof resJson.error === 'string'
          ? resJson.error
          : 'A instância do WhatsApp está desconectada. Clique em Conectar para gerar um novo QR Code.'
        : `Falha ao injetar mensagem nativa: ${errorDetail}`,
      diagnostic
    );
  }

  return resJson;
};

export const sendTextMessage = sendNativeMessage;

export const editNativeMessage = async (
  tenantId: string,
  instanceId: string,
  number: string,
  newText: string,
  messageKey: any,
  apiKey: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/invoke`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      method: 'sendMessage',
      args: [number, { text: newText, edit: messageKey }]
    })
  });

  let resJson: any;
  try {
    resJson = await res.json();
  } catch {
    resJson = {};
  }

  if (!res.ok || resJson.ok === false) {
    let errorDetail = resJson.error || resJson.message || `Status: ${res.status}`;
    if (errorDetail && typeof errorDetail === 'object') {
      errorDetail = errorDetail.message || errorDetail.error || JSON.stringify(errorDetail);
    }
    throw new Error(`Falha ao editar mensagem nativa: ${errorDetail}`);
  }

  return resJson;
};

export const deleteNativeMessage = async (
  tenantId: string,
  instanceId: string,
  number: string,
  messageKey: any,
  apiKey: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/invoke`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ method: 'sendMessage', args: [number, { delete: messageKey }] })
  });

  let resJson: any;
  try {
    resJson = await res.json();
  } catch {
    resJson = {};
  }

  if (!res.ok || resJson.ok === false) {
    let errorDetail = resJson.error || resJson.message || `Status: ${res.status}`;
    if (errorDetail && typeof errorDetail === 'object') {
      errorDetail = errorDetail.message || errorDetail.error || JSON.stringify(errorDetail);
    }
    throw new Error(`Falha ao apagar mensagem nativa: ${errorDetail}`);
  }

  return resJson;
};

export const logoutEngine = async (tenantId: string, instanceId: string, apiKey: string) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, false);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/disconnect`, {
    method: 'POST',
    headers
  });
  if (!res.ok) throw new Error('Falha no logout nativo');
  return res.json();
};

export const reconnectEngine = async (tenantId: string, instanceId: string, apiKey: string) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, false);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/connect`, {
    method: 'POST',
    headers
  });
  if (!res.ok) throw new Error('Falha no reconnect nativo');
  return res.json();
};

export const fetchEngineStatus = async (tenantId: string, instanceId: string, apiKey: string) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, false);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/status`, {
    headers
  });
  if (!res.ok) throw new Error('Falha ao checar status');
  return res.json();
};

export const syncEngineContacts = async (tenantId: string, instanceId: string, apiKey: string) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/invoke`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ method: 'syncContacts', args: [] })
  });
  if (!res.ok) throw new Error('Falha no sync');
  return res.json();
};

export const clearEngineStore = async (tenantId: string, instanceId: string, apiKey: string) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/invoke`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ method: 'clearStore', args: [] })
  });
  if (!res.ok) throw new Error('Falha no limpar store');
  return res.json();
};

export const forceEnginePresence = async (tenantId: string, instanceId: string, apiKey: string) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/invoke`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ method: 'sendPresenceUpdate', args: ['available'] })
  });
  if (!res.ok) throw new Error('Falha na presenca');
  return res.json();
};

export const fetchEngineGroups = async (tenantId: string, instanceId: string, apiKey: string) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, false);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/groups`, {
    method: 'GET',
    headers
  });
  if (!res.ok) throw new Error('Falha ao buscar grupos');
  return res.json();
};

export const fetchEngineGroupMetadata = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  groupId: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, false);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/groups/${groupId}`, {
    method: 'GET',
    headers
  });
  if (!res.ok) throw new Error('Falha ao buscar metadados do grupo');
  return res.json();
};

export const createEngineGroup = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  subject: string,
  participants: string[]
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/groups`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ subject, participants })
  });
  if (!res.ok) throw new Error('Falha ao criar grupo');
  return res.json();
};

export const updateEngineGroupSubject = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  groupId: string,
  subject: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/groups/${groupId}/subject`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ subject })
  });
  if (!res.ok) throw new Error('Falha ao atualizar nome do grupo');
  return res.json();
};

export const updateEngineGroupDescription = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  groupId: string,
  description: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(
    `${apiUrl}/api/v1/instances/${instanceId}/groups/${groupId}/description`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({ description })
    }
  );
  if (!res.ok) throw new Error('Falha ao atualizar descrição do grupo');
  return res.json();
};

export const updateEngineGroupSettings = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  groupId: string,
  setting: 'announcement' | 'not_announcement' | 'locked' | 'unlocked'
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/groups/${groupId}/settings`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ setting })
  });
  if (!res.ok) throw new Error('Falha ao atualizar configurações do grupo');
  return res.json();
};

export const updateEngineGroupParticipants = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  groupId: string,
  participants: string[],
  action: 'add' | 'remove' | 'promote' | 'demote'
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(
    `${apiUrl}/api/v1/instances/${instanceId}/groups/${groupId}/participants`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ participants, action })
    }
  );
  if (!res.ok) throw new Error(`Falha na ação ${action} para os participantes do grupo`);
  return res.json();
};

export const leaveEngineGroup = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  groupId: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, false);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/groups/${groupId}/leave`, {
    method: 'DELETE',
    headers
  });
  if (!res.ok) throw new Error('Falha ao sair do grupo');
  return res.json();
};

export const getEngineGroupInviteCode = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  groupId: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, false);
  const res = await fetch(
    `${apiUrl}/api/v1/instances/${instanceId}/groups/${groupId}/invite-code`,
    {
      method: 'GET',
      headers
    }
  );
  if (!res.ok) throw new Error('Falha ao obter código de convite do grupo');
  return res.json();
};

export const revokeEngineGroupInvite = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  groupId: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, false);
  const res = await fetch(
    `${apiUrl}/api/v1/instances/${instanceId}/groups/${groupId}/revoke-invite`,
    {
      method: 'POST',
      headers
    }
  );
  if (!res.ok) throw new Error('Falha ao revogar código de convite do grupo');
  return res.json();
};

export const acceptEngineGroupInvite = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  code: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, false);
  const res = await fetch(
    `${apiUrl}/api/v1/instances/${instanceId}/groups/accept-invite/${code}`,
    {
      method: 'POST',
      headers
    }
  );
  if (!res.ok) throw new Error('Falha ao aceitar convite do grupo');
  return res.json();
};

export const fetchEngineGroupProfilePicture = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  groupId: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, false);
  const res = await fetch(
    `${apiUrl}/api/v1/instances/${instanceId}/groups/${groupId}/profile-picture`,
    {
      method: 'GET',
      headers
    }
  );
  if (!res.ok) throw new Error('Falha ao obter foto do grupo');
  return res.json();
};

export const updateEngineGroupProfilePicture = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  groupId: string,
  url: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(
    `${apiUrl}/api/v1/instances/${instanceId}/groups/${groupId}/profile-picture`,
    {
      method: 'PUT',
      headers,
      body: JSON.stringify({ url })
    }
  );
  if (!res.ok) throw new Error('Falha ao atualizar foto do grupo');
  return res.json();
};

export const toggleEngineGroupEphemeral = async (
  tenantId: string,
  instanceId: string,
  apiKey: string,
  groupId: string,
  ephemeralExpiration: number
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/groups/${groupId}/ephemeral`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ ephemeralExpiration })
  });
  if (!res.ok) throw new Error('Falha ao configurar mensagens temporárias');
  return res.json();
};

export const sendEnginePresenceUpdate = async (
  tenantId: string,
  instanceId: string,
  jid: string,
  presence: 'composing' | 'recording' | 'paused' | 'available' | 'unavailable',
  apiKey: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  if (!apiUrl) return { ok: false, error: 'URL do motor Antigravity não definida (.env)' };
  try {
    const headers = await buildInstanceHeaders(tenantId, apiKey, true);
    const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/invoke`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ method: 'sendPresenceUpdate', args: [presence, jid] })
    });

    let resJson: any;
    try {
      resJson = await res.json();
    } catch {
      resJson = { ok: false };
    }
    return resJson;
  } catch (err: any) {
    return { ok: false, error: err?.message };
  }
};

export const sendContactMessage = async (
  tenantId: string,
  instanceId: string,
  number: string,
  contactName: string,
  contactPhone: string,
  apiKey: string
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  if (!apiUrl) throw new Error('URL do motor Antigravity não definida (.env)');
  const cleanPhone = contactPhone.replace(/\D/g, '');
  const vcard =
    'BEGIN:VCARD\n' +
    'VERSION:3.0\n' +
    `N:;${contactName};;;\n` +
    `FN:${contactName}\n` +
    `TEL;type=CELL;type=VOICE;waid=${cleanPhone}:${cleanPhone}\n` +
    'END:VCARD';

  const payload = {
    contacts: {
      displayName: contactName,
      contacts: [{ vcard }]
    }
  };

  const headers = await buildInstanceHeaders(tenantId, apiKey, true);
  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/invoke`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ method: 'sendMessage', args: [number, payload] })
  });

  let resJson: any;
  try {
    resJson = await res.json();
  } catch {
    resJson = {};
  }

  if (!res.ok || resJson.ok === false) {
    let errorDetail = resJson.error || resJson.message || `Status: ${res.status}`;
    if (errorDetail && typeof errorDetail === 'object') {
      errorDetail = errorDetail.message || errorDetail.error || JSON.stringify(errorDetail);
    }
    throw new Error(`Falha ao compartilhar contato: ${errorDetail}`);
  }

  return resJson;
};

export const migrateInstanceHistory = async (oldInstanceId: string, newInstanceId: string) => {
  if (!oldInstanceId || !newInstanceId || oldInstanceId === newInstanceId) return;

  console.log(
    `[migrateInstanceHistory] Migrando histórico da instância ${oldInstanceId} -> ${newInstanceId}...`
  );

  // 1. Atualizar conversas
  const { error: convErr } = await supabase
    .from('conversations')
    .update({ instance_id: newInstanceId })
    .eq('instance_id', oldInstanceId);
  if (convErr) console.error('[migrateInstanceHistory] Erro ao atualizar conversas:', convErr);

  // 2. Atualizar contatos
  const { error: contactErr } = await supabase
    .from('contacts')
    .update({ instance_id: newInstanceId })
    .eq('instance_id', oldInstanceId);
  if (contactErr) console.error('[migrateInstanceHistory] Erro ao atualizar contatos:', contactErr);

  // 3. Atualizar mensagens
  const { error: msgErr } = await supabase
    .from('messages')
    .update({ instance_id: newInstanceId })
    .eq('instance_id', oldInstanceId);
  if (msgErr) console.error('[migrateInstanceHistory] Erro ao atualizar mensagens:', msgErr);

  // 4. Atualizar tickets
  const { error: ticketErr } = await supabase
    .from('tickets')
    .update({ instance_id: newInstanceId })
    .eq('instance_id', oldInstanceId);
  if (ticketErr) console.error('[migrateInstanceHistory] Erro ao atualizar tickets:', ticketErr);

  // 5. Atualizar empresas (evolution_api_instance) caso estivesse apontando para a antiga
  const { error: companyErr } = await supabase
    .from('companies')
    .update({ evolution_api_instance: newInstanceId })
    .eq('evolution_api_instance', oldInstanceId);
  if (companyErr) console.error('[migrateInstanceHistory] Erro ao atualizar empresa:', companyErr);

  console.log(
    `[migrateInstanceHistory] Sucesso na migração de ${oldInstanceId} para ${newInstanceId}.`
  );
};

/**
 * Invoca qualquer macro ou método avançado da Baileys no motor da instância.
 */
export const invokeBaileysAction = async (
  tenantId: string,
  instanceId: string,
  method: string,
  payloadOrArgs: any = {},
  apiKey: string = '356c087d9-4073-4ceb-986a-09083992518c'
) => {
  const apiUrl = getInstanceApiUrl(instanceId);
  if (!apiUrl) throw new Error('URL do motor Antigravity não definida (.env)');
  const args = Array.isArray(payloadOrArgs) ? payloadOrArgs : [payloadOrArgs];
  const headers = await buildInstanceHeaders(tenantId, apiKey, true);

  const res = await fetch(`${apiUrl}/api/v1/instances/${instanceId}/invoke`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ method, args })
  });

  let resJson: any = {};
  try {
    resJson = await res.json();
  } catch {
    resJson = { ok: false, error: `HTTP ${res.status}` };
  }

  return resJson;
};
