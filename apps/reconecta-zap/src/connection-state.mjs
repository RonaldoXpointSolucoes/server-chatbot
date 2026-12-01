export function connectionView(data = {}) {
  const d = data.diagnostic || {};
  const status = data.status || data.sessionStatus || 'disconnected';
  const connected = data.is_authenticated === true || d.authenticated === true || (d.authenticated !== false && ['connected','connected_local','open'].includes(status));
  const terminal = !connected && ['error','expired'].includes(d.phase);
  const authenticating = !connected && !terminal && (d.handshakeProtected || ['authenticating','reconnecting'].includes(d.phase) || (!d.phase && (data.pairingSuccess || data.syncingKeys || data.scanningDetected || data.pairing_code === 'CONNECTED_PENDING_SYNC')));
  const qr = !connected && !authenticating && !terminal && (!d.phase || d.phase === 'qr_ready') ? data.qrBase64 || data.qr_base64 || data.base64 || data.qrCode || data.qr_code || null : null;
  return {
    status: connected ? 'connected' : authenticating ? 'connecting' : status,
    step: connected ? 4 : authenticating ? 3 : qr ? 2 : 1,
    message: d.message || (connected ? 'WhatsApp conectado e autenticado.' : authenticating ? 'Celular identificado. Aguarde a autenticação; não gere outro QR.' : qr ? 'QR ativo. Leia pelo WhatsApp no celular.' : 'Aguardando resposta do servidor WhatsApp.'),
    qr, connected, authenticating, terminal,
    expiresAt: d.qrExpiresAt || null,
    diagnostic: d,
    // A refresh reads status. It never erases credentials or restarts a socket.
    canStart: !connected && !authenticating && (d.retryAllowed === true || (!d.phase && !qr))
  };
}

export function qrSeconds(expiresAt, now = Date.now()) {
  return expiresAt ? Math.max(0, Math.ceil((Date.parse(expiresAt)-now)/1000)) : 0;
}

export async function readEngineResponse(response) {
  let json;
  try { json = await response.json(); }
  catch {
    const error = new Error(response.ok ? 'O servidor Node devolveu uma resposta inválida. A sessão foi preservada.' : `Servidor Node indisponível (HTTP ${response.status}). A sessão foi preservada; aguarde e atualize o status.`);
    error.status = response.status;
    throw error;
  }
  const data = json?.data || json;
  if (!response.ok) {
    const error = new Error(data?.error || data?.message || `Servidor respondeu HTTP ${response.status}.`);
    error.status = response.status;
    throw error;
  }
  return data;
}

/**
 * Formats an instance UUID for compact pill display while keeping full value on copy.
 */
export function formatInstanceIdPreview(instanceId = '') {
  if (!instanceId || instanceId.length <= 16) return instanceId;
  return `${instanceId.slice(0, 8)}...${instanceId.slice(-4)}`;
}

/**
 * Formats an API key for masked or revealed display in credential cards.
 */
export function formatApiKeyPreview(apiKey = '', revealed = false) {
  if (!apiKey) return '';
  if (revealed) return apiKey;
  if (apiKey.length <= 10) return '••••••••';
  return `${apiKey.slice(0, 8)}...`;
}

/**
 * Copies plain text to clipboard with a DOM fallback for restricted webviews.
 */
export async function copyTextValue(value) {
  if (!value) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback when clipboard permissions are restricted.
  }
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  try {
    return document.execCommand('copy');
  } finally {
    document.body.removeChild(textarea);
  }
}
