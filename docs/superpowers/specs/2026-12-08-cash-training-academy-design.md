# Design Spec — Academia de Treinamento Operacional Interativo (Conferência Caixa)

- **Data:** 2026-12-08
- **Status:** Em revisão do usuário (Aguardando aprovação para planejamento)
- **Escopo:** Frontend exclusivo (`Conferência Caixa`, sem alterações em `/server/` ou migrações obrigatórias no Supabase)
- **Biblioteca de Animação:** `framer-motion` (`^12.38.0`, já instalada em `package.json`)

---

## 1. Objetivo e Visão de Produto

Capacitar novos usuários e operadores iniciantes (inclusive pessoas sem familiaridade técnica com conciliação bancária, arquivos OFX ou planilhas de maquininhas) a operar **100% do módulo Conferência Caixa** com autonomia, clareza e zero risco de corromper dados reais em produção.

Ao clicar no botão **`🎓 Treinamento`** no cabeçalho superior da Conferência Caixa, o usuário abre um **Estúdio Interativo ("Cinema Sandbox + Prática Guiada")** que funciona **mesmo com o caixa vazio**, reproduzindo animações em estilo vídeo interativo:
1. **Zoom-Out Panorâmico** situando onde aquela ferramenta fica na tela inteira;
2. **Zoom-In Cinematográfico com Spotlight** focando no componente exato;
3. **Cursor Virtual Animado** simulando arraste de arquivos, digitação, seleção e cliques reais;
4. **Comparativo Ao Vivo "Antes ➔ Depois"** com leitura fixa **"O que você faz"** × **"O que esperar do sistema"**;
5. **Etapa Prática ("Sua Vez")** dentro do próprio simulador seguro para fixação antes de concluir a aula;
6. **Ponte em 1 Clique para a Tela Real**, direcionando o aluno à área correspondente quando desejar aplicar na prática.

---

## 2. Ponto de Entrada e Ergonomia da Interface

### 2.1 Botão no Topo (`CashReconciliationPage.tsx`)
- Posicionado na barra superior principal de navegação da tela `/conferencia-caixa`, visível tanto no **Dashboard Executivo** (`viewMode === 'dashboard'`) quanto dentro de qualquer **Conferência Aberta** (`viewMode === 'workspace'`).
- Exibe ícone didático (`GraduationCap`), rótulo **`Treinamento`** e pílula compacta de avanço (ex.: `0/15` inicial ➔ `15/15` concluído).
- Não altera, salva ou fecha nenhum rascunho/sessão ativa ao abrir ou fechar o estúdio.

### 2.2 Layout Responsivo do Estúdio (`CashTrainingModal.tsx`)
- Renderizado via Portal (`z-[10000]`) com estética Glassmorphism SaaS Premium (compatível com Modo Claro e Modo Escuro do ChatBoot).
- **Desktop / Notebook (`lg+`)**:
  - **Coluna Esquerda (320px)**: Trilha estruturada em 4 abas/grupos de nível, subcategorias colapsáveis, campo de busca sem acentos, barra de progresso por nível e botão discreto para reiniciar progresso.
  - **Área Central**: Cabeçalho da aula, **Palco Cinema (`CashTrainingStage`)** com proporção estável e `overflow-hidden`, faixa fixa **"O que você faz"** × **"O que esperar do sistema"**, desafio **"Sua Vez"** no passo final e **Barra de Player Estilo Vídeo** no rodapé.
- **Mobile & Tablet (`< lg`)**:
  - Lateral de aulas recolhe em seletor/gaveta superior de fácil toque;
  - Escala de Zoom-In do palco reduzida automaticamente (`mobileZoomScale = 1.08–1.15`) para evitar corte lateral em telas estreitas;
  - Todos os botões respeitam área mínima ergonômica de toque (`min-h-[42px]` + `active:scale-95`), sem rolagem horizontal (`overflow-x-hidden`).

---

## 3. Currículo Completo em 4 Níveis (9 Subcategorias • 15 Aulas)

Organização pedagógica progressiva cobrindo **100% dos recursos do módulo Conferência Caixa**:

### Nível 1 — Primeiros Passos (Para Quem Nunca Mexeu)
- **1.1 Visão Geral & Modos da Tela**
  1. **Painel Executivo (Dashboard) & Nova Conferência**: leitura da média de saúde, lista de fechamentos salvos, continuar rascunho, botões rápidos e recolhimento do menu lateral (`Abrir Menu / Fechar Menu`).
  2. **Modo Resumido × Modo Detalhado**: usar `[⚡ Resumido]` no dia a dia para conferir em segundos se bateu e ver urgências, ou `[🔬 Detalhado]` para auditoria minuciosa (com memória do último modo escolhido).
- **1.2 Importando e Validando os Arquivos**
  3. **Subindo Arquivos do PDV, Banco (OFX) e Maquininhas**: como selecionar/arrastar em lote `.xlsx`, `.xls`, `.csv`, `.ofx` e `.txt` sem precisar renomear, vendo o reconhecimento automático de DataDivas, C6 Bank, Itaú, Rede, C6 Pay e RelConferencia.
  4. **Lendo o Checklist 100% & Rotina da Loja**: o que significa `Checklist 10/10 (100%)`, como desativar relatórios que a loja não usa no dia e como cadastrar uma conta bancária extra na rotina.
  5. **Planilha com Senha (C6 Pay), Data Errada e Duplicados**: desbloquear planilha protegida memorizando senha fixa, entender o alerta vermelho pulsante de `Data errada` (arquivo de outro dia) e o descarte automático de `Arquivo duplicado ignorado`.

### Nível 2 — Básico (Leitura dos Valores & Fechamento Diário)
- **2.1 Lendo Saldos, Selos Visuais e Gaveta**
  6. **Veredito, Saúde (%) e Selos Visuais (`[PDV]` × `[Mesa/Delivery/Balcão]` × Banco/Maq.)**: interpretar `Total Sistema (PDV)`, `Total Real Apurado`, `Diferença Geral`, barra `Saúde do Caixa %` e distinguir na hora o que veio do **PDV + Módulo** do que entrou no **Banco / Maquininha**.
  7. **Dinheiro na Gaveta (`Só Sangria`), Pendentes e Fechar Caixa**: conferir `Esperado Pós-Sangria`, informar contagem ou clicar em `Só Sangria (R$ 0,00)`, confirmar `Pendentes = Sistema`, acompanhar `Rascunho na Nuvem` / `Salvo automático` e concluir em `Fechar Caixa`.
- **2.2 Conferência Express**
  8. **Conferência Express & Liquidação PAYGO D+1 Útil no OFX**: interpretar os 4 selos de validação de fonte no Espelho Express, entender troca automática entre canais e conferir a prova do próximo dia útil no extrato bancário.

### Nível 3 — Médio (Resolvendo Diferenças, Não-PDV & Cross-Dias)
- **3.1 Filtrando Créditos Fora do PDV**
  9. **Transferências / Entradas Não-PDV no PIX (`Não é PDV` e `Sempre Ignorar`)**: identificar alertas de transferências externas/CNPJ (ex.: `X POINT ST`, `LTDA`), desconsiderar sem apagar compras por QR Code do balcão e restaurar itens se necessário.
- **3.2 Sugestões, Tabela Lado a Lado & Raio-X**
  10. **Aceitando Sugestões de Vínculo (Troca de Forma & Pagamento Dividido 1:N)**: aprovar vínculos automáticos em `Confirmar Vínculo`, rejeitar falsos pares ou reclassificar pagamentos errados no PDV.
  11. **Tabela Lado a Lado, Vínculo Manual e Raio-X do Pedido**: usar busca por valor/módulo/cliente, amarrar manualmente `PDV × Banco` e abrir o Raio-X do pedido (itens consumidos + eventos de auditoria deduplicados).
- **3.3 Exceções de Gaveta & Fiados Cross-Dias**
  12. **Justificativas de Gaveta, Sangrias de Turno e Fundo Noite**: lançar saída em dinheiro não registrada no PDV (ex.: vale/bolo), ajustar sangria de turno e conferir descontos físicos.
  13. **Agenda Financeira Cross-Dias (Pagar Depois & Cupom Pendente)**: registrar falta ou cliente aguardando pagamento e dar baixa integral ou abatimento parcial nas sobras de dias posteriores.

### Nível 4 — Avançado (Taxas, Regras Permanentes, IA & Entrega)
- **4.1 Auditoria Financeira & Regras**
  14. **Auditoria de Taxas MDR (`Rede × C6 Pay`), Fórmula 1 e Auditor IA**: comparar taxa efetiva e `Economia possível`, ensinar o sistema com regras definitivas (`normalize_admin`, `ignore_ofx_memo`) e fazer perguntas ao Auditor IA.
- **4.2 Casos Especiais & Fechamento Executivo**
  15. **Forçar 100%, Recalcular, Trocar Caixa e Relatórios WhatsApp / PDF A4**: usar `Forçar 100%` preservando diferença real visível, reprocessar sessões antigas com `Recalcular`, alternar datas em `Trocar Caixa`, disparar resumo via WhatsApp e gerar PDF executivo.

---

## 4. Arquitetura Técnica e Contrato de Dados

### 4.1 Arquivos Criados / Modificados

| Arquivo | Responsabilidade |
| :--- | :--- |
| `src/utils/cashTrainingCatalog.mjs` | Definição declarativa dos 4 níveis, 9 subcategorias, 15 aulas, cenas, batidas de câmera, ações/resultados esperados e alvos de navegação real. Zero dependências de DOM/React para testabilidade direta em `node:test`. |
| `src/utils/cashTrainingProgressHelper.mjs` | Persistência em `localStorage`, normalização, busca sem acentos, cálculo de progresso por nível/total e recomendação da próxima aula. |
| `src/utils/cashTrainingProgressHelper.test.mjs` | Suíte TDD validando integridade estrutural de 100% do catálogo (níveis, subcategorias, câmera, textos, prática) + funções de progresso/busca. |
| `src/components/cash-reconciliation/CashTrainingStage.tsx` | Motor de câmera `framer-motion` (Zoom-Out ➔ Pan ➔ Zoom-In), máscara *Spotlight*, ponteiro animado `<TrainingCursor />` com ondas de clique/arraste e renderizadores vetoriais fiéis por família de cena. |
| `src/components/cash-reconciliation/CashTrainingModal.tsx` | Estúdio completo (Sidebar de trilhas, buscador, controles estilo vídeo `Play/Pause/Timeline/Velocidade/Voz`, cartões didáticos Fixos, validação prática *"Sua Vez"* e ponte *"Abrir na Tela Real"*). |
| `src/pages/CashReconciliationPage.tsx` | Inclusão do botão **`🎓 Treinamento`** no topo e handler seguro `handleNavigateFromTraining` (que fecha o modal e posiciona Modo/Aba/Checklist/Agenda sem alterar saldos). |

### 4.2 Estrutura Declarativa de Passo (`TrainingLessonStep`)
Cada aula contém de **4 a 5 batidas (steps)**:
1. `overview` (**Zoom-Out Panorâmico** `scale: 0.80`): localiza a seção na tela inteira;
2. `focus` (**Zoom-In no Alvo** `scale: 1.25–1.35`): aproxima com spotlight no elemento chave;
3. `action` (**Cursor em Ação** `scale: 1.28`): anima clique, arraste de arquivo ou digitação;
4. `outcome` (**Resultado Esperado** `scale: 1.0–1.15`): exibe o "Depois" atualizado nos saldos/badges;
5. `practice` (**Sua Vez — Prática Guiada** `scale: 1.18`): pausa automática aguardando clique do usuário no alvo iluminado dentro do palco seguro para marcar a aula como concluída (`interactiveTargetId`).

Cada passo fornece obrigatoriamente:
- `id`, `phase` (`'overview' | 'focus' | 'action' | 'outcome' | 'practice'`)
- `title`, `whatToDo` (**O que você faz**), `whatToExpect` (**Resultado esperado**)
- `durationMs` (tempo no playback automático em 1×)
- `camera`: `{ scale: number, originX: number, originY: number }` (porcentagem 0–100 de âncora focal suave na cena)
- `spotlightTargetId`: identificador do elemento iluminado no palco
- `cursor`: `{ xPct: number, yPct: number, mode: 'move' | 'click' | 'drag' | 'type' | 'hidden', caption?: string }`
- `sceneVariant` & `sceneState`: estado declarativo específico da família visual daquela aula (ex.: `{ drawerCounted: 'R$ 0,00', pixDiff: 'R$ 0,00', healthPct: 100 }`).

### 4.3 Engine de Câmera & Spotlight (`CashTrainingStage.tsx`)
- O palco possui um viewport fixo relativo (`aspect-[16/10]` em desktop/tablet, altura fluida controlada no mobile) com `overflow-hidden`.
- Dentro dele, o canvas da miniatura aplica `transformOrigin: "${originX}% ${originY}%"` animado com `framer-motion` (`transition={{ type: 'spring', stiffness: 120, damping: 22 }}`):
  - No **Zoom-Out** (`scale < 1`): exibe o quadro completo em contexto periférico com bordas sutis;
  - No **Zoom-In** (`scale > 1`): aproxima suavemente até o quadrante alvo (`originX%`, `originY%`) aplicando brilho/anel pulsante no elemento `spotlightTargetId` enquanto os demais cards atenuam a opacidade (`opacity-45`), criando efeito real de foco cinematográfico sem cortar texto.
- Reutiliza os componentes reais de identidade visual de [CashSourceBadge.tsx](file:///c:/Users/NOTE-(FORM)02JUL26/Documents/Projetos/Antigravity/ChatBoot/src/components/cash-reconciliation/CashSourceBadge.tsx) (`PdvSourceBadge`, `PdvModuleBadge`, `PixLogoBadge`, `RedeLogoBadge`, `C6PayLogoBadge`, `BankOfxLogoBadge`) para fidelidade total entre treinamento e tela real.

---

## 5. Persistência, Narração Opcional & Tratamento de Erros

- **Persistência em `localStorage`**: chave `cash_recon_training_progress_v1_{tenantId}_{userSlug}`, gravando `{ completedLessonIds: string[], lastLessonId: string | null, speechEnabled: boolean, updatedAt: string }` dentro de `try/catch`. Zero dependência de rede ou schema remoto.
- **Narração Opcional por Voz (pt-BR)**: controlada pelo toggle `🔊 Narrar / 🔇 Mudo` (desligado por padrão para evitar som inesperado no caixa; quando ativado e suportado por `window.speechSynthesis`, lê `title + whatToDo + whatToExpect` ao avançar de passo). Ao pausar, trocar passo/aula ou desmontar o modal, chama `window.speechSynthesis.cancel()` e limpa todos os `setTimeout`/`setInterval`.
- **Ponte Segura para Tela Real (`navigateTarget`)**:
  - Se o usuário estiver no Dashboard e escolher *"Abrir na Tela Real"* para uma aula do Workspace sem conferência aberta, abre uma orientação clara via toast (`"Abra uma conferência existente ou suba os arquivos do dia para praticar nesta área"`) e posiciona na área inicial segura;
  - Se houver conferência ativa, alterna apenas visualização/aba/modal (`viewMode`, `Resumido`/`Detalhado`, `requestedWorkbenchTab`, `Agenda` ou `Checklist`), nunca executando mutações contábeis automáticas.

---

## 6. Estratégia de Testes e Critérios de Aceitação

1. **Testes Unitários (TDD via `node --test src/utils/*.test.mjs`)**:
   - `cashTrainingProgressHelper.test.mjs` verifica:
     - Cobertura estrutural do catálogo: 4 níveis presentes, 10 subcategorias, exatamente 15 aulas com IDs únicos cobrindo todas as áreas previstas;
     - Cada aula possui passos coerentes (incluindo câmera de overview/zoom-out e zoom-in, textos não vazios de `whatToDo` e `whatToExpect`, e ao menos 1 passo interativo `practice` com `interactiveTargetId`);
     - Persistência de progresso (leitura segura em ambientes sem `storage`, gravação isolada por tenant/usuário, cálculo exato de `%`, busca ignorando acentos/maiúsculas, resolução da próxima aula pendente).
2. **Validações de Build e Código**:
   - `npx eslint` nos novos/modificados arquivos (`0` erros);
   - `npx tsc --noEmit` (`0` erros de tipagem);
   - `npm run build` (`check-tdz.cjs` sem TDZ + bundle Vite + PWA gerados sem falhas).
3. **Verificação Funcional de UI/UX**:
   - Botão `🎓 Treinamento` visível e acessível no topo do Dashboard e do Workspace;
   - Reprodução automática completa avançando por Zoom-Out ➔ Zoom-In ➔ Ação ➔ Resultado Esperado ➔ "Sua Vez";
   - Sem rolagem horizontal em Mobile (`375px`), Tablet (`768px`) e Desktop (`1280px+`).
