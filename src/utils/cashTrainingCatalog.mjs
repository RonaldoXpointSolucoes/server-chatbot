/**
 * Catálogo declarativo oficial da Academia de Treinamento Operacional da Conferência Caixa.
 * Cobre 100% do módulo em 4 níveis, 10 subcategorias e 15 aulas com storyboards de
 * câmera (Zoom-Out -> Zoom-In -> Cursor -> Resultado Esperado -> Prática Guiada).
 */

export const CASH_TRAINING_LEVELS = [
  {
    id: 'primeiros_passos',
    order: 1,
    label: 'Primeiros Passos',
    subtitle: 'Para quem nunca usou o módulo: navegação, modos e envio dos primeiros arquivos.',
    badgeTone: 'emerald'
  },
  {
    id: 'basico',
    order: 2,
    label: 'Básico',
    subtitle: 'Leitura clara dos saldos, selos PDV × Banco, gaveta física e fechamento do dia.',
    badgeTone: 'sky'
  },
  {
    id: 'medio',
    order: 3,
    label: 'Médio',
    subtitle: 'Resolvendo transferências Não-PDV, sugestões, vínculos manuais e fiados entre dias.',
    badgeTone: 'amber'
  },
  {
    id: 'avancado',
    order: 4,
    label: 'Avançado',
    subtitle: 'Auditoria de taxas MDR, regras permanentes Fórmula 1, Auditor IA e envio executivo.',
    badgeTone: 'purple'
  }
];

export const CASH_TRAINING_SUBCATEGORIES = [
  { id: 'visao_geral_modos', levelId: 'primeiros_passos', label: '1.1 Visão Geral & Modos da Tela', order: 1 },
  { id: 'upload_checklist_senhas', levelId: 'primeiros_passos', label: '1.2 Importação, Checklist & Senhas', order: 2 },
  { id: 'leitura_saldos_gaveta', levelId: 'basico', label: '2.1 Leitura de Saldos & Gaveta', order: 3 },
  { id: 'conferencia_express', levelId: 'basico', label: '2.2 Conferência Express & PAYGO D+1', order: 4 },
  { id: 'filtro_nao_pdv', levelId: 'medio', label: '3.1 Filtrando Entradas Não-PDV', order: 5 },
  { id: 'sugestoes_tabela_raiox', levelId: 'medio', label: '3.2 Sugestões, Tabela & Raio-X', order: 6 },
  { id: 'excecoes_gaveta_agenda', levelId: 'medio', label: '3.3 Saídas da Gaveta & Cross-Dias', order: 7 },
  { id: 'taxas_formula_ia', levelId: 'avancado', label: '4.1 Taxas MDR, Fórmula 1 & Auditor IA', order: 8 },
  { id: 'casos_especiais_entrega', levelId: 'avancado', label: '4.2 Forçar 100%, Recalcular & Relatórios', order: 9 }
];

export const CASH_TRAINING_LESSONS = [
  // =========================================================================
  // NÍVEL 1 — PRIMEIROS PASSOS
  // =========================================================================
  {
    id: 'pp_dashboard_overview',
    levelId: 'primeiros_passos',
    subcategoryId: 'visao_geral_modos',
    order: 1,
    title: 'Navegando no Painel Histórico & Criando Nova Conferência',
    summary: 'Entenda a tela inicial da Conferência Caixa, como recolher o menu lateral e como começar um fechamento novo.',
    estimatedSeconds: 22,
    tags: ['dashboard', 'inicio', 'nova conferencia', 'menu lateral', 'historico'],
    sceneVariant: 'dashboard',
    navigateTarget: { area: 'dashboard', requiresLoadedSession: false },
    steps: [
      {
        id: 'pp1_overview',
        phase: 'overview',
        title: 'Visão Geral do Painel Executivo',
        whatToDo: 'Observe a tela inicial da Conferência Caixa com o menu lateral recolhido para dar mais espaço de trabalho.',
        whatToExpect: 'Você vê os cartões de histórico salvo, a média de saúde dos caixas e o botão principal de Nova Conferência.',
        durationMs: 4200,
        camera: { scale: 0.80, originX: 50, originY: 50 },
        spotlightTargetId: 'dash_grid',
        cursor: { xPct: 50, yPct: 48, mode: 'move' },
        sceneState: { stage: 'overview', sidebarOpen: false }
      },
      {
        id: 'pp1_focus_menu',
        phase: 'focus',
        title: 'Botão Abrir / Fechar Menu Lateral',
        whatToDo: 'Quando precisar trocar para o Chat ou CRM, clique em "Abrir Menu" no canto superior esquerdo.',
        whatToExpect: 'O menu principal do sistema abre e fecha na hora sem perder sua conferência aberta.',
        durationMs: 3800,
        camera: { scale: 1.28, originX: 14, originY: 12 },
        spotlightTargetId: 'sidebar_toggle_btn',
        cursor: { xPct: 14, yPct: 12, mode: 'click' },
        sceneState: { stage: 'menu_clicked', sidebarOpen: true }
      },
      {
        id: 'pp1_action_new',
        phase: 'action',
        title: 'Iniciando o Caixa de Hoje',
        whatToDo: 'Clique no botão verde "+ Nova Conferência" (ou em um card salvo para continuar um rascunho).',
        whatToExpect: 'O painel abre a área de trabalho pronta para receber os relatórios do PDV, extratos e maquininhas.',
        durationMs: 4000,
        camera: { scale: 1.28, originX: 82, originY: 24 },
        spotlightTargetId: 'dash_new_btn',
        cursor: { xPct: 82, yPct: 24, mode: 'click', caption: 'Clicando em Nova Conferência' },
        sceneState: { stage: 'opening_new', sidebarOpen: false }
      },
      {
        id: 'pp1_practice',
        phase: 'practice',
        title: 'Sua Vez: Abrir Nova Conferência',
        whatToDo: 'Clique agora no botão iluminado "+ Nova Conferência" dentro da miniatura para concluir esta aula.',
        whatToExpect: 'Ao clicar no simulador, a lição é marcada como concluída sem alterar seus dados reais.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 78, originY: 28 },
        spotlightTargetId: 'dash_new_btn',
        interactiveTargetId: 'dash_new_btn',
        cursor: { xPct: 82, yPct: 24, mode: 'hidden' },
        sceneState: { stage: 'practice', sidebarOpen: false }
      }
    ]
  },

  {
    id: 'pp_summary_vs_detailed',
    levelId: 'primeiros_passos',
    subcategoryId: 'visao_geral_modos',
    order: 2,
    title: 'Escolhendo entre Modo Resumido e Modo Detalhado',
    summary: 'Alterne entre a leitura rápida de urgências (Resumido) e a auditoria completa linha a linha (Detalhado).',
    estimatedSeconds: 22,
    tags: ['resumido', 'detalhado', 'modo', 'limpo', 'urgencias'],
    sceneVariant: 'mode_toggle',
    navigateTarget: { area: 'workspace', displayMode: 'summary', requiresLoadedSession: true },
    steps: [
      {
        id: 'pp2_overview',
        phase: 'overview',
        title: 'Tela Limpa vs Auditoria Completa',
        whatToDo: 'Na parte superior direita, note o seletor segmentado "[⚡ Resumido | 🔬 Detalhado]".',
        whatToExpect: 'O sistema sempre lembra o último modo que você escolheu ao abrir os próximos caixas.',
        durationMs: 4200,
        camera: { scale: 0.80, originX: 50, originY: 50 },
        spotlightTargetId: 'mode_screen',
        cursor: { xPct: 56, yPct: 16, mode: 'move' },
        sceneState: { mode: 'detailed' }
      },
      {
        id: 'pp2_focus',
        phase: 'focus',
        title: 'Foco no Seletor de Visualização',
        whatToDo: 'Use "Resumido" na rotina diária para saber se o caixa bateu e ver apenas o que exige ação urgente.',
        whatToExpect: 'Taxas secundárias e as 8 abas ficam guardadas para deixar a tela leve e objetiva.',
        durationMs: 3800,
        camera: { scale: 1.32, originX: 58, originY: 14 },
        spotlightTargetId: 'mode_switcher_pill',
        cursor: { xPct: 53, yPct: 14, mode: 'click', caption: 'Ativando Modo Resumido' },
        sceneState: { mode: 'summary' }
      },
      {
        id: 'pp2_outcome',
        phase: 'outcome',
        title: 'Resultado no Modo Resumido',
        whatToDo: 'Veja que só aparecem o veredito do caixa, os 4 canais e as pendências urgentes; se precisar investigar fundo, volte para "Detalhado".',
        whatToExpect: 'Alternar entre os dois modos é instantâneo e nunca apaga o que você digitou ou conciliou.',
        durationMs: 4200,
        camera: { scale: 1.06, originX: 50, originY: 66 },
        spotlightTargetId: 'mode_summary_urgency',
        cursor: { xPct: 50, yPct: 68, mode: 'move' },
        sceneState: { mode: 'summary' }
      },
      {
        id: 'pp2_practice',
        phase: 'practice',
        title: 'Sua Vez: Trocar para Detalhado',
        whatToDo: 'Clique no botão "[🔬 Detalhado]" no simulador para praticar a troca para a visão completa.',
        whatToExpect: 'As 8 abas minuciosas e métricas de taxas retornam na hora.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 58, originY: 16 },
        spotlightTargetId: 'mode_switcher_pill',
        interactiveTargetId: 'mode_switcher_pill',
        cursor: { xPct: 62, yPct: 14, mode: 'hidden' },
        sceneState: { mode: 'summary' }
      }
    ]
  },

  {
    id: 'pp_upload_batch_files',
    levelId: 'primeiros_passos',
    subcategoryId: 'upload_checklist_senhas',
    order: 3,
    title: 'Como Subir os Arquivos do PDV, Banco (OFX) e Maquininhas',
    summary: 'Aprenda como baixar os arquivos do dia e enviá-los todos de uma vez sem precisar renomear.',
    estimatedSeconds: 24,
    tags: ['importar', 'upload', 'arquivo', 'ofx', 'c6', 'rede', 'datadivas', 'excel'],
    sceneVariant: 'upload_checklist',
    navigateTarget: { area: 'workspace', actionModal: 'checklist', requiresLoadedSession: false },
    steps: [
      {
        id: 'pp3_overview',
        phase: 'overview',
        title: 'Área Única de Envio em Lote',
        whatToDo: 'Localize a área tracejada de envio de arquivos logo no topo da nova conferência.',
        whatToExpect: 'Ela aceita planilhas .xlsx/.xls/.csv, extratos bancários .ofx e fitas .txt do PDV tudo junto.',
        durationMs: 4200,
        camera: { scale: 0.80, originX: 50, originY: 42 },
        spotlightTargetId: 'upload_zone',
        cursor: { xPct: 50, yPct: 32, mode: 'move' },
        sceneState: { filesCount: 0, checklistPct: 0 }
      },
      {
        id: 'pp3_action',
        phase: 'action',
        title: 'Arrastando ou Selecionando os Arquivos',
        whatToDo: 'Clique em "Carregar Arquivos" (ou arraste os 10 arquivos da pasta do dia diretamente para dentro da caixa).',
        whatToExpect: 'O sistema lê o conteúdo interno de cada arquivo e identifica sozinho qual é PDV, C6 OFX, Rede e C6 Pay.',
        durationMs: 4200,
        camera: { scale: 1.26, originX: 50, originY: 28 },
        spotlightTargetId: 'upload_drop_target',
        cursor: { xPct: 48, yPct: 28, mode: 'drag', caption: 'Soltando PDV + OFX + Maquininhas' },
        sceneState: { filesCount: 10, checklistPct: 100 }
      },
      {
        id: 'pp3_outcome',
        phase: 'outcome',
        title: 'Arquivos Reconhecidos em Segundos',
        whatToDo: 'Confira que os cartões coloridos aparecem com a data detectada e a quantidade de lançamentos lidos.',
        whatToExpect: 'Automaticamente o sistema já cruza todas as vendas contra o banco e as maquininhas.',
        durationMs: 4000,
        camera: { scale: 1.12, originX: 50, originY: 62 },
        spotlightTargetId: 'upload_file_chips',
        cursor: { xPct: 52, yPct: 62, mode: 'move' },
        sceneState: { filesCount: 10, checklistPct: 100 }
      },
      {
        id: 'pp3_practice',
        phase: 'practice',
        title: 'Sua Vez: Simular Envio de Arquivos',
        whatToDo: 'Clique no botão "+ Adicionar Arquivos" destacado para finalizar a simulação.',
        whatToExpect: 'Você verá o estado completo pronto para iniciar a conferência.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 74, originY: 26 },
        spotlightTargetId: 'upload_drop_target',
        interactiveTargetId: 'upload_drop_target',
        cursor: { xPct: 74, yPct: 26, mode: 'hidden' },
        sceneState: { filesCount: 10, checklistPct: 100 }
      }
    ]
  },

  {
    id: 'pp_checklist_routine',
    levelId: 'primeiros_passos',
    subcategoryId: 'upload_checklist_senhas',
    order: 4,
    title: 'Lendo o Checklist 100% e Configurando a Rotina da Loja',
    summary: 'Saiba conferir se faltou enviar algum relatório e ajustar quais bancos/arquivos sua empresa usa.',
    estimatedSeconds: 22,
    tags: ['checklist', 'rotina', 'banco', 'faltando', '100%'],
    sceneVariant: 'upload_checklist',
    navigateTarget: { area: 'workspace', actionModal: 'checklist', requiresLoadedSession: false },
    steps: [
      {
        id: 'pp4_overview',
        phase: 'overview',
        title: 'Conhecendo a Barra do Checklist',
        whatToDo: 'Observe o selo "Checklist 9/10" ao lado da quantidade de arquivos enviados.',
        whatToExpect: 'Ele compara o que você enviou hoje com a lista padrão de relatórios esperados da sua loja.',
        durationMs: 4000,
        camera: { scale: 0.80, originX: 50, originY: 45 },
        spotlightTargetId: 'checklist_progress_pill',
        cursor: { xPct: 38, yPct: 26, mode: 'move' },
        sceneState: { filesCount: 9, checklistPct: 90, showRoutinePanel: true }
      },
      {
        id: 'pp4_focus',
        phase: 'focus',
        title: 'Marcando Relatórios que a Loja Não Usa',
        whatToDo: 'Abra "Gerenciar Arquivos & Checklist" para ligar ou desligar relatórios/bancos esperados na rotina.',
        whatToExpect: 'Se a loja não operou com um banco naquele período, desmarcá-lo evita falso aviso de arquivo faltante.',
        durationMs: 4200,
        camera: { scale: 1.26, originX: 36, originY: 62 },
        spotlightTargetId: 'routine_bank_toggles',
        cursor: { xPct: 36, yPct: 60, mode: 'click', caption: 'Ajustando rotina esperada' },
        sceneState: { filesCount: 9, checklistPct: 100, showRoutinePanel: true }
      },
      {
        id: 'pp4_outcome',
        phase: 'outcome',
        title: 'Checklist Verde em 100%',
        whatToDo: 'Você também pode usar "+ Banco Extra" se a empresa abrir uma nova conta corrente (ex.: Itaú/Santander).',
        whatToExpect: 'A pílula fica verde (100%), confirmando que todas as fontes reais estão presentes.',
        durationMs: 3800,
        camera: { scale: 1.08, originX: 46, originY: 32 },
        spotlightTargetId: 'checklist_progress_pill',
        cursor: { xPct: 46, yPct: 26, mode: 'move' },
        sceneState: { filesCount: 10, checklistPct: 100, showRoutinePanel: true }
      },
      {
        id: 'pp4_practice',
        phase: 'practice',
        title: 'Sua Vez: Abrir Checklist & Rotina',
        whatToDo: 'Clique no selo destacado do Checklist/Rotina para concluir o treinamento desta etapa.',
        whatToExpect: 'Lição marcada como concluída com sua rotina dominada.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 38, originY: 64 },
        spotlightTargetId: 'routine_bank_toggles',
        interactiveTargetId: 'routine_bank_toggles',
        cursor: { xPct: 38, yPct: 64, mode: 'hidden' },
        sceneState: { filesCount: 10, checklistPct: 100, showRoutinePanel: true }
      }
    ]
  },

  {
    id: 'pp_password_wrong_day',
    levelId: 'primeiros_passos',
    subcategoryId: 'upload_checklist_senhas',
    order: 5,
    title: 'Planilha com Senha (C6 Pay), Data Errada e Arquivo Duplicado',
    summary: 'Aprenda a desbloquear arquivos protegidos memorizando a senha fixa e identificar alertas de data errada.',
    estimatedSeconds: 24,
    tags: ['senha', 'c6 pay', 'bloqueado', 'data errada', 'duplicado'],
    sceneVariant: 'password_wrong_day',
    navigateTarget: { area: 'workspace', actionModal: 'checklist', requiresLoadedSession: false },
    steps: [
      {
        id: 'pp5_overview',
        phase: 'overview',
        title: 'Proteção Automática Contra Arquivos Travados ou Trocados',
        whatToDo: 'Veja os dois avisos que protegem o fechamento: pedido de senha (C6 Pay) e alerta vermelho de Data Errada.',
        whatToExpect: 'O sistema nunca deixa misturar planilha de ontem no caixa de hoje nem perde vendas de arquivo travado.',
        durationMs: 4200,
        camera: { scale: 0.80, originX: 50, originY: 48 },
        spotlightTargetId: 'pwd_alert_banner',
        cursor: { xPct: 50, yPct: 35, mode: 'move' },
        sceneState: { unlocked: false, fixedSaved: false }
      },
      {
        id: 'pp5_action',
        phase: 'action',
        title: 'Desbloqueando e Memorizando Senha Fixa',
        whatToDo: 'Digite a senha do relatório da C6 Pay e deixe marcado "Salvar como senha fixa da empresa".',
        whatToExpect: 'Nas próximas conferências dos próximos dias, o sistema descriptografa a C6 Pay automaticamente sem pedir de novo.',
        durationMs: 4200,
        camera: { scale: 1.30, originX: 46, originY: 50 },
        spotlightTargetId: 'pwd_remember_chk',
        cursor: { xPct: 44, yPct: 54, mode: 'type', caption: 'Digitando senha fixa...' },
        sceneState: { unlocked: true, fixedSaved: true }
      },
      {
        id: 'pp5_focus_wrong_day',
        phase: 'focus',
        title: 'Identificando Arquivo de Outro Dia ou Repetido',
        whatToDo: 'Se subir um arquivo de data diferente da referência ou repetido duas vezes, observe a etiqueta vermelha pulsante ou amarela de duplicado.',
        whatToExpect: 'Arquivos duplicados são ignorados automaticamente e arquivos de outro dia ficam sinalizados para você remover e subir o certo.',
        durationMs: 4200,
        camera: { scale: 1.26, originX: 52, originY: 78 },
        spotlightTargetId: 'wrong_day_badge',
        cursor: { xPct: 52, yPct: 78, mode: 'move' },
        sceneState: { unlocked: true, fixedSaved: true }
      },
      {
        id: 'pp5_practice',
        phase: 'practice',
        title: 'Sua Vez: Destravar Planilha Protegida',
        whatToDo: 'Clique no botão "Desbloquear e Salvar Senha" dentro do modal simulado.',
        whatToExpect: 'A planilha fica verde imediatamente e pronta para conciliar.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 48, originY: 54 },
        spotlightTargetId: 'pwd_remember_chk',
        interactiveTargetId: 'pwd_remember_chk',
        cursor: { xPct: 48, yPct: 54, mode: 'hidden' },
        sceneState: { unlocked: false, fixedSaved: false }
      }
    ]
  },

  // =========================================================================
  // NÍVEL 2 — BÁSICO
  // =========================================================================
  {
    id: 'bas_verdict_source_badges',
    levelId: 'basico',
    subcategoryId: 'leitura_saldos_gaveta',
    order: 6,
    title: 'Lendo o Veredito, Saúde (%) e os Selos [PDV] × Banco/Maquininha',
    summary: 'Saiba diferenciar à primeira vista o que foi registrado no PDV do que caiu de verdade no banco ou maquininha.',
    estimatedSeconds: 24,
    tags: ['veredito', 'saude', 'selos', 'pdv', 'rede', 'c6', 'pix', 'modulo', 'mesa', 'delivery'],
    sceneVariant: 'health_badges',
    navigateTarget: { area: 'workspace', displayMode: 'summary', requiresLoadedSession: true },
    steps: [
      {
        id: 'b6_overview',
        phase: 'overview',
        title: 'Os 4 Grandes Números do Topo',
        whatToDo: 'Comece sempre olhando o bloco central: Total Sistema (PDV), Total Real Apurado, Diferença Geral e Saúde (%).',
        whatToExpect: 'Sistema = o que foi registrado no caixa; Real = o que entrou de verdade no banco, maquininhas e gaveta.',
        durationMs: 4200,
        camera: { scale: 0.80, originX: 50, originY: 45 },
        spotlightTargetId: 'hero_kpis',
        cursor: { xPct: 46, yPct: 30, mode: 'move' },
        sceneState: { highlightBadges: false }
      },
      {
        id: 'b6_focus_badges',
        phase: 'focus',
        title: 'Leitura Rápida dos Selos Visuais',
        whatToDo: 'Repare nos selos coloridos em cada valor: [PDV] + [Mesa/Delivery/Balcão] é do sistema; [C6 Bank], [rede] e [C6 Pay] são entradas reais.',
        whatToExpect: 'Mesmo sem ler descrições longas, você sabe na hora se um valor veio da loja ou do extrato bancário.',
        durationMs: 4400,
        camera: { scale: 1.30, originX: 48, originY: 68 },
        spotlightTargetId: 'badges_strip_row',
        cursor: { xPct: 48, yPct: 68, mode: 'move' },
        sceneState: { highlightBadges: true }
      },
      {
        id: 'b6_action_health',
        phase: 'action',
        title: 'Termômetro de Saúde do Caixa',
        whatToDo: 'Clique no bloco "Saúde do Caixa" ou na "Diferença Geral" sempre que estiver abaixo de 100%.',
        whatToExpect: 'O sistema abre um roteiro exato mostrando quantos centavos/vínculos faltam para bater 100%.',
        durationMs: 3800,
        camera: { scale: 1.25, originX: 82, originY: 32 },
        spotlightTargetId: 'health_score_box',
        cursor: { xPct: 82, yPct: 32, mode: 'click' },
        sceneState: { highlightBadges: true }
      },
      {
        id: 'b6_practice',
        phase: 'practice',
        title: 'Sua Vez: Abrir Diagnóstico da Saúde',
        whatToDo: 'Clique no card "Saúde do Caixa (83%)" no simulador para praticar essa leitura.',
        whatToExpect: 'Você domina a leitura principal de veredito e origem dos valores.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 80, originY: 34 },
        spotlightTargetId: 'health_score_box',
        interactiveTargetId: 'health_score_box',
        cursor: { xPct: 80, yPct: 34, mode: 'hidden' },
        sceneState: { highlightBadges: true }
      }
    ]
  },

  {
    id: 'bas_drawer_close_box',
    levelId: 'basico',
    subcategoryId: 'leitura_saldos_gaveta',
    order: 7,
    title: 'Conferindo Dinheiro da Gaveta (Só Sangria), Pendentes e Fechando',
    summary: 'Informe quanto sobrou na gaveta física ou confirme Só Sangria (R$ 0,00), valide fiados e salve/feche o caixa.',
    estimatedSeconds: 24,
    tags: ['gaveta', 'dinheiro', 'sangria', 'pendentes', 'fechar caixa', 'rascunho'],
    sceneVariant: 'drawer_close',
    navigateTarget: { area: 'workspace', displayMode: 'detailed', tab: 'espelho', mirrorKey: 'saldo_dinheiro', requiresLoadedSession: true },
    steps: [
      {
        id: 'b7_overview',
        phase: 'overview',
        title: 'Conferência da Gaveta e Fiados',
        whatToDo: 'Localize os campos de "Dinheiro Contado na Gaveta" e confirmação de "Pendentes".',
        whatToExpect: 'O rascunho já salva automaticamente na nuvem enquanto você preenche os campos.',
        durationMs: 4000,
        camera: { scale: 0.80, originX: 50, originY: 52 },
        spotlightTargetId: 'drawer_panel',
        cursor: { xPct: 30, yPct: 55, mode: 'move' },
        sceneState: { drawerConfirmed: false, pendentesConfirmed: false, closed: false }
      },
      {
        id: 'b7_action_zero',
        phase: 'action',
        title: 'Confirmando Gaveta Zerada ("Só Sangria")',
        whatToDo: 'Se na gaveta física ficou R$ 0,00 (todo o dinheiro foi retirado na Sangria), clique em "Só Sangria (R$ 0,00)" — ou digite o valor encontrado.',
        whatToExpect: 'O Saldo em Dinheiro compara automaticamente o Esperado Pós-Sangria com a contagem física.',
        durationMs: 4200,
        camera: { scale: 1.30, originX: 30, originY: 50 },
        spotlightTargetId: 'drawer_zero_btn',
        cursor: { xPct: 34, yPct: 48, mode: 'click', caption: 'Confirmando Só Sangria' },
        sceneState: { drawerConfirmed: true, pendentesConfirmed: true, closed: false }
      },
      {
        id: 'b7_action_close',
        phase: 'action',
        title: 'Finalizando em "Fechar Caixa"',
        whatToDo: 'Com a gaveta e os canais conferidos, clique no botão verde "Fechar Caixa" no cabeçalho.',
        whatToExpect: 'A etiqueta muda de "Rascunho na Nuvem" para "Fechado" e a conferência entra oficialmente no histórico da loja.',
        durationMs: 4000,
        camera: { scale: 1.28, originX: 62, originY: 16 },
        spotlightTargetId: 'header_close_cash_btn',
        cursor: { xPct: 62, yPct: 16, mode: 'click', caption: 'Fechando caixa oficial' },
        sceneState: { drawerConfirmed: true, pendentesConfirmed: true, closed: true }
      },
      {
        id: 'b7_practice',
        phase: 'practice',
        title: 'Sua Vez: Confirmar Só Sangria',
        whatToDo: 'Clique no botão iluminado "Só Sangria (R$ 0,00)" para concluir a prática.',
        whatToExpect: 'O saldo de dinheiro atualiza na hora no painel simulado.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 34, originY: 48 },
        spotlightTargetId: 'drawer_zero_btn',
        interactiveTargetId: 'drawer_zero_btn',
        cursor: { xPct: 34, yPct: 48, mode: 'hidden' },
        sceneState: { drawerConfirmed: false, pendentesConfirmed: true, closed: false }
      }
    ]
  },

  {
    id: 'bas_express_paygo_d1',
    levelId: 'basico',
    subcategoryId: 'conferencia_express',
    order: 8,
    title: 'Usando a Conferência Express & Prova PAYGO D+1 Útil no OFX',
    summary: 'Descubra em segundos se houve sobra ou falta real antes mesmo de conciliar cada lançamento.',
    estimatedSeconds: 22,
    tags: ['express', 'sobra', 'falta', 'paygo', 'd+1', 'compensacao'],
    sceneVariant: 'express_paygo',
    navigateTarget: { area: 'workspace', displayMode: 'detailed', tab: 'espelho', requiresLoadedSession: true },
    steps: [
      {
        id: 'b8_overview',
        phase: 'overview',
        title: 'O Painel de Veredito Express',
        whatToDo: 'Antes de sair investigando linha por linha, olhe o card "Conferência Express • Sobra/Falta".',
        whatToExpect: 'Ele separa Gaveta, Digital (Cartão + PIX) e Pendentes, e avisa na hora se há dinheiro faltando ou sobrando.',
        durationMs: 4200,
        camera: { scale: 0.80, originX: 50, originY: 45 },
        spotlightTargetId: 'express_verdict_card',
        cursor: { xPct: 50, yPct: 36, mode: 'move' },
        sceneState: { checked: false }
      },
      {
        id: 'b8_focus_sources',
        phase: 'focus',
        title: 'Validação das 4 Fontes Obrigatórias',
        whatToDo: 'Confira os 4 mini-quadros verdes: Gaveta Contada, Maquininhas (Rede/C6), Extrato PIX e Pendentes = TXT.',
        whatToExpect: 'Se faltar alguma maquininha (ex.: só subiu OFX), o Express bloqueia veredito de falta para você não achar que sumiu cartão.',
        durationMs: 4000,
        camera: { scale: 1.28, originX: 50, originY: 50 },
        spotlightTargetId: 'express_sources_row',
        cursor: { xPct: 50, yPct: 50, mode: 'move' },
        sceneState: { checked: true }
      },
      {
        id: 'b8_focus_paygo',
        phase: 'focus',
        title: 'Entendendo a Prova PAYGO (D+1 Útil)',
        whatToDo: 'Leia a faixa inferior sobre a C6 Pay (PAYGO ADMINISTR): vendas de sexta/sábado caem no extrato somente no próximo dia útil.',
        whatToExpect: 'Você entende por que o dinheiro líquido da maquininha C6 Pay aparece no OFX do dia útil seguinte.',
        durationMs: 4200,
        camera: { scale: 1.24, originX: 50, originY: 80 },
        spotlightTargetId: 'paygo_proof_box',
        cursor: { xPct: 50, yPct: 80, mode: 'move' },
        sceneState: { checked: true }
      },
      {
        id: 'b8_practice',
        phase: 'practice',
        title: 'Sua Vez: Inspecionar Veredito Express',
        whatToDo: 'Clique no card da Conferência Express para concluir esta etapa.',
        whatToExpect: 'Lição finalizada com domínio da leitura rápida de sobra/falta.',
        durationMs: 5000,
        camera: { scale: 1.16, originX: 50, originY: 42 },
        spotlightTargetId: 'express_verdict_card',
        interactiveTargetId: 'express_verdict_card',
        cursor: { xPct: 50, yPct: 42, mode: 'hidden' },
        sceneState: { checked: true }
      }
    ]
  },

  // =========================================================================
  // NÍVEL 3 — MÉDIO
  // =========================================================================
  {
    id: 'med_non_pdv_pix_filter',
    levelId: 'medio',
    subcategoryId: 'filtro_nao_pdv',
    order: 9,
    title: 'Resolvendo Transferências / PIX que Não São Vendas (Não é PDV & Sempre Ignorar)',
    summary: 'Aprenda a tirar transferências entre contas/CNPJ do PIX Real em 1 clique sem apagar QR Codes de clientes.',
    estimatedSeconds: 24,
    tags: ['pix', 'nao pdv', 'transferencia', 'x point', 'ltda', 'sempre ignorar'],
    sceneVariant: 'non_pdv_pix',
    navigateTarget: { area: 'workspace', displayMode: 'summary', requiresLoadedSession: true },
    steps: [
      {
        id: 'm9_overview',
        phase: 'overview',
        title: 'Identificando PIX Inflado por Transferência Externa',
        whatToDo: 'Quando o PIX Real aparecer muito maior que o PDV, procure o alerta âmbar "Possíveis Transferências / Entradas Não-PDV".',
        whatToExpect: 'O sistema destaca entradas como razão social LTDA ou transferência de sócio/outra conta (ex.: X POINT ST) e calcula quanto fica a diferença ao removê-las.',
        durationMs: 4400,
        camera: { scale: 0.80, originX: 50, originY: 50 },
        spotlightTargetId: 'non_pdv_alert',
        cursor: { xPct: 50, yPct: 45, mode: 'move' },
        sceneState: { excluded: false, alwaysRule: false }
      },
      {
        id: 'm9_action_ignore',
        phase: 'action',
        title: 'Desconsiderando Só Hoje ou Para Sempre',
        whatToDo: 'Use "Não é PDV (Desconsiderar)" para ignorar só neste caixa, ou "Sempre Ignorar" quando for uma conta/CNPJ que transfere sempre.',
        whatToExpect: 'Compras reais por "Pix qr code recebido de ..." no balcão nunca são bloqueadas pela regra permanente.',
        durationMs: 4400,
        camera: { scale: 1.32, originX: 74, originY: 56 },
        spotlightTargetId: 'non_pdv_always_btn',
        cursor: { xPct: 76, yPct: 56, mode: 'click', caption: 'Salvando regra Não-PDV segura' },
        sceneState: { excluded: true, alwaysRule: true }
      },
      {
        id: 'm9_outcome',
        phase: 'outcome',
        title: 'Diferença Falsa Eliminada Instantaneamente',
        whatToDo: 'Veja o novo saldo do PIX no topo após desconsiderar a transferência externa.',
        whatToExpect: 'A falsa sobra de +R$ 1.135,00 desaparece, mostrando apenas o que falta ou sobra de vendas reais — e você pode restaurar o item a qualquer momento se precisar.',
        durationMs: 4200,
        camera: { scale: 1.14, originX: 30, originY: 22 },
        spotlightTargetId: 'pix_updated_total',
        cursor: { xPct: 30, yPct: 22, mode: 'move' },
        sceneState: { excluded: true, alwaysRule: true }
      },
      {
        id: 'm9_practice',
        phase: 'practice',
        title: 'Sua Vez: Remover Transferência Não-PDV',
        whatToDo: 'Clique no botão "Não é PDV (Desconsiderar)" dentro do alerta simulado.',
        whatToExpect: 'A diferença falsa do PIX zera na hora.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 66, originY: 56 },
        spotlightTargetId: 'non_pdv_ignore_btn',
        interactiveTargetId: 'non_pdv_ignore_btn',
        cursor: { xPct: 64, yPct: 56, mode: 'hidden' },
        sceneState: { excluded: false, alwaysRule: false }
      }
    ]
  },

  {
    id: 'med_suggestions_split',
    levelId: 'medio',
    subcategoryId: 'sugestoes_tabela_raiox',
    order: 10,
    title: 'Aceitando Sugestões de Troca de Forma e Pagamento Dividido (1:N)',
    summary: 'Resolva automaticamente quando o operador lançou PIX no caixa mas o cliente passou Cartão (ou dividiu em 2 cartões).',
    estimatedSeconds: 24,
    tags: ['sugestoes', 'troca', 'dividido', 'confirmar vinculo', 'cartao', 'pix'],
    sceneVariant: 'suggestions_card',
    navigateTarget: { area: 'workspace', displayMode: 'detailed', tab: 'sugestoes', requiresLoadedSession: true },
    steps: [
      {
        id: 'm10_overview',
        phase: 'overview',
        title: 'Por Que Aparecem Sugestões Inteligentes',
        whatToDo: 'Observe a lista de Sugestões (ex.: Troca de Pagamento R$ 20,00 ou Pagamento Dividido R$ 39,00 = R$ 19,50 + R$ 19,50).',
        whatToExpect: 'Mesmo quando faltou -R$ 20 no PIX e sobrou +R$ 20 no Cartão, o motor detecta o par pelo valor e horário próximos.',
        durationMs: 4200,
        camera: { scale: 0.80, originX: 50, originY: 48 },
        spotlightTargetId: 'sug_list_area',
        cursor: { xPct: 45, yPct: 40, mode: 'move' },
        sceneState: { confirmed: false }
      },
      {
        id: 'm10_focus',
        phase: 'focus',
        title: 'Conferindo Lado PDV × Lado Banco/Maquininha',
        whatToDo: 'Leia à esquerda o bloco [PDV] (Mesa/Delivery + hora) e à direita o que entrou em [C6 Pay] ou [rede].',
        whatToExpect: 'Se o valor e horário fazem sentido, está pronto para aprovar; se não for o mesmo pedido, basta clicar em "Rejeitar".',
        durationMs: 4000,
        camera: { scale: 1.28, originX: 40, originY: 46 },
        spotlightTargetId: 'sug_compare_badges',
        cursor: { xPct: 40, yPct: 46, mode: 'move' },
        sceneState: { confirmed: false }
      },
      {
        id: 'm10_action',
        phase: 'action',
        title: 'Confirmando Vínculo e Atualizando Saúde',
        whatToDo: 'Clique no botão verde "Confirmar Vínculo" à direita do card.',
        whatToExpect: 'A troca é contabilizada, os dois lados saem das pendências e a Saúde do Caixa sobe rumo a 100%.',
        durationMs: 4000,
        camera: { scale: 1.30, originX: 82, originY: 44 },
        spotlightTargetId: 'sug_confirm_btn',
        cursor: { xPct: 82, yPct: 44, mode: 'click', caption: 'Vínculo confirmado!' },
        sceneState: { confirmed: true }
      },
      {
        id: 'm10_practice',
        phase: 'practice',
        title: 'Sua Vez: Confirmar Sugestão de Vínculo',
        whatToDo: 'Clique no botão verde "Confirmar Vínculo" do cartão em destaque.',
        whatToExpect: 'A diferença se resolve automaticamente e a aula é concluída.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 82, originY: 44 },
        spotlightTargetId: 'sug_confirm_btn',
        interactiveTargetId: 'sug_confirm_btn',
        cursor: { xPct: 82, yPct: 44, mode: 'hidden' },
        sceneState: { confirmed: false }
      }
    ]
  },

  {
    id: 'med_side_table_xray',
    levelId: 'medio',
    subcategoryId: 'sugestoes_tabela_raiox',
    order: 11,
    title: 'Tabela Lado a Lado, Vínculo Manual e Raio-X do Pedido PDV',
    summary: 'Use a tabela comparativa para cruzar valores manuais e abra os itens consumidos e auditoria limpa do pedido.',
    estimatedSeconds: 24,
    tags: ['tabela', 'lado a lado', 'vincular', 'raiox', 'itens', 'conciliados', 'balcao', 'delivery', 'mesa'],
    sceneVariant: 'side_table_xray',
    navigateTarget: { area: 'workspace', displayMode: 'detailed', tab: 'tabela', requiresLoadedSession: true },
    steps: [
      {
        id: 'm11_overview',
        phase: 'overview',
        title: 'Visão Lado a Lado (PDV × Banco/Maquininha)',
        whatToDo: 'Quando sobra item sem sugestão automática, acesse a aba "Tabela Conciliação" para ver Faltas à esquerda e Sobras à direita.',
        whatToExpect: 'Os selos mostram inclusive o módulo da venda ([Mesa], [Delivery], [Balcão]) para achar qualquer pedido rápido.',
        durationMs: 4200,
        camera: { scale: 0.80, originX: 50, originY: 48 },
        spotlightTargetId: 'side_table_columns',
        cursor: { xPct: 50, yPct: 42, mode: 'move' },
        sceneState: { modalOpen: false }
      },
      {
        id: 'm11_action_open_xray',
        phase: 'action',
        title: 'Abrindo o Raio-X do Pedido / Comanda',
        whatToDo: 'Clique sobre o valor em destaque ou em "Itens" para inspecionar o pedido completo do PDV.',
        whatToExpect: 'Abre o modal detalhado com produtos consumidos, taxa de entrega, garçom, liquidação real e alertas únicos de auditoria (sem duplicações).',
        durationMs: 4200,
        camera: { scale: 1.28, originX: 28, originY: 46 },
        spotlightTargetId: 'order_xray_trigger',
        cursor: { xPct: 28, yPct: 46, mode: 'click', caption: 'Abrindo Raio-X do Pedido' },
        sceneState: { modalOpen: true }
      },
      {
        id: 'm11_outcome',
        phase: 'outcome',
        title: 'Lendo Eventos Limpos e Forma no PDV',
        whatToDo: 'Dentro do Raio-X, você confere o desconto aplicado (ex.: Atraso R$ 10,00) e pode até reclassificar a forma de pagamento errada.',
        whatToExpect: 'Todos os eventos aparecem limpos por pedido e módulo, sem poluição ou repetição.',
        durationMs: 4000,
        camera: { scale: 1.12, originX: 50, originY: 64 },
        spotlightTargetId: 'xray_audit_clean',
        cursor: { xPct: 50, yPct: 64, mode: 'move' },
        sceneState: { modalOpen: true }
      },
      {
        id: 'm11_practice',
        phase: 'practice',
        title: 'Sua Vez: Abrir Raio-X de Pedido',
        whatToDo: 'Clique no botão "Ver Itens / Raio-X" destacado na tabela simulada.',
        whatToExpect: 'O modal de Raio-X abre na tela e conclui sua prática.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 30, originY: 48 },
        spotlightTargetId: 'order_xray_trigger',
        interactiveTargetId: 'order_xray_trigger',
        cursor: { xPct: 30, yPct: 48, mode: 'hidden' },
        sceneState: { modalOpen: false }
      }
    ]
  },

  {
    id: 'med_drawer_outflows',
    levelId: 'medio',
    subcategoryId: 'excecoes_gaveta_agenda',
    order: 12,
    title: 'Justificativas de Gaveta, Sangrias de Turno e Ajustes Base',
    summary: 'Registre saídas em dinheiro não lançadas no PDV (vales, compras emergenciais), reforce troco ou ajuste sangria.',
    estimatedSeconds: 22,
    tags: ['justificativa', 'vale', 'saida', 'sangria', 'turno', 'fundo noite', 'gaveta'],
    sceneVariant: 'drawer_outflows',
    navigateTarget: { area: 'workspace', displayMode: 'detailed', tab: 'espelho', mirrorKey: 'saldo_dinheiro', requiresLoadedSession: true },
    steps: [
      {
        id: 'm12_overview',
        phase: 'overview',
        title: 'Quando Falta Dinheiro Físico por Despesa Não Lançada',
        whatToDo: 'Se faltou dinheiro na gaveta porque alguém pagou um entregador/fornecedor ou comprou algo sem lançar no caixa, abra a coluna esquerda do Espelho.',
        whatToExpect: 'A área "Justificativas de Gaveta" permite abater ou somar valores mantendo histórico transparente do motivo e responsável.',
        durationMs: 4200,
        camera: { scale: 0.80, originX: 34, originY: 54 },
        spotlightTargetId: 'drawer_adjust_box',
        cursor: { xPct: 30, yPct: 52, mode: 'move' },
        sceneState: { added: false }
      },
      {
        id: 'm12_action_add',
        phase: 'action',
        title: 'Lançando Saída ou Entrada Justificada',
        whatToDo: 'Escolha "Saída da Gaveta (-)", descreva o motivo (ex.: Compra gelo / Vale), digite o valor e clique em "Adicionar Justificativa".',
        whatToExpect: 'O esperado da gaveta recalcula imediatamente e o motivo fica salvo tanto no sistema quanto no relatório PDF/WhatsApp.',
        durationMs: 4400,
        camera: { scale: 1.30, originX: 34, originY: 64 },
        spotlightTargetId: 'drawer_outflow_form',
        cursor: { xPct: 38, yPct: 68, mode: 'type', caption: 'Lançando justificativa de R$ 25,00' },
        sceneState: { added: true }
      },
      {
        id: 'm12_focus_override',
        phase: 'focus',
        title: 'Ajustes Avançados (Sangria / Fundo Noite)',
        whatToDo: 'Caso a fita TXT tenha vindo sem o valor da retirada ou Fundo Noite, abra "Ajustes PDV Base / Fundo Noite".',
        whatToExpect: 'Permite corrigir manualmente Saídas Pagamentos, Outras Saídas e Sangria Final sem mexer no arquivo original.',
        durationMs: 3800,
        camera: { scale: 1.20, originX: 34, originY: 82 },
        spotlightTargetId: 'drawer_sangria_override',
        cursor: { xPct: 34, yPct: 82, mode: 'move' },
        sceneState: { added: true }
      },
      {
        id: 'm12_practice',
        phase: 'practice',
        title: 'Sua Vez: Registrar Justificativa',
        whatToDo: 'Clique no botão "Adicionar Justificativa" destacado na área da gaveta.',
        whatToExpect: 'O lançamento justificado entra no caixa e a aula é concluída.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 36, originY: 68 },
        spotlightTargetId: 'drawer_outflow_form',
        interactiveTargetId: 'drawer_outflow_form',
        cursor: { xPct: 36, yPct: 68, mode: 'hidden' },
        sceneState: { added: false }
      }
    ]
  },

  {
    id: 'med_agenda_cross_day',
    levelId: 'medio',
    subcategoryId: 'excecoes_gaveta_agenda',
    order: 13,
    title: 'Agenda Financeira Cross-Dias: Cliente em Espera & Cupom Pendente',
    summary: 'Controle clientes que não concluíram pagamento hoje e dê baixa automática quando o valor cair em outro dia.',
    estimatedSeconds: 24,
    tags: ['agenda', 'cross-dias', 'fiado', 'cupom pendente', 'cliente espera', 'baixa'],
    sceneVariant: 'agenda_cross_day',
    navigateTarget: { area: 'agenda', requiresLoadedSession: false },
    steps: [
      {
        id: 'm13_overview',
        phase: 'overview',
        title: 'Conhecendo a Agenda Cross-Dias',
        whatToDo: 'A Agenda no topo guarda pendências que atravessam mais de um dia (falha de PIX, cliente que volta amanhã ou nota fiscal pendente da gaveta).',
        whatToExpect: 'Quando o cliente pagar amanhã ou em dias seguintes, o dinheiro entrará como sobra e o sistema avisará automaticamente.',
        durationMs: 4200,
        camera: { scale: 0.80, originX: 50, originY: 45 },
        spotlightTargetId: 'agenda_banner_top',
        cursor: { xPct: 50, yPct: 24, mode: 'move' },
        sceneState: { settled: false }
      },
      {
        id: 'm13_action_create',
        phase: 'focus',
        title: 'Agendando uma Pendência do Caixa',
        whatToDo: 'Em qualquer venda faltante ou falta na gaveta, clique em "Agendar Espera / Cupom Pendente" com data prevista.',
        whatToExpect: 'A pendência fica monitorada no sino da Agenda sem você depender de anotações soltas em papel.',
        durationMs: 4000,
        camera: { scale: 1.26, originX: 36, originY: 56 },
        spotlightTargetId: 'agenda_create_wait',
        cursor: { xPct: 36, yPct: 56, mode: 'click' },
        sceneState: { settled: false }
      },
      {
        id: 'm13_action_settle',
        phase: 'action',
        title: 'Dando Baixa Automática no Dia Seguinte',
        whatToDo: 'Nos dias seguintes, quando o dinheiro entrar no OFX ou maquininha, clique em "Confirmar Quitação" no card de sugestão Cross-Dias.',
        whatToExpect: 'O cliente é baixado da Agenda e o recebimento é abatido da sobra do caixa atual (inclusive de forma parcial sem mexer nas vendas do dia).',
        durationMs: 4200,
        camera: { scale: 1.28, originX: 72, originY: 66 },
        spotlightTargetId: 'agenda_cross_settle',
        cursor: { xPct: 72, yPct: 66, mode: 'click', caption: 'Quitando pendência Cross-Dias' },
        sceneState: { settled: true }
      },
      {
        id: 'm13_practice',
        phase: 'practice',
        title: 'Sua Vez: Quitar Pendência Cross-Dias',
        whatToDo: 'Clique no botão verde "Confirmar Quitação" no simulador.',
        whatToExpect: 'A pendência é baixada na hora e o controle entre dias fica zerado.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 72, originY: 66 },
        spotlightTargetId: 'agenda_cross_settle',
        interactiveTargetId: 'agenda_cross_settle',
        cursor: { xPct: 72, yPct: 66, mode: 'hidden' },
        sceneState: { settled: false }
      }
    ]
  },

  // =========================================================================
  // NÍVEL 4 — AVANÇADO
  // =========================================================================
  {
    id: 'adv_mdr_formula_ai',
    levelId: 'avancado',
    subcategoryId: 'taxas_formula_ia',
    order: 14,
    title: 'Auditoria de Taxas MDR (Rede × C6 Pay), Fórmula 1 e Auditor IA',
    summary: 'Economize comparando taxas entre maquininhas, crie regras permanentes na Fórmula 1 e tire dúvidas com o Auditor IA.',
    estimatedSeconds: 24,
    tags: ['taxas', 'mdr', 'rede', 'c6 pay', 'economia', 'formula 1', 'ia', 'auditor'],
    sceneVariant: 'mdr_formula_ai',
    navigateTarget: { area: 'workspace', displayMode: 'detailed', tab: 'ia', requiresLoadedSession: true },
    steps: [
      {
        id: 'a14_overview',
        phase: 'overview',
        title: 'Inteligência Financeira & Regras Definitivas',
        whatToDo: 'No Modo Detalhado, explore as abas "Auditoria & Taxas" e "Auditor IA & Fórmula 1".',
        whatToExpect: 'Você acompanha quanto perdeu de taxa por adquirente, ensina regras fixas para a loja e pergunta à IA.',
        durationMs: 4200,
        camera: { scale: 0.80, originX: 50, originY: 50 },
        spotlightTargetId: 'mdr_compare_cards',
        cursor: { xPct: 50, yPct: 30, mode: 'move' },
        sceneState: { ruleSaved: false, aiAnswered: false }
      },
      {
        id: 'a14_focus_mdr',
        phase: 'focus',
        title: 'Comparativo Rede × C6 Pay e Economia Possível',
        whatToDo: 'Compare a taxa efetiva (%) da C6 Pay versus a Rede e veja o valor real de "Economia possível".',
        whatToExpect: 'Fica claro em reais quanto a loja pouparia passando os cartões na maquininha mais barata.',
        durationMs: 4000,
        camera: { scale: 1.26, originX: 50, originY: 28 },
        spotlightTargetId: 'mdr_compare_cards',
        cursor: { xPct: 50, yPct: 28, mode: 'move' },
        sceneState: { ruleSaved: false, aiAnswered: false }
      },
      {
        id: 'a14_action_formula',
        phase: 'action',
        title: 'Ensinando o Sistema na Fórmula 1 e Consultando a IA',
        whatToDo: 'Cadastre regras permanentes (normalizar administradora do PDV ou ignorar origem OFX) e envie perguntas no chat do Auditor IA.',
        whatToExpect: 'As regras salvam no banco para todas as conferências futuras da empresa e são aplicadas imediatamente sem reenviar arquivos.',
        durationMs: 4400,
        camera: { scale: 1.26, originX: 50, originY: 72 },
        spotlightTargetId: 'formula_rule_builder',
        cursor: { xPct: 48, yPct: 72, mode: 'click', caption: 'Salvando regra na Fórmula 1' },
        sceneState: { ruleSaved: true, aiAnswered: true }
      },
      {
        id: 'a14_practice',
        phase: 'practice',
        title: 'Sua Vez: Ativar Auditor IA / Fórmula 1',
        whatToDo: 'Clique no botão "Consultar Auditor IA" no palco para concluir esta aula.',
        whatToExpect: 'O parecer automático aparece pronto com o diagnóstico avançado.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 74, originY: 74 },
        spotlightTargetId: 'ai_auditor_box',
        interactiveTargetId: 'ai_auditor_box',
        cursor: { xPct: 74, yPct: 74, mode: 'hidden' },
        sceneState: { ruleSaved: true, aiAnswered: false }
      }
    ]
  },

  {
    id: 'adv_force_recalc_export',
    levelId: 'avancado',
    subcategoryId: 'casos_especiais_entrega',
    order: 15,
    title: 'Forçar 100%, Recalcular, Trocar Caixa e Enviar WhatsApp / PDF A4',
    summary: 'Use Recalcular em caixas antigos, force fechamento quando necessário e compartilhe relatórios profissionais.',
    estimatedSeconds: 24,
    tags: ['forcar', '100%', 'recalcular', 'trocar caixa', 'whatsapp', 'pdf', 'exportar'],
    sceneVariant: 'forced_export',
    navigateTarget: { area: 'workspace', displayMode: 'detailed', tab: 'espelho', actionModal: 'roadmap', requiresLoadedSession: true },
    steps: [
      {
        id: 'a15_overview',
        phase: 'overview',
        title: 'Ferramentas Executivas de Controle e Entrega',
        whatToDo: 'Conheça o pacote final de produtividade: Recalcular sem reenvio, Trocar Caixa no histórico, Forçar 100% e Exportação.',
        whatToExpect: 'Você atualiza sessões passadas, alterna datas rapidamente e envia os resultados para sócios/gerência.',
        durationMs: 4200,
        camera: { scale: 0.80, originX: 50, originY: 45 },
        spotlightTargetId: 'header_recalc_btn',
        cursor: { xPct: 46, yPct: 24, mode: 'move' },
        sceneState: { recalculated: false, forced: false, dispatched: false }
      },
      {
        id: 'a15_action_recalc',
        phase: 'action',
        title: 'Recalcular Sem Reenviar Arquivos & Trocar Caixa',
        whatToDo: 'Clique em "Recalcular" após criar novas regras ou atualizar versão do app; use "Trocar Caixa (N)" para saltar para outro dia.',
        whatToExpect: 'Todos os arquivos salvos no rascunho são reprocessados na hora com o motor mais recente sem pedir upload novamente.',
        durationMs: 4200,
        camera: { scale: 1.30, originX: 46, originY: 24 },
        spotlightTargetId: 'header_recalc_btn',
        cursor: { xPct: 46, yPct: 24, mode: 'click', caption: 'Recalculando arquivos salvos' },
        sceneState: { recalculated: true, forced: false, dispatched: false }
      },
      {
        id: 'a15_focus_force_export',
        phase: 'focus',
        title: 'Forçar 100% (Com Alerta Transparente) & Envio WhatsApp / PDF',
        whatToDo: 'No plano 100%, caso uma diferença residual pequena já esteja ciente e aceita, você pode marcar "Forçar 100%" e depois enviar via "WhatsApp" ou "PDF".',
        whatToExpect: 'O selo ⚡FORÇADO mantém a diferença real transparente na auditoria, enquanto WhatsApp (via FoodNext) e PDF A4 vão formatados prontos.',
        durationMs: 4400,
        camera: { scale: 1.24, originX: 66, originY: 64 },
        spotlightTargetId: 'export_whatsapp_pdf',
        cursor: { xPct: 68, yPct: 66, mode: 'click' },
        sceneState: { recalculated: true, forced: true, dispatched: true }
      },
      {
        id: 'a15_practice',
        phase: 'practice',
        title: 'Sua Vez: Enviar Resumo Executivo',
        whatToDo: 'Clique no botão "WhatsApp / PDF" em destaque para completar toda a trilha da Academia!',
        whatToExpect: 'Parabéns! Todas as ferramentas da Conferência Caixa foram concluídas.',
        durationMs: 5000,
        camera: { scale: 1.18, originX: 68, originY: 66 },
        spotlightTargetId: 'export_whatsapp_pdf',
        interactiveTargetId: 'export_whatsapp_pdf',
        cursor: { xPct: 68, yPct: 66, mode: 'hidden' },
        sceneState: { recalculated: true, forced: true, dispatched: false }
      }
    ]
  }
];

/**
 * Retorna a visão agregada oficial de níveis, subcategorias e aulas do treinamento.
 */
export function getTrainingCatalogOverview() {
  return {
    levels: CASH_TRAINING_LEVELS,
    subcategories: CASH_TRAINING_SUBCATEGORIES,
    lessons: CASH_TRAINING_LESSONS,
    totalCount: CASH_TRAINING_LESSONS.length
  };
}

/**
 * Localiza uma aula pelo ID no catálogo da Academia.
 * @param {string | null | undefined} lessonId
 */
export function findTrainingLessonById(lessonId) {
  const id = String(lessonId || '').trim();
  if (!id) return null;
  return CASH_TRAINING_LESSONS.find((l) => l.id === id) || null;
}
