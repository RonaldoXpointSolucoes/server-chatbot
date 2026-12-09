import test from 'node:test';
import assert from 'node:assert/strict';
import { CASH_TRAINING_LESSONS } from './cashTrainingCatalog.mjs';
import {
  CASH_TRAINING_PROGRESS_STORAGE_PREFIX,
  buildCashTrainingStorageKey,
  normalizeCashTrainingProgress,
  loadCashTrainingProgress,
  saveCashTrainingProgress,
  markTrainingLessonCompleted,
  resetCashTrainingProgress,
  filterTrainingLessons,
  computeTrainingCompletionStats,
  getNextRecommendedTrainingLesson,
  resolveMobileSafeCameraTransform,
  speakTrainingTextSafely,
  cancelTrainingSpeechSafely,
  mergeTrainingProgressBadge,
  resolveSpotlightBoxVisualState
} from './cashTrainingProgressHelper.mjs';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    }
  };
}

test('buildCashTrainingStorageKey isola progresso por tenant e email de operador', () => {
  const k1 = buildCashTrainingStorageKey('tenant-a', 'Ronaldo.Clemente@gmail.com');
  const k2 = buildCashTrainingStorageKey('tenant-b', 'ronaldo.clemente@gmail.com');
  const k3 = buildCashTrainingStorageKey('tenant-a', 'marcela@loja.com');

  assert.ok(k1.startsWith(CASH_TRAINING_PROGRESS_STORAGE_PREFIX));
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
});

test('loadCashTrainingProgress e saveCashTrainingProgress lidam com JSON inválido, storage ausente e conclusão sem duplicar IDs', () => {
  const key = buildCashTrainingStorageKey('tenant-x', 'op@loja.com');
  const corruptStorage = createMemoryStorage({ [key]: '{json quebrado' });
  const fallback = loadCashTrainingProgress(corruptStorage, 'tenant-x', 'op@loja.com');
  assert.deepEqual(fallback.completedLessonIds, []);
  assert.equal(fallback.speechEnabled, false);

  assert.deepEqual(loadCashTrainingProgress(undefined, 'tenant-x', 'op@loja.com').completedLessonIds, []);

  let p = markTrainingLessonCompleted(fallback, 'pp_dashboard_overview');
  p = markTrainingLessonCompleted(p, 'pp_dashboard_overview'); // duplicata ignorada
  p = markTrainingLessonCompleted(p, 'bas_drawer_close_box');
  assert.deepEqual(p.completedLessonIds, ['pp_dashboard_overview', 'bas_drawer_close_box']);
  assert.equal(p.lastLessonId, 'bas_drawer_close_box');

  const storage = createMemoryStorage();
  saveCashTrainingProgress(storage, 'tenant-x', 'op@loja.com', p);
  const reloaded = loadCashTrainingProgress(storage, 'tenant-x', 'op@loja.com');
  assert.deepEqual(reloaded.completedLessonIds, ['pp_dashboard_overview', 'bas_drawer_close_box']);

  const normalized = normalizeCashTrainingProgress({
    completedLessonIds: ['a', 'a', '', null],
    speechEnabled: true
  });
  assert.deepEqual(normalized.completedLessonIds, ['a']);
  assert.equal(normalized.speechEnabled, true);

  const reset = resetCashTrainingProgress();
  assert.deepEqual(reset.completedLessonIds, []);
  assert.equal(reset.lastLessonId, null);
});

test('filterTrainingLessons filtra por nível e busca sem acentos', () => {
  const all = CASH_TRAINING_LESSONS;
  const onlyMedium = filterTrainingLessons(all, { levelId: 'medio', query: '' });
  assert.ok(onlyMedium.length > 0);
  assert.ok(onlyMedium.every((l) => l.levelId === 'medio'));

  const byAccentlessQuery = filterTrainingLessons(all, { levelId: 'all', query: 'nao pdv' });
  assert.ok(byAccentlessQuery.some((l) => l.id === 'med_non_pdv_pix_filter'));

  const byHyphenQuery = filterTrainingLessons(all, { levelId: 'all', query: 'nao-pdv' });
  assert.ok(byHyphenQuery.some((l) => l.id === 'med_non_pdv_pix_filter'));

  const byModuleQuery = filterTrainingLessons(all, { levelId: 'all', query: 'balcao' });
  assert.ok(byModuleQuery.length >= 1);

  const byFormulaQuery = filterTrainingLessons(all, { levelId: 'avancado', query: 'formula' });
  assert.ok(byFormulaQuery.some((l) => l.id === 'adv_mdr_formula_ai'));
});

test('computeTrainingCompletionStats e getNextRecommendedTrainingLesson acompanham evolução real', () => {
  const statsEmpty = computeTrainingCompletionStats(CASH_TRAINING_LESSONS, []);
  assert.equal(statsEmpty.totalCount, 15);
  assert.equal(statsEmpty.completedCount, 0);
  assert.equal(statsEmpty.percent, 0);

  const ppIds = CASH_TRAINING_LESSONS.filter((l) => l.levelId === 'primeiros_passos').map((l) => l.id);
  const statsPpDone = computeTrainingCompletionStats(CASH_TRAINING_LESSONS, ppIds);
  assert.equal(statsPpDone.completedCount, ppIds.length);
  assert.equal(statsPpDone.byLevel.primeiros_passos.percent, 100);
  assert.equal(statsPpDone.byLevel.basico.completed, 0);

  const nextAfterPp = getNextRecommendedTrainingLesson(
    CASH_TRAINING_LESSONS,
    ppIds,
    ppIds[ppIds.length - 1]
  );
  assert.equal(nextAfterPp?.levelId, 'basico');

  const allIds = CASH_TRAINING_LESSONS.map((l) => l.id);
  assert.equal(getNextRecommendedTrainingLesson(CASH_TRAINING_LESSONS, allIds, allIds[0]), null);
});

test('resolveMobileSafeCameraTransform protege celulares contra zoom excessivo preservando zoom-out', () => {
  const zoomOutMobile = resolveMobileSafeCameraTransform({
    camera: { scale: 0.8, originX: 50, originY: 50 },
    isNarrowViewport: true
  });
  assert.equal(zoomOutMobile.scale, 0.8);

  const zoomInMobile = resolveMobileSafeCameraTransform({
    camera: { scale: 1.35, originX: 82, originY: 24 },
    isNarrowViewport: true
  });
  assert.ok(zoomInMobile.scale <= 1.04);
  assert.ok(zoomInMobile.originX <= 72 && zoomInMobile.originX >= 28);

  const desktopUnchanged = resolveMobileSafeCameraTransform({
    camera: { scale: 1.32, originX: 82, originY: 24 },
    isNarrowViewport: false
  });
  assert.equal(desktopUnchanged.scale, 1.32);
  assert.equal(desktopUnchanged.originX, 82);
});

test('speakTrainingTextSafely e cancelTrainingSpeechSafely degradam com segurança sem API de voz ou em erro', () => {
  assert.equal(cancelTrainingSpeechSafely(undefined), false);
  assert.equal(speakTrainingTextSafely(undefined, 'Olá'), false);

  let cancelled = 0;
  const spoke = [];
  const fakeSpeech = {
    cancel() {
      cancelled += 1;
    },
    speak(utterance) {
      spoke.push(utterance.text);
    }
  };

  assert.equal(speakTrainingTextSafely(fakeSpeech, 'Clique em Não é PDV'), true);
  assert.equal(cancelled, 1);
  assert.deepEqual(spoke, ['Clique em Não é PDV']);

  const brokenSpeech = {
    cancel() {
      throw new Error('blocked');
    },
    speak() {
      throw new Error('blocked');
    }
  };
  assert.equal(cancelTrainingSpeechSafely(brokenSpeech), false);
  assert.equal(speakTrainingTextSafely(brokenSpeech, 'Teste'), false);
});

test('mergeTrainingProgressBadge mantém referência idêntica quando valores não mudam (anti-loop)', () => {
  const prev = { completed: 3, total: 15 };
  assert.equal(mergeTrainingProgressBadge(prev, 3, 15), prev);
  assert.deepEqual(mergeTrainingProgressBadge(prev, 4, 15), { completed: 4, total: 15 });
});

test('resolveSpotlightBoxVisualState impede pai aninhado de escurecer filho focado ou alvo de prática', () => {
  const parentWithTargetedChild = resolveSpotlightBoxVisualState({
    id: 'mode_screen',
    childIds: ['mode_switcher_pill', 'mode_summary_urgency'],
    spotlightTargetId: 'mode_switcher_pill',
    interactiveTargetId: 'mode_switcher_pill',
    phase: 'practice',
    isPracticeCompleted: false
  });
  assert.equal(parentWithTargetedChild.shouldDim, false);
  assert.equal(parentWithTargetedChild.isPracticeTarget, false);

  const unrelatedSibling = resolveSpotlightBoxVisualState({
    id: 'other_panel',
    childIds: [],
    spotlightTargetId: 'mode_switcher_pill',
    interactiveTargetId: 'mode_switcher_pill',
    phase: 'practice',
    isPracticeCompleted: false
  });
  assert.equal(unrelatedSibling.shouldDim, true);

  const targetLeaf = resolveSpotlightBoxVisualState({
    id: 'mode_switcher_pill',
    childIds: [],
    spotlightTargetId: 'mode_switcher_pill',
    interactiveTargetId: 'mode_switcher_pill',
    phase: 'practice',
    isPracticeCompleted: false
  });
  assert.equal(targetLeaf.isPracticeTarget, true);
  assert.equal(targetLeaf.shouldDim, false);
});
