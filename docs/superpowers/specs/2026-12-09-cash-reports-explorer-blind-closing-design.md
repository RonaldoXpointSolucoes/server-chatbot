# Design Spec — Explorador Raio-X dos Relatórios Importados, Análise Forense do Fechamento Cego & Virada Bancária 01h (Conferência Caixa)

- **Data:** 2026-12-09
- **Status:** Aguardando revisão do usuário antes do plano de implementação (`writing-plans`)
- **Escopo:** Frontend React (`CashReconciliationWorkbench`, `CashUploadDropzone`, `CashReconciliationPage`), parsers puros (`cashFileParsers.mjs`), motor de conciliação (`cashReconciliationEngine.mjs`) e novo módulo analítico puro (`cashReportsExplorerHelper.mjs`). Compatível com o banco Supabase atual (sem DDL/migração SQL nova).

---

## 1. Visão Geral e Problema Resolvido

Durante a operação diária da Conferência de Caixa (como validado nos dados reais de `08/12/2026` e `07/12/2026`), surgem três necessidades críticas de transparência e investigação financeira:

1. **Transparência total dos 10 relatórios importados:** hoje os cards da barra de arquivos exibem apenas o nome e a contagem de linhas (`246 registro(s)`, `34 registro(s)`, `8 registro(s)` etc.), sem uma tela unificada onde o usuário possa navegar relatório por relatório, filtrar registros por valor/categoria/módulo/status/horário e conferir os dados brutos estruturados.
2. **Explicação aritmética e investigação do `fechamento_cego` no Dinheiro (`-159,23` vs `506,50` ➔ `665,73+`):**
   - Em `src/utils/cashFileParsers.mjs`, o parser `parseFechamentoResumoTxt` (seção `CONTROLE`) usa regex `([\d.]+,\d{2})` que **rejeita** números negativos na coluna `SISTEMA` (ex.: `-159,23`) e sufixo `+` na `DIFERENCA` (ex.: `665,73+`), omitindo completamente a linha `DINHEIRO` do resumo parseado (`caixaCegoDinheiro: null`).
   - Quando o caixa inicia o dia com **Fundo de Caixa = R$ 0,00** e ocorrem vales/pagamentos/sangrias (`262,90 - 222,13 - 200,00 = -159,23`), o sistema fica negativo enquanto a gaveta possui dinheiro físico contado (`506,50`). O usuário precisa enxergar **por que** deu `-159,23` vs `665,73+`, receber **hipóteses ranqueadas** (cruzando inclusive o saldo em dinheiro do caixa anterior no histórico, ex.: `07/12` fechou com `R$ 645,75`) e contar com um **Caça-Semelhanças Multi-Relatório** para localizar valores exatos, aproximados ou combinações de 2–3 lançamentos em qualquer relatório do dia.
3. **Resiliência na virada pós-expediente `D -> D+1` (`01h+` da manhã):**
   - Garantir que vendas realizadas na noite do dia `D` cujo banco ou adquirente registra apenas na madrugada de `D+1` (ex.: `01:00–05:30`, como lançamentos tardios que entram à `01h` e poucos da manhã) sejam absorvidas uniformemente no dia `D` para **OFX**, **C6 Pay** e **Rede**, ampliando a janela máxima de delay pós-fechamento de `6h` para **`8h`** (e corrigindo o gargalo em `Passe 3C.1` onde `Rede` ficava restrita a `exactMatchWindowSec` = `4h`).

---

## 2. Correção dos Parsers & Preservação para Fechamentos Salvos

### 2.1 Correção de `parseFechamentoResumoTxt` (`src/utils/cashFileParsers.mjs`)
- **Problema:** A regex atual da seção `CONTROLE`:
  `/^([A-Z.\s]+?)\s+([\d.]+,\d{2})\s+([\d.]+,\d{2})\*?\s+([\d.]+,\d{2}-?)/i`
  falha quando `SISTEMA` inicia com `-` (`-159,23`) ou quando `DIFERENCA` termina com `+` (`665,73+`) ou quando há `-` à esquerda.
- **Correção:**
  - Suportar sinal opcional `-` ou `+` à esquerda **e/ou** à direita em todas as colunas numéricas (`-?[\d.]+,\d{2}[*+-]?`) nas linhas de `CONTROLE` (`DINHEIRO`, `CARTAO`, `PIX`, `CORTESIA`, `PENDENTE`, `SANGRIA` e qualquer outro método).
  - Helper `parseSignedControleAmount(token)` normalizando corretamente `1.987,75-` ➔ `-198775`, `-159,23` ➔ `-15923` e `665,73+` ➔ `66573`.
  - Manter fallback de reconstituição no analisador forense caso uma sessão já salva no banco tenha sido parseada antes dessa atualização (usando `cashDrawerSummary` + `mov_fechamento_caixa` + `planilha_conferencia` quando `caixaCegoDinheiro` ainda estiver `null` no snapshot salvo).

---

## 3. Aba `📊 Raio-X Relatórios` — Explorador Unificado com Filtros

### 3.1 Pontos de Acesso na Interface
1. **Nova aba dedicada** no `CashReconciliationWorkbench` (`CashWorkbenchTabKey`: `'relatorios'`), posicionada junto às abas principais com badge indicando quantidade de arquivos carregados (ex.: `Relatórios 10`).
2. **Atalho direto nos cards de arquivo** em `CashUploadDropzone.tsx`: clicar em qualquer card dos relatórios importados (ex.: `fechamento_cego_T1_P0_2228.txt`, `vendas_do_dia.xlsx`, `Extrato_Conta_Corrente_C6Bank...ofx`, `Rede...csv`, `Relatorio-Vendas-C6Pay...xlsx`) abre diretamente a aba `📊 Raio-X Relatórios` já selecionada naquele arquivo.

### 3.2 Estrutura Visual e Responsividade
- **Seletor de Relatório (Sidebar em Desktop / Carrossel de Pílulas em Mobile):**
  - Exibe todos os arquivos anexados (`files`) agrupados por papel (**Fitas & Planilha PDV**, **PDV Detalhado**, **Bancos & Maquininhas**, **Outros/Erros**).
  - Cada card de seleção mostra ícone de origem, nome do arquivo, badge do período real (`periodStart .. periodEnd`), contagem real de registros/seções e alertas automáticos (ex.: badge âmbar/rosa se `controleRows` tiver diferença relevante, badge azul se houver lançamentos de madrugada `00h–05h30`, badge de senha auto-desbloqueada).
  - Inclui opção **"🔎 Visão Global (Todos os Relatórios)"** além da inspeção individual de cada arquivo, permitindo buscar um valor ou palavra em todos os relatórios ao mesmo tempo sem precisar trocar um por um.
- **Painel Principal do Relatório Selecionado:**
  - **Cabeçalho de Resumo do Arquivo:** nome, período, empresa/operador, turno, totalizadores específicos daquele arquivo (ex.: Vendas Brutas, Líquido, Taxas, Cancelados, Sangrias, Devedores, Status `Aprovada` × `Negada`).
  - **Barra Universal de Filtros (reativa e acumulável em memória):**
    1. **Busca livre:** texto (cliente, produto, garçom, descrição OFX, pedido/mesa, NSU, PDV/maquininha, motivo).
    2. **Forma / Tipo de Registro:** Dinheiro, PIX, Cartão (Crédito/Débito/Voucher), Pendentes/Fiado, Saídas/Vales/Sangria, Débito/Tarifa OFX, Liquidação de Adquirente (`PAYGO`), Cancelamentos, Descontos, Cortesia.
    3. **Módulo / Origem:** `MESA`, `DELIVERY`, `BALCAO`, `PDV`, `C6 BANK (OFX)`, `C6 PAY`, `REDE`, mais filtro por Bandeira/Terminal quando aplicável.
    4. **Status / Período:** Aprovados, Não Autorizados/Negados, Conciliados, Faltantes no Banco, Fora do Período (`outOfPeriod`), **"🌙 Madrugada / Virada (21h–05h30)"**.
    5. **Filtro por Valor & Semelhança:**
       - `Valor mín (R$)` e `Valor máx (R$)`;
       - Campo rápido **"Valor aproximado (R$)"** + seletor de margem (`Exato`, `±R$ 5`, `±R$ 20`, `±R$ 50`) para encontrar rapidamente valores como `~R$ 113` ou `~R$ 665,73`.
    6. Botão **"Limpar Filtros"** + **Totalizadores Dinâmicos da Seleção Filtrada** (`N registros exibidos`, `Soma Bruta`, `Taxas`, `Soma Líquida`).
  - **Renderização Adaptada por Tipo (`rawReportDataset`):**
    - **Arquivos tabulares** (`pdv_vendas`, `pdv_itens_vendidos`, `pdv_cancelamentos`, `pdv_descontos`, `adquirente_rede`, `adquirente_c6pay`, `extrato_ofx`, `extrato_generico`):
      - Tabela ordenada (por hora/data/valor/linha, com clique para ordenar colunas e badge de status de conciliação quando disponível).
      - Nota para `pdv_itens_vendidos`: diferencia visualmente itens principais e sub-linhas `isAggregateRow` (adicionais/complementos), exibindo também `feeRemovalReason` e `discountReason` quando preenchidos.
      - Cada linha possui botão **`🎯 Semelhantes`** que abre/foca o Caça-Semelhanças com o valor daquela linha!
    - **Arquivos estruturados sem tabela simples** (`fechamento_resumo_txt`, `fechamento_txt`, `rel_conferencia`):
      - Sub-cartões organizados e filtráveis por seção:
        - `fechamento_resumo_txt` (`fechamento_cego`): bloco **Análise Forense em Dinheiro** (quando houver divergência relevante), tabela **`CONTROLE` (F.Pagto × Sistema × Informado × Diferença)**, **Totais Gerenciais** (`Faturamento Bruto`, `Descontos`, `Pendentes`, `Faturamento Líquido`, `Suprimento`, `Pagamento Fornecedores`, `Saldo Final`), **Descontos no Caixa (`caixaDescontos`)** e **Mesas Transferidas**.
        - `fechamento_txt` (`mov_fechamento_caixa`): bloco **Gaveta & Saídas Detalhadas** (Sangria Intermediária vs Vale Funcionário vs Contas a Pagar vs `SANGRIA CX. RET`), **Devedores Pendentes (`pendingDebtors`)**, **Itens Cancelados** e **Outros Totais** (Pessoas, Taxa Entrega, Taxa Serviço Casa, Cupons Fiscais).
        - `rel_conferencia` (`planilha_conferencia`): **Bloco Dinheiro Manhã/Noite (`cashBlock`)** + comparativo completo **`Sistema × Real × Diferença` nas 10 categorias**.

---

## 4. Analisador Forense do `fechamento_cego` & Caça-Semelhanças (`cashReportsExplorerHelper.mjs`)

### 4.1 Diagnóstico Contábil do `-159,23` vs `506,50` (`+665,73`)
Módulo puro `analyzeBlindClosingDiscrepancy({ reconciliationResult, parsedFiles, historicalSessions })`:
1. **Reconstrução da Equação do Dinheiro:**
   - Extrai do dia (`fechamento_cego` + `mov_fechamento_caixa` + `rel_conferencia` + `cashDrawerSummary`):
     - `fundoManhaCents` (Fundo inicial lançado no PDV),
     - `vendaDinheiroCents`,
     - `saidasPagamentosCents` (lista detalhada: vales + contas a pagar),
     - `sangriaIntermediariaCents`,
     - `sistemaDinheiroCents` (ex.: `-15923`),
     - `informadoDinheiroCents` (ex.: `50650`),
     - `diferencaDinheiroCents` (`informado - sistema = +66573`).
   - Produz explicação didática em 3 linhas mostrando exatamente como os sinais `-` e `+` produziram aquele número.
2. **Motor de Hipóteses Ranqueadas com Ações Práticas:**
   - **Hipótese A — Fundo de Caixa Inicial não lançado no PDV (`FUNDO MANHÃ = R$ 0,00`):**
     - Aciona sempre que `fundoManhaCents === 0` e `sistemaDinheiroCents < 0` enquanto `informadoDinheiroCents > 0`.
     - Consulta as sessões anteriores mais recentes (`historicalSessions`, ordenadas por `reference_date DESC`) procurando o saldo de fechamento em dinheiro/sangria do turno anterior (ex.: sessão anterior `07/12` com `saldo_dinheiro` / `fundoNoiteCents` = **`R$ 645,75`** vs lacuna atual **`R$ 665,73`**, diferença de apenas `R$ 19,98`).
     - Mostra **Simulação Instantânea**: *"Se o troco de abertura de hoje tivesse sido R$ 645,75 (saldo de ontem) ou R$ 665,73, o esperado do sistema mudaria de `-R$ 159,23` para `R$ 486,52` (dif. +R$ 19,98) / `R$ 506,50` (dif. R$ 0,00)."*
   - **Hipótese B — Vales / Pagamentos ou Sangria lançados sem suprimento / duplicados:**
     - Soma e destaca individualmente todas as saídas que puxaram a gaveta para negativo (`VALE FUNC. - DAVID R$ 20,00`, `Contas a Pagar R$ 152,13`, `VALE TIAGO R$ 50,00`, `Sangria R$ 200,00`).
     - Verifica se alguma saída do TXT é semelhante ao gap ou também aparece como saída no OFX bancário (ex.: pagamento duplicado no caixa e na conta C6).
   - **Hipótese C — Pendentes/Fiados recebidos em Dinheiro ou inversão de Canal (`Cartão`/`PIX`):**
     - Cruza se há diferença complementar no `CONTROLE` de Cartão (ex.: `-R$ 1.987,75` por preenchimento parcial da operadora no fechamento cego mesmo com C6 Pay + Rede `100%` batidos no espelho digital), alertando o usuário que a diferença do Cartão no papel já está coberta pelas maquininhas.
     - Busca se vendas `DINHEIRO`, `PIX` faltante ou `PENDENTES` somam valores compatíveis com a divergência.

### 4.2 Caça-Semelhanças Multi-Relatório (`findValueSimilarities`)
Função pura determinística, executável tanto sobre `+R$ 665,73` quanto sobre qualquer valor digitado (ex.: `113,00`, `133,20`, `159,23`, `1.987,75`):
- **Pool unificado indexado de todos os arquivos e histórico recente:**
  - Vendas PDV (`pdv_vendas`),
  - Pendentes detalhados (`pendingDebtors` do `mov_fechamento_caixa`),
  - Saídas, Vales e Sangrias (`saidasDetalhadas`),
  - Cancelamentos (`pdv_cancelamentos`) e Descontos (`caixaDescontos` / `pdv_descontos`),
  - Lançamentos Bancários (`extrato_ofx` — créditos e débitos/transferências),
  - Transações das Maquininhas (`adquirente_rede` e `adquirente_c6pay`, aprovadas e negadas),
  - Itens Vendidos de alto valor (`pdv_itens_vendidos`),
  - Saldos de Dinheiro / Sangria das últimas sessões salvas (`historicalSessions`, D-1..D-7).
- **Três modos automáticos de correspondência:**
  1. **Match Direto / Aproximado:** itens unitários dentro da tolerância (`±R$ 25,00` padrão, ajustável pelo usuário de `R$ 0` até `R$ 100`), ordenados da menor distância (`|valor - alvo|`) para a maior.
  2. **Combinações de 2 Lançamentos (`A + B ≈ Alvo` ou `|A - B| ≈ Alvo`):** encontro rápido via índice ordenado (`O(N log N)` com limite seguro de pool e deduplicação), exibindo as melhores combinações que somam ou compensam o valor investigado (ex.: `Saldo dia anterior R$ 645,75 + Vale R$ 20,00 = R$ 665,75` — **Match EXATO 100%!** 🤯).
  3. **Combinações de 3 Lançamentos de Saída/Pendente/Venda (`A + B + C ≈ Alvo`):** aplicado sobre subconjunto focado (`top 45` candidatos por categoria relevante como Pendentes + Vales + Vendas não conciliadas) para evitar ruído e travamento de CPU, mantendo tempo de resposta `< 20ms`.

> **Nota sobre a descoberta nos dados reais (`07/12` + `08/12`):** Repare que no dia `07/12` sobrou **`R$ 645,75`** de dinheiro na gaveta, e em `08/12` há **`VALE FUNC. - DAVID R$ 20,00`**! `645,75 + 20,00 = 665,75` (apenas R$ 0,02 do `+665,73`) — o Caça-Semelhanças vai revelar esse tipo de conexão **instantaneamente** em tela!

---

## 5. Reforço da Regra Pós-Expediente `D -> D+1` (`01h` da Manhã Bancária)

Alterações focadas e seguras em `src/utils/cashReconciliationEngine.mjs`:
1. **`postCloseDelayWindowSec`:** ampliar o piso de `6 * 3600` (`6h`) para **`8 * 3600` (`8h`)**, garantindo que vendas realizadas a partir das `18:00` do dia `D` e compensadas pelo banco/adquirente até `05:30` da manhã de `D+1` (incluindo o caso típico de `23:xx ➔ 01:xx` ou `19:xx ➔ 01:xx`) sejam sempre consideradas dentro da tolerância de atraso pós-expediente.
2. **Tratamento uniforme da Rede na madrugada (`Passe 3C.1` e `3C.2`):**
   - Na linha `2884`, quando a transação `Rede` ocorrer realmente na janela da madrugada de `D+1` (`00:00 <= hora <= 04:00`), aplicar `postCloseDelayWindowSec` (`8h`) em vez de limitar a `exactMatchWindowSec` (`4h`), preservando integralmente o filtro `(secondsOfDay <= 4h)` que bloqueia vendas das 12h da tarde do dia seguinte.
   - Em `Passe 3C.2` (troca de forma de pagamento pós-expediente), permitir também candidato `Rede` estritamente dentro de `00:00..04:00` da madrugada de `D+1` quando houver venda noturna correspondente pendente em `D`.
3. **Sinalização na UI:** manter/exibir nos resultados conciliados e no **Raio-X Relatórios** o rótulo claro `Compensação pós-expediente D+1 (01h+ • delay bancário de X min)` e o filtro rápido `🌙 Madrugada / Virada` no explorador.

---

## 6. Arquitetura de Arquivos & Testes

| Arquivo | Responsabilidade |
|---|---|
| `src/utils/cashFileParsers.mjs` | Corrigir regex de `CONTROLE` em `parseFechamentoResumoTxt` (`-159,23` e `665,73+`). |
| `src/utils/cashReconciliationEngine.mjs` | Ampliar janela pós-expediente `D+1` (`01h+`) para `8h` uniforme entre OFX, C6 Pay e Rede madrugada. |
| `src/utils/cashReportsExplorerHelper.mjs` *(novo)* | Normalização unificada de linhas/seções dos 10 relatórios, filtros universais, `analyzeBlindClosingDiscrepancy` e `findValueSimilarities` (1, 2 e 3 itens). |
| `src/components/cash-reconciliation/CashReportsExplorerPanel.tsx` *(novo)* | Tela completa `📊 Raio-X Relatórios` (lista de arquivos + filtros + tabelas/blocos + Painel Analisador do Fechamento Cego + Modal/Painel interativo Caça-Semelhanças). |
| `src/components/cash-reconciliation/CashUploadDropzone.tsx` | Tornar os cards dos relatórios clicáveis para abrir a aba `📊 Raio-X Relatórios` já selecionada naquele arquivo. |
| `src/components/cash-reconciliation/CashReconciliationWorkbench.tsx` | Registrar nova aba `relatorios` (`📊 Raio-X Relatórios`), repassar `historicalSessions` para comparação com dia anterior e integrar atalhos no Espelho (`Dinheiro em Gaveta`). |
| `src/pages/CashReconciliationPage.tsx` | Encaminhar `sessions` e `requestedExplorerFileId` ao workbench para foco direto ao clicar em um arquivo. |
| `src/utils/cashFileParsers.test.mjs`, `cashReconciliationEngine.test.mjs`, `cashReportsExplorerHelper.test.mjs` *(novo)* | Testes TDD cobrindo `-159,23 / 665,73+` no `fechamento_cego`, cenários `01h15` `D+1` no motor (`OFX`/`Rede`/`C6Pay`), filtros de todos os 10 tipos de relatórios, hipóteses do fechamento cego e Caça-Semelhanças (exato + aproximado + 2/3 itens). |

---

## 7. Spec Self-Review

- **Sem placeholders (`TBD`/`TODO`):** todas as regras, formatos de arquivo e interfaces estão explícitos e alinhados com `cashFileParsers.mjs` e `cashReconciliationEngine.mjs`.
- **Compatibilidade Supabase / Backend:** zero necessidade de alterar tabelas SQL ou servidor Node (`server/`) — mantém `AGENTS.md` (Arquitetura Client-Side First).
- **Segurança & Privacidade:** todo cálculo roda localmente no navegador com os arquivos já carregados e sessões já autorizadas do tenant.
