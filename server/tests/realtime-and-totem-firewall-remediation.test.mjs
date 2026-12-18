import test from 'node:test';
import assert from 'node:assert/strict';

import {
  haveInstanceVisualFieldsChanged
} from '../../src/utils/realtimeEditStability.mjs';

import {
  createTotemVerificationLedger,
  validateTotemResponseAgainstLedger
} from '../src/automation-worker/totem-price-firewall.js';

import {
  auditRagGroundingAndHallucination
} from '../src/api-gateway/rag-provenance.js';

test('haveInstanceVisualFieldsChanged detects settings, ticket_mode, tenant_id, and profile changes even on partial cached records while ignoring lease heartbeats', () => {
  const partialCached = {
    id: 'inst-1',
    display_name: 'BurguerPlus',
    status: 'connected',
    api_key: 'abc'
  };

  // Pure heartbeat (only lease_until / updated_at changed; all known cached fields identical) -> false
  assert.equal(
    haveInstanceVisualFieldsChanged({
      eventType: 'UPDATE',
      oldRecord: { id: 'inst-1' },
      newRecord: {
        id: 'inst-1',
        display_name: 'BurguerPlus',
        status: 'connected',
        api_key: 'abc',
        lease_until: '2026-12-18T23:00:00Z',
        updated_at: '2026-12-18T22:15:00Z'
      },
      cachedRecord: partialCached
    }),
    false
  );

  // Settings changed on another computer when cachedRecord did not have settings loaded -> MUST trigger true!
  assert.equal(
    haveInstanceVisualFieldsChanged({
      eventType: 'UPDATE',
      oldRecord: { id: 'inst-1' },
      newRecord: {
        id: 'inst-1',
        display_name: 'BurguerPlus',
        status: 'connected',
        api_key: 'abc',
        settings: { reject_calls: true }
      },
      cachedRecord: partialCached
    }),
    true
  );

  // Tenant reassignment across companies -> MUST trigger true!
  assert.equal(
    haveInstanceVisualFieldsChanged({
      eventType: 'UPDATE',
      oldRecord: { id: 'inst-1' },
      newRecord: {
        id: 'inst-1',
        display_name: 'BurguerPlus',
        status: 'connected',
        api_key: 'abc',
        tenant_id: 'new-tenant-uuid'
      },
      cachedRecord: { ...partialCached, tenant_id: 'old-tenant-uuid', settings: {} }
    }),
    true
  );
});

test('TotemPriceFirewall allows verified subtotal + verified PAC shipping sum (R$ 1.790,00 + R$ 215,52 = R$ 2.005,52) and Markdown bold PIX captions', () => {
  const ledger = createTotemVerificationLedger();
  ledger.recordToolResult('Gerar_configuracao_totem', {
    ok: true,
    liveVerified: true,
    pricing: {
      unitPixCents: 179000,
      subtotalPixCents: 179000,
      subtotalCard1xCents: 188422,
      subtotalCard10xTotalCents: 227331,
      subtotalCard10xInstallmentCents: 22733
    }
  });
  ledger.recordToolResult('Calcular_frete_totem', {
    ok: true,
    liveVerified: true,
    opcoes_frete: [
      { servico: 'PAC', valor_cents: 21552 },
      { servico: 'SEDEX', valor_cents: 36677 }
    ]
  });

  const reply = [
    '• **PAC (Correios):** R$ 215,52',
    '• **SEDEX (Correios):** R$ 366,77',
    '• PIX: **R$ 1.790,00** (ou total com PAC no PIX: **R$ 2.005,52**)',
    '• PIX: à vista com desconto máximo no checkout',
    '• Cartão: **R$ 1.884,22** em 1x ou **10x de R$ 227,33** (Total: R$ 2.273,31)'
  ].join('\n');

  const check = validateTotemResponseAgainstLedger({ text: reply, ledger });
  assert.equal(check.ok, true, `Unexpected violations: ${JSON.stringify(check.violations)}`);

  // Real unverified static PIX key disclosure MUST still be blocked!
  const leakedKey = validateTotemResponseAgainstLedger({
    text: 'PIX: financeiro@xpoint.com.br no valor de R$ 1.790,00',
    ledger
  });
  assert.equal(leakedKey.ok, false);
  assert.ok(leakedKey.violations.some((v) => v.code === 'UNVERIFIED_PIX_KEY'));
});

test('auditRagGroundingAndHallucination allows 10x on Totem Pro (systemAuthorizedInstallments=[10] or subtotalCard10x) while blocking 12x', () => {
  const ok10x = auditRagGroundingAndHallucination({
    semanticMatches: [{ document_name: 'Totem', content: 'Gabinete CNC em MDF' }],
    responseText: 'Você pode pagar no PIX com desconto ou parcelar em até 10x no cartão!',
    queryText: 'Quais as formas de pagamento?',
    toolExecutionHistory: [],
    systemAuthorizedInstallments: [10]
  });
  assert.equal(ok10x.hasContradiction, false, JSON.stringify(ok10x.violations));

  const bad12x = auditRagGroundingAndHallucination({
    semanticMatches: [{ document_name: 'Totem', content: 'Gabinete CNC em MDF' }],
    responseText: 'Você pode parcelar em até 12x no cartão!',
    queryText: 'Quais as formas de pagamento?',
    toolExecutionHistory: [],
    systemAuthorizedInstallments: [10]
  });
  assert.equal(bad12x.hasContradiction, true);
  assert.equal(bad12x.violations[0].type, 'installment_mismatch');
});
