import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AI_PERIOD_NOTICE_PRESETS,
  AI_PERIOD_NOTICE_PRESET_LIST,
  normalizeAiPeriodNoticeConfig,
  evaluateAiPeriodNotice,
  isoToSaoPauloDatetimeLocalInput,
  saoPauloDatetimeLocalInputToIso,
  formatPeriodNoticeReturnLabel,
  resolveNextJanuaryFourthIso,
  buildPresetPeriodNoticeDraft,
  addDaysToSaoPauloIso,
  validateAiPeriodNoticeConfig
} from '../../src/utils/aiPeriodNotice.ts';

test('saoPauloDatetimeLocalInputToIso and isoToSaoPauloDatetimeLocalInput strictly preserve -03:00 America/Sao_Paulo wall-clock time', () => {
  assert.equal(
    saoPauloDatetimeLocalInputToIso('2027-01-04T11:00'),
    '2027-01-04T11:00:00-03:00'
  );
  assert.equal(
    saoPauloDatetimeLocalInputToIso('2026-12-28T21:30:45'),
    '2026-12-28T21:30:45-03:00'
  );

  // UTC timestamp corresponding to 2027-01-04 11:00:00 in Sao Paulo (-03:00) is 14:00:00Z
  assert.equal(
    isoToSaoPauloDatetimeLocalInput('2027-01-04T14:00:00.000Z'),
    '2027-01-04T11:00'
  );
  assert.equal(
    saoPauloDatetimeLocalInputToIso('2027-01-04T14:00:00.000Z'),
    '2027-01-04T11:00:00-03:00'
  );

  // Cross-midnight UTC boundary (2026-12-31 22:30 BRT === 2027-01-01 01:30 UTC)
  const brtLateNightIso = saoPauloDatetimeLocalInputToIso('2026-12-31T22:30');
  assert.equal(brtLateNightIso, '2026-12-31T22:30:00-03:00');
  assert.equal(Date.parse(brtLateNightIso), Date.parse('2027-01-01T01:30:00.000Z'));
  assert.equal(isoToSaoPauloDatetimeLocalInput('2027-01-01T01:30:00.000Z'), '2026-12-31T22:30');
  assert.equal(isoToSaoPauloDatetimeLocalInput(brtLateNightIso), '2026-12-31T22:30');
});

test('datetime conversion and label formatting handle non-string and malformed inputs defensively', () => {
  const badInputs = [null, undefined, 12345, true, {}, ['2027-01-04T11:00'], '', '   ', 'invalid-date', '2027-13-45T99:99'];
  for (const bad of badInputs) {
    assert.equal(saoPauloDatetimeLocalInputToIso(bad), '');
    assert.equal(isoToSaoPauloDatetimeLocalInput(bad), '');
    assert.equal(formatPeriodNoticeReturnLabel(bad), '');
  }

  assert.equal(
    formatPeriodNoticeReturnLabel('2027-01-04T11:00:00-03:00'),
    '04/01/2027 às 11:00'
  );
  assert.equal(
    formatPeriodNoticeReturnLabel('2027-01-04T14:00:00.000Z', { includeYear: false }),
    '04/01 às 11:00'
  );
  assert.equal(
    formatPeriodNoticeReturnLabel('2027-01-04T14:00:00.000Z', { compact: true }),
    '04/01 11:00'
  );
  assert.equal(
    formatPeriodNoticeReturnLabel('2027-01-04T14:00:00.000Z', { dateOnly: true }),
    '04/01'
  );
});

test('AI_PERIOD_NOTICE_PRESETS provides all 5 smart presets including Recesso 04/01 suggestion', () => {
  const expectedIds = ['recesso', 'ferias', 'feriado', 'manutencao', 'personalizado'];
  assert.deepEqual(Object.keys(AI_PERIOD_NOTICE_PRESETS), expectedIds);
  assert.equal(AI_PERIOD_NOTICE_PRESET_LIST.length, 5);

  assert.match(AI_PERIOD_NOTICE_PRESETS.recesso.defaultMessage, /04\/01/);
  assert.match(AI_PERIOD_NOTICE_PRESETS.recesso.defaultMessage, /recesso/i);

  // In December 2026 -> suggests 2027-01-04T11:00:00-03:00
  const dec2026Ms = Date.parse('2026-12-28T21:15:00-03:00');
  const recessDraftDec = buildPresetPeriodNoticeDraft('recesso', null, dec2026Ms);
  assert.equal(recessDraftDec.preset, 'recesso');
  assert.equal(recessDraftDec.start_at, '2026-12-28T21:15:00-03:00');
  assert.equal(recessDraftDec.end_at, '2027-01-04T11:00:00-03:00');
  assert.equal(recessDraftDec.block_orders, true);
  assert.equal(recessDraftDec.keep_contextual_ai, true);

  // In early January before 04/01 11:00 -> suggests same year 04/01 11:00
  const jan2Ms = Date.parse('2027-01-02T09:30:00-03:00');
  const recessDraftJan = buildPresetPeriodNoticeDraft('recesso', null, jan2Ms);
  assert.equal(recessDraftJan.end_at, '2027-01-04T11:00:00-03:00');

  // Quick helper for 04/01 11:00 and 04/01 18:00
  assert.equal(resolveNextJanuaryFourthIso(11, 0, dec2026Ms), '2027-01-04T11:00:00-03:00');
  assert.equal(resolveNextJanuaryFourthIso(18, 0, dec2026Ms), '2027-01-04T18:00:00-03:00');

  // +1 Day helper preserves -03:00 wall-clock
  assert.equal(
    addDaysToSaoPauloIso('2027-01-04T11:00:00-03:00', 1),
    '2027-01-05T11:00:00-03:00'
  );
});

test('normalizeAiPeriodNoticeConfig safely handles non-string corrupt payloads without throwing', () => {
  assert.doesNotThrow(() => normalizeAiPeriodNoticeConfig(null));
  assert.doesNotThrow(() => normalizeAiPeriodNoticeConfig(undefined));
  assert.doesNotThrow(() => normalizeAiPeriodNoticeConfig('corrupt'));
  assert.doesNotThrow(() => normalizeAiPeriodNoticeConfig(42));

  const noisy = normalizeAiPeriodNoticeConfig({
    enabled: 1,
    preset: { bad: true },
    title: 9999,
    start_at: ['not-a-string'],
    end_at: { nested: 'value' },
    message: false,
    block_orders: 'not-boolean',
    keep_contextual_ai: null,
    updated_by: 123,
    updated_at: {},
    auto_unpaused_at: []
  });

  assert.equal(noisy.enabled, false);
  assert.equal(noisy.preset, 'recesso');
  assert.equal(noisy.title, '');
  assert.equal(noisy.start_at, '');
  assert.equal(noisy.end_at, '');
  assert.equal(noisy.message, '');
  assert.equal(noisy.block_orders, true);
  assert.equal(noisy.keep_contextual_ai, true);
  assert.equal(noisy.updated_by, null);
  assert.equal(noisy.updated_at, null);
  assert.equal(noisy.auto_unpaused_at, null);

  // Explicit false flags are preserved
  const explicitFalse = normalizeAiPeriodNoticeConfig({
    enabled: false,
    preset: 'manutencao',
    title: '  Manutenção Rápida  ',
    start_at: '2026-12-28T21:00',
    end_at: '2026-12-29T11:00',
    message: '  Logo voltamos!  ',
    block_orders: false,
    keep_contextual_ai: false,
    auto_unpaused_at: ' 2026-12-29T11:00:05-03:00 '
  });
  assert.equal(explicitFalse.preset, 'manutencao');
  assert.equal(explicitFalse.title, 'Manutenção Rápida');
  assert.equal(explicitFalse.start_at, '2026-12-28T21:00:00-03:00');
  assert.equal(explicitFalse.end_at, '2026-12-29T11:00:00-03:00');
  assert.equal(explicitFalse.message, 'Logo voltamos!');
  assert.equal(explicitFalse.block_orders, false);
  assert.equal(explicitFalse.keep_contextual_ai, false);
  assert.equal(explicitFalse.auto_unpaused_at, '2026-12-29T11:00:05-03:00');
});

test('evaluateAiPeriodNotice transitions deterministically from scheduled -> active -> expired at exact timestamps', () => {
  const cfg = {
    enabled: true,
    preset: 'recesso',
    title: 'Recesso de Fim de Ano',
    start_at: '2026-12-31T18:00:00-03:00',
    end_at: '2027-01-04T11:00:00-03:00',
    message: 'Voltamos dia 04/01 às 11h!',
    block_orders: true,
    keep_contextual_ai: true
  };

  // 1. Before start_at -> scheduled
  const beforeStart = evaluateAiPeriodNotice(cfg, Date.parse('2026-12-31T17:59:59.999-03:00'));
  assert.equal(beforeStart.status, 'scheduled');
  assert.equal(beforeStart.isActive, false);
  assert.equal(beforeStart.isScheduled, true);
  assert.equal(beforeStart.isExpired, false);
  assert.equal(beforeStart.startShortLabel, '31/12 às 18:00');
  assert.equal(beforeStart.endShortLabel, '04/01 às 11:00');

  // 2. Exact start_at -> active
  const atStart = evaluateAiPeriodNotice(cfg, Date.parse('2026-12-31T18:00:00-03:00'));
  assert.equal(atStart.status, 'active');
  assert.equal(atStart.isActive, true);
  assert.equal(atStart.shortReturnLabel, '04/01 11:00');
  assert.equal(atStart.shortDateLabel, '04/01');

  // 3. 1ms before end_at -> still active
  const justBeforeEnd = evaluateAiPeriodNotice(cfg, Date.parse('2027-01-04T10:59:59.999-03:00'));
  assert.equal(justBeforeEnd.status, 'active');
  assert.equal(justBeforeEnd.isActive, true);

  // 4. Exact end_at -> expired (auto-unpaused immediately even before DB sweep!)
  const atEnd = evaluateAiPeriodNotice(cfg, Date.parse('2027-01-04T11:00:00-03:00'));
  assert.equal(atEnd.status, 'expired');
  assert.equal(atEnd.isActive, false);
  assert.equal(atEnd.isExpired, true);

  // 5. Disabled config -> disabled
  const disabledEval = evaluateAiPeriodNotice({ ...cfg, enabled: false }, Date.parse('2027-01-02T12:00:00-03:00'));
  assert.equal(disabledEval.status, 'disabled');
  assert.equal(disabledEval.isActive, false);

  // 6. Corrupt / inverted dates or empty message -> disabled (exact Backend parity)
  const invertedEval = evaluateAiPeriodNotice(
    { ...cfg, start_at: '2027-01-05T11:00:00-03:00', end_at: '2027-01-04T11:00:00-03:00' },
    Date.parse('2027-01-02T12:00:00-03:00')
  );
  assert.equal(invertedEval.status, 'disabled');
  assert.equal(invertedEval.isActive, false);

  const emptyMessageEval = evaluateAiPeriodNotice(
    { ...cfg, message: '   ' },
    Date.parse('2027-01-02T12:00:00-03:00')
  );
  assert.equal(emptyMessageEval.status, 'disabled');
  assert.equal(emptyMessageEval.isActive, false);

  const stringFalseEnabledEval = evaluateAiPeriodNotice(
    { ...cfg, enabled: 'false' },
    Date.parse('2027-01-02T12:00:00-03:00')
  );
  assert.equal(stringFalseEnabledEval.status, 'disabled');
  assert.equal(stringFalseEnabledEval.isActive, false);
});

test('validateAiPeriodNoticeConfig enforces end > start and end > now when activating, while allowing manual deactivation anytime', () => {
  const nowMs = Date.parse('2026-12-28T21:00:00-03:00');

  const validActive = validateAiPeriodNoticeConfig(
    {
      enabled: true,
      preset: 'recesso',
      title: 'Recesso de Fim de Ano',
      start_at: '2026-12-28T21:00:00-03:00',
      end_at: '2027-01-04T11:00:00-03:00',
      message: 'Estamos em recesso e voltamos dia 04/01!',
      block_orders: true,
      keep_contextual_ai: true
    },
    nowMs
  );
  assert.equal(validActive.valid, true);

  const endBeforeStart = validateAiPeriodNoticeConfig(
    {
      enabled: true,
      preset: 'recesso',
      title: 'Recesso',
      start_at: '2027-01-05T11:00:00-03:00',
      end_at: '2027-01-04T11:00:00-03:00',
      message: 'Estamos em recesso!',
      block_orders: true,
      keep_contextual_ai: true
    },
    nowMs
  );
  assert.equal(endBeforeStart.valid, false);

  const endInPast = validateAiPeriodNoticeConfig(
    {
      enabled: true,
      preset: 'recesso',
      title: 'Recesso',
      start_at: '2026-12-20T11:00:00-03:00',
      end_at: '2026-12-25T11:00:00-03:00',
      message: 'Estamos em recesso!',
      block_orders: true,
      keep_contextual_ai: true
    },
    nowMs
  );
  assert.equal(endInPast.valid, false);

  const emptyMessage = validateAiPeriodNoticeConfig(
    {
      enabled: true,
      preset: 'recesso',
      title: 'Recesso',
      start_at: '2026-12-28T21:00:00-03:00',
      end_at: '2027-01-04T11:00:00-03:00',
      message: '   ',
      block_orders: true,
      keep_contextual_ai: true
    },
    nowMs
  );
  assert.equal(emptyMessage.valid, false);

  // Turning OFF an already-expired notice must succeed cleanly!
  const turnOffExpired = validateAiPeriodNoticeConfig(
    {
      enabled: false,
      preset: 'recesso',
      title: 'Recesso',
      start_at: '2026-12-20T11:00:00-03:00',
      end_at: '2026-12-25T11:00:00-03:00',
      message: '',
      block_orders: true,
      keep_contextual_ai: true
    },
    nowMs
  );
  assert.equal(turnOffExpired.valid, true);
});

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

test('UI entrypoints and AiPeriodNoticeModal wire RLS-safe persistence, 30s live tick, and global custom event', () => {
  const modalSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/modals/AiPeriodNoticeModal.tsx'),
    'utf8'
  );
  assert.match(modalSrc, /persistCompanySettingsPatch\(/);
  assert.match(modalSrc, /ai_period_notice:\s*payload/);
  assert.match(modalSrc, /useChatStore\.setState\(/);
  assert.match(modalSrc, /Desativar \/ Despausar Agora/);
  assert.match(modalSrc, /Bloquear lançamento de novos pedidos durante o período/);
  assert.match(modalSrc, /Manter conversa contextual inteligente com a IA/);
  assert.match(modalSrc, /dark:\[color-scheme:dark\]/);

  const sidebarSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/components/MainSidebar.tsx'),
    'utf8'
  );
  assert.match(sidebarSrc, /<AiPeriodNoticeModal/);
  assert.match(sidebarSrc, /open-ai-period-notice-modal/);
  assert.match(sidebarSrc, /30_000/);
  assert.match(sidebarSrc, /Em Recesso até/);
  assert.match(sidebarSrc, /Recado agendado/);
  assert.match(sidebarSrc, /Recado por Período \/ Recesso/);

  const chatSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/pages/ChatDashboard.tsx'),
    'utf8'
  );
  assert.match(chatSrc, /Recado \/ Recesso por Período da IA/);
  assert.match(chatSrc, /Recesso IA até/);
  assert.match(chatSrc, /open-ai-period-notice-modal/);

  const autoSrc = fs.readFileSync(
    path.join(ROOT_DIR, 'src/pages/settings/AutomationSettings.tsx'),
    'utf8'
  );
  assert.match(autoSrc, /Configurar Recado por Período/);
  assert.match(autoSrc, /open-ai-period-notice-modal/);
});
