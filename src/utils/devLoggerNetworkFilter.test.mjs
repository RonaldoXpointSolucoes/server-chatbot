import test from 'node:test';
import assert from 'node:assert/strict';
import {
    isTransientNetworkFetchMessage,
    shouldSuppressConsoleNetworkError,
    enterSupabaseRetryScope,
    exitSupabaseRetryScope,
    isSupabaseRetryScopeActive,
    isExternalClientPollingFaultNoise,
    extractServerLogEntryId,
    shouldSkipDuplicateServerLog
} from './devLoggerNetworkFilter.mjs';

test('isTransientNetworkFetchMessage detecta erros transitorios de rede cross-browser', () => {
    assert.equal(isTransientNetworkFetchMessage('Failed to fetch'), true);
    assert.equal(isTransientNetworkFetchMessage('TypeError: Failed to fetch'), true);
    assert.equal(isTransientNetworkFetchMessage('NetworkError when attempting to fetch resource.'), true);
    assert.equal(isTransientNetworkFetchMessage('Load failed'), true);
    assert.equal(isTransientNetworkFetchMessage('net::ERR_INTERNET_DISCONNECTED'), true);
    assert.equal(isTransientNetworkFetchMessage('Cannot read properties of undefined'), false);
});

test('shouldSuppressConsoleNetworkError evita erro vermelho duplicado no Console quando Rede Instavel ja capturou ou offline', () => {
    const now = Date.now();
    assert.equal(
        shouldSuppressConsoleNetworkError({
            message: 'Failed to fetch',
            navigatorOnline: true,
            lastNetworkLogAt: now - 50,
            nowMs: now
        }),
        true
    );

    assert.equal(
        shouldSuppressConsoleNetworkError({
            message: 'Failed to fetch',
            navigatorOnline: false,
            lastNetworkLogAt: 0,
            nowMs: now
        }),
        true
    );

    assert.equal(
        shouldSuppressConsoleNetworkError({
            message: 'ReferenceError: tenant_id is not defined',
            navigatorOnline: true,
            lastNetworkLogAt: now - 50,
            nowMs: now
        }),
        false
    );
});

test('enterSupabaseRetryScope / exitSupabaseRetryScope protege tentativas intermediarias de HTTP 500 contra falso alarme', () => {
    const url = 'https://yzbxsxabzncdzuxvlppt.supabase.co/rest/v1/contacts?select=id';
    assert.equal(isSupabaseRetryScopeActive('GET', url), false);

    enterSupabaseRetryScope('GET', url);
    assert.equal(isSupabaseRetryScopeActive('GET', url), true);
    assert.equal(isSupabaseRetryScopeActive('POST', url), false);

    // Suporta chamadas concorrentes com reference counting balanceado
    enterSupabaseRetryScope('GET', url);
    exitSupabaseRetryScope('GET', url);
    assert.equal(isSupabaseRetryScopeActive('GET', url), true);

    exitSupabaseRetryScope('GET', url);
    assert.equal(isSupabaseRetryScopeActive('GET', url), false);
});

test('isExternalClientPollingFaultNoise filtra falhas de polling de clientes externos (sushiamerica / 401 / 404) preservando erros reais do servidor', () => {
    assert.equal(
        isExternalClientPollingFaultNoise(
            '[API Gateway] [ClientFault] [INSTANCE_NOT_FOUND] POST /message/sendText | Instância: sushiamerica | IP: 187.74.206.236 | Cliente: 1ms • Servidor: 161ms | Instância não encontrada no servidor.'
        ),
        true
    );
    assert.equal(
        isExternalClientPollingFaultNoise(
            '[PROD][PROD-C] [API Gateway] [ClientFault] [INVALID_APIKEY] POST /message/sendText/hbipizza2 | Instância: hbipizza2 | Chave de API inválida.'
        ),
        true
    );
    assert.equal(
        isExternalClientPollingFaultNoise(
            '[API Gateway] [ClientFault] [INSTANCE_DISCONNECTED] POST /message/sendText | Instância: oliveirasaruja | A caixa do WhatsApp está desconectada.'
        ),
        true
    );
    assert.equal(
        isExternalClientPollingFaultNoise(
            '[API Gateway] [ClientFault] [APIKEY_STRIPPED_OR_MISSING] POST /message/sendText | Cabeçalho apikey ausente.'
        ),
        true
    );
    assert.equal(
        isExternalClientPollingFaultNoise(
            '[API Gateway] [ClientFault] [ROUTE_NOT_FOUND] POST /message/unknown | Rota inexistente.'
        ),
        true
    );

    // Erros/avisos legítimos do servidor NUNCA devem ser suprimidos
    assert.equal(
        isExternalClientPollingFaultNoise('[API Gateway] [ClientFault] [INTERNAL_SERVER_ERROR] POST /message/sendText | Falha HTTP 500'),
        false
    );
    assert.equal(
        isExternalClientPollingFaultNoise('[API Gateway] [sendText] ❌ Falha 500 ao Enviar Mensagem: Timeout DB'),
        false
    );
    assert.equal(
        isExternalClientPollingFaultNoise('[SessionManager] Watchdog detectou instância presa em status connecting'),
        false
    );
});

test('shouldSkipDuplicateServerLog impede loop de 4 ocorrencias quando o mesmo id do servidor chega via SSE init repetido + recent-errors', () => {
    const seenIds = new Set();
    const existingLogs = [];
    const serverEvent = {
        id: '1797373661917zh8pw',
        timestamp: '2026-12-15T22:27:41.917Z',
        level: 'warn',
        message: '[SessionManager] Gateway HTTP lento ou inacessível'
    };

    assert.equal(extractServerLogEntryId(serverEvent), '1797373661917zh8pw');
    assert.equal(extractServerLogEntryId({ details: { id: '1797373661917zh8pw' } }), '1797373661917zh8pw');

    // 1ª entrega (SSE init inicial) -> deve aceitar
    const skip1 = shouldSkipDuplicateServerLog({
        existingLogs,
        seenIds,
        source: 'Servidor Node.js',
        details: { timestamp: serverEvent.timestamp, level: serverEvent.level, id: serverEvent.id }
    });
    assert.equal(skip1, false);
    existingLogs.push({
        id: 'uuid-local-1',
        source: 'Servidor Node.js',
        message: serverEvent.message,
        details: { timestamp: serverEvent.timestamp, level: serverEvent.level, id: serverEvent.id }
    });

    // 2ª entrega (polling /recent-errors devolvendo o mesmo id 1797373661917zh8pw) -> deve bloquear
    const skip2 = shouldSkipDuplicateServerLog({
        existingLogs,
        seenIds,
        source: 'Servidor Node.js',
        details: serverEvent
    });
    assert.equal(skip2, true);

    // 3ª e 4ª entregas (reconexão do EventSource SSE reenviando logBuffer type="init") -> deve bloquear mesmo se seenIds fosse novo ou se existingLogs já tiver
    const skip3 = shouldSkipDuplicateServerLog({
        existingLogs,
        seenIds: new Set(),
        source: 'Servidor Node.js',
        details: { timestamp: serverEvent.timestamp, level: serverEvent.level, id: serverEvent.id }
    });
    assert.equal(skip3, true);

    const skip4 = shouldSkipDuplicateServerLog({
        existingLogs: [],
        seenIds,
        source: 'Servidor Node.js',
        details: { timestamp: serverEvent.timestamp, level: serverEvent.level, id: serverEvent.id }
    });
    assert.equal(skip4, true);

    // Novo evento distinto do servidor -> deve aceitar imediatamente
    const skipNew = shouldSkipDuplicateServerLog({
        existingLogs,
        seenIds,
        source: 'Servidor Node.js',
        details: { timestamp: '2026-12-15T22:30:00.000Z', level: 'error', id: '1797373800000abcde' }
    });
    assert.equal(skipNew, false);

    // Logs locais do Frontend sem id de servidor nunca são bloqueados por engano
    const skipFrontend1 = shouldSkipDuplicateServerLog({
        existingLogs,
        seenIds,
        source: 'Window Error',
        details: { lineno: 42 }
    });
    const skipFrontend2 = shouldSkipDuplicateServerLog({
        existingLogs,
        seenIds,
        source: 'Window Error',
        details: { lineno: 42 }
    });
    assert.equal(skipFrontend1, false);
    assert.equal(skipFrontend2, false);
});
