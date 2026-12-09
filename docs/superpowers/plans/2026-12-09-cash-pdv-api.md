# Cash PDV API (CNPJ Ingestion & Developer Portal) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Permitir que um PDV externo envie seus 7 relatórios (em lote ou incrementalmente) via API REST usando o CNPJ da empresa (ex.: `39768487000177`) para criar/mesclar automaticamente a Conferência Caixa no backend e expor um modal de credenciais, consulta por CNPJ e documentação pronta na tela.

**Architecture:** Toda regra pura de validação/normalização de CNPJ, decodificação multipart/Base64, mesclagem híbrida preservando extratos bancários/maquininhas e proteção de caixas fechados vive em `src/utils/cashPdvApiHelper.mjs` e `src/utils/cashPdvApiDocsHelper.mjs`. O backend Node (`server/src/api-gateway/cash-reconciliation.js`) reusa exatamente esses módulos e os parsers/motor já existentes (`src/utils/cashFileParsers.mjs` + `cashReconciliationEngine.mjs`) via empacotamento no `Dockerfile`, gravando no Supabase e indexando pelo CNPJ; o frontend adiciona os botões `🔌 API PDV` / `📥 Buscar do PDV (CNPJ)` perto de `+ Adicionar Arquivos` e o modal `CashPdvApiModal.tsx`.

**Tech Stack:** Node.js (Express 4, Multer 2, SheetJS `xlsx`), ESM pure `.mjs` helpers, `node:test` + `assert/strict`, Supabase JS SDK, React 18 + TypeScript + Tailwind CSS + Lucide icons.

**Spec:** `docs/superpowers/specs/2026-12-09-cash-pdv-api-design.md`

---

## Global Constraints

- Versionamento de dígito único (`0` a `9` por componente `X.Y.Z`) aplicável somente quando houver solicitação explícita de `Deploy` ou `Deploy Server`.
- Nenhum `git push` nem deploy automático sem comando explícito (`Deploy` / `Deploy Server`).
- Zero alteração manual obrigatória de DDL no Supabase: credenciais/configurações ficam em `cash_reconciliation_rules` (`rule_type = 'engine_setting'`, `pattern = 'pdv_api:config'`), ocultas de `filterVisibleFormulaRules`, e indexação por CNPJ fica em `reconciled_summary.pdvApiSource.cnpj` + `cash_reconciliation_sessions` / `_files` / `_items`.
- Toda lógica compartilhada de parser e conciliação deve permanecer na única fonte da verdade em `src/utils/cash*.mjs` (zero duplicação de código entre frontend e backend).
- Toda resposta e UI voltada ao operador deve estar em Português do Brasil (`pt-BR`), preservando estritamente isolamento multi-tenant.

## Review Focus

1. CNPJ inválido (dígitos repetidos como `00000000000000`, dígito verificador incorreto, menos/mais de 14 dígitos) deve falhar com erro explícito (`INVALID_CNPJ` / HTTP 400), enquanto CNPJs com ou sem máscara (`39.768.487/0001-77`, `" 39768487000177 "`) normalizam para `39768487000177`.
2. Envio incremental em duas ou mais etapas na mesma data (ex.: 4 relatórios PDV + 3 depois) sobre um rascunho que já possui OFX, Rede ou C6 Pay anexados manualmente deve preservar os arquivos bancários/adquirentes e manuais sem apagar ou duplicar `fileType`.
3. Envio para uma data que só possui caixa já fechado (`closed_at !== null`) jamais deve sobrescrever ou reabrir o caixa fechado — deve criar um novo rascunho em paralelo com `action: "created_new_draft_alongside_closed"`.
4. Chave de API pertencente à Empresa A tentando enviar para CNPJ (ou consultar `/by-cnpj/:cnpj`) da Empresa B deve ser rejeitada com HTTP 403 (`FORBIDDEN_TENANT_MISMATCH`).
5. Base64 com prefixo Data URI (`data:application/...;base64,...`), falha parcial (1 arquivo inválido/com senha junto de arquivos válidos) e lote 100% ilegível/sem senha (`422`) devem decodificar com segurança sem quebrar os arquivos válidos do mesmo envio.

---

### Task 1: Núcleo Puro de Validação CNPJ, Configuração API e Mesclagem Híbrida

**Files:**
- Modify: `src/utils/cashFilePasswordHelper.mjs` (excluir `pdv_api:` em `isInternalCashSettingRule`)
- Create: `src/utils/cashPdvApiHelper.mjs`
- Create: `src/utils/cashPdvApiHelper.test.mjs`
- Modify: `src/utils/cashFilePasswordHelper.test.mjs`

**Interfaces:**
- Consumes: `PDV_API_CONFIG_RULE_PATTERN = 'pdv_api:config'`, `extractCnpjPrefix6` (referência mod-11)
- Produces (`src/utils/cashPdvApiHelper.mjs`):
  - `PDV_API_CONFIG_RULE_PATTERN: string`
  - `PDV_API_FILE_TYPES: Set<string>`
  - `sanitizeCnpjDigits(raw: string): string`
  - `formatCnpjMask(raw: string): string`
  - `isValidCnpj(raw: string): boolean`
  - `extractCompanyCnpj(settings: Record<string, unknown> | null | undefined): string`
  - `normalizePdvApiConfig(raw: unknown): CashPdvApiConfig`
  - `parsePdvApiConfigFromRules(rules: Array<Record<string, unknown>>): CashPdvApiConfig`
  - `generatePdvApiKeyString(randomHexFn?: () => string): string`
  - `decodeIngestedFilePayload(fileInput: { fileName?: string; contentBase64?: string; contentText?: string; buffer?: Uint8Array | Buffer }): { ok: boolean; fileName: string; bytes?: Uint8Array; textContent?: string; error?: string }`
  - `resolveBatchReferenceDate(parsedFiles: Array<Record<string, unknown>>, explicitDate?: string): string`
  - `mergePdvApiParsedFiles(existingFiles: Array<Record<string, unknown>>, incomingFiles: Array<Record<string, unknown>>): { mergedFiles: Array<Record<string, unknown>>; replacedCount: number; addedCount: number; preservedBankCount: number }`
  - `resolvePdvApiTargetSessionAction(params: { existingSessions: Array<Record<string, unknown>>; referenceDate: string; shiftLabel?: string }): { action: 'create_fresh' | 'merge_draft' | 'create_alongside_closed'; targetDraftSession: Record<string, unknown> | null }`

- [ ] **Step 1: Atualizar teste existente de regras ocultas e escrever testes que falham para `cashPdvApiHelper.mjs`**

Adicionar asserção em `src/utils/cashFilePasswordHelper.test.mjs` cobrindo `{ rule_type: 'engine_setting', pattern: 'pdv_api:config', target_value: '{}' }` em `isInternalCashSettingRule` / `filterVisibleFormulaRules`, e criar `src/utils/cashPdvApiHelper.test.mjs` testando:
1. `sanitizeCnpjDigits`, `formatCnpjMask`, `isValidCnpj` (`39768487000177` e `39.768.487/0001-77` válidos; `00000000000000`, `11111111111111`, `39768487000170` e curto inválidos) + `extractCompanyCnpj` em `settings.cnpj` / `settings.fiscal.cnpj`;
2. `parsePdvApiConfigFromRules` e `generatePdvApiKeyString` (`xpt_cash_live_...`);
3. `decodeIngestedFilePayload` removendo prefixo `data:...;base64,`, bloqueando `../` em `fileName` e aceitando `contentText` / `Buffer`;
4. `resolveBatchReferenceDate` (data explícita vence; fallback majoritário pelos arquivos válidos);
5. `mergePdvApiParsedFiles` substituindo apenas o mesmo `fileType` do PDV sem apagar `ofx` / `adquirente_rede` / `adquirente_c6pay`;
6. `resolvePdvApiTargetSessionAction` escolhendo `merge_draft` quando há rascunho aberto na data e `create_alongside_closed` quando só existe sessão fechada.

- [ ] **Step 2: Rodar os testes para confirmar que falham (RED)**

Run: `node --test src/utils/cashFilePasswordHelper.test.mjs src/utils/cashPdvApiHelper.test.mjs`
Expected: FAIL (`ERR_MODULE_NOT_FOUND` para `cashPdvApiHelper.mjs` e falha na regra `pdv_api:config`).

- [ ] **Step 3: Atualizar `isInternalCashSettingRule` em `src/utils/cashFilePasswordHelper.mjs` e implementar `src/utils/cashPdvApiHelper.mjs`**

Implementar todas as funções exportadas na seção `Interfaces`, garantindo proteção contra path traversal (`path` basename sanitizado sem depender de `node:path`) e compatibilidade isomórfica entre Node.js e navegador (`TextEncoder` / `atob` / `Buffer`).

- [ ] **Step 4: Rodar os testes para confirmar que passam (GREEN)**

Run: `node --test src/utils/cashFilePasswordHelper.test.mjs src/utils/cashPdvApiHelper.test.mjs`
Expected: 100% PASS (`fail 0`).

---

### Task 2: Gerador de Snippets & Manual Markdown para o Desenvolvedor do PDV

**Files:**
- Create: `src/utils/cashPdvApiDocsHelper.mjs`
- Create: `src/utils/cashPdvApiDocsHelper.test.mjs`

**Interfaces:**
- Consumes: `formatCnpjMask`, `sanitizeCnpjDigits` de `./cashPdvApiHelper.mjs`
- Produces (`src/utils/cashPdvApiDocsHelper.mjs`):
  - `buildPdvApiEndpoints(baseServerUrl: string, cnpjDigits?: string): { baseUrl: string; ingestUrl: string; byCnpjUrl: string; checklistUrl: string; healthUrl: string }`
  - `buildPdvApiCodeSnippets(params: { baseServerUrl: string; cnpj: string; apiKey?: string; storeName?: string }): Record<'curl' | 'csharp' | 'node' | 'python' | 'php', { label: string; title: string; code: string }>`
  - `buildPdvApiDeveloperMarkdownGuide(params: { baseServerUrl: string; cnpj: string; storeName?: string; apiKey?: string }): string`

- [ ] **Step 1: Escrever testes que falham em `src/utils/cashPdvApiDocsHelper.test.mjs`**

Validar:
1. URLs geradas sem barra duplicada (ex.: `https://host/api/v1/cash-reconciliation/ingest`, `/by-cnpj/39768487000177`);
2. Placeholder seguro `<SUA_API_KEY>` quando `apiKey` não é passada, nunca expondo segredo hardcoded;
3. Presença do CNPJ normalizado `39768487000177` e instruções `multipart/form-data` + `application/json` em todos os snippets e no guia Markdown completo.

- [ ] **Step 2: Rodar os testes para confirmar que falham (RED)**

Run: `node --test src/utils/cashPdvApiDocsHelper.test.mjs`
Expected: FAIL (`ERR_MODULE_NOT_FOUND`).

- [ ] **Step 3: Implementar `src/utils/cashPdvApiDocsHelper.mjs`**

Gerar os 5 exemplos copiáveis (`curl`, `csharp`, `node`, `python`, `php`) e o manual técnico `.md` com regras dos 7 arquivos, resposta JSON e códigos HTTP (`200`, `201`, `400`, `401`, `403`, `404`, `422`).

- [ ] **Step 4: Rodar os testes para confirmar que passam (GREEN)**

Run: `node --test src/utils/cashPdvApiDocsHelper.test.mjs`
Expected: 100% PASS (`fail 0`).

---

### Task 3: Backend Express API Gateway (`/api/v1/cash-reconciliation`) & Empacotamento Docker

**Files:**
- Modify: `Dockerfile:20-43` (incluir `COPY src/utils/ /app/src/utils/` e `ln -s /app/server/node_modules /app/node_modules`)
- Modify: `server/package.json` (adicionar `"xlsx": "^0.18.5"`)
- Create: `server/src/api-gateway/cash-reconciliation.js`
- Modify: `server/src/api-gateway/index.js` (montar `/v1/cash-reconciliation`)
- Modify: `server/src/api-gateway/swagger.js` (incluir `./cash-reconciliation.js` em `apis`)
- Create: `server/tests/cash-reconciliation-api.test.mjs`

**Interfaces:**
- Consumes:
  - `src/utils/cashPdvApiHelper.mjs`
  - `src/utils/cashFileParsers.mjs` (`parseUploadedCashFile`)
  - `src/utils/cashReconciliationEngine.mjs` (`runCashReconciliation`)
  - `src/utils/cashReconciliationServiceHelper.mjs` (`buildSessionPersistencePayload`, `compactParsedFileForClosingPeriod`, `extractCashErrorMessage`)
  - `src/utils/cashFormulaRules.mjs` (`DEFAULT_FORMULA_CONFIG`, `mergeCompanyFormulaRules`)
  - `src/utils/cashFilePasswordHelper.mjs` (`extractSavedPasswordsFromRules`, `buildPasswordRulePattern`, `extractCnpjPrefix6`)
  - `src/utils/cashCompanyRoutineHelper.mjs` (`parseRoutineProfileFromRules`)
- Produces (`server/src/api-gateway/cash-reconciliation.js`):
  - `export function createCashReconciliationRouter({ supabaseClient, logger } = {}): express.Router`
  - `export default createCashReconciliationRouter()`

- [ ] **Step 1: Escrever suíte de testes de integração HTTP em `server/tests/cash-reconciliation-api.test.mjs`**

Subindo um app Express efêmero com `createCashReconciliationRouter({ supabaseClient: fakeSupabase })` em porta aleatória (`0`) testando:
1. `GET /health` -> `200 { ok: true }`;
2. `POST /ingest` sem `x-api-key` -> `401`;
3. `POST /ingest` com CNPJ inválido -> `400 INVALID_CNPJ`;
4. `POST /ingest` com chave de Empresa A tentando enviar para CNPJ da Empresa B -> `403`;
5. `POST /ingest` `application/json` (arquivos TXT de fechamento/fita + base64 Excel) com CNPJ `39768487000177` -> `201` criando sessão e gravando `reconciled_summary.pdvApiSource.cnpj === '39768487000177'`;
6. Segundo `POST /ingest` `multipart/form-data` incremental na mesma data -> `200` com `action: 'merged'` preservando arquivo `ofx` preexistente no rascunho;
7. `POST /ingest` em data onde só há caixa fechado -> `201` com `action: 'created_new_draft_alongside_closed'` sem alterar a sessão fechada;
8. `POST /ingest` com 100% de arquivos ilegíveis -> `422`;
9. `GET /by-cnpj/39768487000177?include_files=true` e `GET /checklist/39768487000177` retornando sessão e `files` associados ao CNPJ;
10. Verificar que `filterVisibleFormulaRules` não é poluído após leitura de `pdv_api:config`.

- [ ] **Step 2: Rodar testes para verificar falha inicial (RED)**

Run: `node --test server/tests/cash-reconciliation-api.test.mjs`
Expected: FAIL (`Cannot find module '../src/api-gateway/cash-reconciliation.js'`).

- [ ] **Step 3: Implementar `server/src/api-gateway/cash-reconciliation.js`, atualizar `index.js`, `swagger.js`, `server/package.json` e `Dockerfile`**

Observações importantes:
- Usar `multer({ storage: multer.memoryStorage(), limits: { fileSize: 30 * 1024 * 1024, files: 15 } }).any()` condicionalmente quando `content-type` começar com `multipart/form-data`, mantendo parser JSON normal quando `application/json`.
- Em `POST /ingest`, mascarar chaves em qualquer log (`slice(0, 12) + '...'`), auto-salvar eventual senha desbloqueada do CNPJ/body em `file_password:...` se útil/explícito e gravar `lastUsedAt` em `pdv_api:config`.
- Em `GET /by-cnpj/:cnpj` e `/checklist/:cnpj`, aceitar também header `x-tenant-id` + sessão válida do frontend (`SUPABASE_SERVICE_ROLE_KEY` / master interno ou token de sessão usuário no Supabase Auth com acesso ao `tenant_id` resolvido).
- Adicionar anotações `@openapi` nos 4 endpoints para aparecerem no Swagger.

- [ ] **Step 4: Rodar testes de backend e helpers (GREEN)**

Run: `node --test server/tests/cash-reconciliation-api.test.mjs src/utils/cashPdvApiHelper.test.mjs src/utils/cashPdvApiDocsHelper.test.mjs`
Expected: 100% PASS (`fail 0`).

---

### Task 4: Camada de Serviço no Frontend (`src/services/cashReconciliationService.ts`)

**Files:**
- Modify: `src/services/cashReconciliationService.ts` (adicionar funções de credenciais API, CNPJ da empresa e consulta por CNPJ)

**Interfaces:**
- Consumes: `src/utils/cashPdvApiHelper.mjs` (`PDV_API_CONFIG_RULE_PATTERN`, `normalizePdvApiConfig`, `parsePdvApiConfigFromRules`, `sanitizeCnpjDigits`, `isValidCnpj`, `extractCompanyCnpj`)
- Produces (`src/services/cashReconciliationService.ts`):
  - `export interface PdvApiIngestSessionRecord { sessionId: string; referenceDate: string; shiftLabel: string; status: string; healthScore: number; systemTotalCents: number; realTotalCents: number; diffCents: number; filesCountFromApi: number; lastIngestedAt: string; files: Array<{ fileName: string; fileType: string; rowCount: number; parseStatus: string }>; parsedFilesSnapshot?: ParsedCashFileResult[] }`
  - `getCashPdvApiConfig(tenantId: string, rules?: CashRuleRow[]): Promise<CashPdvApiConfig>`
  - `saveCashPdvApiConfig(tenantId: string, config: CashPdvApiConfig): Promise<CashPdvApiConfig>`
  - `saveCompanyCnpjInSettings(tenantId: string, cnpj: string): Promise<{ cnpj: string; formattedCnpj: string }>`
  - `fetchCashSessionsByCnpj(params: { tenantId: string; cnpj: string; apiKey?: string; date?: string; limit?: number; includeFiles?: boolean }): Promise<{ source: 'backend_api' | 'supabase_fallback'; cnpj: string; records: PdvApiIngestSessionRecord[]; warning?: string }>`

- [ ] **Step 1: Implementar as funções em `src/services/cashReconciliationService.ts`**

- `saveCompanyCnpjInSettings`: valida `isValidCnpj(cnpj)`, sanitiza para 14 dígitos e atualiza `settings.cnpj` preservando demais campos de `settings` nas tabelas `companies` / `tenants` via `masterSupabase` / `supabase`.
- `fetchCashSessionsByCnpj`: consulta `GET ${whatsappEngineUrl}/api/v1/cash-reconciliation/by-cnpj/${cleanCnpj}` (enviando `x-api-key` quando configurada e `x-tenant-id`); caso o backend ainda esteja indisponível / `404` antes do próximo `Deploy Server`, realiza fallback seguro filtrando `cash_reconciliation_sessions` do `tenantId` no Supabase onde `reconciled_summary.pdvApiSource.cnpj === cleanCnpj` (ou sessões da empresa daquele CNPJ) e emite `warning` informativo sem travar a tela.

- [ ] **Step 2: Validar ESLint em `src/services/cashReconciliationService.ts`**

Run: `npx eslint src/services/cashReconciliationService.ts`
Expected: `exit 0` (`0` errors).

---

### Task 5: Interface UI — Botões no Topo, Modal de API & Documentação e Pull por CNPJ

**Files:**
- Create: `src/components/cash-reconciliation/CashPdvApiModal.tsx`
- Modify: `src/components/cash-reconciliation/CashUploadDropzone.tsx` (botões `🔌 API PDV` e `📥 Buscar PDV (CNPJ)` ao lado de `+ Adicionar Arquivos`)
- Modify: `src/pages/CashReconciliationPage.tsx` (estado do modal, handler `handlePullPdvByCnpj`, passagem de `onOpenPdvApiModal` / `onPullPdvByCnpj` e sincronização do CNPJ salvo com `useChatStore`)

**Interfaces:**
- Consumes: `cashPdvApiHelper.mjs`, `cashPdvApiDocsHelper.mjs`, `cashReconciliationService.ts`
- Produces:
  - `<CashPdvApiModal isOpen tenantId tenantName companyCnpj rules onClose onConfigSaved onCnpjSaved onLoadSessionFromApi />`
  - Props opcionais em `CashUploadDropzone.tsx`: `companyCnpj?: string`, `apiEnabled?: boolean`, `isPullingFromPdv?: boolean`, `onOpenPdvApiModal?: () => void`, `onPullPdvByCnpj?: () => void`

- [ ] **Step 1: Criar `src/components/cash-reconciliation/CashPdvApiModal.tsx`**

Implementar modal responsivo em Portal (`z-[10000]`) com 3 abas:
1. **Credenciais, CNPJ & Teste Ao Vivo:**
   - Campo editável do **CNPJ oficial da empresa** (com máscara e botão "Salvar CNPJ");
   - Toggle **Ativar API PDV** + chave `xpt_cash_live_...` (mostrar/ocultar, copiar, gerar nova);
   - Endpoints copiáveis (`POST /ingest` e `GET /by-cnpj/:cnpj`);
   - Botão **Testar Consulta por CNPJ Agora** listando os últimos pacotes recebidos e permitindo **Abrir/Carregar Conferência** com 1 clique.
2. **Regras & Documentação para Desenvolvedores:**
   - Regras de negócio visuais (7 relatórios do PDV, modo híbrido único/parcial, proteção de caixa fechado, senha automática C6 Pay via CNPJ, códigos de retorno `200/201/400/401/403/404/422` e payload completo).
3. **Exemplos Prontos (`cURL`, `C#`, `Node.js`, `Python`, `PHP / Delphi`) & Baixar Guia `.md`:**
   - Seletor de linguagem com código já preenchido com CNPJ + endpoint reais, botão "Copiar Código" e botão **"Baixar Documentação (.md)"**.

- [ ] **Step 2: Atualizar `CashUploadDropzone.tsx` e `CashReconciliationPage.tsx`**

- Na barra de ação de arquivos do `CashUploadDropzone.tsx` (junto de `+ Adicionar Arquivos`), exibir:
  - Botão **`🔌 API PDV`** abrindo `CashPdvApiModal`;
  - Botão **`📥 Buscar PDV (CNPJ)`** que consulta `fetchCashSessionsByCnpj` pelo CNPJ configurado; se houver 1 pacote do dia ou rascunho recente, pergunta/carrega na conferência atual (mesclando ou abrindo a sessão sem perder OFX/maquininhas se o usuário preferir!), ou abre o modal direto na lista se ainda não houver CNPJ configurado.
- Em `CashReconciliationPage.tsx`, extrair CNPJ de `storeTenantSettings` (`extractCompanyCnpj`) com estado reativo local após salvar pelo modal.

- [ ] **Step 3: Verificação completa (Lint, TS, Testes Unitários + Servidor, Build de Produção)**

Run:
1. `npx eslint src/components/cash-reconciliation/CashPdvApiModal.tsx src/components/cash-reconciliation/CashUploadDropzone.tsx src/pages/CashReconciliationPage.tsx src/services/cashReconciliationService.ts src/utils/cashPdvApiHelper.mjs src/utils/cashPdvApiDocsHelper.mjs src/utils/cashFilePasswordHelper.mjs server/src/api-gateway/cash-reconciliation.js server/src/api-gateway/index.js server/src/api-gateway/swagger.js` -> Expected: `exit 0` (`0` errors, `0` warnings).
2. `node --test (Get-ChildItem src/utils/*.test.mjs).FullName server/tests/cash-reconciliation-api.test.mjs` -> Expected: 100% PASS (`fail 0`).
3. `npx tsc -p tsconfig.app.json --noEmit` -> Expected: `0` novos erros nos arquivos adicionados/modificados.
4. `npm run build` -> Expected: `[TDZ Guardrail Passed]` e build Vite concluído com `exit 0`.
5. `git status -s` -> confirmar todas as alterações organizadas (sem `git push`/deploy automático até comando explícito do usuário: `Deploy Server` + `Deploy`).
