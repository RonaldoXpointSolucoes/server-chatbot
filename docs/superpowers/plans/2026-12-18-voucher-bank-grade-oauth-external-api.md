# Voucher Corporativo v3 (Ledger Bancário, Google OAuth Obrigatório no 1º Acesso & API GastroFood/Totem) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans and superpowers:test-driven-development to implement and verify this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Elevar o ecossistema **Voucher Gestão + Portal B2B + Ingresso Colaborador + Terminal Caixa + API Externa (GastroFood / Totem)** ao padrão de segurança bancária, com rastreabilidade imutável SHA-256 de saldos, vínculo obrigatório de Conta Google em 1 clique após o primeiro acesso com senha, suporte a consumo parcial/integral como moeda virtual e 100% dos botões funcionais e testados.

**Architecture:**
1. **PostgreSQL Bank-Grade Core (`20261218_voucher_v3_bank_grade_ledger_oauth_api.sql`)**: Revoga privilégios diretos de escrita (`INSERT/UPDATE/DELETE/TRUNCATE`) de `anon` e `authenticated` nas tabelas financeiras, exigindo passagem exclusiva por RPCs `SECURITY DEFINER` com `FOR UPDATE`. Impõe cadeia criptográfica `prev_hash -> hash_transacao` (SHA-256) e trigger anti-adulteração (`BEFORE UPDATE OR DELETE`) em `voucher_events`, além de saldo remanescente (`valor_original`, `valor_utilizado`, `saldo_disponivel`) em `vouchers` e chaves de API com hash SHA-256 em `voucher_api_keys`.
2. **Autenticação B2B em 2 Estágios (`google-oauth-one-click`)**: No 1º acesso com usuário e senha temporária, emite sessão restrita de onboarding (`requires_google_link = true`) que bloqueia movimentações financeiras até o vínculo em 1 clique com uma conta Google real verificada no servidor; nos acessos seguintes, exige login via Conta Google vinculada (com opção administrativa de reset de vínculo pelo restaurante em **Acesso & Senha**).
3. **Gateway REST Externo (`/api/v1/vouchers/external/*`)**: Endpoints autenticados por chave de API da loja (`vch_live_...` em `x-voucher-api-key` / `x-api-key`) com idempotência estrita (`Idempotency-Key`) para consulta/simulação (`/validate`), consumo parcial ou total (`/redeem`), estorno de pedido cancelado (`/reverse`) e reconciliação (`/ledger`).

**Tech Stack:** PostgreSQL / PL/pgSQL (`pgcrypto`), Supabase Auth (Google OAuth2), Node.js + Express (`server/src/voucher-engine`, `server/src/api-gateway/vouchers.js`), React 18 + TypeScript + Tailwind CSS.

## Global Constraints
- **Zero Input Manual de E-mail Google:** O botão Google deve abrir imediatamente `accounts.google.com` via `window.open` síncrono no clique com fallback automático na mesma aba (`google-oauth-one-click`) e instância isolada `sb-voucher-b2b-google-oauth` para nunca derrubar a sessão CRM do lojista em outra aba.
- **Imutabilidade Financeira:** Nenhum saldo de empresa (`saldo_credito >= 0`) ou saldo de voucher (`saldo_disponivel >= 0`, `valor_utilizado + saldo_disponivel = valor_original`) pode ficar negativo ou ser alterado fora das RPCs auditadas.
- **Idempotência de Rede (GastroFood / Totem):** Repetições da mesma requisição com `idempotencyKey` devem retornar o comprovante original sem debitar duas vezes.
- **Sem Deploy Automático:** Não executar `git push`, `Deploy` ou `Deploy Server` sem comando explícito do usuário (`AGENTS.md`).

## Review Focus
1. **Duplo clique / retry de rede no GastroFood ou Totem:** Duas chamadas concorrentes `POST /api/v1/vouchers/external/redeem` com o mesmo `idempotencyKey` ou `FOR UPDATE` no último saldo disponível nunca podem debitar acima de `saldo_disponivel`.
2. **Reuso de senha antiga após vínculo Google:** Após a empresa concluir o 1º acesso e vincular o Google, tentar entrar apenas com usuário+senha inicial deve ser recusado exigindo o login Google vinculado.
3. **Manipulação via DevTools / PostgREST:** Tentativa de `UPDATE vouchers SET valor = 99999` ou `DELETE FROM voucher_events` com token `authenticated` deve falhar por `permission denied` + trigger de imutabilidade.
4. **Conta do pedido maior que o saldo do voucher:** Um pedido de `R$ 68,00` pago com voucher de `R$ 50,00` (`capAtAvailableBalance: true`) deve abater `R$ 50,00`, zerar o voucher (`RESGATADO`) e retornar `customerRemainingToPay: 18.00`.
5. **Filtros do Extrato / Ledger e botões do painel:** Todos os filtros (`Emissões`, `Resgates`, `Consumos Parciais`, `Estornos`, `Vínculos Google`) e os 6+ botões de cada empresa parceira devem responder com dados reais.

---

### Task 1: Migração PostgreSQL v3 — Core Bancário, Hash Chain SHA-256, Saldo Parcial, Vínculo Google e Chaves de API

**Files:**
- Create: `supabase/migrations/20261218_voucher_v3_bank_grade_ledger_oauth_api.sql`
- Modify: `server/src/index.js` (carregar e executar o SQL idempotente v3 dentro de `runMigrations()`)

- [ ] **Step 1:** Evoluir schema de `voucher_empresas_parceiras` (`google_email`, `google_uid`, `google_nome`, `google_linked_at`, `exigir_vinculo_google`, `primeiro_acesso_concluido`, `CHECK (saldo_credito >= 0)`), `voucher_portal_sessions` (`auth_method`, `google_verified`), `vouchers` (`valor_original`, `valor_utilizado`, `saldo_disponivel`, `permite_uso_parcial`, `CHECK` de conservação de valor), `voucher_events` (`prev_hash`, `natureza`, `saldo_anterior`, `saldo_posterior`, `origem_canal`, `referencia_externa`, `idempotency_key` único por tenant) e criar `voucher_api_keys`.
- [ ] **Step 2:** Criar triggers `trg_voucher_events_hash_chain` (`BEFORE INSERT` calculando `prev_hash` e `hash_transacao` SHA-256 com lock transacional por tenant) e `trg_voucher_events_immutable` (`BEFORE UPDATE OR DELETE` bloqueando adulteração), fazendo backfill da cadeia nos eventos existentes.
- [ ] **Step 3:** Revogar `INSERT, UPDATE, DELETE, TRUNCATE` diretos de `anon` e `authenticated` nas tabelas financeiras; atualizar `voucher_sanitize_partner` e RPCs do Portal B2B para exigir `google_verified` quando `exigir_vinculo_google = true`.
- [ ] **Step 4:** Criar RPCs:
  - `voucher_portal_complete_google_link(p_portal_token, p_google_uid, p_google_email, p_google_nome)`
  - `voucher_portal_google_login(p_google_uid, p_google_email, p_tenant_id)`
  - `voucher_merchant_reset_partner_google(p_tenant_id, p_empresa_id, p_exigir_google)`
  - `voucher_merchant_create_api_key(p_tenant_id, p_nome, p_canais)` / `voucher_merchant_list_api_keys(p_tenant_id)` / `voucher_merchant_revoke_api_key(p_tenant_id, p_key_id)`
  - `voucher_redeem_atomic(...)` (consumo total/parcial com idempotência e suporte a Terminal Caixa, GastroFood e Totem)
  - `voucher_reverse_redemption_atomic(...)` (estorno atômico idempotente de consumo)
  - `voucher_audit_ledger_integrity(p_tenant_id)` (auditoria matemática + verificação da cadeia SHA-256).

### Task 2: Motor Backend & API Externa GastroFood / Totem + Verificação Server-Side Google OAuth

**Files:**
- Modify: `server/src/voucher-engine/index.js`
- Modify: `server/src/api-gateway/vouchers.js`
- Test: `server/tests/voucher-bank-ledger-api.test.mjs`

- [ ] **Step 1:** Escrever suíte TDD `server/tests/voucher-bank-ledger-api.test.mjs` cobrindo validação de QR JWT, autenticação de API Key (`vch_live_...`), simulação de desconto (`/external/validate`), consumo parcial + consumo total + idempotência (`/external/redeem`), estorno (`/external/reverse`) e verificação Google OAuth server-side (`/portal/auth/google-link` e `/portal/auth/google-login`).
- [ ] **Step 2:** Implementar métodos no `VoucherEngine` e rotas em `server/src/api-gateway/vouchers.js`:
  - `POST /api/v1/vouchers/portal/auth/google-link` e `POST /api/v1/vouchers/portal/auth/google-login` (validando o JWT real do Google via `supabase.auth.getUser(googleAccessToken)` e confirmando identidade `google` verificada antes de chamar as RPCs via `service_role`).
  - `GET /api/v1/vouchers/external/status`, `POST /api/v1/vouchers/external/validate`, `POST /api/v1/vouchers/external/redeem`, `POST /api/v1/vouchers/external/reverse`, `GET /api/v1/vouchers/external/ledger`.
  - Atualizar `/redeem/reserve` e `/redeem/confirm` para suportar `amount` (baixa parcial ou integral) e recibo automático via WhatsApp ao colaborador.

### Task 3: Cliente Google OAuth 1-Clique Isolado & Fluxo de 1º Acesso no Portal B2B

**Files:**
- Create: `src/utils/voucherPortalGoogleOAuth.ts`
- Modify: `src/services/voucherService.ts`
- Modify: `src/pages/voucher/CompanyPortalLogin.tsx`
- Modify: `src/pages/voucher/CompanyPortalDashboard.tsx`

- [ ] **Step 1:** Criar `src/utils/voucherPortalGoogleOAuth.ts` com cliente Supabase isolado (`storageKey: 'sb-voucher-b2b-google-oauth'`), abertura síncrona de popup para `/auth/v1/authorize?provider=google` no `onClick` (com fallback same-tab automático), comunicação multi-canal (`postMessage`, `BroadcastChannel`, `localStorage`) e zero input manual de e-mail.
- [ ] **Step 2:** Atualizar `CompanyPortalLogin.tsx` com botão **"Entrar com Conta Google"** em 1 clique, seletor multi-estabelecimento para Google e etapa de **Validação Obrigatória de 1º Acesso (Vincular Conta Google)** logo após o login inicial com usuário e senha.
- [ ] **Step 3:** Atualizar `CompanyPortalDashboard.tsx` para bloquear qualquer tela operacional caso a sessão esteja pendente de vínculo Google (`requires_google_link`), exibir selo de Conta Google Verificada no topo e mostrar barra de saldo parcial (`R$ restante / R$ original`) nos vouchers emitidos.

### Task 4: 100% dos Botões no Voucher Gestão, Modal API GastroFood/Totem, Terminal Caixa Parcial & Ingresso VIP

**Files:**
- Modify: `src/pages/voucher/VoucherDashboard.tsx`
- Modify: `src/components/voucher/VoucherPartnerModals.tsx`
- Modify: `src/components/voucher/VoucherIssueModals.tsx`
- Create: `src/components/voucher/VoucherExternalApiModal.tsx`
- Modify: `src/pages/voucher/VoucherScanner.tsx`
- Modify: `src/pages/voucher/VoucherViewer.tsx`

- [ ] **Step 1:** Em `PartnerAccessModal` (`VoucherPartnerModals.tsx`), exibir status real da Conta Google vinculada (`google_email`, data do vínculo), toggle de exigência Google e botão **"Resetar Vínculo Google (Reabrir 1º Acesso)"**.
- [ ] **Step 2:** Criar `VoucherExternalApiModal.tsx` (acessível pelo botão **"API GastroFood & Totem"** no cabeçalho e em Configurar Loja) com geração/revogação de chaves `vch_live_...`, documentação pronta cURL/JSON para GastroFood/Totem e **Simulador Sandbox ao Vivo** (Validar, Debitar Parcial e Estornar).
- [ ] **Step 3:** Em `VoucherDashboard.tsx`, tornar os 4 cards KPI superiores clicáveis, corrigir 100% dos filtros do `EXTRATO / LEDGER`, adicionar botão **"Auditar Integridade Bancária (SHA-256)"**, exibir selo Google + botão rápido **"Ver Extrato"** nos cards das Empresas Parceiras e progresso de saldo parcial na lista de Vouchers.
- [ ] **Step 4:** Em `VoucherScanner.tsx` e `VoucherViewer.tsx`, suportar **Baixa Total ou Abatimento Parcial (Moeda Virtual)** com cálculo automático de eventual diferença a pagar no caixa e exibição clara de `Saldo Disponível` vs `Valor Original` no ingresso do colaborador.

### Task 5: Aplicação Segura da Migração v3 & Bateria E2E Completa (Banco + API + UI Build)

**Files:**
- Create: `server/tests/voucher-e2e-lifecycle.test.mjs`

- [ ] **Step 1:** Aplicar `20261218_voucher_v3_bank_grade_ledger_oauth_api.sql` de forma idempotente via pooler PostgreSQL preservando intactos os dados existentes (`Marcenaria`, `TGA`, `Burguer Plus`, `Terras Gonçalves`).
- [ ] **Step 2:** Executar testes unitários, teste E2E real transacional (Empresa -> Recarga -> Colaborador -> Emissão -> Validação GastroFood/Totem -> Consumo Parcial -> Consumo Restante -> Estorno -> Auditoria SHA-256 -> Limpeza de dados de teste), `npx tsc --noEmit` e `npm run build` com 0 erros.
