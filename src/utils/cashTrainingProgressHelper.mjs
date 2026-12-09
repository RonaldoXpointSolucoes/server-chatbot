export const CASH_TRAINING_PROGRESS_STORAGE_PREFIX = 'cash_recon_training_progress_v1_';

function slugifyIdentity(raw, fallback = 'default') {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9@._-]+/g, '_');
  return clean || fallback;
}

function normalizeSearchToken(raw) {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[-–—]+/g, ' ')
    .trim();
}

/**
 * Monta chave única em localStorage para isolar progresso de treinamento por loja e operador.
 * @param {string} tenantId
 * @param {string} userEmail
 */
export function buildCashTrainingStorageKey(tenantId, userEmail = '') {
  const tenantSlug = slugifyIdentity(tenantId, 'default_tenant');
  const userSlug = slugifyIdentity(userEmail, 'operador');
  return `${CASH_TRAINING_PROGRESS_STORAGE_PREFIX}${tenantSlug}_${userSlug}`;
}

/**
 * Normaliza estado bruto recuperado do armazenamento garantindo estrutura íntegra.
 * @param {any} raw
 */
export function normalizeCashTrainingProgress(raw) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  const seen = new Set();
  const completedLessonIds = [];
  if (Array.isArray(safe.completedLessonIds)) {
    for (const id of safe.completedLessonIds) {
      const cleanId = String(id || '').trim();
      if (cleanId && !seen.has(cleanId)) {
        seen.add(cleanId);
        completedLessonIds.push(cleanId);
      }
    }
  }

  return {
    completedLessonIds,
    lastLessonId: safe.lastLessonId ? String(safe.lastLessonId).trim() : null,
    speechEnabled: Boolean(safe.speechEnabled),
    updatedAt: safe.updatedAt ? String(safe.updatedAt) : null
  };
}

/**
 * Carrega com segurança o progresso de treinamento do operador.
 */
export function loadCashTrainingProgress(storage, tenantId, userEmail = '') {
  try {
    if (!storage || typeof storage.getItem !== 'function') {
      return normalizeCashTrainingProgress(null);
    }
    const rawText = storage.getItem(buildCashTrainingStorageKey(tenantId, userEmail));
    if (!rawText) return normalizeCashTrainingProgress(null);
    const parsed = JSON.parse(rawText);
    return normalizeCashTrainingProgress(parsed);
  } catch {
    return normalizeCashTrainingProgress(null);
  }
}

/**
 * Persiste progresso normalizado em localStorage sem lançar exceções.
 */
export function saveCashTrainingProgress(storage, tenantId, userEmail, progress) {
  const normalized = normalizeCashTrainingProgress({
    ...progress,
    updatedAt: new Date().toISOString()
  });
  try {
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(
        buildCashTrainingStorageKey(tenantId, userEmail),
        JSON.stringify(normalized)
      );
    }
  } catch {
    // Silencioso em ambientes com quota esgotada ou storage bloqueado
  }
  return normalized;
}

/**
 * Registra conclusão de uma aula evitando duplicidade.
 */
export function markTrainingLessonCompleted(progress, lessonId) {
  const base = normalizeCashTrainingProgress(progress);
  const cleanId = String(lessonId || '').trim();
  if (!cleanId) return base;
  const completedLessonIds = base.completedLessonIds.includes(cleanId)
    ? base.completedLessonIds
    : [...base.completedLessonIds, cleanId];

  return {
    ...base,
    completedLessonIds,
    lastLessonId: cleanId,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Restaura o estado inicial zerado mantendo compatibilidade do contrato.
 */
export function resetCashTrainingProgress() {
  return {
    completedLessonIds: [],
    lastLessonId: null,
    speechEnabled: false,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Filtra aulas por nível e pesquisa textual insensível a acentos/maiúsculas.
 */
export function filterTrainingLessons(lessons = [], { levelId = 'all', query = '' } = {}) {
  const cleanLevel = String(levelId || 'all').trim();
  const normalizedQuery = normalizeSearchToken(query);
  const queryTerms = normalizedQuery ? normalizedQuery.split(/\s+/).filter(Boolean) : [];

  return (Array.isArray(lessons) ? lessons : []).filter((lesson) => {
    if (!lesson) return false;
    if (cleanLevel && cleanLevel !== 'all' && lesson.levelId !== cleanLevel) {
      return false;
    }
    if (queryTerms.length === 0) return true;

    const stepText = Array.isArray(lesson.steps)
      ? lesson.steps.map((s) => `${s.title || ''} ${s.whatToDo || ''} ${s.whatToExpect || ''}`).join(' ')
      : '';
    const haystack = normalizeSearchToken(
      `${lesson.title || ''} ${lesson.summary || ''} ${(lesson.tags || []).join(' ')} ${stepText}`
    );
    return queryTerms.every((term) => haystack.includes(term));
  });
}

/**
 * Calcula estatísticas gerais e por nível para barra de progresso no topo e sidebar.
 */
export function computeTrainingCompletionStats(lessons = [], completedIds = []) {
  const list = Array.isArray(lessons) ? lessons : [];
  const completedSet = new Set(Array.isArray(completedIds) ? completedIds : []);
  const byLevel = {};

  for (const lesson of list) {
    const lvl = lesson?.levelId || 'outros';
    if (!byLevel[lvl]) {
      byLevel[lvl] = { total: 0, completed: 0, percent: 0 };
    }
    byLevel[lvl].total += 1;
    if (completedSet.has(lesson.id)) {
      byLevel[lvl].completed += 1;
    }
  }

  for (const lvl of Object.keys(byLevel)) {
    const item = byLevel[lvl];
    item.percent = item.total > 0 ? Math.round((item.completed / item.total) * 100) : 0;
  }

  const totalCount = list.length;
  const completedCount = list.filter((l) => completedSet.has(l.id)).length;
  const percent = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  return {
    totalCount,
    completedCount,
    percent,
    byLevel
  };
}

/**
 * Indica a próxima aula recomendada após a atual (ou próxima aula ainda não concluída).
 */
export function getNextRecommendedTrainingLesson(lessons = [], completedIds = [], currentLessonId = null) {
  const list = Array.isArray(lessons) ? lessons : [];
  if (list.length === 0) return null;
  const completedSet = new Set(Array.isArray(completedIds) ? completedIds : []);

  const currentIdx = currentLessonId ? list.findIndex((l) => l.id === currentLessonId) : -1;
  if (currentIdx >= 0) {
    for (let i = currentIdx + 1; i < list.length; i++) {
      if (!completedSet.has(list[i].id)) return list[i];
    }
  }

  for (const lesson of list) {
    if (!completedSet.has(lesson.id)) return lesson;
  }

  return null;
}

/**
 * Limita o zoom focal em telas estreitas (< 768px) para evitar cortes horizontais,
 * preservando integralmente os enquadramentos de Zoom-Out (< 1).
 */
export function resolveMobileSafeCameraTransform({ camera, isNarrowViewport }) {
  const safeCam = camera && typeof camera === 'object' ? camera : { scale: 1, originX: 50, originY: 50 };
  const rawScale = Number(safeCam.scale || 1);
  const rawOriginX = Number(safeCam.originX ?? 50);
  const rawOriginY = Number(safeCam.originY ?? 50);

  if (!isNarrowViewport) {
    return {
      scale: rawScale,
      originX: rawOriginX,
      originY: rawOriginY
    };
  }

  const clampedScale = rawScale < 1 ? rawScale : Math.min(rawScale, 1.04);
  const clampedOriginX = Math.max(28, Math.min(72, rawOriginX));
  const clampedOriginY = Math.max(22, Math.min(78, rawOriginY));

  return {
    scale: clampedScale,
    originX: clampedOriginX,
    originY: clampedOriginY
  };
}

/**
 * Interrompe qualquer narração de voz ativa sem lançar exceções caso a API não exista.
 */
export function cancelTrainingSpeechSafely(speechApi) {
  try {
    if (speechApi && typeof speechApi.cancel === 'function') {
      speechApi.cancel();
      return true;
    }
  } catch {
    // Ignora bloqueios de permissão ou ambiente sem Speech API
  }
  return false;
}

/**
 * Narra texto didático em pt-BR quando o usuário opta por áudio ligado e há suporte do navegador.
 */
export function speakTrainingTextSafely(speechApi, text, rate = 1, onEnd) {
  const cleanText = String(text || '').trim();
  if (!cleanText || !speechApi || typeof speechApi.speak !== 'function') {
    return false;
  }
  try {
    cancelTrainingSpeechSafely(speechApi);
    const utterance =
      typeof SpeechSynthesisUtterance === 'function'
        ? new SpeechSynthesisUtterance(cleanText)
        : { text: cleanText, lang: 'pt-BR', rate };
    utterance.lang = 'pt-BR';
    utterance.rate = Math.max(0.75, Math.min(1.5, Number(rate || 1)));
    if (typeof onEnd === 'function') {
      utterance.onend = () => {
        try {
          onEnd();
        } catch {
          // Ignora falha em callback pós-narração
        }
      };
    }
    speechApi.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

/**
 * Preserva referência idêntica de estado do badge de progresso quando não houve alteração real.
 */
export function mergeTrainingProgressBadge(prev, completed, total) {
  const nextCompleted = Number(completed || 0);
  const nextTotal = Number(total || 0);
  if (prev && prev.completed === nextCompleted && prev.total === nextTotal) {
    return prev;
  }
  return { completed: nextCompleted, total: nextTotal };
}

/**
 * Resolve o estado visual de foco/escurecimento de um container ou alvo no palco interativo,
 * garantindo que pais aninhados contendo o elemento em foco não propaguem opacity-40 aos filhos.
 */
export function resolveSpotlightBoxVisualState({
  id,
  childIds = [],
  spotlightTargetId = '',
  interactiveTargetId = '',
  phase = 'overview',
  isPracticeCompleted = false
} = {}) {
  const isTarget = Boolean(spotlightTargetId) && spotlightTargetId === id;
  const children = Array.isArray(childIds) ? childIds : [];
  const isInteractivePhase = phase === 'practice' && !isPracticeCompleted;
  const isPracticeTarget = isInteractivePhase && Boolean(interactiveTargetId) && interactiveTargetId === id;
  const containsFocusedChild =
    (Boolean(spotlightTargetId) && children.includes(spotlightTargetId)) ||
    (isInteractivePhase && Boolean(interactiveTargetId) && children.includes(interactiveTargetId));
  const hasSpotlight = Boolean(spotlightTargetId);
  const isFocused = phase !== 'overview' && (isTarget || isPracticeTarget);
  const shouldDim =
    phase !== 'overview' && hasSpotlight && !isTarget && !isPracticeTarget && !containsFocusedChild;

  return {
    isFocused,
    isPracticeTarget,
    containsFocusedChild,
    shouldDim
  };
}
