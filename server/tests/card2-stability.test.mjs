import test from 'node:test';
import assert from 'node:assert/strict';
import { GeminiCircuitBreakerManager } from '../src/automation-worker/agent.js';

test('GeminiCircuitBreakerManager restringe HALF_OPEN a apenas uma requisicao piloto por vez e recupera em sucesso', () => {
    const cb = new GeminiCircuitBreakerManager();
    cb.cooldownPeriod = 15;

    cb.recordFailure('HTTP 500 Internal Error');
    cb.recordFailure('HTTP 500 Internal Error');
    cb.recordFailure('HTTP 500 Internal Error');
    assert.equal(cb.state, 'OPEN');
    assert.equal(cb.isOpen(), true);

    // Simula expiração do cooldown para transicionar a HALF_OPEN
    cb.lastFailureTime = Date.now() - 30;
    assert.equal(cb.isOpen(), false, 'First pilot request after cooldown must proceed');
    assert.equal(cb.state, 'HALF_OPEN');

    // Chamada concorrente durante HALF_OPEN deve ser bloqueada até o piloto concluir
    assert.equal(cb.isOpen(), true, 'Concurrent caller must be gated while pilot is in flight');

    // Sucesso do piloto fecha o circuito normalmente
    cb.recordSuccess();
    assert.equal(cb.state, 'CLOSED');
    assert.equal(cb.isOpen(), false);
});
