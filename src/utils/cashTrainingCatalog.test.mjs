import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CASH_TRAINING_LEVELS,
  CASH_TRAINING_SUBCATEGORIES,
  CASH_TRAINING_LESSONS,
  getTrainingCatalogOverview,
  findTrainingLessonById
} from './cashTrainingCatalog.mjs';

test('catálogo de treinamento cobre 4 níveis, 9 subcategorias populadas e 15 aulas únicas da Conferência Caixa', () => {
  assert.deepEqual(
    CASH_TRAINING_LEVELS.map((l) => l.id),
    ['primeiros_passos', 'basico', 'medio', 'avancado']
  );
  assert.equal(CASH_TRAINING_SUBCATEGORIES.length, 9);
  assert.equal(CASH_TRAINING_LESSONS.length, 15);

  const uniqueIds = new Set(CASH_TRAINING_LESSONS.map((l) => l.id));
  assert.equal(uniqueIds.size, 15);

  const validLevels = new Set(CASH_TRAINING_LEVELS.map((l) => l.id));
  const validSubcats = new Set(CASH_TRAINING_SUBCATEGORIES.map((s) => s.id));
  const lessonsPerSubcat = new Map();

  for (const lesson of CASH_TRAINING_LESSONS) {
    assert.ok(validLevels.has(lesson.levelId), `Nível inválido em ${lesson.id}`);
    assert.ok(validSubcats.has(lesson.subcategoryId), `Subcategoria inválida em ${lesson.id}`);
    lessonsPerSubcat.set(lesson.subcategoryId, (lessonsPerSubcat.get(lesson.subcategoryId) || 0) + 1);
    assert.ok(lesson.title.length >= 10, `Título curto em ${lesson.id}`);
    assert.ok(lesson.steps.length >= 4, `Aula ${lesson.id} precisa de pelo menos 4 passos`);
    assert.ok(lesson.navigateTarget && lesson.navigateTarget.area, `navigateTarget ausente em ${lesson.id}`);

    const hasZoomOutOverview = lesson.steps.some((st) => st.phase === 'overview' && st.camera.scale < 1);
    const hasZoomInFocus = lesson.steps.some((st) => st.camera.scale >= 1.15 && Boolean(st.spotlightTargetId));
    const practiceSteps = lesson.steps.filter((st) => st.phase === 'practice');

    assert.ok(hasZoomOutOverview, `Aula ${lesson.id} precisa de Zoom-Out overview`);
    assert.ok(hasZoomInFocus, `Aula ${lesson.id} precisa de Zoom-In focal com spotlight`);
    assert.equal(practiceSteps.length, 1, `Aula ${lesson.id} deve possuir 1 etapa prática`);
    assert.ok(practiceSteps[0].interactiveTargetId, `Etapa prática de ${lesson.id} exige interactiveTargetId`);

    for (const st of lesson.steps) {
      assert.ok(st.whatToDo.trim().length >= 8, `whatToDo vazio em ${lesson.id}/${st.id}`);
      assert.ok(st.whatToExpect.trim().length >= 8, `whatToExpect vazio em ${lesson.id}/${st.id}`);
      assert.ok(st.durationMs >= 1500, `durationMs muito curto em ${lesson.id}/${st.id}`);
    }
  }

  for (const sub of CASH_TRAINING_SUBCATEGORIES) {
    assert.ok((lessonsPerSubcat.get(sub.id) || 0) >= 1, `Subcategoria vazia encontrada: ${sub.id}`);
  }

  const overview = getTrainingCatalogOverview();
  assert.equal(overview.totalCount, 15);
  assert.equal(findTrainingLessonById(CASH_TRAINING_LESSONS[0].id)?.id, CASH_TRAINING_LESSONS[0].id);
  assert.equal(findTrainingLessonById('inexistente'), null);
});
