export const MESSAGE_STATUS_PRIORITY = Object.freeze({
  pending: 1,
  sending: 1,
  error: 2,
  failed: 2,
  sent: 2,
  server_ack: 2,
  delivered: 3,
  delivery_ack: 3,
  read: 4,
  played: 4
});

/**
 * Normalizes UI/DB message status strings consistently.
 * Maps 'failed'/'error' (any case) to 'error', and 'sending'/'pending' to 'pending'.
 */
export function normalizeMessageStatus(status) {
  if (typeof status !== 'string') return '';
  const raw = status.trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'error' || raw === 'failed') return 'error';
  if (raw === 'pending' || raw === 'sending') return 'pending';
  return raw;
}

/**
 * Resolves numeric delivery precedence for a UI/DB message status string.
 */
export function resolveMessageStatusPriority(status) {
  const normalized = normalizeMessageStatus(status);
  if (!normalized) return 0;
  return Object.hasOwn(MESSAGE_STATUS_PRIORITY, normalized) ? MESSAGE_STATUS_PRIORITY[normalized] : 0;
}

/**
 * Keeps the highest-priority status between currentStatus and nextStatus
 * so delayed SERVER_ACK / sent updates never downgrade delivered or read ticks,
 * while allowing NACK/failure transitions ('error'/'failed') from empty, pending,
 * sending, sent or SERVER_ACK (blocking only when already delivered or read),
 * and allowing resend transitions out of 'error'/'failed'.
 */
export function pickHigherMessageStatus(currentStatus, nextStatus) {
  if (typeof nextStatus !== 'string' || !nextStatus.trim()) return currentStatus;
  const normNext = normalizeMessageStatus(nextStatus);

  if (typeof currentStatus !== 'string' || !currentStatus.trim()) {
    return normNext === 'error' ? 'error' : nextStatus;
  }

  const normCurrent = normalizeMessageStatus(currentStatus);
  const currentPrio = resolveMessageStatusPriority(currentStatus);
  const nextPrio = resolveMessageStatusPriority(nextStatus);

  if (normNext === 'error') {
    if (currentPrio >= MESSAGE_STATUS_PRIORITY.delivered) {
      return currentStatus;
    }
    return 'error';
  }

  if (normCurrent === 'error') {
    return nextPrio >= MESSAGE_STATUS_PRIORITY.pending ? nextStatus : currentStatus;
  }

  return nextPrio >= currentPrio ? nextStatus : currentStatus;
}

/**
 * Returns true when a message status is still awaiting recipient delivery
 * and should be reconciled against the database.
 */
export function shouldReconcileMessageStatus(status) {
  const normalized = normalizeMessageStatus(status);
  return normalized === 'pending' || normalized === 'sent' || normalized === 'server_ack';
}
