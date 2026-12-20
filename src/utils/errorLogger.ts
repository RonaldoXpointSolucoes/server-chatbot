import { supabase } from '../services/supabase';
import { useDevStore } from '../store/devStore';
import { isOfflineBrowser } from './mediaUploadResilience.mjs';
import {
  isDevHmrNoise,
  shouldSuppressTelemetryNoise,
  inferSubsystem
} from '../telemetry/noisePolicy.ts';
import {
  initDevTelemetryBus,
  reportTelemetryEvent
} from '../telemetry/devTelemetryBus';

export { isDevHmrNoise };

interface ErrorContext {
  componentStack?: string;
  source?: string;
  url?: string;
  tenantId?: string;
  userId?: string;
  [key: string]: any;
}

/**
 * Utilitário centralizado de captura e persistência de erros do Frontend (integrado ao DevTelemetryBus 360°).
 */
export const reportError = async (
  error: Error | string,
  context: ErrorContext = {},
  source: string = 'frontend'
) => {
  try {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;

    if (
      isDevHmrNoise(message, `${stack || ''} ${context?.filename || ''}`) ||
      shouldSuppressTelemetryNoise({
        message,
        stackOrSource: `${stack || ''} ${source || ''}`,
        code: context?.code
      })
    ) {
      return;
    }

    if (error instanceof Error) {
      try {
        (error as any).__reportedByDevTelemetry = true;
      } catch {
        // frozen object
      }
    }

    const currentUrl = typeof window !== 'undefined' ? window.location.href : '';
    const route = typeof window !== 'undefined' ? window.location.pathname : '';
    const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const tenantId =
      context.tenantId ||
      (typeof localStorage !== 'undefined'
        ? localStorage.getItem('current_tenant_id') ||
          sessionStorage.getItem('current_tenant_id') ||
          localStorage.getItem('tenantId')
        : undefined);

    const fullContext = {
      ...context,
      url: currentUrl,
      route,
      userAgent,
      tenantId,
      timestamp: new Date().toISOString()
    };

    const subsystem = inferSubsystem({
      explicitSubsystem: context.subsystem,
      message,
      source,
      url: context.endpoint || context.url,
      code: context.code
    });

    // 1. Registra no DevLogger 360° (com deduplicação por fingerprint e persistência automática se isEnabled)
    reportTelemetryEvent({
      level: 'error',
      subsystem,
      code: context.code,
      message: `[${source.toUpperCase()}] ${message}`,
      source: source || 'Frontend Error',
      tenantId: tenantId || undefined,
      instanceId: context.instanceId || undefined,
      severity: context.severity || 'high',
      requiresAction: context.requiresAction ?? true,
      details: {
        stack,
        context: fullContext
      }
    });

    // 2. Evita loops apenas com a própria tabela system_logs ou navegador offline
    // (Erros reais do Supabase / PostgREST NÃO são mais descartados!)
    const lowerMsg = message.toLowerCase();
    if (isOfflineBrowser() || lowerMsg.includes('system_logs')) {
      return;
    }

    // Se o DevLogger estiver desativado (useDevStore.isEnabled === false), persiste em system_logs para auditoria SRE
    if (!useDevStore.getState().isEnabled) {
      const isValidUuid =
        typeof tenantId === 'string' &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId);
      const validTenantId = isValidUuid ? tenantId : null;
      const viteMode = (import.meta as any)?.env?.MODE || 'production';

      supabase
        .from('system_logs')
        .insert([
          {
            type: 'Frontend Error',
            message: message.slice(0, 1000),
            level: 'error',
            payload: {
              subsystem,
              stack_trace: stack || null,
              context: fullContext,
              source: 'frontend',
              environment: viteMode
            },
            company_id: validTenantId,
            tenant_id: validTenantId,
            created_at: new Date().toISOString()
          }
        ])
        .then(() => {})
        .catch(() => {});
    }

    // 3. Notifica o backend Node.js com header de probe para nunca criar loop recursivo
    const engineUrl = String((import.meta as any)?.env?.VITE_WHATSAPP_ENGINE_URL || '').trim();
    if (engineUrl && !engineUrl.includes('localhost')) {
      fetch(`${engineUrl.replace(/\/+$/, '')}/api/v1/system/logs/error`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-devlogger-probe': '1'
        },
        body: JSON.stringify({
          message,
          subsystem,
          stack_trace: stack,
          context: fullContext,
          level: 'error',
          source: 'frontend',
          company_id: tenantId
        })
      }).catch(() => {});
    }
  } catch {
    // Garantia de execução não-bloqueante
  }
};

/**
 * Inicializa a interceptação unificada de erros globais (delega de forma idempotente ao DevTelemetryBus).
 */
export const setupGlobalErrorLogging = () => {
  initDevTelemetryBus();
  return () => {};
};
