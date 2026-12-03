import test from 'node:test';
import assert from 'node:assert/strict';
import {
    isTransientNetworkFetchMessage,
    shouldSuppressConsoleNetworkError,
    enterSupabaseRetryScope,
    exitSupabaseRetryScope,
    isSupabaseRetryScopeActive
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
