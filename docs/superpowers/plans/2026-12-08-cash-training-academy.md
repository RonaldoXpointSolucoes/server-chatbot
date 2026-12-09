# Academia de Treinamento Interativo (Conferência Caixa) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Construir um estúdio interativo de treinamento operacional (`🎓 Treinamento`) no cabeçalho da Conferência Caixa que reproduz cenas animadas tipo vídeo com Zoom-Out panorâmico, Zoom-In com spotlight, cursor guiado, comparativo "O que fazer × Resultado esperado", etapa prática segura ("Sua Vez") e ponte direta para a tela real, cobrindo 100% do módulo em 4 níveis e 15 aulas.

**Architecture:** Um motor declarativo de storyboards (`CashTrainingModal` + `CashTrainingStage` usando `framer-motion`) dirigido por um catálogo puro em ES Modules (`cashTrainingCatalog.mjs`) e utilitários de progresso/busca isolados em `localStorage` (`cashTrainingProgressHelper.mjs`). Os renderizadores de cena do palco simulado reutilizam os selos SVG oficiais de `CashSourceBadge.tsx` sobre dados de exemplo seguros, evitando dependência de caixa real aberto e integrando-se em leitura/navegação segura em `CashReconciliationPage.tsx`.

**Tech Stack:** React 18.3, TypeScript, Tailwind CSS, `framer-motion` (`^12.38.0`), `lucide-react`, Web Speech API (`speechSynthesis` opcional), Node Test Runner (`node:test`), Vite + `scripts/check-tdz.cjs`.

**Spec:** [2026-12-08-cash-training-academy-design.md](file:///c:/Users/NOTE-%28FORM%2902JUL26/Documents/Projetos/Antigravity/ChatBoot/docs/superpowers/specs/2026-12-08-cash-training-academy-design.md)

## Global Constraints

- Escopo estritamente Frontend: zero alterações em `/server/` e zero migrações SQL obrigatórias no Supabase.
- Idioma padrão de comunicação, cópia didática e síntese de voz: Português do Brasil (`pt-BR`).
- Uso exclusivo do pacote `framer-motion` já presente em `package.json` (`^12.38.0`); não instalar dependências externas nem incluir vídeos binários `.mp4`.
- Persistência em `localStorage` sob prefixo `cash_recon_training_progress_v1_{tenantSlug}_{userSlug}`, degradando com segurança quando `storage` ou `window.speechSynthesis` não estiverem disponíveis.
- Responsividade fluida Mobile-First sem rolagem horizontal (`overflow-x-hidden` / `overflow-hidden` na viewport da câmera), botões com área mínima ergonômica (`min-h-[42px]`) e feedback háptico (`active:scale-95`).
- Preservação integral da lógica de negócios e segurança dos dados: fechar ou navegar pelo treinamento (`Abrir na Tela Real`) nunca dispara mutações contábeis nem salva sessões reais automaticamente.

## Review Focus

- **SpeechSynthesis ausente ou travado em navegação rápida:** em dispositivos/headless sem `window.speechSynthesis` ou quando o aluno clica rápido em `Próximo` / `Esc`, o player deve cancelar falas pendentes em `try/catch` sem lançar exceção nem deixar áudio tocando após fechar o modal. *(Coberto em Task 2 + Task 4.)*
- **Escala de Zoom-In cortando alvos em celulares estreitos (`375px`):** aplicar `scale: 1.35` no mobile cortaria bordas de botões/cards; `resolveMobileSafeCameraTransform` limita o zoom em telas `< 768px` mantendo o alvo legível dentro da viewport. *(Coberto em Task 2.)*
- **Busca com acentos ou caixa mista no menu de aulas:** usuário iniciante digita `"balcao"`, `"cartao"`, `"nao pdv"` ou `"formula"` sem acentos; `filterTrainingLessons` normaliza strings com NFD removendo diacríticos. *(Coberto em Task 2.)*
- **Ponte `"Abrir na Tela Real"` quando está no Dashboard (`!reconciliationResult`):** aulas exclusivas do Workspace (`espelho`, `sugestoes`, `auditoria`, `ia`) não devem abrir tela quebrada ou modal vazio quando não há conferência aberta; devem orientar via `notifyToast` e posicionar o usuário no fluxo seguro inicial. *(Coberto em Task 4.)*
- **Conclusão duplicada ou progresso corrompido em `localStorage`:** JSON inválido no storage ou cliques repetidos no alvo prático `"Sua Vez"` nunca devem quebrar o cálculo de `%` ou duplicar IDs em `completedLessonIds`. *(Coberto em Task 2.)*

---

### Task 1: Catálogo Declarativo em 4 Níveis (15 Aulas) & Testes Estruturais

**Files:**
- Create: `src/utils/cashTrainingCatalog.mjs`
- Test: `src/utils/cashTrainingCatalog.test.mjs`

**Interfaces:**
- Consumes: nenhum módulo externo (ES Module puro para compatibilidade direta com Vite e `node:test`).
- Produces (`src/utils/cashTrainingCatalog.mjs`):
  - `CASH_TRAINING_LEVELS`: array de 4 níveis (`id: 'primeiros_passos' | 'basico' | 'medio' | 'avancado'`, `label`, `subtitle`, `badgeTone`)
  - `CASH_TRAINING_SUBCATEGORIES`: array de 10 subcategorias (`id`, `levelId`, `label`, `order`)
  - `CASH_TRAINING_LESSONS`: array de 15 aulas estruturadas (`id`, `levelId`, `subcategoryId`, `order`, `title`, `summary`, `estimatedSeconds`, `tags`, `sceneVariant`, `navigateTarget`, `steps[]` com `camera`, `spotlightTargetId`, `cursor`, `whatToDo`, `whatToExpect`, `sceneState`, `interactiveTargetId`)
  - `getTrainingCatalogOverview()` -> `{ levels, subcategories, lessons, totalCount }`
  - `findTrainingLessonById(lessonId)` -> `lesson | null`

- [ ] **Step 1: Escrever o teste estrutural falhando em `src/utils/cashTrainingCatalog.test.mjs`**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CASH_TRAINING_LEVELS,
  CASH_TRAINING_SUBCATEGORIES,
  CASH_TRAINING_LESSONS,
  getTrainingCatalogOverview,
  findTrainingLessonById
} from './cashTrainingCatalog.mjs';

test('catálogo de treinamento cobre 4 níveis, 10 subcategorias e 15 aulas únicas da Conferência Caixa', () => {
  assert.deepEqual(
    CASH_TRAINING_LEVELS.map((l) => l.id),
    ['primeiros_passos', 'basico', 'medio', 'avancado']
  );
  assert.equal(CASH_TRAINING_SUBCATEGORIES.length, 10);
  assert.equal(CASH_TRAINING_LESSONS.length, 15);

  const uniqueIds = new Set(CASH_TRAINING_LESSONS.map((l) => l.id));
  assert.equal(uniqueIds.size, 15);

  const validLevels = new Set(CASH_TRAINING_LEVELS.map((l) => l.id));
  const validSubcats = new Set(CASH_TRAINING_SUBCATEGORIES.map((s) => s.id));

  for (const lesson of CASH_TRAINING_LESSONS) {
    assert.ok(validLevels.has(lesson.levelId), `Nível inválido em ${lesson.id}`);
    assert.ok(validSubcats.has(lesson.subcategoryId), `Subcategoria inválida em ${lesson.id}`);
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

  const overview = getTrainingCatalogOverview();
  assert.equal(overview.totalCount, 15);
  assert.equal(findTrainingLessonById(CASH_TRAINING_LESSONS[0].id)?.id, CASH_TRAINING_LESSONS[0].id);
  assert.equal(findTrainingLessonById('inexistente'), null);
});
```

- [ ] **Step 2: Rodar o teste para confirmar falha (RED)**

Run: `node --test src/utils/cashTrainingCatalog.test.mjs`
Expected: FAIL com `ERR_MODULE_NOT_FOUND` para `cashTrainingCatalog.mjs`.

- [ ] **Step 3: Implementar `src/utils/cashTrainingCatalog.mjs`**

Definir `CASH_TRAINING_LEVELS`, `CASH_TRAINING_SUBCATEGORIES`, `CASH_TRAINING_LESSONS` (todas as 15 aulas da Seção 3 da Spec com cópia clara para leigos em `"O que fazer"` e `"Resultado esperado"`, keyframes de `overview` Zoom-Out `scale: 0.80` ➔ `focus`/`action` Zoom-In `scale: 1.24–1.35` ➔ `outcome` ➔ `practice` `"Sua Vez"`, e `sceneVariant` correspondente a cada área: Dashboard, Modo Resumido/Detalhado, Upload/Checklist, Senha/Data Errada/Duplicados, Veredito + Selos `PDV/Mesa/Delivery/Balcão`, Gaveta/`Só Sangria`, Express/PAYGO D+1, PIX Não-PDV, Sugestões 1:N, Tabela Lado a Lado + Raio-X Deduplicado, Justificativas de Gaveta, Agenda Cross-Dias, Taxas MDR/Fórmula 1/IA, e Forçar 100%/Recalcular/Trocar Caixa/WhatsApp/PDF), além de `getTrainingCatalogOverview()` e `findTrainingLessonById(lessonId)`.

- [ ] **Step 4: Rodar os testes para confirmar sucesso (GREEN)**

Run: `node --test src/utils/cashTrainingCatalog.test.mjs`
Expected: PASS (1/1 suíte, todas as 15 aulas validadas).

---

### Task 2: Utilitário de Progresso, Busca Sem Acentos, Câmera Responsiva & Voz Segura

**Files:**
- Create: `src/utils/cashTrainingProgressHelper.mjs`
- Test: `src/utils/cashTrainingProgressHelper.test.mjs`

**Interfaces:**
- Consumes: `CASH_TRAINING_LEVELS`, `CASH_TRAINING_LESSONS` de `src/utils/cashTrainingCatalog.mjs`.
- Produces (`src/utils/cashTrainingProgressHelper.mjs`):
  - `CASH_TRAINING_PROGRESS_STORAGE_PREFIX`
  - `buildCashTrainingStorageKey(tenantId, userEmail)` -> `string`
  - `normalizeCashTrainingProgress(raw)` -> `{ completedLessonIds: string[], lastLessonId: string | null, speechEnabled: boolean, updatedAt: string | null }`
  - `loadCashTrainingProgress(storage, tenantId, userEmail)`
  - `saveCashTrainingProgress(storage, tenantId, userEmail, progress)`
  - `markTrainingLessonCompleted(progress, lessonId)`
  - `resetCashTrainingProgress()`
  - `filterTrainingLessons(lessons, { levelId, query })`
  - `computeTrainingCompletionStats(lessons, completedIds)` -> `{ totalCount, completedCount, percent, byLevel: Record<string, { total, completed, percent }> }`
  - `getNextRecommendedTrainingLesson(lessons, completedIds, currentLessonId)` -> `lesson | null`
  - `resolveMobileSafeCameraTransform({ camera, isNarrowViewport })` -> `{ scale: number, originX: number, originY: number }`
  - `speakTrainingStepText defense`: `speakTrainingTextSafely(speechApi, text)` & `cancelTrainingSpeechSafely(speechApi)`

- [ ] **Step 1: Escrever os testes unitários cobrindo todos os casos em `src/utils/cashTrainingProgressHelper.test.mjs`**

Cobrir:
1. Chaves isoladas por `(tenantId, userEmail)` e resiliência a `localStorage` ausente ou JSON corrompido (correspondendo ao Review Focus);
2. `markTrainingLessonCompleted` não duplica IDs e atualiza `lastLessonId`;
3. `filterTrainingLessons` busca ignorando acentos e maiúsculas (`"balcao"`, `"nao-pdv"`, `"formula"`) e combina com `levelId`;
4. `computeTrainingCompletionStats` calcula `%` total e por nível corretamente (`0%` a `100%`);
5. `getNextRecommendedTrainingLesson` prioriza próxima aula pendente em ordem de trilha;
6. `resolveMobileSafeCameraTransform` reduz Zoom-In excessivo (`>= 1.25` ➔ `<= 1.14`) quando `isNarrowViewport === true`, mantendo Zoom-Out (`< 1`) intacto;
7. `speakTrainingTextSafely` / `cancelTrainingSpeechSafely` cancelam falas anteriores e nunca lançam erro quando `speechSynthesis` é `undefined` ou lança exceção.

- [ ] **Step 2: Rodar o teste para confirmar falha (RED)**

Run: `node --test src/utils/cashTrainingProgressHelper.test.mjs`
Expected: FAIL com `ERR_MODULE_NOT_FOUND` para `cashTrainingProgressHelper.mjs`.

- [ ] **Step 3: Implementar `src/utils/cashTrainingProgressHelper.mjs`**

Implementar todas as funções puras documentadas acima com tratamento defensivo em `try/catch` para storage e Speech API.

- [ ] **Step 4: Rodar os testes para confirmar sucesso (GREEN)**

Run: `node --test src/utils/cashTrainingProgressHelper.test.mjs`
Expected: PASS com todos os casos verdes (`0` falhas).

---

### Task 3: Palco Cinema Sandbox Animado (`CashTrainingStage.tsx`)

**Files:**
- Create: `src/components/cash-reconciliation/CashTrainingStage.tsx`
- Modify: nenhum arquivo existente alterado aqui.

**Interfaces:**
- Consumes:
  - `framer-motion` (`motion`, `AnimatePresence`)
  - `PdvSourceBadge`, `PdvModuleBadge`, `PixLogoBadge`, `RedeLogoBadge`, `C6PayLogoBadge`, `BankOfxLogoBadge`, `CashOriginStatusPill` de `src/components/cash-reconciliation/CashSourceBadge.tsx`
  - `resolveMobileSafeCameraTransform` de `src/utils/cashTrainingProgressHelper.mjs`
- Produces (`src/components/cash-reconciliation/CashTrainingStage.tsx`):
  - Componente exportado `CashTrainingStage`: props `{ lesson, step, stepIndex, isNarrowViewport, isPracticeCompleted, onCompletePracticeStep }`

- [ ] **Step 1: Estruturar `<SpotlightTarget />`, `<TrainingCursor />` e os renderizadores vetoriais por família de cena**

Criar helpers internos limpos dentro de `CashTrainingStage.tsx` (sem duplicação de código):
- **`SpotlightBox`**: envolve cada bloco interativo da miniatura (`id === spotlightTargetId`), aplicando foco elevado (`ring-2 ring-[#00a884] shadow-[0_0_24px_rgba(0,168,132,0.35)] opacity-100`), opacidade reduzida (`opacity-45`) nos demais quando um foco específico está ativo (e tudo `opacity-100` na batida `overview`), e quando `step.phase === 'practice' && id === step.interactiveTargetId && !isPracticeCompleted` torna-se clicável com pulso `"Clique aqui!"` chamando `onCompletePracticeStep()`.
- **`TrainingCursor`**: ponteiro SVG animado via `motion.div` posicionado por `(cursor.xPct%, cursor.yPct%)` com onda circular de clique em `mode === 'click'`, badge de arquivos arrastados em `mode === 'drag'`, e etiqueta de digitação em `mode === 'type'`.
- **Renderizadores de Cena Fiel ao Design System**: agrupar em 4 blocos coesos parametrizados por `lesson.sceneVariant` e `step.sceneState`:
  1. **Visão Dashboard & Modos (`dashboard`, `mode_toggle`)**: espelha KPIs do painel executivo, trocador `[⚡ Resumido | 🔬 Detalhado]`, barra compacta de arquivos e painel de urgências vs abas detalhadas;
  2. **Arquivos, Checklist, Senha & Erros (`upload_checklist`, `password_wrong_day`)**: miniatura de dropzone com 10 arquivos, barra `Checklist 10/10`, modal de senha com asteriscos + checkbox `"Memorizar senha fixa"`, alerta pulsante `"Data errada"` e descarte de duplicado;
  3. **Leitura de Saldos, Express, Gaveta & Não-PDV (`health_badges`, `drawer_close`, `express_paygo`, `non_pdv_pix`)**: selos reais `[PDV] [Mesa/Delivery/Balcão] [C6 Bank] [rede] [C6 Pay] [PIX]`, veredito `+R$ 1.135,08 -> R$ 0,00`, Saúde `83% -> 100%`, campo gaveta/`Só Sangria`, PAYGO D+1 OFX e alerta `X POINT ST / LTDA` com botões `Não é PDV` e `Sempre Ignorar`;
  4. **Conciliação Avançada, Agenda, Auditoria & Entrega (`suggestions_card`, `side_table_xray`, `drawer_outflows`, `agenda_cross_day`, `mdr_formula_ai`, `forced_export`)**: cartão `Troca de Forma / 1:N`, tabela lado a lado + Raio-X `DELIVERY #9` (com apenas 1 evento de desconto limpo), justificativas de gaveta, Agenda Cross-Dias com abatimento parcial, comparador de taxas Rede vs C6 Pay + Fórmula 1 + Auditor IA, `Forçar 100%`, `Recalcular`, `Trocar Caixa`, WhatsApp e PDF.

- [ ] **Step 2: Aplicar câmera `motion.div` com `resolveMobileSafeCameraTransform`**

Garantir viewport `overflow-hidden`, `transformOrigin` fluido e transição spring suave alternando de `scale: 0.80` (`overview` Zoom-Out) para `scale: 1.25–1.35` (`focus`/`action`) e `scale: 1.0–1.15` (`outcome`).

- [ ] **Step 3: Verificar compilação TypeScript de `CashTrainingStage.tsx`**

Run: `npx tsc --noEmit`
Expected: saída com código `0`.

---

### Task 4: Modal Studio (`CashTrainingModal.tsx`), Integração no Cabeçalho (`CashReconciliationPage.tsx`) & Validação Final

**Files:**
- Create: `src/components/cash-reconciliation/CashTrainingModal.tsx`
- Modify: `src/pages/CashReconciliationPage.tsx:20-35, 110-125, 210-245, 2170-2240, 2905-2960`

**Interfaces:**
- Consumes:
  - `getTrainingCatalogOverview`, `findTrainingLessonById` de `src/utils/cashTrainingCatalog.mjs`
  - `loadCashTrainingProgress`, `saveCashTrainingProgress`, `markTrainingLessonCompleted`, `resetCashTrainingProgress`, `filterTrainingLessons`, `computeTrainingCompletionStats`, `getNextRecommendedTrainingLesson`, `speakTrainingTextSafely`, `cancelTrainingSpeechSafely` de `src/utils/cashTrainingProgressHelper.mjs`
  - `CashTrainingStage` de `./CashTrainingStage`
  - `CashWorkbenchTabKey` de `./CashReconciliationWorkbench`
- Produces:
  - `CashTrainingModal`: props `{ isOpen, tenantId, userEmail, hasLoadedSession, onClose, onNavigateRealTarget }`
  - Em `CashReconciliationPage.tsx`: botão **`🎓 Treinamento`** no topo + callback `handleNavigateFromTraining(target)`

- [ ] **Step 1: Criar `src/components/cash-reconciliation/CashTrainingModal.tsx`**

Incluir:
- Portal modal com bloqueio de propagação de clique, fechamento via `Esc` e limpeza de timers + `cancelTrainingSpeechSafely` no unmount;
- Sidebar responsiva: 4 abas de nível (*Primeiros Passos*, *Básico*, *Médio*, *Avançado*) + opção *Todos*, busca sem acentos, subcategorias agrupadas com badge `✓ Concluída` e progresso geral/por nível;
- Player inferior tipo vídeo: `▶ Play / ⏸ Pause`, `⏮ Anterior`, `⏭ Próximo`, pontos clicáveis da linha do tempo, seletor de velocidade (`0.75×`, `1×`, `1.5×`), botão `🔊 Narrar / 🔇 Mudo`, botão `Repetir Aula` e avançar para **"Próxima Aula"** ao concluir;
- Timer automático em `useEffect` que avança de batida em batida até o passo `'practice'`, pausando automaticamente para o aluno clicar no elemento iluminado no palco ("Sua Vez") — com botão alternativo *"Já entendi, concluir etapa"* para acessibilidade;
- Faixa fixa didática: **👉 O que você faz** × **✅ Resultado esperado** + botão **`Abrir esta área na tela real`**.

- [ ] **Step 2: Integrar botão `🎓 Treinamento` e ponte segura em `src/pages/CashReconciliationPage.tsx`**

Incluir no `CashReconciliationPage.tsx`:
- Estado `trainingOpen` (`useState(false)`) e leitura inicial de `loadCashTrainingProgress` via `useMemo` reativo a `(tenantId, currentUserEmail)` (ou estado sincronizado ao fechar o modal para refletir `X/15` ao vivo no badge do botão!);
- Botão **`🎓 Treinamento`** no cabeçalho superior (antes/ao lado de `Agenda` e `Trocar Caixa`), visível tanto em `dashboard` quanto em `workspace`;
- Função `handleNavigateFromTraining(target)`:
  - Fecha `setTrainingOpen(false)`;
  - Se `target.area === 'dashboard'`, chama `setViewMode('dashboard')`;
  - Se `target.area === 'agenda'`, chama `setAgendaModalState({ isOpen: true })`;
  - Se `target.area === 'workspace'`: se `!reconciliationResult` e a lição exige uma conferência aberta (`target.requiresLoadedSession`), muda para `'workspace'` + emite `notifyToast('Suba os arquivos do dia ou abra um caixa salvo no Histórico para praticar esta área na tela real.', 'info')`; se houver conferência, aplica apenas `handleChangeWorkspaceDisplayMode(target.displayMode)` / `openDetailedAt(target.tab, target.mirrorKey)` / `setOpenChecklistNonce` / `setHealthRoadmapOpen` conforme o `target` sem alterar saldos!

- [ ] **Step 3: Validar ESLint, TypeScript, Guardrail TDZ, Build e Suíte Completa de Testes**

Run: `npx eslint src/utils/cashTrainingCatalog.mjs src/utils/cashTrainingCatalog.test.mjs src/utils/cashTrainingProgressHelper.mjs src/utils/cashTrainingProgressHelper.test.mjs src/components/cash-reconciliation/CashTrainingStage.tsx src/components/cash-reconciliation/CashTrainingModal.tsx src/pages/CashReconciliationPage.tsx ; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npx tsc --noEmit ; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; npm run build ; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }; node --test src/utils/*.test.mjs`
Expected: ESLint `0` erros nos novos componentes, `tsc --noEmit` saída `0`, `[TDZ Guardrail Passed]`, Vite build `✓`, `100%` dos testes passando em `src/utils/*.test.mjs`.

- [ ] **Step 4: Verificar `git status -s` garantindo zero alteração em `/server/`**

Run: `git status -s`
Expected: apenas arquivos Frontend esperados, sem mudanças no diretório `server/` geradas por esta implementação.

---

## Self-Review Check (Against Spec)
1. **Cobertura da Spec**: Todas as seções (Botão no topo, Estúdio 3 zonas, 4 níveis, 10 subcategorias, 15 aulas, Zoom-Out/Zoom-In + Spotlight + Cursor, "O que fazer × Resultado esperado", "Sua Vez", voz opcional pt-BR, ponte segura tela real, progresso em `localStorage`, mobile/tablet/desktop) têm Tasks e Testes exatos.
2. **Consistência de Assinaturas**: Todos os nomes exportados (`CASH_TRAINING_LEVELS`, `CASH_TRAINING_LESSONS`, `loadCashTrainingProgress`, `resolveMobileSafeCameraTransform`, `CashTrainingStage`, `CashTrainingModal`) coincidem exatamente entre as Tasks 1–4.
3. **Sem placeholders**: Zero "TBD"/"TODO"; cada passo aponta caminho, comando e verificação concreta.
