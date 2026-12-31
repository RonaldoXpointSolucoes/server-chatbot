/**
 * Pure Multi-Tenant RBAC Permission Matrix, Profile Engine, Route Guard & Audit Diff Utilities.
 * Zero external runtime dependencies — compatible with Node ESM (`node --test`) and Vite/React.
 */

export const RBAC_MODULE_KEYS = Object.freeze([
  'chat',
  'contacts',
  'crm',
  'checklists',
  'hr',
  'cash_bi',
  'vouchers',
  'automation_ai',
  'instances',
  'users_rbac',
  'audit_logs'
]);

export const MASTER_PLATFORM_ADMIN_EMAILS = Object.freeze([
  'ronaldo.xpointsolucoes@gmail.com'
]);

const MASTER_PLATFORM_ROLES = new Set([
  'master',
  'master_admin',
  'saas_admin',
  'saas_master',
  'platform_admin',
  'platform_owner',
  'global_admin'
]);

export const RBAC_MODULES_CATALOG = Object.freeze([
  Object.freeze({
    key: 'chat',
    label: 'Atendimento & Conversas',
    shortLabel: 'Chat',
    description: 'Painel de atendimento WhatsApp, envio de mensagens, transferências e controle do Robô I.A.',
    category: 'operacao',
    capabilities: Object.freeze([
      Object.freeze({
        key: 'view',
        label: 'Visualizar conversas',
        shortLabel: 'Ver',
        description: 'Acessar a tela de atendimento e ler mensagens nas caixas liberadas.'
      }),
      Object.freeze({
        key: 'create_edit',
        label: 'Responder e enviar mensagens',
        shortLabel: 'Responder',
        description: 'Enviar textos, áudios, anexos, notas internas e etiquetas no atendimento.'
      }),
      Object.freeze({
        key: 'delete_manage',
        label: 'Resolver, reabrir, transferir e excluir',
        shortLabel: 'Gerenciar',
        description: 'Finalizar ou reabrir tickets, transferir atendentes, adiar (snooze) e apagar conversas.'
      }),
      Object.freeze({
        key: 'view_all_conversations',
        label: 'Ver todas as conversas da caixa',
        shortLabel: 'Ver Todas',
        description: 'Visualizar todas as conversas das caixas permitidas (quando desmarcado, vê apenas atribuídas/fila).'
      }),
      Object.freeze({
        key: 'control_ai',
        label: 'Pausar e retomar Robô I.A.',
        shortLabel: 'Controlar IA',
        description: 'Ativar, pausar ou programar avisos de período da Inteligência Artificial.'
      })
    ])
  }),
  Object.freeze({
    key: 'contacts',
    label: 'Contatos & Grupos',
    shortLabel: 'Contatos',
    description: 'Base cadastral de clientes, grupos de WhatsApp, atributos e exportação.',
    category: 'operacao',
    capabilities: Object.freeze([
      Object.freeze({
        key: 'view',
        label: 'Visualizar contatos',
        shortLabel: 'Ver',
        description: 'Consultar lista e ficha detalhada de contatos e grupos.'
      }),
      Object.freeze({
        key: 'create_edit',
        label: 'Criar e editar contatos',
        shortLabel: 'Criar/Editar',
        description: 'Cadastrar novos contatos, editar dados cadastrais e vincular etiquetas.'
      }),
      Object.freeze({
        key: 'delete_manage',
        label: 'Excluir, bloquear e higienizar',
        shortLabel: 'Excluir/Gerir',
        description: 'Excluir contatos, bloquear números e executar ações em massa.'
      }),
      Object.freeze({
        key: 'export_sensitive',
        label: 'Exportar carteira de contatos',
        shortLabel: 'Exportar',
        description: 'Exportar planilhas completas com telefones e dados cadastrais.',
        isSensitive: true
      })
    ])
  }),
  Object.freeze({
    key: 'crm',
    label: 'CRM & Quadros Kanban',
    shortLabel: 'CRM',
    description: 'Painel estratégico de vendas, funis Kanban, oportunidades e tarefas.',
    category: 'operacao',
    capabilities: Object.freeze([
      Object.freeze({
        key: 'view',
        label: 'Visualizar funis e cards',
        shortLabel: 'Ver',
        description: 'Acessar o painel estratégico de CRM e quadros Kanban.'
      }),
      Object.freeze({
        key: 'create_edit',
        label: 'Criar e movimentar cards',
        shortLabel: 'Criar/Editar',
        description: 'Criar negócios, arrastar entre etapas e gerenciar tarefas.'
      }),
      Object.freeze({
        key: 'delete_manage',
        label: 'Gerenciar quadros e excluir cards',
        shortLabel: 'Excluir/Gerir',
        description: 'Criar ou excluir quadros/colunas Kanban e remover cards.'
      }),
      Object.freeze({
        key: 'export_sensitive',
        label: 'Exportar relatórios do CRM',
        shortLabel: 'Exportar',
        description: 'Exportar pipeline comercial e indicadores sensíveis.',
        isSensitive: true
      })
    ])
  }),
  Object.freeze({
    key: 'checklists',
    label: 'Checklists Operacionais & Totem',
    shortLabel: 'Checklists',
    description: 'Rotinas operacionais, auditoria de execução e configuração do Totem PWA.',
    category: 'operacao',
    capabilities: Object.freeze([
      Object.freeze({
        key: 'view',
        label: 'Visualizar painel de checklists',
        shortLabel: 'Ver',
        description: 'Acompanhar execuções diárias, conformidade e pendências por setor.'
      }),
      Object.freeze({
        key: 'create_edit',
        label: 'Criar e editar modelos/rotinas',
        shortLabel: 'Criar/Editar',
        description: 'Construir modelos de checklist, itens obrigatórios e horários.'
      }),
      Object.freeze({
        key: 'delete_manage',
        label: 'Excluir modelos e configurar Totem',
        shortLabel: 'Excluir/Gerir',
        description: 'Remover rotinas, redefinir execuções e alterar parâmetros globais.'
      })
    ])
  }),
  Object.freeze({
    key: 'hr',
    label: 'RH, Colaboradores, Quadro & Escala 5x2',
    shortLabel: 'RH & DP',
    description: 'Gestão de colaboradores 360º, escala legal 5x2, ponto, folha contábil e rescisões.',
    category: 'gestao_rh_financas',
    capabilities: Object.freeze([
      Object.freeze({
        key: 'view',
        label: 'Visualizar quadro, escala e ponto',
        shortLabel: 'Ver',
        description: 'Consultar colaboradores, escala mensal 5x2 e espelho de frequência.'
      }),
      Object.freeze({
        key: 'create_edit',
        label: 'Editar cadastro, escala e ocorrências',
        shortLabel: 'Criar/Editar',
        description: 'Cadastrar colaboradores, montar escala 5x2, folgas e lançar ponto.'
      }),
      Object.freeze({
        key: 'delete_manage',
        label: 'Desligar colaboradores e parametrizar RH',
        shortLabel: 'Excluir/Gerir',
        description: 'Processar desligamentos, excluir vagas e alterar regras trabalhistas.'
      }),
      Object.freeze({
        key: 'export_sensitive',
        label: 'Salários, Folha Contábil, 13º e Rescisão TRCT',
        shortLabel: 'Salários & Folha',
        description: 'Acesso restrito a remunerações, holerites, folha contábil, provisões de férias/13º e simulações TRCT.',
        isSensitive: true
      })
    ])
  }),
  Object.freeze({
    key: 'cash_bi',
    label: 'Conferência de Caixa & BI Financeiro',
    shortLabel: 'Caixa & BI',
    description: 'Conciliação PDV x adquirentes x bancos, fechamento de caixa e BI executivo.',
    category: 'gestao_rh_financas',
    capabilities: Object.freeze([
      Object.freeze({
        key: 'view',
        label: 'Visualizar conferências e painéis BI',
        shortLabel: 'Ver',
        description: 'Consultar fechamentos de caixa, conciliação bancária e indicadores.'
      }),
      Object.freeze({
        key: 'create_edit',
        label: 'Importar arquivos e conciliar caixa',
        shortLabel: 'Criar/Editar',
        description: 'Enviar relatórios PDV/extratos, lançar sangrias e conciliar divergências.'
      }),
      Object.freeze({
        key: 'delete_manage',
        label: 'Reabrir/excluir fechamentos e parâmetros ERP',
        shortLabel: 'Excluir/Gerir',
        description: 'Reabrir caixas auditados, remover lotes e configurar regras contábeis.'
      }),
      Object.freeze({
        key: 'export_sensitive',
        label: 'Exportar DRE e relatórios financeiros',
        shortLabel: 'Exportar BI',
        description: 'Exportar fechamentos consolidados, CMO e demonstrativos financeiros.',
        isSensitive: true
      })
    ])
  }),
  Object.freeze({
    key: 'vouchers',
    label: 'Vouchers Corporativos & Empresas Parceiras',
    shortLabel: 'Vouchers',
    description: 'Emissão, scanner de validação e gestão de crédito B2B de empresas conveniadas.',
    category: 'gestao_rh_financas',
    capabilities: Object.freeze([
      Object.freeze({
        key: 'view',
        label: 'Visualizar vouchers e empresas B2B',
        shortLabel: 'Ver',
        description: 'Consultar painel de vouchers emitidos, resgates e parceiros.'
      }),
      Object.freeze({
        key: 'create_edit',
        label: 'Emitir/validar vouchers e editar parceiros',
        shortLabel: 'Criar/Editar',
        description: 'Gerar vouchers, operar validação e cadastrar empresas parceiras.'
      }),
      Object.freeze({
        key: 'delete_manage',
        label: 'Cancelar vouchers e gerenciar limites',
        shortLabel: 'Excluir/Gerir',
        description: 'Estornar/cancelar vouchers, alterar limites de crédito e excluir convênios.'
      }),
      Object.freeze({
        key: 'export_sensitive',
        label: 'Exportar faturamento corporativo B2B',
        shortLabel: 'Exportar',
        description: 'Exportar extratos financeiros e relatórios de consumo por empresa.',
        isSensitive: true
      })
    ])
  }),
  Object.freeze({
    key: 'automation_ai',
    label: 'Fluxos, Robôs, Respostas Rápidas, Base RAG & Prompts IA',
    shortLabel: 'Automação & IA',
    description: 'Construtor de fluxos, robôs de atendimento, respostas rápidas, base RAG e prompts.',
    category: 'automacao_canais',
    capabilities: Object.freeze([
      Object.freeze({
        key: 'view',
        label: 'Visualizar fluxos, robôs, RAG e respostas',
        shortLabel: 'Ver',
        description: 'Consultar fluxos, respostas rápidas, base de conhecimento e regras de IA.'
      }),
      Object.freeze({
        key: 'create_edit',
        label: 'Criar e editar fluxos, prompts e base RAG',
        shortLabel: 'Criar/Editar',
        description: 'Editar respostas rápidas, treinar documentos RAG, prompts e automações.'
      }),
      Object.freeze({
        key: 'delete_manage',
        label: 'Excluir fluxos/robôs e redefinir IA',
        shortLabel: 'Excluir/Gerir',
        description: 'Apagar fluxos publicados, remover robôs e limpar documentos da base RAG.'
      })
    ])
  }),
  Object.freeze({
    key: 'instances',
    label: 'Conexões WhatsApp & Caixas de Entrada',
    shortLabel: 'Canais WhatsApp',
    description: 'Pareamento QR Code, status de sessão Baileys e configuração de caixas de entrada.',
    category: 'automacao_canais',
    capabilities: Object.freeze([
      Object.freeze({
        key: 'view',
        label: 'Visualizar caixas e status de conexão',
        shortLabel: 'Ver',
        description: 'Consultar canais WhatsApp conectados e configurações das caixas.'
      }),
      Object.freeze({
        key: 'create_edit',
        label: 'Reconectar QR Code e configurar caixas',
        shortLabel: 'Conectar/Editar',
        description: 'Ler QR Code, sincronizar mensagens e ajustar opções da caixa de entrada.'
      }),
      Object.freeze({
        key: 'delete_manage',
        label: 'Criar, desconectar ou excluir instâncias',
        shortLabel: 'Excluir/Gerir',
        description: 'Adicionar novos números, encerrar sessão WhatsApp ou excluir caixas.'
      })
    ])
  }),
  Object.freeze({
    key: 'users_rbac',
    label: 'Usuários, Perfis de Acesso & Configurações da Empresa',
    shortLabel: 'Usuários & RBAC',
    description: 'Gestão de membros da equipe, perfis de permissão RBAC, dados da conta e integrações.',
    category: 'governanca_seguranca',
    capabilities: Object.freeze([
      Object.freeze({
        key: 'view',
        label: 'Visualizar usuários, perfis e conta',
        shortLabel: 'Ver',
        description: 'Consultar equipe da empresa, matriz de perfis e configurações gerais.'
      }),
      Object.freeze({
        key: 'create_edit',
        label: 'Cadastrar/editar usuários e dados da empresa',
        shortLabel: 'Criar/Editar',
        description: 'Convidar membros, atribuir caixas/perfis de acesso e atualizar conta.'
      }),
      Object.freeze({
        key: 'delete_manage',
        label: 'Excluir usuários e gerenciar perfis RBAC',
        shortLabel: 'Excluir/Gerir',
        description: 'Revogar contas de usuários, criar/excluir perfis RBAC e gerir integrações.'
      })
    ])
  }),
  Object.freeze({
    key: 'audit_logs',
    label: 'Logs de Operações, Sessões & Auditoria de Segurança',
    shortLabel: 'Auditoria & Logs',
    description: 'Rastreabilidade completa de ações, sessões online em tempo real e reversão (Undo).',
    category: 'governanca_seguranca',
    capabilities: Object.freeze([
      Object.freeze({
        key: 'view',
        label: 'Visualizar logs e sessões ativas',
        shortLabel: 'Ver',
        description: 'Inspecionar histórico de operações, usuários online e rotas acessadas.'
      }),
      Object.freeze({
        key: 'export_sensitive',
        label: 'Inspecionar payloads sensíveis e exportar auditoria',
        shortLabel: 'Exportar/Diffs',
        description: 'Visualizar estados completos antes/depois e exportar relatórios de auditoria.',
        isSensitive: true
      }),
      Object.freeze({
        key: 'delete_manage',
        label: 'Desfazer/reverter operações (Undo)',
        shortLabel: 'Reverter',
        description: 'Restaurar registros alterados/excluídos a partir do log de auditoria.'
      })
    ])
  })
]);

export const RBAC_MODULES_BY_KEY = Object.freeze(
  RBAC_MODULES_CATALOG.reduce((acc, mod) => {
    acc[mod.key] = mod;
    return acc;
  }, {})
);

const MODULE_CAPABILITY_KEYS = Object.freeze({
  chat: Object.freeze(['view', 'create_edit', 'delete_manage', 'view_all_conversations', 'control_ai']),
  contacts: Object.freeze(['view', 'create_edit', 'delete_manage', 'export_sensitive']),
  crm: Object.freeze(['view', 'create_edit', 'delete_manage', 'export_sensitive']),
  checklists: Object.freeze(['view', 'create_edit', 'delete_manage']),
  hr: Object.freeze(['view', 'create_edit', 'delete_manage', 'export_sensitive']),
  cash_bi: Object.freeze(['view', 'create_edit', 'delete_manage', 'export_sensitive']),
  vouchers: Object.freeze(['view', 'create_edit', 'delete_manage', 'export_sensitive']),
  automation_ai: Object.freeze(['view', 'create_edit', 'delete_manage']),
  instances: Object.freeze(['view', 'create_edit', 'delete_manage']),
  users_rbac: Object.freeze(['view', 'create_edit', 'delete_manage']),
  audit_logs: Object.freeze(['view', 'delete_manage', 'export_sensitive'])
});

function createUniformMatrix(flagValue) {
  const boolVal = Boolean(flagValue);
  const matrix = {};
  for (const modKey of RBAC_MODULE_KEYS) {
    const modPerms = {};
    for (const capKey of MODULE_CAPABILITY_KEYS[modKey]) {
      modPerms[capKey] = boolVal;
    }
    matrix[modKey] = modPerms;
  }
  return matrix;
}

function freezeMatrix(matrix) {
  const frozen = {};
  for (const modKey of RBAC_MODULE_KEYS) {
    frozen[modKey] = Object.freeze({ ...matrix[modKey] });
  }
  return Object.freeze(frozen);
}

/**
 * Normalizes any partial/untrusted permissions matrix into a complete, strictly boolean
 * `RbacPermissionsMatrix`. Enforces the security invariant that if `module.view === false`,
 * all sub-capabilities of that module resolve to `false`.
 */
export function normalizePermissionsMatrix(rawMatrix, fallbackMatrix = null) {
  const base = fallbackMatrix && typeof fallbackMatrix === 'object'
    ? fallbackMatrix
    : createUniformMatrix(false);
  const source = rawMatrix && typeof rawMatrix === 'object' ? rawMatrix : {};
  const result = {};

  for (const modKey of RBAC_MODULE_KEYS) {
    const capKeys = MODULE_CAPABILITY_KEYS[modKey];
    const baseMod = base[modKey] && typeof base[modKey] === 'object' ? base[modKey] : {};
    const rawMod = source[modKey] && typeof source[modKey] === 'object' ? source[modKey] : {};
    const normalizedMod = {};

    for (const capKey of capKeys) {
      if (typeof rawMod[capKey] === 'boolean') {
        normalizedMod[capKey] = rawMod[capKey];
      } else if (typeof baseMod[capKey] === 'boolean') {
        normalizedMod[capKey] = baseMod[capKey];
      } else {
        normalizedMod[capKey] = false;
      }
    }

    if (!normalizedMod.view) {
      for (const capKey of capKeys) {
        normalizedMod[capKey] = false;
      }
    }

    result[modKey] = normalizedMod;
  }

  return result;
}

export const FULL_ADMIN_PERMISSIONS = freezeMatrix(createUniformMatrix(true));

const SYSTEM_MANAGER_PERMISSIONS = freezeMatrix(
  normalizePermissionsMatrix({
    chat: {
      view: true,
      create_edit: true,
      delete_manage: true,
      view_all_conversations: true,
      control_ai: true
    },
    contacts: {
      view: true,
      create_edit: true,
      delete_manage: true,
      export_sensitive: true
    },
    crm: {
      view: true,
      create_edit: true,
      delete_manage: true,
      export_sensitive: true
    },
    checklists: {
      view: true,
      create_edit: true,
      delete_manage: true
    },
    hr: {
      view: true,
      create_edit: true,
      delete_manage: false,
      export_sensitive: false
    },
    cash_bi: {
      view: false,
      create_edit: false,
      delete_manage: false,
      export_sensitive: false
    },
    vouchers: {
      view: true,
      create_edit: true,
      delete_manage: true,
      export_sensitive: true
    },
    automation_ai: {
      view: true,
      create_edit: true,
      delete_manage: false
    },
    instances: {
      view: true,
      create_edit: true,
      delete_manage: false
    },
    users_rbac: {
      view: true,
      create_edit: true,
      delete_manage: false
    },
    audit_logs: {
      view: true,
      delete_manage: false,
      export_sensitive: false
    }
  })
);

const SYSTEM_FINANCE_HR_PERMISSIONS = freezeMatrix(
  normalizePermissionsMatrix({
    chat: {
      view: false,
      create_edit: false,
      delete_manage: false,
      view_all_conversations: false,
      control_ai: false
    },
    contacts: {
      view: true,
      create_edit: false,
      delete_manage: false,
      export_sensitive: false
    },
    crm: {
      view: false,
      create_edit: false,
      delete_manage: false,
      export_sensitive: false
    },
    checklists: {
      view: false,
      create_edit: false,
      delete_manage: false
    },
    hr: {
      view: true,
      create_edit: true,
      delete_manage: true,
      export_sensitive: true
    },
    cash_bi: {
      view: true,
      create_edit: true,
      delete_manage: true,
      export_sensitive: true
    },
    vouchers: {
      view: true,
      create_edit: true,
      delete_manage: true,
      export_sensitive: true
    },
    automation_ai: {
      view: false,
      create_edit: false,
      delete_manage: false
    },
    instances: {
      view: false,
      create_edit: false,
      delete_manage: false
    },
    users_rbac: {
      view: false,
      create_edit: false,
      delete_manage: false
    },
    audit_logs: {
      view: true,
      delete_manage: false,
      export_sensitive: true
    }
  })
);

export const DEFAULT_AGENT_PERMISSIONS = freezeMatrix(
  normalizePermissionsMatrix({
    chat: {
      view: true,
      create_edit: true,
      delete_manage: false,
      view_all_conversations: false,
      control_ai: false
    },
    contacts: {
      view: true,
      create_edit: true,
      delete_manage: false,
      export_sensitive: false
    },
    crm: {
      view: true,
      create_edit: true,
      delete_manage: false,
      export_sensitive: false
    },
    checklists: {
      view: true,
      create_edit: false,
      delete_manage: false
    },
    hr: {
      view: false,
      create_edit: false,
      delete_manage: false,
      export_sensitive: false
    },
    cash_bi: {
      view: false,
      create_edit: false,
      delete_manage: false,
      export_sensitive: false
    },
    vouchers: {
      view: false,
      create_edit: false,
      delete_manage: false,
      export_sensitive: false
    },
    automation_ai: {
      view: false,
      create_edit: false,
      delete_manage: false
    },
    instances: {
      view: false,
      create_edit: false,
      delete_manage: false
    },
    users_rbac: {
      view: false,
      create_edit: false,
      delete_manage: false
    },
    audit_logs: {
      view: false,
      delete_manage: false,
      export_sensitive: false
    }
  })
);

const SUPERVISOR_ATENDIMENTO_PERMISSIONS = freezeMatrix(
  normalizePermissionsMatrix({
    chat: {
      view: true,
      create_edit: true,
      delete_manage: true,
      view_all_conversations: true,
      control_ai: true
    },
    contacts: {
      view: true,
      create_edit: true,
      delete_manage: true,
      export_sensitive: false
    },
    crm: {
      view: true,
      create_edit: true,
      delete_manage: true,
      export_sensitive: false
    },
    checklists: {
      view: true,
      create_edit: true,
      delete_manage: false
    },
    hr: {
      view: false,
      create_edit: false,
      delete_manage: false,
      export_sensitive: false
    },
    cash_bi: {
      view: false,
      create_edit: false,
      delete_manage: false,
      export_sensitive: false
    },
    vouchers: {
      view: true,
      create_edit: true,
      delete_manage: false,
      export_sensitive: false
    },
    automation_ai: {
      view: true,
      create_edit: true,
      delete_manage: false
    },
    instances: {
      view: true,
      create_edit: false,
      delete_manage: false
    },
    users_rbac: {
      view: false,
      create_edit: false,
      delete_manage: false
    },
    audit_logs: {
      view: true,
      delete_manage: false,
      export_sensitive: false
    }
  })
);

export const SYSTEM_RBAC_PROFILE_UUIDS = Object.freeze({
  system_admin: '00000000-0000-4000-a000-000000000001',
  system_manager: '00000000-0000-4000-a000-000000000002',
  system_finance_hr: '00000000-0000-4000-a000-000000000003',
  system_agent: '00000000-0000-4000-a000-000000000004',
  supervisor_atendimento: '00000000-0000-4000-a000-000000000005'
});

const UUID_TO_BUILT_IN_SLUG = Object.freeze(
  Object.entries(SYSTEM_RBAC_PROFILE_UUIDS).reduce((acc, [slug, uuid]) => {
    acc[uuid] = slug;
    return acc;
  }, {})
);

/**
 * 4 Built-in System Profiles (`isSystem: true`).
 */
export const SYSTEM_RBAC_PROFILES = Object.freeze([
  Object.freeze({
    id: 'system_admin',
    uuid: SYSTEM_RBAC_PROFILE_UUIDS.system_admin,
    slug: 'system_admin',
    name: 'Administrador da Empresa',
    description:
      'Acesso completo a todos os módulos operacionais, financeiros, RH/folha, usuários e configurações da empresa.',
    badgeColor: 'emerald',
    isSystem: true,
    isTemplate: false,
    permissions: FULL_ADMIN_PERMISSIONS
  }),
  Object.freeze({
    id: 'system_manager',
    uuid: SYSTEM_RBAC_PROFILE_UUIDS.system_manager,
    slug: 'system_manager',
    name: 'Gestor / Gerente Operacional',
    description:
      'Gestão completa de Atendimento, Contatos, CRM, Checklists, Quadro & Escala 5x2, Vouchers, Automações e visualização de Logs (sem acesso à Folha/Salários ou exclusão crítica de RBAC).',
    badgeColor: 'blue',
    isSystem: true,
    isTemplate: false,
    permissions: SYSTEM_MANAGER_PERMISSIONS
  }),
  Object.freeze({
    id: 'system_finance_hr',
    uuid: SYSTEM_RBAC_PROFILE_UUIDS.system_finance_hr,
    slug: 'system_finance_hr',
    name: 'Financeiro & RH / DP',
    description:
      'Acesso total à Conferência de Caixa & BI Financeiro, RH 360º completo (incluindo Salários, Folha Contábil, 13º e Rescisão TRCT), Vouchers, Contatos e Auditoria.',
    badgeColor: 'amber',
    isSystem: true,
    isTemplate: false,
    permissions: SYSTEM_FINANCE_HR_PERMISSIONS
  }),
  Object.freeze({
    id: 'system_agent',
    uuid: SYSTEM_RBAC_PROFILE_UUIDS.system_agent,
    slug: 'system_agent',
    name: 'Atendente / Operador',
    description:
      'Atendimento nas caixas liberadas, cadastro/edição de Contatos e CRM, e leitura de Checklists. Bloqueio estrito de Caixa/BI, RH/Folha, Instâncias, Usuários e Logs.',
    badgeColor: 'slate',
    isSystem: true,
    isTemplate: false,
    permissions: DEFAULT_AGENT_PERMISSIONS
  })
]);

/**
 * 5th optional preset template for 1-click cloning (`supervisor_atendimento`).
 */
export const SUPERVISOR_ATENDIMENTO_TEMPLATE = Object.freeze({
  id: 'supervisor_atendimento',
  uuid: SYSTEM_RBAC_PROFILE_UUIDS.supervisor_atendimento,
  slug: 'supervisor_atendimento',
  name: 'Supervisor de Atendimento',
  description:
    'Modelo pronto para clonagem: visão de todas as conversas das caixas, controle do Robô I.A., CRM, Contatos, leitura de Caixas de Entrada e Logs de Operações.',
  badgeColor: 'indigo',
  isSystem: false,
  isTemplate: true,
  basedOnProfileId: 'system_agent',
  permissions: SUPERVISOR_ATENDIMENTO_PERMISSIONS
});

export const RBAC_PRESET_TEMPLATES = Object.freeze([
  SUPERVISOR_ATENDIMENTO_TEMPLATE
]);

export const ALL_BUILT_IN_RBAC_PROFILES = Object.freeze([
  ...SYSTEM_RBAC_PROFILES,
  SUPERVISOR_ATENDIMENTO_TEMPLATE
]);

export const SYSTEM_RBAC_PROFILES_BY_ID = Object.freeze(
  SYSTEM_RBAC_PROFILES.reduce((acc, profile) => {
    acc[profile.id] = profile;
    return acc;
  }, {})
);

const BUILT_IN_PROFILES_BY_ID = Object.freeze(
  ALL_BUILT_IN_RBAC_PROFILES.reduce((acc, profile) => {
    acc[profile.id] = profile;
    return acc;
  }, {})
);

function normalizeKeyToken(value) {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Maps legacy `tenant_users.role` values to their backward-compatible built-in profile ID.
 */
export function mapLegacyRoleToSystemProfileId(legacyRole) {
  const token = normalizeKeyToken(legacyRole);
  if (
    token === 'admin' ||
    token === 'company_admin' ||
    token === 'administrador' ||
    token === 'owner' ||
    token === 'proprietario' ||
    token === 'super_admin' ||
    token === 'superadmin' ||
    MASTER_PLATFORM_ROLES.has(token)
  ) {
    return 'system_admin';
  }
  if (
    token === 'manager' ||
    token === 'gestor' ||
    token === 'gerente' ||
    token === 'gerente_operacional'
  ) {
    return 'system_manager';
  }
  if (
    token === 'finance_hr' ||
    token === 'finance' ||
    token === 'financeiro' ||
    token === 'rh' ||
    token === 'dp' ||
    token === 'contabil'
  ) {
    return 'system_finance_hr';
  }
  if (token === 'supervisor' || token === 'supervisor_atendimento') {
    return 'supervisor_atendimento';
  }
  return 'system_agent';
}

/**
 * Resolves a profile by ID, slug, or system UUID across built-in system profiles, optional templates, and tenant custom profiles.
 */
export function resolveRbacProfileById(profileId, customProfiles = null) {
  if (typeof profileId !== 'string' || !profileId.trim()) {
    return null;
  }
  const cleanId = profileId.trim();
  const mappedSlug = UUID_TO_BUILT_IN_SLUG[cleanId.toLowerCase()] || cleanId;
  if (BUILT_IN_PROFILES_BY_ID[mappedSlug]) {
    return BUILT_IN_PROFILES_BY_ID[mappedSlug];
  }
  if (Array.isArray(customProfiles)) {
    const found = customProfiles.find(
      (p) =>
        p &&
        typeof p === 'object' &&
        (String(p.id || '').trim() === cleanId ||
          String(p.uuid || '').trim() === cleanId ||
          String(p.slug || '').trim() === cleanId)
    );
    if (found) {
      return {
        ...found,
        isSystem: false,
        permissions: normalizePermissionsMatrix(found.permissions)
      };
    }
  }
  return null;
}

/**
 * Deep-clones and normalizes a permissions matrix from a profile ID, a profile object, or a raw matrix.
 */
export function cloneProfilePermissions(sourceProfileOrMatrix, customProfiles = null) {
  if (typeof sourceProfileOrMatrix === 'string') {
    const resolved = resolveRbacProfileById(sourceProfileOrMatrix, customProfiles);
    return normalizePermissionsMatrix(resolved ? resolved.permissions : DEFAULT_AGENT_PERMISSIONS);
  }
  if (sourceProfileOrMatrix && typeof sourceProfileOrMatrix === 'object') {
    if ('permissions' in sourceProfileOrMatrix && sourceProfileOrMatrix.permissions) {
      return normalizePermissionsMatrix(sourceProfileOrMatrix.permissions);
    }
    return normalizePermissionsMatrix(sourceProfileOrMatrix);
  }
  return normalizePermissionsMatrix(DEFAULT_AGENT_PERMISSIONS);
}

/**
 * Immutable UI helper: updates a single capability in a matrix while keeping `view` invariants consistent.
 * - Enabling any capability on a module automatically enables `view: true` on that module.
 * - Disabling `view: false` on a module automatically disables all capabilities on that module.
 */
export function setModuleCapability(matrix, moduleKey, capabilityKey, enabled) {
  const next = normalizePermissionsMatrix(matrix);
  if (!RBAC_MODULES_BY_KEY[moduleKey]) {
    return next;
  }
  const allowedCaps = MODULE_CAPABILITY_KEYS[moduleKey];
  if (!allowedCaps.includes(capabilityKey)) {
    return next;
  }

  const boolVal = Boolean(enabled);
  const modCopy = { ...next[moduleKey], [capabilityKey]: boolVal };
  if (capabilityKey === 'view' && !boolVal) {
    for (const cap of allowedCaps) {
      modCopy[cap] = false;
    }
  } else if (capabilityKey !== 'view' && boolVal) {
    modCopy.view = true;
  }

  next[moduleKey] = modCopy;
  return next;
}

/**
 * Immutable UI helper: toggles all capabilities of a single module on or off.
 */
export function toggleAllModuleCapabilities(matrix, moduleKey, enabled) {
  const next = normalizePermissionsMatrix(matrix);
  if (!RBAC_MODULES_BY_KEY[moduleKey]) {
    return next;
  }
  const boolVal = Boolean(enabled);
  const modCopy = {};
  for (const cap of MODULE_CAPABILITY_KEYS[moduleKey]) {
    modCopy[cap] = boolVal;
  }
  next[moduleKey] = modCopy;
  return next;
}

const VALID_BADGE_COLORS = new Set([
  'emerald',
  'blue',
  'amber',
  'slate',
  'indigo',
  'purple',
  'rose',
  'cyan'
]);

function slugifyProfileId(name) {
  const base = normalizeKeyToken(name)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  const suffix = Math.random().toString(36).slice(2, 8);
  return `custom_${base || 'perfil'}_${suffix}`;
}

/**
 * Builds a clean, normalized custom RBAC profile for a tenant (cloning from `baseProfileId` when provided).
 */
export function createCustomRbacProfile(params) {
  const input = params && typeof params === 'object' ? params : {};
  const trimmedName = String(input.name || '').trim() || 'Perfil Personalizado';
  const baseProfileId =
    typeof input.baseProfileId === 'string' && input.baseProfileId.trim()
      ? input.baseProfileId.trim()
      : 'system_agent';
  const baseMatrix = cloneProfilePermissions(baseProfileId);
  const permissions = input.permissions
    ? normalizePermissionsMatrix(input.permissions, baseMatrix)
    : baseMatrix;

  let customId = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : '';
  if (!customId || BUILT_IN_PROFILES_BY_ID[customId]) {
    customId = slugifyProfileId(trimmedName);
  }

  const badgeColor = VALID_BADGE_COLORS.has(input.badgeColor) ? input.badgeColor : 'indigo';
  const nowIso =
    typeof input.nowIso === 'string' && input.nowIso.trim()
      ? input.nowIso.trim()
      : new Date().toISOString();

  return {
    id: customId,
    name: trimmedName,
    description:
      typeof input.description === 'string' && input.description.trim()
        ? input.description.trim()
        : `Perfil personalizado baseado em ${BUILT_IN_PROFILES_BY_ID[baseProfileId]?.name || 'Padrão'}.`,
    badgeColor,
    isSystem: false,
    isTemplate: false,
    tenantId: input.tenantId ? String(input.tenantId).trim() : null,
    basedOnProfileId: baseProfileId,
    permissions,
    createdAt: nowIso,
    updatedAt: nowIso,
    createdBy: input.createdBy ? String(input.createdBy).trim() : null
  };
}

/**
 * Defensively sanitizes custom profiles loaded from tenant JSON settings or DB rows,
 * rejecting system-ID collisions and cross-tenant profiles.
 */
export function sanitizeTenantCustomProfiles(rawProfiles, activeTenantId = null) {
  if (!Array.isArray(rawProfiles)) return [];
  const cleanActiveTenant = normalizeTenantIdToken(activeTenantId);
  const seenIds = new Set();
  const sanitized = [];

  for (const item of rawProfiles) {
    if (!item || typeof item !== 'object') continue;
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    if (!rawId || SYSTEM_RBAC_PROFILES_BY_ID[rawId] || seenIds.has(rawId)) {
      continue;
    }

    const itemTenant = normalizeTenantIdToken(item.tenantId ?? item.tenant_id);
    if (cleanActiveTenant && itemTenant && itemTenant !== cleanActiveTenant) {
      continue;
    }

    seenIds.add(rawId);
    sanitized.push({
      id: rawId,
      name: String(item.name || '').trim() || 'Perfil Personalizado',
      description: String(item.description || '').trim(),
      badgeColor: VALID_BADGE_COLORS.has(item.badgeColor) ? item.badgeColor : 'indigo',
      isSystem: false,
      isTemplate: false,
      tenantId: itemTenant || cleanActiveTenant || null,
      basedOnProfileId:
        typeof item.basedOnProfileId === 'string' ? item.basedOnProfileId : null,
      permissions: normalizePermissionsMatrix(item.permissions),
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : null,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : null,
      createdBy: typeof item.createdBy === 'string' ? item.createdBy : null
    });
  }

  return sanitized;
}

function resolveBaseProfileForInput(input) {
  const opts = input && typeof input === 'object' ? input : {};
  if (opts.isCompanyOwner === true || opts.isMasterAdmin === true) {
    return SYSTEM_RBAC_PROFILES_BY_ID.system_admin;
  }

  if (opts.rbacProfile && typeof opts.rbacProfile === 'object' && opts.rbacProfile.permissions) {
    return {
      id: String(opts.rbacProfile.id || 'custom_inline'),
      name: String(opts.rbacProfile.name || 'Perfil Personalizado'),
      badgeColor: VALID_BADGE_COLORS.has(opts.rbacProfile.badgeColor)
        ? opts.rbacProfile.badgeColor
        : 'indigo',
      isSystem: Boolean(
        opts.rbacProfile.isSystem && SYSTEM_RBAC_PROFILES_BY_ID[opts.rbacProfile.id]
      ),
      permissions: normalizePermissionsMatrix(opts.rbacProfile.permissions)
    };
  }

  const candidateId =
    typeof opts.rbacProfile === 'string' && opts.rbacProfile.trim()
      ? opts.rbacProfile.trim()
      : typeof opts.rbacProfileId === 'string' && opts.rbacProfileId.trim()
        ? opts.rbacProfileId.trim()
        : '';

  if (candidateId) {
    const found = resolveRbacProfileById(candidateId, opts.customProfiles);
    if (found) {
      return found;
    }
  }

  const fallbackId = mapLegacyRoleToSystemProfileId(opts.legacyRole);
  return BUILT_IN_PROFILES_BY_ID[fallbackId] || SYSTEM_RBAC_PROFILES_BY_ID.system_agent;
}

/**
 * Resolves the effective `RbacPermissionsMatrix` for a user.
 * 100% backward-compatible:
 * - Legacy `'admin'` / `'company_admin'` without explicit `rbacProfile` maps to `system_admin`.
 * - Legacy `'agent'` / `'operator'` without explicit `rbacProfile` maps to `system_agent`.
 * - `isCompanyOwner: true` or `isMasterAdmin: true` always receives full company permissions.
 */
export function resolveEffectivePermissions(input = {}) {
  const opts = input && typeof input === 'object' ? input : {};
  if (opts.isCompanyOwner === true || opts.isMasterAdmin === true) {
    return cloneProfilePermissions(FULL_ADMIN_PERMISSIONS);
  }

  const baseProfile = resolveBaseProfileForInput(opts);
  const baseMatrix = cloneProfilePermissions(baseProfile.permissions);

  if (opts.customOverrides && typeof opts.customOverrides === 'object') {
    return normalizePermissionsMatrix(opts.customOverrides, baseMatrix);
  }

  return baseMatrix;
}

/**
 * Resolves both the effective permissions matrix and rich profile metadata/summary counters.
 */
export function resolveEffectiveRbacContext(input = {}) {
  const opts = input && typeof input === 'object' ? input : {};
  const isOwner = Boolean(opts.isCompanyOwner);
  const isMaster = Boolean(opts.isMasterAdmin);
  const baseProfile = resolveBaseProfileForInput(opts);
  const permissions = resolveEffectivePermissions(opts);

  let grantedModulesCount = 0;
  let hasFullCompanyAccess = true;
  for (const modKey of RBAC_MODULE_KEYS) {
    if (permissions[modKey]?.view) {
      grantedModulesCount += 1;
    }
    for (const capKey of MODULE_CAPABILITY_KEYS[modKey]) {
      if (!permissions[modKey]?.[capKey]) {
        hasFullCompanyAccess = false;
      }
    }
  }

  const legacyRoleNormalized =
    hasFullCompanyAccess || baseProfile.id === 'system_admin' ? 'admin' : 'agent';

  return {
    profileId: baseProfile.id,
    profileName: baseProfile.name,
    badgeColor: baseProfile.badgeColor || 'slate',
    isSystemProfile: Boolean(SYSTEM_RBAC_PROFILES_BY_ID[baseProfile.id]),
    isCompanyOwner: isOwner,
    isMasterAdmin: isMaster,
    legacyRoleNormalized,
    permissions,
    summary: {
      grantedModulesCount,
      totalModulesCount: RBAC_MODULE_KEYS.length,
      hasFullCompanyAccess,
      hasSensitiveHrAccess: Boolean(permissions.hr.view && permissions.hr.export_sensitive),
      hasFinancialBiAccess: Boolean(permissions.cash_bi.view)
    }
  };
}

/**
 * Extracts normalized RBAC attributes from a `tenant_users` record (supporting top-level or nested `settings`).
 */
export function extractUserRbacBinding(userRecord) {
  if (!userRecord || typeof userRecord !== 'object') {
    return {
      legacyRole: null,
      rbacProfileId: null,
      customOverrides: null,
      isActive: false
    };
  }

  const nestedSettings =
    userRecord.settings && typeof userRecord.settings === 'object'
      ? userRecord.settings
      : userRecord.rbac_config && typeof userRecord.rbac_config === 'object'
        ? userRecord.rbac_config
        : null;

  const rawProfileId =
    userRecord.rbac_profile_id ??
    userRecord.profile_id ??
    nestedSettings?.rbac_profile_id ??
    nestedSettings?.profile_id ??
    null;

  const rawOverrides =
    userRecord.custom_permissions_override ??
    userRecord.rbac_overrides ??
    userRecord.custom_permissions ??
    userRecord.permissions_overrides ??
    userRecord.permissions ??
    nestedSettings?.custom_permissions_override ??
    nestedSettings?.rbac_overrides ??
    nestedSettings?.custom_permissions ??
    null;

  const hasNonEmptyOverrides =
    rawOverrides &&
    typeof rawOverrides === 'object' &&
    !Array.isArray(rawOverrides) &&
    Object.keys(rawOverrides).length > 0;

  const statusToken = normalizeKeyToken(userRecord.status);
  const isBlockedStatus =
    statusToken === 'blocked' ||
    statusToken === 'inactive' ||
    statusToken === 'disabled' ||
    statusToken === 'suspended' ||
    statusToken === 'inativo' ||
    statusToken === 'bloqueado';

  const isActive =
    userRecord.is_active === false || userRecord.isActive === false || isBlockedStatus
      ? false
      : true;

  return {
    legacyRole: typeof userRecord.role === 'string' ? userRecord.role : null,
    rbacProfileId:
      typeof rawProfileId === 'string' && rawProfileId.trim() ? rawProfileId.trim() : null,
    customOverrides: hasNonEmptyOverrides ? rawOverrides : null,
    isActive
  };
}

/**
 * Convenience helper to compute effective permissions directly from a `tenant_users` row.
 */
export function resolveUserEffectivePermissions(userRecord, options = {}) {
  const binding = extractUserRbacBinding(userRecord);
  if (!binding.isActive && !options?.ignoreInactiveFlag) {
    return createUniformMatrix(false);
  }
  const userEmail = normalizeKeyToken(userRecord?.email);
  const ownerEmail = normalizeKeyToken(options?.companyOwnerEmail);
  const isOwner =
    Boolean(options?.isCompanyOwner) ||
    Boolean(userEmail && ownerEmail && userEmail === ownerEmail);
  const isMaster =
    Boolean(options?.isMasterAdmin) ||
    isMasterPlatformAdmin(userRecord?.email, userRecord?.role);

  return resolveEffectivePermissions({
    legacyRole: binding.legacyRole,
    rbacProfileId: binding.rbacProfileId,
    customProfiles: options?.customProfiles || null,
    customOverrides: binding.customOverrides,
    isCompanyOwner: isOwner,
    isMasterAdmin: isMaster
  });
}

function unwrapPermissionsInput(permissionsOrContext) {
  if (!permissionsOrContext || typeof permissionsOrContext !== 'object') {
    return null;
  }
  if (
    'permissions' in permissionsOrContext &&
    permissionsOrContext.permissions &&
    typeof permissionsOrContext.permissions === 'object'
  ) {
    return normalizePermissionsMatrix(permissionsOrContext.permissions);
  }
  return normalizePermissionsMatrix(permissionsOrContext);
}

/**
 * Checks if a given module + capability is granted in `permissions`.
 */
export function hasModulePermission(permissions, moduleKey, capabilityKey = 'view') {
  if (!RBAC_MODULES_BY_KEY[moduleKey]) return false;
  const matrix = unwrapPermissionsInput(permissions);
  if (!matrix) return false;
  const mod = matrix[moduleKey];
  if (!mod || !mod.view) return false;
  return Boolean(mod[capabilityKey]);
}

/**
 * Normalizes a URL/pathname: strips query/hash, decodes URI safely, collapses slashes,
 * resolves `.` and `..` dot-segments (preventing `/rh/escala/../folha` bypasses),
 * and lowercases for deterministic matching.
 */
export function normalizeRoutePathname(rawPathname) {
  if (typeof rawPathname !== 'string') return '/';
  let clean = rawPathname.trim();
  if (!clean) return '/';

  // If a full URL was passed, extract pathname safely
  if (/^https?:\/\//i.test(clean)) {
    try {
      clean = new URL(clean).pathname || '/';
    } catch {
      // fall through
    }
  }

  const qIdx = clean.indexOf('?');
  if (qIdx !== -1) clean = clean.slice(0, qIdx);
  const hIdx = clean.indexOf('#');
  if (hIdx !== -1) clean = clean.slice(0, hIdx);

  try {
    clean = decodeURIComponent(clean);
  } catch {
    // preserve raw if malformed percent-encoding
  }

  clean = clean.replace(/\\/g, '/').trim();
  if (!clean.startsWith('/')) {
    clean = `/${clean}`;
  }

  const segments = clean.split('/');
  const resolved = [];
  for (const seg of segments) {
    const trimmed = seg.trim();
    if (!trimmed || trimmed === '.') continue;
    if (trimmed === '..') {
      resolved.pop();
      continue;
    }
    resolved.push(trimmed.toLowerCase());
  }

  return resolved.length === 0 ? '/' : `/${resolved.join('/')}`;
}

function matchesPrefix(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * Maps any ChatBoot route pathname to its human-readable `pt-BR` activity description.
 */
export function describeRouteActivityPtBr(pathname) {
  const norm = normalizeRoutePathname(pathname);

  if (norm === '/' || norm === '/login') return 'Tela de Login';
  if (norm === '/admin/login') return 'Login Master SaaS';
  if (matchesPrefix(norm, '/admin')) return 'Painel Master SaaS';

  if (norm === '/chat/closed-tickets') return 'Atendimento • Tickets Resolvidos';
  if (matchesPrefix(norm, '/chat')) return 'Atendimento no Chat';

  if (matchesPrefix(norm, '/contacts')) return 'Contatos & Grupos';

  if (matchesPrefix(norm, '/crm/kanban')) return 'CRM • Quadro Kanban';
  if (matchesPrefix(norm, '/crm')) return 'CRM • Painel Estratégico';

  if (matchesPrefix(norm, '/conferencia-caixa') || norm === '/apps/financeiro') {
    return 'Conferência de Caixa & BI';
  }

  if (matchesPrefix(norm, '/rh/folha')) return 'RH • Folha & Contabilidade';
  if (matchesPrefix(norm, '/rh/provisoes')) return 'RH • Férias, 13º & Rescisão';
  if (matchesPrefix(norm, '/rh/colaboradores')) return 'RH • Colaboradores 360º';
  if (matchesPrefix(norm, '/rh/escala') || matchesPrefix(norm, '/checklist/escala') || matchesPrefix(norm, '/checklist/rh')) {
    return 'RH • Quadro & Escala 5x2';
  }
  if (matchesPrefix(norm, '/rh/ponto')) return 'RH • Ponto & Frequência';
  if (matchesPrefix(norm, '/rh/configuracoes')) return 'RH • Parametrização';
  if (matchesPrefix(norm, '/rh')) return 'RH • Gestão de Pessoas';

  if (matchesPrefix(norm, '/checklist/dashboard')) return 'Checklists • Dashboard Geral';
  if (matchesPrefix(norm, '/checklist/builder')) return 'Checklists • Modelos & Rotinas';
  if (matchesPrefix(norm, '/checklist/settings')) return 'Checklists • Configurações';
  if (
    matchesPrefix(norm, '/checklist/tablet') ||
    matchesPrefix(norm, '/totem-cozinha') ||
    matchesPrefix(norm, '/totem')
  ) {
    return 'Checklists • Totem Operacional';
  }
  if (matchesPrefix(norm, '/checklist')) return 'Checklists Operacionais';

  if (matchesPrefix(norm, '/vouchers') || matchesPrefix(norm, '/voucher-gestao')) {
    return 'Vouchers Corporativos';
  }
  if (matchesPrefix(norm, '/voucher-scanner') || matchesPrefix(norm, '/voucher-validar')) {
    return 'Vouchers • Scanner & Validação';
  }
  if (
    matchesPrefix(norm, '/voucher-empresa') ||
    matchesPrefix(norm, '/portal-empresa') ||
    matchesPrefix(norm, '/voucher-b2b') ||
    matchesPrefix(norm, '/empresa')
  ) {
    return 'Portal B2B • Empresas Parceiras';
  }
  if (matchesPrefix(norm, '/voucher')) return 'Visualização de Voucher';
  if (matchesPrefix(norm, '/pix')) return 'Checkout Pix';

  if (/^\/flows\/[^/]+\/edit$/.test(norm)) return 'Automação • Construtor de Fluxo';
  if (matchesPrefix(norm, '/flows')) return 'Automação • Fluxos de Conversa';
  if (matchesPrefix(norm, '/knowledge')) return 'IA • Base de Conhecimento (RAG)';

  if (/^\/instances\/[^/]+\/settings$/.test(norm)) return 'Conexões WhatsApp • Configurações';
  if (matchesPrefix(norm, '/instances') || matchesPrefix(norm, '/instance-manager')) {
    return 'Conexões WhatsApp';
  }
  if (matchesPrefix(norm, '/connect-instance')) return 'Pareamento WhatsApp';

  if (matchesPrefix(norm, '/settings/agents')) return 'Configurações • Usuários & Perfis RBAC';
  if (matchesPrefix(norm, '/settings/logs')) return 'Configurações • Logs & Auditoria';
  if (matchesPrefix(norm, '/settings/inboxes')) return 'Configurações • Caixas de Entrada';
  if (matchesPrefix(norm, '/settings/bots')) return 'Configurações • Robôs de IA';
  if (matchesPrefix(norm, '/settings/prompt-builder')) return 'Configurações • Construtor de Prompts IA';
  if (matchesPrefix(norm, '/settings/automation')) return 'Configurações • Regras de Automação';
  if (matchesPrefix(norm, '/settings/ticket-auto-resolve')) {
    return 'Configurações • Auto-Resolução de Tickets';
  }
  if (matchesPrefix(norm, '/settings/account')) return 'Configurações • Conta da Empresa';
  if (matchesPrefix(norm, '/settings/labels')) return 'Configurações • Etiquetas';
  if (matchesPrefix(norm, '/settings/canned-responses')) return 'Configurações • Respostas Rápidas';
  if (matchesPrefix(norm, '/settings/integrations')) return 'Configurações • Integrações';
  if (matchesPrefix(norm, '/settings')) return 'Configurações da Empresa';

  if (matchesPrefix(norm, '/apps/agenda')) return 'Agenda Interna';
  if (matchesPrefix(norm, '/apps/delivery')) return 'App • Delivery';
  if (matchesPrefix(norm, '/apps/kds')) return 'App • KDS Cozinha';
  if (matchesPrefix(norm, '/apps/cardapio')) return 'App • Cardápio Digital';
  if (matchesPrefix(norm, '/apps/portal')) return 'App • Portal';

  if (matchesPrefix(norm, '/help')) return 'Central de Ajuda';
  if (matchesPrefix(norm, '/docs')) return 'Documentação Técnica';
  if (matchesPrefix(norm, '/features')) return 'Recursos da Plataforma';

  return `Navegação (${norm})`;
}

/**
 * Maps any application pathname to its required RBAC module and capability.
 * Specifically enforces `hr` + `export_sensitive` on `/rh/folha` and `/rh/provisoes`.
 */
export function getRequiredModuleForPath(pathname) {
  const norm = normalizeRoutePathname(pathname);
  const labelPtBr = describeRouteActivityPtBr(norm);

  const buildReq = (module, capability, extras = {}) => ({
    normalizedPath: norm,
    module,
    capability,
    requiresMasterAdmin: Boolean(extras.requiresMasterAdmin),
    isPublicRoute: Boolean(extras.isPublicRoute),
    allowAnyAuthenticated: Boolean(extras.allowAnyAuthenticated),
    labelPtBr
  });

  // Public / unauthenticated standalone routes
  if (
    norm === '/' ||
    norm === '/login' ||
    norm === '/admin/login' ||
    matchesPrefix(norm, '/totem-cozinha') ||
    matchesPrefix(norm, '/totem') ||
    matchesPrefix(norm, '/pix') ||
    matchesPrefix(norm, '/voucher-scanner') ||
    matchesPrefix(norm, '/voucher-validar') ||
    matchesPrefix(norm, '/voucher-empresa') ||
    matchesPrefix(norm, '/portal-empresa') ||
    matchesPrefix(norm, '/voucher-b2b') ||
    matchesPrefix(norm, '/empresa') ||
    matchesPrefix(norm, '/voucher/') ||
    norm === '/voucher' ||
    matchesPrefix(norm, '/connect-instance') ||
    matchesPrefix(norm, '/features')
  ) {
    return buildReq(null, null, { isPublicRoute: true });
  }

  // Master SaaS multi-tenant administration
  if (matchesPrefix(norm, '/admin') || matchesPrefix(norm, '/instance-manager')) {
    return buildReq(null, null, { requiresMasterAdmin: true });
  }

  // Core operational modules
  if (matchesPrefix(norm, '/chat')) {
    return buildReq('chat', 'view');
  }
  if (matchesPrefix(norm, '/contacts')) {
    return buildReq('contacts', 'view');
  }
  if (matchesPrefix(norm, '/crm')) {
    return buildReq('crm', 'view');
  }

  // Sensitive HR Payroll & TRCT provisions MUST be evaluated before generic /rh/*
  if (matchesPrefix(norm, '/rh/folha') || matchesPrefix(norm, '/rh/provisoes')) {
    return buildReq('hr', 'export_sensitive');
  }
  if (matchesPrefix(norm, '/rh')) {
    return buildReq('hr', 'view');
  }

  // Checklists (note: legacy /checklist/rh & /checklist/escala redirect to /rh/escala in App.tsx,
  // while /checklist* routes themselves require checklists view)
  if (matchesPrefix(norm, '/checklist')) {
    return buildReq('checklists', 'view');
  }

  // Financial Cash Reconciliation & BI
  if (matchesPrefix(norm, '/conferencia-caixa') || norm === '/apps/financeiro') {
    return buildReq('cash_bi', 'view');
  }

  // Corporate Vouchers management
  if (matchesPrefix(norm, '/vouchers') || matchesPrefix(norm, '/voucher-gestao')) {
    return buildReq('vouchers', 'view');
  }

  // Automation, Flows, Bots, RAG Knowledge, Canned Responses & Prompts
  if (
    matchesPrefix(norm, '/flows') ||
    matchesPrefix(norm, '/knowledge') ||
    matchesPrefix(norm, '/settings/bots') ||
    matchesPrefix(norm, '/settings/prompt-builder') ||
    matchesPrefix(norm, '/settings/automation') ||
    matchesPrefix(norm, '/settings/ticket-auto-resolve') ||
    matchesPrefix(norm, '/settings/canned-responses')
  ) {
    return buildReq('automation_ai', 'view');
  }

  // WhatsApp Instances & Inboxes
  if (matchesPrefix(norm, '/instances') || matchesPrefix(norm, '/settings/inboxes')) {
    return buildReq('instances', 'view');
  }

  // Audit & Operation Logs
  if (matchesPrefix(norm, '/settings/logs')) {
    return buildReq('audit_logs', 'view');
  }

  // Labels management (tied to Chat / Contacts editing)
  if (matchesPrefix(norm, '/settings/labels')) {
    return buildReq('chat', 'create_edit');
  }

  // Company Users, RBAC Profiles, Account & Integrations
  if (
    matchesPrefix(norm, '/settings/agents') ||
    matchesPrefix(norm, '/settings/account') ||
    matchesPrefix(norm, '/settings/integrations') ||
    matchesPrefix(norm, '/settings')
  ) {
    return buildReq('users_rbac', 'view');
  }

  // Shared authenticated utility routes (Help, Docs, Internal Calendar & embedded operational apps)
  if (
    matchesPrefix(norm, '/help') ||
    matchesPrefix(norm, '/docs') ||
    matchesPrefix(norm, '/apps/agenda') ||
    matchesPrefix(norm, '/apps/portal') ||
    matchesPrefix(norm, '/apps/delivery') ||
    matchesPrefix(norm, '/apps/kds') ||
    matchesPrefix(norm, '/apps/cardapio')
  ) {
    return buildReq(null, null, { allowAnyAuthenticated: true });
  }

  // Fail-closed for any unknown private path: require company admin/settings view
  return buildReq('users_rbac', 'view');
}

/**
 * Evaluates whether a user with `permissions` is allowed to access `pathname`.
 */
export function canAccessPath(pathname, permissions, options = {}) {
  const req = getRequiredModuleForPath(pathname);
  if (req.isPublicRoute) {
    return true;
  }

  const opts = options && typeof options === 'object' ? options : {};
  const isMaster =
    opts.isMasterAdmin === true ||
    isMasterPlatformAdmin(opts.userEmail, opts.userRole);

  if (req.requiresMasterAdmin) {
    return isMaster;
  }

  if (isMaster || opts.isCompanyOwner === true) {
    return true;
  }

  if (!permissions || typeof permissions !== 'object') {
    return false;
  }

  if (req.allowAnyAuthenticated) {
    return true;
  }

  if (!req.module || !req.capability) {
    return false;
  }

  return hasModulePermission(permissions, req.module, req.capability);
}

const ORDERED_LANDING_CANDIDATES = Object.freeze([
  '/chat',
  '/conferencia-caixa',
  '/rh/colaboradores',
  '/crm',
  '/contacts',
  '/vouchers',
  '/checklist/dashboard',
  '/flows',
  '/instances',
  '/settings/agents',
  '/settings/logs',
  '/help'
]);

/**
 * Returns the first authorized landing route for a user's permission matrix,
 * preventing redirect loops when a user (e.g. `system_finance_hr`) does not have `/chat` access.
 */
export function resolveDefaultLandingPath(permissions) {
  if (!permissions || typeof permissions !== 'object') {
    return '/';
  }
  for (const candidate of ORDERED_LANDING_CANDIDATES) {
    if (canAccessPath(candidate, permissions)) {
      return candidate;
    }
  }
  return '/help';
}

function normalizeTenantIdToken(rawTenantId) {
  if (rawTenantId === null || rawTenantId === undefined) return '';
  const str = String(rawTenantId).trim();
  if (!str || str === 'undefined' || str === 'null') return '';
  return str;
}

/**
 * Strict defensive multi-tenant filter guaranteeing zero cross-tenant user leakage.
 * Rejects null, empty, `'undefined'`, or mismatched `tenant_id` rows.
 */
export function filterTenantScopedUsers(users, activeTenantId) {
  if (!Array.isArray(users)) return [];
  const targetTenantId = normalizeTenantIdToken(activeTenantId);
  if (!targetTenantId) return [];

  const seenIds = new Set();
  const scoped = [];

  for (const user of users) {
    if (!user || typeof user !== 'object') continue;
    const rowTenantId = normalizeTenantIdToken(user.tenant_id);
    if (!rowTenantId || rowTenantId !== targetTenantId) {
      continue;
    }
    const rowId = user.id !== undefined && user.id !== null ? String(user.id).trim() : '';
    if (rowId) {
      if (seenIds.has(rowId)) continue;
      seenIds.add(rowId);
    }
    scoped.push(user);
  }

  return scoped;
}

/**
 * Determines whether the authenticated user is a Master SaaS Platform Administrator
 * (allowed to see `+ Cadastrar Nova Empresa (Master)` and `Empresas (Painel Master)`).
 * Normal tenant admins (`userRole === 'admin'` or `'company_admin'`) are strictly `false`.
 */
export function isMasterPlatformAdmin(userEmail, userRole, options = {}) {
  const emailNorm = typeof userEmail === 'string' ? userEmail.trim().toLowerCase() : '';
  const roleNorm = normalizeKeyToken(userRole);

  if (roleNorm && MASTER_PLATFORM_ROLES.has(roleNorm)) {
    return true;
  }

  if (!emailNorm) {
    return false;
  }

  if (MASTER_PLATFORM_ADMIN_EMAILS.includes(emailNorm)) {
    return true;
  }

  if (Array.isArray(options?.additionalMasterEmails)) {
    for (const extra of options.additionalMasterEmails) {
      if (typeof extra === 'string' && extra.trim().toLowerCase() === emailNorm) {
        return true;
      }
    }
  }

  return false;
}

export const isMasterSuperAdmin = isMasterPlatformAdmin;

const CAPABILITY_LABELS_PT_BR = Object.freeze({
  view: 'Visualizar',
  create_edit: 'Criar/Editar',
  delete_manage: 'Excluir/Gerenciar',
  export_sensitive: 'Dados Sensíveis/Exportação',
  view_all_conversations: 'Ver Todas as Conversas',
  control_ai: 'Controlar Robô I.A.'
});

const HR_SENSITIVE_LABEL_PT_BR = 'Salários, Folha & TRCT';

function formatLegacyRolePtBr(rawRole) {
  if (rawRole === null || rawRole === undefined || String(rawRole).trim() === '') {
    return 'Não definido';
  }
  const token = normalizeKeyToken(rawRole);
  if (token === 'admin' || token === 'company_admin' || token === 'administrador') {
    return 'Administrador';
  }
  if (token === 'manager' || token === 'gestor' || token === 'gerente') {
    return 'Gestor';
  }
  if (token === 'finance_hr' || token === 'financeiro') {
    return 'Financeiro & RH';
  }
  if (token === 'supervisor' || token === 'supervisor_atendimento') {
    return 'Supervisor de Atendimento';
  }
  if (token === 'agent' || token === 'agente' || token === 'operator' || token === 'operador') {
    return 'Atendente';
  }
  return String(rawRole).trim();
}

function formatProfileIdPtBr(profileId, customProfiles = null) {
  if (!profileId || typeof profileId !== 'string' || !profileId.trim()) {
    return 'Padrão (Legado)';
  }
  const resolved = resolveRbacProfileById(profileId, customProfiles);
  return resolved ? resolved.name : profileId.trim();
}

function normalizeStringArray(raw) {
  if (!Array.isArray(raw)) return [];
  const unique = new Set();
  for (const item of raw) {
    if (item === null || item === undefined) continue;
    const str = String(item).trim();
    if (str) unique.add(str);
  }
  return Array.from(unique).sort();
}

function formatScopedIdListPtBr(ids, labelsMap, emptyLabel) {
  if (!ids || ids.length === 0) return emptyLabel;
  const mapped = ids.map((id) => (labelsMap && labelsMap[id] ? String(labelsMap[id]) : id));
  return mapped.join(', ');
}

function formatScalarPtBr(val, emptyLabel = 'Vazio') {
  if (val === null || val === undefined) return emptyLabel;
  const str = String(val).trim();
  return str ? str : emptyLabel;
}

/**
 * Computes a human-readable `pt-BR` field-by-field audit diff between `before` and `after`
 * snapshots of a `tenant_users` record (masking passwords and detailing RBAC permission changes).
 */
export function computeTenantUserAuditDiff(before, after, options = {}) {
  const hasBefore = Boolean(before && typeof before === 'object');
  const hasAfter = Boolean(after && typeof after === 'object');
  const opts = options && typeof options === 'object' ? options : {};

  if (!hasBefore && !hasAfter) {
    return {
      operation: 'NOOP',
      hasChanges: false,
      changeCount: 0,
      securityCriticalCount: 0,
      changes: [],
      summaryLinesPtBr: [],
      headlinePtBr: 'Nenhuma alteração detectada'
    };
  }

  const operation = !hasBefore ? 'INSERT' : !hasAfter ? 'DELETE' : 'UPDATE';
  const b = hasBefore ? before : {};
  const a = hasAfter ? after : {};
  const changes = [];

  const pushChange = ({
    field,
    label,
    changeType,
    beforeValue,
    afterValue,
    beforeFormatted,
    afterFormatted,
    summaryPtBr,
    isSecurityCritical = false
  }) => {
    changes.push({
      field,
      label,
      changeType,
      beforeValue,
      afterValue,
      beforeFormatted,
      afterFormatted,
      summaryPtBr:
        summaryPtBr ||
        (changeType === 'added'
          ? `${label}: definido como "${afterFormatted}"`
          : changeType === 'removed'
            ? `${label}: removido (era "${beforeFormatted}")`
            : `${label}: "${beforeFormatted}" ➔ "${afterFormatted}"`),
      isSecurityCritical
    });
  };

  if (operation === 'INSERT') {
    const targetName = formatScalarPtBr(a.full_name ?? a.name, 'Sem nome');
    const targetEmail = formatScalarPtBr(a.email, 'Sem e-mail');
    const binding = extractUserRbacBinding(a);
    const profileLabel = binding.rbacProfileId
      ? formatProfileIdPtBr(binding.rbacProfileId, opts.customProfiles)
      : formatLegacyRolePtBr(binding.legacyRole);

    pushChange({
      field: 'full_name',
      label: 'Nome completo',
      changeType: 'added',
      beforeValue: null,
      afterValue: a.full_name ?? a.name ?? null,
      beforeFormatted: '—',
      afterFormatted: targetName,
      isSecurityCritical: false
    });
    pushChange({
      field: 'email',
      label: 'E-mail',
      changeType: 'added',
      beforeValue: null,
      afterValue: a.email ?? null,
      beforeFormatted: '—',
      afterFormatted: targetEmail,
      isSecurityCritical: true
    });
    pushChange({
      field: binding.rbacProfileId ? 'rbac_profile_id' : 'role',
      label: 'Perfil de Acesso (RBAC)',
      changeType: 'added',
      beforeValue: null,
      afterValue: binding.rbacProfileId || binding.legacyRole,
      beforeFormatted: '—',
      afterFormatted: profileLabel,
      isSecurityCritical: true
    });

    const instancesAfter = normalizeStringArray(a.allowed_instances);
    if (instancesAfter.length > 0) {
      pushChange({
        field: 'allowed_instances',
        label: 'Caixas de Entrada permitidas',
        changeType: 'added',
        beforeValue: [],
        afterValue: instancesAfter,
        beforeFormatted: 'Nenhuma',
        afterFormatted: formatScopedIdListPtBr(
          instancesAfter,
          opts.instanceLabelsById,
          'Nenhuma'
        ),
        isSecurityCritical: true
      });
    }

    const securityCriticalCount = changes.filter((c) => c.isSecurityCritical).length;
    return {
      operation,
      hasChanges: true,
      changeCount: changes.length,
      securityCriticalCount,
      changes,
      summaryLinesPtBr: changes.map((c) => c.summaryPtBr),
      headlinePtBr: `Novo usuário cadastrado: ${targetName} (${profileLabel})`
    };
  }

  if (operation === 'DELETE') {
    const targetName = formatScalarPtBr(b.full_name ?? b.name, 'Sem nome');
    const targetEmail = formatScalarPtBr(b.email, 'Sem e-mail');
    const binding = extractUserRbacBinding(b);
    const profileLabel = binding.rbacProfileId
      ? formatProfileIdPtBr(binding.rbacProfileId, opts.customProfiles)
      : formatLegacyRolePtBr(binding.legacyRole);

    pushChange({
      field: 'full_name',
      label: 'Usuário removido',
      changeType: 'removed',
      beforeValue: b.full_name ?? b.name ?? null,
      afterValue: null,
      beforeFormatted: `${targetName} (${targetEmail})`,
      afterFormatted: 'Excluído',
      summaryPtBr: `Acesso revogado e usuário excluído: ${targetName} (${targetEmail}) • Perfil: ${profileLabel}`,
      isSecurityCritical: true
    });

    return {
      operation,
      hasChanges: true,
      changeCount: 1,
      securityCriticalCount: 1,
      changes,
      summaryLinesPtBr: changes.map((c) => c.summaryPtBr),
      headlinePtBr: `Usuário excluído: ${targetName}`
    };
  }

  // UPDATE comparison
  const nameBefore = String(b.full_name ?? b.name ?? '').trim();
  const nameAfter = String(a.full_name ?? a.name ?? '').trim();
  if (nameBefore !== nameAfter) {
    pushChange({
      field: 'full_name',
      label: 'Nome completo',
      changeType: 'modified',
      beforeValue: nameBefore || null,
      afterValue: nameAfter || null,
      beforeFormatted: nameBefore || 'Vazio',
      afterFormatted: nameAfter || 'Vazio',
      isSecurityCritical: false
    });
  }

  const emailBefore = String(b.email ?? '').trim();
  const emailAfter = String(a.email ?? '').trim();
  if (emailBefore.toLowerCase() !== emailAfter.toLowerCase()) {
    pushChange({
      field: 'email',
      label: 'E-mail de login',
      changeType: 'modified',
      beforeValue: emailBefore || null,
      afterValue: emailAfter || null,
      beforeFormatted: emailBefore || 'Vazio',
      afterFormatted: emailAfter || 'Vazio',
      isSecurityCritical: true
    });
  }

  const googleBefore = String(b.google_email ?? b.settings?.google_email ?? '').trim();
  const googleAfter = String(a.google_email ?? a.settings?.google_email ?? '').trim();
  if (googleBefore.toLowerCase() !== googleAfter.toLowerCase()) {
    pushChange({
      field: 'google_email',
      label: 'Conta Google vinculada',
      changeType: !googleBefore ? 'added' : !googleAfter ? 'removed' : 'modified',
      beforeValue: googleBefore || null,
      afterValue: googleAfter || null,
      beforeFormatted: googleBefore || 'Não vinculada',
      afterFormatted: googleAfter || 'Desvinculada',
      isSecurityCritical: true
    });
  }

  // Masked password comparison — NEVER expose plaintext password in audit output
  const passBefore = b.password !== undefined && b.password !== null ? String(b.password) : '';
  const passAfter = a.password !== undefined && a.password !== null ? String(a.password) : '';
  if (passAfter && passBefore !== passAfter) {
    pushChange({
      field: 'password',
      label: 'Senha de acesso',
      changeType: 'modified',
      beforeValue: passBefore ? '••••••••' : null,
      afterValue: '••••••••',
      beforeFormatted: passBefore ? '••••••••' : 'Não definida',
      afterFormatted: '•••••••• (alterada)',
      summaryPtBr: 'Senha de acesso: redefinida com segurança',
      isSecurityCritical: true
    });
  }

  const bindingBefore = extractUserRbacBinding(b);
  const bindingAfter = extractUserRbacBinding(a);

  if (bindingBefore.isActive !== bindingAfter.isActive) {
    pushChange({
      field: 'is_active',
      label: 'Status da conta',
      changeType: 'modified',
      beforeValue: bindingBefore.isActive,
      afterValue: bindingAfter.isActive,
      beforeFormatted: bindingBefore.isActive ? 'Ativo' : 'Bloqueado / Inativo',
      afterFormatted: bindingAfter.isActive ? 'Ativo' : 'Bloqueado / Inativo',
      isSecurityCritical: true
    });
  }

  const roleNormBefore = normalizeKeyToken(bindingBefore.legacyRole);
  const roleNormAfter = normalizeKeyToken(bindingAfter.legacyRole);
  if (roleNormBefore !== roleNormAfter) {
    pushChange({
      field: 'role',
      label: 'Função base',
      changeType: 'modified',
      beforeValue: bindingBefore.legacyRole,
      afterValue: bindingAfter.legacyRole,
      beforeFormatted: formatLegacyRolePtBr(bindingBefore.legacyRole),
      afterFormatted: formatLegacyRolePtBr(bindingAfter.legacyRole),
      isSecurityCritical: true
    });
  }

  if ((bindingBefore.rbacProfileId || '') !== (bindingAfter.rbacProfileId || '')) {
    pushChange({
      field: 'rbac_profile_id',
      label: 'Perfil de Acesso (RBAC)',
      changeType: 'modified',
      beforeValue: bindingBefore.rbacProfileId,
      afterValue: bindingAfter.rbacProfileId,
      beforeFormatted: formatProfileIdPtBr(bindingBefore.rbacProfileId, opts.customProfiles),
      afterFormatted: formatProfileIdPtBr(bindingAfter.rbacProfileId, opts.customProfiles),
      isSecurityCritical: true
    });
  }

  // Allowed WhatsApp instances / inboxes diff
  const instBefore = normalizeStringArray(b.allowed_instances);
  const instAfter = normalizeStringArray(a.allowed_instances);
  if (instBefore.join('|') !== instAfter.join('|')) {
    pushChange({
      field: 'allowed_instances',
      label: 'Caixas de Entrada permitidas',
      changeType: 'modified',
      beforeValue: instBefore,
      afterValue: instAfter,
      beforeFormatted: formatScopedIdListPtBr(
        instBefore,
        opts.instanceLabelsById,
        'Nenhuma caixa'
      ),
      afterFormatted: formatScopedIdListPtBr(
        instAfter,
        opts.instanceLabelsById,
        'Nenhuma caixa'
      ),
      isSecurityCritical: true
    });
  }

  // Allowed Companies diff
  const compBefore = normalizeStringArray(b.allowed_companies);
  const compAfter = normalizeStringArray(a.allowed_companies);
  if (compBefore.join('|') !== compAfter.join('|')) {
    pushChange({
      field: 'allowed_companies',
      label: 'Empresas autorizadas',
      changeType: 'modified',
      beforeValue: compBefore,
      afterValue: compAfter,
      beforeFormatted: formatScopedIdListPtBr(
        compBefore,
        opts.companyLabelsById,
        'Apenas empresa atual'
      ),
      afterFormatted: formatScopedIdListPtBr(
        compAfter,
        opts.companyLabelsById,
        'Apenas empresa atual'
      ),
      isSecurityCritical: true
    });
  }

  // Signature flags
  const useSigBefore = Boolean(b.use_signature);
  const useSigAfter = Boolean(a.use_signature);
  if (useSigBefore !== useSigAfter) {
    pushChange({
      field: 'use_signature',
      label: 'Assinatura no atendimento',
      changeType: 'modified',
      beforeValue: useSigBefore,
      afterValue: useSigAfter,
      beforeFormatted: useSigBefore ? 'Ativada' : 'Desativada',
      afterFormatted: useSigAfter ? 'Ativada' : 'Desativada',
      isSecurityCritical: false
    });
  }

  const sigBefore = String(b.signature ?? '').trim();
  const sigAfter = String(a.signature ?? '').trim();
  if (sigBefore !== sigAfter) {
    pushChange({
      field: 'signature',
      label: 'Texto da assinatura',
      changeType: 'modified',
      beforeValue: sigBefore || null,
      afterValue: sigAfter || null,
      beforeFormatted: sigBefore || 'Vazio',
      afterFormatted: sigAfter || 'Vazio',
      isSecurityCritical: false
    });
  }

  // Granular effective RBAC permissions matrix diff (when profile, role, or custom overrides changed)
  const hadExplicitRbacInput =
    Boolean(bindingBefore.rbacProfileId) ||
    Boolean(bindingAfter.rbacProfileId) ||
    Boolean(bindingBefore.customOverrides) ||
    Boolean(bindingAfter.customOverrides) ||
    roleNormBefore !== roleNormAfter;

  if (hadExplicitRbacInput) {
    const effBefore = resolveUserEffectivePermissions(b, {
      customProfiles: opts.customProfiles,
      ignoreInactiveFlag: true
    });
    const effAfter = resolveUserEffectivePermissions(a, {
      customProfiles: opts.customProfiles,
      ignoreInactiveFlag: true
    });

    for (const modKey of RBAC_MODULE_KEYS) {
      const modMeta = RBAC_MODULES_BY_KEY[modKey];
      for (const capKey of MODULE_CAPABILITY_KEYS[modKey]) {
        const valBefore = Boolean(effBefore[modKey]?.[capKey]);
        const valAfter = Boolean(effAfter[modKey]?.[capKey]);
        if (valBefore !== valAfter) {
          const capLabel =
            modKey === 'hr' && capKey === 'export_sensitive'
              ? HR_SENSITIVE_LABEL_PT_BR
              : CAPABILITY_LABELS_PT_BR[capKey] || capKey;
          const fullLabel = `Permissão • ${modMeta.shortLabel} (${capLabel})`;
          const beforeFmt = valBefore ? 'Liberado' : 'Bloqueado';
          const afterFmt = valAfter ? 'Liberado' : 'Bloqueado';
          pushChange({
            field: `permissions.${modKey}.${capKey}`,
            label: fullLabel,
            changeType: 'modified',
            beforeValue: valBefore,
            afterValue: valAfter,
            beforeFormatted: beforeFmt,
            afterFormatted: afterFmt,
            summaryPtBr: `${fullLabel}: ${beforeFmt} ➔ ${afterFmt}`,
            isSecurityCritical: true
          });
        }
      }
    }
  }

  const securityCriticalCount = changes.filter((c) => c.isSecurityCritical).length;
  const targetLabel = nameAfter || nameBefore || emailAfter || emailBefore || 'Usuário';
  const headlinePtBr =
    changes.length === 0
      ? `Nenhuma alteração relevante em ${targetLabel}`
      : `${changes.length} ${changes.length === 1 ? 'alteração aplicada' : 'alterações aplicadas'} em ${targetLabel}`;

  return {
    operation: changes.length === 0 ? 'NOOP' : 'UPDATE',
    hasChanges: changes.length > 0,
    changeCount: changes.length,
    securityCriticalCount,
    changes,
    summaryLinesPtBr: changes.map((c) => c.summaryPtBr),
    headlinePtBr
  };
}
