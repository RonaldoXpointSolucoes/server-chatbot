# Explorador Raio-X de Relatórios, Analisador do Fechamento Cego & Virada 01h Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Entregar o explorador unificado e filtrável de todos os 10 relatórios importados (`📊 Raio-X Relatórios`), o analisador forense de diferenças no dinheiro do `fechamento_cego` (`-159,23` vs `506,50` = `+665,73`) com Caça-Semelhanças multi-relatório, e a ampliação da tolerância pós-expediente `D -> D+1` para compensações bancárias da 01h+ da manhã.

**Architecture:** Separação estrita entre núcleo puro isomórfico `.mjs` (`cashFileParsers.mjs`, `cashReconciliationEngine.mjs` e `cashReportsExplorerHelper.mjs` coberto 100% por `node --test`) e camada visual React (`CashReportsExplorerPanel.tsx`, `CashUploadDropzone.tsx`, `CashReconciliationWorkbench.tsx`, `CashReconciliationPage.tsx`), sem novas tabelas SQL nem mudanças em `/server`.

**Tech Stack:** JavaScript ESM (`.mjs`), TypeScript + React (`18`), Tailwind CSS, Lucide Icons, `node:test`, ESLint e Vite.

**Spec:** [docs/superpowers/specs/2026-12-09-cash-reports-explorer-blind-closing-design.md](../specs/2026-12-09-cash-reports-explorer-blind-closing-design.md)

## Global Constraints

- Arquitetura **Client-Side First**: nenhuma alteração no servidor Node (`/server`) nem criação de DDL SQL no Supabase.
- Todos os valores monetários internos e cálculos combinatórios operam estritamente em **centavos inteiros (`*Cents`)**.
- Sem novas dependências externas (`npm install` desnecessário).
- Nomenclatura visual padrão de produto em **Português do Brasil (`pt-BR`)**, mantendo responsividade Desktop/Tablet/Mobile sem scroll horizontal.
- Nunca executar `git push` ou `deploy` automático sem comando explícito do usuário (`AGENTS.md`).

## Review Focus

1. **Valores sinalizados à esquerda ou à direita na seção `CONTROLE` do `fechamento_cego`:** `-159,23`, `665,73+`, `1.987,75-` e `-12.345,67` precisam ser parseados com sinal exato sem perder a linha `DINHEIRO` (`parseFechamentoResumoTxt` em Task 1).
2. **Sessão salva no banco antes do fix do parser (`caixaCegoDinheiro: null`):** ao reabrir sessões antigas como `08/12`, `analyzeBlindClosingDiscrepancy` deve reconstituir a linha de dinheiro usando `cashDrawerSummary` (`expectedTotalCents`, `sangriaCents`, `fundoManhaCents`) para não exibir análise vazia (Task 3).
3. **Diferença de janela `D -> D+1` (`01:15` da manhã vs falsos positivos da Rede das `12:15`):** compensação bancária entre `00:00` e `04:00`–`05:30` de `D+1` vinda de venda entre `18:00` e `23:59` de `D` (intervalo até `8h`) deve conciliar automaticamente para OFX, C6 Pay e Rede, enquanto vendas Rede pós-`04:00` de `D+1` permanecem isoladas fora do período (Task 2).
4. **Arquivos sem array `rows` ou vazios (`fechamento_txt`, `fechamento_resumo_txt`, `rel_conferencia`, `pdv_descontos` com `0` registros):** `normalizeExplorerDataset` e os filtros devem exibir seções estruturadas/vazio amigável sem lançar exceções (Task 3).
5. **Prevenção de explosão combinatória no Caça-Semelhanças (`findValueSimilarities`):** mesmo com 300+ itens carregados (ex.: `246` itens vendidos + `81` vendas + `45` C6 Pay + `34` OFX), o buscador de pares/trios limita o pool de combinação de 3 itens a `top 45` candidatos prioritários e mantém ordenação determinística sem travar a UI (Task 3).

---

### Task 1: Corrigir Parser de Valores Sinalizados em `CONTROLE` (`fechamento_cego`)

**Files:**
- Modify: `src/utils/cashFileParsers.mjs:1121-1135`
- Test: `src/utils/cashFileParsers.test.mjs`

**Interfaces:**
- Consumes: `parseMoneyToCents` (em `src/utils/cashFileParsers.mjs`)
- Produces: `controleRows` completo em `parseFechamentoResumoTxt` contendo `{ method, sistemaCents, informadoCents, diffCents }` inclusive para valores negativos à esquerda (`-159,23`) e sufixo `+`/`-` à direita (`665,73+`, `1.987,75-`)

- [ ] **Step 1: Write the failing test em `src/utils/cashFileParsers.test.mjs`**

Adicionar teste verificando texto real do bloco `CONTROLE` com `DINHEIRO. -159,23 506,50 665,73+` e `CARTAO... 2.893,24 905,49 1.987,75-`:
- Assegura `dinheiroRow` presente (`sistemaCents === -15923`, `informadoCents === 50650`, `diffCents === 66573`).
- Assegura `cartaoRow` presente (`sistemaCents === 289324`, `informadoCents === 90549`, `diffCents === -198775`).
- Assegura compatibilidade com valores altos `-12.345,67` e sufixo `*` (`932,70*`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/utils/cashFileParsers.test.mjs`
Expected: FAIL pois `dinheiroRow` vem `undefined` na regex atual de `CONTROLE`.

- [ ] **Step 3: Implementar `parseSignedControleAmount` e atualizar `section === 'CONTROLE'` em `src/utils/cashFileParsers.mjs`**

Substituir a regex em `src/utils/cashFileParsers.mjs:1123` para aceitar tokens numéricos com sinal opcional à esquerda/direita (`([+-]?[\d.]+,\d{2}[+-]?)\*?`) e converter sinais finais (`-` negativo, `+` positivo) antes de passar ao `parseMoneyToCents`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test src/utils/cashFileParsers.test.mjs`
Expected: PASS com `0` falhas.

- [ ] **Step 5: Stage check (não executar `git push`)**

Verificar `npx eslint src/utils/cashFileParsers.mjs src/utils/cashFileParsers.test.mjs` ➔ saída `0`.

---

### Task 2: Ampliar Janela Pós-Expediente `D -> D+1` (`01h+` da Manhã) no Motor

**Files:**
- Modify: `src/utils/cashReconciliationEngine.mjs:2151-2156,2880-2948`
- Test: `src/utils/cashReconciliationEngine.test.mjs`

**Interfaces:**
- Consumes: `cfg.exactMatchWindowSec`, `classifyRealIngestionDate`, `deferredRolloverCandidates`, `getTimeDiffSec`
- Produces: Conciliação automática D+1 (`00:00..05:30` até `8h` após venda noturna `>= 18:00`) uniforme para `OFX`, `C6 Pay` e `Rede` de madrugada, mantendo bloqueio contra vendas `Rede` pós-`04:00` de `D+1`

- [ ] **Step 1: Write the failing tests em `src/utils/cashReconciliationEngine.test.mjs`**

Adicionar dois casos de teste cobrindo o Review Focus #3:
1. Venda PIX de **`R$ 113,00`** lançada no PDV em `2026-12-08` às **`19:15:00`** (intervalo `6h05m`, maior que o teto antigo de `6h`) e registrada no extrato `OFX` em `2026-12-09` às **`01:20:00`** ➔ deve conciliar automaticamente em `matchedPairs` (`diffTotalCents === 0`), com motivo mencionando compensação pós-expediente `D+1`.
2. Venda Cartão na **Rede** de **`R$ 113,00`** lançada no PDV em `2026-12-08` às **`20:00:00`** e registrada pela Rede em `2026-12-09` às **`01:25:00`** ➔ deve conciliar automaticamente; já outra venda Rede em `2026-12-09` às **`12:30:00`** deve ficar isolada em `outOfPeriodItems`.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/utils/cashReconciliationEngine.test.mjs`
Expected: FAIL nos dois cenários novos por ultrapassar `6h` (OFX `19:15 -> 01:20`) e `4h` (`exactMatchWindowSec` para Rede `20:00 -> 01:25`).

- [ ] **Step 3: Atualizar `postCloseDelayWindowSec` e `Passes 3C.1 / 3C.2` em `src/utils/cashReconciliationEngine.mjs`**

- Elevar o piso de `postCloseDelayWindowSec` de `6 * 3600` para `8 * 3600`.
- Em `Passe 3C.1`, para `real.source === 'rede'`, manter guarda `(real.secondsOfDay || 0) <= 4 * 3600` e usar `postCloseDelayWindowSec` (`8h`) quando o lançamento ocorreu nessa faixa de madrugada `D+1`.
- Em `Passe 3C.2`, aplicar a mesma regra segura de madrugada `<= 4 * 3600` em vez de `continue` cego para `rede`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test src/utils/cashReconciliationEngine.test.mjs`
Expected: PASS com `0` falhas.

- [ ] **Step 5: Lint check**

Run: `npx eslint src/utils/cashReconciliationEngine.mjs src/utils/cashReconciliationEngine.test.mjs` ➔ saída `0`.

---

### Task 3: Motor Puro do Raio-X, Analisador do Fechamento Cego & Caça-Semelhanças

**Files:**
- Create: `src/utils/cashReportsExplorerHelper.mjs`
- Create: `src/utils/cashReportsExplorerHelper.test.mjs`

**Interfaces:**
- Consumes: `buildCashFileDedupKey` (de `cashReconciliationServiceHelper.mjs`), estrutura de `ParsedCashFileResult`, `CashReconciliationResult` e `CashSessionRow[]`
- Produces:
  - `buildExplorerCatalog({ parsedFiles, reconciliationResult })` ➔ lista ordenada dos relatórios com metadados, alertas (`controleDiff`, `earlyMorningCount`), blocos estruturados e linhas normalizadas (`UnifiedReportRow[]`) + conjunto global `allRows`
  - `filterExplorerRows(rows, filterState)` ➔ filtragem por `query`, `category`, `origin`, `statusFilter` (`all | approved | denied | unmatched | rollover`), `approxTargetCents`, `toleranceCents`, `minCents`, `maxCents`, e `totals` (`count`, `grossCents`, `feeCents`, `netCents`)
  - `analyzeBlindClosingDiscrepancy({ reconciliationResult, parsedFiles, historicalSessions })` ➔ objeto estruturado `{ hasData, equation, dinheiroControle, cartaoControle, hypotheses, previousCashHint, simulation, actionableTips }` (incluindo fallback seguro quando `caixaCegoDinheiro` for `null`)
  - `findValueSimilarities({ targetCents, toleranceCents, parsedFiles, reconciliationResult, historicalSessions, maxTriplesPool })` ➔ `{ targetCents, toleranceCents, exactAndNearSingles, pairCombinations, tripleCombinations }` limitado a `maxTriplesPool = 45`

- [ ] **Step 1: Write the failing test suite em `src/utils/cashReportsExplorerHelper.test.mjs`**

Escrever testes cobrindo:
1. Normalização e filtros combinados sobre os 10 tipos de arquivo (including arquivos `rows: []` como `fechamento_resumo_txt`, `fechamento_txt`, `rel_conferencia` e `pdv_descontos` com `0` linhas — Review Focus #4).
2. Filtro por valor aproximado (`113,00 ± 20,00`) e filtro `Madrugada / Virada` (`21:00..23:59` ou `00:00..05:30`).
3. `analyzeBlindClosingDiscrepancy` reproduzindo exatamente o cenário real `08/12` (`Fundo Manhã 0 + Dinheiro 262,90 - Vales 222,13 - Sangria 200,00 = -159,23` vs `Informado 506,50` ➔ `diff +665,73`), inclusive com `caixaCegoDinheiro: null` (sessão legada — Review Focus #2) **e** detectando o saldo do dia anterior (`07/12` `R$ 645,75`) + divergência do Cartão no papel (`-1.987,75`).
4. `findValueSimilarities` para alvo `66573` (`+R$ 665,73`) encontrando o par `R$ 645,75 (Saldo anterior 07/12) + R$ 20,00 (VALE FUNC. - DAVID)` = `R$ 665,75`, e para banco grande (`300` registros sintéticos) completando sem estouro de limite (Review Focus #5).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test src/utils/cashReportsExplorerHelper.test.mjs`
Expected: FAIL pois módulo ainda não existe.

- [ ] **Step 3: Implementar `src/utils/cashReportsExplorerHelper.mjs`**

Organizar em funções pequenas e puras:
- Mapa de normalização uniforme para cada `fileType` (`pdv_vendas`, `pdv_itens_vendidos`, `pdv_cancelamentos`, `pdv_descontos`, `adquirente_rede`, `adquirente_c6pay`, `extrato_ofx`, `extrato_generico`, `fechamento_resumo_txt`, `fechamento_txt`, `rel_conferencia`).
- Construção das seções estruturadas de relatórios-resumo (`fechamento_resumo_txt`, `fechamento_txt`, `rel_conferencia`).
- Cálculo determinístico de `analyzeBlindClosingDiscrepancy` (equação passo a passo, cruzamento histórico D-1..D-7, validação das saídas e do cartão no fechamento cego).
- Algoritmo de busca de semelhanças em centavos inteiros (`O(N)` unitário, `O(N log N)` dois ponteiros para pares `A + B`, busca podada em `top 45` candidatos distintos para trios `A + B + C`).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test src/utils/cashReportsExplorerHelper.test.mjs`
Expected: PASS com `0` falhas.

- [ ] **Step 5: Lint check**

Run: `npx eslint src/utils/cashReportsExplorerHelper.mjs src/utils/cashReportsExplorerHelper.test.mjs` ➔ saída `0`.

---

### Task 4: Criar Componente Visual `CashReportsExplorerPanel.tsx`

**Files:**
- Create: `src/components/cash-reconciliation/CashReportsExplorerPanel.tsx`

**Interfaces:**
- Consumes: `buildExplorerCatalog`, `filterExplorerRows`, `analyzeBlindClosingDiscrepancy`, `findValueSimilarities` (de `src/utils/cashReportsExplorerHelper.mjs`), `ParsedCashFileResult`, `CashReconciliationResult`, `CashSessionRow`, `formatCents`, `formatDateBr`
- Produces: Componente `<CashReportsExplorerPanel result parsedFiles historicalSessions initialSelectedFileKey initialFocusAmountCents initialOpenHunter onSelectTargetAmountHandled />`

- [ ] **Step 1: Estruturar sub-componentes visuais limpos e responsivos**

Criar `CashReportsExplorerPanel.tsx` seguindo o Design System SaaS escuro/claro existente (`bg-white/90 dark:bg-[#202c33]/90`, bordas `#2a3942`, esmeralda `#00a884`, tipografia com `tabular-nums`, alvos >= `44px` no mobile, zero scroll horizontal):
1. **Painel Lateral / Carrossel dos Relatórios Importados + Botão `Visão Global (Todos)`** com contagem e badge de alerta no `fechamento_cego`.
2. **Bloco Analítico do Fechamento Cego (`-159,23` vs `506,50`)**:
   - Fórmula passo a passo visualizada em cartões;
   - Cartões de **Hipóteses Ranqueadas & Dicas Práticas** com botão de atalho para investigar cada valor no Caça-Semelhanças (ex.: `Investigar R$ 665,73`, `Investigar -R$ 159,23`, `Simular com R$ 645,75`).
3. **Caça-Semelhanças Interativo (`findValueSimilarities`)**:
   - Campo editável `Valor alvo (R$)` + seletor de tolerância (`Exato`, `±R$ 5`, `±R$ 25`, `±R$ 50`) + botão de preset rápido (`Dif. Dinheiro R$ 665,73`, `Dif. PIX R$ 133,20`, etc.);
   - Lista clara separada em **Correspondências Individuais**, **Combinações de 2 Lançamentos** e **Combinações de 3 Lançamentos** indicando origem do arquivo, data/hora e diferença exata até o alvo.
4. **Barra Universal de Filtros + Totalizadores + Visualização de Linhas/Seções**:
   - Filtros por busca livre, categoria/forma, origem/módulo, status/período (incluindo `🌙 Madrugada / Virada 21h–05h30`), faixa de valor e busca por valor aproximado;
   - Tabela ordenada com botão **`🎯 Semelhantes`** em toda linha, além de cartões estruturados para Fitas `.txt` e `planilha_conferencia`.

- [ ] **Step 2: Verificar tipagem e ESLint no componente**

Run: `npx eslint src/components/cash-reconciliation/CashReportsExplorerPanel.tsx`
Expected: código `0` (`0` erros, `0` avisos).

---

### Task 5: Integrar Raio-X, Cards Clicáveis e Atalho no Espelho (`Dropzone` + `Workbench` + `Page`)

**Files:**
- Modify: `src/components/cash-reconciliation/CashUploadDropzone.tsx`
- Modify: `src/components/cash-reconciliation/CashReconciliationWorkbench.tsx`
- Modify: `src/pages/CashReconciliationPage.tsx`

**Interfaces:**
- Consumes: `CashReportsExplorerPanel` (Task 4), `analyzeBlindClosingDiscrepancy` (Task 3)
- Produces:
  - Nova aba `relatorios` (`📊 Raio-X Relatórios`) no `CashReconciliationWorkbench`
  - Prop `onInspectFile?: (item: UploadedCashFileItem) => void` no `CashUploadDropzone` com botão/ação clara nos cards dos arquivos importados
  - Cartão compacto acionável na seção `Fechamento Físico da Gaveta` (aba `Espelho`) quando houver divergência significativa de fechamento cego (`abs(diffCents) >= 5000` ou `sistemaDinheiroCents < 0`) levando com 1 clique ao Analisador + Caça-Semelhanças
  - Repasse de `historicalSessions={sessions}` e suporte em `initialExplorerRequest` vindo de `CashReconciliationPage.tsx`

- [ ] **Step 1: Atualizar `CashUploadDropzone.tsx`**

Adicionar prop opcional `onInspectFile?: (item: UploadedCashFileItem) => void`, tornando os cards de arquivos válidos clicáveis (com ícone/etiqueta discreta `Ver dados / filtrar` e mantendo o botão `X` remover com `stopPropagation`).

- [ ] **Step 2: Atualizar `CashReconciliationWorkbench.tsx`**

- Estender `CashWorkbenchTabKey` com `'relatorios'`.
- Adicionar props opcionais `historicalSessions?: CashSessionRow[]` e `initialExplorerRequest?: { fileKey?: string; focusAmountCents?: number; openHunter?: boolean; nonce: number } | null`.
- Inserir aba `{ key: 'relatorios', label: 'Raio-X Relatórios', count: parsedFiles.length }` na lista de `tabs`.
- Adicionar alerta explicativo compacto dentro de `Fechamento Físico da Gaveta` quando `blindAnalysis.hasAnomaly` for verdadeiro, com botão **`🔍 Analisar Diferença & Semelhanças`** abrindo a aba `relatorios` com foco no `fechamento_cego` e Caça-Semelhanças pré-carregado.
- Renderizar `<CashReportsExplorerPanel ... />` quando `activeTab === 'relatorios'`.

- [ ] **Step 3: Atualizar `CashReconciliationPage.tsx`**

- Adicionar `requestedExplorerRequest` e função auxiliar que define `{ fileKey: ..., nonce: Date.now() }` e abre o workbench na aba `'relatorios'` ao clicar em um card no `CashUploadDropzone`.
- Repassar `historicalSessions={sessions}` e `initialExplorerRequest={requestedExplorerRequest}` ao `<CashReconciliationWorkbench />`.

- [ ] **Step 4: Executar suíte completa de testes, ESLint, TypeScript e Build de Produção**

Run:
1. `node --test (Get-ChildItem src\utils\*.test.mjs).FullName server\tests\cash-reconciliation-api.test.mjs` ➔ `0` falhas (`100%` pass).
2. `npx eslint src/utils/cashFileParsers.mjs src/utils/cashFileParsers.test.mjs src/utils/cashReconciliationEngine.mjs src/utils/cashReconciliationEngine.test.mjs src/utils/cashReportsExplorerHelper.mjs src/utils/cashReportsExplorerHelper.test.mjs src/components/cash-reconciliation/CashReportsExplorerPanel.tsx src/components/cash-reconciliation/CashUploadDropzone.tsx src/components/cash-reconciliation/CashReconciliationWorkbench.tsx src/pages/CashReconciliationPage.tsx` ➔ código `0` (`0` erros, `0` avisos).
3. `npx tsc -p tsconfig.app.json --noEmit` ➔ verificar zero erros novos nos arquivos `.ts`/`.tsx` tocados.
4. `npm run build` ➔ `[TDZ Guardrail Passed]` e build Vite concluído com código `0`.

- [ ] **Step 5: Stage / Preparação final (sem `git push` ou deploy automático)**

Informar os arquivos criados/alterados, evidências dos testes executados e perguntar ao usuário sobre Staging/Homologação ou `Deploy`.

---

## Self-Review do Plano

1. **Cobertura da Spec:**
   - Correção `parseFechamentoResumoTxt` (`CONTROLE` com `-159,23` e `665,73+`) ➔ Task 1.
   - Tela organizada Raio-X dos 10 relatórios + filtros completos + atalho nos cards ➔ Tasks 3, 4 e 5.
   - Analisador Forense do `-159,23` vs `506,50` + Caça-Semelhanças 1/2/3 itens + cruzamento dia anterior ➔ Tasks 3, 4 e 5.
   - Reforço `D -> D+1` (`01h+` da manhã até `8h` para OFX, C6 Pay e Rede madrugada) ➔ Task 2.
2. **Consistência de Assinaturas:** `CashWorkbenchTabKey` (`'relatorios'`), `analyzeBlindClosingDiscrepancy`, `findValueSimilarities`, `buildExplorerCatalog`, `filterExplorerRows` e `CashReportsExplorerPanelProps` usam nomes idênticos em todas as tasks.
3. **Review Focus:** Todos os 5 pontos do `Review Focus` estão ligados explicitamente a passos de teste nas Tasks 1, 2 e 3.
