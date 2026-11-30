// Transport readiness and WhatsApp authentication are different signals.
export function isTransportOpen(sock) {
    const ws = sock?.ws;
    if (!ws || ws.isClosed || ws.isClosing || ws.isConnecting) return false;
    if (ws.socket && ws.socket.readyState !== 1) return false;
    return ws.isOpen === true || ws.socket?.readyState === 1;
}

export function hasPairedCreds(creds, user = null) {
    if (user?.id && !(creds?.pairingCode && !creds?.registered && creds?.me?.name === '~')) {
        return true;
    }
    const meId = user?.id || creds?.me?.id || creds?.me?.jid;
    if (!meId) return false;
    // During Baileys 8-digit pairing code flow, requestPairingCode writes a provisional
    // creds.me={id,name:'~'} + creds.pairingCode BEFORE the phone actually links.
    const isProvisionalPairingPlaceholder =
        !creds?.registered &&
        !creds?.account &&
        !creds?.me?.lid &&
        !(Array.isArray(creds?.signalIdentities) && creds.signalIdentities.length > 0) &&
        (Boolean(creds?.pairingCode) || creds?.me?.name === '~');
    if (isProvisionalPairingPlaceholder) {
        return false;
    }
    return Boolean(String(meId).length > 5 || String(meId).includes('@s.whatsapp.net'));
}

export function getSessionSocket(sessions, instanceId, requireAuthenticated = false) {
    const sock = sessions.get(instanceId)?.sock;
    if (!sock) return null;
    if (sock.ws?.isClosing || sock.ws?.isClosed) return null;
    if (requireAuthenticated) {
        if (!hasPairedCreds(sock.authState?.creds, sock.user) || !isTransportOpen(sock)) return null;
    }
    // A status read must retain ownership until the close listener handles 515.
    return sock;
}
import { getConnectionDiagnostics } from './connection-lifecycle.js';


export function sessionConnectionDiagnostics(manager, instanceId) {
    const sock = manager.sessions.get(instanceId)?.sock;
    const wsOpen = isTransportOpen(sock);
    const hasIdentity = hasPairedCreds(sock?.authState?.creds, sock?.user);
    const authenticated = wsOpen && hasIdentity && manager.authenticatedSessions.has(instanceId) && !manager.pairingPendingSync.has(instanceId) && getConnectionDiagnostics(instanceId).phase === 'connected';
    return getConnectionDiagnostics(instanceId, { wsOpen, authenticated, hasIdentity });
}
