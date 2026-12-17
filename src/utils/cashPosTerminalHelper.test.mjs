import test from 'node:test';
import assert from 'node:assert/strict';
import {
  POS_NICKNAME_RULE_PREFIX,
  buildPosNicknameRulePattern,
  collectDetectedPosTerminals,
  extractPosNicknamesFromRules,
  formatPosTerminalDisplay,
  loadPosNicknamesFromStorage,
  mergePosNicknameMaps,
  normalizePosTerminalCode,
  removePosNicknameFromStorage,
  resolvePosNicknameFromMap,
  toPosNicknameLookupMap,
  upsertPosNicknameInStorage
} from './cashPosTerminalHelper.mjs';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    }
  };
}

test('normalizePosTerminalCode e buildPosNicknameRulePattern padronizam prefixos operacionais', () => {
  assert.equal(normalizePosTerminalCode('PDC 6553598'), '6553598');
  assert.equal(normalizePosTerminalCode('  POS: 6553606  '), '6553606');
  assert.equal(normalizePosTerminalCode('TERM #12345'), '12345');
  assert.equal(normalizePosTerminalCode('N/A'), '');
  assert.equal(normalizePosTerminalCode('-'), '');
  assert.equal(buildPosNicknameRulePattern('PDC 6553598'), `${POS_NICKNAME_RULE_PREFIX}6553598`);
  assert.equal(buildPosNicknameRulePattern('sem'), '');
});

test('extractPosNicknamesFromRules lê terminal_affinity e ignora regras inativas', () => {
  const extracted = extractPosNicknamesFromRules([
    {
      id: 'rule-1',
      rule_type: 'terminal_affinity',
      pattern: 'pos_nickname:6553598',
      target_value: 'POS 01',
      notes: 'C6 PAY • POS 01 (PDC 6553598)',
      is_active: true,
      updated_at: '2026-12-17T10:00:00Z'
    },
    {
      id: 'rule-2',
      rule_type: 'terminal_affinity',
      pattern: 'pos_nickname:999888',
      target_value: 'POS REDE 02',
      notes: 'REDE • POS REDE 02 (999888)',
      is_active: true,
      updated_at: '2026-12-17T10:05:00Z'
    },
    {
      id: 'rule-3',
      rule_type: 'terminal_affinity',
      pattern: 'pos_nickname:111111',
      target_value: 'Inativo',
      is_active: false
    },
    {
      id: 'rule-4',
      rule_type: 'ignore_ofx_memo',
      pattern: 'PIX TRANSF',
      target_value: 'credito_nao_pdv',
      is_active: true
    }
  ]);

  assert.equal(extracted.list.length, 2);
  assert.equal(extracted.map['6553598'].nickname, 'POS 01');
  assert.equal(extracted.map['6553598'].acquirer, 'c6pay');
  assert.equal(extracted.map['999888'].nickname, 'POS REDE 02');
  assert.equal(extracted.map['999888'].acquirer, 'rede');
  assert.equal(extracted.map['111111'], undefined);
});

test('persistência em localStorage, merge nuvem+local, lookup, formatPosTerminalDisplay e collectDetectedPosTerminals', () => {
  const storage = createMemoryStorage();
  const tenantId = 'tenant-burguer';

  upsertPosNicknameInStorage(storage, tenantId, {
    code: 'PDC 6553598',
    nickname: 'POS 01',
    acquirer: 'c6pay',
    updatedAt: '2026-12-17T09:00:00Z'
  });
  upsertPosNicknameInStorage(storage, tenantId, {
    code: '6553606',
    nickname: 'POS 02',
    acquirer: 'c6pay',
    updatedAt: '2026-12-17T09:01:00Z'
  });

  const loaded = loadPosNicknamesFromStorage(storage, tenantId);
  assert.equal(loaded['6553598'].nickname, 'POS 01');
  assert.equal(loaded['6553606'].nickname, 'POS 02');
  assert.deepEqual(loadPosNicknamesFromStorage(storage, 'outro-tenant'), {});

  const merged = mergePosNicknameMaps(
    {
      '6553598': {
        code: '6553598',
        nickname: 'POS Totem 01',
        acquirer: 'c6pay',
        ruleId: 'cloud-rule-1',
        updatedAt: '2026-12-17T10:00:00Z'
      }
    },
    loaded
  );
  assert.equal(merged['6553598'].nickname, 'POS Totem 01');
  assert.equal(merged['6553606'].nickname, 'POS 02');

  const lookup = toPosNicknameLookupMap(merged);
  assert.deepEqual(lookup, {
    '6553598': 'POS Totem 01',
    '6553606': 'POS 02'
  });
  assert.equal(resolvePosNicknameFromMap(merged, 'PDC 6553598'), 'POS Totem 01');
  assert.equal(
    formatPosTerminalDisplay({ code: '6553598', nickname: lookup['6553598'], acquirer: 'c6pay' }),
    'POS Totem 01 (PDC 6553598)'
  );
  assert.equal(
    formatPosTerminalDisplay({ code: '6553606', nickname: '', acquirer: 'c6pay' }),
    'PDC 6553606'
  );

  const detected = collectDetectedPosTerminals(
    [
      {
        status: 'ok',
        fileType: 'adquirente_c6pay',
        rows: [
          { idPdc: '6553598', amountCents: 5800, isApproved: true, dateStr: '2026-12-15', timeStr: '22:25:59' },
          { idPdc: '6553598', amountCents: 6100, isApproved: true, dateStr: '2026-12-15', timeStr: '22:26:37' },
          { idPdc: '6553606', amountCents: 3000, isApproved: true, dateStr: '2026-12-15', timeStr: '22:36:24' },
          { idPdc: '6553606', amountCents: 1200, isApproved: false, dateStr: '2026-12-15', timeStr: '21:00:00' }
        ]
      }
    ],
    merged
  );

  assert.equal(detected.length, 2);
  assert.equal(detected[0].code, '6553598');
  assert.equal(detected[0].displayLabel, 'POS Totem 01 (PDC 6553598)');
  assert.equal(detected[0].txCount, 2);
  assert.equal(detected[0].approvedCount, 2);
  assert.equal(detected[0].totalAmountCents, 11900);
  assert.equal(detected[1].code, '6553606');
  assert.equal(detected[1].txCount, 2);
  assert.equal(detected[1].approvedCount, 1);
  assert.equal(detected[1].totalAmountCents, 3000);

  const afterDel = removePosNicknameFromStorage(storage, tenantId, '6553598');
  assert.equal(afterDel['6553598'], undefined);
  assert.equal(afterDel['6553606'].nickname, 'POS 02');
});
