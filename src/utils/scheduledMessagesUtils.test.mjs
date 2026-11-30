import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isWithinBusinessHours,
  adjustToNextBusinessHour,
  getSmartSchedulePresets,
  formatScheduledShortPtBr,
  formatScheduledCountdownPtBr,
  toDateInputStrings
} from './scheduledMessagesUtils.mjs';

test('isWithinBusinessHours identifies commercial hours vs nights and weekends', () => {
  // Wednesday 10:30 local
  const wedMorning = new Date(2026, 10, 25, 10, 30, 0);
  const res1 = isWithinBusinessHours(wedMorning);
  assert.equal(res1.isBusinessHours, true);
  assert.equal(res1.isWeekend, false);

  // Wednesday 21:15 local (after hours)
  const wedNight = new Date(2026, 10, 25, 21, 15, 0);
  const res2 = isWithinBusinessHours(wedNight);
  assert.equal(res2.isBusinessHours, false);
  assert.equal(res2.isAfterHours, true);

  // Sunday 11:00 local (weekend)
  const sunMorning = new Date(2026, 10, 29, 11, 0, 0);
  const res3 = isWithinBusinessHours(sunMorning);
  assert.equal(res3.isBusinessHours, false);
  assert.equal(res3.isWeekend, true);
});

test('adjustToNextBusinessHour shifts night/weekend schedules to next weekday at 08:30', () => {
  // Sunday 2026-11-29 21:20 -> Monday 2026-11-30 08:30
  const sunNight = new Date(2026, 10, 29, 21, 20, 0);
  const adj1 = adjustToNextBusinessHour(sunNight, { now: sunNight });
  assert.equal(adj1.getDay(), 1); // Monday
  assert.equal(adj1.getDate(), 30);
  assert.equal(adj1.getHours(), 8);
  assert.equal(adj1.getMinutes(), 30);

  // Friday 2026-11-27 19:00 -> Monday 2026-11-30 08:30
  const friNight = new Date(2026, 10, 27, 19, 0, 0);
  const adj2 = adjustToNextBusinessHour(friNight, { now: friNight });
  assert.equal(adj2.getDay(), 1); // Monday
  assert.equal(adj2.getDate(), 30);
  assert.equal(adj2.getHours(), 8);
  assert.equal(adj2.getMinutes(), 30);

  // Tuesday 2026-12-01 06:15 -> Tuesday 2026-12-01 08:30
  const tueEarly = new Date(2026, 11, 1, 6, 15, 0);
  const adj3 = adjustToNextBusinessHour(tueEarly, { now: new Date(2026, 11, 1, 6, 0, 0) });
  assert.equal(adj3.getDay(), 2); // Tuesday
  assert.equal(adj3.getDate(), 1);
  assert.equal(adj3.getHours(), 8);
  assert.equal(adj3.getMinutes(), 30);
});

test('getSmartSchedulePresets and formatters produce clean pt-BR labels', () => {
  const now = new Date(2026, 10, 29, 21, 0, 0);
  const presets = getSmartSchedulePresets(now);
  assert.ok(presets.length >= 5);
  assert.equal(presets[0].id, 'next_business');

  const inputs = toDateInputStrings(new Date(2026, 10, 30, 8, 30, 0));
  assert.equal(inputs.dateStr, '2026-11-30');
  assert.equal(inputs.timeStr, '08:30');

  const label = formatScheduledShortPtBr(new Date(2026, 10, 30, 8, 30, 0), now);
  assert.match(label, /Amanhã.*08:30/);

  const cd = formatScheduledCountdownPtBr(new Date(now.getTime() + 45 * 60 * 1000), now);
  assert.equal(cd, 'em 45 min');
});
