import test from 'node:test';
import assert from 'node:assert/strict';
import {
    FALLBACK_WA_VERSION,
    getCachedBaileysVersion,
    invalidateBaileysVersionCache,
    shouldRecoverInstanceOnBoot
} from '../src/session-manager/wa-version.js';

test('getCachedBaileysVersion prioriza web.whatsapp.com sw.js e rejeita revisão obsoleta 1043857760 do GitHub', async () => {
    invalidateBaileysVersionCache();
    let waWebCalls = 0;
    let ghCalls = 0;

    // 1) Se sw.js falhar e GitHub retornar 1043857760 (obsoleta/405), deve usar FALLBACK_WA_VERSION válido
    const res1 = await getCachedBaileysVersion({
        fetchLatestWaWebVersionFn: async () => {
            waWebCalls++;
            throw new Error('network glitch');
        },
        fetchLatestBaileysVersionFn: async () => {
            ghCalls++;
            return { version: [2, 3000, 1043857760], isLatest: true };
        }
    });
    assert.equal(waWebCalls, 1);
    assert.equal(ghCalls, 1);
    assert.deepEqual(res1.version, FALLBACK_WA_VERSION);

    // 2) Após invalidateBaileysVersionCache (ex: erro 405), consulta imediatamente sw.js e retorna revisão nova
    invalidateBaileysVersionCache();
    const res2 = await getCachedBaileysVersion({
        fetchLatestWaWebVersionFn: async () => {
            waWebCalls++;
            return { version: [2, 3000, 1059999999], isLatest: true };
        },
        fetchLatestBaileysVersionFn: async () => {
            ghCalls++;
            return { version: [2, 3000, 1043857760], isLatest: true };
        }
    });
    assert.equal(waWebCalls, 2);
    assert.equal(ghCalls, 1); // Não precisou do GitHub
    assert.deepEqual(res2.version, [2, 3000, 1059999999]);
});

test('shouldRecoverInstanceOnBoot retoma desconexões involuntárias (405/oscilação) sem religar offline/logout/QR expirado', () => {
    assert.equal(shouldRecoverInstanceOnBoot({ status: 'connected', last_error: null }), true);
    assert.equal(shouldRecoverInstanceOnBoot({
        status: 'disconnected',
        last_error: 'Conexão interrompida após múltiplas oscilações.'
    }), true);
    assert.equal(shouldRecoverInstanceOnBoot({
        status: 'disconnected',
        last_error: 'Desconectada após 6 tentativas de reconexão. O sistema tentará restaurar automaticamente.'
    }), true);

    assert.equal(shouldRecoverInstanceOnBoot({ status: 'offline', last_error: null }), false);
    assert.equal(shouldRecoverInstanceOnBoot({ status: 'logged_out', last_error: 'Desconectado pelo celular.' }), false);
    assert.equal(shouldRecoverInstanceOnBoot({ status: 'blocked_12h', last_error: 'Suspensa 12h' }), false);
    assert.equal(shouldRecoverInstanceOnBoot({ status: 'disconnected', last_error: null }), false);
    assert.equal(shouldRecoverInstanceOnBoot({
        status: 'disconnected',
        last_error: 'QR Code ou código de pareamento expirou por falta de leitura. Clique em Conectar para gerar um novo.'
    }), false);
});
