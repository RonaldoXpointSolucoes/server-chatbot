import {
  errorBuffer,
  recordStructuredSystemEvent,
  resetSystemLoggerForTests
} from '../system-logger.js';
import { SUBSYSTEMS, inferSubsystem } from './noisePolicy.js';

function normalizeArgs(defaultLevel, arg1, arg2 = {}) {
  if (arg1 && typeof arg1 === 'object' && !Array.isArray(arg1) && !(arg1 instanceof Error)) {
    return {
      ...arg1,
      level: arg1.level || defaultLevel
    };
  }
  if (arg1 instanceof Error) {
    return {
      ...arg2,
      level: arg2?.level || defaultLevel,
      message: arg2?.message || arg1.message || String(arg1),
      details: {
        ...(arg2?.details && typeof arg2.details === 'object' ? arg2.details : {}),
        stack: arg1.stack || null,
        errorName: arg1.name || 'Error'
      }
    };
  }
  return {
    ...(arg2 && typeof arg2 === 'object' ? arg2 : {}),
    level: (arg2 && arg2.level) || defaultLevel,
    message: String(arg1 ?? '')
  };
}

export function logSystemEvent(eventInput = {}) {
  const payload = normalizeArgs(eventInput?.level || 'error', eventInput);
  return recordStructuredSystemEvent({
    ...payload,
    subsystem: inferSubsystem(payload.message, payload.subsystem),
    emitToConsole: payload.emitToConsole !== false
  });
}

export const StructuredLogger = {
  SUBSYSTEMS,

  log(eventInput = {}) {
    return logSystemEvent(eventInput);
  },

  error(arg1, arg2) {
    return logSystemEvent(normalizeArgs('error', arg1, arg2));
  },

  warn(arg1, arg2) {
    return logSystemEvent(normalizeArgs('warn', arg1, arg2));
  },

  info(arg1, arg2) {
    return logSystemEvent(normalizeArgs('info', arg1, arg2));
  },

  getRecentErrors() {
    return [...errorBuffer];
  },

  resetForTests() {
    resetSystemLoggerForTests();
  }
};

export { SUBSYSTEMS };
export default StructuredLogger;
