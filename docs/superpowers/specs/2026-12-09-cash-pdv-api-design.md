# Design Spec — API de Ingestão Automática do PDV por CNPJ & Central do Desenvolvedor (Conferência Caixa)

- **Data:** 2026-12-09
- **Status:** Aguardando revisão e aprovação do usuário
- **Escopo:** Backend Node.js (`server/src/api-gateway/` + empacotamento `Dockerfile`) e Frontend React (`Conferência Caixa` — botão ao lado de `+ Adicionar Arquivos`, consulta por CNPJ e modal de credenciais + documentação do desenvolvedor), mantendo alterações em Supabase 100% compatíveis com o schema atual (zero criação manual de novas tabelas SQL obrigatória).

---

## 1. Objetivo e Visão de Negócio

Permitir que o sistema de PDV externo (DataDivas ou outro ERP de frente de loja) envie automaticamente os **7 relatórios diários do caixa** para o ChatBoot via API REST autenticada, utilizando o **CNPJ da empresa** (14 dígitos limpos, ex.: `39768487000177`) como referência central para roteamento, persistência e consulta posterior.

### Resultados Esperados
1. **Para o operador do financeiro/gerente:** ao abrir a Conferência Caixa (no Dashboard ou em `Trocar Caixa`), o rascunho da data enviada já aparece criado e calculado automaticamente com os 7 relatórios do PDV — bastando subir o OFX do banco e extratos de maquininhas (ou puxar a carga mais recente do PDV direto pelo CNPJ).
2. **Para o desenvolvedor do PDV externo:** integração extremamente simples e tolerante:
   - Pode enviar os 7 arquivos em **um único POST** ou em **múltiplos envios parciais** ao longo do fechamento (**modelo híbrido inteligente**);
   - Pode enviar via **`multipart/form-data`** (anexando binários sem precisar identificar qual é qual no nome do campo) **ou** via **`application/json`** (`contentBase64` / `contentText`);
   - Recebe resposta imediata informando `session_id`, score do checklist, totais apurados, avisos e status individual de cada relatório;
   - Conta com uma **Central Interativa de Documentação & Exemplos Prontos** acessível na própria tela da Conferência Caixa, com download em Markdown (`.md`) para compartilhamento rápido.

---

## 2. Identificação Multi-Tenant por CNPJ & Autenticação

### 2.1 Normalização e Resolução do `tenant_id` pelo CNPJ
- Todo `cnpj` recebido na API (body, form field ou path param) passa por sanitização para remover pontuação (`39.768.487/0001-77` ➔ `39768487000177`) e validação de 14 dígitos + dígitos verificadores (módulo 11).
- Se o CNPJ tiver formato inválido, a API responde `400 Bad Request` (`error_code: "INVALID_CNPJ"`).
- O backend localiza a empresa correspondente consultando `companies` (`id, name, settings`) e, em fallback, `tenants` (`id, name, settings`), verificando os campos suportados de `settings`:
  - `settings.cnpj`
  - `settings.cpf_cnpj`
  - `settings.document_number`
  - `settings.company_cnpj`
  - `settings.fiscal?.cnpj`
  - `settings.empresa?.cnpj`
- Caso nenhuma loja cadastrada possua aquele CNPJ configurado em `settings`, retorna `404 Not Found` com instrução clara de cadastrar o CNPJ nas configurações ou no modal **API PDV** da loja.
- No frontend (`CashPdvApiModal`), se o tenant atual ainda não tiver CNPJ preenchido em `settings`, um card no topo da aba **Credenciais & CNPJ** permitirá informar e salvar o CNPJ diretamente em `companies.settings.cnpj` / `tenants.settings.cnpj`.

### 2.2 Autenticação e Isolamento Multi-Tenant (`xpt_cash_live_...`)
- Aceita chave nos headers `x-api-key`, `apikey` ou `Authorization: Bearer <API_KEY>`.
- **Armazenamento sem DDL extra:** A configuração da API da loja é salva em `cash_reconciliation_rules` do `tenant_id` usando o padrão já adotado para configurações internas da empresa:
  - `rule_type: 'engine_setting'`
  - `pattern: 'pdv_api:config'`
  - `target_value`: JSON `{ enabled, key, createdAt, lastUsedAt, allowedCnpjs? }`
- **Regra de isolamento em `cashFormulaRules.mjs`:** O filtro `filterVisibleFormulaRules` deve excluir `pdv_api:` (junto de `file_password:`, `company_routine:` e `whatsapp_notify:`) para nunca exibir configurações de API na lista de regras da Fórmula 1.
- **Autorização:**
  - Chave da empresa (`xpt_cash_live_...`): valida se `enabled === true`, se `key === apiKey` e se o `tenant_id` dono da chave corresponde exatamente ao `tenant_id` resolvido pelo `cnpj` enviado. Se tentar enviar ou consultar CNPJ de outra empresa, responde `403 Forbidden`.
  - Chave administrativa global (`SUPABASE_SERVICE_ROLE_KEY` / `VITE_EVOLUTION_GLOBAL_API_KEY`): permitida para integradores centrais/ERP multi-loja rotearem por `cnpj`.

---

## 3. Regra Híbrida de Criação, Mesclagem e Proteção Contábil

Toda a lógica pura de decisão residirá em `src/utils/cashPdvApiHelper.mjs` (testável em `node:test`), compartilhada entre backend e frontend:

1. **Identificação da data de competência (`reference_date`):**
   - Se o cliente informar `reference_date` (`YYYY-MM-DD`), utiliza esse valor (com registro de divergência se algum arquivo interno tiver outra data).
   - Caso omita `reference_date`, o helper detecta automaticamente a data majoritária de competência a partir de `periodStart` / `periodEnd` dos arquivos parseados com `status: 'ok'`.
2. **Detecção automática dos arquivos (sem dependência do nome):**
   - O backend executa [`parseUploadedCashFile`](file:///C:/Users/NOTE-(FORM)02JUL26/Documents/Projetos/Antigravity/ChatBoot/src/utils/cashFileParsers.mjs) sobre cada arquivo recebido usando as senhas fixas salvas em `cash_reconciliation_rules` (`file_password:...`) + prefixo de 6 dígitos do CNPJ (ex.: `397684` para planilhas C6 Pay) + regras Fórmula 1 salvas da empresa.
   - Reconhece os **7 tipos padrão do PDV** (DataDivas / compatíveis):
     1. Vendas / Conferência (`pdv_vendas` / `pdv`)
     2. Itens Vendidos (`pdv_itens_vendidos`)
     3. Descontos (`pdv_descontos`)
     4. Cancelamentos (`pdv_cancelamentos`)
     5. Devedores / Pendentes (`pdv_pendentes` / `.txt` devedores)
     6. Resumo de Fechamento (`pdv_resumo_txt`)
     7. Fita de Fechamento (`pdv_fita_txt` / movimento)
   - Também aceita extratos OFX e maquininhas caso o integrador opte por enviar tudo junto no futuro.
3. **Política de Mesclagem Híbrida e Proteção Contábil:**
   - O backend busca sessões existentes daquele `(tenant_id, reference_date)`:
   - **Caso A — Existe sessão em Rascunho (`status === 'draft'` e `closed_at === null`):**
     - Considera o rascunho aberto mais recente (respeitando `shift_label`, se informado e diferente).
     - Executa `mergePdvApiParsedFiles(existingFiles, incomingFiles)`:
       - Substitui apenas relatórios existentes que tenham o **mesmo `fileType`** (para tipos específicos do PDV) ou o **mesmo `fileName` normalizado** (quando genérico/OFX), atualizando-os com a versão recém-enviada;
       - **Preserva integralmente** extratos OFX (`ofx`) e planilhas de maquininhas (`adquirente_*`) já anexados manualmente no ChatBoot, bem como eventuais lançamentos manuais (`manualInputs`, `manualResolutions`) do operador;
     - Recalcula via [`runCashReconciliation`](file:///C:/Users/NOTE-(FORM)02JUL26/Documents/Projetos/Antigravity/ChatBoot/src/utils/cashReconciliationEngine.mjs) e atualiza a sessão (`action: "merged"`).
   - **Caso B — A data só possui sessão Fechada (`closed_at !== null` ou `status !== 'draft'`):**
     - **Nunca sobrescreve ou reabre o caixa fechado** (proteção contábil).
     - Cria um **novo Rascunho separado** para auditoria (`action: "created_new_draft_alongside_closed"`) com anotação indicando que foi originado via API PDV ao lado de um caixa já fechado.
   - **Caso C — Ainda não existe sessão nessa data:**
     - Cria a primeira sessão como `status: 'draft'` (`action: "created"`), calcula e persiste `cash_reconciliation_sessions`, `cash_reconciliation_files` e `cash_reconciliation_items` via [`buildSessionPersistencePayload`](file:///C:/Users/NOTE-(FORM)02JUL26/Documents/Projetos/Antigravity/ChatBoot/src/utils/cashReconciliationServiceHelper.mjs).
4. **Indexação por Referência CNPJ para Consulta do Frontend:**
   - Toda sessão criada/atualizada pela API grava dentro de `reconciled_summary.pdvApiSource`:
     ```json
     {
       "cnpj": "39768487000177",
       "lastIngestedAt": "2026-12-09T11:30:00.000Z",
       "batchId": "pdv_1796784600_a1b2",
       "shiftLabel": "Diário",
       "filesCountFromApi": 7,
       "lastFileTypes": ["pdv_vendas", "pdv_itens_vendidos", "..."]
     }
     ```
   - Ao consultar pelo CNPJ (`GET /by-cnpj/39768487000177`), o backend e o frontend localizam diretamente os pacotes e `parsedFilesSnapshot` associados àquele CNPJ.

---

## 4. Contrato REST (`server/src/api-gateway/cash-reconciliation.js`)

Base URL: `<BACKEND_URL>/api/v1/cash-reconciliation`  
(Em produção: `https://owckk0k8w8soo40w40owc4ss.69.62.92.212.sslip.io/api/v1/cash-reconciliation`)

### 4.1 `POST /ingest` — Enviar Relatórios do PDV (Multipart ou JSON)
- **Headers:** `x-api-key: <CHAVE_EMPRESA>` (ou `Authorization: Bearer <CHAVE_EMPRESA>`)
- **Opções de envio:**
  1. **`multipart/form-data`:**
     - Campos de texto: `cnpj` *(obrigatório, 14 dígitos com ou sem máscara)*; opcionais: `reference_date` (`YYYY-MM-DD`), `shift_label` (padrão `"Diário"`), `operator_name`, `cash_drawer_counted` (decimal em reais) ou `cash_drawer_counted_cents`, `notes`, `file_passwords` (JSON string opcional mapeando `{ "arquivo.xlsx": "senha" }` ou array de senhas).
     - Arquivos: de **1 a 15 arquivos** em qualquer field name (`files`, `file`, `relatorio_1`, etc., via `multer().any()`), limite `30 MB` por arquivo.
  2. **`application/json`:**
     ```json
     {
       "cnpj": "39768487000177",
       "reference_date": "2026-12-08",
       "shift_label": "Diário",
       "operator_name": "MARCELA",
       "cash_drawer_counted": 645.75,
       "files": [
         {
           "fileName": "Relatorio_Vendas_PDV.xlsx",
           "contentBase64": "UEsDBBQABgAI..."
         },
         {
           "fileName": "Fechamento_Caixa.txt",
           "contentText": "MOVIMENTO FECHADO: ..."
         }
       ]
     }
     ```
- **Respostas:**
  - `201 Created` (quando criou rascunho novo) ou `200 OK` (quando mesclou em rascunho existente):
    ```json
    {
      "ok": true,
      "action": "created",
      "cnpj": "39768487000177",
      "tenant_id": "uuid-da-empresa",
      "tenant_name": "Burguer Plus",
      "session_id": "uuid-da-sessao",
      "batch_id": "pdv_...",
      "reference_date": "2026-12-08",
      "shift_label": "Diário",
      "status": "draft",
      "health_score": 45,
      "totals": {
        "system_total_cents": 577623,
        "real_total_cents": 64575,
        "diff_cents": -513048
      },
      "checklist": {
        "score": 70,
        "completedCount": 7,
        "expectedCount": 10,
        "missingReports": ["OFX C6 Bank", "Rede", "C6 Pay"]
      },
      "files": [
        {
          "fileName": "Relatorio_Vendas_PDV.xlsx",
          "fileType": "pdv_vendas",
          "status": "ok",
          "rowCount": 89,
          "periodStart": "2026-12-08",
          "periodEnd": "2026-12-08",
          "warnings": []
        }
      ]
    }
    ```
  - `400 Bad Request`: CNPJ ausente/inválido ou nenhum arquivo enviado (`NO_FILES_PROVIDED` / `INVALID_CNPJ`).
  - `401 Unauthorized` / `403 Forbidden`: API Key inválida, desativada ou não autorizada para o CNPJ informado.
  - `404 Not Found`: Nenhuma loja cadastrada com aquele CNPJ.
  - `422 Unprocessable Entity`: Todos os arquivos enviados falharam na leitura (`error` ou `password_required` sem senha válida). Se ao menos 1 arquivo válido for lido, persiste os válidos e devolve status detalhado dos que precisarem de senha/correção.

### 4.2 `GET /by-cnpj/:cnpj` — Consulta de Arquivos e Sessões pelo CNPJ
- **Autenticação:**
  - `x-api-key` da empresa (para integrações externas / monitoramento); **OU**
  - Requisição do Frontend autenticado com `x-tenant-id` + sessão válida do ChatBoot (ou token Supabase do usuário autorizado na loja), mantendo estrito isolamento por `tenant_id`.
- **Query Params:** `?date=YYYY-MM-DD`, `?limit=15`, `?include_files=true` (quando `true`, inclui `parsedFilesSnapshot` completo de cada relatório para hidratação direta no frontend).
- **Retorno:** Lista sessões e cargas recebidas para aquele CNPJ ordenadas da mais recente para a mais antiga, incluindo contagem de arquivos recebidos da API (`filesCountFromApi`), checklist, metadados e snapshot dos arquivos.

### 4.3 `GET /checklist/:cnpj` — Status Leve do Dia
- **Query Param:** `?date=YYYY-MM-DD` (padrão: data do fechamento mais recente).
- Retorna resumo rápido de completude (`completedCount`, `expectedCount`, `pdvReportsReceived`, `missingItems`) para o PDV externo conferir se os 7 envios do dia completaram o bloco PDV.

### 4.4 `GET /health` — Verificação de Disponibilidade
- Retorna `{ ok: true, service: 'cash-reconciliation-api', timestamp }`.

---

## 5. Empacotamento Docker & Compartilhamento de Código

1. **`Dockerfile` (raiz):**
   - Copiar `src/utils/` para `/app/src/utils/`.
   - Após instalar dependências em `/app/server`, garantir resolução do pacote `xlsx` pelos módulos em `/app/src/utils/` via symlink `/app/node_modules -> /app/server/node_modules`.
2. **`server/package.json`:**
   - Adicionar `"xlsx": "^0.18.5"` em `dependencies` (mesma versão exata do `package.json` da raiz).
   - **Nota de governança:** como há alteração em `/server` e `/Dockerfile`, o deploy de servidor seguirá estritamente o pipeline `Deploy Server` sob comando explícito do usuário.
3. **`server/src/api-gateway/index.js` & `swagger.js`:**
   - Montar `cashReconciliationRoutes` em `/v1/cash-reconciliation`.
   - Incluir `cash-reconciliation.js` nas annotations JSDoc de `swagger.js` (`/swagger/teste.html`).

---

## 6. Experiência no Frontend (`Conferência Caixa`)

1. **Botões na Barra Superior / Dropzone (`CashUploadDropzone.tsx` & `CashReconciliationPage.tsx`):**
   - Ao lado de **`+ Adicionar Arquivos`** (tanto no banner de rascunho quanto na barra de dropzone vazia), incluir:
     - **`🔌 API PDV`**: abre o modal **API PDV & Manual do Desenvolvedor**.
     - **`📥 Buscar do PDV (CNPJ)`**: consulta `GET /api/v1/cash-reconciliation/by-cnpj/:cnpj` para o CNPJ configurado da empresa ativa. Se encontrar sessões/arquivos do PDV ainda não abertos ou mais recentes naquela data, permite abrir o rascunho ou mesclar os relatórios PDV na conferência atual em 1 clique.
2. **Modal Interativo `CashPdvApiModal.tsx` (Portal Glassmorphism SaaS, seguindo o padrão visual do `CrmBoardApiModal`):**
   - **Aba 1 — Credenciais, CNPJ & Teste Ao Vivo:**
     - Interruptor Ativar/Desativar API da loja;
     - Exibição/cadastro rápido do **CNPJ de referência** (ex.: `39.768.487/0001-77` ➔ normalizado `39768487000177`) persistido em `settings.cnpj` da empresa;
     - Gerador/rotacionador da chave `xpt_cash_live_...` com máscara e cópia em 1 clique;
     - URLs completas de Envio (`POST /ingest`) e Consulta (`GET /by-cnpj/:cnpj`);
     - Botão **"Testar Conexão & Consultar CNPJ Agora"** executando checagem real no endpoint `/health` e `/by-cnpj/:cnpj`.
   - **Aba 2 — Documentação & Regras para o Desenvolvedor:**
     - Resumo visual do fluxo de 7 relatórios (lote único vs envios parciais);
     - Regras facilitadoras (não precisa mapear qual arquivo é qual no nome do campo; aceita Multipart e JSON Base64/Texto; proteção contábil de caixa fechado; desbloqueio automático de planilhas C6 Pay pelo prefixo do CNPJ ou senha fixa);
     - Tabela de campos aceitos, estrutura JSON de resposta e códigos HTTP (`200/201`, `400`, `401`, `403`, `404`, `422`).
   - **Aba 3 — Exemplos Prontos + Download do Guia `.md`:**
     - Snippets dinâmicos já preenchidos com **Endpoint real + CNPJ real da loja + API Key (ou placeholder seguro quando oculta)** nas linguagens: **`cURL`**, **`C# (.NET HttpClient)`**, **`Node.js (fetch)`**, **`Python (requests)`** e **`PHP / Delphi`**.
     - Botão **"Baixar Documentação (.md)"** gerando arquivo Markdown completo pronto para o usuário enviar ao desenvolvedor do sistema do PDV.
3. **Documentação Estática Complementar:**
   - Gerador puro em `src/utils/cashPdvApiDocsHelper.mjs` usado tanto pelo modal (snippets dinâmicos e botão de download `.md`) quanto para manter paridade absoluta com o contrato da API.

---

## 7. Estratégia de Testes & Verificação

1. **Testes Unitários Puros (`node:test`):**
   - `src/utils/cashPdvApiHelper.test.mjs`: normalização/validação mod-11 de CNPJ (`39768487000177`), extração multi-campo de `settings`, resolução de `reference_date` majoritária, mesclagem híbrida substituindo `fileType` repetido sem perder OFX/maquininhas, proteção contábil criando novo rascunho ao lado de caixa fechado, e isolamento de `pdv_api:` fora da Fórmula 1 em `filterVisibleFormulaRules`.
   - `src/utils/cashPdvApiDocsHelper.test.mjs`: geração de snippets `cURL`, `C#`, `Node.js`, `Python`, `PHP/Delphi` e guia `.md` garantindo interpolação segura de CNPJ/endpoint.
2. **Testes de Integração HTTP do Gateway (`server/tests/cash-reconciliation-api.test.mjs`):**
   - Simulação real dos endpoints `/ingest` (Multipart e JSON Base64), `/by-cnpj/:cnpj`, `/checklist/:cnpj` e `/health` usando stubs do Supabase validando códigos HTTP `200`, `201`, `400`, `401`, `403`, `404` e `422`, autenticação por CNPJ + API Key, envio parcial incremental em 2 etapas e bloqueio de sobrescrita em caixa fechado.
3. **Quality Gate Frontend:**
   - `npx eslint` nos novos componentes e serviços;
   - `npx tsc -p tsconfig.app.json --noEmit` (zero novos erros nos arquivos modificados);
   - `npm run build` (`[TDZ Guardrail Passed]` + bundle Vite).
4. **Verificação em Produção Pós-Deploy:**
   - Após autorização do usuário (`Deploy Server` + `Deploy`), testar a rota em homologação/produção e validar consulta via CNPJ `39768487000177` garantindo resposta correta de ingestão e leitura pelo frontend.
